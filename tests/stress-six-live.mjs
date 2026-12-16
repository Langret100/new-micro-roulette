// Stress test against a running server (wrangler dev): 6 roulettes spin as fast as they can,
// several spins in flight per roulette, with lost-reply retries and voided rounds mixed in,
// until the whole standard list (보상명단.txt) is gone. Uses its own throw-away room.
//   node tests/stress-six-live.mjs http://127.0.0.1:8787 dev-key-1234 [void-rate, default 0]
// Without voided rounds every block must match its plan exactly. With voided rounds (a screen
// that never got its answer) the voided prize goes back to stock for the blocks to come.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Stock from '../public/inventory-core.js';

const BASE = (process.argv[2] || 'http://127.0.0.1:8787').replace(/\/+$/, '');
const KEY = process.argv[3] || 'dev-key-1234';
const ROOM = 'stress-' + Date.now().toString(36);
const ROULETTES = 6, IN_FLIGHT = 4, VOID_RATE = Number(process.argv[4] || 0);
const api = (path, { method = 'GET', body, key } = {}) =>
  fetch(`${BASE}/api/rooms/${ROOM}/${path}`, {
    method, headers: { 'Content-Type': 'application/json', ...(key ? { 'X-Roulette-Key': key } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).then(async r => ({ status: r.status, data: await r.json() }));
let n = 0;
const rid = () => 'stress-' + Date.now().toString(36) + '-' + (++n).toString(36).padStart(5, '0');

const rows = Stock.parseRewardText(readFileSync(new URL('../public/보상명단.txt', import.meta.url), 'utf8'));
const TOTAL = rows.reduce((a, r) => a + r.limit, 0);

// Six screens watch the room live.
const screens = await Promise.all(Array.from({ length: ROULETTES }, (_, i) => new Promise((resolve, reject) => {
  const ws = new WebSocket(`${BASE.replace(/^http/, 'ws')}/api/rooms/${ROOM}/ws`);
  const screen = { ws, last: null, lowest: Infinity };
  ws.onmessage = e => {
    if (e.data === 'pong') return;
    const st = JSON.parse(e.data).state; screen.last = st;
    for (const r of st.inventory || []) if (r.limit !== null) screen.lowest = Math.min(screen.lowest, r.limit - r.issued, r.issued);
  };
  ws.onopen = () => resolve(screen);
  ws.onerror = () => reject(new Error('websocket ' + i));
})));

const init = await api('init', { method: 'POST', body: { rows } });
assert.equal(init.data.ok, true);
const st0 = init.data.state;
assert.equal(st0.quotaMode, true, 'block mode is on in a new room');
assert.equal(st0.blockSize, 120);
const slotIds = st0.inventory.map(r => r.id);
const names = st0.inventory.map(r => r.name);
const plan = slotIds.map(id => st0.quota.quotas[id]);
console.log('첫 묶음 계획:', plan.join(' / '));

let attempts = 0, wins = 0, retried = 0, retrySame = 0, voided = 0, empties = 0, errors = 0;
const started = Date.now();
async function lane(device) {
  let emptyInARow = 0;
  while (emptyInARow < 3) {
    const body = { requestId: rid(), peak: Math.floor(Math.random() * 101), slotIds, device };
    attempts++;
    const r = await api('draw', { method: 'POST', body });
    if (r.status !== 200) { errors++; continue; }
    if (!r.data.ok) { if (r.data.error === 'empty') { empties++; emptyInARow++; } else errors++; continue; }
    emptyInARow = 0; wins++;
    if (Math.random() < 0.06) { // the reply got lost: the roulette asks again with the same id
      retried++;
      const again = await Promise.all([1, 2, 3].map(() => api('draw', { method: 'POST', body })));
      if (again.every(a => a.data.ok && a.data.prizeId === r.data.prizeId && a.data.repeated)) retrySame++;
    }
    if (Math.random() < VOID_RATE) { // the round is voided: the prize goes back and is drawn again later
      const c = await api('cancel', { method: 'POST', body: { requestId: body.requestId } });
      if (c.data.reverted) { voided++; wins--; }
    }
  }
}
await Promise.all(Array.from({ length: ROULETTES * IN_FLIGHT }, (_, i) => lane('룰렛-' + (i % ROULETTES + 1))));
const ms = Date.now() - started;
await new Promise(r => setTimeout(r, 500));

const state = (await api('state')).data.state;
const history = (await api('history', { key: KEY })).data.history;
for (const row of state.inventory) {
  assert.equal(row.issued, row.limit, row.name + ': exactly the stock went out');
  assert.ok(row.issued >= 0 && row.limit - row.issued >= 0);
}
assert.equal(errors, 0, 'no errors');
assert.equal(wins, TOTAL, 'wins seen by the roulettes = total stock');
assert.equal(history.length, TOTAL, 'one record per prize given');
assert.equal(new Set(history.map(h => h.requestId)).size, TOTAL, 'no spin counted twice');
assert.equal(retrySame, retried, 'every lost-reply retry got the same prize and took nothing extra');
for (const s of screens) {
  assert.equal(s.last.version, state.version, 'every screen shows the latest stock');
  assert.ok(s.lowest >= 0, 'no screen ever saw a negative count');
}

// Per-block counts from the records.
const blocks = new Map();
for (const h of history) {
  const b = blocks.get(h.block) || slotIds.map(() => 0);
  b[slotIds.indexOf(h.prizeId)]++; blocks.set(h.block, b);
}
const order = [...blocks.keys()].sort((a, b) => a - b);
// The plan for each block: the server splits what is left by ratio at the start of each block.
const L = await import('../src/room-logic.mjs');
const plans = [];
{
  const left = st0.inventory.map(r => r.limit);
  while (left.some(x => x > 0)) {
    const rowsNow = st0.inventory.map((r, i) => ({ ...r, issued: r.limit - left[i] }));
    const q = L.planBlock(rowsNow, Math.min(120, left.reduce((a, c) => a + c, 0)));
    const counts = slotIds.map(id => q[id] || 0);
    counts.forEach((c, i) => { left[i] -= c; });
    plans.push(counts);
  }
}
if (!VOID_RATE) assert.equal(order.length, plans.length, 'no extra blocks');
let exact = 0;
console.log('묶음별 지급 (' + names.join(', ') + '):');
for (const no of order) {
  const got = blocks.get(no), size = got.reduce((a, c) => a + c, 0);
  const left = TOTAL - order.filter(x => x < no).reduce((a, x) => a + blocks.get(x).reduce((p, c) => p + c, 0), 0);
  const isPlan = !!plans[no - 1] && got.every((g, i) => g === plans[no - 1][i]);
  if (isPlan) exact++;
  if (!VOID_RATE) {
    assert.deepEqual(got, plans[no - 1], `block ${no} gives exactly its plan`);
  } else for (let i = 0; i < got.length; i++) assert.ok(got[i] <= Math.ceil(size * rows[i].limit / TOTAL) + 3, `block ${no} near the ratio: ${got}`);
  console.log(`  ${no}번째 (${size}번): ${got.join(' / ')}${isPlan ? '' : '  ← 계획과 다름'}  (남은 ${left})`);
}
const runOut = slotIds.map(id => { const hs = history.filter(h => h.prizeId === id); return Math.max(...hs.map(h => Number(h.seqNo ?? 0))); });
for (const s of screens) s.ws.close();
console.log(`[취소 비율 ${VOID_RATE}] 룰렛 ${ROULETTES}대 × 동시 ${IN_FLIGHT}번씩: 시도 ${attempts}번, 당첨 ${wins}, 다 떨어진 뒤 빈손 ${empties}, 재요청 ${retried}번(모두 같은 경품), 취소 ${voided}번, ${ms}ms`);
console.log(`PASS (stress): ${TOTAL}개 정확히 지급, 초과·음수·중복 없음, ${exact}/${order.length}개 묶음이 계획과 똑같음`);
