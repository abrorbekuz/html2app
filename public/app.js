const $ = id => document.getElementById(id);
const durl = f => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = no; r.readAsDataURL(f); });
const b64 = async f => (await durl(f)).split(',')[1];
const APPID = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;

// ---------- tabs ----------
const TABS = ['1','2'];
function showTab(n) { TABS.forEach(m => { $('t'+m).classList.toggle('on', m===n); $('tab'+m).classList.toggle('on', m===n); }); render(); }
TABS.forEach(n => $('t'+n).onclick = () => showTab(n));

// ---------- icon studio ----------
const DENS = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 };
let fgImg = null, bgImg = null, fgURL = null, bgURL = null, defFg = null, resetIcon = false;
const DEF = { sh: 'squircle', bm: 'color' };
const val = n => { const e = document.querySelector('input[name=' + n + ']:checked'); return e ? e.value : DEF[n]; };
const adjusted = () => +$('scale').value !== 100 || +$('ox').value !== 0 || +$('oy').value !== 0;
const mk = s => { const c = document.createElement('canvas'); c.width = c.height = s; return c; };
async function toBitmap(b) {
  try { return await createImageBitmap(b); }
  catch (e) { const i = new Image(); i.src = URL.createObjectURL(b); await i.decode(); return i; }
}

// Image in a 108dp adaptive layer. Visible area is the center 72dp, safe zone is the center 66dp.
function place(ctx, img, size, k, ox, oy, cover) {
  const r = cover ? Math.max(size / img.width, size / img.height)
                  : Math.min(size * 0.61 / img.width, size * 0.61 / img.height);
  const w = img.width * r * k, h = img.height * r * k;
  ctx.drawImage(img, (size - w) / 2 + ox * size, (size - h) / 2 + oy * size, w, h);
}
function layer(kind, size) {
  const c = mk(size), x = c.getContext('2d'), def = !fgImg;
  if (kind === 'bg') {
    if (def) { x.fillStyle = '#ffffff'; x.fillRect(0, 0, size, size); } // Capacitor default background
    else if (val('bm') === 'image' && bgImg) place(x, bgImg, size, 1, 0, 0, true);
    else {
      let f = $('c1').value;
      if ($('grad').checked) { f = x.createLinearGradient(0, 0, size, size); f.addColorStop(0, $('c1').value); f.addColorStop(1, $('c2').value); }
      x.fillStyle = f; x.fillRect(0, 0, size, size);
    }
  } else if (def) { // default foreground also follows size and shift
    const w = size * $('scale').value / 100, px = (size - w) / 2 + $('ox').value / 100 * size, py = (size - w) / 2 + $('oy').value / 100 * size;
    if (defFg) x.drawImage(defFg, px, py, w, w);
    else { x.fillStyle = '#119eff'; x.beginPath(); x.arc(px + w / 2, py + w / 2, w * 0.2, 0, 7); x.fill(); } // placeholder
    if (kind === 'mono') { x.globalCompositeOperation = 'source-in'; x.fillStyle = '#000'; x.fillRect(0, 0, size, size); }
  } else {
    place(x, fgImg, size, $('scale').value / 100, $('ox').value / 100, $('oy').value / 100, false);
    if (kind === 'mono') { x.globalCompositeOperation = 'source-in'; x.fillStyle = '#000'; x.fillRect(0, 0, size, size); }
  }
  return c;
}
function clip(x, s, shape) {
  x.beginPath();
  if (shape === 'circle') x.arc(s / 2, s / 2, s / 2, 0, 7);
  else if (shape === 'square') x.rect(0, 0, s, s);
  else if (shape === 'rounded') x.roundRect(0, 0, s, s, s * 0.22);
  else { // squircle (superellipse)
    for (let i = 0; i <= 120; i++) { const t = i / 120 * 6.2832, c = Math.cos(t), n = Math.sin(t);
      const px = s / 2 + s / 2 * Math.sign(c) * Math.pow(Math.abs(c), 0.5), py = s / 2 + s / 2 * Math.sign(n) * Math.pow(Math.abs(n), 0.5);
      i ? x.lineTo(px, py) : x.moveTo(px, py); }
  }
  x.closePath(); x.clip();
}
// Legacy (pre-Android 8) icon: visible 72dp area of the layers, masked
function legacy(size, shape) {
  const S = Math.round(size * 1.5), comp = mk(S), cx = comp.getContext('2d');
  cx.drawImage(layer('bg', S), 0, 0); cx.drawImage(layer('fg', S), 0, 0);
  const c = mk(size), x = c.getContext('2d'); clip(x, size, shape);
  x.drawImage(comp, (S - size) / 2, (S - size) / 2, size, size, 0, 0, size, size);
  return c;
}
function paint(cv, shape, guide) {
  const s = cv.width, x = cv.getContext('2d'); x.clearRect(0, 0, s, s);
  x.drawImage(legacy(s, shape), 0, 0);
  if (guide) { x.save(); x.setLineDash([4, 4]); x.strokeStyle = 'rgba(255,255,255,.9)'; x.lineWidth = 1.5;
    x.beginPath(); x.arc(s / 2, s / 2, s * 66 / 72 / 2, 0, 7); x.stroke(); x.restore(); }
}
$('fg').onchange = async () => { const f = $('fg').files[0]; fgImg = f ? await toBitmap(f) : null; fgURL = f ? await durl(f) : null; resetIcon = !f; render(); };
$('bg').onchange = async () => { const f = $('bg').files[0]; bgImg = f ? await toBitmap(f) : null; bgURL = f ? await durl(f) : null; render(); };
$('tab2').addEventListener('input', () => {
  $('sv').textContent = $('scale').value; $('xv').textContent = $('ox').value; $('yv').textContent = $('oy').value;
  $('bmColor').hidden = val('bm') === 'image'; $('bmImage').hidden = val('bm') !== 'image';
  render();
});
document.querySelectorAll('.rs[data-r]').forEach(b => b.onclick = () => {
  const e = $(b.dataset.r); e.value = b.dataset.v; e.dispatchEvent(new Event('input', { bubbles: true }));
});
$('rdef').onclick = () => {
  fgImg = fgURL = null; $('fg').value = ''; resetIcon = true;
  $('scale').value = 100; $('ox').value = 0; $('oy').value = 0;
  $('tab2').dispatchEvent(new Event('input'));
};
// moving a slider back to normal must also replace a previously saved default-icon tweak
['scale', 'ox', 'oy'].forEach(id => $(id).addEventListener('input', () => { if (!fgImg) resetIcon = true; }));
async function loadDefault() {
  try { const r = await fetch('/default-icon?base=' + encodeURIComponent($('base').value.trim())); defFg = r.ok ? await toBitmap(await r.blob()) : null; }
  catch (e) { defFg = null; }
  render();
}

// ---------- minimal color picker (Photopea style) ----------
let T = null, H = 0, S = 1, V = 1, cur = [0, 0, 0];
const cl = n => Math.max(0, Math.min(1, n));
const h2 = n => Math.round(n).toString(16).padStart(2, '0');
function hsv2rgb(h, s, v) { const f = n => { const k = (n + h / 60) % 6; return v - v * s * Math.max(0, Math.min(k, 4 - k, 1)); }; return [f(5) * 255, f(3) * 255, f(1) * 255].map(Math.round); }
function rgb2hsv(r, g, b) { r /= 255; g /= 255; b /= 255; const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn; let h = 0;
  if (d) { if (mx === r) h = 60 * (((g - b) / d + 6) % 6); else if (mx === g) h = 60 * ((b - r) / d + 2); else h = 60 * ((r - g) / d + 4); }
  return [h, mx ? d / mx : 0, mx]; }
(() => { const x = $('huc').getContext('2d'), g = x.createLinearGradient(0, 0, 0, 200);
  for (let i = 0; i <= 6; i++) g.addColorStop(i / 6, 'hsl(' + i * 60 + ',100%,50%)'); x.fillStyle = g; x.fillRect(0, 0, 20, 200); })();
function drawSV() {
  const x = $('svc').getContext('2d'), c = hsv2rgb(H, 1, 1);
  x.fillStyle = 'rgb(' + c + ')'; x.fillRect(0, 0, 200, 200);
  let w = x.createLinearGradient(0, 0, 200, 0); w.addColorStop(0, '#fff'); w.addColorStop(1, 'rgba(255,255,255,0)'); x.fillStyle = w; x.fillRect(0, 0, 200, 200);
  let k = x.createLinearGradient(0, 0, 0, 200); k.addColorStop(0, 'rgba(0,0,0,0)'); k.addColorStop(1, '#000'); x.fillStyle = k; x.fillRect(0, 0, 200, 200);
}
function setField(el, v) { if (document.activeElement !== el) el.value = v; }
function sync() {
  const hex = '#' + cur.map(h2).join('');
  $('prev').style.background = hex;
  setField($('chex'), hex.slice(1)); setField($('cr'), cur[0]); setField($('cg'), cur[1]); setField($('cb'), cur[2]);
  $('svk').style.left = S * 200 + 'px'; $('svk').style.top = (1 - V) * 200 + 'px'; $('huk').style.top = H / 360 * 200 + 'px';
  if (T) { T.value = hex; T.style.background = hex; T.dispatchEvent(new Event('input', { bubbles: true })); }
}
function fromRGB(r, g, b) { cur = [r, g, b]; const n = rgb2hsv(r, g, b); if (n[1] > 0) H = n[0]; S = n[1]; V = n[2]; drawSV(); sync(); }
function drag(el, fn) { el.addEventListener('pointerdown', e => { el.setPointerCapture(e.pointerId); fn(e);
  const mv = ev => fn(ev); el.addEventListener('pointermove', mv);
  el.addEventListener('pointerup', () => el.removeEventListener('pointermove', mv), { once: true }); }); }
drag($('svc'), e => { const r = $('svc').getBoundingClientRect(); S = cl((e.clientX - r.left) / r.width); V = 1 - cl((e.clientY - r.top) / r.height); cur = hsv2rgb(H, S, V); sync(); });
drag($('huc'), e => { const r = $('huc').getBoundingClientRect(); H = cl((e.clientY - r.top) / r.height) * 360; drawSV(); cur = hsv2rgb(H, S, V); sync(); });
$('chex').oninput = () => { const v = $('chex').value; if (/^[0-9a-f]{6}$/i.test(v)) fromRGB(parseInt(v.slice(0, 2), 16), parseInt(v.slice(2, 4), 16), parseInt(v.slice(4), 16)); };
['cr', 'cg', 'cb'].forEach(id => $(id).oninput = () => { const n = i => Math.max(0, Math.min(255, +$(i).value || 0)); fromRGB(n('cr'), n('cg'), n('cb')); });
function openCP(t) { T = null; const v = t.value; fromRGB(parseInt(v.slice(1, 3), 16), parseInt(v.slice(3, 5), 16), parseInt(v.slice(5), 16)); T = t; $('cpop').hidden = false; }
$('cok').onclick = () => { $('cpop').hidden = true; T = null; };
$('cpop').onclick = e => { if (e.target === $('cpop')) $('cok').click(); };
['c1', 'c2'].forEach(i => { $(i).style.background = $(i).value; $(i).onclick = () => openCP($(i)); });

// Icon settings + source images, saved per app ID so they can be restored later
const iconState = () => fgImg || adjusted() ? { scale: $('scale').value, ox: $('ox').value, oy: $('oy').value, mono: $('mono').checked,
  bm: val('bm'), c1: $('c1').value, c2: $('c2').value, grad: $('grad').checked, sh: val('sh'), fg: fgURL, bg: bgURL } : null;
async function restoreIcon(s) {
  fgImg = bgImg = fgURL = bgURL = null; resetIcon = false; $('fg').value = ''; $('bg').value = '';
  const put = (k, v) => { const e = $(k); if (e.type === 'checkbox') e.checked = !!v; else e.value = v; };
  const s0 = s || { scale: 100, ox: 0, oy: 0, mono: false, grad: false, c1: '#176b45', c2: '#0b3a25', bm: 'color', sh: 'squircle' };
  ['scale', 'ox', 'oy', 'c1', 'c2'].forEach(k => put(k, s0[k]));
  put('mono', s0.mono); put('grad', s0.grad);
  $('c1').style.background = s0.c1; $('c2').style.background = s0.c2;
  const r1 = document.querySelector('input[name=bm][value=' + s0.bm + ']'); if (r1) r1.checked = true;
  const r2 = document.querySelector('input[name=sh][value=' + s0.sh + ']'); if (r2) r2.checked = true;
  if (s && s.fg) { fgURL = s.fg; fgImg = await toBitmap(await (await fetch(s.fg)).blob()); }
  if (s && s.bg) { bgURL = s.bg; bgImg = await toBitmap(await (await fetch(s.bg)).blob()); }
  $('tab2').dispatchEvent(new Event('input'));
}

// ---------- plugins (textarea + quick add buttons) ----------
const KNOWN = ['@capacitor/action-sheet','@capacitor/app','@capacitor/app-launcher','@capacitor/browser','@capacitor/camera','@capacitor/clipboard',
  '@capacitor/device','@capacitor/dialog','@capacitor/filesystem','@capacitor/geolocation','@capacitor/haptics','@capacitor/keyboard',
  '@capacitor/local-notifications','@capacitor/motion','@capacitor/network','@capacitor/preferences','@capacitor/push-notifications',
  '@capacitor/screen-orientation','@capacitor/screen-reader','@capacitor/share','@capacitor/splash-screen','@capacitor/status-bar',
  '@capacitor/text-zoom','@capacitor/toast'];
const pk = s => s.replace(/^(@?[^@]+)@.*$/, '$1');
const plist = () => $('plugins').value.split(/[\s,]+/).filter(Boolean);
function setPl(a) { $('plugins').value = Array.from(new Set(a)).join('\n'); chips(); }
function togglePl(p, on) {
  setPl(plist().filter(x => pk(x) !== p).concat(on ? [p] : []));
  document.querySelectorAll('[data-pl="' + p + '"]').forEach(e => e.checked = on);
}
function chips() {
  const on = plist().map(pk); $('chips').innerHTML = '';
  KNOWN.forEach(n => { const b = document.createElement('button'); b.type = 'button';
    b.className = 'chip' + (on.includes(n) ? ' on' : ''); b.textContent = (on.includes(n) ? '\u2713 ' : '+ ') + n.replace('@capacitor/', '');
    b.onclick = () => togglePl(n, !on.includes(n)); $('chips').appendChild(b); });
}
$('plugins').oninput = chips;
document.querySelectorAll('[data-pl]').forEach(e => e.onchange = () => togglePl(e.dataset.pl, e.checked));
chips();

// ---------- config (every field with data-c is saved per app) ----------
const CF = () => Array.from(document.querySelectorAll('[data-c]'));
const dig = (o, p) => p.split('.').reduce((t, k) => t && t[k], o);
function getCfg() {
  const o = {};
  CF().forEach(e => { const p = e.dataset.c.split('.'); let t = o;
    p.slice(0, -1).forEach(k => { t = t[k] = t[k] || {}; });
    t[p[p.length - 1]] = e.type === 'checkbox' ? e.checked : e.type === 'number' ? +e.value : e.value; });
  return o;
}
const DEFCFG = getCfg();
function setCfg(c) {
  CF().forEach(e => { let v = dig(c, e.dataset.c); if (v === undefined) v = dig(DEFCFG, e.dataset.c);
    if (e.type === 'checkbox') e.checked = !!v; else e.value = v == null ? '' : v; });
}

// ---------- base project + saved app ----------
let hasSaved = false, lastTried = null;
async function loadState(base, first) {
  try {
    const s = await (await fetch('/state' + (base ? '?base=' + encodeURIComponent(base) : ''))).json();
    if (!base) { $('base').value = s.base; if (first && s.lastApp) $('appId').value = s.lastApp; }
    $('baseSt').textContent = s.ready
      ? 'Base ready' + (s.plugins.length ? ' (plugins: ' + s.plugins.join(', ') + ')' : '') + '. Builds reuse it, so they are fast. Stored globally in ' + s.home + '.'
      : 'No base here yet. The first build creates it (several minutes), after that builds take seconds.';
    loadDefault();
  } catch (e) {}
}
async function loadApp(id) {
  lastTried = id;
  try {
    const a = await (await fetch('/app?id=' + encodeURIComponent(id))).json();
    if (!a.name) { hasSaved = false; $('savedSt').textContent = ''; return; }
    $('name').value = a.name; $('plugins').value = (a.plugins || []).join('\n'); chips();
    setCfg(a.config || {});
    const f = a.files || []; hasSaved = f.length > 0;
    $('savedSt').textContent = hasSaved ? 'Saved web files from the last build: ' + f.length + ' (' + f.slice(0, 5).join(', ') + (f.length > 5 ? ', ...' : '') + '). Leave the pickers empty to reuse them.' : '';
    await restoreIcon(a.icon);
  } catch (e) {}
}
$('base').onchange = async () => {
  const b = $('base').value.trim();
  try { await fetch('/setbase', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ base: b }) }); } catch (e) {}
  loadState(b);
};
let tm = null;
$('appId').oninput = () => { clearTimeout(tm); tm = setTimeout(() => { const id = $('appId').value.trim(); if (APPID.test(id) && id !== lastTried) loadApp(id); }, 400); };
(async () => { await loadState('', true); await loadApp($('appId').value.trim()); })();

// ---------- icons for build ----------
async function icons() {
  if (!fgImg && !(defFg && adjusted())) return resetIcon ? { reset: true } : null; // null: keep this app's saved icon, or default
  const items = Object.entries(DENS).map(([d, m]) => {
    const it = { d,
      fg: layer('fg', 108 * m).toDataURL().split(',')[1],
      bg: layer('bg', 108 * m).toDataURL().split(',')[1],
      full: legacy(48 * m, val('sh')).toDataURL().split(',')[1],
      round: legacy(48 * m, 'circle').toDataURL().split(',')[1] };
    if ($('mono').checked) it.mono = layer('mono', 108 * m).toDataURL().split(',')[1];
    return it;
  });
  return { mono: $('mono').checked, items, play: legacy(512, val('sh')).toDataURL().split(',')[1] };
}

// ---------- build ----------
async function stream(res) {
  const reader = res.body.getReader(), dec = new TextDecoder();
  for (;;) { const { done, value } = await reader.read(); if (done) break; $('log').textContent += dec.decode(value, { stream: true }); $('log').scrollTop = 1e9; }
}
$('go').onclick = async () => {
  $('go').disabled = true; $('log').textContent = ''; $('status').textContent = 'Building. The first time can take several minutes.';
  try {
    let files = [];
    if ($('folder').files.length) for (const f of $('folder').files) files.push({ path: f.webkitRelativePath.split('/').slice(1).join('/'), data: await b64(f) });
    else if ($('single').files[0]) files = [{ path: 'index.html', data: await b64($('single').files[0]) }];
    if (files.length && !files.some(f => f.path === 'index.html')) throw new Error('Pick an HTML file, or a folder with index.html at the top level.');
    if (!files.length && !hasSaved) throw new Error('Pick an HTML file, or a folder with index.html at the top level.');
    const res = await fetch('/build', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: $('name').value, appId: $('appId').value, files, icons: await icons(), iconState: iconState(), config: getCfg(),
        base: $('base').value.trim(), plugins: plist(), release: $('release').checked }) });
    await stream(res); loadState($('base').value.trim());
    if ($('log').textContent.includes('BUILD_OK')) {
      hasSaved = true; if (files.length) $('savedSt').textContent = 'Saved web files from this build: ' + files.length + '.';
      $('status').innerHTML = '<a href="/apk" download="app.apk">Download APK</a> &nbsp;|&nbsp; <a href="#" id="inst">Install on phone</a>'
        + ($('release').checked ? ' &nbsp;|&nbsp; <a href="/aab" download>Download AAB</a> &nbsp;|&nbsp; <button type="button" id="pub">Push to Play Store</button> <span id="pubSt" role="status"></span>' : '');
      if ($('pub')) $('pub').onclick = publish;
      $('inst').onclick = async e => { e.preventDefault(); $('inst').textContent = 'Installing...';
        try { await stream(await fetch('/install', { method: 'POST' })); } catch (x) { $('log').textContent += '\n' + x.message; }
        $('inst').textContent = 'Install on phone'; };
    }
    else $('status').textContent = 'Build failed. Check the log below.';
  } catch (e) { $('status').textContent = e.message; }
  $('go').disabled = false;
};

// ---------- phone preview ----------
const field = k => document.querySelector('[data-c="' + k + '"]');
const color = (k, d) => /^#[0-9a-f]{6}$/i.test(field(k).value) ? field(k).value : d;
const phone = $('phone'), home = $('home'), splash = $('splash'), web = $('web');
let screen = home, timer, fallback, tapped = 'circle', pages = ['index.html'], store;

const launchers = ['circle', 'squircle', 'rounded', 'square'].map(sh => {
  const b = document.createElement('button'), icon = mk(112), label = document.createElement('span');
  b.type = 'button'; b.className = 'launcher'; b.title = 'Open app'; b.append(icon, label);
  b.onclick = () => { tapped = sh; paint($('splashIcon'), sh); launch(); };
  home.append(b);
  return { sh, icon, label };
});

function chrome() {
  const on = field('status.on').checked, running = screen === web, overlay = on && field('status.overlay').checked;
  const bg = screen === splash ? color('splash.bg', '#ffffff') : color('status.bg', on ? '#000000' : '#14251c');
  const [r, g, b] = [1, 3, 5].map(i => parseInt(bg.slice(i, i + 2), 16));
  const style = running && on ? field('status.style').value : 'DEFAULT';
  $('bar').style.background = running && overlay ? 'transparent' : bg;
  $('bar').style.color = style === 'DARK' ? '#fff' : style === 'LIGHT' ? '#000' : r * .3 + g * .6 + b * .1 > 140 ? '#000' : '#fff';
  splash.style.background = color('splash.bg', '#ffffff');
  $('bar').hidden = $('cam').hidden = screen === home;
  phone.classList.toggle('athome', screen === home);
  phone.classList.toggle('overlay', overlay);
}

function render() {
  const name = $('name').value || 'My App';
  for (const l of launchers) { paint(l.icon, l.sh); l.label.textContent = name; }
  paint($('splashIcon'), tapped);
  paint($('big'), 'rounded', $('tab2').classList.contains('on') && $('guide').checked);
  $('bigName').textContent = name;
  $('iconSt').textContent = fgImg ? 'Custom icon'
    : defFg ? 'Capacitor default icon (pick a foreground image to customise)'
    : 'Placeholder shown. The real Capacitor default icon appears after the first build.';
  chrome();
}

function show(s) {
  clearTimeout(timer); clearTimeout(fallback);
  screen = s;
  [home, splash, web].forEach(x => x.hidden = x !== s);
  if (s === home) web.srcdoc = '';
  chrome();
}

const picked = () => {
  const files = {};
  for (const f of $('folder').files) files[f.webkitRelativePath.split('/').slice(1).join('/')] = f;
  if (!$('folder').files.length && $('single').files[0]) files['index.html'] = $('single').files[0];
  return files;
};

// runs inside the preview frame: keeps history and storage, reports link taps
function inside(init) {
  const send = (d) => parent.postMessage(d, "*");
  for (const n of ["localStorage", "sessionStorage"]) {
    const m = new Map(Object.entries(init[n])),
      save = () => send({ store: n, data: Object.fromEntries(m) });
    Object.defineProperty(window, n, {
      value: {
        getItem: (k) => (m.has(k) ? m.get(k) : null),
        setItem: (k, v) => {
          m.set(k, String(v));
          save();
        },
        removeItem: (k) => {
          m.delete(k);
          save();
        },
        clear: () => {
          m.clear();
          save();
        },
      },
    });
  }
  const trail = [];
  let state = null;
  const goBack = () => {
    const t = trail.pop();
    if (!t) return send({ back: true });
    send({ handled: true });
    if ("hash" in t) location.hash = t.hash;
    else {
      state = t.state;
      dispatchEvent(new PopStateEvent("popstate", { state }));
    }
  };
  history.pushState = (s) => {
    trail.push({ state });
    state = s;
  };
  history.replaceState = (s) => {
    state = s;
  };
  history.back = goBack;
  addEventListener("message", (e) => {
    if (e.source === parent && e.data === "back") goBack();
  });
  addEventListener("click", (e) => {
    const a = e.target.closest && e.target.closest("a[href]");
    const h = a && a.getAttribute("href");
    if (!h || e.defaultPrevented || h.startsWith("javascript:")) return;
    e.preventDefault();
    if (h[0] === "#") {
      trail.push({ hash: location.hash });
      location.hash = h;
    } else if (!/^([a-z][a-z0-9+.-]*:|\/\/)/i.test(h)) send({ go: h });
  });
  addEventListener("submit", (e) => {
    if (e.defaultPrevented) return;
    e.preventDefault();
    const to = e.target.getAttribute("action");
    if (to) send({ go: to });
  });
}

const page = async (name = "index.html") => {
  const files = picked();
  if (!files[name])
    return '<p style="font:16px system-ui;padding:3rem 1rem">Pick your HTML file or folder, then open the app again.</p>';
  const path = (ref, from) => {
    const u = new URL(ref, "http://app/" + from);
    return u.host === "app" ? decodeURIComponent(u.pathname.slice(1)) : null;
  };
  const css = async (text, from) => {
    for (const m of [...text.matchAll(/url\(\s*['"]?([^'")]+)['"]?\s*\)/g)]) {
      const f = files[path(m[1], from)];
      if (f) text = text.split(m[0]).join('url("' + (await durl(f)) + '")');
    }
    return text;
  };
  const doc = new DOMParser().parseFromString(
    await files[name].text(),
    "text/html",
  );
  for (const e of doc.querySelectorAll("style"))
    e.textContent = await css(e.textContent, name);
  for (const e of doc.querySelectorAll("link[rel=stylesheet][href]")) {
    const p = path(e.getAttribute("href"), name);
    if (files[p]) {
      const s = doc.createElement("style");
      s.textContent = await css(await files[p].text(), p);
      e.replaceWith(s);
    }
  }
  for (const e of doc.querySelectorAll("[src]")) {
    const f = files[path(e.getAttribute("src"), name)];
    if (f) e.setAttribute("src", await durl(f));
  }
  const shim = doc.createElement("script");
  shim.textContent =
    "(" + inside + ")(" + JSON.stringify(store).replace(/</g, "\\u003c") + ")";
  doc.head.prepend(shim);
  return "<!doctype html>" + doc.documentElement.outerHTML;
};
const load = async () => { web.srcdoc = await page(pages[pages.length - 1]); };
async function start() {
  pages = ['index.html'];
  store = { localStorage: {}, sessionStorage: {} };
  show(web);
  await load();
}
function launch() {
  const on = field('splash.on').checked;
  show(splash);
  $('spin').hidden = !on || !field('splash.spinner').checked;
  splash.onclick = null;
  if (!on) timer = setTimeout(start, 300);
  else if (field('splash.autoHide').checked) timer = setTimeout(start, +field('splash.duration').value || 0);
  else splash.onclick = start; // the real app calls SplashScreen.hide()
}
function leave() {
  if (pages.length > 1) { pages.pop(); load(); } else show(home);
}
$('back').onclick = () => {
  if (screen !== web) return show(home);
  clearTimeout(fallback);
  fallback = setTimeout(leave, 300); // in case the page cannot answer
  web.contentWindow.postMessage('back', '*');
};
addEventListener('message', e => {
  if (e.source !== web.contentWindow || !e.data) return;
  const d = e.data;
  if (d.store === 'localStorage' || d.store === 'sessionStorage') store[d.store] = d.data;
  if (d.handled || d.back) clearTimeout(fallback);
  if (d.back) leave();
  if (typeof d.go !== 'string') return;
  const u = new URL(d.go, 'http://app/' + pages[pages.length - 1]);
  let name = decodeURIComponent(u.pathname.slice(1));
  if (!name || name.endsWith('/')) name += 'index.html';
  if (u.host === 'app' && picked()[name]) { pages.push(name); load(); }
});
document.addEventListener('input', render);
document.addEventListener('change', e => (e.target.id === 'folder' || e.target.id === 'single') ? show(home) : render());
show(home);
render();
fetch('/doctor').then(r => r.json()).then(d => {
  const miss = [!d.java && 'Java (JDK 21)', !d.sdk && 'Android SDK'].filter(Boolean);
  if (miss.length) alert('Missing before you can build: ' + miss.join(', '));
});

// ---------- publish to Google Play ----------
fetch('/playkey').then(r => r.json()).then(d => { $('pkey').value = d.key; });
async function publish() {
  const key = $('pkey').value.trim(), track = $('track').value, draft = $('draft').checked;
  if (!key) { $('play').open = true; $('pkey').focus(); $('pubSt').textContent = 'Enter the key file path first.'; return; }
  if (track === 'production' && !draft && !confirm('Release to all users on Google Play?')) return;
  $('pub').disabled = $('go').disabled = true;
  $('log').textContent = ''; $('pubSt').textContent = 'Publishing to ' + track + '...';
  try {
    await stream(await fetch('/publish', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key, track, draft }) }));
    const out = $('log').textContent.trim().split('\n');
    $('pubSt').textContent = out.at(-1) === 'PUBLISH_OK' ? 'Published: ' + out.at(-2) : out.at(-1);
  } catch (e) { $('pubSt').textContent = e.message; }
  $('pub').disabled = $('go').disabled = false;
}
