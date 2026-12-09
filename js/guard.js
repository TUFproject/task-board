// @ts-check
// <head> で同期読み込みし、他サイトへの埋め込み拒否・未ログイン時の即座なリダイレクト・
// bfcache 復元時や別タブからのログアウト同期を描画前に行う。
(function () {
  'use strict';

  if (window.top !== window.self) {
    throw new Error('Embedded context is not allowed');
  }

  // 描画前の同期読み込みのため ES Module を import できない。TOKEN_KEY と遷移先は js/lib/api.js と揃えること
  const TOKEN_KEY = 'authToken';
  const currentPage = location.pathname.split('/').pop() || 'index.html';

  function hasToken() {
    try { return Boolean(localStorage.getItem(TOKEN_KEY)); } catch (e) { return false; }
  }

  function redirectLogin() {
    if (currentPage === 'login.html') return;
    location.replace('login.html?next=' + encodeURIComponent(currentPage + location.search));
  }

  if (currentPage !== 'login.html' && !hasToken()) {
    redirectLogin();
  } else {
    const antiClickjack = document.getElementById('anti-clickjack');
    if (antiClickjack) antiClickjack.remove();
  }

  // ログアウト後にブラウザの「戻る」でキャッシュ（bfcache）から前画面が復元された場合、即座に隠してログイン画面へ移す
  window.addEventListener('pageshow', e => {
    if (e.persisted && currentPage !== 'login.html' && !hasToken()) {
      document.documentElement.style.display = 'none';
      redirectLogin();
    }
  });

  // 別タブでログアウト・ユーザー切替が起きた場合も即座に反映する
  window.addEventListener('storage', e => {
    if (currentPage === 'login.html' || (e.key !== null && e.key !== TOKEN_KEY)) return;
    if (!hasToken()) {
      document.documentElement.style.display = 'none';
      redirectLogin();
    } else if (e.key === TOKEN_KEY && e.oldValue !== e.newValue) {
      location.reload();
    }
  });
})();
