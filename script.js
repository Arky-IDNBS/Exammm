'use strict';
/* =========================================================
   TRANSPORTER CONTROLLER — script.js
   ========================================================= */

/* ---------------------------------------------------------
   KONFIGURASI — sesuaikan dengan firmware robot Anda
   --------------------------------------------------------- */
const CONFIG = {
  // Akun demo (login sederhana, hanya di sisi browser)
  LOGIN: { username: 'admin', password: 'admin123' },

  // Karakter yang dikirim lewat Bluetooth
  COMMANDS: {
    FORWARD: 'F',   BACKWARD: 'B',   LEFT: 'L',      RIGHT: 'R',   STOP: 'S',
    FWD_LEFT: 'G',  FWD_RIGHT: 'I',  BACK_LEFT: 'H', BACK_RIGHT: 'J',
    GRIP: 'C',      RELEASE: 'O',
    ESTOP: 'X',     ESTOP_RESET: 'Z'
  },
  TERMINATOR: '',   // isi '\n' bila firmware membaca per baris
  REPEAT_MS: 0,     // >0 = kirim ulang perintah gerak tiap N ms selama tombol ditahan

  // Profil BLE UART yang dicoba berurutan (Web Bluetooth hanya mendukung BLE, bukan Bluetooth Classic)
  BLE_PROFILES: [
    { name: 'BLE UART FFE0 (HM-10, JDY-08, CC2541)',
      service: '0000ffe0-0000-1000-8000-00805f9b34fb',
      write:   '0000ffe1-0000-1000-8000-00805f9b34fb' },
    { name: 'Nordic UART (nRF52, ESP32 NUS)',
      service: '6e400001-b5a3-f393-e0a9-e50e24dcca9e',
      write:   '6e400002-b5a3-f393-e0a9-e50e24dcca9e' }
  ],

  // Simulator
  SIM: { SPEED_PX: 180, TURN_DEG: 110, PX_PER_M: 600 }
};

const C = CONFIG.COMMANDS;
const $ = (id) => document.getElementById(id);

/* ---------------------------------------------------------
   Utilitas
   --------------------------------------------------------- */
let toastTimer;
function toast(msg, ms = 2800) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), ms);
}
const store = {
  get(area, k) { try { return window[area].getItem(k); } catch { return null; } },
  set(area, k, v) { try { window[area].setItem(k, v); } catch { /* abaikan */ } },
  del(area, k) { try { window[area].removeItem(k); } catch { /* abaikan */ } }
};

/* ---------------------------------------------------------
   Tampilan & skala kanvas
   --------------------------------------------------------- */
const viewLogin = $('view-login');
const viewApp = $('view-app');
const stage = $('stage');

function fitStage() {
  const s = Math.min(window.innerWidth / 1440, window.innerHeight / 1024);
  stage.style.transform = `translate(-50%,-50%) scale(${s})`;
}
window.addEventListener('resize', fitStage);

function showView(name) {
  viewLogin.hidden = name !== 'login';
  viewApp.hidden = name !== 'app';
  document.body.classList.toggle('in-app', name === 'app');
  if (name === 'app') fitStage();
}

/* ---------------------------------------------------------
   LOGIN
   --------------------------------------------------------- */
const SESSION_KEY = 'tc_session';
const REMEMBER_KEY = 'tc_remember_user';

$('username').value = store.get('localStorage', REMEMBER_KEY) || '';
$('remember').checked = !!$('username').value;

$('toggle-pass').addEventListener('click', () => {
  const p = $('password');
  const show = p.type === 'password';
  p.type = show ? 'text' : 'password';
  $('eye-use').setAttribute('href', show ? '#i-eye-off' : '#i-eye');
});

document.querySelectorAll('[data-soon]').forEach((b) =>
  b.addEventListener('click', () => toast(b.dataset.soon)));

$('login-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const u = $('username').value.trim();
  const p = $('password').value;
  const err = $('login-error');
  if (!u || !p) { err.textContent = 'Nama pengguna dan kata sandi wajib diisi.'; return; }
  if (u !== CONFIG.LOGIN.username || p !== CONFIG.LOGIN.password) {
    err.textContent = 'Nama pengguna atau kata sandi salah.';
    return;
  }
  err.textContent = '';
  if ($('remember').checked) store.set('localStorage', REMEMBER_KEY, u);
  else store.del('localStorage', REMEMBER_KEY);
  store.set('sessionStorage', SESSION_KEY, '1');
  $('password').value = '';
  enterApp();
});

async function logout() {
  stopAll();
  if (estop) toggleEstop();
  await disconnectBT();
  store.del('sessionStorage', SESSION_KEY);
  showView('login');
}
$('btn-logout').addEventListener('click', logout);

/* ---------------------------------------------------------
   BLUETOOTH (Web Bluetooth — BLE UART)
   --------------------------------------------------------- */
const bt = { device: null, char: null, queue: Promise.resolve(), profile: null };

function setBtUI(state, detail) {
  const btn = $('btn-bt');
  const pill = $('status-pill');
  btn.classList.toggle('connected', state === 'connected');
  btn.classList.toggle('connecting', state === 'connecting');
  pill.classList.toggle('ok', state === 'connected');
  pill.classList.toggle('wait', state === 'connecting');
  $('bt-label').textContent =
    state === 'connected' ? 'Putuskan Bluetooth' :
    state === 'connecting' ? 'Mencari perangkat…' : 'Hubungkan Bluetooth';
  $('status-text').textContent =
    state === 'connected' ? 'TERHUBUNG' :
    state === 'connecting' ? 'MENCARI' : 'TERPUTUS';
  pill.title = detail || '';
  updateLed();
}

async function connectBT() {
  if (!navigator.bluetooth) {
    toast('Web Bluetooth tidak tersedia. Pakai Chrome/Edge (Android atau desktop) lewat HTTPS atau localhost.', 5200);
    return;
  }
  setBtUI('connecting');
  try {
    const device = await navigator.bluetooth.requestDevice({
      acceptAllDevices: true,
      optionalServices: CONFIG.BLE_PROFILES.map((p) => p.service)
    });
    device.addEventListener('gattserverdisconnected', onBtDisconnected);
    bt.device = device;

    const server = await device.gatt.connect();
    let found = null;
    for (const prof of CONFIG.BLE_PROFILES) {
      try {
        const svc = await server.getPrimaryService(prof.service);
        found = { ch: await svc.getCharacteristic(prof.write), prof };
        break;
      } catch { /* coba profil berikutnya */ }
    }
    if (!found) throw new Error('Layanan UART BLE tidak ditemukan pada perangkat ini.');

    bt.char = found.ch;
    bt.profile = found.prof;
    setBtUI('connected', `${device.name || 'Perangkat tanpa nama'} · ${found.prof.name}`);
    toast(`Terhubung ke ${device.name || 'robot'}`);
    lastCmd = C.STOP;
    sendBT(C.STOP);
  } catch (err) {
    console.warn('[BT]', err);
    bt.char = null;
    if (bt.device && bt.device.gatt && bt.device.gatt.connected) bt.device.gatt.disconnect();
    bt.device = null;
    setBtUI('disconnected');
    if (err && err.name === 'NotFoundError') toast('Pemilihan perangkat dibatalkan.');
    else toast(`Gagal menyambung: ${err.message || err}`, 5000);
  }
}

function onBtDisconnected() {
  bt.char = null;
  bt.device = null;
  setBtUI('disconnected');
  toast('Bluetooth terputus. Mode simulasi tetap berjalan.');
}

async function disconnectBT() {
  if (bt.char) {
    try { await writeBT(new TextEncoder().encode(C.STOP + CONFIG.TERMINATOR)); } catch { /* abaikan */ }
  }
  if (bt.device && bt.device.gatt && bt.device.gatt.connected) bt.device.gatt.disconnect();
  bt.char = null;
  bt.device = null;
  setBtUI('disconnected');
}

$('btn-bt').addEventListener('click', () => {
  if (bt.char) disconnectBT().then(() => toast('Bluetooth diputuskan.'));
  else connectBT();
});

async function writeBT(data) {
  const ch = bt.char;
  if (!ch) return;
  const p = ch.properties;
  if (p.writeWithoutResponse && ch.writeValueWithoutResponse) await ch.writeValueWithoutResponse(data);
  else if (ch.writeValueWithResponse) await ch.writeValueWithResponse(data);
  else await ch.writeValue(data);
}

/** Kirim satu perintah. Selalu dicatat di HUD; hanya dikirim jika Bluetooth tersambung. */
function sendBT(cmd) {
  $('hud-tx').textContent = `TX: ${cmd}` + (bt.char ? '' : ' (sim)');
  if (!bt.char) return false;
  const data = new TextEncoder().encode(cmd + CONFIG.TERMINATOR);
  bt.queue = bt.queue.then(() => writeBT(data)).catch((e) => console.warn('[BT] gagal kirim', e));
  return true;
}

/* ---------------------------------------------------------
   INPUT: D-pad, stick, keyboard → arah efektif → perintah
   --------------------------------------------------------- */
const inputs = { kb: new Set(), ui: new Set(), stick: new Set() };
let estop = false;
let lastCmd = C.STOP;
let repeatTimer = null;

function effDir() {
  const all = new Set([...inputs.kb, ...inputs.ui, ...inputs.stick]);
  return { f: all.has('f'), b: all.has('b'), l: all.has('l'), r: all.has('r') };
}

function commandFor(d) {
  const v = d.f && !d.b ? 1 : d.b && !d.f ? -1 : 0;
  const h = d.r && !d.l ? 1 : d.l && !d.r ? -1 : 0;
  if (v > 0) return h > 0 ? C.FWD_RIGHT : h < 0 ? C.FWD_LEFT : C.FORWARD;
  if (v < 0) return h > 0 ? C.BACK_RIGHT : h < 0 ? C.BACK_LEFT : C.BACKWARD;
  return h > 0 ? C.RIGHT : h < 0 ? C.LEFT : C.STOP;
}

const dpadBtns = document.querySelectorAll('.dbtn');

function syncCommand() {
  const d = effDir();
  dpadBtns.forEach((b) => b.classList.toggle('is-pressed', !!d[b.dataset.dir]));
  if (estop) return;
  const cmd = commandFor(d);
  if (cmd === lastCmd) return;
  lastCmd = cmd;
  sendBT(cmd);
  clearInterval(repeatTimer);
  if (CONFIG.REPEAT_MS > 0 && cmd !== C.STOP) {
    repeatTimer = setInterval(() => sendBT(lastCmd), CONFIG.REPEAT_MS);
  }
}

function clearInputs() {
  inputs.kb.clear(); inputs.ui.clear(); inputs.stick.clear();
}
function stopAll() {
  clearInputs();
  syncCommand();
}

/* tombol arah di layar (tekan = jalan, lepas = berhenti) */
dpadBtns.forEach((btn) => {
  const key = btn.dataset.dir;
  let pid = null;
  const release = () => { if (pid === null) return; pid = null; inputs.ui.delete(key); syncCommand(); };
  btn.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    if (pid !== null) return;
    pid = e.pointerId;
    try { btn.setPointerCapture(pid); } catch { /* abaikan */ }
    inputs.ui.add(key);
    syncCommand();
  });
  ['pointerup', 'pointercancel', 'lostpointercapture'].forEach((t) =>
    btn.addEventListener(t, (e) => { if (e.pointerId === pid) release(); }));
  btn.addEventListener('contextmenu', (e) => e.preventDefault());
});

/* analog stick */
function makeStick(root, onMove) {
  const knob = root.querySelector('.knob');
  const R = 26;
  let pid = null;
  const move = (e) => {
    const r = root.getBoundingClientRect();
    const k = r.width / 205;
    let dx = (e.clientX - (r.left + r.width / 2)) / k;
    let dy = (e.clientY - (r.top + r.height / 2)) / k;
    const m = Math.hypot(dx, dy);
    if (m > R) { dx *= R / m; dy *= R / m; }
    knob.style.transform = `translate(${dx}px,${dy}px)`;
    onMove(dx / R, dy / R);
  };
  root.addEventListener('pointerdown', (e) => {
    if (pid !== null) return;
    e.preventDefault();
    pid = e.pointerId;
    try { root.setPointerCapture(pid); } catch { /* abaikan */ }
    knob.classList.add('dragging');
    move(e);
  });
  root.addEventListener('pointermove', (e) => { if (e.pointerId === pid) move(e); });
  const end = (e) => {
    if (e.pointerId !== pid) return;
    pid = null;
    knob.classList.remove('dragging');
    knob.style.transform = '';
    onMove(0, 0);
  };
  ['pointerup', 'pointercancel', 'lostpointercapture'].forEach((t) => root.addEventListener(t, end));
}

makeStick($('stick-l'), (nx, ny) => {
  const T = 0.4;
  inputs.stick.clear();
  if (ny < -T) inputs.stick.add('f');
  if (ny > T) inputs.stick.add('b');
  if (nx < -T) inputs.stick.add('l');
  if (nx > T) inputs.stick.add('r');
  syncCommand();
});
makeStick($('stick-r'), () => { /* stick kanan hanya efek visual */ });

/* keyboard */
const KEYMAP = { w: 'f', arrowup: 'f', s: 'b', arrowdown: 'b', a: 'l', arrowleft: 'l', d: 'r', arrowright: 'r' };

document.addEventListener('keydown', (e) => {
  if (viewApp.hidden || e.ctrlKey || e.metaKey || e.altKey) return;
  const k = e.key.toLowerCase();
  if (KEYMAP[k]) {
    e.preventDefault();
    if (!e.repeat) { inputs.kb.add(KEYMAP[k]); syncCommand(); }
  } else if (k === ' ') {
    e.preventDefault(); stopAll();
  } else if (!e.repeat) {
    if (k === 'g') doGrip();
    else if (k === 'r') doRelease();
    else if (k === 'escape' || k === 'x') toggleEstop();
  }
});
document.addEventListener('keyup', (e) => {
  const k = e.key.toLowerCase();
  if (KEYMAP[k]) { inputs.kb.delete(KEYMAP[k]); syncCommand(); }
  if (k === 'g') $('btn-grip').classList.remove('is-pressed');
  if (k === 'r') $('btn-release').classList.remove('is-pressed');
});
window.addEventListener('blur', stopAll);
document.addEventListener('visibilitychange', () => { if (document.hidden) stopAll(); });

/* ---------------------------------------------------------
   SIMULATOR
   --------------------------------------------------------- */
const ARENA = { w: 617, h: 614 };
const START = { x: 189, y: 298 };                 // pusat robot
const DROP = { x: 380, y: 417, w: 210, h: 170 };
const GRIP_OFFSET = 77;                            // jarak titik capit dari pusat robot
const BOX_START = [
  { x: 65, y: 121 }, { x: 125, y: 121 }, { x: 185, y: 121 }, { x: 485, y: 509 }
];

const sim = { x: START.x, y: START.y, th: 0, v: 0, w: 0, grip: false, holding: null };
const boxes = [];
let deliveredPrev = 1;

const arena = $('arena');
const robotEl = $('robot');

function buildBoxes() {
  boxes.forEach((b) => b.el.remove());
  boxes.length = 0;
  BOX_START.forEach((p) => {
    const el = document.createElement('div');
    el.className = 'cargo';
    el.innerHTML = '<i class="body"></i><i class="tape"></i><i class="label"></i>';
    arena.insertBefore(el, robotEl);
    boxes.push({ el, x: p.x, y: p.y, rot: 0, held: false });
  });
}

const inDrop = (b) =>
  b.x > DROP.x && b.x < DROP.x + DROP.w && b.y > DROP.y && b.y < DROP.y + DROP.h;

function gripPoint() {
  const r = (sim.th * Math.PI) / 180;
  return { x: sim.x + Math.sin(r) * GRIP_OFFSET, y: sim.y - Math.cos(r) * GRIP_OFFSET };
}

function doGrip() {
  if (estop) return;
  $('btn-grip').classList.add('is-pressed');
  sim.grip = true;
  sendBT(C.GRIP);
  if (!sim.holding) {
    const g = gripPoint();
    let best = null, bd = 46;
    boxes.forEach((b) => {
      if (b.held) return;
      const d = Math.hypot(b.x - g.x, b.y - g.y);
      if (d < bd) { bd = d; best = b; }
    });
    if (best) { best.held = true; sim.holding = best; }
  }
  renderGripper();
}

function doRelease() {
  if (estop) return;
  $('btn-release').classList.add('is-pressed');
  sim.grip = false;
  sendBT(C.RELEASE);
  if (sim.holding) { sim.holding.held = false; sim.holding = null; }
  renderGripper();
}

function renderGripper() {
  robotEl.classList.toggle('closed', sim.grip);
  robotEl.classList.toggle('holding', !!sim.holding);
  $('grip-text').textContent = sim.grip ? 'GRIPPER: TERTUTUP' : 'GRIPPER: TERBUKA';
  $('grip-dot').classList.toggle('closed', sim.grip);
  $('btn-grip').classList.toggle('on', sim.grip);
  $('btn-release').classList.toggle('on', !sim.grip);
}

/* tombol Grip / Release */
[['btn-grip', doGrip], ['btn-release', doRelease]].forEach(([id, fn]) => {
  const el = $(id);
  el.addEventListener('pointerdown', (e) => { e.preventDefault(); fn(); });
  ['pointerup', 'pointercancel', 'pointerleave'].forEach((t) =>
    el.addEventListener(t, () => el.classList.remove('is-pressed')));
  el.addEventListener('contextmenu', (e) => e.preventDefault());
});

/* Emergency stop */
function toggleEstop() {
  estop = !estop;
  $('btn-estop').classList.toggle('active', estop);
  robotEl.classList.toggle('estop-on', estop);
  if (estop) {
    clearInputs();
    clearInterval(repeatTimer);
    dpadBtns.forEach((b) => b.classList.remove('is-pressed'));
    lastCmd = C.STOP;
    sendBT(C.ESTOP);
    toast('E-STOP AKTIF — tekan EMERGENCY lagi untuk reset', 4200);
  } else {
    sendBT(C.ESTOP_RESET);
    toast('E-Stop dilepas — kontrol aktif kembali');
  }
  updateLed();
}
$('btn-estop').addEventListener('pointerdown', (e) => { e.preventDefault(); toggleEstop(); });

/* Home = reset simulator */
$('btn-home').addEventListener('click', () => {
  Object.assign(sim, { x: START.x, y: START.y, th: 0, v: 0, w: 0, grip: false, holding: null });
  buildBoxes();
  deliveredPrev = boxes.filter((b) => inDrop(b)).length;
  renderGripper();
  toast('Simulator direset ke posisi awal.');
});

function updateLed() {
  robotEl.style.setProperty('--led', estop ? '#ff3b30' : bt.char ? '#4ade80' : '#7fb2ff');
}

/* loop fisika */
let lastT = performance.now();
function frame(t) {
  const dt = Math.min(0.05, (t - lastT) / 1000);
  lastT = t;
  if (!viewApp.hidden) { step(dt); render(); }
  requestAnimationFrame(frame);
}

function step(dt) {
  const { SPEED_PX, TURN_DEG } = CONFIG.SIM;
  let tv = 0, tw = 0;
  if (!estop) {
    const d = effDir();
    tv = ((d.f ? 1 : 0) - (d.b ? 1 : 0)) * SPEED_PX;
    tw = ((d.r ? 1 : 0) - (d.l ? 1 : 0)) * TURN_DEG;
  }
  const k = Math.min(1, dt * (estop ? 30 : 14));
  sim.v += (tv - sim.v) * k;
  sim.w += (tw - sim.w) * k;
  if (Math.abs(sim.v) < 0.5 && tv === 0) sim.v = 0;
  if (Math.abs(sim.w) < 0.5 && tw === 0) sim.w = 0;

  sim.th = (sim.th + sim.w * dt) % 360;
  const r = (sim.th * Math.PI) / 180;
  sim.x += Math.sin(r) * sim.v * dt;
  sim.y -= Math.cos(r) * sim.v * dt;

  // batas arena berdasarkan kotak pembatas robot yang berputar (120 x 170)
  const s = Math.abs(Math.sin(r)), c = Math.abs(Math.cos(r));
  const hw = c * 60 + s * 85, hh = s * 60 + c * 85;
  sim.x = Math.max(hw, Math.min(ARENA.w - hw, sim.x));
  sim.y = Math.max(hh, Math.min(ARENA.h - hh, sim.y));

  if (sim.holding) {
    const g = gripPoint();
    sim.holding.x = g.x; sim.holding.y = g.y; sim.holding.rot = sim.th;
  }
}

const fmt = (n) => (Math.abs(n) < 0.05 ? 0 : n).toFixed(1);

function render() {
  robotEl.style.transform = `translate(${sim.x - 60}px,${sim.y - 85}px) rotate(${sim.th}deg)`;
  boxes.forEach((b) => {
    b.el.style.transform = `translate(${b.x - 22}px,${b.y - 22}px) rotate(${b.rot}deg)`;
    b.el.classList.toggle('held', b.held);
  });
  const P = CONFIG.SIM.PX_PER_M;
  $('hud-pos').textContent = `X: ${fmt((sim.x - START.x) / P)}  Y: ${fmt((START.y - sim.y) / P)}`;
  $('hud-speed').textContent = `KECEPATAN: ${(Math.abs(sim.v) / P).toFixed(1)} m/s`;

  const n = boxes.filter((b) => !b.held && inDrop(b)).length;
  $('hud-cargo').textContent = `KOTAK: ${n}/${boxes.length}`;
  if (n > deliveredPrev) toast(n === boxes.length ? 'Semua kotak terkirim!' : `Kotak terkirim ${n}/${boxes.length}`);
  deliveredPrev = n;
}

/* ---------------------------------------------------------
   BATERAI (Battery Status API) & INTERNET (navigator.onLine)
   --------------------------------------------------------- */
function setBattery(pct, charging, estimated) {
  $('bat-val').textContent = `${pct}%`;
  const fill = $('bat-fill');
  fill.style.width = `${Math.max(1, (pct / 100) * 21)}px`;
  const color = pct <= 20 ? '#ff5451' : pct <= 50 ? '#f5a624' : '#4ade80';
  fill.style.background = color;
  const dot = $('bat-dot');
  dot.style.background = estimated ? '#f5a624' : color;
  dot.style.color = estimated ? '#f5a624' : color;
  dot.classList.toggle('charging', !!charging);
  $('ind-bat').title = estimated
    ? 'Browser tidak mendukung Battery Status API — nilai cadangan'
    : `Baterai perangkat${charging ? ' (mengisi daya)' : ''}`;
}

async function initBattery() {
  const fallback = () => setBattery(87, false, true);
  if (!navigator.getBattery) return fallback();
  try {
    const b = await navigator.getBattery();
    const upd = () => setBattery(Math.round(b.level * 100), b.charging, false);
    upd();
    ['levelchange', 'chargingchange'].forEach((ev) => b.addEventListener(ev, upd));
  } catch { fallback(); }
}

function updateNet() {
  const online = navigator.onLine;
  const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
  let text = 'ONLINE', bars = 4;
  if (!online) { text = 'OFFLINE'; bars = 0; }
  else if (conn) {
    if (conn.downlink) text = `${conn.downlink} Mbps`;
    bars = { '4g': 4, '3g': 3, '2g': 2, 'slow-2g': 1 }[conn.effectiveType] || 4;
  }
  $('net-val').textContent = text;
  $('ind-net').classList.toggle('off', !online);
  [...$('net-bars').children].forEach((el, i) => el.classList.toggle('on', i < bars));
}
window.addEventListener('online', updateNet);
window.addEventListener('offline', updateNet);
(navigator.connection || {}).onchange = updateNet;

/* ---------------------------------------------------------
   Mulai
   --------------------------------------------------------- */
function enterApp() {
  showView('app');
  setBtUI(bt.char ? 'connected' : 'disconnected');
}

buildBoxes();
renderGripper();
updateLed();
updateNet();
initBattery();
requestAnimationFrame(frame);

if (store.get('sessionStorage', SESSION_KEY) === '1') enterApp();
else showView('login');