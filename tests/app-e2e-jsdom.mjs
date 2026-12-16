// Two "Whalebooks" running the real web app (index.html + JS) against a running server,
// each with a mocked micro:bit (Web Bluetooth). Needs jsdom:  npm i -D jsdom
//   node tests/app-e2e-jsdom.mjs http://127.0.0.1:8787 dev-key-1234
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

const BASE = (process.argv[2] || 'http://127.0.0.1:8787').replace(/\/+$/, '');
const KEY = process.argv[3] || 'dev-key-1234';
const ROOM = 'e2e-' + Date.now().toString(36);
const pub = new URL('../public/', import.meta.url);
const html = readFileSync(new URL('index.html', pub), 'utf8').replace(/<script src="[^"]+"><\/script>/g, '');
const scripts = ['roulette-core.js', 'inventory-core.js', 'prize-icons.js', 'app.js'].map(f => readFileSync(new URL(f, pub), 'utf8'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms, what) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = fn(); if (v) return v; await sleep(50); }
  throw new Error('timeout: ' + what);
}
const api = (path, opts = {}) => fetch(`${BASE}/api/rooms/${ROOM}/${path}`, {
  method: opts.method || 'GET', headers: { 'Content-Type': 'application/json', 'X-Roulette-Key': KEY },
  body: opts.body ? JSON.stringify(opts.body) : undefined }).then(r => r.json());

function whalebook(name) {
  const dom = new JSDOM(html, { url: `${BASE}/?room=${ROOM}`, runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  w.fetch = (u, o) => fetch(new URL(String(u), w.location.href), o);
  w.WebSocket = WebSocket;
  Object.defineProperty(w, 'isSecureContext', { get: () => true });
  const ctx = new Proxy({}, { get: (t, k) => k === 'measureText' ? (() => ({ width: 10 })) : k === 'createLinearGradient' ? (() => ({ addColorStop() {} })) : (() => {}), set: () => true });
  w.HTMLCanvasElement.prototype.getContext = () => ctx;
  w.HTMLElement.prototype.getBoundingClientRect = () => ({ left: 0, top: 0, width: 600, height: 600, right: 600, bottom: 600 });
  w.confirm = () => true;
  w.prompt = () => KEY; // operator types the key only when editing/undoing
  w.localStorage.setItem('roulette-device', JSON.stringify(name));
  // micro:bit mock (same GATT shape as the original browser test)
  const listeners = new Map(); const power = { off: false };
  const data = { value: new w.DataView(new w.ArrayBuffer(6)), addEventListener: (n, f) => listeners.set(n, f), removeEventListener() {}, async startNotifications() { return this; }, async stopNotifications() {} };
  const service = { async getCharacteristic(u) { return u.startsWith('e95dca4b') ? data : { async writeValueWithResponse() {} }; } };
  const dev = { listeners: new Map(), addEventListener(k, f) { this.listeners.set(k, f); }, removeEventListener() {},
    gatt: { connected: false, async connect() { if (power.off) { const e = new Error('Unknown error when connecting'); e.name = 'NetworkError'; throw e; } this.connected = true; return { getPrimaryService: async () => service }; }, disconnect() { this.connected = false; } } };
  Object.defineProperty(w.navigator, 'bluetooth', { value: { requestDevice: async () => dev } });
  const emit = (x, y, z) => { if (!dev.gatt.connected || mute.on) return; [x, y, z].forEach((v, i) => data.value.setInt16(i * 2, Math.round(v * 1000), true)); listeners.get('characteristicvaluechanged')?.({ target: data }); };
  // A real micro:bit streams samples all the time, also at rest.
  const mute = { on: false }; let shaking = false;
  setInterval(() => { if (!shaking) emit(0, 0, 1); }, 40);
  // Radio drop: Chrome marks the link closed and fires gattserverdisconnected.
  const drop = () => { dev.gatt.connected = false; dev.listeners.get('gattserverdisconnected')?.({ target: dev }); };
  const shake = (seconds = 1.6) => new Promise(resolve => {
    const start = Date.now(); shaking = true;
    const loop = setInterval(() => {
      const t = (Date.now() - start) / 1000;
      if (t > seconds + 1) { clearInterval(loop); shaking = false; resolve(); return; }
      if (t > seconds) { emit(0, 0, 1); return; }
      const beat = Math.sin(t * 2 * Math.PI * 4.4), amp = 1.25 + Math.sin(t * 2.4) * .32;
      emit(beat * amp, Math.cos(t * 2 * Math.PI * 4.4) * .72, 1 + Math.sin(t * 2 * Math.PI * 8.8) * .43);
    }, 20);
  });
  for (const code of scripts) w.eval(code);
  const $ = id => w.document.getElementById(id);
  return { w, $, shake, drop, mute, dev, power, diag: () => w.__rouletteDiagnostics(), close: () => w.close() };
}

// Seed a tiny room: 4 prizes in total.
await api('init', { method: 'POST', body: { rows: [{ name: '키캡', grade: 1, limit: 1 }, { name: '핫팩 2개', grade: 5, limit: 3 }] } });
const A = whalebook('1번'), B = whalebook('2번');
await until(() => A.diag().server.ready && B.diag().server.ready, 8000, 'both connected');
assert.equal(A.diag().prizes.length, 2);
assert.match(A.$('serverState').textContent, /서버 연결됨 · 방 e2e-/);

// Connect the mocked micro:bits.
A.$('connectBtn').click(); B.$('connectBtn').click();
await until(() => A.diag().connected && B.diag().connected, 3000, 'ble connected');

// Radio drop: A reconnects to the same micro:bit by itself, without the device chooser.
let choosers = 0; const chooser = A.w.navigator.bluetooth.requestDevice;
A.w.navigator.bluetooth.requestDevice = async (...a) => { choosers++; return chooser(...a); };
A.drop();
assert.equal(A.diag().connected, false);
assert.match(A.$('connectionState').textContent, /다시 연결 중/);
await until(() => A.diag().connected, 4000, 'A reconnected after a drop');
assert.equal(choosers, 0, 'no chooser needed');
// micro:bit switched off for a while: A keeps trying, then gets it back once it is on again.
A.power.off = true; A.drop();
await sleep(3500);
assert.equal(A.diag().connected, false);
assert.match(A.$('connectionState').textContent, /다시 연결 중/);
A.power.off = false;
await until(() => A.diag().connected, 9000, 'A reconnected once the micro:bit came back');
// Data stops while Chrome still reports a link: A rebuilds it.
A.mute.on = true;
await until(() => !A.diag().connected, 7000, 'stalled link noticed');
A.mute.on = false;
await until(() => A.diag().connected, 6000, 'A reconnected after a stall');
// Operator's own disconnect stays disconnected.
A.$('connectBtn').click();
await sleep(1500);
assert.equal(A.diag().connected, false, 'manual disconnect is not undone');
assert.match(A.$('connectionState').textContent, /미연결/);
A.$('connectBtn').click();
await until(() => A.diag().connected, 3000, 'A connected again by hand');
console.log('micro:bit link: auto reconnect after drop and stall, manual disconnect respected');

// Practice round on A: plays the whole show but never touches the shared stock.
A.$('testBtn').click();
await until(() => A.diag().state === 'result', 9000, 'practice result');
assert.equal(A.diag().demo, true);
assert.equal((await api('state')).state.counts.issued, 0, 'practice round took nothing');
A.$('overlayNext').click();

// Real round on A: the server picks, A lands on it, B sees the stock drop.
await A.shake();
await until(() => A.diag().state === 'result', 9000, 'A result');
let server = (await api('state')).state;
assert.equal(server.counts.issued, 1);
assert.equal(server.history[0].device, '1번');
assert.equal(server.history[0].prize, A.diag().prizes[A.diag().winner], 'the wheel stopped on the prize the server gave');
await until(() => B.diag().inventory.reduce((a, r) => a + r.issued, 0) === 1, 3000, 'B got the update');
console.log('A won:', server.history[0].prize, '· B updated live');

// Both shake at the same moment until the stock runs out.
A.$('overlayNext').click();
let wins = 1;
for (let round = 0; round < 4 && wins < 4; round++) {
  await Promise.all([A.shake(), B.shake()]);
  await until(() => ['result', 'ready'].includes(A.diag().state) && ['result', 'ready'].includes(B.diag().state) && !A.diag().server.inFlight && !B.diag().server.inFlight, 9000, 'both settled');
  await sleep(300);
  wins = (await api('state')).state.counts.issued;
  for (const s of [A, B]) if (s.diag().state === 'result') s.$('overlayNext').click();
  await sleep(300);
}
server = (await api('state')).state;
assert.equal(server.counts.issued, 4, 'exactly 4 prizes left the shared stock');
for (const r of server.inventory) assert.equal(r.issued, r.limit);
await until(() => A.diag().prizes.length === 0 && B.diag().prizes.length === 0, 3000, 'both wheels empty');
assert.match(A.$('mainTitle').textContent, /모두 소진/);
console.log('history:', server.history.map(h => `${h.device}:${h.prize}`).join(', '));

// Operator undo on B (its own last win, if it had one) puts one back on both screens.
const bLast = server.history.find(h => h.device === '2번');
if (bLast) {
  B.$('undoLast').click();
  await until(() => A.diag().prizes.length === 1, 3000, 'undo visible on A');
  console.log('B undid', bLast.prize, '→ A shows it again');
}

// Reply lost on the way back (server DID pick a prize): A gives up, voids the round, stock returns.
if (bLast) {
  const realFetch = A.w.fetch; let dropped = 0;
  A.w.fetch = async (u, o) => { const r = await realFetch(u, o); if (String(u).endsWith('/draw')) { dropped++; throw new TypeError('network'); } return r; };
  await A.shake();
  await until(() => A.diag().state === 'ready' && !A.diag().server.inFlight && dropped > 0, 15000, 'A voided the round');
  A.w.fetch = realFetch;
  await sleep(800);
  const s = (await api('state')).state;
  assert.equal(s.counts.issued, 3, 'the prize the server picked was put back');
  assert.match(A.$('warning').textContent, /무효|되돌렸/);
  console.log('lost reply → round voided, stock restored (draw attempts dropped:', dropped + ')');
}

// Operator switch 'N번마다 개수' on A: off / on and block size reach every roulette (room setting).
{
  await until(() => A.diag().state === 'ready' && !A.diag().server.inFlight, 5000, 'A idle for editor');
  assert.match(B.$('serverDiagnostics').textContent, /120번마다 개수/, 'a new room starts with the mode on');
  A.$('adminEdit').click();
  assert.equal(A.$('editOverlay').hidden, false);
  assert.equal(A.$('quotaMode').checked, true);
  assert.equal(A.$('blockSize').value, '120');
  A.$('quotaMode').checked = false;
  A.w.document.querySelector('.entry-per-block').value = '3';
  A.$('savePrizes').click();
  await until(() => /남은 수량 비례/.test(B.$('serverDiagnostics').textContent), 4000, 'B sees the mode off');
  let st = (await api('state')).state;
  assert.equal(st.quotaMode, false);
  assert.equal(st.inventory[0].perBlock, 3, 'per-block count saved from the editor');
  A.$('adminEdit').click();
  A.$('quotaMode').checked = true; A.$('blockSize').value = '50';
  A.$('savePrizes').click();
  await until(() => /50번마다 개수/.test(B.$('serverDiagnostics').textContent), 4000, 'B sees on, 50');
  st = (await api('state')).state;
  assert.equal(st.quotaMode, true); assert.equal(st.blockSize, 50);
  // A bad size is refused with a message and nothing changes.
  A.$('adminEdit').click(); A.$('blockSize').value = '3'; A.$('savePrizes').click();
  await until(() => /묶음 크기/.test(A.$('editorHelp').textContent), 4000, 'bad size refused');
  assert.equal((await api('state')).state.blockSize, 50);
  A.$('closeEditor').click();
  console.log('operator switch: off → B old odds, on with 50 → B shows it, bad size refused');
}

// Server unreachable: real shakes do nothing, practice still works.
B.$('serverInput').value = 'http://127.0.0.1:9'; B.$('serverSave').click();
await until(() => !B.diag().server.ready, 3000, 'B offline');
await B.shake(1.2);
assert.equal(B.diag().state, 'ready', 'no real round while offline');
assert.match(B.$('mainTitle').textContent, /연결 중/);
const before = (await api('state')).state.counts.issued;
assert.equal(before, bLast ? 3 : 4);
A.close(); B.close();
console.log('PASS (app e2e): 2 roulettes, live sync, practice is local, server decides, exact stock, undo, block-mode switch for all, offline block');
process.exit(0);
