// Server-side rules for one shared room (the code that runs inside the Durable Object).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Stock from '../public/inventory-core.js';
import * as L from '../src/room-logic.mjs';

const txt = readFileSync(new URL('../public/보상명단.txt', import.meta.url), 'utf8');
let seq = 0;
const rid = () => 'test-req-' + (++seq).toString().padStart(6, '0');
function room(rows = Stock.parseRewardText(txt), mode = 'stock') {
  const s = L.freshState();
  assert.equal(L.initialize(s, { rows }).ok, true);
  s.drawMode = mode;
  return s;
}
const ids = s => s.inventory.map(r => r.id);

// Default list = the five event prizes, 710 draws in total.
{
  const s = room();
  assert.deepEqual(s.inventory.map(r => [r.grade, r.name, r.limit]), [
    [1, '크리스마스 키캡', 140], [2, '크리스마스 말랑이', 130], [3, '카카오프렌즈 연습장', 110],
    [4, '랜덤과자', 140], [5, '핫팩 2개', 190]]);
  assert.equal(L.initialize(s, { rows: [] }).ok, false, 'a room is seeded only once');
}

// The whole event: thousands of draws from 8 roulettes never give more than the stock.
for (const mode of ['stock', 'grade']) {
  const s = room(undefined, mode);
  let ok = 0, empty = 0;
  for (let i = 0; i < 1200; i++) {
    const r = L.draw(s, { requestId: rid(), peak: (i * 37) % 101, slotIds: ids(s), device: '룰렛-' + (i % 8) }, Math.random);
    if (r.ok) ok++; else { assert.equal(r.error, 'empty'); empty++; }
  }
  assert.equal(ok, 710, mode + ': exactly the total stock is given out');
  assert.equal(empty, 1200 - 710);
  for (const row of s.inventory) assert.equal(row.issued, row.limit, mode + ': every prize ends at its limit, never above');
}

// "Same moment" race on the very last item: only one roulette gets it.
{
  const s = room([{ name: '마지막 키캡', grade: 1, limit: 1 }, { name: '핫팩 2개', grade: 5, limit: 0 }]);
  const wheel = ids(s);
  const results = Array.from({ length: 8 }, (_, i) => L.draw(s, { requestId: rid(), peak: 90, slotIds: wheel, device: 'R' + i }, Math.random));
  assert.equal(results.filter(r => r.ok).length, 1);
  assert.equal(results.filter(r => !r.ok && r.error === 'empty').length, 7);
  assert.equal(s.inventory[0].issued, 1);
}

// A retried request (lost reply) returns the same prize and never takes a second one.
{
  const s = room();
  const body = { requestId: rid(), peak: 50, slotIds: ids(s), device: 'R1' };
  const first = L.draw(s, body, Math.random);
  const again = L.draw(s, body, Math.random);
  assert.equal(again.repeated, true);
  assert.equal(again.prizeId, first.prizeId);
  assert.equal(Stock.counts(s.inventory).issued, 1);
  assert.equal(s.history.length, 1);
}

// A screen that never got its answer voids the round: the prize goes back, a late retry is refused.
{
  const s = room();
  const body = { requestId: rid(), peak: 50, slotIds: ids(s), device: 'R2' };
  const r = L.draw(s, body, Math.random);
  const c = L.cancel(s, { requestId: body.requestId });
  assert.equal(c.reverted, true);
  assert.equal(Stock.counts(s.inventory).issued, 0);
  assert.equal(s.history.length, 0);
  assert.equal(L.draw(s, body, Math.random).error, 'cancelled');
  assert.equal(L.cancel(s, { requestId: body.requestId }).reverted, false, 'cancel is safe to repeat');
  // Cancel that arrives before the draw: the draw is refused.
  const early = rid();
  L.cancel(s, { requestId: early });
  assert.equal(L.draw(s, { requestId: early, slotIds: ids(s) }, Math.random).error, 'cancelled');
  assert.ok(r.ok);
}

// Only prizes shown on that wheel can be drawn; an outdated wheel is told to retry, not given something else.
{
  const s = room([{ name: 'A', grade: 1, limit: 1 }, { name: 'B', grade: 5, limit: 5 }]);
  const [a, b] = ids(s);
  assert.ok(L.draw(s, { requestId: rid(), slotIds: [a], peak: 0 }, Math.random).ok);
  const stale = L.draw(s, { requestId: rid(), slotIds: [a], peak: 0 }, Math.random);
  assert.equal(stale.error, 'stale');
  assert.equal(s.inventory[1].issued, 0, 'nothing taken for a stale wheel');
  for (let i = 0; i < 20; i++) {
    const r = L.draw(s, { requestId: rid(), slotIds: [b], peak: 100 }, Math.random);
    if (r.ok) assert.equal(r.prizeId, b);
  }
  // The "한 번 더" bonus round leaves that slot off its wheel, so the server never picks it.
  const t = room([{ name: '한 번 더', grade: 5, limit: null }, { name: '키캡', grade: 1, limit: 50 }]);
  const keycap = t.inventory[1].id;
  for (let i = 0; i < 30; i++) assert.equal(L.draw(t, { requestId: rid(), slotIds: [keycap] }, Math.random).prizeId, keycap);
}

// Saving the editor while other roulettes keep drawing does not erase their draws.
{
  const s = room();
  const opened = s.inventory.map(r => ({ ...r, baseIssued: r.issued }));
  for (let i = 0; i < 10; i++) L.draw(s, { requestId: rid(), slotIds: ids(s), peak: 40 }, Math.random);
  const edited = opened.map(r => r.name === '랜덤과자' ? { ...r, limit: 160 } : r);
  L.saveInventory(s, { rows: edited, drawMode: 'grade' });
  assert.equal(Stock.counts(s.inventory).issued, 10, 'concurrent draws kept');
  assert.equal(s.inventory.find(r => r.name === '랜덤과자').limit, 160);
  assert.equal(s.drawMode, 'grade');
  // Resetting "지급 완료" to 0 in the editor clears what the editor showed.
  const reset = s.inventory.map(r => ({ ...r, baseIssued: r.issued, issued: 0 }));
  L.saveInventory(s, { rows: reset });
  assert.equal(Stock.counts(s.inventory).issued, 0);
  assert.throws(() => L.saveInventory(s, { rows: [{ name: '', limit: 1 }] }), /상품 이름/);
  assert.throws(() => L.saveInventory(s, { rows: s.inventory, drawMode: 'magic' }), /추첨 방식/);
}

// Undo one win from the operator panel.
{
  const s = room();
  const r = L.draw(s, { requestId: rid(), slotIds: ids(s), device: '3번' }, Math.random);
  L.undo(s, { recordId: r.record.id });
  assert.equal(Stock.counts(s.inventory).issued, 0);
  assert.throws(() => L.undo(s, { recordId: r.record.id }), /찾을 수 없/);
  assert.throws(() => L.draw(s, { requestId: 'x' }, Math.random), /요청 번호/);
}

// 'stock' mode: better grades are always rarer, so keycaps never run out first and every grade lasts most of the event.
// 'grade' mode with this list: top prizes pile up at the end (why 'stock' is the default).
// Seeded random so this statistical check gives the same answer every run.
function seeded(seed) { return () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function halfway(mode) {
  const s = room(undefined, mode);
  const random = seeded(20261214);
  for (let i = 0; i < 382; i++) L.draw(s, { requestId: rid(), slotIds: ids(s), peak: 60 }, random);
  return s.inventory.map(r => (r.limit - r.issued) / r.limit);
}
const st = halfway('stock'), gr = halfway('grade');
for (const left of st) assert.ok(left > 0.2 && left < 0.85, 'stock mode: every prize still in play at mid-event ' + st.map(x => x.toFixed(2)));
assert.ok(st.every((x, i) => i === 0 || st[0] > x), 'stock mode: keycaps (grade 1) have the most left at mid-event ' + st.map(x => x.toFixed(2)));
// At every shake power, first-draw odds rise from grade 1 (rarest) to grade 5.
{
  const C = (await import('../public/roulette-core.js')).default;
  const s = room();
  for (const peak of [0, 30, 50, 70, 100]) {
    const w = s.inventory.map(r => r.limit * C.STOCK_BOOST[C.rewardTier(peak)][r.grade - 1]);
    const byGrade = [1,2,3,4,5].map(g => w.filter((_, i) => s.inventory[i].grade === g).reduce((a, b) => a + b, 0));
    for (let g = 1; g < 5; g++) assert.ok(byGrade[g - 1] < byGrade[g], `power ${peak}: grade ${g} rarer than grade ${g + 1}`);
  }
}
// 키캡·말랑이 lowered to about 2/3 of the earlier first-draw chance at every shake power (both modes).
{
  const C = (await import('../public/roulette-core.js')).default;
  const OLD_STOCK = [[0.15,0.30,0.50,0.75,1.00],[0.22,0.38,0.58,0.80,1.00],[0.30,0.45,0.65,0.80,0.85],[0.40,0.55,0.75,0.78,0.72],[0.50,0.65,0.85,0.75,0.60]];
  const OLD_GRADE = [[1,4,10,25,60],[3,8,17,30,42],[6,14,25,30,25],[12,22,30,24,12],[20,30,30,20,0]];
  const limits = Stock.parseRewardText(txt).map(r => r.limit);
  const share = w => { const t = w.reduce((a, b) => a + b, 0); return w.map(x => x / t); };
  for (let tier = 0; tier < 5; tier++) {
    const before = share(limits.map((l, i) => l * OLD_STOCK[tier][i])), after = share(limits.map((l, i) => l * C.STOCK_BOOST[tier][i]));
    const gb = share(OLD_GRADE[tier]), ga = share(C.GRADE_WEIGHTS[tier]);
    for (const g of [0, 1]) {
      assert.ok(Math.abs(after[g] / before[g] - 2 / 3) < 0.03, `stock tier ${tier} grade ${g + 1}: ${(after[g] / before[g]).toFixed(3)}`);
      assert.ok(Math.abs(ga[g] / gb[g] - 2 / 3) < 0.01, `grade tier ${tier} grade ${g + 1}`);
    }
    for (const g of [2, 3, 4]) {
      assert.ok(after[g] > before[g], `stock tier ${tier} grade ${g + 1} goes up`);
      assert.ok(ga[g] >= gb[g], `grade tier ${tier} grade ${g + 1} does not go down`);
    }
  }
}
assert.ok(gr[0] > 0.8, 'grade mode: most keycaps still left at mid-event');
console.log('mid-event share left (키캡, 말랑이, 연습장, 과자, 핫팩): stock', st.map(x => x.toFixed(2)).join(' '), '| grade', gr.map(x => x.toFixed(2)).join(' '));
// Shaking harder still helps in stock mode.
{
  const s = room();
  let soft = 0, hard = 0;
  const C = (await import('../public/roulette-core.js')).default;
  for (let i = 0; i < 20000; i++) {
    const u = () => (i + 0.5) / 20000;
    if (C.chooseReward(s.inventory, 0, u, 'stock').grade <= 2) soft++;
    if (C.chooseReward(s.inventory, 100, u, 'stock').grade <= 2) hard++;
  }
  assert.ok(hard > soft * 1.4, `hard shake gives grade 1–2 more often (${soft} vs ${hard} of 20000)`);
  console.log(`grade 1–2 chance: soft ${(soft / 200).toFixed(1)}% → hard ${(hard / 200).toFixed(1)}%`);
}
// Event reset: back to the standard list (보상명단.txt), nothing given out, no records.
{
  const standard = Stock.parseRewardText(txt);
  const s = room([{ name: '크리스마스 키캡(3세트)', grade: 1, limit: 150 }, { name: '크리스마스 말랑이', grade: 2, limit: 140 },
    { name: '랜덤과자', grade: 4, limit: 154 }, { name: '옛 경품', grade: 3, limit: 9 }]);
  const malangId = s.inventory[1].id;
  for (let i = 0; i < 20; i++) L.draw(s, { requestId: rid(), slotIds: ids(s), peak: 50 }, Math.random);
  const version = s.version;
  assert.equal(L.resetStock(s, standard).ok, true);
  assert.ok(s.inventory.every(r => r.issued === 0) && s.history.length === 0 && s.version > version);
  assert.deepEqual(s.inventory.map(r => [r.grade, r.name, r.limit]), [
    [1, '크리스마스 키캡', 140], [2, '크리스마스 말랑이', 130], [3, '카카오프렌즈 연습장', 110],
    [4, '랜덤과자', 140], [5, '핫팩 2개', 190]]);
  assert.equal(s.inventory[1].id, malangId, 'a prize with the same name keeps its id');
  assert.equal(new Set(ids(s)).size, 5);
  assert.equal(L.draw(s, { requestId: rid(), slotIds: ids(s), peak: 50 }, Math.random).ok, true);
  // Without a standard list only the counts are cleared.
  const t = room();
  L.draw(t, { requestId: rid(), slotIds: ids(t), peak: 50 }, Math.random);
  const before = t.inventory.map(r => [r.name, r.limit]);
  L.resetStock(t);
  assert.deepEqual(t.inventory.map(r => [r.name, r.limit]), before);
  assert.ok(t.inventory.every(r => r.issued === 0));
}

// A new 보상명단.txt deployed through GitHub: the live room takes its names and totals once,
// keeps what was given out and the records, and leaves later operator edits alone.
{
  const standard = Stock.parseRewardText(txt);
  const old = [{ name: '크리스마스 키캡(3세트)', grade: 1, limit: 150 }, { name: '크리스마스 말랑이', grade: 2, limit: 140 },
    { name: '카카오프렌즈 연습장', grade: 3, limit: 120 }, { name: '랜덤과자', grade: 4, limit: 154 }, { name: '핫팩 2개', grade: 5, limit: 200 }];
  const s = room(old);
  assert.equal(s.standardStamp, undefined);
  const oldIds = ids(s);
  for (let i = 0; i < 30; i++) L.draw(s, { requestId: rid(), slotIds: oldIds, peak: 60 }, Math.random);
  const issuedBefore = s.inventory.map(r => r.issued), historyBefore = s.history.length, version = s.version;
  assert.equal(L.syncStandard(s, standard), true);
  assert.deepEqual(s.inventory.map(r => [r.grade, r.name, r.limit]), [
    [1, '크리스마스 키캡', 140], [2, '크리스마스 말랑이', 130], [3, '카카오프렌즈 연습장', 110],
    [4, '랜덤과자', 140], [5, '핫팩 2개', 190]]);
  assert.deepEqual(ids(s), oldIds, 'same prizes keep their ids (renamed keycap matched by grade)');
  assert.deepEqual(s.inventory.map(r => r.issued), issuedBefore, 'given-out counts are kept');
  assert.equal(s.history.length, historyBefore);
  assert.ok(s.version > version);
  assert.equal(L.syncStandard(s, Stock.parseRewardText(txt)), false, 'applied only once per file version');
  // Operator edits after that stay until the file changes again.
  L.saveInventory(s, { rows: s.inventory.map(r => ({ ...r, limit: r.limit + 1, baseIssued: r.issued })) });
  assert.equal(L.syncStandard(s, Stock.parseRewardText(txt)), false);
  assert.equal(s.inventory[0].limit, 141);
  // A lower total than already given out just makes that prize sold out.
  const t = room([{ name: '핫팩 2개', grade: 5, limit: 300, issued: 0 }]);
  t.inventory[0].issued = 250;
  L.syncStandard(t, standard);
  const hot = t.inventory.find(r => r.name === '핫팩 2개');
  assert.equal(hot.issued, 250);
  assert.ok(!Stock.available(t.inventory).includes(hot));
  assert.equal(Stock.counts(t.inventory).finiteLeft, 140 + 130 + 110 + 140);
  // An empty room is never touched; a room seeded with the standard list is already marked.
  const e = L.freshState();
  assert.equal(L.syncStandard(e, standard), false);
  assert.equal(L.initialize(e, { rows: Stock.parseRewardText(txt) }, standard).ok, true);
  assert.equal(L.syncStandard(e, standard), false);
  // A room made with its own list keeps it when the object restarts.
  const own = L.freshState();
  L.initialize(own, { rows: [{ name: '키캡', grade: 1, limit: 1 }] }, standard);
  assert.equal(L.syncStandard(own, standard), false);
  assert.equal(own.inventory[0].name, '키캡');
  // Reset also goes to the standard list and marks it.
  const r = room(old);
  L.resetStock(r, standard);
  assert.equal(L.syncStandard(r, standard), false);
}
console.log('PASS: shared room — exact stock under 8-way races, retry-safe draws, voided rounds, stale wheels, live editing, undo, draw modes');
