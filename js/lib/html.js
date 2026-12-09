// @ts-check
// HTML エスケープと自動エスケープ付きテンプレートタグ

const RAW_BRAND = Symbol('rawHtml');

/**
 * HTML 特殊文字をエスケープする（属性値にも使えるよう引用符も変換する）。
 * @param {unknown} value
 * @returns {string}
 */
export function esc(value) {
  if (value == null) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * すでに安全な HTML 文字列（別の html`...` の戻り値や固定の SVG など）を
 * 二重エスケープせずそのまま埋め込むための印を付ける。
 * @param {string} str
 * @returns {{ [RAW_BRAND]: true, value: string }}
 */
export function raw(str) {
  return { [RAW_BRAND]: true, value: String(str == null ? '' : str) };
}

/**
 * @param {unknown} v
 * @returns {string}
 */
function renderValue(v) {
  if (v == null || v === false) return '';
  if (Array.isArray(v)) return v.map(renderValue).join('');
  if (typeof v === 'object' && /** @type {any} */ (v)[RAW_BRAND] === true) {
    return /** @type {{ value: string }} */ (v).value;
  }
  return esc(v);
}

/**
 * 埋め込んだ値を自動でエスケープするタグ付きテンプレート関数。
 * 安全な HTML 片を埋め込むときだけ raw(...) を使う。
 * @param {TemplateStringsArray} strings
 * @param {...unknown} values
 * @returns {string}
 */
export function html(strings, ...values) {
  let out = strings[0];
  for (let i = 0; i < values.length; i++) {
    out += renderValue(values[i]) + strings[i + 1];
  }
  return out;
}
