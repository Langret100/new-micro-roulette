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
    version: 0, initialized: false, drawMode: 'stock', source: '',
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
    source: state.source, updatedAt: state.updatedAt,
    inventory: state.inventory.map(row => ({ ...row })),
    history: state.history.slice(0, SENT_HISTORY),
    counts: Stock.counts(state.inventory),
    ...extra,
  };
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
  const chosen = Core.chooseReward(pool, peak, random, state.drawMode);
  if (!Stock.award(state.inventory, chosen.id)) throw new RoomError('internal', '재고 차감에 실패했습니다.', 500);
  state.seq += 1;
  const record = {
    id: 'r' + state.seq, requestId, prizeId: chosen.id, prize: chosen.name, grade: chosen.grade,
    peak, device: text(body?.device, 24) || '이름 없음', time: nowMs(),
    shakes: Core.clamp(Math.round(Number(body?.shakes) || 0), 0, 9999), manual: !!body?.manual,
  };
  state.history.unshift(record);
  if (state.history.length > MAX_HISTORY) state.history.length = MAX_HISTORY;
  remember(state.results, { requestId, recordId: record.id, prizeId: chosen.id }, MAX_RESULTS);
  touch(state);
  return { ok: true, prizeId: chosen.id, record, soldOut: chosen.limit !== null && chosen.issued >= chosen.limit };
}

function giveBack(state, record) {
  const row = state.inventory.find(r => r.id === record.prizeId);
  if (row && row.issued > 0) row.issued -= 1;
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

/**
 * Save the operator editor. Each row carries baseIssued = the issued count the
 * editor showed when it opened; prizes drawn by other roulettes meanwhile are
 * added on top, so saving never erases their draws.
 */
export function saveInventory(state, body) {
  const rows = Array.isArray(body?.rows) ? body.rows : null;
  if (!rows) throw new RoomError('bad-request', '상품 목록이 없습니다.');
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
  state.source = text(body?.source, 40) || '운영자 수정';
  state.initialized = true;
  touch(state);
  return { ok: true };
}

/** Restore a backup file: replaces stock and clears history. */
export function replaceAll(state, body) {
  let normalized;
  try { normalized = Stock.normalizeInventory(body?.inventory); } catch (e) { throw new RoomError('invalid', e.message); }
  state.inventory = normalized;
  state.history = [];
  setMode(state, body?.drawMode);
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
  touch(state);
  return { ok: true };
}

/** Short fingerprint of the standard list, so the room knows which version it already applied. */
export function standardStamp(rows) {
  const textForm = rows.map(r => `${r.grade}|${r.name}|${r.limit === null ? '' : r.limit}`).join('\n');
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
