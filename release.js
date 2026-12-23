// Signed AAB builds, static files and the setup check
const fs = require("fs"),
  path = require("path"),
  crypto = require("crypto"),
  { execSync } = require("child_process");
let lastAab = null,
  lastInfo = null;
const TYPES = { "phone.webp": "image/webp",
  "index.html": "text/html",
  "style.css": "text/css",
  "app.js": "text/javascript",
};

exports.check = (job) => {
  lastAab = null;
  // a Play key must never be packed into an app
  for (const f of job.files || [])
    if (/\.json$/i.test(f.path) && /"type"\s*:\s*"service_account"/.test(Buffer.from(f.data, "base64").toString()))
      throw new Error("Remove the service account key from the web folder: " + f.path);
  if (job.release && /^com\.example\./.test(job.appId))
    throw new Error("Play Store rejects com.example.* IDs. Change the App ID.");
};

exports.prepare = (home, job, gradleFile) => {
  const dir = path.join(home, "keys");
  fs.mkdirSync(dir, { recursive: true });
  const meta = path.join(dir, job.appId + ".json");
  const d = fs.existsSync(meta)
    ? JSON.parse(fs.readFileSync(meta, "utf8"))
    : { pass: crypto.randomBytes(18).toString("hex"), code: 0 };
  const code = job.release ? d.code + 1 : d.code || 1;
  const g = fs
    .readFileSync(gradleFile, "utf8")
    .replace(/(versionCode\s*=?\s*)\d+/, "$1" + code)
    .replace(/(versionName\s*=?\s*)"[^"]*"/, '$1"1.0.' + code + '"');
  fs.writeFileSync(gradleFile, g);
  return { d, code, meta, ks: path.join(dir, job.appId + ".jks") };
};

exports.bundle = async (r, { run, androidDir, appDir, env, out, info }) => {
  const bin = (n) =>
    env.JAVA_HOME ? '"' + path.join(env.JAVA_HOME, "bin", n) + '"' : n;
  process.env.HTML2APK_PASS = r.d.pass; // keeps the password out of the log
  fs.writeFileSync(r.meta, JSON.stringify(r.d), { mode: 0o600 });
  if (!fs.existsSync(r.ks))
    await run(
      bin("keytool") +
        ' -genkeypair -keystore "' +
        r.ks +
        '" -storetype PKCS12 -storepass:env HTML2APK_PASS -alias upload -keyalg RSA -keysize 2048 -validity 10000 -dname "CN=Upload"',
      appDir,
      out,
    );
  await run(
    (process.platform === "win32" ? "gradlew.bat" : "sh ./gradlew") +
      " bundleRelease",
    androidDir,
    out,
  );
  const file = path.join(appDir, "app.aab");
  await run(
    bin("jarsigner") +
      ' -keystore "' +
      r.ks +
      '" -storepass:env HTML2APK_PASS -signedjar "' +
      file +
      '" "' +
      path.join(
        androidDir,
        "app/build/outputs/bundle/release/app-release.aab",
      ) +
      '" upload',
    appDir,
    out,
  );
  fs.writeFileSync(r.meta, JSON.stringify({ ...r.d, code: r.code }), {
    mode: 0o600,
  });
  lastAab = file;
  lastInfo = { pkg: path.basename(r.meta, ".json"), code: r.code };
  info(
    out,
    "Signed AAB ready (version " +
      r.code +
      "). Back up this folder: " +
      path.dirname(r.ks),
  );
};

exports.serve = (req, res, u, env) => {
  if (u.pathname === "/aab" && lastAab) {
    res.writeHead(200, {
      "Content-Type": "application/octet-stream",
      "Content-Disposition": 'attachment; filename="app.aab"',
    });
    return fs.createReadStream(lastAab).pipe(res);
  }
  if (u.pathname === "/doctor") {
    let java = true;
    try {
      execSync(
        env.JAVA_HOME
          ? '"' + path.join(env.JAVA_HOME, "bin", "java") + '" -version'
          : "java -version",
        { stdio: "ignore" },
      );
    } catch (e) {
      java = false;
    }
    return res
      .writeHead(200, { "Content-Type": "application/json" })
      .end(JSON.stringify({ java, sdk: !!env.ANDROID_HOME }));
  }
  const name = u.pathname === "/" ? "index.html" : u.pathname.slice(1);
  if (!Object.hasOwn(TYPES, name)) return res.writeHead(404).end();
  res.writeHead(200, { "Content-Type": TYPES[name] + "; charset=utf-8" });
  fs.createReadStream(path.join(__dirname, "public", name)).pipe(res);
};

// ---------- Google Play (Developer API, no extra packages) ----------
const TRACKS = ["internal", "alpha", "beta", "production"];
const API = "androidpublisher/v3/applications/";

async function call(url, opt) {
  const r = await fetch(url, opt);
  const t = await r.text();
  let j = {};
  try { j = JSON.parse(t); } catch (e) {}
  if (!r.ok) throw new Error("Google Play " + r.status + ": " + ((j.error && (j.error.message || j.error_description)) || j.error_description || t.slice(0, 300)));
  return j;
}

async function token(k) {
  const now = Math.floor(Date.now() / 1000);
  const enc = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const uri = "https://oauth2.googleapis.com/token";
  const body = enc({ alg: "RS256", typ: "JWT" }) + "." +
    enc({ iss: k.client_email, scope: "https://www.googleapis.com/auth/androidpublisher", aud: uri, iat: now, exp: now + 3600 });
  const sig = crypto.sign("RSA-SHA256", Buffer.from(body), k.private_key).toString("base64url");
  const j = await call(uri, {
    method: "POST",
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: body + "." + sig }),
  });
  return j.access_token;
}

exports.playKey = (home) => {
  try { return JSON.parse(fs.readFileSync(path.join(home, "publish.json"), "utf8")).key; }
  catch (e) { return process.env.HTML2APK_PLAY_KEY || ""; }
};

exports.publish = async (home, { key, track, draft }, step) => {
  if (!lastAab) throw new Error("Build with the AAB box ticked first.");
  if (!TRACKS.includes(track)) throw new Error("Unknown track: " + track);
  const file = path.resolve(String(key || "").replace(/^~(?=\/)/, require("os").homedir()));
  let k;
  try { k = JSON.parse(fs.readFileSync(file, "utf8")); }
  catch (e) { throw new Error("Cannot read the key file: " + file); }
  if (!k.client_email || !k.private_key) throw new Error("Not a service account key: " + file);
  fs.writeFileSync(path.join(home, "publish.json"), JSON.stringify({ key: file }), { mode: 0o600 });
  const { pkg, code } = lastInfo;

  step("Signing in to Google");
  const auth = { Authorization: "Bearer " + (await token(k)) };
  const json = { ...auth, "Content-Type": "application/json" };
  const root = "https://androidpublisher.googleapis.com/";
  const edits = root + API + pkg + "/edits";
  const id = (await call(edits, { method: "POST", headers: json, body: "{}" })).id;
  try {
    step("Uploading AAB (version " + code + ")");
    const up = await call(root + "upload/" + API + pkg + "/edits/" + id + "/bundles?uploadType=media", {
      method: "POST",
      headers: { ...auth, "Content-Type": "application/octet-stream" },
      body: fs.readFileSync(lastAab),
    });
    step("Releasing to " + track);
    await call(edits + "/" + id + "/tracks/" + track, {
      method: "PUT",
      headers: json,
      body: JSON.stringify({ track, releases: [{ versionCodes: [String(up.versionCode)], status: draft ? "draft" : "completed" }] }),
    });
    await call(edits + "/" + id + ":commit", { method: "POST", headers: auth });
  } catch (e) {
    await fetch(edits + "/" + id, { method: "DELETE", headers: auth }).catch(() => {});
    throw e;
  }
  return pkg + " version " + code + (draft ? " saved as draft on " : " sent to ") + track;
};
