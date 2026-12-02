'use strict';
/* =========================================================
   TRANSPORTER CONTROLLER — script.js (v2.0)
   ========================================================= */

const CONFIG = {
  LOGIN: { username: 'admin', password: 'admin123' },

  COMMANDS: {
    FORWARD: 'F',   BACKWARD: 'B',   LEFT: 'L',      RIGHT: 'R',   STOP: 'S',
    FWD_LEFT: 'G',  FWD_RIGHT: 'I',  BACK_LEFT: 'H', BACK_RIGHT: 'J',
    GRIP: 'C',      RELEASE: 'O',
    ESTOP: 'X',     ESTOP_RESET: 'Z',
    SPEED_LOW: '1', SPEED_MED: '2',  SPEED_HIGH: '3'
  },
  TERMINATOR: '',
  REPEAT_MS: 0,

  BLE_PROFILES: [
    { name: 'BLE UART FFE0 (HM-10, JDY-08, CC2541)',
      service: '0000ffe0-0000-1000-8000-00805f9b34fb',
      write:   '0000ffe1-0000-1000-8000-00805f9b34fb' },
    { name: 'Nordic UART (nRF52, ESP32 NUS)',
      service: '6e400001-b5a3-f393-e0a9-e50e24dcca9e',
      write:   '6e400002-b5a3-f393-e0a9-e50e24dcca9e',
      notify:  '6e400003-b5a3-f393-e0a9-e50e24dcca9e' }
  ],

  SPEED_PRESETS: {
    low:  { mult: 0.6, cmd: '1', label: 'LOW' },
    med:  { mult: 1.0, cmd: '2', label: 'MED' },
    high: { mult: 1.5, cmd: '3', label: 'HIGH' }
  },

  SIM: { SPEED_PX: 180, TURN_DEG: 110, PX_PER_M: 600 }
};

const C = CONFIG.COMMANDS;
const $ = (id) => document.getElementById(id);

/* ---------------------------------------------------------
   Utilitas & Log TX/RX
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

const logList = $('log-list');
function appendLog(type, text) {
  const now = new Date();
  const ts = now.toTimeString().slice(0, 8);
  const row = document.createElement('div');
  row.className = `log-item ${type}`;
  row.innerHTML = `<span class="t">${ts}</span><span class="dir">[${type.toUpperCase()}]</span><span class="msg"></span>`;
  row.querySelector('.msg').textContent = text;
  logList.appendChild(row);
  if (logList.children.length > 120) logList.firstChild.remove();
  logList.scrollTop = logList.scrollHeight;
}

/* ---------------------------------------------------------
   Tampilan & Skala Kanvas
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
const BEST_TIME_KEY = 'tc_best_time_ms';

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
  stopAutoPilot(false);
  stopAll();
  if (estop) toggleEstop();
  await disconnectBT();
  store.del('sessionStorage', SESSION_KEY);
  showView('login');
}
$('btn-logout').addEventListener('click', logout);

/* ---------------------------------------------------------
   BLUETOOTH (Web Bluetooth — BLE UART + RX Notify)
   --------------------------------------------------------- */
const bt = { device: null, char: null, rxChar: null, queue: Promise.resolve(), profile: null };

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
    toast('Web Bluetooth tidak tersedia. Pakai Chrome/Edge lewat HTTPS atau localhost.', 5200);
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
        const ch = await svc.getCharacteristic(prof.write);
        let rxCh = null;
        try {
          rxCh = await svc.getCharacteristic(prof.notify || prof.write);
          if (rxCh.properties.notify) {
            await rxCh.startNotifications();
            rxCh.addEventListener('characteristicvaluechanged', (ev) => {
              const txt = new TextDecoder().decode(ev.target.value).trim();
              if (txt) appendLog('rx', txt);
            });
          }
        } catch { /* karakteristik notify opsional */ }
        found = { ch, rxCh, prof };
        break;
      } catch { /* coba profil berikutnya */ }
    }
    if (!found) throw new Error('Layanan UART BLE tidak ditemukan pada perangkat ini.');

    bt.char = found.ch;
    bt.rxChar = found.rxCh;
    bt.profile = found.prof;
    setBtUI('connected', `${device.name || 'Perangkat'} · ${found.prof.name}`);
    appendLog('sys', `Terhubung ke ${device.name || 'Perangkat'} (${found.prof.name})`);
    toast(`Terhubung ke ${device.name || 'robot'}`);
    lastCmd = C.STOP;
    sendBT(C.STOP);
  } catch (err) {
    bt.char = null;
    bt.rxChar = null;
    if (bt.device && bt.device.gatt && bt.device.gatt.connected) bt.device.gatt.disconnect();
    bt.device = null;
    setBtUI('disconnected');
    if (err && err.name === 'NotFoundError') toast('Pemilihan perangkat dibatalkan.');
    else toast(`Gagal menyambung: ${err.message || err}`, 5000);
  }
}

function onBtDisconnected() {
  bt.char = null;
  bt.rxChar = null;
  bt.device = null;
  setBtUI('disconnected');
  appendLog('sys', 'Koneksi Bluetooth terputus.');
  toast('Bluetooth terputus. Mode simulasi tetap berjalan.');
}

async function disconnectBT() {
  if (bt.char) {
    try { await writeBT(new TextEncoder().encode(C.STOP + CONFIG.TERMINATOR)); } catch { /* abaikan */ }
  }
  if (bt.device && bt.device.gatt && bt.device.gatt.connected) bt.device.gatt.disconnect();
  bt.char = null;
  bt.rxChar = null;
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

function sendBT(cmd) {
  const modeTag = bt.char ? '' : ' (sim)';
  $('hud-tx').textContent = `TX: ${cmd}${modeTag}`;
  appendLog('tx', `${cmd}${modeTag}`);
  if (!bt.char) return false;
  const data = new TextEncoder().encode(cmd + CONFIG.TERMINATOR);
  bt.queue = bt.queue.then(() => writeBT(data)).catch((e) => appendLog('sys', `Gagal kirim: ${e.message}`));
  return true;
}

/* ---------------------------------------------------------
   KECEPATAN & JEJAK LINTASAN
   --------------------------------------------------------- */
let speedKey = 'med';
let showTrail = true;

function setSpeedPreset(key) {
  if (!CONFIG.SPEED_PRESETS[key]) return;
  speedKey = key;
  document.querySelectorAll('.spd-btn').forEach((b) =>
    b.classList.toggle('active', b.dataset.spd === key));
  sendBT(CONFIG.SPEED_PRESETS[key].cmd);
  toast(`Kecepatan: ${CONFIG.SPEED_PRESETS[key].label}`, 1500);
}

document.querySelectorAll('.spd-btn').forEach((b) =>
  b.addEventListener('click', () => setSpeedPreset(b.dataset.spd)));

const trailCanvas = $('trail-canvas');
const trailCtx = trailCanvas.getContext('2d');
trailCtx.lineWidth = 2.5;
trailCtx.lineCap = 'round';
trailCtx.strokeStyle = 'rgba(77, 142, 255, 0.45)';

function clearTrail() {
  trailCtx.clearRect(0, 0, trailCanvas.width, trailCanvas.height);
}

$('btn-trail').addEventListener('click', () => {
  showTrail = !showTrail;
  trailCanvas.hidden = !showTrail;
  $('btn-trail').classList.toggle('active', showTrail);
  $('btn-trail').textContent = showTrail ? 'TRAIL: ON' : 'TRAIL: OFF';
});

$('btn-clear-trail').addEventListener('click', () => {
  clearTrail();
  toast('Jejak lintasan dibersihkan.', 1600);
});

/* ---------------------------------------------------------
   INPUT: D-pad, Stick, Keyboard, Auto-Pilot
   --------------------------------------------------------- */
const inputs = { kb: new Set(), ui: new Set(), stick: new Set(), auto: new Set() };
let estop = false;
let autoPilot = false;
let lastCmd = C.STOP;
let repeatTimer = null;

function effDir() {
  const all = new Set([...inputs.kb, ...inputs.ui, ...inputs.stick, ...inputs.auto]);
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
  inputs.kb.clear(); inputs.ui.clear(); inputs.stick.clear(); inputs.auto.clear();
}
function stopAll() {
  clearInputs();
  syncCommand();
}

function stopAutoPilot(notify = true) {
  if (!autoPilot) return;
  autoPilot = false;
  inputs.auto.clear();
  $('btn-auto').classList.remove('active');
  syncCommand();
  if (notify) toast('Auto-Pilot dimatikan.', 1800);
}

function toggleAutoPilot() {
  if (estop) { toast('Lepas E-Stop terlebih dahulu.'); return; }
  if (autoPilot) {
    stopAutoPilot(true);
    return;
  }
  const remaining = boxes.filter((b) => !b.held && !inDrop(b));
  if (!sim.holding && remaining.length === 0) {
    toast('Semua kotak sudah berada di Zona Taruh!');
    return;
  }
  autoPilot = true;
  $('btn-auto').classList.add('active');
  appendLog('sys', 'Auto-Pilot diaktifkan.');
  toast('Auto-Pilot aktif — mengambil & mengantar kotak otomatis');
}
$('btn-auto').addEventListener('click', toggleAutoPilot);

/* tombol arah di layar */
dpadBtns.forEach((btn) => {
  const key = btn.dataset.dir;
  let pid = null;
  const release = () => { if (pid === null) return; pid = null; inputs.ui.delete(key); syncCommand(); };
  btn.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    stopAutoPilot(false);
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
function makeStick(root, readoutEl, onMove) {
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
    const nx = dx / R, ny = dy / R;
    if (readoutEl) readoutEl.textContent = `X: ${nx.toFixed(2)} · Y: ${(-ny).toFixed(2)}`;
    onMove(nx, ny);
  };
  root.addEventListener('pointerdown', (e) => {
    if (pid !== null) return;
    e.preventDefault();
    stopAutoPilot(false);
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
    if (readoutEl) readoutEl.textContent = 'X: 0.00 · Y: 0.00';
    onMove(0, 0);
  };
  ['pointerup', 'pointercancel', 'lostpointercapture'].forEach((t) => root.addEventListener(t, end));
}

makeStick($('stick-l'), $('stick-l-val'), (nx, ny) => {
  const T = 0.4;
  inputs.stick.clear();
  if (ny < -T) inputs.stick.add('f');
  if (ny > T) inputs.stick.add('b');
  if (nx < -T) inputs.stick.add('l');
  if (nx > T) inputs.stick.add('r');
  syncCommand();
});
makeStick($('stick-r'), $('stick-r-val'), () => { /* pembacaan posisi analog kanan */ });

/* keyboard */
const KEYMAP = { w: 'f', arrowup: 'f', s: 'b', arrowdown: 'b', a: 'l', arrowleft: 'l', d: 'r', arrowright: 'r' };

document.addEventListener('keydown', (e) => {
  if (viewApp.hidden || e.ctrlKey || e.metaKey || e.altKey) return;
  const k = e.key.toLowerCase();
  if (KEYMAP[k]) {
    e.preventDefault();
    stopAutoPilot(false);
    if (!e.repeat) { inputs.kb.add(KEYMAP[k]); syncCommand(); }
  } else if (k === ' ') {
    e.preventDefault();
    stopAutoPilot(false);
    stopAll();
  } else if (!e.repeat) {
    if (k === 'g') { stopAutoPilot(false); doGrip(); }
    else if (k === 'r') { stopAutoPilot(false); doRelease(); }
    else if (k === 'escape' || k === 'x') toggleEstop();
    else if (k === 'p') toggleAutoPilot();
    else if (k === '1') setSpeedPreset('low');
    else if (k === '2') setSpeedPreset('med');
    else if (k === '3') setSpeedPreset('high');
    else if (k === 'l') toggleModal('modal-log');
    else if (e.key === '?') toggleModal('modal-help');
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
   DRAWER LOG & MODAL BANTUAN
   --------------------------------------------------------- */
function toggleModal(id) {
  const target = $(id);
  const willOpen = target.hidden;
  $('modal-log').hidden = true;
  $('modal-help').hidden = true;
  if (willOpen) target.hidden = false;
}

$('btn-log').addEventListener('click', () => toggleModal('modal-log'));
$('pill-tx').addEventListener('click', () => toggleModal('modal-log'));
$('close-log').addEventListener('click', () => { $('modal-log').hidden = true; });
$('btn-clear-log').addEventListener('click', () => { logList.innerHTML = ''; });

$('btn-help').addEventListener('click', () => toggleModal('modal-help'));
$('close-help').addEventListener('click', () => { $('modal-help').hidden = true; });

/* ---------------------------------------------------------
   SIMULATOR & TIMER MISI
   --------------------------------------------------------- */
const ARENA = { w: 617, h: 614 };
const START = { x: 189, y: 298 };
const DROP = { x: 380, y: 417, w: 210, h: 170 };
const GRIP_OFFSET = 77;
const BOX_START = [
  { x: 65, y: 121 }, { x: 125, y: 121 }, { x: 185, y: 121 }, { x: 485, y: 509 }
];

const sim = { x: START.x, y: START.y, th: 0, v: 0, w: 0, grip: false, holding: null };
const boxes = [];
let deliveredPrev = 1;

const mission = { running: false, done: false, elapsedMs: 0, bestMs: Number(store.get('localStorage', BEST_TIME_KEY)) || null };

function formatDuration(ms) {
  const totalSec = ms / 1000;
  const min = Math.floor(totalSec / 60);
  const sec = (totalSec % 60).toFixed(1).padStart(4, '0');
  return `${String(min).padStart(2, '0')}:${sec}`;
}

function renderTimer() {
  const bestStr = mission.bestMs ? formatDuration(mission.bestMs) : '--:--';
  $('hud-timer').textContent = `${formatDuration(mission.elapsedMs)} · BEST ${bestStr}`;
}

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

[['btn-grip', doGrip], ['btn-release', doRelease]].forEach(([id, fn]) => {
  const el = $(id);
  el.addEventListener('pointerdown', (e) => { e.preventDefault(); stopAutoPilot(false); fn(); });
  ['pointerup', 'pointercancel', 'pointerleave'].forEach((t) =>
    el.addEventListener(t, () => el.classList.remove('is-pressed')));
  el.addEventListener('contextmenu', (e) => e.preventDefault());
});

function toggleEstop() {
  estop = !estop;
  if (estop) stopAutoPilot(false);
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

/* Konfirmasi Reset 2x klik pada tombol Home */
let resetConfirmTimer = null;
let resetArmed = false;

function performReset() {
  stopAutoPilot(false);
  stopAll();
  Object.assign(sim, { x: START.x, y: START.y, th: 0, v: 0, w: 0, grip: false, holding: null });
  buildBoxes();
  clearTrail();
  deliveredPrev = boxes.filter((b) => inDrop(b)).length;
  mission.running = false;
  mission.done = false;
  mission.elapsedMs = 0;
  renderTimer();
  renderGripper();
  appendLog('sys', 'Simulator & timer misi direset.');
  toast('Simulator direset ke posisi awal.');
}

$('btn-home').addEventListener('click', () => {
  const btn = $('btn-home');
  if (!resetArmed) {
    resetArmed = true;
    btn.classList.add('confirming');
    toast('Klik tombol Home sekali lagi dalam 3 detik untuk reset simulator.', 2800);
    clearTimeout(resetConfirmTimer);
    resetConfirmTimer = setTimeout(() => {
      resetArmed = false;
      btn.classList.remove('confirming');
    }, 3000);
  } else {
    resetArmed = false;
    clearTimeout(resetConfirmTimer);
    btn.classList.remove('confirming');
    performReset();
  }
});

function updateLed() {
  robotEl.style.setProperty('--led', estop ? '#ff3b30' : autoPilot ? '#f5a624' : bt.char ? '#4ade80' : '#7fb2ff');
}

/* Logika Auto-Pilot Sederhana */
function updateAutoPilot() {
  if (!autoPilot || estop) return;
  inputs.auto.clear();

  const g = gripPoint();
  let target = null;
  let mode = 'pickup';

  if (sim.holding) {
    const deliveredCount = boxes.filter((b) => !b.held && inDrop(b)).length;
    target = { x: 445 + (deliveredCount % 2) * 75, y: 465 + Math.floor(deliveredCount / 2) * 65 };
    mode = 'drop';
  } else {
    const pending = boxes.filter((b) => !b.held && !inDrop(b));
    if (pending.length === 0) {
      stopAutoPilot(false);
      toast('Auto-Pilot selesai: seluruh kotak telah diantar!');
      return;
    }
    pending.sort((a, b) => Math.hypot(a.x - g.x, a.y - g.y) - Math.hypot(b.x - g.x, b.y - g.y));
    target = pending[0];
    mode = 'pickup';
  }

  const dx = target.x - g.x;
  const dy = target.y - g.y;
  const dist = Math.hypot(dx, dy);

  if (mode === 'pickup' && dist < 24) {
    doGrip();
    syncCommand();
    return;
  }
  if (mode === 'drop' && dist < 24) {
    doRelease();
    syncCommand();
    return;
  }

  const desiredDeg = (Math.atan2(dx, -dy) * 180) / Math.PI;
  let diff = ((desiredDeg - sim.th + 540) % 360) - 180;

  if (Math.abs(diff) > 10) {
    inputs.auto.add(diff > 0 ? 'r' : 'l');
  }
  if (Math.abs(diff) < 35) {
    inputs.auto.add('f');
  }
  syncCommand();
}

/* Loop Fisika */
let lastT = performance.now();
function frame(t) {
  const dt = Math.min(0.05, (t - lastT) / 1000);
  lastT = t;
  if (!viewApp.hidden) {
    if (autoPilot) updateAutoPilot();
    step(dt);
    render();
  }
  requestAnimationFrame(frame);
}

function step(dt) {
  const mult = CONFIG.SPEED_PRESETS[speedKey].mult;
  const SPEED_PX = CONFIG.SIM.SPEED_PX * mult;
  const TURN_DEG = CONFIG.SIM.TURN_DEG * (0.85 + mult * 0.25);

  let tv = 0, tw = 0;
  if (!estop) {
    const d = effDir();
    tv = ((d.f ? 1 : 0) - (d.b ? 1 : 0)) * SPEED_PX;
    tw = ((d.r ? 1 : 0) - (d.l ? 1 : 0)) * TURN_DEG;
  }

  if ((tv !== 0 || tw !== 0) && !mission.running && !mission.done) {
    mission.running = true;
  }
  if (mission.running) {
    mission.elapsedMs += dt * 1000;
  }

  const k = Math.min(1, dt * (estop ? 30 : 14));
  sim.v += (tv - sim.v) * k;
  sim.w += (tw - sim.w) * k;
  if (Math.abs(sim.v) < 0.5 && tv === 0) sim.v = 0;
  if (Math.abs(sim.w) < 0.5 && tw === 0) sim.w = 0;

  const prevX = sim.x, prevY = sim.y;
  sim.th = (sim.th + sim.w * dt) % 360;
  const r = (sim.th * Math.PI) / 180;
  const nextX = sim.x + Math.sin(r) * sim.v * dt;
  const nextY = sim.y - Math.cos(r) * sim.v * dt;

  const s = Math.abs(Math.sin(r)), c = Math.abs(Math.cos(r));
  const hw = c * 60 + s * 85, hh = s * 60 + c * 85;
  sim.x = Math.max(hw, Math.min(ARENA.w - hw, nextX));
  sim.y = Math.max(hh, Math.min(ARENA.h - hh, nextY));

  const hitWall = Math.abs(sim.x - nextX) > 0.2 || Math.abs(sim.y - nextY) > 0.2;
  arena.classList.toggle('wall-hit', hitWall);

  if (showTrail && Math.hypot(sim.x - prevX, sim.y - prevY) > 0.3) {
    trailCtx.beginPath();
    trailCtx.moveTo(prevX, prevY);
    trailCtx.lineTo(sim.x, sim.y);
    trailCtx.stroke();
  }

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
  renderTimer();

  // Radar target terdekat & indikator siap taruh
  const g = gripPoint();
  const readyToDrop = !!sim.holding && inDrop(sim.holding);
  $('zone-drop').classList.toggle('ready', readyToDrop);

  if (sim.holding) {
    const dDrop = Math.hypot(485 - g.x, 502 - g.y) / P;
    $('hud-radar').textContent = readyToDrop
      ? 'ZONA TARUH: SIAP DILEPAS (R)'
      : `ZONA TARUH: ${dDrop.toFixed(2)} m`;
  } else {
    const pending = boxes.filter((b) => !b.held && !inDrop(b));
    if (pending.length) {
      const nearest = Math.min(...pending.map((b) => Math.hypot(b.x - g.x, b.y - g.y)));
      $('hud-radar').textContent = nearest < 46
        ? 'KOTAK TERDETEKSI: SIAP GRIP (G)'
        : `TARGET KOTAK: ${(nearest / P).toFixed(2)} m`;
    } else {
      $('hud-radar').textContent = 'MISI SELESAI: 4/4 KOTAK';
    }
  }

  const n = boxes.filter((b) => !b.held && inDrop(b)).length;
  $('hud-cargo').textContent = `KOTAK: ${n}/${boxes.length}`;
  if (n > deliveredPrev) {
    if (n === boxes.length) {
      mission.running = false;
      mission.done = true;
      if (!mission.bestMs || mission.elapsedMs < mission.bestMs) {
        mission.bestMs = mission.elapsedMs;
        store.set('localStorage', BEST_TIME_KEY, String(Math.round(mission.bestMs)));
        toast(`Rekor baru! Semua kotak terkirim dalam ${formatDuration(mission.elapsedMs)}`, 4200);
      } else {
        toast(`Semua kotak terkirim! Waktu: ${formatDuration(mission.elapsedMs)}`, 3800);
      }
    } else {
      toast(`Kotak terkirim ${n}/${boxes.length}`);
    }
  }
  deliveredPrev = n;
}

/* ---------------------------------------------------------
   BATERAI & INTERNET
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
renderTimer();
updateLed();
updateNet();
initBattery();
appendLog('sys', 'Sistem Transporter Controller siap.');
requestAnimationFrame(frame);

if (store.get('sessionStorage', SESSION_KEY) === '1') enterApp();
else showView('login');