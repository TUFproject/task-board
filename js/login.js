// @ts-check
import { auth, api } from './lib/api.js';

/** @typedef {import('./lib/types.js').LoginResult} LoginResult */

const next = new URLSearchParams(location.search).get('next') || '';
const dest = /^(index|entry)\.html(\?[^#]*)?$/.test(next) ? next : 'index.html';

// すでにトークンがあれば検証済みの戻り先へ移す
if (auth.get()) {
  location.replace(dest);
} else {
  init();
}

function init() {
  const form = /** @type {HTMLFormElement} */ (document.getElementById('login-form'));
  const emailEl = /** @type {HTMLInputElement} */ (document.getElementById('login-email'));
  const nameEl = /** @type {HTMLInputElement} */ (document.getElementById('login-name'));
  const errorEl = /** @type {HTMLElement} */ (document.getElementById('login-error'));
  const submitBtn = /** @type {HTMLButtonElement} */ (document.getElementById('login-btn'));
  let sending = false;

  /**
   * @param {string} message
   * @param {HTMLElement} [invalidEl]
   */
  function showError(message, invalidEl) {
    emailEl.removeAttribute('aria-invalid');
    nameEl.removeAttribute('aria-invalid');
    if (invalidEl) invalidEl.setAttribute('aria-invalid', 'true');
    errorEl.textContent = message;
  }

  function clearError() {
    emailEl.removeAttribute('aria-invalid');
    nameEl.removeAttribute('aria-invalid');
    errorEl.textContent = '';
  }

  emailEl.addEventListener('input', clearError);
  nameEl.addEventListener('input', clearError);

  form.addEventListener('submit', async function (e) {
    e.preventDefault();
    if (sending) return;
    clearError();

    const email = emailEl.value.trim();
    const name = nameEl.value.trim();
    if (!email) {
      showError('メールアドレスを入力してください', emailEl);
      emailEl.focus();
      return;
    }
    if (!name) {
      showError('名前を入力してください', nameEl);
      nameEl.focus();
      return;
    }

    sending = true;
    submitBtn.disabled = true;
    submitBtn.textContent = '確認しています…';

    try {
      /** @type {LoginResult} */
      const res = await api('login', [{ email: email, name: name }]);
      if (res && res.success && res.token) {
        // 共有 PC で前の人の表示設定が残らないよう、設定だけを先にクリアしてから新トークンを保存する
        auth.clearPrefs();
        auth.set(res.token);
        if (!auth.get()) {
          showError('このブラウザではログイン情報を保存できません。プライベートブラウズやサイトデータの制限を解除してからお試しください');
          return;
        }
        location.replace(dest);
        return;
      }
      showError((res && res.error) || 'ログインできませんでした');
    } catch (err) {
      showError((err && /** @type {Error} */ (err).message) || '通信エラーが起きました');
    } finally {
      sending = false;
      submitBtn.disabled = false;
      submitBtn.textContent = 'ログイン';
    }
  });
}
