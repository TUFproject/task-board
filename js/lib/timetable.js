// @ts-check
// 空きコマ（時間割）の集計・候補コマ算出・差分計算（DOM 非依存の純粋関数）
import { parseYmd, todayStart, dayDiff } from './domain.js';

/** @typedef {import('./types.js').TimetableData} TimetableData */
/** @typedef {import('./types.js').TimetableRow} TimetableRow */
/** @typedef {import('./types.js').TimetableSlot} TimetableSlot */
/** @typedef {import('./types.js').TimetableValue} TimetableValue */

export const STALE_DAYS = 90;

/**
 * 1コマ以上入力されていれば「登録済み」とみなす（行なし、または全コマ空欄は未登録）
 * @param {TimetableRow | null | undefined} row
 * @param {TimetableSlot[]} slots
 * @returns {boolean}
 */
export function isRegisteredRow(row, slots) {
  if (!row || !row.cells) return false;
  return slots.some(s => {
    const v = row.cells[s.key];
    return v === 'Y' || v === 'M' || v === 'N';
  });
}

/**
 * グループと個別選択の和集合から対象メンバーを返す（どちらも未選択なら全員）
 * @param {TimetableData} data
 * @param {string} group
 * @param {string[]} selectedMembers
 * @returns {string[]}
 */
export function resolveTargetMembers(data, group, selectedMembers) {
  const members = Array.isArray(data && data.members) ? data.members : [];
  const hasGroup = Boolean(group && group !== 'ALL');
  const hasSelected = Array.isArray(selectedMembers) && selectedMembers.length > 0;
  if (!hasGroup && !hasSelected) return members.slice();

  const picked = new Set();
  if (hasGroup && data.groups && Array.isArray(data.groups[group])) {
    data.groups[group].forEach(m => picked.add(m));
  }
  if (hasSelected) {
    selectedMembers.forEach(m => picked.add(m));
  }
  return members.filter(m => picked.has(m));
}

/**
 * 空き割合に応じた 5 段階のヒートマップレベル（0〜4）を返す
 * @param {number} avail
 * @param {number} total
 * @param {boolean} allFree
 * @returns {0 | 1 | 2 | 3 | 4}
 */
export function heatLevel(avail, total, allFree) {
  if (total <= 0 || avail <= 0) return 0;
  if (allFree) return 4;
  const r = avail / total;
  if (r >= 0.75) return 3;
  if (r >= 0.45) return 2;
  return 1;
}

/**
 * 指定コマについて対象メンバー全員を分母として集計する
 * @param {TimetableData} data
 * @param {string} slotKey
 * @param {string[]} targetMembers
 * @param {boolean} includeMaybe
 */
export function aggregateSlot(data, slotKey, targetMembers, includeMaybe) {
  /** @type {string[]} */
  const free = [];
  /** @type {string[]} */
  const maybe = [];
  /** @type {string[]} */
  const busy = [];
  /** @type {string[]} */
  const unknown = [];
  const rows = (data && data.rows) || {};

  targetMembers.forEach(m => {
    const row = Object.prototype.hasOwnProperty.call(rows, m) ? rows[m] : null;
    const v = row && row.cells ? (row.cells[slotKey] || '') : '';
    if (v === 'Y') free.push(m);
    else if (v === 'M') maybe.push(m);
    else if (v === 'N') busy.push(m);
    else unknown.push(m);
  });

  const total = targetMembers.length;
  const avail = includeMaybe ? free.length + maybe.length : free.length;
  const allFree = total > 0 && unknown.length === 0 && avail === total;
  const level = heatLevel(avail, total, allFree);

  return { slotKey, total, avail, free, maybe, busy, unknown, allFree, level };
}

/**
 * 対象メンバーの空きが多い順に上位の候補コマを返す
 * @param {TimetableData} data
 * @param {string[]} targetMembers
 * @param {boolean} includeMaybe
 * @param {number} [maxCount=5]
 */
export function rankCandidateSlots(data, targetMembers, includeMaybe, maxCount = 5) {
  const slots = Array.isArray(data && data.slots) ? data.slots : [];
  if (targetMembers.length === 0 || slots.length === 0) return [];

  return slots
    .map((slot, index) => {
      const agg = aggregateSlot(data, slot.key, targetMembers, includeMaybe);
      const missing = includeMaybe
        ? agg.busy.concat(agg.unknown)
        : agg.maybe.concat(agg.busy, agg.unknown);
      return { slot, agg, missing, index };
    })
    .filter(x => x.agg.avail > 0)
    .sort((a, b) =>
      (Number(b.agg.allFree) - Number(a.agg.allFree))
      || (b.agg.avail - a.agg.avail)
      || (b.agg.free.length - a.agg.free.length)
      || (a.agg.busy.length - b.agg.busy.length)
      || (a.index - b.index)
    )
    .slice(0, maxCount);
}

/**
 * 編集開始時のスナップショットと現在の下書きを比較し、変更されたマスだけを返す
 * @param {Record<string, TimetableValue>} baseCells
 * @param {Record<string, TimetableValue>} draftCells
 * @param {TimetableSlot[]} slots
 * @returns {{ changes: Record<string, TimetableValue>, count: number }}
 */
export function computeDiff(baseCells, draftCells, slots) {
  /** @type {Record<string, TimetableValue>} */
  const changes = {};
  let count = 0;
  slots.forEach(s => {
    const before = (baseCells && baseCells[s.key]) || '';
    const after = (draftCells && draftCells[s.key]) || '';
    if (before !== after) {
      changes[s.key] = after;
      count++;
    }
  });
  return { changes, count };
}

/**
 * 更新日時文字列（'yyyy-MM-dd HH:mm' 等）から今日までの経過日数を返す（古い iOS Safari でも安全な parseYmd を使用）
 * @param {string | null | undefined} updatedAt
 * @returns {number | null}
 */
export function daysSinceUpdated(updatedAt) {
  const head = String(updatedAt || '').trim().slice(0, 10);
  if (!head) return null;
  const d = parseYmd(head);
  if (!d) return null;
  return Math.max(0, dayDiff(todayStart(), d));
}

/**
 * 更新日時の表示テキストと古さ判定を返す
 * @param {string | null | undefined} updatedAt
 * @returns {{ text: string, days: number | null, stale: boolean }}
 */
export function formatUpdatedAge(updatedAt) {
  const head = String(updatedAt || '').trim().slice(0, 10);
  const d = head ? parseYmd(head) : null;
  if (!d) return { text: '未記録', days: null, stale: false };
  const days = Math.max(0, dayDiff(todayStart(), d));
  const md = `${d.getMonth() + 1}/${d.getDate()}`;
  const age = days === 0 ? '今日' : `${days}日前`;
  return { text: `${md}（${age}）`, days, stale: days > STALE_DAYS };
}
