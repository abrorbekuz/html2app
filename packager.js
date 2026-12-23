// HTML to APK packager (incremental) + Icon studio + More (Capacitor config) tabs.
// Run: node packager.js  then open http://localhost:3000
// Needs Node.js and Android Studio (with an SDK) installed.
// Global data (base project path, per-app caches) lives in ~/.html2apk, so it works from any folder.
const http = require("http"),
  fs = require("fs"),
  path = require("path"),
  os = require("os");
const { exec, execSync } = require("child_process");
const PORT = 3000;

// ---------- global storage (same base + app caches no matter where this script is started) ----------
const HOME_DIR =
  process.env.HTML2APK_HOME || path.join(os.homedir(), ".html2apk");
const CONF = path.join(HOME_DIR, "config.json");
const DEFAULT_BASE = path.join(HOME_DIR, "base");
const OLD_CONF = path.join(__dirname, "packager-config.json");
fs.mkdirSync(HOME_DIR, { recursive: true });
// one-time migration from the old script-relative locations
if (!fs.existsSync(CONF) && fs.existsSync(OLD_CONF))
  fs.copyFileSync(OLD_CONF, CONF);
// Per-app folder: ./builds/<id> (cwd) first, then ~/builds/<id>.
// A new app goes to cwd if it is writable, otherwise to ~.
const CWD_BUILDS = path.join(process.cwd(), "builds");
const HOME_BUILDS = path.join(os.homedir(), "builds");
function appDirOf(id) {
  // a folder with saved settings wins; ~/.html2apk/apps holds apps from earlier versions
  const found = [CWD_BUILDS, HOME_BUILDS, path.join(HOME_DIR, "apps")].map((dir) => path.join(dir, id));
  const saved = found.find((d) => fs.existsSync(path.join(d, "app.json")));
  if (saved) return saved;
  const partial = found.find((d) => fs.existsSync(d));
  if (partial) return partial;
  try {
    fs.accessSync(process.cwd(), fs.constants.W_OK);
    return path.join(CWD_BUILDS, id);
  } catch (e) {
    return path.join(HOME_BUILDS, id);
  }
}

let busy = false,
  lastApk = null,
  lastAppId = null;

// ---------- logging ----------
const ts = () => new Date().toLocaleTimeString();
const secs = (t0) => ((Date.now() - t0) / 1000).toFixed(1) + "s";
// info: browser log. say: terminal. tell: both.
function info(out, msg) {
  if (out) out.write(`\n# ${msg}\n`);
}
const say = (msg) => console.log(`[${ts()}] ${msg}`);
const tell = (out, msg) => (say(msg), info(out, msg));
const LOG = path.join(HOME_DIR, "build.log"); // full command output
const stepName = (cmd) =>
  /gradlew.*assemble/.test(cmd) ? "Compiling APK"
  : /gradlew.*bundle/.test(cmd) ? "Compiling AAB"
  : /^npm (un)?install/.test(cmd) ? "Installing packages"
  : /cap add/.test(cmd) ? "Creating Android project"
  : /cap sync/.test(cmd) ? "Copying app into Android project"
  : /keytool/.test(cmd) ? "Creating signing key"
  : /jarsigner/.test(cmd) ? "Signing AAB"
  : / install -r /.test(cmd) ? "Installing on phone"
  : "Launching app";

const release = require("./release");

function toolEnv() {
  const home = os.homedir(),
    env = { ...process.env };
  const first = (list) => list.find((p) => p && fs.existsSync(p));
  const java = first([
    env.JAVA_HOME,
    "C:\\Program Files\\Android\\Android Studio\\jbr",
    "/Applications/Android Studio.app/Contents/jbr/Contents/Home",
    "/opt/android-studio/jbr",
  ]);
  const sdk = first([
    env.ANDROID_HOME,
    path.join(home, "AppData/Local/Android/Sdk"),
    path.join(home, "Library/Android/sdk"),
    path.join(home, "Android/Sdk"),
  ]);
  if (java) env.JAVA_HOME = java;
  if (sdk) env.ANDROID_HOME = sdk;
  return env;
}

function write(base, rel, b64) {
  const file = path.resolve(base, rel);
  if (!file.startsWith(path.resolve(base) + path.sep))
    throw new Error("Bad file path: " + rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.from(b64, "base64"));
}

const xmlEsc = (s) =>
  String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const run = (cmd, cwd, out) =>
  new Promise((ok, no) => {
    const t0 = Date.now(),
      name = stepName(cmd),
      tty = process.stdout.isTTY,
      frames = "|/-\\";
    let tail = "",
      n = 0;
    const save = (d) => {
      out.write(d);
      fs.appendFileSync(LOG, d);
      tail = (tail + d).slice(-4000);
    };
    // one line, redrawn in place: spinner, step, time, latest output
    const draw = () => {
      const last = tail.replace(/\x1b\[[0-9;]*m/g, "").split(/[\r\n]+/).filter((l) => l.trim()).pop() || "";
      const line = `${frames[n++ % 4]} ${name} ${secs(t0)}  ${last.trim()}`;
      process.stdout.write("\r\x1b[K" + line.slice(0, (process.stdout.columns || 80) - 1));
    };
    save("\n> " + cmd + "\n");
    if (!tty) say(name + "...");
    const timer = tty && setInterval(draw, 150);
    const p = exec(cmd, { cwd, env: toolEnv(), maxBuffer: 1e8 });
    p.stdout.on("data", save);
    p.stderr.on("data", save);
    p.on("close", (code) => {
      clearInterval(timer);
      if (tty) process.stdout.write("\r\x1b[K");
      say(`${code ? "FAIL" : "ok  "} ${name} (${secs(t0)})`);
      if (!code) return ok();
      console.log(tail.split("\n").slice(-20).join("\n"));
      say("Full output: " + LOG);
      no(new Error(name + " failed"));
    });
  });

function adbPath() {
  const sdk = toolEnv().ANDROID_HOME;
  const p =
    sdk &&
    path.join(
      sdk,
      "platform-tools",
      process.platform === "win32" ? "adb.exe" : "adb",
    );
  return p && fs.existsSync(p) ? p : "adb";
}

async function installApk(job, out) {
  const adb = adbPath();
  let serials = [];
  try {
    serials = execSync(`"${adb}" devices`, { env: toolEnv() })
      .toString()
      .split("\n")
      .slice(1)
      .filter((l) => /\tdevice\s*$/.test(l))
      .map((l) => l.split("\t")[0]);
  } catch (e) {
    tell(
      out,
      "adb not found. Install platform-tools in Android Studio. Skipping install.",
    );
    return;
  }
  if (!serials.length) {
    tell(
      out,
      "No phone found. Enable USB debugging, plug in, accept the prompt on the phone. Skipping install.",
    );
    return;
  }
  if (serials.length > 1)
    tell(out, `Several devices found, using the first: ${serials[0]}`);
  const dev = `"${adb}" -s ${serials[0]}`;
  try {
    tell(out, `Installing on device ${serials[0]}`);
    await run(`${dev} install -r "${lastApk}"`, process.cwd(), out);
    await run(
      `${dev} shell monkey -p ${job.appId} -c android.intent.category.LAUNCHER 1`,
      process.cwd(),
      out,
    );
    tell(out, "Installed and launched on the phone");
  } catch (e) {
    tell(
      out,
      "Install failed (APK is still downloadable). If it says UPDATE_INCOMPATIBLE, uninstall the old app from the phone first.",
    );
  }
}

// Adaptive icon XML: separate background + foreground (+ optional monochrome)
function adaptiveXml(mono) {
  return `<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@mipmap/ic_launcher_bg"/>
    <foreground android:drawable="@mipmap/ic_launcher_foreground"/>${
      mono
        ? '\n    <monochrome android:drawable="@mipmap/ic_launcher_mono"/>'
        : ""
    }
</adaptive-icon>
`;
}

// ---------- base project (shared Capacitor project, reused for every app) ----------
const CORE = ["@capacitor/core", "@capacitor/android", "@capacitor/cli"];
const APPID_RE = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;
const PLUGIN_RE =
  /^(@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*(@[A-Za-z0-9.^~<>=*-]+)?$/i;
const ORIENTS = [
  "portrait",
  "landscape",
  "sensorPortrait",
  "sensorLandscape",
  "fullSensor",
];
const readJson = (f, d) => {
  try {
    return JSON.parse(fs.readFileSync(f, "utf8"));
  } catch (e) {
    return d;
  }
};
const loadConf = () => readJson(CONF, {});
const saveConf = (patch) => {
  fs.mkdirSync(HOME_DIR, { recursive: true });
  fs.writeFileSync(CONF, JSON.stringify({ ...loadConf(), ...patch }, null, 2));
};
const pkgName = (s) => s.replace(/^(@?[^@]+)@.*$/, "$1");

// Custom native code per app: <app folder>/native/*.java and native/manifest.json
function applyNative(base, androidDir, appDir, out) {
  const nat = path.join(appDir, "native");
  const javaRoot = path.join(androidDir, "app/src/main/java");
  const manifest = path.join(androidDir, "app/src/main/AndroidManifest.xml");
  const snap = path.join(base, "_default_native");
  const rel = listFiles(javaRoot).find((f) => f.endsWith("MainActivity.java"));
  if (!rel || !fs.existsSync(manifest)) return;
  const main = path.join(javaRoot, rel),
    dir = path.dirname(main);
  // pristine copies are saved once, so every app starts from the Capacitor defaults
  if (!fs.existsSync(snap)) {
    fs.mkdirSync(snap, { recursive: true });
    fs.copyFileSync(main, path.join(snap, "MainActivity.java"));
    fs.copyFileSync(manifest, path.join(snap, "AndroidManifest.xml"));
  }
  for (const f of fs.readdirSync(dir))
    if (f.endsWith(".java")) fs.rmSync(path.join(dir, f));
  fs.copyFileSync(path.join(snap, "MainActivity.java"), main);
  fs.copyFileSync(path.join(snap, "AndroidManifest.xml"), manifest);
  if (!fs.existsSync(nat)) return;

  const pkg = (fs
    .readFileSync(main, "utf8")
    .match(/^package\s+([\w.]+);/m) || [])[1];
  for (const f of fs.readdirSync(nat)) {
    if (!/^\w+\.java$/.test(f)) continue;
    const src = fs
      .readFileSync(path.join(nat, f), "utf8")
      .replace(/^package\s+[\w.]+;/m, "package " + pkg + ";");
    fs.writeFileSync(path.join(dir, f), src);
    tell(out, `Custom native file: ${f}`);
  }

  const mj = readJson(path.join(nat, "manifest.json"), null);
  if (mj) {
    let m = fs.readFileSync(manifest, "utf8");
    const perms = (mj.permissions || []).filter(
      (p) => /^[\w.]+$/.test(p) && !m.includes('"' + p + '"'),
    );
    if (perms.length)
      m = m.replace(
        "</manifest>",
        perms
          .map((p) => '    <uses-permission android:name="' + p + '" />\n')
          .join("") + "</manifest>",
      );
    for (const [k, v] of Object.entries(mj.application || {})) {
      if (!/^android:\w+$/.test(k) || !/^[\w.@\/+-]+$/.test(String(v))) continue;
      m = m.replace(new RegExp("(<application\\b[^>]*?)\\s+" + k + '="[^"]*"'), "$1");
      m = m.replace(/<application\b/, "<application " + k + '="' + v + '"');
    }
    fs.writeFileSync(manifest, m);
    tell(out, "Custom manifest entries applied");
  }
}
const cfgJson = (id, name) =>
  JSON.stringify({ appId: id, appName: name, webDir: "www" });

// capacitor.config.json built from the More tab. Empty/default values are left out.
function capConfig(id, name, c) {
  c = c || {};
  const hex = (v) => (/^#[0-9a-f]{6}$/i.test(v || "") ? v : undefined);
  const cfg = { appId: id, appName: name, webDir: "www" };
  const w = c.web || {};
  const server = {},
    android = {};
  if (w.scheme === "http") server.androidScheme = "http";
  if (w.cleartext) server.cleartext = true;
  if (w.mixed) android.allowMixedContent = true;
  if (w.debug) android.webContentsDebuggingEnabled = true;
  if (Object.keys(server).length) cfg.server = server;
  if (Object.keys(android).length) cfg.android = android;
  if (["none", "debug", "production"].includes(w.log))
    cfg.loggingBehavior = w.log;
  if (hex(w.bg)) cfg.backgroundColor = hex(w.bg);
  if (w.ua) cfg.appendUserAgent = String(w.ua).slice(0, 200);
  const P = {};
  if (c.splash && c.splash.on) {
    P.SplashScreen = {
      launchShowDuration: Math.max(
        0,
        Math.min(60000, Math.round(+c.splash.duration || 0)),
      ),
      launchAutoHide: c.splash.autoHide !== false,
      showSpinner: !!c.splash.spinner,
    };
    if (hex(c.splash.bg)) P.SplashScreen.backgroundColor = hex(c.splash.bg);
  }
  if (c.status && c.status.on) {
    P.StatusBar = { overlaysWebView: !!c.status.overlay };
    if (["DEFAULT", "DARK", "LIGHT"].includes(c.status.style))
      P.StatusBar.style = c.status.style;
    if (hex(c.status.bg)) P.StatusBar.backgroundColor = hex(c.status.bg);
  }
  if (
    c.kb &&
    c.kb.on &&
    ["native", "body", "ionic", "none"].includes(c.kb.resize)
  )
    P.Keyboard = { resize: c.kb.resize };
  if (c.net && c.net.http) P.CapacitorHttp = { enabled: true };
  if (c.net && c.net.cookies) P.CapacitorCookies = { enabled: true };
  if (Object.keys(P).length) cfg.plugins = P;
  return JSON.stringify(cfg, null, 2);
}
// Plugins the config switches depend on
function neededPlugins(c) {
  c = c || {};
  const n = [];
  if (c.splash && c.splash.on) n.push("@capacitor/splash-screen");
  if (c.status && c.status.on) n.push("@capacitor/status-bar");
  if (c.kb && c.kb.on) n.push("@capacitor/keyboard");
  return n;
}
function listFiles(dir, pre = "") {
  let r = [];
  if (!fs.existsSync(dir)) return r;
  for (const e of fs.readdirSync(dir, { withFileTypes: true }))
    r = e.isDirectory()
      ? r.concat(listFiles(path.join(dir, e.name), pre + e.name + "/"))
      : r.concat(pre + e.name);
  return r;
}

// Default launcher icons are saved once so an app without a custom icon never inherits the previous app's icon
function snapshotIcons(res, def) {
  fs.mkdirSync(def, { recursive: true });
  for (const d of fs.readdirSync(res))
    if (d.startsWith("mipmap-"))
      fs.cpSync(path.join(res, d), path.join(def, d), { recursive: true });
}
function resetIcons(res, def) {
  if (!fs.existsSync(def)) return;
  for (const d of fs.readdirSync(res))
    if (d.startsWith("mipmap-"))
      for (const f of fs.readdirSync(path.join(res, d)))
        if (/^ic_launcher_(bg|mono)\.png$/.test(f))
          fs.rmSync(path.join(res, d, f));
  fs.cpSync(def, res, { recursive: true });
}
function applyIcons(res, appDir, ic, out) {
  for (const i of ic.items) {
    if (!/^(m|h|xh|xxh|xxxh)dpi$/.test(i.d)) continue;
    write(res, `mipmap-${i.d}/ic_launcher.png`, i.full);
    write(res, `mipmap-${i.d}/ic_launcher_round.png`, i.round);
    write(res, `mipmap-${i.d}/ic_launcher_foreground.png`, i.fg);
    write(res, `mipmap-${i.d}/ic_launcher_bg.png`, i.bg);
    if (ic.mono && i.mono)
      write(res, `mipmap-${i.d}/ic_launcher_mono.png`, i.mono);
  }
  const any = path.join(res, "mipmap-anydpi-v26");
  fs.mkdirSync(any, { recursive: true });
  fs.writeFileSync(path.join(any, "ic_launcher.xml"), adaptiveXml(ic.mono));
  fs.writeFileSync(
    path.join(any, "ic_launcher_round.xml"),
    adaptiveXml(ic.mono),
  );
  if (ic.play) write(appDir, "icon-512.png", ic.play);
  tell(
    out,
    "Custom icon applied (adaptive" + (ic.mono ? " + themed" : "") + ")",
  );
}

async function build(job, out) {
  const T0 = Date.now();
  if (!APPID_RE.test(job.appId))
    throw new Error("App ID must look like com.yourname.app (lowercase).");
  release.check(job);
  const cfgIn = job.release
    ? { ...job.config, web: { ...(job.config || {}).web, debug: false } }
    : job.config || {};
  let plugins = (job.plugins || [])
    .map((s) => String(s).trim())
    .filter(Boolean);
  for (const n of neededPlugins(cfgIn))
    if (!plugins.some((p) => pkgName(p) === n)) plugins.push(n);
  for (const p of plugins)
    if (!PLUGIN_RE.test(p)) throw new Error("Bad plugin name: " + p);

  // The base folder is remembered globally between runs
  const conf = loadConf();
  const base = path.resolve(job.base || conf.base || DEFAULT_BASE);
  saveConf({ base, lastApp: job.appId });

  const name = job.name || "My App";
  const appDir = appDirOf(job.appId); // small per-app store: apk, icon, settings, web files
  info(out, `App folder: ${appDir}`);
  const androidDir = path.join(base, "android");
  const res = path.join(androidDir, "app/src/main/res");
  const defIcons = path.join(base, "_default_icons");
  fs.mkdirSync(appDir, { recursive: true });
  fs.mkdirSync(base, { recursive: true });
  const hasProject = fs.existsSync(androidDir);
  const hasModules = fs.existsSync(
    path.join(base, "node_modules", "@capacitor", "android"),
  );

  fs.writeFileSync(LOG, "");
  tell(out, `Building "${name}" (${job.appId})`);
  info(
    out,
    hasProject
      ? `Reusing base project: ${base} (fast path)`
      : `Creating base project: ${base} (one time, slow)`,
  );

  // 1. Replace only the web files (new ones are also saved for this app ID)
  const www = path.join(base, "www");
  const savedWww = path.join(appDir, "www");
  const files = job.files || [];
  fs.rmSync(www, { recursive: true, force: true });
  if (files.length) {
    fs.rmSync(savedWww, { recursive: true, force: true });
    for (const f of files) {
      write(www, f.path, f.data);
      write(savedWww, f.path, f.data);
    }
    info(
      out,
      `Wrote ${files.length} web file(s) to www/ (and saved them for this app ID)`,
    );
  } else if (fs.existsSync(path.join(savedWww, "index.html"))) {
    fs.cpSync(savedWww, www, { recursive: true });
    info(out, "No files picked: reusing the web files saved for this app ID");
  } else throw new Error("No web files picked and none saved for this app ID.");

  // 2. Config files (a neutral id is used when the base is first created)
  const pkg = path.join(base, "package.json");
  if (!fs.existsSync(pkg))
    fs.writeFileSync(pkg, '{"name":"base","version":"1.0.0"}');
  fs.writeFileSync(
    path.join(base, "capacitor.config.json"),
    hasProject
      ? capConfig(job.appId, name, cfgIn)
      : cfgJson("com.packager.base", "Base"),
  );

  // 3. Dependencies: Capacitor once, plugins only when this app's list differs
  if (!hasModules) {
    info(out, "Installing Capacitor (npm)");
    await run(
      "npm install @capacitor/core @capacitor/android @capacitor/cli",
      base,
      out,
    );
  }
  const deps = Object.keys(readJson(pkg, {}).dependencies || {});
  const wanted = plugins.map(pkgName);
  const extra = deps.filter((n) => !CORE.includes(n) && !wanted.includes(n));
  const missing = plugins.filter((p) => !deps.includes(pkgName(p)));
  if (extra.length) {
    info(out, `Removing plugins this app does not use: ${extra.join(", ")}`);
    await run(
      "npm uninstall " + extra.map((n) => '"' + n + '"').join(" "),
      base,
      out,
    );
  }
  if (missing.length) {
    info(out, `Installing plugins: ${missing.join(", ")}`);
    await run("npm install " + missing.join(" "), base, out);
  }
  if (!extra.length && !missing.length)
    info(
      out,
      plugins.length ? "Plugins already installed" : "No plugins needed",
    );

  // 4. Android project: create once, then just sync
  if (hasProject) {
    info(out, "Syncing web files and plugins into the Android project");
    await run("npx cap sync android", base, out);
  } else {
    info(out, "Creating the Android project");
    await run("npx cap add android", base, out);
    if (!fs.existsSync(defIcons)) snapshotIcons(res, defIcons); // pristine Capacitor icons, before any custom icon
    fs.writeFileSync(
      path.join(base, "capacitor.config.json"),
      capConfig(job.appId, name, cfgIn),
    );
    await run("npx cap sync android", base, out);
  }
  if (!fs.existsSync(defIcons)) snapshotIcons(res, defIcons);

  // 5. Per-app identity: only applicationId changes, the Java package stays as is
  const gradleF = ["app/build.gradle", "app/build.gradle.kts"]
    .map((f) => path.join(androidDir, f))
    .find((f) => fs.existsSync(f));
  if (!gradleF)
    throw new Error("app/build.gradle not found in the base project.");
  const g = fs.readFileSync(gradleF, "utf8");
  const g2 = g.replace(
    /(applicationId\s*=?\s*)["'][^"']*["']/,
    '$1"' + job.appId + '"',
  );
  if (g2 === g && !g.includes('"' + job.appId + '"'))
    throw new Error("Could not set applicationId in " + path.basename(gradleF));
  fs.writeFileSync(gradleF, g2);
  info(out, `applicationId set to ${job.appId}`);

  const strings = path.join(res, "values/strings.xml");
  if (fs.existsSync(strings)) {
    const setStr = (x, key, v) =>
      x.replace(
        new RegExp('(<string name="' + key + '">)[^<]*(</string>)'),
        (m, a, b) => a + v + b,
      );
    let x = fs.readFileSync(strings, "utf8");
    x = setStr(x, "app_name", xmlEsc(name));
    x = setStr(x, "title_activity_main", xmlEsc(name));
    x = setStr(x, "package_name", job.appId);
    x = setStr(x, "custom_url_scheme", job.appId);
    fs.writeFileSync(strings, x);
    info(out, `App name set to "${name}"`);
  }

  applyNative(base, androidDir, appDir, out);
  // Screen orientation (AndroidManifest). Always reset first so apps never inherit each other's setting.
  const manifest = path.join(androidDir, "app/src/main/AndroidManifest.xml");
  if (fs.existsSync(manifest)) {
    let m = fs.readFileSync(manifest, "utf8");
    m = m.replace(/\s+android:screenOrientation="[^"]*"/, "");
    const o = (cfgIn.app && cfgIn.app.orient) || "";
    if (ORIENTS.includes(o)) {
      m = m.replace(
        /<activity\b/,
        '<activity android:screenOrientation="' + o + '"',
      );
      info(out, `Screen orientation set to ${o}`);
    }
    fs.writeFileSync(manifest, m);
  }

  // 6. Icons: start from defaults, then this app's icon (new, or saved from last time)
  resetIcons(res, defIcons);
  let ic = job.icons;
  const savedIcon = path.join(appDir, "icons.json");
  const savedState = path.join(appDir, "iconstate.json");
  if (ic && ic.reset) {
    fs.rmSync(savedIcon, { force: true });
    fs.rmSync(savedState, { force: true });
    ic = null;
    info(out, "Icon reset to the Capacitor default");
  } else if (ic && ic.items && ic.items.length) {
    fs.writeFileSync(savedIcon, JSON.stringify(ic));
    if (job.iconState)
      fs.writeFileSync(savedState, JSON.stringify(job.iconState));
  } else if (fs.existsSync(savedIcon)) {
    ic = readJson(savedIcon, null);
    info(out, "Using this app's saved icon");
  }
  if (ic && ic.items && ic.items.length) applyIcons(res, appDir, ic, out);
  else info(out, "No custom icon, using the Capacitor default icon");

  fs.writeFileSync(
    path.join(appDir, "app.json"),
    JSON.stringify({ name, plugins, config: cfgIn }, null, 2),
  );

  // 7. Compile (Gradle caches are warm after the first build)
  const rel = release.prepare(HOME_DIR, job, gradleF);
  info(out, "Compiling the APK with Gradle");
  const gradle = process.platform === "win32" ? "gradlew.bat" : "sh ./gradlew";
  await run(gradle + " assembleDebug", androidDir, out);

  // The shared project overwrites its output every build, so keep a copy per app
  lastApk = path.join(appDir, "app.apk");
  fs.copyFileSync(
    path.join(androidDir, "app/build/outputs/apk/debug/app-debug.apk"),
    lastApk,
  );
  const mb = (fs.statSync(lastApk).size / 1048576).toFixed(1);
  tell(out, `APK ready in ${secs(T0)} (${mb} MB): ${lastApk}`);
  if (job.release)
    await release.bundle(rel, { run, androidDir, appDir, env: toolEnv(), out, info: tell });
  lastAppId = job.appId;
}

http
  .createServer((req, res) => {
    // Only accept requests from this computer's own packager page
    const hosts = [`localhost:${PORT}`, `127.0.0.1:${PORT}`];
    if (!hosts.includes(req.headers.host)) return res.writeHead(403).end();
    const u = new URL(req.url, "http://localhost");
    const sameOrigin = req.headers.origin === "http://" + req.headers.host;
    if (req.method === "POST" && req.url === "/build") {
      if (!sameOrigin || busy)
        return res.writeHead(403).end("Busy or not allowed");
      busy = true;
      lastApk = null;
      const chunks = [];
      req.on("aborted", () => {
        busy = false;
      });
      req.on("data", (c) => chunks.push(c));
      req.on("end", async () => {
        res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
        try {
          await build(JSON.parse(Buffer.concat(chunks)), res);
          res.write("\nBUILD_OK\n");
        } catch (e) {
          say(`Build failed: ${e.message}`);
          res.write("\nERROR: " + e.message + "\n");
        }
        busy = false;
        res.end();
      });
    } else if (req.method === "POST" && u.pathname === "/setbase") {
      if (!sameOrigin) return res.writeHead(403).end();
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        try {
          const b = JSON.parse(Buffer.concat(chunks)).base;
          if (b) saveConf({ base: path.resolve(b) });
        } catch (e) {}
        res.writeHead(200).end("ok");
      });
    } else if (req.method === "POST" && req.url === "/install") {
      if (!sameOrigin || busy || !lastApk)
        return res.writeHead(403).end("Busy, not allowed, or no APK built yet");
      busy = true;
      res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
      installApk({ appId: lastAppId }, res).finally(() => {
        busy = false;
        res.end();
      });
    } else if (req.method === "POST" && u.pathname === "/publish") {
      if (!sameOrigin || busy) return res.writeHead(403).end("Busy or not allowed");
      busy = true;
      const chunks = [];
      req.on("aborted", () => (busy = false));
      req.on("data", (c) => chunks.push(c));
      req.on("end", async () => {
        res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
        let name = "", t0 = 0, n = 0;
        const tty = process.stdout.isTTY;
        const timer = tty && setInterval(() => name && process.stdout.write(`\r\x1b[K${"|/-\\"[n++ % 4]} ${name} ${secs(t0)}`), 150);
        const done = (mark) => {
          if (tty) process.stdout.write("\r\x1b[K");
          if (name) say(`${mark} ${name} (${secs(t0)})`);
        };
        const step = (s) => {
          done("ok  ");
          name = s;
          t0 = Date.now();
          res.write(`# ${s}\n`);
        };
        try {
          const msg = await release.publish(HOME_DIR, JSON.parse(Buffer.concat(chunks)), step);
          done("ok  ");
          say(msg);
          res.write(`${msg}\nPUBLISH_OK\n`);
        } catch (e) {
          done("FAIL");
          say(e.message);
          res.write("ERROR: " + e.message + "\n");
        }
        clearInterval(timer);
        busy = false;
        res.end();
      });
    } else if (u.pathname === "/playkey") {
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ key: release.playKey(HOME_DIR) }));
    } else if (u.pathname === "/state") {
      const c = loadConf();
      const b = path.resolve(
        u.searchParams.get("base") || c.base || DEFAULT_BASE,
      );
      const deps = Object.keys(
        readJson(path.join(b, "package.json"), {}).dependencies || {},
      );
      res.writeHead(200, { "Content-Type": "application/json" }).end(
        JSON.stringify({
          base: b,
          home: HOME_DIR,
          lastApp: c.lastApp || "",
          ready:
            fs.existsSync(path.join(b, "android")) &&
            fs.existsSync(path.join(b, "node_modules")),
          plugins: deps.filter((n) => !CORE.includes(n)),
        }),
      );
    } else if (u.pathname === "/app") {
      const id = u.searchParams.get("id") || "";
      let a = {};
      if (APPID_RE.test(id)) {
        const d = appDirOf(id);
        a = readJson(path.join(d, "app.json"), {});
        if (a.name) {
          a.files = listFiles(path.join(d, "www"));
          a.icon = readJson(path.join(d, "iconstate.json"), null);
        }
      }
      res
        .writeHead(200, { "Content-Type": "application/json" })
        .end(JSON.stringify(a));
    } else if (u.pathname === "/default-icon") {
      const b = path.resolve(
        u.searchParams.get("base") || loadConf().base || DEFAULT_BASE,
      );
      const f = path.join(
        b,
        "_default_icons/mipmap-xxxhdpi/ic_launcher_foreground.png",
      );
      if (fs.existsSync(f)) {
        res.writeHead(200, { "Content-Type": "image/png" });
        fs.createReadStream(f).pipe(res);
      } else res.writeHead(404).end();
    } else if (req.url === "/apk" && lastApk) {
      console.log(`[${ts()}] APK downloaded`);
      res.writeHead(200, {
        "Content-Type": "application/vnd.android.package-archive",
        "Content-Disposition": 'attachment; filename="app.apk"',
      });
      fs.createReadStream(lastApk).pipe(res);
    } else {
      release.serve(req, res, u, toolEnv());
    }
  })
  .listen(PORT, "127.0.0.1", () => {
    const url = `http://localhost:${PORT}`;
    // OSC 8 makes the address a real link in terminals that support it
    const link = process.stdout.isTTY
      ? `\x1b]8;;${url}\x07\x1b[4m${url}\x1b[24m\x1b]8;;\x07`
      : url;
    console.log(`[${ts()}] Packager ready: open ${link}  (data: ${HOME_DIR}, Ctrl+C to stop)`);
  });
