// @ts-check
// GAS バックエンドとの JSON API 通信および認証トークン管理（ES Module）

// GAS の新しいデプロイの URL（/exec で終わるもの）
export const API_URL = 'https://script.google.com/macros/s/AKfycbzKxjJyYSOOXV-HvxS8ImP_yXWgjo-abUv-3D4EY2MPxOa8aMisZJfIIHEnTrFOgHQPwA/exec';
// js/guard.js は描画前に同期読み込みするため import できず、TOKEN_KEY と遷移ロジックを同じ値で持っている
export const TOKEN_KEY = 'authToken';
// 共有 PC で前の人の表示設定が残らないよう、画面側の保存キーも必ずこの一覧から参照する
export const PREF_KEYS = {
  who: 'dayTasksWho',
  recentMembers: 'recentMembers',
  dismissWhoTip: 'dismissWhoTip',
  ganttHideDone: 'ganttHideDone'
};
const USER_PREF_KEYS = Object.values(PREF_KEYS);

const currentPage = location.pathname.split('/').pop() || 'index.html';

export const auth = {
  /** @returns {string} */
  get() { try { return localStorage.getItem(TOKEN_KEY) || ''; } catch (e) { return ''; } },
  /** @param {string} t */
  set(t) { try { localStorage.setItem(TOKEN_KEY, t); } catch (e) { /* 保存できない環境では毎回ログインになる */ } },
  clearPrefs() {
    try {
      USER_PREF_KEYS.forEach(k => localStorage.removeItem(k));
    } catch (e) { /* 何もしない */ }
  },
  clear() {
    try {
      localStorage.removeItem(TOKEN_KEY);
    } catch (e) { /* 何もしない */ }
    this.clearPrefs();
  }
};

// ログイン画面へ。ログインしたら今のページ（? 以降も含む）に戻る
export function goLogin() {
  if (currentPage === 'login.html') return; // 無限リダイレクト防止
  location.replace('login.html?next=' + encodeURIComponent(currentPage + location.search));
}

// ログアウトしてログイン画面へ
export function logout() {
  auth.clear();
  location.replace('login.html');
}

/**
 * GAS の doPost を呼ぶ。
 * Content-Type を text/plain にして事前確認（OPTIONS）を避け、トークンは本文に入れる。
 * @template [T=any]
 * @param {string} action
 * @param {unknown[]} [args]
 * @returns {Promise<T>}
 */
export async function api(action, args) {
  if (API_URL.indexOf('XXXXXXXX') !== -1) {
    throw new Error('API_URL が初期値のままです。js/lib/api.js の API_URL を GAS のデプロイ URL に書き換えてください');
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 60000);
  let body;
  try {
    let res;
    try {
      res = await fetch(API_URL, {
        method: 'POST',
        credentials: 'omit',
        redirect: 'follow',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({
          action: action,
          args: args || [],
          token: action === 'login' ? '' : auth.get()
        }),
        signal: ctrl.signal
      });
    } catch (err) {
      if (err && /** @type {Error} */ (err).name === 'AbortError') {
        throw new Error('サーバーから応答がありません（60秒）');
      }
      throw new Error('通信できませんでした。電波の状態を確かめて、もう一度お試しください');
    }
    if (!res.ok) {
      throw new Error('サーバーがエラーを返しました（HTTP ' + res.status + '）。しばらくしてからお試しください');
    }
    try {
      body = await res.json();
    } catch (err) {
      if (err && /** @type {Error} */ (err).name === 'AbortError') {
        throw new Error('サーバーから応答がありません（60秒）');
      }
      throw new Error('サーバーからの応答を読み取れませんでした。時間をおいてもう一度お試しください');
    }
  } finally {
    clearTimeout(timer);
  }
  if (body && body.code === 'auth') {
    auth.clear();
    if (currentPage !== 'login.html') {
      goLogin();
      // 遷移が完了するまで呼び出し元のエラー表示がチラつかないよう解決しない Promise を返す
      return new Promise(() => {});
    }
    throw new Error((body && body.error) || 'もう一度ログインしてください');
  }
  if (!body || !body.ok) {
    const err = /** @type {Error & { code?: string }} */ (new Error((body && body.error) || '通信エラーが起きました'));
    if (body && typeof body.code === 'string') err.code = body.code;
    throw err;
  }
  return body.data;
}
