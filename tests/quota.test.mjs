// 'N번마다 개수' mode (default: every 120 spins, all roulettes together): each block gives
// out exactly the set counts, the rest of the block by remaining stock.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Stock from '../public/inventory-core.js';
import Core from '../public/roulette-core.js';
import * as L from '../src/room-logic.mjs';

const txt = readFileSync(new URL('../public/보상명단.txt', import.meta.url), 'utf8');
let seq = 0;
const rid = () => 'quota-req-' + (++seq).toString().padStart(6, '0');
function seeded(seed) { return () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function room(rows = Stock.parseRewardText(txt)) {
  const s = L.freshState();
  assert.equal(L.initialize(s, { rows }, Stock.parseRewardText(txt)).ok, true);
  return s;
}
const ids = s => s.inventory.map(r => r.id);
const issued = s => s.inventory.map(r => r.issued);
const NAMES = ['키캡', '말랑이', '연습장', '과자', '핫팩'];

// The standard list sets no fixed counts: every block is split by remaining stock.
// A set count (묶음당 개수) survives the TXT round trip.
{
  const rows = Stock.parseRewardText(txt);
  assert.deepEqual(rows.map(r => r.perBlock), [null, null, null, null, null]);
  rows[0].perBlock = 20; rows[1].perBlock = 0;
  assert.equal(Stock.parseRewardText(Stock.toRewardText(rows)).map(r => r.perBlock).join(), '20,0,,,');
  assert.throws(() => Stock.parseRewardText('1|a|10|x'), /묶음당/);
  assert.throws(() => Stock.normalizeInventory([{ name: 'a', perBlock: 1001 }]), /묶음당/);
}

// A new room has the mode on, blocks of 120; screens see it.
{
  const s = room();
  const pub = L.publicState(s);
  assert.equal(pub.quotaMode, true);
  assert.equal(pub.blockSize, 120);
  assert.deepEqual(s.inventory.map(r => pub.quota.quotas[r.id]), [15, 20, 21, 27, 37], 'first block: 120 split by stock (77/103/110/140/190)');
  // An old room saved before this change (no quotaMode / blockSize fields) also gets it on, with 120.
  delete s.quotaMode; delete s.blockSize;
  assert.equal(L.publicState(s).quotaMode, true);
  assert.equal(L.publicState(s).blockSize, 120);
}

// The whole event from 8 roulettes sharing one counter: every 120 spins = exactly the block counts,
// and in the end exactly the total stock.
{
  const s = room();
  const rnd = seeded(7);
  const timeline = [];
  let prev = issued(s), ok = 0, firstOut = {};
  for (let i = 0; i < 900; i++) {
    const r = L.draw(s, { requestId: rid(), peak: Math.floor(rnd() * 101), slotIds: ids(s), device: '룰렛-' + (i % 8) }, rnd);
    if (!r.ok) { assert.equal(r.error, 'empty'); continue; }
    ok++;
    s.inventory.forEach((row, k) => { if (row.issued === row.limit && !(k in firstOut)) firstOut[k] = ok; });
    if (ok % 120 === 0 || ok === 620) {
      const now = issued(s);
      timeline.push({ upTo: ok, got: now.map((n, k) => n - prev[k]) });
      prev = now;
    }
  }
  assert.equal(ok, 620);
  s.inventory.forEach(r => assert.equal(r.issued, r.limit));
  assert.deepEqual(timeline[0].got, [15, 20, 21, 27, 37], 'block 1 exact');
  // Every block follows the stock ratio (±1 from rounding), so nothing runs out early.
  const ideal = s.inventory.map(r => r.limit / 620);
  for (const b of timeline) {
    const size = b.got.reduce((a, c) => a + c, 0);
    b.got.forEach((n, k) => assert.ok(Math.abs(n - ideal[k] * size) <= 1.5, `block up to ${b.upTo}: ${b.got}`));
  }
  Object.values(firstOut).forEach(n => assert.ok(n > 600, 'every prize lasts into the last block: ' + JSON.stringify(firstOut)));
  console.log('120번 묶음별 지급 (키캡, 말랑이, 연습장, 과자, 핫팩):');
  for (const b of timeline) console.log(`  ~${String(b.upTo).padStart(3)}번: ${b.got.join(' / ')}`);
  console.log('  다 떨어진 때:', Object.entries(firstOut).map(([k, n]) => `${NAMES[k]} ${n}번째`).join(', '));
}

// Cancelled and undone wins go back into the block; the block still ends with exact counts.
{
  const s = room();
  const rnd = seeded(3);
  for (let i = 0; i < 50; i++) L.draw(s, { requestId: rid(), peak: 100, slotIds: ids(s) }, rnd);
  const lost = rid();
  const r = L.draw(s, { requestId: lost, peak: 100, slotIds: ids(s) }, rnd);
  assert.equal(L.cancel(s, { requestId: lost }).reverted, true);
  L.undo(s, { recordId: s.history[0].id });
  assert.equal(L.publicState(s).quota.used, 49, 'cancel + undo give the two spins back');
  while (s.inventory.reduce((a, x) => a + x.issued, 0) < 120) L.draw(s, { requestId: rid(), peak: 30, slotIds: ids(s) }, rnd);
  assert.deepEqual(issued(s), [15, 20, 21, 27, 37]);
  assert.ok(r.ok);
}

// Shaking harder gets the better grades earlier inside a block (totals stay the same).
{
  const firstKeycap = peak => {
    let total = 0;
    for (let t = 0; t < 200; t++) {
      const s = room(); const rnd = seeded(100 + t);
      for (let i = 0; i < 30; i++) L.draw(s, { requestId: rid(), peak, slotIds: ids(s) }, rnd);
      total += s.inventory[0].issued;
    }
    return total / 200;
  };
  const soft = firstKeycap(0), hard = firstKeycap(100);
  assert.ok(hard > soft * 1.8, `keycaps in the first 30 spins: soft ${soft} vs hard ${hard}`);
  console.log(`첫 30번 중 키캡: 약하게 ${soft.toFixed(1)}개 / 최고로 ${hard.toFixed(1)}개 (묶음 전체는 똑같이 15개)`);
}

// The operator switch applies to the room (all roulettes): off = the old odds, on = a fresh block.
{
  const s = room();
  const rnd = seeded(9);
  for (let i = 0; i < 10; i++) L.draw(s, { requestId: rid(), peak: 50, slotIds: ids(s) }, rnd);
  assert.equal(s.history[0].block, 1);
  L.saveInventory(s, { rows: s.inventory.map(r => ({ ...r, baseIssued: r.issued })), quotaMode: false });
  assert.equal(L.publicState(s).quotaMode, false);
  assert.equal(L.publicState(s).quota, null);
  const off = L.draw(s, { requestId: rid(), peak: 50, slotIds: ids(s) }, rnd);
  assert.equal(off.record.block, undefined, 'off: drawn the old way');
  L.saveInventory(s, { rows: s.inventory.map(r => ({ ...r, baseIssued: r.issued })), quotaMode: true, blockSize: 60 });
  const pub = L.publicState(s);
  assert.equal(pub.quotaMode, true); assert.equal(pub.blockSize, 60); assert.equal(pub.quota.used, 0);
  L.draw(s, { requestId: rid(), peak: 50, slotIds: ids(s) }, rnd);
  assert.equal(s.history[0].block, 2, 'turning it back on starts a new block');
  assert.deepEqual(Object.values(L.publicState(s).quota.quotas).reduce((a, b) => a + b, 0), 60);
  // A bad block size is refused and changes nothing at all.
  const before = JSON.stringify(s);
  assert.throws(() => L.saveInventory(s, { rows: [{ name: 'x', limit: 1 }], blockSize: 5 }), /묶음 크기/);
  assert.throws(() => L.saveInventory(s, { rows: [{ name: 'x', limit: 1 }], drawMode: 'magic' }), /추첨 방식/);
  assert.equal(JSON.stringify(s), before);
}

// Last block is smaller; set counts shrink with it; when the automatic prizes are gone the
// rest of a block goes to what is left.
{
  const plan = rows => L.planBlock(Stock.normalizeInventory(rows), 120);
  let q = plan([{ id: 'p-a', name: 'a', limit: 100, perBlock: 20 }, { id: 'p-b', name: 'b', limit: 100, perBlock: 20 }, { id: 'p-c', name: 'c', limit: 5 }]);
  assert.deepEqual(q, { 'p-a': 58, 'p-b': 57, 'p-c': 5 }, 'others ran low: the rest goes to a and b');
  q = L.planBlock(Stock.normalizeInventory([{ id: 'p-a', name: 'a', limit: 10, perBlock: 20 }, { id: 'p-b', name: 'b', limit: 3, perBlock: 20 }]), 13);
  assert.deepEqual(q, { 'p-a': 10, 'p-b': 3 });
  const s = room([{ name: 'a', limit: 3, perBlock: 20 }, { name: 'b', limit: 4 }]);
  assert.equal(L.publicState(s).quota.size, 7);
  for (let i = 0; i < 7; i++) assert.ok(L.draw(s, { requestId: rid(), peak: 50, slotIds: ids(s) }, Math.random).ok);
  assert.equal(L.draw(s, { requestId: rid(), peak: 50, slotIds: ids(s) }, Math.random).error, 'empty');
  // Unlimited prizes still work.
  const u = room([{ name: 'a', limit: null }, { name: 'b', limit: 5, perBlock: 1 }]);
  for (let i = 0; i < 240; i++) assert.ok(L.draw(u, { requestId: rid(), peak: 50, slotIds: ids(u) }, Math.random).ok);
  assert.equal(u.inventory[1].issued, 2, 'one per block of 120');
}

// A wheel that shows none of what is left in the block still gets a prize (from what it shows).
{
  const s = room();
  const rnd = seeded(11);
  while (s.inventory[0].issued < 21) L.draw(s, { requestId: rid(), peak: 100, slotIds: [s.inventory[0].id, s.inventory[4].id] }, rnd);
  const r = L.draw(s, { requestId: rid(), peak: 100, slotIds: [s.inventory[0].id] }, rnd);
  assert.equal(r.ok, true);
}

// A new 보상명단.txt with other counts reaches the live room once, keeping what was given out.
{
  const s = room();
  for (let i = 0; i < 30; i++) L.draw(s, { requestId: rid(), peak: 50, slotIds: ids(s) }, Math.random);
  const given = issued(s);
  const changed = Stock.parseRewardText(txt.replace('키캡|77', '키캡|77|9'));
  assert.equal(L.syncStandard(s, changed), true);
  assert.deepEqual(issued(s), given);
  assert.equal(s.inventory[0].perBlock, 9);
  assert.equal(L.syncStandard(s, changed), false, 'only once');
  const before = s.quotaBlockNo;
  L.draw(s, { requestId: rid(), peak: 50, slotIds: ids(s) }, Math.random);
  assert.equal(s.quotaBlockNo, before + 1, 'new counts start a new block');
  // Event reset and backup restore start counting blocks from 1 again.
  L.resetStock(s, Stock.parseRewardText(txt));
  assert.equal(L.publicState(s).quota.no, 1);
  L.replaceAll(s, { inventory: s.inventory, quotaMode: false });
  assert.equal(L.publicState(s).quotaMode, false);
  // The mode is on by default: a reset or a new standard list turns it back on, with blocks of 120.
  L.replaceAll(s, { inventory: s.inventory, quotaMode: false, blockSize: 60 });
  L.resetStock(s, Stock.parseRewardText(txt));
  assert.equal(L.publicState(s).quotaMode, true, 'reset turns it back on');
  assert.equal(L.publicState(s).blockSize, 120);
  L.replaceAll(s, { inventory: s.inventory, quotaMode: false, blockSize: 60 });
  assert.equal(L.syncStandard(s, Stock.parseRewardText(txt.replace('키캡|77', '키캡|77|8'))), true);
  assert.equal(L.publicState(s).quotaMode, true, 'a new standard list turns it back on');
  assert.equal(L.publicState(s).blockSize, 120);
  // A freshly created room starts with it on.
  assert.equal(L.publicState(room()).quotaMode, true);
}

// A win from an earlier block that is voided later goes back to stock for later blocks;
// the running block still gives exactly its own counts.
{
  const s = room();
  const won = [];
  for (let i = 0; i < 130; i++) {
    const body = { requestId: rid(), peak: 50, slotIds: ids(s) };
    const r = L.draw(s, body, seeded(i + 7));
    won.push({ body, r });
  }
  assert.equal(won[5].r.record.block, 1);
  L.cancel(s, { requestId: won[5].body.requestId });
  const firstUndo = s.history.find(h => h.block === 1);
  L.undo(s, { recordId: firstUndo.id });
  while (s.quotaBlockNo === 2) L.draw(s, { requestId: rid(), peak: 50, slotIds: ids(s) }, Math.random);
  const got = s.inventory.map(r => s.history.filter(h => h.block === 2 && h.prizeId === r.id).length);
  assert.deepEqual(got, [15, 20, 21, 27, 37], 'block 2 exact although two block-1 wins were taken back');
  assert.equal(s.history.filter(h => h.block === 1).length, 118);
}

// Practice on a screen uses the same picker with the block's leftovers.
{
  const items = Stock.parseRewardText(txt);
  const left = Object.fromEntries(items.map((r, i) => [r.id, i === 0 ? 0 : 5]));
  for (let i = 0; i < 200; i++) assert.notEqual(Core.chooseByQuota(items, 100, () => i / 200, left).id, items[0].id);
  assert.equal(Core.chooseByQuota(items, 100, Math.random, {}), null);
}
console.log('PASS: N번마다 개수 mode (exact block counts, shared counter, switch, sizes, sync, reset)');
