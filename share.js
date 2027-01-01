// Sends files and text straight from one browser to another (WebRTC data channel).
// api.php only helps the two find each other; it never sees a file.
'use strict';

const STUN = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }];
const MB = 1024 * 1024;
const BIG = 200 * MB;      // from here a received file is written to disk while it arrives
const QUEUE = 1 * MB;      // most data waiting in the browser's send queue
const WINDOW = 32 * MB;    // most data sent but not yet stored on the other side
const MAX_TEXT = 10000;
const MAX_FILES = 1000;
const TRIES = 3;           // connections the sender tries before giving up
const NO_ROUTE = 'The two devices could not reach each other.';
const NO_ROUTE_LAST = `The two devices could not reach each other, even after ${TRIES} tries. Some phone hotspots and office Wi-Fi networks block this. Try again, or use another Wi-Fi.`;

const $ = id => document.getElementById(id);
// A phone stops a page in the background (another app, a locked screen) within seconds, and a
// transfer with it. A break up to AWAY_GRACE ms after the page was back is put down to that too.
const AWAY_GRACE = 30000;
const BROKE = 'The connection broke.', LEFT = 'The other device left.';
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
function make(tag, cls = '', text = '') {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text) el.textContent = text;
  return el;
}
function button(label, cls, action) {
  const el = make('button', cls, label);
  el.type = 'button';
  el.onclick = action;
  return el;
}
const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
function size(bytes) {
  if (bytes < 1024) return count(Math.round(bytes), 'byte');
  const units = ['KB', 'MB', 'GB', 'TB'];
  let i = -1;
  do { bytes /= 1024; i++; } while (bytes >= 999.5 && i < 3);
  return `${bytes >= 100 || i === 0 ? Math.round(bytes) : bytes.toFixed(1)} ${units[i]}`;
}
const duration = s => s < 60 ? `${Math.max(1, Math.round(s))} sec` : s < 3600 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} hours`;

/* ---------- This device ---------- */

const random = () => [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('');
const pick = list => list[Math.floor(Math.random() * list.length)];
// Storage can be switched off in the browser; the page works without it.
const load = (area, key) => { try { return window[area].getItem(key); } catch { return null; } };
const store = (area, key, value) => { try { window[area].setItem(key, value); } catch {} };

const FIRST = ['Garam', 'Masala', 'Kadak', 'Meetha', 'Tez', 'Mast', 'Chatpata', 'Desi'];
const LAST = ['Samosa', 'Chai', 'Jalebi', 'Vada Pav', 'Pakoda', 'Kulfi', 'Paratha', 'Lassi'];
const randomName = () => `${pick(FIRST)} ${pick(LAST)}`;

function describe(agent) {
  const system = [[/iPhone/, 'iPhone'], [/iPad/, 'iPad'], [/Android/, 'Android'], [/Windows/, 'Windows'], [/Mac OS/, 'Mac'], [/CrOS/, 'Chromebook'], [/Linux/, 'Linux']];
  const browser = [[/Edg/, 'Edge'], [/OPR/, 'Opera'], [/SamsungBrowser/, 'Samsung Internet'], [/Firefox|FxiOS/, 'Firefox'], [/Chrome|CriOS/, 'Chrome'], [/Safari/, 'Safari']];
  const find = list => list.find(([pattern]) => pattern.test(agent))?.[1];
  return [find(system), find(browser)].filter(Boolean).join(' · ') || 'Browser';
}

// The id lives as long as the tab, so that a reload keeps the code and the joined
// devices. It is taken out while in use: a duplicated tab must not share it.
const me = (() => {
  let saved = null;
  try { saved = JSON.parse(load('sessionStorage', 'share')); } catch {}
  store('sessionStorage', 'share', '');
  if (!/^[a-f0-9]{32}$/.test(saved?.id) || !/^[a-f0-9]{32}$/.test(saved?.key)) saved = { id: random(), key: random() };
  const name = load('localStorage', 'shareName') || randomName();
  store('localStorage', 'shareName', name);
  return { id: saved.id, key: saved.key, name, kind: describe(navigator.userAgent) };
})();

/* ---------- Talking to the server ---------- */

async function api(action, extra = {}) {
  const response = await fetch('api.php', { method: 'POST', cache: 'no-store', body: JSON.stringify({ do: action, id: me.id, key: me.key, ...extra }) });
  const data = await response.json().catch(() => ({ error: 'The server did not answer properly.' }));
  if (!response.ok || data.error) throw new Error(data.error || 'Server error.');
  return data;
}

let timer = 0, polling = false, again = false, failures = 0, paused = false;
let lastUse = Date.now(); // when someone last did something here
let connecting = 0;       // connections being set up: ask more often

// The free host allows a limited number of requests a day, so an unused page asks less.
function pollDelay() {
  if (connecting) return 1000;
  if (document.hidden || busy()) return 8000;
  return Date.now() - lastUse < 3 * 60e3 ? 2000 : 5000;
}
function pollSoon() {
  if (paused) return;
  if (polling) { again = true; return; }
  clearTimeout(timer);
  poll();
}
async function poll() {
  polling = true;
  again = false;
  try {
    const answer = await api('poll', { name: me.name, kind: me.kind });
    failures = 0;
    showStatus('');
    showCode(answer.code);
    showDevices(answer.devices);
    for (const message of answer.messages) receiveSignal(message.from, message.data);
    await joinFromLink();
  } catch (e) {
    if (++failures >= 3) showStatus(`Trying to reach the server again. ${e.message}`);
  }
  polling = false;
  if (Date.now() - lastUse > 30 * 60e3 && !busy() && !connecting) {
    paused = true;
    $('paused').hidden = false;
    showDevices([]);
    return;
  }
  timer = setTimeout(poll, failures ? Math.min(30e3, 1500 * 2 ** failures) : again ? 50 : pollDelay());
}
function used() {
  lastUse = Date.now();
  if (!paused) return;
  paused = false;
  $('paused').hidden = true;
  pollSoon();
}
function showStatus(text) { $('status').textContent = text; $('status').hidden = !text; }

/* ---------- Joining by code ---------- */

let shownCode = '';
function showCode(code) {
  if (code === shownCode) return;
  shownCode = code;
  $('code').textContent = `${code.slice(0, 3)} ${code.slice(3)}`;
  // A query, not a #hash: the host's browser check drops a hash on the first visit.
  const link = new URL('.', location.href);
  link.search = '?c=' + code;
  const qr = qrcode(0, 'M');
  qr.addData(link.href);
  qr.make();
  const n = qr.getModuleCount();
  let path = '';
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (qr.isDark(y, x)) path += `M${x + 3} ${y + 3}h1v1h-1z`;
  $('qr').setAttribute('viewBox', `0 0 ${n + 6} ${n + 6}`);
  $('qr').lastElementChild.setAttribute('d', path);
}

function joinNote(text, bad) { $('joinNote').textContent = text; $('joinNote').className = bad ? 'note bad' : 'note ok'; }
async function join(code) {
  used();
  $('join').disabled = true;
  try {
    const { name } = await api('join', { code });
    joinNote(`Joined with ${name}. You can send both ways now.`);
    $('joinCode').value = '';
    pollSoon();
  } catch (e) { joinNote(e.message, true); }
  $('join').disabled = false;
}

let linkCode = new URLSearchParams(location.search).get('c');
async function joinFromLink() {
  if (linkCode === null) return;
  const code = linkCode;
  linkCode = null;
  if (/^\d{6}$/.test(code)) await join(code);
}

/* ---------- Scanning the other device's QR code (phones) ---------- */

// The code in a scanned QR: our link with ?c=, or the 6 digits alone.
function codeFrom(text) {
  text = String(text).trim();
  if (/^\d{3} ?\d{3}$/.test(text)) return text.replace(' ', '');
  try {
    const url = new URL(text);
    const code = url.searchParams.get('c');
    if (/share-karo/i.test(url.pathname) && /^\d{6}$/.test(code)) return code;
  } catch {}
  return null;
}

// Gives a function that reads a QR code from the video, or null. Android Chrome has a
// reader built in; elsewhere, such as on iPhones, jsQR.js is loaded the first time.
let reader = null;
function qrReader() {
  return reader ||= (async () => {
    try {
      if ((await BarcodeDetector.getSupportedFormats()).includes('qr_code')) {
        const detector = new BarcodeDetector({ formats: ['qr_code'] });
        return async video => (await detector.detect(video))[0]?.rawValue;
      }
    } catch {}
    if (!window.jsQR) await new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'jsQR.js?v=1';
      script.onload = resolve;
      script.onerror = reject;
      document.head.append(script);
    });
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d', { willReadFrequently: true });
    let middle = false;
    return async video => {
      const vw = video.videoWidth, vh = video.videoHeight;
      if (!vw || !vh) return null;
      // the whole picture made smaller, or (every other time) its middle at full size, where a far code is
      middle = !middle;
      const side = Math.min(vw, vh) * 0.55;
      const [sx, sy, sw, sh] = middle ? [(vw - side) / 2, (vh - side) / 2, side, side] : [0, 0, vw, vh];
      const scale = Math.min(1, 960 / Math.max(sw, sh));
      canvas.width = Math.round(sw * scale);
      canvas.height = Math.round(sh * scale);
      context.drawImage(video, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
      const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
      return jsQR(data, canvas.width, canvas.height, { inversionAttempts: 'dontInvert' })?.data;
    };
  })().catch(error => { reader = null; throw error; });
}

let scanning = null; // { stream, timer, cams, cam } while the camera is on
// Phones have several back cameras (main, ultra wide for close up, zoom). iPhones also offer one
// that switches between them by itself ("Back Triple Camera" or "Back Dual Wide Camera"), as the
// phone's own camera app does: that one is chosen first. A camera picked with Switch is remembered.
const openCamera = id => navigator.mediaDevices.getUserMedia({ audio: false,
  video: { ...(id ? { deviceId: { exact: id } } : { facingMode: 'environment' }), width: { ideal: 1920 }, height: { ideal: 1080 } } });
async function backCameras() {
  const all = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'videoinput' && d.deviceId);
  const back = all.filter(d => !/front|user|facetime|selfie/i.test(d.label));
  return back.length ? back : all;
}
function lensName(label, i) {
  if (/triple|dual/i.test(label)) return 'Auto';
  if (/ultra ?wide/i.test(label)) return 'Close up';
  if (/tele/i.test(label)) return 'Zoom lens';
  if (/^back camera$/i.test(label)) return 'Main';
  return `Camera ${i + 1}`;
}
function showCamTools() {
  const track = scanning?.stream.getVideoTracks()[0];
  if (!track) return;
  const { cams, cam } = scanning;
  $('camSwitch').hidden = cams.length < 2;
  $('camName').textContent = `Camera: ${lensName(cams[cam]?.label || '', cam)}`;
  // zoom, where the browser lets a page zoom (Android Chrome)
  const now = track.getSettings?.().zoom || 1, levels = zoomLevels(track);
  $('zoomBtns').hidden = levels.length < 2;
  $('zoomBtns').innerHTML = levels.map(z => `<button type="button" class="plain" data-zoom="${z}" aria-pressed="${Math.abs(z - now) < 0.25}">${z}×</button>`).join('');
  $('camTools').hidden = $('camSwitch').hidden && $('zoomBtns').hidden;
}
async function useCamera(i) {
  const mine = scanning, cam = mine.cams[i];
  mine.switching = true;
  try {
    mine.stream.getTracks().forEach(track => track.stop());
    const stream = await openCamera(cam.deviceId);
    if (scanning !== mine) { stream.getTracks().forEach(track => track.stop()); return; }
    Object.assign(mine, { stream, cam: i });
    $('scanVideo').srcObject = stream;
    await $('scanVideo').play();
    steer('continuous');
    showCamTools();
  } finally { mine.switching = false; }
}

/* Switching by itself, as the phone's camera app does. Android browsers show each lens as its own
   camera and do not say which is which, so the page compares them: when no code is read within a
   few seconds, it looks through every back camera once and stays on the one with the sharpest
   picture; then it zooms 2x, then 4x, then back. When that lens later gets much less sharp (the phone
   moved nearer or further), it looks through the cameras again. Reading goes on the whole time, so
   the first camera that reads the code wins. Pressing Camera or a zoom button hands the choice to
   the person. iPhones' Auto camera changes lens by itself, so there only the zoom part runs. */
const SETTLE = 2500;        // ms a new lens or zoom gets to focus before it is judged
const FOCUSING = 1000;      // the first ms of a lens are not measured (still focusing)
const sharpCanvas = Object.assign(document.createElement('canvas'), { width: 160, height: 160 });
function sharpness(video) {
  const vw = video.videoWidth, vh = video.videoHeight;
  if (!vw || !vh) return 0;
  const side = Math.min(vw, vh) * 0.4, g = sharpCanvas.getContext('2d', { willReadFrequently: true });
  g.drawImage(video, (vw - side) / 2, (vh - side) / 2, side, side, 0, 0, 160, 160);
  const d = g.getImageData(0, 0, 160, 160).data, grey = new Float32Array(160 * 160);
  for (let i = 0; i < grey.length; i++) grey[i] = 0.3 * d[i * 4] + 0.59 * d[i * 4 + 1] + 0.11 * d[i * 4 + 2];
  let sum = 0, sq = 0, n = 0;
  for (let y = 1; y < 159; y++) for (let x = 1; x < 159; x++) {
    const c = y * 160 + x, l = 4 * grey[c] - grey[c - 1] - grey[c + 1] - grey[c - 160] - grey[c + 160];
    sum += l; sq += l * l; n++;
  }
  return sq / n - (sum / n) ** 2;
}
function zoomLevels(track) {
  const range = track?.getCapabilities?.().zoom;
  return range && range.max >= 1.5 ? [...new Set([Math.max(1, range.min), 2, 4].filter(z => z >= range.min && z <= range.max))] : [];
}
function hunt() {
  const sc = scanning;
  if (!sc || sc.manual || sc.switching) return;
  const now = performance.now(), track = sc.stream.getVideoTracks()[0];
  const levels = zoomLevels(track), z = track.getSettings?.().zoom || 1, step = levels.findIndex(l => Math.abs(l - z) < 0.25);
  // a: since = when this lens or zoom began; sharp = sharpest picture of each camera in this round;
  // todo = cameras still to look at; kept = sharpness of the chosen camera when chosen
  const a = sc.auto ||= { since: now, sharp: {}, todo: null, kept: null };
  // lenses are compared without zoom
  if (now - a.since > FOCUSING && step <= 0) a.sharp[sc.cam] = Math.max(a.sharp[sc.cam] || 0, sharpness($('scanVideo')));
  if (now - a.since < SETTLE) return;
  const lenses = sc.cams.length > 1 && !/triple|dual/i.test(sc.cams[sc.cam]?.label || '');
  const go = i => { a.since = now; useCamera(i).catch(() => {}); };
  if (lenses && !a.todo && step <= 0 && (a.kept == null || a.sharp[sc.cam] < a.kept * 0.5)) {
    // start a round: look at every other back camera
    const here = a.sharp[sc.cam] || 0;
    a.sharp = { [sc.cam]: here };
    a.todo = sc.cams.map((c, i) => i).filter(i => i !== sc.cam);
  }
  if (a.todo) {
    if (a.todo.length) return go(a.todo.shift());
    // round over: go to the sharpest camera, unless this one is nearly as sharp (a switch costs a second or two)
    let best = +Object.entries(a.sharp).sort((x, y) => y[1] - x[1])[0][0];
    if ((a.sharp[sc.cam] || 0) >= a.sharp[best] * 0.8) best = sc.cam;
    a.todo = null; a.kept = a.sharp[best];
    if (best !== sc.cam) return go(best);
  }
  // the lens is settled: measure it afresh from now on, and try the next zoom step
  a.since = now;
  a.sharp[sc.cam] = 0;
  if (levels.length > 1) track.applyConstraints({ advanced: [{ zoom: levels[(step + 1) % levels.length] }] }).then(showCamTools, () => {});
}
$('camSwitch').onclick = async () => {
  if (!scanning || scanning.cams.length < 2) return;
  scanning.manual = true;
  const i = (scanning.cam + 1) % scanning.cams.length;
  try { await useCamera(i); try { localStorage.setItem('scan-camera', scanning.cams[i].label); } catch {} }
  catch { scanNote('That camera could not start. Switch again, or type the code.', true); }
};
$('zoomBtns').onclick = async e => {
  const b = e.target.closest('button'), track = scanning?.stream.getVideoTracks()[0];
  if (!b || !track) return;
  scanning.manual = true;
  try { await track.applyConstraints({ advanced: [{ zoom: +b.dataset.zoom }] }); } catch {}
  showCamTools();
};
function scanNote(text, bad) { $('scanNote').textContent = text; $('scanNote').className = bad ? 'bad' : ''; }
async function startScan() {
  used();
  $('scanner').hidden = false;
  $('scanClose').focus();
  $('camTools').hidden = true;
  scanNote('Point the camera at the QR code on the other device, about a hand away. Tap the picture to focus.');
  try {
    // HD, so that the code can be read from further away, where the camera focuses better.
    let stream = await openCamera();
    if ($('scanner').hidden) { stream.getTracks().forEach(track => track.stop()); return; }
    // the names of the cameras are known only now that the camera is allowed
    let cams = [];
    try { cams = await backCameras(); } catch {}
    const open = stream.getVideoTracks()[0].getSettings?.().deviceId;
    let saved = null; try { saved = localStorage.getItem('scan-camera'); } catch {}
    const best = cams.find(c => c.label && c.label === saved) || cams.find(c => /triple|dual wide/i.test(c.label)) || cams.find(c => /dual/i.test(c.label));
    if (best && best.deviceId !== open) {
      try { const other = await openCamera(best.deviceId); stream.getTracks().forEach(track => track.stop()); stream = other; } catch {}
    }
    if ($('scanner').hidden) { stream.getTracks().forEach(track => track.stop()); return; }
    const now = stream.getVideoTracks()[0].getSettings?.().deviceId;
    scanning = { stream, cams, cam: Math.max(0, cams.findIndex(c => c.deviceId === now)) };
    const mine = scanning;
    mine.hunter = setInterval(hunt, 700);
    $('scanVideo').srcObject = stream;
    await $('scanVideo').play();
    steer('continuous');
    showCamTools();
    if (!$('camTools').hidden) scanNote('Point the camera at the QR code on the other device, about a hand away. Tap the picture to focus. If the code is not read, the camera tries another lens and zoom by itself.');
    const read = await qrReader();
    if (scanning === mine) look(read);
  } catch (e) {
    if ($('scanner').hidden) return;
    stopCamera();
    scanNote(e.name === 'NotAllowedError' ? 'The camera is blocked for this page. Allow it in the browser settings, or type the code instead.'
      : e.name === 'NotFoundError' ? 'No camera was found. Type the code instead.'
      : 'The camera could not start. Type the code instead.', true);
  }
}
async function look(read) {
  const mine = scanning;
  let text = null;
  try { text = await read($('scanVideo')); } catch {}
  if (!scanning || scanning !== mine) return;
  const code = text && codeFrom(text);
  if (code) {
    const lens = scanning.cams[scanning.cam]?.label;
    if (lens && scanning.cams.length > 1) try { localStorage.setItem('scan-camera', lens); } catch {}
    stopScan(); join(code); return;
  }
  if (text) scanNote('This QR code is not from Share Karo. Scan the code shown in Share Karo on the other device.', true);
  scanning.timer = setTimeout(() => look(read), 200);
}
// Focus. Android Chrome lets a page choose how and where the camera focuses; iPhones
// focus by themselves and ignore this. `point` is from 0 to 1 across the picture.
async function steer(mode, point) {
  const track = scanning?.stream.getVideoTracks()[0];
  if (!track?.getCapabilities) return;
  const want = {};
  if (track.getCapabilities().focusMode?.includes(mode)) want.focusMode = mode;
  if (point && navigator.mediaDevices.getSupportedConstraints().pointsOfInterest) want.pointsOfInterest = [point];
  if (Object.keys(want).length) try { await track.applyConstraints({ advanced: [want] }); } catch {}
}
// A tap on the picture focuses there once, then the camera goes back to focusing by itself.
function tapToFocus(e) {
  if (!scanning) return;
  const video = $('scanVideo'), box = video.getBoundingClientRect();
  // The picture fills a square (object-fit: cover), so part of it is cut off at the sides.
  const scale = Math.max(box.width / video.videoWidth, box.height / video.videoHeight) || 1;
  const shownWidth = video.videoWidth * scale, shownHeight = video.videoHeight * scale;
  const clamp = n => Math.min(1, Math.max(0, n));
  const point = {
    x: clamp((e.clientX - box.left + (shownWidth - box.width) / 2) / shownWidth),
    y: clamp((e.clientY - box.top + (shownHeight - box.height) / 2) / shownHeight),
  };
  const ring = $('focusRing');
  ring.style.left = `${e.clientX - box.left}px`;
  ring.style.top = `${e.clientY - box.top}px`;
  ring.classList.remove('on');
  void ring.offsetWidth; // restarts the animation
  ring.classList.add('on');
  steer('single-shot', point);
  clearTimeout(scanning.refocus);
  scanning.refocus = setTimeout(() => steer('continuous', point), 2500);
}
$('scanVideo').addEventListener('click', tapToFocus);

function stopCamera() {
  if (scanning) {
    clearTimeout(scanning.timer);
    clearTimeout(scanning.refocus);
    clearInterval(scanning.hunter);
    scanning.stream.getTracks().forEach(track => track.stop());
    scanning = null;
  }
  $('scanVideo').srcObject = null;
  $('camTools').hidden = true;
}
function stopScan() {
  if ($('scanner').hidden) return;
  stopCamera();
  $('scanner').hidden = true;
  $('scan').focus();
}
$('scan').onclick = () => {
  if (navigator.mediaDevices?.getUserMedia) startScan();
  else joinNote('This browser cannot use the camera here. Type the code instead.', true);
};
$('scanClose').onclick = stopScan;
addEventListener('keydown', e => { if (e.key === 'Escape') stopScan(); });
document.addEventListener('visibilitychange', () => { if (document.hidden) stopScan(); });

/* ---------- Devices and what to send ---------- */

let devices = [], chosen = [], sendTo = null, mode = 'files';

const PHONE = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="7" y="2.500" width="10" height="19" rx="2.500"/><path d="M11 18.500h2"/></svg>';
const LAPTOP = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="5" width="16" height="11" rx="2"/><path d="M2 19.500h20"/></svg>';

function showDevices(list) {
  $('noDevices').hidden = list.length > 0;
  if (JSON.stringify(list) === JSON.stringify(devices)) return;
  devices = list;
  const focused = document.activeElement?.dataset?.id;
  $('devices').textContent = '';
  for (const device of list) {
    const row = button('', 'device', () => choose(device));
    row.dataset.id = device.id;
    const icon = make('span', 'icon');
    icon.innerHTML = /iPhone|iPad|Android/.test(device.kind) ? PHONE : LAPTOP;
    const who = make('span', 'who');
    who.append(make('b', '', device.name), make('small', '', `${device.kind} · ${device.near ? 'Same network' : 'Joined by code'}`));
    row.append(icon, who, make('span', 'go', 'Send'));
    $('devices').append(row);
    if (device.id === focused) row.focus();
  }
}

// Click a device: send what is chosen, or choose files first and send them right away.
function choose(device) {
  used();
  if (mode === 'text') {
    const text = $('text').value.trim();
    if (!text) { $('text').focus(); return; }
    $('text').value = '';
    new Transfer(device).send([], text);
  } else if (chosen.length) {
    const files = chosen;
    setChosen([]);
    new Transfer(device).send(files);
  } else {
    sendTo = device;
    $('file').click();
  }
}

function nameRow(name, detail) {
  const row = make('li');
  row.append(make('span', 'name', name), detail);
  return row;
}
function setChosen(files, warning) {
  chosen = files.slice(0, MAX_FILES);
  $('chosen').textContent = '';
  chosen.slice(0, 5).forEach((file, i) => {
    const row = nameRow(file.name, make('small', '', size(file.size)));
    const remove = button('✕', 'x', () => setChosen(chosen.filter((_, n) => n !== i)));
    remove.setAttribute('aria-label', `Remove ${file.name}`);
    row.append(remove);
    $('chosen').append(row);
  });
  if (chosen.length > 5) $('chosen').append(make('li', 'more', `and ${chosen.length - 5} more`));
  const total = chosen.reduce((sum, file) => sum + file.size, 0);
  $('chosenNote').textContent = [
    chosen.length && `${count(chosen.length, 'file')}, ${size(total)}. Now click a device to send.`,
    files.length > MAX_FILES ? `Only the first ${MAX_FILES} files were taken. Put them in a zip file instead.` : warning,
  ].filter(Boolean).join(' ');
  $('clearFiles').hidden = !chosen.length;
}

$('file').onchange = e => {
  const files = [...e.target.files], device = sendTo;
  e.target.value = '';
  sendTo = null;
  if (!files.length) return;
  used();
  if (device) new Transfer(device).send(files.slice(0, MAX_FILES));
  else setChosen([...chosen, ...files]);
};
$('browse').onclick = () => { sendTo = null; $('file').click(); };
$('clearFiles').onclick = () => setChosen([]);
const tabs = [...document.querySelectorAll('[data-mode]')];
function setMode(value) {
  mode = value;
  for (const tab of tabs) tab.setAttribute('aria-pressed', tab.dataset.mode === mode);
  $('filesPanel').hidden = mode === 'text';
  $('textPanel').hidden = mode !== 'text';
}
for (const tab of tabs) tab.onclick = () => setMode(tab.dataset.mode);

// Files can be dropped anywhere on the page.
addEventListener('dragover', e => { if (e.dataTransfer?.types.includes('Files')) { e.preventDefault(); $('drop').classList.add('over'); } });
addEventListener('dragleave', e => { if (!e.relatedTarget) $('drop').classList.remove('over'); });
addEventListener('drop', e => {
  $('drop').classList.remove('over');
  if (!e.dataTransfer?.files.length) return;
  e.preventDefault();
  used();
  setMode('files');
  const items = [...e.dataTransfer.items].filter(item => item.kind === 'file');
  const all = [...e.dataTransfer.files];
  const files = all.filter((_, i) => !items[i]?.webkitGetAsEntry?.()?.isDirectory);
  setChosen([...chosen, ...files], files.length < all.length && 'A folder cannot be sent as it is. Make a zip file of it first.');
});

/* ---------- Storing what arrives ---------- */

// Names come from the other device: keep each to one harmless file name.
const safeName = name => String(name).replace(/[\\/:*?"<>|\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '_').slice(-150).replace(/^[. ]+|[. ]+$/g, '') || 'file';
const SAFE_TYPE = /^(image\/(png|jpeg|gif|webp|heic|heif|avif)|video\/[\w.+-]+|audio\/[\w.+-]+|application\/pdf)$/;

const hasPicker = 'showDirectoryPicker' in window && 'showSaveFilePicker' in window;
const hasPrivateDisk = 'FileSystemFileHandle' in window && 'createWritable' in FileSystemFileHandle.prototype && !!navigator.storage?.getDirectory;

// Small files: kept in memory, then downloaded.
function memoryStore() {
  let parts = [], loose = 0;
  return {
    async start() { parts = []; loose = 0; },
    async write(data) {
      parts.push(data);
      loose += data.byteLength;
      if (loose > 16 * MB) { parts = [new Blob(parts)]; loose = 0; } // the browser may move a Blob to disk
    },
    async finish(file) { const blob = new Blob(parts, { type: file.type }); parts = []; return blob; },
    async abort() { parts = []; },
  };
}

// Big files: written while they arrive. `open` gives the place for a file, `result`
// what is left to download, `remove` deletes a half-written file.
function diskStore(open, result, remove) {
  let handle = null, writer = null;
  return {
    async start(file) { handle = await open(file); writer = await handle.createWritable(); },
    async write(data) { await writer.write(data); },
    async finish() { await writer.close(); writer = null; return result(handle); },
    async abort() {
      if (!writer) return;
      try { await writer.abort(); await remove?.(handle); } catch {}
      writer = null;
    },
  };
}

async function freeName(folder, name) {
  const dot = name.lastIndexOf('.');
  const [stem, end] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
  for (let i = 0; ; i++) {
    const option = i ? `${stem} (${i})${end}` : name;
    try { await folder.getFileHandle(option); } catch (e) {
      if (e.name === 'NotFoundError') return option;
      if (e.name !== 'TypeMismatchError') throw e; // a folder has this name: try the next
    }
  }
}

// Must run straight from the click on Accept: only then may the browser ask where to save.
// Gives null when the user closes that window.
async function openStore(files, total) {
  if (total <= BIG) return memoryStore();
  if (hasPicker) {
    try {
      if (files.length === 1) {
        const handle = await showSaveFilePicker({ suggestedName: files[0].name });
        return diskStore(() => handle, () => null);
      }
      const folder = await showDirectoryPicker({ mode: 'readwrite' });
      return diskStore(async file => folder.getFileHandle(await freeName(folder, file.name), { create: true }), () => null, handle => folder.removeEntry(handle.name));
    } catch (e) { if (e.name === 'AbortError') return null; }
  }
  if (hasPrivateDisk) {
    try {
      const root = await navigator.storage.getDirectory();
      const folder = await root.getDirectoryHandle(`share-${Date.now()}`, { create: true });
      let n = 0;
      return diskStore(() => folder.getFileHandle(String(n++), { create: true }), handle => handle.getFile(), handle => folder.removeEntry(handle.name));
    } catch {}
  }
  return memoryStore();
}

// Files an earlier visit left on the browser's private disk are removed after a day.
(async () => {
  if (!hasPrivateDisk) return;
  try {
    const root = await navigator.storage.getDirectory();
    for await (const name of root.keys()) {
      const time = +/^share-(\d+)$/.exec(name)?.[1];
      if (time && Date.now() - time > 864e5) await root.removeEntry(name, { recursive: true });
    }
  } catch {}
})();

/* ---------- One transfer ---------- */

const waiting = new Map();     // transfers waiting for an answer, by device and connection id
const transfers = new Set();   // all that have not ended
const busy = () => [...transfers].some(t => t.state === 'moving');

function receiveSignal(from, raw) {
  let signal;
  try { signal = JSON.parse(raw); } catch { return; }
  if (signal?.type === 'answer') waiting.get(from.id + signal.sid)?.onAnswer(signal);
  if (signal?.type === 'offer' && typeof signal.sid === 'string' && transfers.size < 20) new Transfer(from).answer(signal);
}

// All addresses are collected first, so that one message each way is enough.
function gathered(pc) {
  if (pc.iceGatheringState === 'complete') return;
  return Promise.race([wait(2500), new Promise(resolve => {
    pc.addEventListener('icegatheringstatechange', () => { if (pc.iceGatheringState === 'complete') resolve(); });
  })]);
}

// The first half of an IPv6 address. Devices on one Wi-Fi or hotspot share it, and
// talk directly even when the browser lists these addresses as public ones.
function ipv6Block(address) {
  if (!address?.includes(':')) return null;
  const [head, tail] = address.split('::').map(part => part.split(':').filter(Boolean));
  const groups = tail ? [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail] : head;
  return groups.slice(0, 4).map(group => parseInt(group, 16)).join(':');
}

function problem(error) {
  if (error.name === 'QuotaExceededError') return 'There is not enough free space on this device.';
  if (error.name === 'NotReadableError' || error.name === 'NotFoundError') return 'A file could not be read. It may have been moved or changed.';
  return error.message || 'Something went wrong.';
}

// Messages on the channel, S = sender, R = receiver:
//   S {t:'files', list} (several), S {t:'offer'}   or   S {t:'text', text}
//   R {t:'accept'} or {t:'reject'}
//   S {t:'file', i}, the bytes, S {t:'end'} for each file; R {t:'stored', bytes} on the way
//   R {t:'done'} when everything is stored; either side {t:'cancel'}
class Transfer {
  state = 'connecting';  // connecting, asking, moving, done, failed
  files = [];
  total = 0;
  moved = 0;             // bytes stored on the receiving side
  samples = [];          // [time, moved], for the speed
  queue = Promise.resolve();
  wakers = [];
  route = '';

  constructor(device) {
    this.device = device;
    transfers.add(this);
  }

  /* Connection */

  setUp() {
    const pc = this.pc = new RTCPeerConnection({ iceServers: STUN });
    pc.onconnectionstatechange = () => {
      if (pc === this.pc && pc.connectionState === 'failed') this.fail(this.opened ? BROKE : NO_ROUTE);
    };
    if (!this.settling) connecting++;
    this.settling = true;
    pollSoon();
  }
  settled() {
    if (this.settling) connecting--;
    this.settling = false;
  }
  useChannel(channel) {
    this.channel = channel;
    channel.binaryType = 'arraybuffer';
    channel.bufferedAmountLowThreshold = QUEUE / 4;
    channel.onbufferedamountlow = () => this.wake();
    channel.onclose = () => this.queue.then(() => this.fail(LEFT));
    channel.onmessage = e => {
      this.queue = this.queue.then(() => this.receive(e.data)).catch(error => this.fail(problem(error), true));
    };
    const open = () => {
      this.opened = true;
      this.settled();
      clearTimeout(this.limit);
      this.findRoute();
      if (this.sending) this.offer();
    };
    if (channel.readyState === 'open') open(); else channel.onopen = open;
  }
  signal(type) {
    return api('send', { to: this.device.id, data: JSON.stringify({ type, sid: this.sid, sdp: this.pc.localDescription.sdp }) });
  }
  tell(message) { if (this.channel?.readyState === 'open') this.channel.send(JSON.stringify(message)); }
  deadline(seconds, text) {
    clearTimeout(this.limit);
    if (!this.opened && !this.ended) this.limit = setTimeout(() => this.fail(text), seconds * 1000);
  }

  async send(files, text) {
    this.sending = true;
    this.files = files;
    this.text = text;
    this.total = files.reduce((sum, file) => sum + file.size, 0);
    this.tries = 0;
    this.addCard();
    this.connect();
  }
  // One try at a connection. A try that cannot get through is followed by a fresh one
  // (see retry): a new try often finds a way the first did not, as a reload did before.
  async connect() {
    this.tries++;
    this.sid = random();
    this.answered = false;
    this.draw();
    try {
      this.setUp();
      const pc = this.pc;
      waiting.set(this.device.id + this.sid, this);
      this.useChannel(pc.createDataChannel('share'));
      await pc.setLocalDescription(await pc.createOffer());
      await gathered(pc);
      if (this.ended || pc !== this.pc) return;
      await this.signal('offer');
      if (!this.answered) this.deadline(70, `${this.device.name} did not answer. Keep Share Karo open and on the screen there.`);
    } catch (e) { this.fail(e.message); }
  }
  retry() {
    clearTimeout(this.limit);
    waiting.delete(this.device.id + this.sid);
    const { channel, pc } = this;
    if (channel) channel.onopen = channel.onclose = channel.onmessage = null;
    this.channel = null;
    pc.close();
    this.connect();
  }
  async onAnswer(signal) {
    if (this.ended || this.answered || this.pc.signalingState !== 'have-local-offer') return;
    this.answered = true;
    this.deadline(15, NO_ROUTE);
    try { await this.pc.setRemoteDescription({ type: 'answer', sdp: signal.sdp }); } catch { this.fail(NO_ROUTE); }
  }
  async answer(signal) {
    this.sid = signal.sid;
    try {
      this.setUp();
      this.pc.ondatachannel = e => this.useChannel(e.channel);
      await this.pc.setRemoteDescription({ type: 'offer', sdp: signal.sdp });
      await this.pc.setLocalDescription(await this.pc.createAnswer());
      await gathered(this.pc);
      await this.signal('answer');
      this.deadline(30, NO_ROUTE);
    } catch (e) { this.fail(e.message); }
  }

  // Whether the bytes stay on the local network, read from the route in use. The browser
  // may move to a better route later, so this is read again while the transfer runs.
  async findRoute() {
    if (this.ended) return;
    try {
      const stats = await this.pc.getStats();
      let pair = null;
      stats.forEach(s => { if (s.type === 'transport' && s.selectedCandidatePairId) pair = stats.get(s.selectedCandidatePairId); });
      if (!pair) stats.forEach(s => { if (s.type === 'candidate-pair' && (s.selected || (s.nominated && s.state === 'succeeded'))) pair = s; }); // Firefox
      const mine = stats.get(pair?.localCandidateId), other = stats.get(pair?.remoteCandidateId);
      if (mine && other) {
        const direct = mine.candidateType === 'host' && ['host', 'prflx'].includes(other.candidateType);
        const block = ipv6Block(mine.address);
        const local = direct || (block !== null && block === ipv6Block(other.address));
        this.route = local ? 'Local network' : this.device.near ? 'Same network' : 'Internet';
        // For finding problems: shown when the mouse rests on the line. No addresses.
        // "Local paths" are the ways inside the Wi-Fi that the browser tried.
        const version = mine.address ? (mine.address.includes(':') ? 'IPv6' : 'IPv4') : 'address hidden';
        let tried = 0, worked = 0;
        stats.forEach(s => {
          if (s.type !== 'candidate-pair' || stats.get(s.localCandidateId)?.candidateType !== 'host') return;
          if (!['host', 'prflx'].includes(stats.get(s.remoteCandidateId)?.candidateType)) return;
          tried++;
          if (s.state === 'succeeded') worked++;
        });
        this.detail = `${mine.candidateType} to ${other.candidateType}, ${version}, answer in ${Math.round(pair.currentRoundTripTime * 1000)} ms, local paths ${worked} of ${tried} worked${this.tries > 1 ? `, try ${this.tries}` : ''}`;
      }
    } catch {}
    if (this.ended) return;
    this.draw();
    setTimeout(() => this.findRoute(), 3000);
  }

  /* Messages from the other side, handled one after the other */

  async receive(data) {
    if (this.ended) return;
    if (typeof data !== 'string') return this.save(data);
    const m = JSON.parse(data);
    // The other page went to the background, or came back (older pages ignore these)
    if (m.t === 'away' || m.t === 'back') { this.other = { away: m.t === 'away', at: performance.now() }; return; }
    if (m.t === 'cancel') this.fail(`${this.device.name} stopped it.`);
    else if (this.sending) this.senderHears(m);
    else await this.receiverHears(m);
  }
  senderHears(m) {
    if (m.t === 'accept' && this.state === 'asking') { this.begin(); this.pump().catch(error => this.fail(problem(error), true)); }
    if (m.t === 'reject') this.fail(`${this.device.name} did not accept.`);
    if (m.t === 'stored' && Number.isFinite(m.bytes)) { this.moved = Math.min(this.total, m.bytes); this.sample(); this.wake(); }
    if (m.t === 'done') this.finish();
  }
  async receiverHears(m) {
    if (this.state === 'connecting') {
      if (m.t === 'text') {
        this.text = String(m.text).slice(0, MAX_TEXT);
        this.tell({ t: 'done' });
        this.finish();
      }
      if (m.t === 'files' && Array.isArray(m.list)) for (const f of m.list) {
        if (this.files.length >= MAX_FILES || !Number.isSafeInteger(f.size) || f.size < 0) throw new Error('The list of files is not valid.');
        this.files.push({ name: safeName(f.name), size: f.size, type: SAFE_TYPE.test(f.type) ? f.type : 'application/octet-stream' });
      }
      if (m.t === 'offer' && this.files.length) {
        this.total = this.files.reduce((sum, file) => sum + file.size, 0);
        this.state = 'asking';
        this.addCard();
      }
    }
    if (this.state !== 'moving') return;
    if (m.t === 'file' && !this.current && m.i === this.saved.length && this.files[m.i]) {
      this.current = this.files[m.i];
      this.got = 0;
      await this.disk.start(this.current);
    }
    if (m.t === 'end' && this.current) {
      if (this.got !== this.current.size) throw new Error('Part of a file is missing.');
      const blob = await this.disk.finish(this.current);
      this.saved.push({ name: this.current.name, url: blob && URL.createObjectURL(blob) });
      this.current = null;
      if (this.saved.length === this.files.length) {
        this.tell({ t: 'done' });
        this.finish();
      }
    }
  }
  async save(data) {
    if (this.state !== 'moving' || !this.current) return;
    this.got += data.byteLength;
    if (this.got > this.current.size) throw new Error('A file is larger than announced.');
    await this.disk.write(data);
    this.moved += data.byteLength;
    if (this.moved - this.told >= MB / 2) { this.told = this.moved; this.tell({ t: 'stored', bytes: this.moved }); }
    this.sample();
  }

  /* Sending */

  offer() {
    if (this.text) return this.tell({ t: 'text', text: this.text });
    for (let i = 0; i < this.files.length; i += 50) {
      this.tell({ t: 'files', list: this.files.slice(i, i + 50).map(f => ({ name: f.name.slice(-150), size: f.size, type: f.type })) });
    }
    this.tell({ t: 'offer' });
    this.state = 'asking';
    this.draw();
  }
  wake() { for (const resolve of this.wakers.splice(0)) resolve(); }
  async pump() {
    const piece = Math.min(64 * 1024, this.pc.sctp?.maxMessageSize || 64 * 1024);
    let sent = 0;
    for (let i = 0; i < this.files.length; i++) {
      const file = this.files[i];
      this.tell({ t: 'file', i });
      for (let at = 0; at < file.size; at += 4 * MB) {
        const block = await file.slice(at, at + 4 * MB).arrayBuffer();
        for (let from = 0; from < block.byteLength; from += piece) {
          while (!this.ended && (this.channel.bufferedAmount > QUEUE || sent - this.moved > WINDOW)) await new Promise(resolve => this.wakers.push(resolve));
          if (this.ended) return;
          const part = new Uint8Array(block, from, Math.min(piece, block.byteLength - from));
          this.channel.send(part);
          sent += part.byteLength;
        }
      }
      if (this.ended) return;
      this.tell({ t: 'end' });
    }
  }

  /* States */

  begin() {
    this.state = 'moving';
    this.begun = performance.now();
    this.samples = [[this.begun, 0]];
    this.draw();
    keepAwake();
  }
  async accept() {
    used();
    const disk = await openStore(this.files, this.total);
    if (!disk || this.state !== 'asking') return;
    this.disk = disk;
    this.saved = [];
    this.told = 0;
    this.begin();
    this.tell({ t: 'accept' });
  }
  reject() {
    used();
    this.tell({ t: 'reject' });
    this.element.remove();
    this.element = null;
    this.end('failed', 500);
  }
  // `closing`: milliseconds to keep the connection, so that the last message gets out.
  end(state, closing) {
    this.ended = true;
    this.state = state;
    this.settled();
    clearTimeout(this.limit);
    waiting.delete(this.device.id + this.sid);
    transfers.delete(this);
    this.wake();
    setTimeout(() => this.pc?.close(), closing);
    this.draw();
    keepAwake();
  }
  finish() {
    if (this.ended) return;
    this.took = (performance.now() - this.begun) / 1000;
    this.end('done', this.sending ? 500 : 5000);
    if (!this.element) this.addCard();
    if (this.saved) this.download();
  }
  fail(reason, tell) {
    if (this.ended) return;
    if ([BROKE, LEFT, NO_ROUTE].includes(reason)) {
      const recent = side => side && (side.away || performance.now() - side.at < AWAY_GRACE);
      const again = this.sending ? 'then send again' : `then ask ${this.device.name} to send again`;
      if (recent(this.mine)) reason = `This page went to the background or the screen was locked, so the transfer stopped. Keep this page open until it finishes, ${again}.`;
      else if (recent(this.other)) reason = `${this.device.name} left the page or locked the screen, so the transfer stopped. Keep the page open on both devices, ${again}.`;
    }
    if (reason === NO_ROUTE && this.sending) {
      if (this.tries < TRIES) return this.retry();
      reason = NO_ROUTE_LAST;
    }
    if (tell) this.tell({ t: 'cancel' });
    this.reason = reason;
    this.end('failed', tell ? 500 : 0);
    this.disk?.abort();
  }
  async download() {
    // From the list, not the card: the card shows only some of the files. Stops when closed.
    for (const file of this.saved) {
      if (this.closed) return;
      if (!file.url) continue;
      const link = make('a');
      link.href = file.url;
      link.download = file.name;
      document.body.append(link);
      link.click();
      link.remove();
      await wait(400);
    }
  }
  sample() {
    const now = performance.now();
    if (now - this.samples.at(-1)[0] < 250) return;
    this.samples.push([now, this.moved]);
    if (this.samples.length > 12) this.samples.shift();
    this.draw();
  }

  /* Screen. A request that never got through has no card. */

  addCard() {
    this.element = make('article');
    $('activity').prepend(this.element);
    this.draw();
    this.element.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
  draw() {
    document.title = `${[...transfers].some(t => t.state === 'asking' && !t.sending) ? '● Files for you · ' : ''}Share Karo`;
    if (!this.element) return;
    // While data moves only the numbers change, so that the Cancel button stays put.
    if (this.drawn !== this.state) { this.drawn = this.state; this.build(); }
    const { state, moved, total } = this;
    let words = null;
    if (state === 'connecting') words = [this.tries > 1 ? `Connecting, try ${this.tries} of ${TRIES}…` : 'Connecting…'];
    if (state === 'asking' && this.sending) words = ['Waiting for them to accept…', this.route];
    if (state === 'done' && !this.text) words = [`${size(total)} in ${duration(this.took)}`, this.route];
    if (state === 'moving') {
      const [t0, b0] = this.samples[0], [t1, b1] = this.samples.at(-1);
      const speed = t1 > t0 ? (b1 - b0) * 1000 / (t1 - t0) : 0;
      this.bar.style.width = `${total ? moved / total * 100 : 100}%`;
      words = [`${size(moved)} of ${size(total)}`, speed && `${size(speed)} every second`, speed && `${duration((total - moved) / speed)} left`, this.route];
    }
    if (words) { this.line.textContent = words.filter(Boolean).join(' · '); this.line.title = this.detail || ''; }
  }
  build() {
    const { state, sending, device, files, text, element } = this;
    const what = text ? 'Text' : files.length === 1 ? files[0].name : count(files.length, 'file');
    const asked = state === 'asking' && !sending;
    this.line = make('p', 'note');
    const buttons = make('div', 'buttons');
    const list = make('ul', 'files');
    element.className = `card transfer ${asked ? 'asked' : state}`;
    element.textContent = '';
    element.append(make('h2', '', asked ? `${device.name} wants to send you ${files.length === 1 ? 'a file' : count(files.length, 'file')}`
      : state === 'done' ? `${sending ? 'Sent to' : 'From'} ${device.name}: ${what}`
      : state === 'failed' ? `Not ${sending ? 'sent' : 'received'}: ${what}`
      : `${sending ? 'Sending to' : 'Receiving from'} ${device.name}: ${what}`));
    if (asked) {
      for (const file of files.slice(0, 5)) list.append(nameRow(file.name, make('small', '', size(file.size))));
      if (files.length > 5) list.append(make('li', 'more', `and ${files.length - 5} more`));
      this.line.textContent = `${size(this.total)} in all, from ${device.kind}.`;
      if (this.total > BIG && !hasPicker && !hasPrivateDisk) this.line.textContent += ' This browser keeps all of it in memory, so a very big file may fail. Chrome or Edge on a computer works better.';
      element.append(list, this.line);
      buttons.append(button('Accept', 'main', () => this.accept()), button('Reject', 'plain', () => this.reject()));
    }
    if (state === 'moving') {
      const track = make('div', 'bar');
      this.bar = make('div');
      track.append(this.bar);
      element.append(track);
    }
    if (!asked) element.append(this.line);
    if (state === 'moving' && phone) element.append(make('p', 'note keep', 'Keep this page open until it finishes: locking the screen or switching apps stops it.'));
    if (state === 'done' && text && !sending) {
      const box = make('pre', '', text);
      element.append(box);
      const copy = button('Copy', 'main', async () => {
        try { await navigator.clipboard.writeText(text); copy.textContent = 'Copied ✓'; } catch { getSelection().selectAllChildren(box); }
      });
      buttons.append(copy);
      if (/^https?:\/\/\S+$/i.test(text)) {
        const open = make('a', 'plain', 'Open link');
        open.href = text;
        open.target = '_blank';
        open.rel = 'noopener noreferrer';
        buttons.append(open);
      }
    }
    if (state === 'done' && this.saved) {
      const row = file => {
        const link = file.url ? make('a', '', 'Save again') : make('small', '', 'Saved where you chose');
        if (file.url) { link.href = file.url; link.download = file.name; }
        return nameRow(file.name, link);
      };
      // Many files: the first 5, and the rest only when asked for, so the card stays short.
      list.append(...this.saved.slice(0, 5).map(row));
      if (this.saved.length > 5) {
        const more = make('li', 'more', `and ${this.saved.length - 5} more`);
        more.append(button('Show all', 'show', () => {
          const rest = this.saved.slice(5).map(row);
          more.replaceWith(...rest);
          rest[0].querySelector('a')?.focus();
        }));
        list.append(more);
      }
      element.append(list);
    }
    if (state === 'failed') {
      this.line.textContent = this.reason;
      if (sending) buttons.append(button('Try again', 'main', () => {
        element.remove();
        new Transfer(devices.find(d => d.id === device.id) || device).send(files, text);
      }));
    }
    if (this.ended) buttons.append(button('Close', 'plain', () => {
      this.closed = true;
      element.remove();
      for (const file of this.saved || []) if (file.url) URL.revokeObjectURL(file.url);
    }));
    else if (!asked) buttons.append(button('Cancel', 'plain', () => this.fail('Stopped.', true)));
    element.append(buttons);
  }
}

// On a phone (touch screen) a page in the background is stopped soon; a computer keeps it going.
const phone = matchMedia('(pointer: coarse)').matches;

// Tells the other side when this page goes to the background or comes back, so a transfer that
// breaks can say why on both devices. The browser also drops the screen lock while hidden.
document.addEventListener('visibilitychange', () => {
  for (const t of transfers) {
    if (t.ended) continue;
    t.mine = { away: document.hidden, at: performance.now() };
    t.tell({ t: document.hidden ? 'away' : 'back' });
  }
  if (!document.hidden) keepAwake();
});

// Keeps a phone's screen on while files move: a sleeping phone stops the transfer.
let lock = null;
async function keepAwake() {
  if (!navigator.wakeLock) return;
  if (!busy()) { lock?.release(); lock = null; return; }
  if (lock && !lock.released) return;
  try { lock = await navigator.wakeLock.request('screen'); } catch {}
  if (!busy()) { lock?.release(); lock = null; }
}

/* ---------- Page ---------- */

$('name').value = me.name;
$('name').onchange = e => {
  me.name = e.target.value.trim() || randomName();
  e.target.value = me.name;
  store('localStorage', 'shareName', me.name);
  pollSoon();
};
$('joinForm').onsubmit = e => {
  e.preventDefault();
  const code = $('joinCode').value.replace(/\D/g, '');
  if (code.length === 6) join(code); else joinNote('The code has 6 digits.', true);
};
$('joinCode').oninput = e => { if (e.target.value.replace(/\D/g, '').length === 6 && !$('join').disabled) $('joinForm').requestSubmit(); };
for (const type of ['pointerdown', 'keydown']) addEventListener(type, used);
document.addEventListener('visibilitychange', () => { if (!document.hidden) { pollSoon(); keepAwake(); } });
addEventListener('beforeunload', e => { if (busy()) e.preventDefault(); });
addEventListener('pagehide', () => {
  store('sessionStorage', 'share', JSON.stringify({ id: me.id, key: me.key }));
  navigator.sendBeacon('api.php', JSON.stringify({ do: 'leave', id: me.id, key: me.key }));
});
addEventListener('pageshow', e => { if (e.persisted) { store('sessionStorage', 'share', ''); pollSoon(); } });

if (location.search) history.replaceState(null, '', location.pathname);
if ('RTCPeerConnection' in window) poll();
else showStatus('This browser cannot send files directly. Use a recent Chrome, Edge, Firefox or Safari.');
