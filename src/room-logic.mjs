// Pure shared-inventory rules for one roulette room. No Cloudflare APIs here,
// so the same code runs inside the Durable Object and in node tests.
// Every function mutates `state` synchronously; the Durable Object runs one
// request at a time, so a draw is "pick + decrement" in one indivisible step.
import Core from '../public/roulette-core.js';
import Stock from '../public/inventory-core.js';

const MAX_HISTORY = 1000;     // records kept on the server (a whole event)
const SENT_HISTORY = 60;      // records sent to screens
const MAX_RESULTS = 1500;     // remembered requestIds (retry-safe draws)
const MAX_CANCELLED = 500;

export class RoomError extends Error {
  constructor(code, message, status = 400) { super(message); this.code = code; this.status = status; }
}

export function freshState() {
  return {
    version: 0, initialized: false, drawMode: 'stock', quotaMode: true, blockSize: Stock.BLOCK_SIZE, source: '',
    inventory: [], history: [], results: [], cancelled: [], seq: 0, updatedAt: 0,
  };
}

const text = (v, max) => String(v ?? '').trim().slice(0, max);
const nowMs = () => Date.now();

function touch(state) { state.version += 1; state.updatedAt = nowMs(); }

function remember(list, item, max) { list.push(item); if (list.length > max) list.splice(0, list.length - max); }

export function publicState(state, extra = {}) {
  return {
    version: state.version, initialized: state.initialized, drawMode: state.drawMode,
    quotaMode: quotaOn(state), blockSize: blockSizeOf(state), quota: quotaOn(state) ? quotaView(state) : null,
    source: state.source, updatedAt: state.updatedAt,
    inventory: state.inventory.map(row => ({ ...row })),
    history: state.history.slice(0, SENT_HISTORY),
    counts: Stock.counts(state.inventory),
    ...extra,
  };
}

/* ───────── N번마다 개수 mode (default N = 120) ─────────
 * Prizes are counted out per block of N spins, counted over all roulettes together. At the start of a block every prize gets
 * a count for the block: prizes with a set "묶음당 개수" (perBlock) get that many, the rest
 * of the block is shared by the other prizes in proportion to what is left of them. Inside the
 * block the server only draws prizes whose count is not used up, so after each 100 spins the
 * numbers are exactly the block's counts (wins that are cancelled or undone go back in).
 * A new block starts when N prizes of the block are out, when the prize list or totals
 * change, or after a reset. The last block is smaller when fewer than N prizes are left.
 * When the prizes without a set count are all gone, the rest of a block goes to the others. */
export const quotaOn = state => state.quotaMode !== false;
export const blockSizeOf = state => (Number.isInteger(state.blockSize) && state.blockSize >= Stock.MIN_BLOCK && state.blockSize <= Stock.MAX_BLOCK ? state.blockSize : Stock.BLOCK_SIZE);
const remainingOf = row => (row.limit === null ? Infinity : Math.max(0, row.limit - (row.issued || 0)));

/** Hand out n units over items by weight (largest share first), never above cap. */
function apportion(n, items, weightOf, capOf, out) {
  const w = items.map(weightOf), cap = items.map(capOf), got = items.map(() => 0);
  const W = w.reduce((a, b) => a + b, 0);
  let given = 0;
  if (!(W > 0)) return 0;
  while (given < n) {
    let best = -1, bestGap = -Infinity;
    items.forEach((_, i) => {
      if (got[i] >= cap[i] || !(w[i] > 0)) return;
      const gap = (n * w[i]) / W - got[i];
      if (gap > bestGap + 1e-12) { bestGap = gap; best = i; }
    });
    if (best < 0) break;
    got[best] += 1; given += 1;
  }
  items.forEach((item, i) => { out[item.id] = (out[item.id] || 0) + got[i]; });
  return given;
}

/** Counts for one block of `size` spins from the current stock. */
export function planBlock(inventory, size = Stock.BLOCK_SIZE) {
  const quotas = {};
  const rows = inventory.filter(r => remainingOf(r) > 0);
  const finite = rows.map(remainingOf).filter(Number.isFinite);
  const unlimitedWeight = finite.length ? Math.max(1, ...finite) : 100;
  const weightLeft = r => (Number.isFinite(remainingOf(r)) ? remainingOf(r) : unlimitedWeight);
  const fixed = rows.filter(r => r.perBlock !== null && r.perBlock !== undefined);
  const auto = rows.filter(r => r.perBlock === null || r.perBlock === undefined);
  const fixedWant = fixed.reduce((a, r) => a + Math.min(r.perBlock, remainingOf(r)), 0);
  if (fixedWant >= size) {
    // Smaller last block: the set counts shrink together.
    apportion(size, fixed, r => r.perBlock, remainingOf, quotas);
    return quotas;
  }
  fixed.forEach(r => { quotas[r.id] = Math.min(r.perBlock, remainingOf(r)); });
  let left = size - fixedWant;
  left -= apportion(left, auto, weightLeft, remainingOf, quotas);
  // Nothing without a set count is left: the rest of the block goes to what is still there.
  if (left > 0) apportion(left, rows, r => weightLeft(r) - (quotas[r.id] || 0), r => remainingOf(r) - (quotas[r.id] || 0), quotas);
  return quotas;
}

const blockSignature = inventory => inventory.map(r => `${r.id}:${r.limit === null ? '' : r.limit}:${r.perBlock ?? ''}`).join(',');
const blockUsed = (state, block) => state.inventory.reduce((sum, r) => sum + (r.id in block.base ? (r.issued || 0) - block.base[r.id] : 0), 0);
export function blockLeft(state, block) {
  const left = {};
  state.inventory.forEach(r => {
    if (!(r.id in block.quotas)) return;
    left[r.id] = Math.max(0, block.quotas[r.id] - ((r.issued || 0) - block.base[r.id]));
  });
  return left;
}
function blockStillGoing(state, block) {
  if (!block || block.sig !== blockSignature(state.inventory)) return false;
  if (blockUsed(state, block) >= block.size) return false;
  const left = blockLeft(state, block);
  return Stock.available(state.inventory).some(r => left[r.id] > 0);
}
function newBlock(state) {
  const finiteLeft = state.inventory.reduce((a, r) => a + (Number.isFinite(remainingOf(r)) ? remainingOf(r) : 0), 0);
  const size = state.inventory.some(r => r.limit === null && Stock.available([r]).length)
    ? blockSizeOf(state) : Math.min(blockSizeOf(state), finiteLeft);
  if (size <= 0) return null;
  const base = {};
  state.inventory.forEach(r => { base[r.id] = r.issued || 0; });
  return { no: (state.quotaBlockNo || 0) + 1, size, quotas: planBlock(state.inventory, size), base, sig: blockSignature(state.inventory) };
}
/** The block a draw uses now; starts the next one when needed (stored in state). */
export function ensureBlock(state) {
  if (blockStillGoing(state, state.quotaBlock)) return state.quotaBlock;
  const block = newBlock(state);
  state.quotaBlock = block;
  if (block) state.quotaBlockNo = block.no;
  return block;
}
function clearBlock(state, restartCount) {
  delete state.quotaBlock;
  if (restartCount) state.quotaBlockNo = 0;
}
/** What the screens show: the running block, or the counts the next block would get. */
function quotaView(state) {
  const block = blockStillGoing(state, state.quotaBlock) ? state.quotaBlock : newBlock(state);
  if (!block) return null;
  const running = block === state.quotaBlock;
  return { no: block.no, size: block.size, used: running ? blockUsed(state, block) : 0, quotas: { ...block.quotas }, left: blockLeft(state, block) };
}

function checkRequestId(id) {
  const value = text(id, 80);
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(value)) throw new RoomError('bad-request', '요청 번호가 잘못되었습니다.');
  return value;
}

/**
 * Draw one prize for a spinning wheel.
 * body: {requestId, peak, slotIds:[ids shown on that wheel], device, shakes, manual}
 * Retrying with the same requestId returns the same prize (never a second one).
 */
export function draw(state, body, random) {
  const requestId = checkRequestId(body?.requestId);
  if (state.cancelled.includes(requestId)) return { ok: false, error: 'cancelled', message: '이미 취소된 회차입니다.' };
  const previous = state.results.find(r => r.requestId === requestId);
  if (previous) {
    const row = state.inventory.find(r => r.id === previous.prizeId);
    const record = state.history.find(r => r.id === previous.recordId)
      || { id: previous.recordId, requestId, prizeId: previous.prizeId, prize: row ? row.name : '', grade: row ? row.grade : Core.GRADES };
    return { ok: true, repeated: true, prizeId: previous.prizeId, record, soldOut: !!row && row.limit !== null && row.issued >= row.limit };
  }
  const slotIds = Array.isArray(body?.slotIds) ? body.slotIds.map(String).slice(0, Stock.MAX_ROWS) : [];
  const available = Stock.available(state.inventory);
  const pool = available.filter(row => slotIds.includes(row.id));
  if (!pool.length) {
    return available.length
      ? { ok: false, error: 'stale', message: '다른 룰렛에서 상품이 바뀌었어요. 이번 회차는 무효이고, 다시 돌려 주세요.' }
      : { ok: false, error: 'empty', message: '방금 남은 상품이 모두 나갔어요.' };
  }
  const peak = Core.clamp(Math.round(Number(body?.peak) || 0), 0, 100);
  let chosen = null, block = null;
  if (quotaOn(state)) {
    block = ensureBlock(state);
    if (block) chosen = Core.chooseByQuota(pool, peak, random, blockLeft(state, block));
  }
  // Fallback (the mode is off, or this wheel shows none of what is left in the block).
  if (!chosen) chosen = Core.chooseReward(pool, peak, random, state.drawMode);
  if (!Stock.award(state.inventory, chosen.id)) throw new RoomError('internal', '재고 차감에 실패했습니다.', 500);
  state.seq += 1;
  const record = {
    id: 'r' + state.seq, requestId, prizeId: chosen.id, prize: chosen.name, grade: chosen.grade,
    peak, device: text(body?.device, 24) || '이름 없음', time: nowMs(),
    shakes: Core.clamp(Math.round(Number(body?.shakes) || 0), 0, 9999), manual: !!body?.manual,
  };
  if (block) record.block = block.no;
  state.history.unshift(record);
  if (state.history.length > MAX_HISTORY) state.history.length = MAX_HISTORY;
  remember(state.results, { requestId, recordId: record.id, prizeId: chosen.id }, MAX_RESULTS);
  touch(state);
  return { ok: true, prizeId: chosen.id, record, soldOut: chosen.limit !== null && chosen.issued >= chosen.limit };
}

function giveBack(state, record) {
  const row = state.inventory.find(r => r.id === record.prizeId);
  if (row && row.issued > 0) {
    row.issued -= 1;
    // A prize from an earlier block goes back to stock for the blocks to come; the running
    // block keeps its own count (otherwise it would get one extra spin and one extra of that prize).
    const block = state.quotaBlock;
    if (block && record.block !== block.no && row.id in block.base && block.base[row.id] > 0) block.base[row.id] -= 1;
  }
  state.history = state.history.filter(r => r.id !== record.id);
}

/** A screen that never got its answer voids the round; any prize already taken is returned to stock. */
export function cancel(state, body) {
  const requestId = checkRequestId(body?.requestId);
  if (!state.cancelled.includes(requestId)) remember(state.cancelled, requestId, MAX_CANCELLED);
  const result = state.results.find(r => r.requestId === requestId);
  const record = result && state.history.find(r => r.id === result.recordId);
  if (record) { giveBack(state, record); touch(state); return { ok: true, reverted: true, prize: record.prize }; }
  return { ok: true, reverted: false };
}

/** Operator undo of one specific win. */
export function undo(state, body) {
  const record = state.history.find(r => r.id === String(body?.recordId || ''));
  if (!record) throw new RoomError('not-found', '그 당첨 기록을 찾을 수 없어요. 이미 취소되었을 수 있어요.', 404);
  giveBack(state, record);
  touch(state);
  return { ok: true, prize: record.prize };
}

function setMode(state, mode) {
  if (mode === undefined) return;
  if (!Core.DRAW_MODES.includes(mode)) throw new RoomError('bad-request', '추첨 방식이 잘못되었습니다.');
  state.drawMode = mode;
}

/** Check settings in a save before anything is changed, so a bad value changes nothing. */
function checkSettings(body) {
  if (body?.drawMode !== undefined && !Core.DRAW_MODES.includes(body.drawMode)) throw new RoomError('bad-request', '추첨 방식이 잘못되었습니다.');
  const size = body?.blockSize;
  if (size !== undefined && size !== null && size !== '' && !(Number.isInteger(Number(size)) && Number(size) >= Stock.MIN_BLOCK && Number(size) <= Stock.MAX_BLOCK)) {
    throw new RoomError('bad-request', `묶음 크기는 ${Stock.MIN_BLOCK}~${Stock.MAX_BLOCK}번 사이로 정해 주세요.`);
  }
}

function setQuotaMode(state, on, size) {
  if (size !== undefined && size !== null && size !== '') {
    const n = Number(size);
    if (!Number.isInteger(n) || n < Stock.MIN_BLOCK || n > Stock.MAX_BLOCK) throw new RoomError('bad-request', `묶음 크기는 ${Stock.MIN_BLOCK}~${Stock.MAX_BLOCK}번 사이로 정해 주세요.`);
    if (n !== blockSizeOf(state)) { state.blockSize = n; clearBlock(state, false); }
  }
  if (typeof on !== 'boolean' || on === quotaOn(state)) return;
  state.quotaMode = on;
  clearBlock(state, false); // turning it on starts a fresh block
}

/**
 * Save the operator editor. Each row carries baseIssued = the issued count the
 * editor showed when it opened; prizes drawn by other roulettes meanwhile are
 * added on top, so saving never erases their draws.
 */
export function saveInventory(state, body) {
  const rows = Array.isArray(body?.rows) ? body.rows : null;
  if (!rows) throw new RoomError('bad-request', '상품 목록이 없습니다.');
  checkSettings(body);
  let normalized;
  try { normalized = Stock.normalizeInventory(rows); } catch (e) { throw new RoomError('invalid', e.message); }
  normalized.forEach((row, i) => {
    const base = Number(rows[i]?.baseIssued);
    const current = state.inventory.find(r => r.id === row.id);
    if (current && Number.isInteger(base) && base >= 0) {
      row.issued = Math.min(Stock.MAX_STOCK, Math.max(0, row.issued + (current.issued - base)));
    }
  });
  state.inventory = normalized;
  setMode(state, body?.drawMode);
  setQuotaMode(state, body?.quotaMode, body?.blockSize);
  state.source = text(body?.source, 40) || '운영자 수정';
  state.initialized = true;
  touch(state);
  return { ok: true };
}

/** Restore a backup file: replaces stock and clears history. */
export function replaceAll(state, body) {
  checkSettings(body);
  let normalized;
  try { normalized = Stock.normalizeInventory(body?.inventory); } catch (e) { throw new RoomError('invalid', e.message); }
  state.inventory = normalized;
  state.history = [];
  setMode(state, body?.drawMode);
  setQuotaMode(state, body?.quotaMode, body?.blockSize);
  clearBlock(state, true);
  state.source = text(body?.source, 40) || '백업 불러오기';
  state.initialized = true;
  touch(state);
  return { ok: true };
}

/** First screen to open an empty room seeds it from 보상명단.txt — only once. */
export function initialize(state, body, standardRows) {
  if (state.initialized) return { ok: false, error: 'already', message: '이미 명단이 있는 방입니다.' };
  let normalized;
  try { normalized = Stock.normalizeInventory(body?.rows); } catch (e) { throw new RoomError('invalid', e.message); }
  state.inventory = normalized;
  // A room made now already has the current 보상명단.txt version: only a later file change
  // (a new deploy) brings a new list over. Rooms made with their own list keep it.
  if (Array.isArray(standardRows) && standardRows.length) state.standardStamp = standardStamp(standardRows);
  state.source = text(body?.source, 40) || '기본 TXT';
  state.initialized = true;
  touch(state);
  return { ok: true };
}

/**
 * Start the event over: the standard list (보상명단.txt) with nothing given out, no records.
 * standardRows = the parsed 보상명단.txt. A prize with the same name keeps its id,
 * so wheels that show it stay valid. Without standardRows, only the counts are cleared.
 */
export function resetStock(state, standardRows) {
  if (Array.isArray(standardRows) && standardRows.length) {
    let normalized;
    try { normalized = Stock.normalizeInventory(standardRows); } catch (e) { throw new RoomError('invalid', e.message); }
    normalized.forEach(row => {
      const same = state.inventory.find(r => r.name === row.name);
      if (same && !normalized.some(r => r !== row && r.id === same.id)) row.id = same.id;
    });
    state.inventory = normalized;
    state.source = '기본 명단(보상명단.txt)';
    state.standardStamp = standardStamp(normalized);
  }
  state.inventory.forEach(row => { row.issued = 0; });
  state.history = [];
  // A reset returns to the event defaults: '120번마다 개수' on, blocks of 120.
  state.quotaMode = true;
  state.blockSize = Stock.BLOCK_SIZE;
  clearBlock(state, true);
  touch(state);
  return { ok: true };
}

/** Short fingerprint of the standard list, so the room knows which version it already applied. */
export function standardStamp(rows) {
  const textForm = rows.map(r => `${r.grade}|${r.name}|${r.limit === null ? '' : r.limit}` + (r.perBlock === null || r.perBlock === undefined ? '' : `|${r.perBlock}`)).join('\n');
  let h = 0x811c9dc5;
  for (let i = 0; i < textForm.length; i++) { h ^= textForm.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return 'std-' + h.toString(16).padStart(8, '0');
}

/**
 * When a new 보상명단.txt is deployed (through GitHub), bring the room's prize list
 * to it once: names, grades and total quantities follow the file, while what was
 * already given out (issued counts) and the records stay. A prize is matched by
 * name, otherwise by grade. Operator edits made after this stay until the file changes again.
 * Returns true when the room changed.
 */
export function syncStandard(state, standardRows) {
  if (!Array.isArray(standardRows) || !standardRows.length) return false;
  let normalized;
  try { normalized = Stock.normalizeInventory(standardRows); } catch (_) { return false; }
  const stamp = standardStamp(normalized);
  if (!state.initialized || state.standardStamp === stamp) return false;
  const unused = state.inventory.slice();
  const take = row => { unused.splice(unused.indexOf(row), 1); return row; };
  const matches = normalized.map(row => {
    const byName = unused.find(r => r.name === row.name);
    return byName ? take(byName) : null;
  });
  normalized.forEach((row, i) => {
    if (matches[i]) return;
    const sameGrade = unused.filter(r => r.grade === row.grade);
    if (sameGrade.length === 1 && normalized.filter((x, j) => !matches[j] && x.grade === row.grade).length === 1) matches[i] = take(sameGrade[0]);
  });
  normalized.forEach((row, i) => {
    const old = matches[i];
    if (!old) return;
    row.id = old.id;
    row.issued = Math.min(Stock.MAX_STOCK, old.issued || 0);
  });
  state.inventory = normalized;
  state.standardStamp = stamp;
  state.source = '기본 명단(보상명단.txt)';
  // A new standard list also brings back the default: '120번마다 개수' on, blocks of 120.
  state.quotaMode = true;
  state.blockSize = Stock.BLOCK_SIZE;
  clearBlock(state, false);
  touch(state);
  return true;
}

export function clearHistory(state) {
  state.history = [];
  touch(state);
  return { ok: true };
}

/** Whole event record (for the CSV download in the operator panel). */
export function fullHistory(state) {
  return { ok: true, history: state.history.slice() };
}
