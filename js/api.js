// 他のサイトに埋め込まれているときは、body を隠したまま処理を止める（#anti-clickjack と対で使う）
if (window.top !== window.self) {
  throw new Error('Embedded context is not allowed');
}

// GAS の新しいデプロイの URL（/exec で終わるものに書き換える）
const API_URL = 'https://script.google.com/macros/s/AKfycbw5ntYPCPaKmKqXtGTqH3Ihwqo-QBs2dfw0EJl3EMwH9H4oWJ2g1d1-Fxtdliw5v8yTvA/exec';
const TOKEN_KEY = 'authToken';
// 共有 PC で前の人の表示設定が残らないよう、ログアウト・ログイン切替時に一緒に消すキー
const USER_PREF_KEYS = ['dayTasksWho', 'recentMembers', 'dismissWhoTip'];

const currentPage = location.pathname.split('/').pop() || 'index.html';

const auth = {
  get() { try { return localStorage.getItem(TOKEN_KEY) || ''; } catch (e) { return ''; } },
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
function goLogin() {
  if (currentPage === 'login.html') return; // 無限リダイレクト防止
  location.replace('login.html?next=' + encodeURIComponent(currentPage + location.search));
}

// ログアウトしてログイン画面へ
function logout() {
  auth.clear();
  location.replace('login.html');
}

// login.html 以外で未ログインなら、#anti-clickjack を消す前にログイン画面へ移す（フォームや画面が一瞬映るのを防ぐ）
if (currentPage !== 'login.html' && !auth.get()) {
  goLogin();
} else {
  const antiClickjack = document.getElementById('anti-clickjack');
  if (antiClickjack) antiClickjack.remove();
}

// ログアウト後にブラウザの「戻る」でキャッシュ（bfcache）から前画面が復元された場合、即座に隠してログイン画面へ移す
window.addEventListener('pageshow', e => {
  if (e.persisted && currentPage !== 'login.html' && !auth.get()) {
    document.documentElement.style.display = 'none';
    goLogin();
  }
});

// 別タブでログアウト・ユーザー切替が起きた場合も即座に反映する（共有 PC で別タブに前ユーザーのデータが残るのを防ぐ）
window.addEventListener('storage', e => {
  if (currentPage === 'login.html' || (e.key !== null && e.key !== TOKEN_KEY)) return;
  if (!auth.get()) {
    document.documentElement.style.display = 'none';
    goLogin();
  } else if (e.key === TOKEN_KEY && e.oldValue !== e.newValue) {
    location.reload();
  }
});

// GAS を呼ぶ。Content-Type を text/plain にして、事前確認（OPTIONS）が送られないようにする（GAS は OPTIONS に答えないため）。
// トークンはヘッダーではなく本文に入れる（独自のヘッダーを付けても事前確認が送られるため）。
// credentials: 'omit' は念のための明示（別のサイトへの fetch は、もともと Cookie を送らない）。
async function api(action, args) {
  if (API_URL.indexOf('XXXXXXXX') !== -1) {
    throw new Error('API_URL が初期値のままです。js/api.js の API_URL を GAS のデプロイ URL に書き換えてください');
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 60000);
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
    if (err && err.name === 'AbortError') throw new Error('サーバーから応答がありません（60秒）');
    throw new Error('通信できませんでした。電波の状態を確かめて、もう一度お試しください');
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    throw new Error('サーバーがエラーを返しました（HTTP ' + res.status + '）。しばらくしてからお試しください');
  }
  let body;
  try {
    body = await res.json();
  } catch (err) {
    throw new Error('サーバーからの応答を読み取れませんでした。時間をおいてもう一度お試しください');
  }
  if (body && body.code === 'auth') {
    auth.clear();
    goLogin();
    // 遷移が完了するまで呼び出し元のエラー表示がチラつかないよう解決しない Promise を返す
    return new Promise(() => {});
  }
  if (!body || !body.ok) throw new Error((body && body.error) || '通信エラーが起きました');
  return body.data;
}
