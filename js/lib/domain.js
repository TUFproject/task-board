// @ts-check
// 複数画面で共通して使う純粋なロジック（日付・学年順ソート・検索キー・担当者判定）

export const DAY_MS = 86400000;

/**
 * 2桁ゼロ埋め
 * @param {number} n
 * @returns {string}
 */
export function pad2(n) {
  return n < 10 ? '0' + n : String(n);
}

/**
 * 端末のローカル日付で今日を 'yyyy-MM-dd' にする（toISOString は UTC のため朝9時前に前日になる）
 * @returns {string}
 */
export function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/**
 * 'yyyy-MM-dd' / 'yyyy/MM/dd' をローカル日付として解釈（タイムゾーンずれ防止）
 * @param {string | null | undefined} str
 * @returns {Date | null}
 */
export function parseYmd(str) {
  const m = String(str || '').trim().match(/^(\d{4})[-\/](\d{1,2})[-\/](\d{1,2})(?:$|[\sT])/);
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]), day = Number(m[3]);
  const d = new Date(y, mo - 1, day);
  return d.getFullYear() === y && d.getMonth() === mo - 1 && d.getDate() === day ? d : null;
}

/** @returns {Date} */
export function todayStart() {
  const n = new Date();
  return new Date(n.getFullYear(), n.getMonth(), n.getDate());
}

/**
 * @param {Date} d
 * @param {number} n
 * @returns {Date}
 */
export function addDays(d, n) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
}

/**
 * @param {Date} a
 * @param {Date} b
 * @returns {number}
 */
export function dayDiff(a, b) {
  return Math.round((a.getTime() - b.getTime()) / DAY_MS);
}

/**
 * @param {Date | null} a
 * @param {Date | null} b
 * @returns {boolean}
 */
export function sameDay(a, b) {
  return Boolean(a && b && a.getTime() === b.getTime());
}

/**
 * グループ名から学年番号を抜き出す（「4年」「４年生」→ 4、該当なし → null）
 * @param {string} groupName
 * @returns {number | null}
 */
export function gradeOf(groupName) {
  const normalized = String(groupName || '')
    .trim()
    .replace(/[０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0));
  const m = normalized.match(/^(\d+)\s*年/);
  return m ? Number(m[1]) : null;
}

/**
 * グループ一覧を「4年→3年→2年→1年→その他（元の順）」で並べ替える
 * @param {string[]} groupNames
 * @returns {string[]}
 */
export function sortGroupsByGrade(groupNames) {
  return groupNames
    .map((name, index) => ({ name, index, grade: gradeOf(name) }))
    .sort((a, b) => {
      if (a.grade !== null && b.grade !== null) return (b.grade - a.grade) || (a.index - b.index);
      if (a.grade !== null) return -1;
      if (b.grade !== null) return 1;
      return a.index - b.index;
    })
    .map(x => x.name);
}

/**
 * 全角/半角・大文字/小文字・カタカナ/ひらがな・空白の違いを無視して検索比較用の文字列を作る
 * @param {unknown} str
 * @returns {string}
 */
export function searchKey(str) {
  return String(str == null ? '' : str)
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[ァ-ヶ]/g, c => String.fromCharCode(c.charCodeAt(0) - 0x60))
    .replace(/\s+/g, '');
}

/**
 * カンマ・読点区切りの担当者文字列を配列に分解する
 * @param {unknown} str
 * @returns {string[]}
 */
export function tokensOf(str) {
  return String(str == null ? '' : str)
    .split(/[,、]+/)
    .map(s => s.trim())
    .filter(Boolean);
}

/**
 * 「個人を全員選択し、グループ・マスタ外は未選択」のときだけ「全員」扱いとする共通判定
 * @param {number} masterCount
 * @param {number} checkedMemberCount
 * @param {number} checkedGroupCount
 * @param {number} [checkedExtraCount=0]
 * @returns {boolean}
 */
export function isAllMembersSelected(masterCount, checkedMemberCount, checkedGroupCount, checkedExtraCount = 0) {
  return masterCount > 0 && checkedMemberCount === masterCount && checkedGroupCount === 0 && checkedExtraCount === 0;
}

/** @type {import('./types.js').Limits} */
export const DEFAULT_LIMITS = { name: 100, category: 50, section: 50, member: 500, note: 500, reason: 300, hoursMax: 9999 };

/**
 * タスク登録・編集で共通の画面側入力チェック。エラー時は { field, message }、問題なければ null を返す。
 * @param {{ name: string, startDate: string, endDate: string, hours: string, hoursBad?: boolean }} fields
 * @param {Pick<import('./types.js').Limits, 'hoursMax'>} limits
 * @returns {{ field: 'name' | 'startDate' | 'endDate' | 'hours', message: string } | null}
 */
export function validateTaskFields(fields, limits) {
  if (!fields.name) return { field: 'name', message: 'タスク内容を入力してください。' };
  if (!fields.startDate) return { field: 'startDate', message: '開始日を入力してください。' };
  if (!fields.endDate) return { field: 'endDate', message: '終了日を入力してください。' };
  if (fields.startDate > fields.endDate) {
    return { field: 'endDate', message: '終了日は開始日と同じ日か、それより後にしてください。' };
  }
  const hoursMax = Number(limits && limits.hoursMax) > 0 ? Number(limits.hoursMax) : DEFAULT_LIMITS.hoursMax;
  if (fields.hoursBad || (fields.hours !== '' && (!isFinite(Number(fields.hours)) || Number(fields.hours) < 0 || Number(fields.hours) > hoursMax))) {
    return { field: 'hours', message: `想定工数は 0〜${hoursMax} の数字で入力してください。` };
  }
  return null;
}
