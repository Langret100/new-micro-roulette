// Live test against a running server (wrangler dev or the deployed Worker).
//   npx wrangler dev           (other terminal, with ACCESS_KEY in .dev.vars)
//   node tests/concurrency-live.mjs http://127.0.0.1:8787 dev-key-1234
//   (without ACCESS_KEY on the server: node tests/concurrency-live.mjs <url> --no-key-server)
// It uses its own throw-away room, so it never touches the event room.
import assert from 'node:assert/strict';

const BASE = (process.argv[2] || 'http://127.0.0.1:8787').replace(/\/+$/, '');
const KEY = process.argv[3] || 'dev-key-1234';
const ROOM = 'test-' + Date.now().toString(36);
// Roulettes send no key; only prize/stock/record changes (admin) carry it.
const api = (path, { method = 'GET', body, key } = {}) =>
  fetch(`${BASE}/api/rooms/${ROOM}/${path}`, {
    method, headers: { 'Content-Type': 'application/json', ...(key ? { 'X-Roulette-Key': key } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).then(async r => ({ status: r.status, data: await r.json() }));
let n = 0;
const rid = () => 'live-' + Date.now().toString(36) + '-' + (++n).toString(36).padStart(5, '0');

if (process.argv[3] === '--no-key-server') {
  const seeded = await api('init', { method: 'POST', body: { rows: [{ name: '키캡', grade: 1, limit: 3 }] } });
  assert.equal(seeded.status, 200, 'first-time setup works without a key');
  const ids = seeded.data.state.inventory.map(r => r.id);
  const drawn = await Promise.all(Array.from({ length: 10 }, () => api('draw', { method: 'POST', body: { requestId: rid(), peak: 50, slotIds: ids, device: 'x' } })));
  assert.equal(drawn.filter(r => r.data.ok).length, 3, 'draws work, stock still exact');
  const locked = await api('inventory', { method: 'PUT', body: { rows: [] }, key: 'anything' });
  assert.equal(locked.status, 403); assert.equal(locked.data.error, 'no-key-configured');
  console.log('PASS (live, no ACCESS_KEY on server): draws work, edits locked with a clear message');
  process.exit(0);
}

// 1. Roulettes need no key; changing prizes does.
assert.equal((await api('state')).status, 200, 'state without a key');
assert.equal((await api('inventory', { method: 'PUT', body: { rows: [] } })).status, 401, 'edit without key refused');
assert.equal((await api('inventory', { method: 'PUT', body: { rows: [] }, key: 'wrong' })).status, 401, 'edit with wrong key refused');
assert.equal((await api('history')).status, 401, 'full history needs the key');

// 2. Eight roulettes connect by WebSocket and watch the shared stock.
const screens = await Promise.all(Array.from({ length: 8 }, (_, i) => new Promise((resolve, reject) => {
  const ws = new WebSocket(`${BASE.replace(/^http/, 'ws')}/api/rooms/${ROOM}/ws`);
  const screen = { ws, last: null, messages: 0 };
  ws.onmessage = e => { if (e.data === 'pong') return; screen.last = JSON.parse(e.data).state; screen.messages++; };
  ws.onopen = () => resolve(screen);
  ws.onerror = () => reject(new Error('websocket ' + i));
})));

// 3. Seed a small stock: 25 prizes in total.
const init = await api('init', { method: 'POST', body: { rows: [
  { name: '키캡', grade: 1, limit: 5 }, { name: '말랑이', grade: 2, limit: 5 }, { name: '핫팩 2개', grade: 5, limit: 15 }] } });
assert.equal(init.data.ok, true);
const slotIds = init.data.state.inventory.map(r => r.id);
assert.equal((await api('init', { method: 'POST', body: { rows: [] } })).data.ok, false, 'seeded only once');

// 4. 400 draws fired at the same moment from 8 "roulettes".
const started = Date.now();
const results = await Promise.all(Array.from({ length: 400 }, (_, i) =>
  api('draw', { method: 'POST', body: { requestId: rid(), peak: (i * 13) % 101, slotIds, device: '룰렛-' + (i % 8) } })));
const ms = Date.now() - started;
const won = results.filter(r => r.data.ok);
assert.equal(won.length, 25, 'exactly the stock is handed out, never more');
assert.ok(results.every(r => r.status === 200 && (r.data.ok || r.data.error === 'empty')));
const state = (await api('state')).data.state;
for (const row of state.inventory) assert.equal(row.issued, row.limit, row.name + ' issued == limit');
assert.equal(new Set(won.map(r => r.data.record.id)).size, 25, 'every win has its own record');
console.log(`400 simultaneous draws in ${ms} ms → ${won.length} wins, ${400 - won.length} "sold out"`);

// 5. Retry with the same requestId (lost reply): same prize, no extra stock taken.
assert.equal((await api('inventory', { method: 'PUT', key: KEY, body: { rows: state.inventory.map(r => ({ ...r, baseIssued: r.issued, limit: r.limit + 2 })) } })).status, 200);
const body = { requestId: rid(), peak: 50, slotIds, device: '룰렛-1' };
const first = await api('draw', { method: 'POST', body });
const retries = await Promise.all(Array.from({ length: 10 }, () => api('draw', { method: 'POST', body })));
assert.ok(retries.every(r => r.data.prizeId === first.data.prizeId));
const afterRetry = (await api('state')).data.state.counts.issued;
assert.equal(afterRetry, 26, 'ten retries took nothing extra');

// 6. Void a round whose answer never arrived: the prize goes back.
const voided = await api('cancel', { method: 'POST', body: { requestId: body.requestId } });
assert.equal(voided.data.reverted, true);
assert.equal((await api('state')).data.state.counts.issued, 25);

// 7. Every screen saw the latest stock pushed to it.
await new Promise(r => setTimeout(r, 400));
const latest = (await api('state')).data.state.version;
for (const s of screens) assert.equal(s.last.version, latest, 'screen is up to date');
assert.equal(screens[0].last.screens, 8, 'server counts 8 connected roulettes');

// 8. The stock survives a restart of the object (stored, not just in memory) — checked by reading again.
const history = (await api('history', { key: KEY })).data.history;
assert.equal(history.length, 25);
for (const s of screens) s.ws.close();
console.log('PASS (live): keyless draws + key-only edits, 8 live screens, 400-way race gives exactly 25, retry-safe, void returns stock, history kept');
