// @ts-check
import { auth, logout, api, PREF_KEYS } from './lib/api.js';
import { esc, html, raw } from './lib/html.js';
import {
  pad2, parseYmd, todayStart, addDays, dayDiff, sameDay,
  sortGroupsByGrade, searchKey, tokensOf, isAllMembersSelected,
  DEFAULT_LIMITS, validateTaskFields
} from './lib/domain.js';
import {
  isRegisteredRow, resolveTargetMembers, aggregateSlot,
  rankCandidateSlots, computeDiff, formatUpdatedAge
} from './lib/timetable.js';

/** @typedef {import('./lib/types.js').ProjectData} ProjectData */
/** @typedef {import('./lib/types.js').Task} Task */
/** @typedef {import('./lib/types.js').Limits} Limits */
/** @typedef {import('./lib/types.js').UpdateTaskResult} UpdateTaskResult */
/** @typedef {import('./lib/types.js').UpdateStatusResult} UpdateStatusResult */
/** @typedef {import('./lib/types.js').DeleteRequestResult} DeleteRequestResult */
/** @typedef {import('./lib/types.js').CancelDeleteResult} CancelDeleteResult */
/** @typedef {import('./lib/types.js').TimetableData} TimetableData */
/** @typedef {import('./lib/types.js').TimetableValue} TimetableValue */
/** @typedef {import('./lib/types.js').GetTimetableResult} GetTimetableResult */
/** @typedef {import('./lib/types.js').SaveTimetableResult} SaveTimetableResult */

if (auth.get()) {
  init();
}

function init() {
  // 注意: この画面では、シートやURLから来た値をHTMLに入れるときは必ず html`...` または esc() を通す。
  //       また onclick="..." の中に値を埋め込まない（data-* 属性に入れて、下の「操作の受け付け」でまとめて処理する）。

  // ==========================================
  // 定数・状態
  // ==========================================
  const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'];
  const STATUS_LABEL = { todo: '未着手', prog: '進行中', done: '完了', late: '遅延', del: '削除依頼中' };
  const STATUSES = ['未着手', '進行中', '完了'];
  const ST_DONE = '完了';
  const ST_DEL = '削除依頼中';
  const TYPE_MUST = 'しなければいけないこと';
  const TYPE_WANT = 'したいこと';
  const TABS = ['home', 'annual', 'monthly', 'sections', 'members', 'timetable'];
  const SOON_DAYS = 7; // 「今日の作業」で「もうすぐ」として扱う日数
  const TT_TTL_MS = 5 * 60 * 1000; // 空きコマタブの裏再取得間隔（5分）
  /** @type {Limits} */
  let LIMITS = Object.assign({}, DEFAULT_LIMITS);

  /** @returns {ProjectData} */
  function emptyData() {
    return { tasks: [], skippedRows: 0, members: [], masterMembers: [], groups: {}, groupSections: {}, leaders: [], leaderNotice: '', me: '', readOnly: false };
  }
  const isReadOnly = () => Boolean(appData.readOnly);

  // この端末のブラウザにだけ保存する設定（使えない環境では既定値で動く）
  const store = {
    /** @param {string} key @param {any} fallback */
    get(key, fallback) { try { const v = localStorage.getItem(key); return v === null ? fallback : v; } catch (e) { return fallback; } },
    /** @param {string} key @param {string} value */
    set(key, value) { try { localStorage.setItem(key, value); } catch (e) { /* 保存できなくても動作は続ける */ } }
  };

  /** @type {ProjectData} */
  let appData = emptyData();
  let whoChosen = store.get(PREF_KEYS.who, null) !== null;
  const now0 = new Date();
  const state = {
    loaded: false, busy: false,
    tab: 'home',
    who: store.get(PREF_KEYS.who, 'ALL'),          // 表示する人（担当者名 / 'ALL'）
    hideDone: store.get(PREF_KEYS.ganttHideDone, '0') === '1',
    annualYear: now0.getFullYear(),
    monthlyYear: now0.getFullYear(),
    monthlyMonth: now0.getMonth() + 1,
    selDate: null,                                 // 月別で選んでいる日
    secFilter: 'ALL',
    expanded: new Set(),                           // 開いているセクション
    member: '',                                    // 担当者モーダルで開いている人
    taskId: '', taskMode: 'view',                  // タスクモーダル（view / edit / delete）
    taskSnapshot: null,                            // 入力途中の離脱確認に使う初期値
    discardNext: null,                             // 破棄確認後に実行する遷移
    discardModal: '',                              // 破棄確認バーを表示中のモーダルID
    whoTipDismissed: store.get(PREF_KEYS.dismissWhoTip, '0') === '1',
    pending: {},                                   // 保存中のタスクID
    tt: {                                          // 空きコマ（時間割）の独立状態
      loaded: false, busy: false, stale: false, error: '', fetchedAt: 0, seq: 0,
      /** @type {TimetableData | null} */
      data: null,
      group: 'ALL',
      /** @type {string[]} */
      selectedMembers: [],
      includeMaybe: false,
      selectedSlot: '',
      saving: false,
      touching: false,
      /** @type {Record<string, TimetableValue> | null} */
      draft: null,
      /** @type {Record<string, TimetableValue> | null} */
      baseCells: null,
      /** @type {TimetableValue} */
      brush: 'Y'
    }
  };

  // ==========================================
  // 小さな道具（共通ロジックは js/lib/ から import）
  // ==========================================
  /** @param {string} id @returns {any} */
  const $ = id => document.getElementById(id);

  /** @param {Task} t */
  function isMust(t) {
    return t.type !== TYPE_WANT;
  }
  /** @param {Task} a @param {Task} b */
  const byEnd = (a, b) => String(a.endDate).localeCompare(String(b.endDate));
  /** @param {Task} a @param {Task} b */
  const byStart = (a, b) => String(a.startDate).localeCompare(String(b.startDate));
  // 終了日を過ぎても完了していないタスクを「遅延」として表示する（データは変更しない）
  /** @param {Task} t */
  function isLate(t) {
    if (t.status === ST_DONE || t.status === ST_DEL) return false;
    const e = parseYmd(t.endDate);
    return !!e && e < todayStart();
  }
  // 表示用ステータスキー（todo / prog / done / late / del）
  /** @param {Task} t @returns {'todo'|'prog'|'done'|'late'|'del'} */
  function statusKey(t) {
    if (t.status === ST_DEL) return 'del';
    if (t.status === ST_DONE) return 'done';
    if (isLate(t)) return 'late';
    if (t.status === '進行中') return 'prog';
    return 'todo';
  }
  function formatRange(startStr, endStr) {
    const s = parseYmd(startStr), e = parseYmd(endStr);
    if (!s || !e) return (startStr || '') + '–' + (endStr || '');
    const md = d => (d.getMonth() + 1) + '/' + d.getDate();
    if (s.getFullYear() !== e.getFullYear()) return s.getFullYear() + '/' + md(s) + '–' + e.getFullYear() + '/' + md(e);
    return md(s) + '–' + md(e);
  }

  /** @param {string} id @returns {Task | null} */
  function findTask(id) { return id ? (appData.tasks.find(t => t.id === id) || null) : null; }
  function knownMembers() { return Array.from(new Set((appData.masterMembers || []).concat(appData.members || []))); }
  function allGroupNames() { return Array.from(new Set(Object.keys(appData.groups).concat(Object.keys(appData.groupSections)))); }

  // グループ名を考慮して、その人のタスクか判定する（サーバーが resolvedMembers に展開済み）
  /** @param {Task} task @param {string} memberName */
  function isAssigned(task, memberName) {
    if (task.member === '全員') return true;
    if (Array.isArray(task.resolvedMembers)) return task.resolvedMembers.indexOf(memberName) !== -1;
    return tokensOf(task.member).indexOf(memberName) !== -1;
  }
  function whoTasks() {
    return state.who === 'ALL' ? appData.tasks : appData.tasks.filter(t => isAssigned(t, state.who));
  }

  // タスクが指定のセクション・部品に結びついているか判定する
  /** @param {Task} task @param {string} sectionName */
  function isLinkedToSection(task, sectionName) {
    const target = String(sectionName || '').trim();
    if (!target) return false;
    if (task.section) {
      const tokens = String(task.section).split(/[,、\s/／]+/).map(s => s.trim()).filter(s => s);
      if (tokens.indexOf(target) !== -1 || String(task.section).trim() === target) return true;
    }
    // 「大項目」に同じセクション名が入っている場合の救済
    return !task.section && !!task.category && String(task.category).trim() === target;
  }

  /** @param {Task[]} tasks */
  function summarize(tasks) {
    const sum = { total: tasks.length, done: 0, prog: 0, todo: 0, late: 0, del: 0, hours: 0, rate: 0 };
    tasks.forEach(t => { sum[statusKey(t)]++; sum.hours += (Number(t.hours) || 0); });
    sum.hours = Math.round(sum.hours * 100) / 100;
    sum.rate = sum.total > 0 ? Math.round((sum.done / sum.total) * 100) : 0;
    return sum;
  }
  // 内訳バー（完了・進行中・遅延・削除依頼中。残りは未着手）
  /** @param {any} sum @param {string} [extraClass] */
  function stackedBar(sum, extraClass) {
    const pct = n => (sum.total > 0 ? ((n / sum.total) * 100).toFixed(2) : 0);
    const text = `完了 ${sum.done}・進行中 ${sum.prog}・遅延 ${sum.late}・未着手 ${sum.todo}${sum.del ? `・削除依頼中 ${sum.del}` : ''}`;
    return html`<span class="m-bar ${extraClass || ''}" role="img" title="${text}" aria-label="${text}">
      <span class="st-done" style="width:${pct(sum.done)}%"></span>
      <span class="st-prog" style="width:${pct(sum.prog)}%"></span>
      <span class="st-late" style="width:${pct(sum.late)}%"></span>
      ${sum.del ? raw(html`<span class="st-del" style="width:${pct(sum.del)}%"></span>`) : ''}
    </span>`;
  }

  /** @param {string} [groupName] @param {string} [sectionName] */
  function entryUrl(groupName, sectionName) {
    const params = new URLSearchParams();
    if (groupName) params.set('group', groupName);
    if (sectionName) params.set('section', sectionName);
    const qs = params.toString();
    return qs ? 'entry.html?' + qs : 'entry.html';
  }

  // ==========================================
  // サーバーとの通信
  // ==========================================
  function errText(err) { return err && err.message ? err.message : String(err || '不明なエラー'); }

  function setRefreshing(on) {
    document.querySelectorAll('.js-refresh').forEach(b => {
      b.classList.toggle('is-busy', on);
      if (on) b.setAttribute('aria-busy', 'true'); else b.removeAttribute('aria-busy');
    });
  }

  // 読み込みに失敗したとき、ポップアップではなく画面に理由を出す
  /** @param {string} message @param {string} [hint] */
  function showLoadError(message, hint) {
    state.busy = false;
    setRefreshing(false);
    if (state.loaded) { showToast(message, { error: true }); return; } // 表示中の内容は残す
    $('loading').classList.add('hidden');
    $('content').classList.add('hidden');
    $('load-error-message').textContent = message;
    $('load-error-hint').textContent = hint || '';
    $('load-error').classList.remove('hidden');
  }

  function fetchData(byUser) {
    if (state.busy) return;
    state.busy = true;
    $('load-error').classList.add('hidden');
    if (!state.loaded) {
      $('loading').classList.remove('hidden');
      $('content').classList.add('hidden');
    }
    setRefreshing(true);

    api('getProjectData', []).then(/** @param {ProjectData} data */ data => {
      state.busy = false;
      setRefreshing(false);
      const wasLoaded = state.loaded;
      try {
        applyData(data);
        if (wasLoaded && byUser) showToast('最新の状態に更新しました');
      } catch (e) {
        console.error(e);
        state.loaded = false;
        showLoadError('画面の表示中にエラーが起きました: ' + errText(e), 'この画面を撮影して管理者に伝えてください。');
      }
    }, err => {
      console.error(err);
      showLoadError('データ取得エラー: ' + errText(err), '通信できなかったか、サーバー側で一時的なエラーが起きています。しばらく待ってから「もう一度読み込む」を押してください。');
    });
  }

  function applyData(data) {
    const d = Object.assign(emptyData(), data || {});
    if (!Array.isArray(d.tasks)) d.tasks = [];
    if (!Array.isArray(d.members)) d.members = [];
    if (!Array.isArray(d.masterMembers)) d.masterMembers = [];
    if (!Array.isArray(d.leaders)) d.leaders = [];
    if (!d.groups || typeof d.groups !== 'object') d.groups = {};
    if (!d.groupSections || typeof d.groupSections !== 'object') d.groupSections = {};
    if (d.limits && typeof d.limits === 'object') LIMITS = Object.assign({}, LIMITS, d.limits);
    appData = d;
    state.loaded = true;
    // 保存待ち中のタスクは最新の取得結果で巻き戻さない（一覧から消えたIDだけ掃除する）
    const nextPending = {};
    d.tasks.forEach(t => {
      const p = state.pending[t.id];
      if (!p) return;
      nextPending[t.id] = p;
      if (typeof p === 'object' && p.status) t.status = p.status;
    });
    state.pending = nextPending;
    const ro = isReadOnly();
    // 閲覧専用に切り替わった場合、開いている編集・削除フォームは詳細表示へ戻す
    const exitedWriteMode = ro && state.taskMode !== 'view';
    if (exitedWriteMode) {
      state.taskMode = 'view';
      state.taskSnapshot = null;
      hideDiscardBar();
    }
    // この端末で一度も選んでいなければ、一般メンバーは自分自身を初期選択にする（閲覧専用は同姓部員がいても「全員」のまま）
    if (!ro && !whoChosen && d.me && knownMembers().indexOf(d.me) !== -1) {
      state.who = d.me;
    } else if (state.who !== 'ALL' && knownMembers().indexOf(state.who) === -1) {
      state.who = 'ALL';
    }

    const me = String(d.me || '').trim();
    document.querySelectorAll('.js-entry-link, .js-write-only').forEach(el => el.classList.toggle('hidden', ro));
    document.querySelectorAll('.js-readonly-only').forEach(el => el.classList.toggle('hidden', !ro));
    document.querySelectorAll('.js-auth-box').forEach(el => el.classList.toggle('hidden', !me));
    document.querySelectorAll('.js-auth-user').forEach(el => {
      el.textContent = me ? 'ログイン中: ' + me + (ro ? '（閲覧専用）' : '') : '';
    });
    document.querySelectorAll('.js-auth-user-short').forEach(el => {
      el.textContent = me ? me + (ro ? '（閲覧）' : '') : '';
      el.classList.toggle('hidden', !me);
    });
    document.querySelectorAll('.js-logout-mobile').forEach(el => el.classList.toggle('hidden', !me));

    const t = new Date();
    document.querySelectorAll('.js-updated-at').forEach(el => { el.textContent = '最終更新 ' + pad2(t.getHours()) + ':' + pad2(t.getMinutes()); });

    $('loading').classList.add('hidden');
    $('load-error').classList.add('hidden');
    $('content').classList.remove('hidden');
    renderAll();
    if (exitedWriteMode && isModalOpen('task-modal')) focusModal('task-modal');
  }

  // ==========================================
  // 描画の入口
  // ==========================================
  /**
   * 同じ data-fk を持つ表示中の要素を探す（描き直し後・モーダル閉鎖後のフォーカス復帰用）
   * @param {string} key
   * @param {boolean} [requireEnabled]
   * @returns {any}
   */
  function findFocusableByKey(key, requireEnabled = false) {
    const candidates = document.querySelectorAll('[data-fk]');
    for (let i = 0; i < candidates.length; i++) {
      const el = /** @type {any} */ (candidates[i]);
      if (el.getAttribute('data-fk') === key && (!requireEnabled || !el.disabled) && el.offsetParent !== null) {
        return el;
      }
    }
    return null;
  }

  // 描き直すと操作中の部品が作り直されるので、同じ部品（data-fk が同じもの）にフォーカスを戻す
  function keepFocus(fn) {
    const a = document.activeElement;
    const key = a && a.getAttribute ? a.getAttribute('data-fk') : null;
    fn();
    if (!key) return;
    const cur = document.activeElement;
    if (cur && cur !== document.body && cur.getAttribute && cur.getAttribute('data-fk') === key) return;
    const el = findFocusableByKey(key, true);
    if (el) el.focus({ preventScroll: true });
  }

  // 非表示タブの描画を切り替え時まで遅らせ、進捗更新や絞り込み時の描画負荷を抑える
  const dirtyTabs = Object.fromEntries(TABS.map(k => [k, true]));

  function renderTab(tab) {
    dirtyTabs[tab] = false;
    if (tab === 'home') renderHome();
    else if (tab === 'annual') renderAnnualGantt();
    else if (tab === 'monthly') renderMonthlyGantt();
    else if (tab === 'sections') renderSectionsView();
    else if (tab === 'members') renderMembersView();
    else if (tab === 'timetable') renderTimetable();
  }

  function renderAll() {
    TABS.forEach(k => { dirtyTabs[k] = true; });
    keepFocus(() => {
      renderFilters();
      renderTab(state.tab);
      if (isModalOpen('member-modal')) refreshMemberModal();
      if (isModalOpen('task-modal')) {
        if (!findTask(state.taskId)) closeModal('task-modal');
        else if (state.taskMode === 'view') renderTaskModal(); // 入力途中のフォームは描き直さない
      }
    });
  }

  function renderFilters() {
    const opts = '<option value="ALL">全員</option>' + knownMembers().map(m =>
      `<option value="${esc(m)}"${state.who === m ? ' selected' : ''}>${esc(m)}</option>`).join('');
    document.querySelectorAll('.js-who').forEach((box, i) => {
      box.innerHTML = `<label class="filter"><span>表示する人</span><select class="select" data-change="who" data-fk="who-${i}">${opts}</select></label>`;
    });
    document.querySelectorAll('.js-hide-done').forEach((box, i) => {
      box.innerHTML = `<label class="check"><input type="checkbox" data-change="hide-done" data-fk="hd-${i}"${state.hideDone ? ' checked' : ''}>完了を隠す</label>`;
    });
  }

  // ==========================================
  // 共通の部品（タスク名・進捗の選択・タスクの行）
  // ==========================================
  /** @param {Task} t @param {{ noLate?: boolean }} [opts] */
  function taskTags(t, opts) {
    const key = statusKey(t);
    let out = '';
    if (key === 'late' && !(opts && opts.noLate)) out += '<span class="tag-late">遅延</span>';
    if (key === 'del') out += '<span class="tag-del">削除依頼中</span>';
    if (!isMust(t)) out += '<span class="tag-want">Want</span>';
    return out;
  }

  // タスク名（押すと詳細が開く）。IDが無いタスクは特定できないので文字だけ出す。
  function taskNameHtml(t, ctx) {
    if (!t.id) return `<span style="font-weight: 500;">${esc(t.name)}</span>`;
    return `<button type="button" class="link-btn" data-action="task" data-id="${esc(t.id)}" data-fk="nm-${ctx}-${esc(t.id)}">${esc(t.name)}</button>`;
  }

  /** @param {Task} t @param {string} ctx @param {string} [selectId] */
  function statusSelectHtml(t, ctx, selectId = '') {
    const del = t.status === ST_DEL;
    const cur = STATUSES.indexOf(t.status) !== -1 ? t.status : STATUSES[0];
    if (isReadOnly()) {
      return `<span class="status-readonly">${esc(del ? ST_DEL : cur)}</span>`;
    }
    const disabled = del || !t.id || !!state.pending[t.id];
    let opts = STATUSES.map(s => `<option value="${s}"${!del && cur === s ? ' selected' : ''}>${s}</option>`).join('');
    if (del) opts += `<option value="${ST_DEL}" selected>${ST_DEL}</option>`;
    const why = del ? ' title="削除申請中は変更できません"' : (!t.id ? ' title="タスクIDが無いため変更できません"' : '');
    const idAttr = selectId ? ` id="${esc(selectId)}"` : '';
    return `<select${idAttr} class="select" data-change="status" data-id="${esc(t.id)}" data-fk="st-${ctx}-${esc(t.id)}" aria-label="「${esc(t.name)}」の進捗"${why}${disabled ? ' disabled' : ''}>${opts}</select>`;
  }

  // 1行のタスク（今日の作業・日別の作業）。mode: 'late'（何日遅れか）/ 'due'（締切まで）/ 'start'（開始まで）
  function taskLineHtml(t, ref, mode, ctx) {
    const s = parseYmd(t.startDate), e = parseYmd(t.endDate);
    const today = todayStart();
    const isRefToday = sameDay(ref, today);
    let leftText = '';
    if (mode === 'late') {
      leftText = `<span class="tl-left is-due">${dayDiff(today, e)}日遅れ</span>`;
    } else if (mode === 'start') {
      leftText = `<span class="tl-left">あと${dayDiff(s, ref)}日で開始</span>`;
    } else {
      const left = dayDiff(e, ref);
      if (left === 0) leftText = `<span class="tl-left is-due">${isRefToday ? '今日' : 'この日'}が締切</span>`;
      else if (left > 0) leftText = `<span class="tl-left">締切まであと${left}日</span>`;
    }
    const meta = [esc(t.member), esc(t.section), esc(formatRange(t.startDate, t.endDate)), leftText].filter(Boolean).join(' · ');
    const key = statusKey(t);
    return `
      <div class="tl-task">
        <div class="tl-main">
          <div class="tl-name">${taskNameHtml(t, ctx)}${taskTags(t, { noLate: mode === 'late' })}</div>
          <div class="tl-meta num">${meta}</div>
        </div>
        <div class="tl-status">
          <span class="swatch st-${key}" title="${STATUS_LABEL[key]}"></span>
          ${statusSelectHtml(t, ctx)}
        </div>
      </div>`;
  }
  function taskGroupHtml(title, list, ref, mode, ctx) {
    if (!list.length) return '';
    return `<div class="tl-group">
      <h2 class="tl-title${mode === 'late' ? ' is-late' : ''}">${title}<span class="n num">${list.length}件</span></h2>
      ${list.map(t => taskLineHtml(t, ref, mode, ctx)).join('')}
    </div>`;
  }

  // ==========================================
  // ⓪ 今日の作業
  // ==========================================
  function renderHome() {
    const today = todayStart();
    $('home-title').textContent = state.who === 'ALL' ? '今日の作業' : `${state.who} さんの今日の作業`;
    $('home-date').textContent = `${today.getMonth() + 1}月${today.getDate()}日（${WEEKDAYS[today.getDay()]}）`;

    let out = '';
    if (appData.skippedRows > 0) {
      out += `<p class="notice">開始日・終了日が読み取れない、または開始日が終了日より後のため表示していない行が ${Number(appData.skippedRows)} 件あります。スプレッドシートの「タスク一覧」で日付を確認してください。</p>`;
    }

    if (appData.tasks.length === 0) {
      out += `<div class="empty-box">
        <p style="font-weight: 600;">タスクがまだ登録されていません</p>
        <p>${isReadOnly() ? 'タスクが登録されると、ここに今日進める作業が表示されます。' : '最初のタスクを登録すると、ここに今日進める作業が表示されます。'}</p>
        ${isReadOnly() ? '' : `<a href="${esc(entryUrl())}" class="btn btn-primary">タスクを登録</a>`}
      </div>`;
      $('home-body').innerHTML = out;
      return;
    }

    const soonEnd = addDays(today, SOON_DAYS);
    const mineAll = whoTasks();
    const g = { late: [], due: [], soon: [], active: [], upcoming: [] };
    mineAll.forEach(t => {
      if (t.status === ST_DONE || t.status === ST_DEL) return;
      const s = parseYmd(t.startDate), e = parseYmd(t.endDate);
      if (!s || !e) return;
      if (e < today) g.late.push(t);
      else if (sameDay(e, today)) g.due.push(t);
      else if (e <= soonEnd) g.soon.push(t);
      else if (s <= today) g.active.push(t);
      else if (s <= soonEnd) g.upcoming.push(t);
    });
    g.late.sort(byEnd); g.due.sort(byStart); g.soon.sort(byEnd); g.active.sort(byEnd); g.upcoming.sort(byStart);
    const total = g.late.length + g.due.length + g.soon.length + g.active.length + g.upcoming.length;

    out += `<p class="home-summary num" aria-label="件数のまとめ">
      <span class="${g.late.length ? 'is-late' : ''}">遅延<b>${g.late.length}</b>件</span>
      <span>今日が締切<b>${g.due.length}</b>件</span>
      <span>${SOON_DAYS}日以内に締切<b>${g.soon.length}</b>件</span>
      <span>期間中<b>${g.active.length}</b>件</span>
      <span>${SOON_DAYS}日以内に開始<b>${g.upcoming.length}</b>件</span>
    </p>`;
    if (state.who === 'ALL' && !isReadOnly() && knownMembers().length > 0 && !state.whoTipDismissed) {
      out += `<div class="notice notice-row">
        <span>「表示する人」で自分の名前を選ぶと、次回からも自分の作業だけが表示されます。</span>
        <button type="button" class="notice-close" data-action="dismiss-who-tip" aria-label="この案内を閉じる">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>
        </button>
      </div>`;
    }

    if (total === 0) {
      const doneN = mineAll.filter(t => t.status === ST_DONE).length;
      out += `<div class="empty-box">
        <p style="font-weight: 600;">${state.who === 'ALL' ? '今日進める作業はありません' : `${esc(state.who)} さんが今日進める作業はありません`}</p>
        <p>遅延・期間中・${SOON_DAYS}日以内に始まる作業がないときに表示されます。${doneN ? `完了済みは ${doneN} 件です。` : ''}先の予定は「年間」「月別」で確認できます。</p>
      </div>`;
    } else {
      out += taskGroupHtml('遅延（締切を過ぎています）', g.late, today, 'late', 'home')
        + taskGroupHtml('今日が締切', g.due, today, 'due', 'home')
        + taskGroupHtml(`${SOON_DAYS}日以内に締切`, g.soon, today, 'due', 'home')
        + taskGroupHtml('期間中（締切は8日以上先）', g.active, today, 'due', 'home')
        + taskGroupHtml(`${SOON_DAYS}日以内に開始`, g.upcoming, today, 'start', 'home');
    }
    $('home-body').innerHTML = out;
  }

  // ==========================================
  // ガント共通描画（年間・月別で共用）
  // ==========================================
  function ganttTasks() {
    const list = whoTasks();
    return state.hideDone ? list.filter(t => t.status !== ST_DONE) : list;
  }

  // opts: { start, end（終了日を含む）, columns: [{ label, sub, days, weekend, today, selected, aria }],
  //         headAlign, todayLabel, emptyText, minColPx, minColPxMobile, periodKey, selectable, selectedDate }
  function renderTimelineGantt(container, opts) {
    const start = opts.start, end = opts.end, columns = opts.columns;
    const prevPeriod = container.dataset.period;
    const prevScroll = container.scrollLeft;
    const wasVisible = container.clientWidth > 0;
    const totalDays = dayDiff(end, start) + 1;
    const dayPct = d => (dayDiff(d, start) / totalDays) * 100;

    const rows = ganttTasks()
      .map(t => ({ t, s: parseYmd(t.startDate), e: parseYmd(t.endDate) }))
      .filter(x => x.s && x.e && x.s <= end && x.e >= start)
      .sort((a, b) => a.s - b.s || a.e - b.e);

    const today = todayStart();
    const showToday = today >= start && today <= end;
    const todayPct = showToday ? ((dayDiff(today, start) + 0.5) / totalDays) * 100 : 0;

    // 列の幅は日数に比例させる（年間なら 31:28:31…）
    const colTemplate = columns.map(c => c.days + 'fr').join(' ');

    // 縦線・土日の網掛け・今日の線は、全行にまたがる1枚の重ね合わせレイヤーで描く
    let acc = 0;
    let overlay = '';
    columns.forEach((c, i) => {
      const left = (acc / totalDays) * 100;
      const width = (c.days / totalDays) * 100;
      if (c.weekend) overlay += `<div class="g-shade" style="left:${left.toFixed(3)}%;width:${width.toFixed(3)}%"></div>`;
      if (i > 0) overlay += `<div class="g-vline" style="left:${left.toFixed(3)}%"></div>`;
      acc += c.days;
    });
    if (showToday) overlay += `<div class="g-today" style="left:${todayPct.toFixed(3)}%"></div>`;

    // 選んだ日（月別）の列に枠を付ける
    const sel = opts.selectedDate;
    if (sel && sel >= start && sel <= end) {
      overlay += `<div class="g-sel" style="left:${dayPct(sel).toFixed(3)}%;width:${(100 / totalDays).toFixed(3)}%"></div>`;
    }

    const headCells = columns.map((c, i) => {
      const cls = `g-col-head${opts.headAlign === 'center' ? ' is-center' : ''}${c.today ? ' is-today' : ''}${c.weekend ? ' is-weekend' : ''}`;
      const inner = `<span>${esc(c.label)}</span>${c.sub ? `<span class="g-col-sub">${esc(c.sub)}</span>` : ''}`;
      if (!opts.selectable) return `<div class="${cls}">${inner}</div>`;
      return `<button type="button" class="${cls} g-day${c.selected ? ' is-sel' : ''}" data-action="day" data-day="${i + 1}" data-fk="day-${i + 1}"
                      aria-pressed="${c.selected ? 'true' : 'false'}" aria-label="${esc(c.aria || '')}">${inner}</button>`;
    }).join('');

    let out = `<div class="gantt${opts.selectable ? ' is-selectable' : ''}" style="--cols:${columns.length}; --col-min:${Number(opts.minColPx)}px; --col-min-sp:${Number(opts.minColPxMobile)}px;">
      <div class="g-overlay" aria-hidden="true">${overlay}</div>
      <div class="g-row g-head">
        <div class="g-cell-name">タスク</div>
        <div class="g-cell-member"><span>担当</span></div>
        <div class="g-months num" style="grid-template-columns:${colTemplate}">
          ${headCells}
          ${showToday && opts.todayLabel ? `<div class="g-today-label num" style="left:${todayPct.toFixed(3)}%">今日 ${today.getMonth() + 1}/${today.getDate()}</div>` : ''}
        </div>
      </div>`;

    if (rows.length === 0) {
      out += `<div class="g-empty-wrap"><div class="g-empty">${esc(opts.emptyText)}</div></div>`;
    } else {
      rows.forEach((row, rowIndex) => {
        const t = row.t, s = row.s, e = row.e;
        const key = statusKey(t);
        const cs = s < start ? start : s;
        const ce = e > end ? end : e;
        const left = dayPct(cs);
        const width = Math.max(((dayDiff(ce, cs) + 1) / totalDays) * 100, 0.5);
        const cutClass = (s < start ? ' cut-start' : '') + (e > end ? ' cut-end' : '');
        const subParts = [t.section, formatRange(t.startDate, t.endDate)].filter(Boolean).map(esc).join(' · ');
        const label = `${t.name}（${STATUS_LABEL[key]}）${t.startDate} 〜 ${t.endDate}。押すと詳細を開きます`;
        const nameHtml = t.id
          ? `<button type="button" class="g-name-btn" data-action="task" data-id="${esc(t.id)}" data-fk="gn-${esc(opts.periodKey)}-${esc(t.id)}"><span class="g-name" title="${esc(t.name)}">${esc(t.name)}</span></button>`
          : `<span class="g-name" title="${esc(t.name)}">${esc(t.name)}</span>`;
        const barAttrs = `class="g-bar st-${key}${cutClass}" style="left:${left.toFixed(3)}%;width:${width.toFixed(3)}%" title="${esc(label)}"`;
        // バーはタスク名のボタンと同じ動きなので、スクリーンリーダーとキーボード移動先からは外す（マウス・タッチ用）
        const barHtml = t.id
          ? `<span ${barAttrs} data-action="task" data-id="${esc(t.id)}" aria-hidden="true"></span>`
          : `<span ${barAttrs}></span>`;

        out += `
          <div class="g-row${rowIndex % 2 ? ' is-even' : ''}">
            <div class="g-cell-name">
              <div class="g-title">${nameHtml}${taskTags(t)}</div>
              <div class="g-sub num">${subParts}<span class="g-sub-member"> · ${esc(t.member)}</span></div>
            </div>
            <div class="g-cell-member"><span title="${esc(t.member)}">${esc(t.member)}</span></div>
            <div class="g-timeline">${barHtml}</div>
          </div>`;
      });
    }

    out += '</div>';
    container.innerHTML = out;

    // 同じ年・月の描き直し（進捗更新など）なら横スクロール位置を保つ。
    // 年・月が変わったとき・初回は今日の位置へ移動する（非表示中ならタブを開いたときに移動）。
    container.dataset.period = opts.periodKey;
    if (prevPeriod === opts.periodKey && wasVisible) {
      container.scrollLeft = prevScroll;
    } else {
      container.dataset.needsTodayScroll = '1';
      scrollGanttToToday(container);
    }
  }

  // 今日の線（月別で日を選んでいればその列）が、固定されたタスク名の列の右側・左から3割あたりに来るように横スクロールする
  function scrollGanttToToday(container) {
    if (!container || container.clientWidth === 0) return; // 非表示中。表示したときにもう一度呼ぶ
    container.dataset.needsTodayScroll = '';
    const gantt = container.querySelector('.gantt');
    const todayLine = gantt && (gantt.querySelector('.g-sel') || gantt.querySelector('.g-today'));
    if (!todayLine || container.scrollWidth <= container.clientWidth) {
      container.scrollLeft = 0;
      return;
    }
    const overlay = gantt.querySelector('.g-overlay');
    const nameCell = gantt.querySelector('.g-cell-name');
    const x = overlay.offsetLeft + todayLine.offsetLeft;
    const nameW = nameCell ? nameCell.offsetWidth : 0;
    const visible = container.clientWidth - nameW;
    container.scrollLeft = Math.max(0, x - nameW - visible * 0.3);
  }

  function ganttEmptyText(periodText) {
    if (state.who !== 'ALL' || state.hideDone) return `${periodText}に、条件（表示する人・完了を隠す）に合うタスクはありません`;
    return `${periodText}のタスクはありません`;
  }

  // ==========================================
  // ① 年間ガントチャート
  // ==========================================
  function renderAnnualGantt() {
    $('annual-year-display').textContent = state.annualYear + '年';
    const container = $('annual-chart-container');
    if (appData.tasks.length === 0) {
      container.innerHTML = '<div class="g-empty">タスクがありません</div>';
      container.dataset.period = '';
      return;
    }
    const y = state.annualYear;
    const columns = Array.from({ length: 12 }, (_, i) => ({ label: (i + 1) + '月', days: new Date(y, i + 1, 0).getDate() }));
    renderTimelineGantt(container, {
      start: new Date(y, 0, 1), end: new Date(y, 11, 31), columns,
      headAlign: 'left', todayLabel: true, minColPx: 50, minColPxMobile: 44,
      periodKey: 'Y' + y, emptyText: ganttEmptyText(y + '年')
    });
  }

  function goToToday(view) {
    const now = new Date();
    if (view === 'annual') {
      state.annualYear = now.getFullYear();
      $('annual-chart-container').dataset.period = '';
      renderAnnualGantt();
    } else {
      state.monthlyYear = now.getFullYear();
      state.monthlyMonth = now.getMonth() + 1;
      state.selDate = todayStart();
      $('monthly-chart-container').dataset.period = '';
      renderMonthlyGantt();
    }
  }

  // ==========================================
  // ② 月別詳細日程表
  // ==========================================
  function setMonthPicker() {
    const yearEl = $('month-year'), monthEl = $('month-num');
    if (!yearEl || !monthEl) return;
    const minY = Math.max(2000, state.monthlyYear - 5);
    const maxY = Math.min(2100, state.monthlyYear + 5);
    let yOpts = '';
    for (let y = minY; y <= maxY; y++) {
      yOpts += `<option value="${y}"${y === state.monthlyYear ? ' selected' : ''}>${y}年</option>`;
    }
    yearEl.innerHTML = yOpts;
    if (monthEl.options.length !== 12) {
      monthEl.innerHTML = Array.from({ length: 12 }, (_, i) => `<option value="${i + 1}">${i + 1}月</option>`).join('');
    }
    monthEl.value = String(state.monthlyMonth);
  }

  function renderMonthlyGantt() {
    const container = $('monthly-chart-container');
    const y = state.monthlyYear, m = state.monthlyMonth;
    const daysInMonth = new Date(y, m, 0).getDate();
    const today = todayStart();
    setMonthPicker();

    // 選んでいる日が表示中の月に無ければ、今日（今月なら）か1日を選び直す
    const inMonth = d => d && d.getFullYear() === y && d.getMonth() + 1 === m;
    if (!inMonth(state.selDate)) state.selDate = inMonth(today) ? today : new Date(y, m - 1, 1);

    if (appData.tasks.length === 0) {
      container.innerHTML = '<div class="g-empty">タスクがありません</div>';
      container.dataset.period = '';
      renderDayPanel();
      return;
    }
    const columns = Array.from({ length: daysInMonth }, (_, i) => {
      const dt = new Date(y, m - 1, i + 1);
      const dow = dt.getDay();
      return {
        label: String(i + 1), sub: WEEKDAYS[dow], days: 1,
        weekend: dow === 0 || dow === 6,
        today: sameDay(dt, today),
        selected: sameDay(dt, state.selDate),
        aria: `${m}月${i + 1}日（${WEEKDAYS[dow]}）の作業を表示`
      };
    });
    renderTimelineGantt(container, {
      start: new Date(y, m - 1, 1), end: new Date(y, m - 1, daysInMonth), columns,
      headAlign: 'center', todayLabel: false, minColPx: 28, minColPxMobile: 36,
      periodKey: `M${y}-${m}`, emptyText: ganttEmptyText(`${y}年${m}月`),
      selectable: true, selectedDate: state.selDate
    });
    renderDayPanel();
  }

  function changeMonth(delta) {
    let m = state.monthlyMonth + delta, y = state.monthlyYear;
    if (m < 1) { m = 12; y -= 1; } else if (m > 12) { m = 1; y += 1; }
    state.monthlyMonth = m; state.monthlyYear = y;
    renderMonthlyGantt();
  }

  // 日付の見出しを押したとき
  function selectMonthlyDay(day, focus) {
    state.selDate = new Date(state.monthlyYear, state.monthlyMonth - 1, day);
    renderMonthlyGantt();
    const c = $('monthly-chart-container');
    const b = c.querySelector(`.g-day[data-day="${Number(day)}"]`);
    if (b) {
      if (focus) b.focus({ preventScroll: true });
      ensureDayVisible(c, b);
    }
  }

  // ‹ › で1日ずつ動かす（月をまたぐと前月・翌月に切り替える）。0 は今日へ。
  function stepMonthlyDay(n, focus) {
    if (n === 0) { goToToday('monthly'); return; }
    const d = addDays(state.selDate || todayStart(), n);
    if (d.getFullYear() !== state.monthlyYear || d.getMonth() + 1 !== state.monthlyMonth) {
      state.monthlyYear = d.getFullYear();
      state.monthlyMonth = d.getMonth() + 1;
      state.selDate = d;
      renderMonthlyGantt();
      if (focus) {
        const b = /** @type {HTMLElement | null} */ (document.querySelector(`#monthly-chart-container .g-day[data-day="${d.getDate()}"]`));
        if (b) b.focus({ preventScroll: true });
      }
      return;
    }
    selectMonthlyDay(d.getDate(), focus);
  }

  // 選んだ列が、固定されたタスク名の列に隠れたり画面外に出たりしないように横スクロールする
  function ensureDayVisible(container, btn) {
    const nameCell = container.querySelector('.g-cell-name');
    const nameW = nameCell ? nameCell.offsetWidth : 0;
    const r = btn.getBoundingClientRect();
    const s = container.getBoundingClientRect();
    if (r.left < s.left + nameW) container.scrollLeft -= (s.left + nameW - r.left) + 8;
    else if (r.right > s.right) container.scrollLeft += (r.right - s.right) + 8;
  }

  // ②' 月別：選んだ日の作業一覧
  function renderDayPanel() {
    const panel = $('day-panel');
    if (!panel || !state.selDate) return;
    const d = state.selDate;
    const today = todayStart();
    const isToday = sameDay(d, today);

    const mine = whoTasks();
    const inRange = mine.filter(t => {
      const s = parseYmd(t.startDate), e = parseYmd(t.endDate);
      return s && e && s <= d && e >= d;
    });
    const active = inRange.filter(t => t.status !== ST_DONE && t.status !== ST_DEL);
    const late = (isToday ? mine.filter(isLate) : []).sort(byEnd);
    const isOn = str => sameDay(parseYmd(str), d);
    const due = active.filter(t => isOn(t.endDate)).sort(byStart);
    const begin = active.filter(t => isOn(t.startDate) && !isOn(t.endDate)).sort(byEnd);
    const during = active.filter(t => !isOn(t.endDate) && !isOn(t.startDate)).sort(byEnd);
    const doneN = inRange.filter(t => t.status === ST_DONE).length;
    const delN = inRange.filter(t => t.status === ST_DEL).length;
    const total = late.length + due.length + during.length + begin.length;
    const extra = doneN || delN ? `（ほかに完了 ${doneN}件${delN ? `・削除依頼中 ${delN}件` : ''}）` : '';

    panel.innerHTML = `
      <section class="day-panel" aria-label="選んだ日の作業">
        <div class="dp-head">
          <h2 class="dp-title num">${d.getMonth() + 1}/${d.getDate()}（${WEEKDAYS[d.getDay()]}）の作業</h2>
          ${isToday ? '<span class="dp-today">今日</span>' : ''}
          <span class="dp-count num">${total}件${extra}</span>
          <span class="dp-steps">
            <button type="button" class="dp-step" data-action="day-step" data-step="-1" data-fk="dps--1" aria-label="前の日">‹</button>
            <button type="button" class="dp-step" data-action="day-step" data-step="0" data-fk="dps-0">今日</button>
            <button type="button" class="dp-step" data-action="day-step" data-step="1" data-fk="dps-1" aria-label="次の日">›</button>
          </span>
        </div>
        <p class="dp-hint">ガントの日付を押すと日が切り替わります。${state.who === 'ALL' ? '' : `${esc(state.who)} さんの作業だけを表示しています。`}</p>
        ${total
          ? taskGroupHtml('遅延（締切を過ぎています）', late, d, 'late', 'day')
            + taskGroupHtml('締切がこの日', due, d, 'due', 'day')
            + taskGroupHtml('期間中', during, d, 'due', 'day')
            + taskGroupHtml('この日に開始', begin, d, 'due', 'day')
          : `<div class="empty-box"><p>${state.who === 'ALL' ? 'この日に進める作業はありません。' : `${esc(state.who)} さんがこの日に進める作業はありません。`}</p></div>`}
      </section>`;
  }

  // ==========================================
  // タスク表の行（担当セクション・担当者モーダル共通）
  // ==========================================
  function taskRowHtml(t, showSection, ctx) {
    const key = statusKey(t);
    const subParts = [showSection ? t.section : '', t.category || '全般'].filter(Boolean).map(esc).join(' · ');
    const noteHtml = t.note ? `<div class="note truncate" title="${esc(t.note)}">${esc(t.note)}</div>` : '';
    const detailBtn = t.id
      ? `<button type="button" class="btn btn-ghost btn-sm" data-action="task" data-id="${esc(t.id)}" data-fk="dt-${ctx}-${esc(t.id)}" aria-label="「${esc(t.name)}」の${isReadOnly() ? '詳細' : '詳細・編集'}">
           詳細
           <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>
         </button>`
      : '';
    return `
      <tr>
        <td class="tc-name">
          <div class="line">${taskNameHtml(t, ctx)}${taskTags(t)}</div>
          <div class="sub">${subParts}</div>
          ${noteHtml}
        </td>
        <td class="tc-member">${esc(t.member)}</td>
        <td class="tc-dates num">
          <div>${esc(t.startDate)} 〜 ${esc(t.endDate)}</div>
          <div class="hours">${t.hours ? esc(t.hours) + 'h' : '工数未設定'}</div>
        </td>
        <td class="tc-status">
          <div class="wrap"><span class="swatch st-${key}" title="${STATUS_LABEL[key]}"></span>${statusSelectHtml(t, ctx)}</div>
        </td>
        <td class="tc-action">${detailBtn}</td>
      </tr>`;
  }

  function taskTableHtml(tasks, showSection, ctx) {
    return `
      <div class="scroll-x sec-tasks">
        <table class="task-table">
          <thead>
            <tr>
              <th scope="col">タスク</th>
              <th scope="col">担当</th>
              <th scope="col">期間・工数</th>
              <th scope="col">進捗</th>
              <th scope="col"><span class="sr-only">詳細</span></th>
            </tr>
          </thead>
          <tbody>${tasks.map(t => taskRowHtml(t, showSection, ctx)).join('')}</tbody>
        </table>
      </div>`;
  }

  // ==========================================
  // ③ 担当セクション進捗
  // ==========================================
  const UNLINKED_KEY = '__UNLINKED__';
  const secKey = (groupName, sectionName) => groupName + '__' + sectionName;

  function chevron(open) {
    return `<svg class="sec-chevron${open ? ' is-open' : ''}" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>`;
  }

  function expandAllSections(expand) {
    if (expand) {
      allGroupNames().forEach(g => (appData.groupSections[g] || []).forEach(sec => state.expanded.add(secKey(g, sec))));
      state.expanded.add(UNLINKED_KEY);
    } else {
      state.expanded.clear();
    }
    renderSectionsView();
  }

  function jumpToGroupSection(groupName, sectionName) {
    state.secFilter = groupName || 'ALL';
    const key = secKey(groupName, sectionName);
    if (sectionName) state.expanded.add(key);
    switchTab('sections');
    if (!sectionName) return;
    setTimeout(() => {
      const items = document.querySelectorAll('#sections-view-container .sec-item');
      for (let i = 0; i < items.length; i++) {
        if (items[i].getAttribute('data-key') === key) {
          items[i].scrollIntoView({ behavior: 'smooth', block: 'center' });
          items[i].classList.add('is-flash');
          const toggle = /** @type {HTMLElement | null} */ (items[i].querySelector('.sec-toggle'));
          if (toggle) toggle.focus({ preventScroll: true });
          setTimeout(() => items[i].classList.remove('is-flash'), 2000);
          break;
        }
      }
    }, 80);
  }

  function renderSectionsView() {
    dirtyTabs.sections = false;
    const filterContainer = $('section-group-filter');
    const viewContainer = $('sections-view-container');
    const groupNames = allGroupNames();

    if (groupNames.length === 0) {
      filterContainer.innerHTML = '';
      viewContainer.innerHTML = `
        <div class="sec-empty">
          <p>グループと担当セクションが設定されていません</p>
          <p>スプレッドシートの「グループマスタ」シートに、A列：グループ名、B列：メンバー、C列：担当セクション・部品を入力すると、ここに表示されます。</p>
        </div>`;
      return;
    }
    if (state.secFilter !== 'ALL' && groupNames.indexOf(state.secFilter) === -1) state.secFilter = 'ALL';

    // グループ絞り込み
    const chip = (value, label) => {
      const on = state.secFilter === value;
      return `<button type="button" class="chip${on ? ' is-on' : ''}" aria-pressed="${on ? 'true' : 'false'}" data-action="sec-filter" data-group="${esc(value)}" data-fk="sf-${esc(value)}">${esc(label)}</button>`;
    };
    filterContainer.innerHTML = chip('ALL', 'すべて') + sortGroupsByGrade(groupNames).map(g => chip(g, g)).join('');

    const allMasterSections = new Set();
    groupNames.forEach(g => (appData.groupSections[g] || []).forEach(s => allMasterSections.add(s)));
    const targetGroups = state.secFilter === 'ALL' ? sortGroupsByGrade(groupNames) : groupNames.filter(g => g === state.secFilter);

    let out = targetGroups.map(groupName => {
      const members = appData.groups[groupName] || [];
      const sections = appData.groupSections[groupName] || [];
      const groupTasks = [];
      let unregistered = 0;
      const secData = sections.map(sec => {
        const tasks = appData.tasks.filter(t => isLinkedToSection(t, sec));
        tasks.forEach(t => { if (groupTasks.indexOf(t) === -1) groupTasks.push(t); });
        if (tasks.length === 0) unregistered++;
        return { sec, tasks, sum: summarize(tasks) };
      });
      const gSum = summarize(groupTasks);

      const memberChips = members.length > 0
        ? members.map(m => `<button type="button" class="m-link" data-action="member" data-member="${esc(m)}" data-fk="sm-${esc(groupName)}-${esc(m)}">${esc(m)}</button>`).join('')
        : '<span class="muted-note">未設定</span>';

      let rowsHtml;
      if (sections.length === 0) {
        rowsHtml = `<div class="sec-note">「グループマスタ」シートのC列に、${esc(groupName)} が担当する部品・セクションを入力してください。</div>`;
      } else {
        rowsHtml = secData.map(x => {
          const sec = x.sec, tasks = x.tasks, sum = x.sum;
          const key = secKey(groupName, sec);
          const open = state.expanded.has(key);
          const url = entryUrl(groupName, sec);

          const activeN = sum.total - sum.del; // 削除依頼中を除いた件数
          let stateHtml;
          if (sum.total === 0) stateHtml = '<span class="tag-empty">タスク未登録</span>';
          else if (activeN === 0) stateHtml = '<span class="sec-state">削除依頼中</span>';
          else if (sum.done === activeN) stateHtml = '<span class="sec-state">完了</span>';
          else if (sum.done > 0 || sum.prog > 0 || sum.late > 0) stateHtml = '<span class="sec-state">進行中</span>';
          else stateHtml = '<span class="sec-state">未着手</span>';

          let body = '';
          if (open) {
            body = sum.total === 0
              ? `<div class="sec-note">
                   <span>「${esc(sec)}」のタスクはまだ登録されていません。</span>
                   ${isReadOnly() ? '' : `<a href="${esc(url)}" class="btn btn-outline">このセクションのタスクを登録</a>`}
                 </div>`
              : taskTableHtml(tasks, false, 'sec');
          }

          return `
            <div class="sec-item" data-key="${esc(key)}">
              <div class="sec-row">
                <button type="button" class="sec-toggle" aria-expanded="${open ? 'true' : 'false'}" data-action="sec-toggle" data-key="${esc(key)}" data-fk="sk-${esc(key)}">
                  ${chevron(open)}
                  <span class="sec-name">${esc(sec)}</span>
                  ${stateHtml}
                  ${sum.late > 0 ? `<span class="tag-late">遅延 ${sum.late}</span>` : ''}
                </button>
                <div class="sec-stats num">
                  <span class="sec-count">完了 ${sum.done}/${sum.total}${sum.hours > 0 ? ` · ${sum.hours}h` : ''}</span>
                  ${stackedBar(sum, 'sec-bar')}
                  <span class="sec-rate">${sum.total > 0 ? sum.rate + '%' : '—'}</span>
                  ${isReadOnly() ? '' : `<a href="${esc(url)}" class="btn btn-ghost sec-add" aria-label="「${esc(sec)}」にタスクを追加">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>
                    <span class="pc-only">追加</span>
                  </a>`}
                </div>
              </div>
              ${body}
            </div>`;
        }).join('');
      }

      return `
        <section class="sec-group">
          <div class="sec-group-head">
            <div class="sec-group-name">
              <h2 class="section-title">${esc(groupName)}</h2>
              <span class="sec-group-meta num">${sections.length}セクション · タスク${gSum.total}件</span>
              ${unregistered > 0 ? `<span class="tag-empty">タスク未登録 ${unregistered}</span>` : ''}
            </div>
            <div class="sec-group-progress num">${stackedBar(gSum, 'sec-bar')}<b>${gSum.rate}%</b></div>
          </div>
          <div class="chip-row sec-members"><span class="key">メンバー</span>${memberChips}</div>
          <div class="sec-list">${rowsHtml}</div>
        </section>`;
    }).join('');

    // グループマスタのどのセクションにも属さないタスク
    if (state.secFilter === 'ALL') {
      const sectionList = Array.from(allMasterSections);
      const unlinked = appData.tasks.filter(t => !sectionList.some(sec => isLinkedToSection(t, sec)));
      if (unlinked.length > 0) {
        const open = state.expanded.has(UNLINKED_KEY);
        out += `
          <section class="sec-group">
            <div class="sec-list">
              <div class="sec-item" data-key="${UNLINKED_KEY}">
                <div class="sec-row">
                  <button type="button" class="sec-toggle" aria-expanded="${open ? 'true' : 'false'}" data-action="sec-toggle" data-key="${UNLINKED_KEY}" data-fk="sk-${UNLINKED_KEY}">
                    ${chevron(open)}
                    <span class="sec-name">セクション未指定のタスク</span>
                    <span class="sec-state num">${unlinked.length}件</span>
                  </button>
                  <div class="sec-stats"><span class="sec-count">グループマスタの担当セクションに当てはまらないタスク</span></div>
                </div>
                ${open ? taskTableHtml(unlinked, true, 'sec') : ''}
              </div>
            </div>
          </section>`;
      }
    }

    viewContainer.innerHTML = out;
  }

  // ==========================================
  // ④ 担当者別
  // ==========================================
  function renderMembersView() {
    const groupBox = $('members-group-cards');
    const gridBox = $('members-grid-cards');
    const groupNames = allGroupNames();

    // 1. メンバー一覧（遅延の多い順）
    const allMembers = knownMembers();
    if (allMembers.length === 0) {
      $('members-count').textContent = '';
      gridBox.innerHTML = '<p class="m-empty">担当者データがありません。スプレッドシートの「担当者マスタ」シートのA列に名前を入力してください。</p>';
    } else {
      const rows = allMembers.map((m, index) => {
        const sum = summarize(appData.tasks.filter(t => isAssigned(t, m)));
        const groups = groupNames.filter(g => (appData.groups[g] || []).indexOf(m) !== -1);
        return { m, index, sum, groups };
      }).sort((a, b) => (b.sum.late - a.sum.late) || (a.index - b.index));

      gridBox.innerHTML = `
        <div class="m-row m-head" aria-hidden="true">
          <span class="m-name">名前</span>
          <span class="m-bar-head">内訳</span>
          <span class="m-rate">進捗</span>
          <span class="m-count">件数</span>
          <span class="m-hours">工数</span>
        </div>
        ${rows.map(r => {
          const m = r.m, sum = r.sum, groups = r.groups;
          return `
            <button type="button" class="m-row" data-action="member" data-member="${esc(m)}" data-fk="mr-${esc(m)}" data-search="${esc(searchKey([m].concat(groups).join(' ')))}"
                    aria-label="${esc(m)} さん。タスク${sum.total}件、進捗${sum.rate}%、遅延${sum.late}件。押すとタスク一覧を開きます">
              <span class="m-name">
                <span class="who">${esc(m)}</span>
                ${groups.length ? `<span class="grp">${esc(groups.join('・'))}</span>` : ''}
                ${sum.late > 0 ? `<span class="tag-late">遅延 ${sum.late}</span>` : ''}
              </span>
              ${stackedBar(sum)}
              <span class="m-rate">${sum.rate}%</span>
              <span class="m-count">${sum.total}</span>
              <span class="m-hours">${sum.hours}h</span>
            </button>`;
        }).join('')}
        <p id="members-empty" class="m-empty hidden"></p>`;
    }
    filterMemberRows();
    renderRecentMembers();

    // 2. グループ一覧（学年順。1グループ1行、1つおきに薄い背景）
    if (groupNames.length === 0) {
      groupBox.innerHTML = '<p class="m-empty">グループデータがありません</p>';
      return;
    }
    const sectionChevron = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="margin-left: 2px; color: var(--text-sub);" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>';
    groupBox.innerHTML = `
      <div class="g-list-head"><span>グループ</span><span>メンバー・担当セクション</span><span>進捗</span></div>
      <div class="g-list">${sortGroupsByGrade(groupNames).map(groupName => {
        const members = appData.groups[groupName] || [];
        const sections = appData.groupSections[groupName] || [];
        // 担当セクションに結びつくタスク（担当セクション画面の集計と同じ考え方。重複は1件として数える）
        const sum = summarize(appData.tasks.filter(t => sections.some(sec => isLinkedToSection(t, sec))));
        return `
          <div class="g-item">
            <div class="g-item-name">
              <span class="g-item-title">${esc(groupName)}</span>
              <span class="g-item-meta num">${members.length}名 · ${sections.length}セクション · タスク${sum.total}件</span>
              ${sum.late > 0 ? `<span class="tag-late">遅延 ${sum.late}</span>` : ''}
            </div>
            <div class="g-item-body">
              <div class="g-item-line">
                <span class="g-item-key">メンバー</span>
                <span class="g-item-vals">${members.length > 0
                  ? members.map(m => `<button type="button" class="m-link" data-action="member" data-member="${esc(m)}" data-fk="gm-${esc(groupName)}-${esc(m)}">${esc(m)}</button>`).join('')
                  : '<span class="muted-note">未設定</span>'}</span>
              </div>
              <div class="g-item-line">
                <span class="g-item-key">担当セクション</span>
                <span class="g-item-vals">${sections.length > 0
                  ? sections.map(sec => `<button type="button" class="chip" data-action="jump-section" data-group="${esc(groupName)}" data-section="${esc(sec)}">${esc(sec)}${sectionChevron}</button>`).join('')
                  : '<span class="muted-note">未設定（グループマスタのC列に入力）</span>'}</span>
              </div>
            </div>
            <div class="g-item-prog num">${sum.total > 0
              ? `${stackedBar(sum)}<span class="g-item-rate">${sum.rate}%</span>`
              : '<span class="muted-note">タスクなし</span>'}</div>
          </div>`;
      }).join('')}</div>`;
  }

  // ===== 担当者検索 =====
  function filterMemberRows() {
    const input = $('member-search');
    const q = searchKey(input ? input.value : '');
    const rows = document.querySelectorAll('#members-grid-cards button.m-row');
    let shown = 0;
    rows.forEach(row => {
      const hit = !q || (row.getAttribute('data-search') || '').indexOf(q) !== -1;
      row.classList.toggle('hidden', !hit);
      if (hit) shown++;
    });
    const empty = $('members-empty');
    if (empty) {
      empty.classList.toggle('hidden', shown > 0);
      // 名前は漢字で登録されているため、よみがなでは見つからない
      empty.textContent = /^[ぁ-ゖー]+$/.test(q)
        ? '該当する担当者がいません。名前は漢字で登録されているので、漢字に変換して検索してください（例：小鳥遊）'
        : '該当する担当者がいません';
    }
    if (rows.length) $('members-count').textContent = q ? `${shown} / ${rows.length}名` : `${rows.length}名`;
  }

  // 最近開いた担当者（この端末のブラウザにだけ保存）
  function loadRecentMembers() {
    try {
      const list = JSON.parse(store.get(PREF_KEYS.recentMembers, '[]'));
      return Array.isArray(list) ? list.filter(x => typeof x === 'string').slice(0, 3) : [];
    } catch (e) { return []; }
  }
  function rememberRecentMember(name) {
    const list = [name].concat(loadRecentMembers().filter(x => x !== name)).slice(0, 3);
    store.set(PREF_KEYS.recentMembers, JSON.stringify(list));
    renderRecentMembers();
  }
  function renderRecentMembers() {
    const box = $('member-recent');
    if (!box) return;
    const known = knownMembers();
    const list = loadRecentMembers().filter(m => known.indexOf(m) !== -1);
    box.innerHTML = list.length
      ? '<span>最近見た人</span>' + list.map(m => `<button type="button" class="chip" data-action="member" data-member="${esc(m)}" data-fk="rc-${esc(m)}">${esc(m)}</button>`).join('')
      : '';
  }

  // ==========================================
  // ⑤ 空きコマ（時間割）
  // ==========================================
  const TT_ICON_Y = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><circle cx="12" cy="12" r="7.5"/></svg>';
  const TT_ICON_M = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round" aria-hidden="true"><path d="M12 5L20 19H4z"/></svg>';
  const TT_ICON_N = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
  const TT_VALUE_LABEL = { Y: '空き', M: '調整可', N: '不可', '': '未入力' };
  /** @param {TimetableValue} v */
  const ttIcon = v => (v === 'Y' ? TT_ICON_Y : v === 'M' ? TT_ICON_M : v === 'N' ? TT_ICON_N : '<span aria-hidden="true">—</span>');

  /** @param {{ background?: boolean, userRefresh?: boolean }} [opts] */
  function fetchTimetable(opts) {
    opts = opts || {};
    const tt = state.tt;
    if (tt.busy && !opts.userRefresh) return;
    const reqSeq = ++tt.seq;
    tt.busy = true;
    tt.error = '';
    if (!opts.background && !tt.loaded && state.tab === 'timetable') renderTimetable();

    api('getTimetable', []).then(/** @param {GetTimetableResult} res */ res => {
      if (reqSeq !== tt.seq) return; // 古い応答・保存開始前の裏取得は破棄
      tt.busy = false;
      if (res && res.success && res.data) {
        applyTimetableData(res.data);
      } else {
        const msg = (res && res.error) || '空きコマを読み込めませんでした';
        if (!tt.loaded) {
          tt.error = msg;
          if (state.tab === 'timetable') renderTimetable();
        } else if (opts.userRefresh) {
          showToast('空きコマを更新できませんでした: ' + msg, { error: true });
        }
      }
    }, err => {
      if (reqSeq !== tt.seq) return;
      tt.busy = false;
      const msg = errText(err);
      if (!tt.loaded) {
        tt.error = '通信エラー: ' + msg;
        if (state.tab === 'timetable') renderTimetable();
      } else if (opts.userRefresh) {
        showToast('空きコマを更新できませんでした: ' + msg, { error: true });
      }
    });
  }

  /** @param {TimetableData} data */
  function applyTimetableData(data) {
    const tt = state.tt;
    tt.data = data;
    tt.loaded = true;
    tt.stale = false;
    tt.error = '';
    tt.fetchedAt = Date.now();
    if (tt.group !== 'ALL' && !Object.prototype.hasOwnProperty.call(data.groups || {}, tt.group)) {
      tt.group = 'ALL';
    }
    const memberSet = new Set(data.members || []);
    tt.selectedMembers = tt.selectedMembers.filter(m => memberSet.has(m));
    if (tt.selectedSlot && !(data.slots || []).some(s => s.key === tt.selectedSlot)) {
      tt.selectedSlot = '';
    }
    // 閲覧専用や編集不可に切り替わったら編集モーダルを閉じる（編集中下書き自体は通常更新では壊さない）
    if ((!data.canEdit || data.readOnly) && isModalOpen('timetable-modal')) {
      tt.draft = null;
      tt.baseCells = null;
      closeModal('timetable-modal');
    }
    if (state.tab === 'timetable') keepFocus(renderTimetable);
  }

  function renderTimetable() {
    const box = $('timetable-body');
    if (!box) return;
    const tt = state.tt;

    if (tt.error && !tt.data) {
      box.innerHTML = `
        <div class="tt-err-box" role="alert">
          <p>${esc(tt.error)}</p>
          <button type="button" class="btn btn-primary" data-action="tt-retry">もう一度読み込む</button>
        </div>`;
      return;
    }
    if (!tt.data) {
      box.innerHTML = '<div class="loading" role="status"><div class="spinner" aria-hidden="true"></div><p>空きコマを読み込んでいます…</p></div>';
      return;
    }

    const data = tt.data;
    const slots = data.slots || [];
    const members = data.members || [];
    const targetMembers = resolveTargetMembers(data, tt.group, tt.selectedMembers);
    const groupNames = sortGroupsByGrade(Object.keys(data.groups || {}).filter(g => (data.groups[g] || []).length > 0));

    // 1. 自分の状態バー（閲覧専用には出さない。同姓部員重複など編集不可理由がある場合は案内を出す）
    let myBarHtml = '';
    if (!data.readOnly) {
      if (data.canEdit && data.me) {
        const myRow = Object.prototype.hasOwnProperty.call(data.rows, data.me) ? data.rows[data.me] : null;
        const registered = isRegisteredRow(myRow, slots);
        const age = registered ? formatUpdatedAge(myRow && myRow.updatedAt) : null;
        const statusText = registered
          ? `最終更新 ${esc(age.text)}${age.stale ? ' <span class="tt-badge-stale">古い</span>' : ''}`
          : '未登録';
        myBarHtml = `
          <div class="tt-my-bar">
            <div class="tt-my-info">
              <span><b>${esc(data.me)}</b> さん：${statusText}</span>
            </div>
            <div class="tt-my-actions">
              ${registered ? `<button type="button" id="tt-touch-btn" class="btn btn-outline btn-sm" data-action="tt-touch" data-fk="tt-touch"${tt.touching ? ' disabled' : ''}>${tt.touching ? '更新中…' : '変更なし・確認済み'}</button>` : ''}
              <button type="button" class="btn btn-primary btn-sm" data-action="tt-edit" data-fk="tt-edit">${registered ? '自分の空きコマを編集' : '自分の空きコマを登録'}</button>
            </div>
          </div>`;
      } else if (data.editDisabledReason) {
        myBarHtml = `<p class="notice">${esc(data.editDisabledReason)}</p>`;
      }
    }

    // 2. 絞り込みコントロール（グループ＋個別メンバーの和集合＋△含めるチェック）
    const groupChipsHtml = [
      `<button type="button" class="chip${tt.group === 'ALL' ? ' is-on' : ''}" data-action="tt-group" data-group="ALL" data-fk="ttg-ALL">全員（${members.length}名）</button>`
    ].concat(groupNames.map(g =>
      `<button type="button" class="chip${tt.group === g ? ' is-on' : ''}" data-action="tt-group" data-group="${esc(g)}" data-fk="ttg-${esc(g)}">${esc(g)}（${(data.groups[g] || []).length}名）</button>`
    )).join('');

    const memberPickerHtml = members.length > 0 ? `
      <details class="tt-member-picker"${tt.selectedMembers.length > 0 ? ' open' : ''}>
        <summary>
          <span>個別メンバーを追加して絞り込む${tt.selectedMembers.length > 0 ? `（${tt.selectedMembers.length}名選択中）` : ''}</span>
          ${tt.selectedMembers.length > 0 ? '<span style="font-size:12px;color:var(--text-sub);">グループと合わせた全員を集計</span>' : ''}
        </summary>
        <div class="tt-member-chips">
          ${members.map(m => {
            const on = tt.selectedMembers.indexOf(m) !== -1;
            return `<button type="button" class="chip${on ? ' is-on' : ''}" aria-pressed="${on ? 'true' : 'false'}" data-action="tt-pick-member" data-member="${esc(m)}" data-fk="ttm-${esc(m)}">${esc(m)}</button>`;
          }).join('')}
          ${tt.selectedMembers.length > 0 ? '<button type="button" class="btn btn-ghost btn-sm" data-action="tt-clear-members" data-fk="ttm-clear">個別選択を解除</button>' : ''}
        </div>
      </details>` : '';

    // 3. おすすめ候補コマ（上位5件）
    const cands = rankCandidateSlots(data, targetMembers, tt.includeMaybe, 5);
    const candsHtml = targetMembers.length > 0 ? `
      <div class="tt-cands">
        <div class="tt-cands-head">
          <span class="tt-cands-title">おすすめ候補コマ（対象 ${targetMembers.length}名）</span>
          <span class="tt-cands-sub">押すとメンバー内訳を表示します</span>
        </div>
        ${cands.length > 0
          ? `<div class="tt-cand-list">${cands.map(c => {
              const sel = tt.selectedSlot === c.slot.key;
              const missText = c.missing.length === 0
                ? '全員空き'
                : (c.missing.length <= 2 ? `欠：${c.missing.join('・')}` : `欠：${c.missing[0]} ほか${c.missing.length - 1}名`);
              return `<button type="button" class="tt-cand-btn num${c.agg.allFree ? ' is-all' : ''}${sel ? ' is-sel' : ''}" data-action="tt-slot" data-slot="${esc(c.slot.key)}" data-fk="ttc-${esc(c.slot.key)}" aria-pressed="${sel ? 'true' : 'false'}">
                <b>${esc(c.slot.label)}</b>
                <span>${c.agg.avail}/${c.agg.total}</span>
                <span class="tt-cand-miss">（${esc(missText)}）</span>
              </button>`;
            }).join('')}</div>`
          : '<p class="tt-cands-sub">まだ「空き」と登録されているコマがありません。</p>'}
      </div>` : '';

    // 4. 集計テーブル（平日5列×6行＋土日2列×2行）
    const slotByKey = {};
    slots.forEach(s => { slotByKey[s.key] = s; });
    const renderCellBtn = slot => {
      if (!slot) return '';
      const agg = aggregateSlot(data, slot.key, targetMembers, tt.includeMaybe);
      const sel = tt.selectedSlot === slot.key;
      const aria = `${slot.day}曜 ${slot.period}：空き${agg.free.length}人、調整可${agg.maybe.length}人、不可${agg.busy.length}人、不明${agg.unknown.length}人（全${agg.total}人中）`;
      let subHtml = '';
      if (agg.allFree) {
        subHtml = '<span class="tt-cell-all-badge">全員</span>';
      } else if (agg.maybe.length > 0) {
        subHtml = `<span class="tt-cell-sub">${tt.includeMaybe ? '内△' : '△'}${agg.maybe.length}</span>`;
      }
      return `<button type="button" class="tt-cell tt-lv-${agg.level} num${sel ? ' is-sel' : ''}" data-action="tt-slot" data-slot="${esc(slot.key)}" data-fk="tts-${esc(slot.key)}" aria-pressed="${sel ? 'true' : 'false'}" aria-label="${esc(aria)}">
        <span class="tt-cell-main">${agg.avail}<span class="tt-cell-den">/${agg.total}</span></span>
        ${subHtml}
      </button>`;
    };

    const wdSlots = slots.filter(s => s.group === 'weekday');
    const wdDays = Array.from(new Set(wdSlots.map(s => s.day)));
    const wdPeriods = Array.from(new Set(wdSlots.map(s => s.period)));
    const wdMap = {};
    wdSlots.forEach(s => { wdMap[s.day + '|' + s.period] = s; });

    const wkSlots = slots.filter(s => s.group === 'weekend');
    const wkDays = Array.from(new Set(wkSlots.map(s => s.day)));
    const wkPeriods = Array.from(new Set(wkSlots.map(s => s.period)));
    const wkMap = {};
    wkSlots.forEach(s => { wkMap[s.day + '|' + s.period] = s; });

    const weekdayTableHtml = `
      <div>
        <div class="tt-grid-caption">平日（月〜金）</div>
        <table class="tt-table">
          <thead>
            <tr><th scope="col"><span class="sr-only">時限</span></th>${wdDays.map(d => `<th scope="col">${esc(d)}</th>`).join('')}</tr>
          </thead>
          <tbody>
            ${wdPeriods.map(p => `<tr><th scope="row">${esc(p)}</th>${wdDays.map(d => `<td>${renderCellBtn(wdMap[d + '|' + p])}</td>`).join('')}</tr>`).join('')}
          </tbody>
        </table>
      </div>`;

    const weekendTableHtml = `
      <div>
        <div class="tt-grid-caption">土日（大枠）</div>
        <table class="tt-table tt-table-wknd">
          <thead>
            <tr><th scope="col"><span class="sr-only">時間帯</span></th>${wkDays.map(d => `<th scope="col">${esc(d)}</th>`).join('')}</tr>
          </thead>
          <tbody>
            ${wkPeriods.map(p => `<tr><th scope="row">${esc(p)}</th>${wkDays.map(d => `<td>${renderCellBtn(wkMap[d + '|' + p])}</td>`).join('')}</tr>`).join('')}
          </tbody>
        </table>
      </div>`;

    // 5. 選択コマの詳細パネル（aria-live="polite"）
    let detailHtml = '<p class="tt-detail-names is-empty">上のコマを押すと、空き・調整可・不可・不明のメンバー一覧が表示されます。</p>';
    if (tt.selectedSlot && own_(slotByKey, tt.selectedSlot)) {
      const slot = slotByKey[tt.selectedSlot];
      const agg = aggregateSlot(data, slot.key, targetMembers, tt.includeMaybe);
      const groupBlock = (icon, title, list) => `
        <div class="tt-detail-group">
          <h3>${icon}<span>${esc(title)}（${list.length}名）</span></h3>
          <div class="tt-detail-names${list.length ? '' : ' is-empty'}">${list.length ? esc(list.join('、')) : 'なし'}</div>
        </div>`;
      detailHtml = `
        <div class="tt-detail-head">
          <div class="tt-detail-title">${esc(slot.day)}曜 ${esc(slot.period)}${agg.allFree ? ' <span class="dp-today">全員空き</span>' : ''}</div>
          <span class="num" style="font-size:13px;color:var(--text-sub);">対象 ${agg.total}名中 ${agg.avail}名空き${tt.includeMaybe ? '（調整可を含む）' : ''}</span>
        </div>
        <div class="tt-detail-groups">
          ${groupBlock(TT_ICON_Y, '空き', agg.free)}
          ${groupBlock(TT_ICON_M, '調整可', agg.maybe)}
          ${groupBlock(TT_ICON_N, '不可', agg.busy)}
          ${groupBlock('<span aria-hidden="true">—</span>', '不明（未入力・未登録）', agg.unknown)}
        </div>`;
    }

    // 6. 登録状況・最終更新日（<details> 折りたたみ）
    const regStatus = members.map(m => {
      const row = Object.prototype.hasOwnProperty.call(data.rows, m) ? data.rows[m] : null;
      const reg = isRegisteredRow(row, slots);
      const age = reg ? formatUpdatedAge(row && row.updatedAt) : null;
      return { name: m, reg, age };
    });
    const unregisteredCount = regStatus.filter(x => !x.reg).length;
    const registeredCount = members.length - unregisteredCount;

    const statusDetailsHtml = `
      <details class="tt-status-box">
        <summary>登録状況・最終更新日（登録済 ${registeredCount}/${members.length}名${unregisteredCount > 0 ? `・未登録 ${unregisteredCount}名` : ''}）</summary>
        <div class="tt-status-list num">
          ${regStatus.map(x => `
            <div class="tt-status-row">
              <span>${esc(x.name)}</span>
              <span>${x.reg ? `${esc(x.age.text)}${x.age.stale ? ' <span class="tt-badge-stale">古い</span>' : ''}` : '<span style="color:var(--text-sub);">未登録</span>'}</span>
            </div>`).join('')}
        </div>
      </details>`;

    box.innerHTML = `
      ${myBarHtml}
      <div class="tt-controls">
        <div class="tt-filter-row">
          <div class="chip-row"><span class="key">対象</span>${groupChipsHtml}</div>
          <label class="check"><input type="checkbox" data-change="tt-include-maybe" data-fk="tt-inc-maybe"${tt.includeMaybe ? ' checked' : ''}>△ 調整可も空きに含める</label>
        </div>
        ${memberPickerHtml}
      </div>
      ${targetMembers.length === 0
        ? '<div class="empty-box"><p style="font-weight:600;">対象メンバーがいません</p><p>担当者マスタに一般メンバーが登録されるとここに集計が表示されます。</p></div>'
        : `
          ${candsHtml}
          <div class="tt-grids">${weekdayTableHtml}${weekendTableHtml}</div>
          <div class="tt-legend">
            <span><span class="tt-legend-sw" style="background:#FFFFFF;"></span>0人</span>
            <span><span class="tt-legend-sw" style="background:#F0F5FF;"></span>少なめ</span>
            <span><span class="tt-legend-sw" style="background:#D7E6FF;"></span>約半分</span>
            <span><span class="tt-legend-sw" style="background:#A8C7FA;"></span>多め</span>
            <span><span class="tt-legend-sw" style="background:#1E56C5;border-color:var(--text);"></span>全員空き</span>
            <span>◯ 空き ／ △ 一部・調整可 ／ × 不可</span>
          </div>
          <div id="tt-detail-panel" class="tt-detail" aria-live="polite">${detailHtml}</div>
          ${statusDetailsHtml}
          <p class="tt-footnote">通常の週の目安です（試験・行事などは含みません）。更新日は本人が最後に保存した日です。</p>
        `}`;
  }

  function own_(obj, key) { return Object.prototype.hasOwnProperty.call(obj, key); }

  function isTimetableDirty() {
    const tt = state.tt;
    if (!tt.draft || !tt.baseCells || !tt.data) return false;
    return computeDiff(tt.baseCells, tt.draft, tt.data.slots || []).count > 0;
  }

  function hideTtClearBar() {
    const bar = $('tt-clear-bar');
    if (bar) bar.classList.add('hidden');
  }

  function openTimetableModal() {
    const tt = state.tt;
    if (!tt.data || tt.data.readOnly || !tt.data.canEdit || !tt.data.me) return;
    const myRow = own_(tt.data.rows, tt.data.me) ? tt.data.rows[tt.data.me] : null;
    /** @type {Record<string, TimetableValue>} */
    const base = {};
    /** @type {Record<string, TimetableValue>} */
    const draft = {};
    (tt.data.slots || []).forEach(s => {
      const v = (myRow && myRow.cells && myRow.cells[s.key]) || '';
      base[s.key] = v;
      draft[s.key] = v;
    });
    tt.baseCells = base;
    tt.draft = draft;
    tt.brush = 'Y';
    hideDiscardBar('timetable-modal');
    hideTtClearBar();
    $('timetable-modal-title').textContent = `${tt.data.me} さんの空きコマ`;
    renderTimetableModal();
    openModal('timetable-modal');
  }

  function renderTimetableModal() {
    const tt = state.tt;
    if (!tt.data || !tt.draft || !tt.baseCells) return;
    const slots = tt.data.slots || [];
    const diff = computeDiff(tt.baseCells, tt.draft, slots);

    const brushOpt = (val, label, icon) => `
      <label class="tt-brush-opt">
        <input type="radio" name="tt-brush" value="${val}" data-change="tt-brush" data-fk="ttb-${val || 'clear'}"${tt.brush === val ? ' checked' : ''}>
        ${icon}<span>${label}</span>
      </label>`;

    const renderEditBtn = slot => {
      if (!slot) return '';
      const val = tt.draft[slot.key] || '';
      const changed = val !== (tt.baseCells[slot.key] || '');
      const nextLabel = TT_VALUE_LABEL[tt.brush] || '未入力';
      const aria = `${slot.day}曜 ${slot.period}：現在 ${TT_VALUE_LABEL[val] || '未入力'}。押すと ${nextLabel} に変更`;
      return `<button type="button" class="tt-ed-cell${val ? ' is-' + val : ''}${changed ? ' is-changed' : ''}" data-action="tt-paint-cell" data-slot="${esc(slot.key)}" data-fk="tte-${esc(slot.key)}" aria-label="${esc(aria)}">${ttIcon(val)}</button>`;
    };

    const wdSlots = slots.filter(s => s.group === 'weekday');
    const wdDays = Array.from(new Set(wdSlots.map(s => s.day)));
    const wdPeriods = Array.from(new Set(wdSlots.map(s => s.period)));
    const wdMap = {};
    wdSlots.forEach(s => { wdMap[s.day + '|' + s.period] = s; });

    const wkSlots = slots.filter(s => s.group === 'weekend');
    const wkDays = Array.from(new Set(wkSlots.map(s => s.day)));
    const wkPeriods = Array.from(new Set(wkSlots.map(s => s.period)));
    const wkMap = {};
    wkSlots.forEach(s => { wkMap[s.day + '|' + s.period] = s; });

    $('timetable-modal-body').innerHTML = `
      <p class="tt-ed-notice">入力内容は部員全員と顧問・FA（閲覧専用）が見られます。授業名は書かず、空き・調整可・不可だけを選んでください。</p>
      <fieldset class="tt-brush-bar">
        <legend>塗る状態を選ぶ</legend>
        ${brushOpt('Y', '空き', TT_ICON_Y)}
        ${brushOpt('M', '調整可', TT_ICON_M)}
        ${brushOpt('N', '不可', TT_ICON_N)}
        ${brushOpt('', 'クリア', '<span aria-hidden="true">—</span>')}
      </fieldset>
      <div class="tt-ed-tools">
        <button type="button" class="btn btn-outline btn-sm" data-action="tt-fill-busy" data-fk="tt-fill-busy">未入力をすべて「不可」で埋める</button>
        <button type="button" class="btn btn-ghost btn-danger-text btn-sm" data-action="tt-clear-ask" data-fk="tt-clear-ask">すべてクリア</button>
      </div>
      <p class="tt-ed-hint">曜日や時限の見出しを押すと、その列・行をまとめて選択中の状態に塗れます。</p>
      <div class="tt-grids" style="margin-top:8px;">
        <div>
          <div class="tt-grid-caption">平日（月〜金）</div>
          <table class="tt-table">
            <thead>
              <tr>
                <th scope="col"><span class="sr-only">時限</span></th>
                ${wdDays.map(d => `<th scope="col"><button type="button" class="tt-ed-hdr-btn" data-action="tt-paint-group" data-kind="day" data-group="weekday" data-val="${esc(d)}" data-fk="ttcol-${esc(d)}" aria-label="${esc(d)}曜をまとめて塗る">${esc(d)}</button></th>`).join('')}
              </tr>
            </thead>
            <tbody>
              ${wdPeriods.map(p => `<tr>
                <th scope="row"><button type="button" class="tt-ed-hdr-btn" data-action="tt-paint-group" data-kind="period" data-group="weekday" data-val="${esc(p)}" data-fk="ttrow-${esc(p)}" aria-label="${esc(p)}をまとめて塗る">${esc(p)}</button></th>
                ${wdDays.map(d => `<td>${renderEditBtn(wdMap[d + '|' + p])}</td>`).join('')}
              </tr>`).join('')}
            </tbody>
          </table>
        </div>
        <div>
          <div class="tt-grid-caption">土日（大枠）</div>
          <table class="tt-table tt-table-wknd">
            <thead>
              <tr>
                <th scope="col"><span class="sr-only">時間帯</span></th>
                ${wkDays.map(d => `<th scope="col"><button type="button" class="tt-ed-hdr-btn" data-action="tt-paint-group" data-kind="day" data-group="weekend" data-val="${esc(d)}" data-fk="ttcol-${esc(d)}" aria-label="${esc(d)}曜をまとめて塗る">${esc(d)}</button></th>`).join('')}
              </tr>
            </thead>
            <tbody>
              ${wkPeriods.map(p => `<tr>
                <th scope="row"><button type="button" class="tt-ed-hdr-btn" data-action="tt-paint-group" data-kind="period" data-group="weekend" data-val="${esc(p)}" data-fk="ttrow-wk-${esc(p)}" aria-label="土日の${esc(p)}をまとめて塗る">${esc(p)}</button></th>
                ${wkDays.map(d => `<td>${renderEditBtn(wkMap[d + '|' + p])}</td>`).join('')}
              </tr>`).join('')}
            </tbody>
          </table>
        </div>
      </div>`;

    $('timetable-modal-foot').innerHTML = `
      <span class="tt-ed-count num">${diff.count > 0 ? `未保存の変更：${diff.count}マス` : '変更なし'}</span>
      <button type="button" class="btn btn-outline" data-action="close-modal" data-modal="timetable-modal" data-fk="tt-cancel"${tt.saving ? ' disabled' : ''}>キャンセル</button>
      <button type="button" id="tt-save-btn" class="btn btn-primary" data-action="tt-save" data-fk="tt-save"${diff.count === 0 || tt.saving ? ' disabled' : ''}>${tt.saving ? '保存しています…' : '保存する'}</button>`;
  }

  function saveTimetableDraft() {
    const tt = state.tt;
    if (tt.saving || !tt.draft || !tt.baseCells || !tt.data) return;
    const diff = computeDiff(tt.baseCells, tt.draft, tt.data.slots || []);
    if (diff.count === 0) return;

    hideDiscardBar('timetable-modal');
    hideTtClearBar();
    tt.saving = true;
    ++tt.seq; // 保存開始前に走っていた裏の再取得応答を無効化する
    renderTimetableModal();

    api('saveTimetable', [{ changes: diff.changes }]).then(/** @param {SaveTimetableResult} res */ res => {
      tt.saving = false;
      if (res && res.success) {
        tt.draft = null;
        tt.baseCells = null;
        if (res.data) applyTimetableData(res.data);
        closeModal('timetable-modal');
        showToast('空きコマを保存しました');
      } else {
        renderTimetableModal();
        showToast('保存できませんでした: ' + ((res && res.error) || '不明なエラー'), { error: true });
      }
    }, err => {
      tt.saving = false;
      if (err && err.code === 'forbidden') {
        tt.draft = null;
        tt.baseCells = null;
        closeModal('timetable-modal');
        handleForbiddenError(err);
        fetchTimetable({ background: true });
        return;
      }
      renderTimetableModal();
      showToast('通信エラーのため保存できませんでした（下書きは残っています）: ' + errText(err), { error: true });
    });
  }

  function touchTimetable() {
    const tt = state.tt;
    if (tt.touching || tt.saving || !tt.data || !tt.data.canEdit) return;
    tt.touching = true;
    ++tt.seq;
    renderTimetable();
    api('saveTimetable', [{ touchOnly: true }]).then(/** @param {SaveTimetableResult} res */ res => {
      tt.touching = false;
      if (res && res.success) {
        if (res.data) applyTimetableData(res.data);
        showToast('更新日を最新にしました');
      } else {
        renderTimetable();
        showToast('更新できませんでした: ' + ((res && res.error) || '不明なエラー'), { error: true });
      }
    }, err => {
      tt.touching = false;
      if (err && err.code === 'forbidden') {
        handleForbiddenError(err);
        fetchTimetable({ background: true });
        return;
      }
      renderTimetable();
      showToast('通信エラー: ' + errText(err), { error: true });
    });
  }

  // ==========================================
  // 担当者のタスク一覧（モーダル）
  // ==========================================
  function openMember(name) {
    if (!name) return;
    state.member = name;
    rememberRecentMember(name);
    refreshMemberModal();
    openModal('member-modal');
  }

  function refreshMemberModal() {
    if (!state.member) return;
    $('modal-member-name').textContent = state.member + ' さんの担当タスク';
    const tasks = appData.tasks.filter(t => isAssigned(t, state.member));
    const sum = summarize(tasks);

    $('modal-summary-bar').innerHTML = `
      <span>タスク <b>${sum.total}</b>件</span>
      <span>予定工数 <b>${sum.hours}</b>h</span>
      <span>進捗率 <b>${sum.rate}</b>%</span>
      <span class="parts">
        <span><span class="swatch st-done"></span>完了 ${sum.done}</span>
        <span><span class="swatch st-prog"></span>進行中 ${sum.prog}</span>
        <span><span class="swatch st-late"></span>遅延 ${sum.late}</span>
        <span><span class="swatch st-todo"></span>未着手 ${sum.todo}</span>
        ${sum.del ? `<span><span class="swatch st-del"></span>削除依頼中 ${sum.del}</span>` : ''}
      </span>`;

    const tbody = $('modal-task-rows');
    if (tasks.length === 0) {
      tbody.innerHTML = '<tr><td colspan="5" class="tc-empty">担当タスクがありません</td></tr>';
      return;
    }
    // 遅延 → 進行中 → 未着手 → 完了 の順で、やるべきものを上に
    const order = { late: 0, prog: 1, todo: 2, del: 3, done: 4 };
    const sorted = tasks.slice().sort((a, b) =>
      (order[statusKey(a)] - order[statusKey(b)]) || String(a.endDate).localeCompare(String(b.endDate)));
    tbody.innerHTML = sorted.map(t => taskRowHtml(t, true, 'mm')).join('');
  }

  // ==========================================
  // タスクの詳細・編集・削除申請（モーダル）
  // ==========================================
  function openTask(id) {
    if (!findTask(id)) {
      showToast('タスクが見つかりません。画面を更新してください', { error: true });
      return;
    }
    state.taskId = id;
    state.taskMode = 'view';
    renderTaskModal();
    openModal('task-modal');
  }

  function setTaskMode(mode) {
    if (!findTask(state.taskId)) return;
    if (isReadOnly() && mode !== 'view') return;
    state.taskMode = mode;
    renderTaskModal();
    focusModal('task-modal');
  }

  // モーダル共通の離脱確認ガード（タスク編集・削除と空きコマ編集で共有）
  const modalGuards = {
    'task-modal': {
      barId: 'task-discard-bar',
      isActive: () => state.taskMode !== 'view',
      isDirty: () => isTaskFormDirty(),
      escapeAction: () => setTaskMode('view')
    },
    'timetable-modal': {
      barId: 'tt-discard-bar',
      isActive: () => Boolean(state.tt.draft),
      isDirty: () => isTimetableDirty(),
      escapeAction: () => closeModal('timetable-modal')
    }
  };

  /** @param {string} [modalId] */
  function hideDiscardBar(modalId) {
    state.discardNext = null;
    state.discardModal = '';
    const ids = modalId && modalGuards[modalId] ? [modalGuards[modalId].barId] : Object.values(modalGuards).map(g => g.barId);
    ids.forEach(barId => {
      const bar = $(barId);
      if (bar) bar.classList.add('hidden');
    });
  }
  function readTaskFormSnapshot() {
    if (state.taskMode === 'edit' && $('task-edit-form')) {
      const typeEl = /** @type {HTMLInputElement | null} */ (document.querySelector('#task-modal input[name="te-type"]:checked'));
      return JSON.stringify({
        name: $('te-name').value,
        type: typeEl ? typeEl.value : TYPE_MUST,
        member: collectEditMembers(),
        startDate: $('te-start').value,
        endDate: $('te-end').value,
        hours: $('te-hours').value,
        section: $('te-section').value,
        category: $('te-category').value,
        note: $('te-note').value
      });
    }
    if (state.taskMode === 'delete' && $('task-delete-form')) {
      return JSON.stringify({
        reason: $('td-reason').value
      });
    }
    return null;
  }
  function isTaskFormDirty() {
    if (state.taskMode === 'view' || state.taskSnapshot === null) return false;
    const cur = readTaskFormSnapshot();
    return cur !== null && cur !== state.taskSnapshot;
  }
  function requestLeaveModal(modalId, onLeave) {
    const guard = modalGuards[modalId];
    if (!guard || !guard.isDirty()) {
      hideDiscardBar(modalId);
      onLeave();
      return;
    }
    if (modalId === 'timetable-modal') hideTtClearBar();
    state.discardNext = onLeave;
    state.discardModal = modalId;
    const bar = $(guard.barId);
    bar.classList.remove('hidden');
    const stayBtn = bar.querySelector('[data-action="discard-stay"]');
    if (stayBtn) stayBtn.focus({ preventScroll: true });
  }
  function requestLeaveTaskForm(onLeave) {
    requestLeaveModal('task-modal', onLeave);
  }

  function renderTaskModal() {
    const t = findTask(state.taskId);
    if (!t) return;
    hideDiscardBar();
    const label = $('task-modal-label'), title = $('task-modal-title');
    const body = $('task-modal-body'), foot = $('task-modal-foot');
    body.scrollTop = 0;

    if (state.taskMode === 'edit') {
      label.textContent = 'タスクを編集';
      title.textContent = t.name;
      body.innerHTML = taskEditHtml(t);
      foot.innerHTML = `
        <button type="button" class="btn btn-outline" data-action="task-mode" data-mode="view">キャンセル</button>
        <button type="submit" form="task-edit-form" id="te-save" class="btn btn-primary">保存する</button>`;
      updateEditMemberSummary();
      state.taskSnapshot = readTaskFormSnapshot();
    } else if (state.taskMode === 'delete') {
      const canSend = (appData.leaders || []).length > 0;
      label.textContent = 'タスクの削除を申請';
      title.textContent = t.name;
      body.innerHTML = taskDeleteHtml(t, canSend);
      foot.innerHTML = `
        <button type="button" class="btn btn-outline" data-action="task-mode" data-mode="view">戻る</button>
        <button type="submit" form="task-delete-form" id="td-send" class="btn btn-danger"${canSend ? '' : ' disabled'}>リーダーに申請を送る</button>`;
      state.taskSnapshot = readTaskFormSnapshot();
    } else {
      const del = t.status === ST_DEL;
      state.taskSnapshot = null;
      label.textContent = 'タスクの詳細';
      title.innerHTML = `${esc(t.name)}<span class="tags">${taskTags(t)}</span>`;
      body.innerHTML = taskViewHtml(t);
      foot.innerHTML = isReadOnly()
        ? `<button type="button" class="btn btn-outline" data-action="close-modal" data-modal="task-modal" data-fk="td-close">閉じる</button>`
        : (del
          ? `<button type="button" class="btn btn-outline left" id="td-cancel-req" data-action="delete-cancel" data-fk="td-cancel">申請を取り消す</button>
             <button type="button" class="btn btn-outline" data-action="close-modal" data-modal="task-modal" data-fk="td-close">閉じる</button>`
          : `<button type="button" class="btn btn-ghost btn-danger-text left" data-action="task-mode" data-mode="delete" data-fk="td-del">削除を申請</button>
             <button type="button" class="btn btn-outline" data-action="close-modal" data-modal="task-modal" data-fk="td-close">閉じる</button>
             <button type="button" class="btn btn-primary" data-action="task-mode" data-mode="edit" data-fk="td-edit">編集</button>`);
    }
  }

  function taskViewHtml(t) {
    const key = statusKey(t);
    const e = parseYmd(t.endDate), today = todayStart();
    let remain = '';
    if (key === 'late') {
      remain = `<span class="td-remain is-late">${dayDiff(today, e)}日遅れ</span>`;
    } else if (e && (key === 'todo' || key === 'prog')) {
      const left = dayDiff(e, today);
      remain = left === 0 ? '<span class="td-remain is-late">今日が締切</span>' : `<span class="td-remain">締切まであと${left}日</span>`;
    }
    const resolved = t.resolvedMembers || [];
    const expanded = resolved.length > 0 && resolved.join(',') !== tokensOf(t.member).join(',');
    const memberSub = expanded ? `<div class="sub">${resolved.length > 8 ? resolved.length + '名' : esc(resolved.join('、'))}</div>` : '';
    const dash = '<span class="sub">—</span>';

    return `
      <dl class="td-list">
        <dt>担当</dt><dd>${esc(t.member)}${memberSub}</dd>
        <dt>期間</dt><dd class="num">${esc(t.startDate)} 〜 ${esc(t.endDate)}${remain}</dd>
        <dt>工数</dt><dd class="num">${t.hours ? esc(t.hours) + ' 時間' : dash}</dd>
        <dt>セクション</dt><dd>${t.section ? esc(t.section) : dash}</dd>
        <dt>大項目</dt><dd>${esc(t.category || '全般')}</dd>
        <dt>種別</dt><dd>${isMust(t) ? 'しなければいけないこと（Must）' : 'したいこと（Want）'}</dd>
        <dt>備考</dt><dd class="note">${t.note ? esc(t.note) : dash}</dd>
      </dl>
      <div class="td-status">
        ${isReadOnly() ? '<span>進捗</span>' : '<label for="td-status-select">進捗</label>'}
        <span class="swatch st-${key}" title="${STATUS_LABEL[key]}"></span>
        ${statusSelectHtml(t, 'td', 'td-status-select')}
        ${isReadOnly() ? '' : '<span class="saved-hint">選ぶとすぐ保存されます</span>'}
      </div>
      ${t.status === ST_DEL ? `<p class="td-pending">このタスクは削除申請中です。リーダーが承認すると削除されます。${isReadOnly() ? '' : '編集や進捗の変更をするには、先に申請を取り消してください。'}</p>` : ''}`;
  }

  function taskEditHtml(t) {
    const groupNames = sortGroupsByGrade(allGroupNames());
    const members = appData.masterMembers || [];
    const cur = tokensOf(t.member);
    const isAll = t.member === '全員';
    const extras = cur.filter(x => x !== '未定' && x !== '全員' && groupNames.indexOf(x) === -1 && members.indexOf(x) === -1);
    const box = (cls, value, checked, searchStr) =>
      `<label data-search="${esc(searchKey(searchStr || value))}"><input type="checkbox" class="${cls}" value="${esc(value)}" data-change="edit-member"${checked ? ' checked' : ''}><span>${esc(value)}</span></label>`;
    const sectionSet = new Set();
    Object.keys(appData.groupSections).forEach(g => (appData.groupSections[g] || []).forEach(s => sectionSet.add(s)));

    return `
      <form id="task-edit-form" novalidate>
        <div class="field">
          <label class="label" for="te-name">タスク内容<span class="req" aria-hidden="true">*</span></label>
          <input type="text" id="te-name" class="input" required maxlength="${Number(LIMITS.name)}" autocomplete="off" value="${esc(t.name)}" data-autofocus>
        </div>
        <div class="field">
          <span class="label" id="te-type-label">種別</span>
          <div class="radio-row" role="radiogroup" aria-labelledby="te-type-label">
            <label><input type="radio" name="te-type" value="${TYPE_MUST}"${isMust(t) ? ' checked' : ''}>しなければいけないこと</label>
            <label><input type="radio" name="te-type" value="${TYPE_WANT}"${isMust(t) ? '' : ' checked'}>したいこと</label>
          </div>
        </div>
        <div class="field">
          <span class="label" id="te-member-label">担当者<span class="opt" id="te-member-summary"></span></span>
          ${(groupNames.length || members.length) ? `<div class="mp-tools">
            <input type="search" id="te-member-search" class="input" placeholder="名前・グループで絞り込み" autocomplete="off" aria-label="担当者を名前・グループで絞り込み">
            <button type="button" class="btn btn-ghost btn-sm" data-action="edit-member-all">全員</button>
            <button type="button" class="btn btn-ghost btn-sm" data-action="edit-member-clear">外す</button>
          </div>` : ''}
          <div class="mp scroll-y" role="group" aria-labelledby="te-member-label">
            ${groupNames.length ? `<div class="mp-sec" data-mp-sec="g"><div class="mp-head">グループ</div><div class="mp-grid">${groupNames.map(g => box('mp-g', g, !isAll && cur.indexOf(g) !== -1, [g].concat(appData.groups[g] || []).join(' '))).join('')}</div></div>` : ''}
            ${members.length ? `<div class="mp-sec" data-mp-sec="m"><div class="mp-head">個人</div><div class="mp-grid">${members.map(m => box('mp-m', m, isAll || (cur.indexOf(m) !== -1 && groupNames.indexOf(m) === -1), m)).join('')}</div></div>` : ''}
            ${extras.length ? `<div class="mp-sec" data-mp-sec="x"><div class="mp-head">マスタに無い名前（外すと選び直せません）</div><div class="mp-grid">${extras.map(x => box('mp-x', x, true, x)).join('')}</div></div>` : ''}
            ${!groupNames.length && !members.length && !extras.length ? '<p class="field-hint" style="padding: 8px 0;">担当者マスタにメンバーがいません</p>' : ''}
            <p id="te-mp-empty" class="field-hint hidden" style="padding: 8px 0;">該当する担当者が見つかりません</p>
          </div>
        </div>
        <div class="grid-2">
          <div class="field">
            <label class="label" for="te-start">開始日<span class="req" aria-hidden="true">*</span></label>
            <input type="date" id="te-start" class="input num" required value="${esc(t.startDate)}">
          </div>
          <div class="field">
            <label class="label" for="te-end">終了日（期限）<span class="req" aria-hidden="true">*</span></label>
            <input type="date" id="te-end" class="input num" required value="${esc(t.endDate)}">
          </div>
        </div>
        <div class="grid-2">
          <div class="field">
            <label class="label" for="te-hours">想定工数（時間）<span class="opt">任意</span></label>
            <input type="number" id="te-hours" class="input num" step="0.5" min="0" max="${Number(LIMITS.hoursMax)}" inputmode="decimal" value="${t.hours ? esc(t.hours) : ''}">
          </div>
          <div class="field">
            <label class="label" for="te-section">担当セクション・部品<span class="opt">任意</span></label>
            <input type="text" id="te-section" class="input" list="te-section-list" maxlength="${Number(LIMITS.section)}" autocomplete="off" value="${esc(t.section)}">
            <datalist id="te-section-list">${Array.from(sectionSet).map(s => `<option value="${esc(s)}"></option>`).join('')}</datalist>
          </div>
        </div>
        <div class="field">
          <label class="label" for="te-category">大項目（フェーズ）<span class="opt">任意</span></label>
          <input type="text" id="te-category" class="input" maxlength="${Number(LIMITS.category)}" autocomplete="off" value="${esc(t.category)}">
        </div>
        <div class="field">
          <label class="label" for="te-note">備考<span class="opt">任意</span></label>
          <textarea id="te-note" class="textarea" rows="2" maxlength="${Number(LIMITS.note)}">${esc(t.note)}</textarea>
        </div>
        <p id="te-error" class="form-error" role="alert"></p>
      </form>`;
  }

  function filterEditMembers() {
    const input = $('te-member-search');
    const q = searchKey(input ? input.value : '');
    let totalVisible = 0;
    document.querySelectorAll('#task-modal .mp-sec').forEach(sec => {
      let visible = 0;
      sec.querySelectorAll('label[data-search]').forEach(lb => {
        const hit = !q || (lb.getAttribute('data-search') || '').indexOf(q) !== -1;
        lb.classList.toggle('hidden', !hit);
        if (hit) visible++;
      });
      sec.classList.toggle('hidden', visible === 0);
      totalVisible += visible;
    });
    const empty = $('te-mp-empty');
    if (empty) empty.classList.toggle('hidden', totalVisible > 0);
  }
  function setAllEditMembers(checked) {
    document.querySelectorAll('#task-modal .mp-g, #task-modal .mp-x').forEach(cb => { /** @type {HTMLInputElement} */ (cb).checked = false; });
    document.querySelectorAll('#task-modal .mp-m').forEach(cb => { /** @type {HTMLInputElement} */ (cb).checked = checked; });
    updateEditMemberSummary();
  }

  function collectEditMembers() {
    const vals = sel => Array.from(document.querySelectorAll('#task-modal ' + sel + ':checked')).map(x => /** @type {HTMLInputElement} */ (x).value);
    const groups = vals('.mp-g'), members = vals('.mp-m'), extras = vals('.mp-x');
    if (isAllMembersSelected((appData.masterMembers || []).length, members.length, groups.length, extras.length)) return '全員';
    const all = groups.concat(members, extras);
    return all.length ? all.join(', ') : '未定';
  }
  function updateEditMemberSummary() {
    const el = $('te-member-summary');
    if (!el) return;
    const value = collectEditMembers();
    const list = tokensOf(value);
    el.textContent = value === '未定' ? '選ばないと「未定」' : (list.length > 4 ? list.slice(0, 4).join('、') + ' ほか' + (list.length - 4) + '件' : list.join('、'));
  }

  /** @param {string} errorId @param {string} message @param {string} [fieldId] */
  function formError(errorId, message, fieldId) {
    const el = $(errorId);
    if (!el) return;
    document.querySelectorAll('#task-modal [aria-invalid="true"]').forEach(x => {
      x.removeAttribute('aria-invalid');
      if (x.getAttribute('aria-describedby') === errorId) x.removeAttribute('aria-describedby');
    });
    el.textContent = message || '';
    if (message && fieldId && $(fieldId)) {
      $(fieldId).setAttribute('aria-invalid', 'true');
      $(fieldId).setAttribute('aria-describedby', errorId);
      $(fieldId).focus();
    } else if (message) {
      el.scrollIntoView({ block: 'nearest' });
    }
  }
  function setBusy(btn, busy, busyText, normalText) {
    if (!btn) return;
    btn.disabled = busy;
    btn.textContent = busy ? busyText : normalText;
  }

  /**
   * 権限が途中で閲覧専用に変わった場合（code: 'forbidden'）は通信エラー扱いにせず、画面を閲覧専用へ同期する
   * @param {any} err
   * @returns {boolean}
   */
  function handleForbiddenError(err) {
    if (!err || err.code !== 'forbidden') return false;
    showToast(errText(err), { error: true });
    fetchData(false);
    return true;
  }

  function saveTaskEdit() {
    if (isReadOnly()) return;
    const t = findTask(state.taskId);
    if (!t || state.pending[t.id]) return;
    const typeEl = /** @type {HTMLInputElement | null} */ (document.querySelector('#task-modal input[name="te-type"]:checked'));
    const f = {
      name: $('te-name').value.trim(),
      type: typeEl ? typeEl.value : TYPE_MUST,
      member: collectEditMembers(),
      startDate: $('te-start').value,
      endDate: $('te-end').value,
      hours: $('te-hours').value.trim(),
      section: $('te-section').value.trim(),
      category: $('te-category').value.trim(),
      note: $('te-note').value.trim()
    };
    // 画面側での確認（同じ確認をサーバー側でも行う）
    const hoursEl = $('te-hours');
    const hoursBad = !!(hoursEl && hoursEl.validity && hoursEl.validity.badInput);
    const err = validateTaskFields({ name: f.name, startDate: f.startDate, endDate: f.endDate, hours: f.hours, hoursBad }, LIMITS);
    if (err) {
      const fieldIdMap = { name: 'te-name', startDate: 'te-start', endDate: 'te-end', hours: 'te-hours' };
      return formError('te-error', err.message, fieldIdMap[err.field]);
    }
    formError('te-error', '');
    hideDiscardBar();

    const btn = $('te-save');
    const id = t.id;
    state.pending[id] = true;
    setBusy(btn, true, '保存しています…', '保存する');
    api('updateTask', [id, f]).then(/** @param {UpdateTaskResult} res */ res => {
      delete state.pending[id];
      if (res && res.success) {
        const idx = appData.tasks.findIndex(x => x.id === id);
        if (idx !== -1 && res.task) appData.tasks[idx] = res.task;
        if (state.taskId === id) { state.taskMode = 'view'; state.taskSnapshot = null; }
        renderAll();
        if (isModalOpen('task-modal')) focusModal('task-modal');
        showToast(res.changed ? '変更を保存しました' : '変更はありませんでした');
      } else {
        setBusy($('te-save'), false, '', '保存する');
        formError('te-error', '保存できませんでした: ' + ((res && res.error) || '不明なエラー'));
      }
    }, err => {
      delete state.pending[id];
      setBusy($('te-save'), false, '', '保存する');
      if (handleForbiddenError(err)) return;
      formError('te-error', '通信エラー: ' + errText(err));
    });
  }

  function taskDeleteHtml(t, canSend) {
    const leaders = appData.leaders || [];
    const desc = canSend
      ? `リーダー（${leaders.map(n => n + ' さん').join('、')}）に承認依頼のメールを送ります。承認されるとタスクが削除されます。`
      : 'リーダーに承認依頼のメールを送ります。承認されるとタスクが削除されます。';
    const me = appData.me || '（不明）';
    return html`
      <form id="task-delete-form" novalidate>
        <p class="field-hint" style="margin-bottom: 14px;">${desc}</p>
        ${canSend ? '' : raw(html`<p class="warn-box" role="alert">${appData.leaderNotice || 'リーダーが設定されていないため、削除申請を送れません。管理者に連絡してください。'}</p>`)}
        <div class="target-box"><div class="k">対象タスク</div><div class="v">${t.name}</div></div>
        <div class="field">
          <div class="label">申請者</div>
          <div class="readonly-field">${me}（ログイン中の名前）</div>
        </div>
        <div class="field">
          <label class="label" for="td-reason">削除理由<span class="req" aria-hidden="true">*</span></label>
          <textarea id="td-reason" class="textarea" rows="3" required maxlength="${Number(LIMITS.reason)}" placeholder="例: 仕様変更で不要になったため" data-autofocus></textarea>
        </div>
        <p id="td-error" class="form-error" role="alert"></p>
      </form>`;
  }

  function sendDeleteRequest() {
    if (isReadOnly()) return;
    const t = findTask(state.taskId);
    if (!t || state.pending[t.id]) return;
    const reason = $('td-reason').value.trim();
    if (!reason) return formError('td-error', '削除理由を入力してください。', 'td-reason');
    formError('td-error', '');
    hideDiscardBar();

    const id = t.id;
    state.pending[id] = true;
    setBusy($('td-send'), true, '送信しています…', 'リーダーに申請を送る');
    api('requestTaskDelete', [{ id: id, reason: reason }]).then(/** @param {DeleteRequestResult} res */ res => {
      delete state.pending[id];
      if (res && res.success) {
        const task = findTask(id);
        if (task) {
          task.status = ST_DEL;
          if (typeof res.note === 'string') task.note = res.note;
        }
        if (state.taskId === id) { state.taskMode = 'view'; state.taskSnapshot = null; }
        renderAll();
        if (isModalOpen('task-modal')) focusModal('task-modal');
        const to = res.leaders && res.leaders.length ? res.leaders.map(n => n + ' さん').join('、') : 'リーダー';
        showToast(to + 'へ削除申請メールを送信しました');
      } else {
        setBusy($('td-send'), false, '', 'リーダーに申請を送る');
        formError('td-error', '申請できませんでした: ' + ((res && res.error) || '不明なエラー'));
      }
    }, err => {
      delete state.pending[id];
      setBusy($('td-send'), false, '', 'リーダーに申請を送る');
      if (handleForbiddenError(err)) return;
      formError('td-error', '通信エラー: ' + errText(err));
    });
  }

  function cancelDeleteRequest() {
    if (isReadOnly()) return;
    const t = findTask(state.taskId);
    if (!t || t.status !== ST_DEL || state.pending[t.id]) return;
    const id = t.id;
    state.pending[id] = true;
    setBusy($('td-cancel-req'), true, '取り消しています…', '申請を取り消す');
    api('cancelTaskDelete', [id]).then(/** @param {CancelDeleteResult} res */ res => {
      delete state.pending[id];
      if (res && res.success) {
        const task = findTask(id);
        if (task) {
          task.status = STATUSES.indexOf(res.status) !== -1 ? res.status : STATUSES[0];
          if (typeof res.note === 'string') task.note = res.note;
        }
        renderAll();
        showToast('削除申請を取り消しました');
      } else {
        setBusy($('td-cancel-req'), false, '', '申請を取り消す');
        showToast('取り消せませんでした: ' + ((res && res.error) || '不明なエラー'), { error: true });
      }
    }, err => {
      delete state.pending[id];
      setBusy($('td-cancel-req'), false, '', '申請を取り消す');
      if (handleForbiddenError(err)) return;
      showToast('通信エラー: ' + errText(err), { error: true });
    });
  }

  // ==========================================
  // 進捗の変更（選ぶとすぐ保存。画面は先に切り替え、失敗したら元に戻す）
  // ==========================================
  function changeStatus(taskId, newStatus, isUndo) {
    if (isReadOnly()) return;
    const task = findTask(taskId);
    if (!task || state.pending[taskId] || STATUSES.indexOf(newStatus) === -1) { renderAll(); return; }
    const prev = task.status;
    if (prev === newStatus) return;
    if (prev === ST_DEL) { renderAll(); return; }

    const active = document.activeElement;
    const fk = active && active.getAttribute ? active.getAttribute('data-fk') : null;
    // 保存の前後で描き直すとプルダウンが作り直されるので、保存後に同じ部品へフォーカスを戻す
    const restoreFocus = () => {
      if (!fk) return;
      const cur = document.activeElement;
      if (cur && cur !== document.body) return; // 保存中に利用者が別の場所へ移っていれば何もしない
      const el = findFocusableByKey(fk, true);
      if (el) el.focus({ preventScroll: true });
    };

    state.pending[taskId] = { status: newStatus };
    task.status = newStatus;
    renderAll();

    const revert = message => {
      delete state.pending[taskId];
      const cur = findTask(taskId);
      if (cur && cur.status === newStatus) cur.status = prev;
      renderAll();
      restoreFocus();
      showToast(message, { error: true });
    };
    api('updateTaskStatus', [taskId, newStatus]).then(/** @param {UpdateStatusResult} res */ res => {
      if (!res || !res.success) { revert('進捗を保存できませんでした: ' + ((res && res.error) || '不明なエラー')); return; }
      delete state.pending[taskId];
      const cur = findTask(taskId);
      if (cur) cur.status = newStatus;
      renderAll();
      restoreFocus();
      if (isUndo) {
        showToast(`「${task.name}」を「${newStatus}」に戻しました`);
      } else {
        const canUndo = STATUSES.indexOf(prev) !== -1;
        showToast(`「${task.name}」を「${newStatus}」にしました`, canUndo
          ? { actionLabel: '元に戻す', onAction: () => changeStatus(taskId, prev, true) }
          : undefined);
      }
    }, err => {
      if (err && err.code === 'forbidden') {
        revert(errText(err));
        fetchData(false);
        return;
      }
      revert('通信エラーのため進捗を保存できませんでした: ' + errText(err));
    });
  }

  // ==========================================
  // トースト（画面の隅に出る短い通知。色だけでなくアイコン形状でも成功/エラーを区別する）
  // ==========================================
  const TOAST_OK_SVG = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M5 13l4 4L19 7"/></svg>';
  const TOAST_ERR_SVG = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 8v5M12 16.5h.01"/></svg>';
  let toastTimer = null;
  let toastAction = null;
  function hideToast() {
    clearTimeout(toastTimer);
    toastAction = null;
    $('toast').classList.add('is-off');
    $('toast-action').classList.add('hidden');
    // 見えなくなったあとで文字も消す（読み上げソフトが古い通知を読まないように）
    toastTimer = setTimeout(() => { if ($('toast').classList.contains('is-off')) $('toast-message').textContent = ''; }, 300);
  }
  /** @param {string} message @param {{ error?: boolean, onAction?: () => void, actionLabel?: string }} [opts] */
  function showToast(message, opts) {
    opts = opts || {};
    const el = $('toast'), btn = $('toast-action');
    $('toast-icon').innerHTML = opts.error ? TOAST_ERR_SVG : TOAST_OK_SVG;
    $('toast-message').textContent = message;
    el.classList.toggle('is-error', !!opts.error);
    toastAction = typeof opts.onAction === 'function' ? opts.onAction : null;
    btn.textContent = toastAction ? (opts.actionLabel || '実行') : '';
    btn.classList.toggle('hidden', !toastAction);
    el.classList.remove('is-off');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(hideToast, toastAction ? 8000 : (opts.error ? 7000 : 3500));
  }

  // ==========================================
  // モーダルの開閉（開いている間は背面を inert にし、閉じたら元の場所へ戻す）
  // ==========================================
  const modalStack = [];
  // 最前面のモーダル以外（背面画面と下層のモーダル）に inert を付与する
  function syncInert() {
    const top = topModalId();
    const hasModal = Boolean(top);
    document.querySelectorAll('.app-shell, .bottom-nav').forEach(el => {
      if (hasModal) el.setAttribute('inert', ''); else el.removeAttribute('inert');
    });
    document.querySelectorAll('.modal').forEach(el => {
      if (hasModal && el.id !== top) el.setAttribute('inert', '');
      else el.removeAttribute('inert');
    });
  }
  function isModalOpen(id) { return !$(id).classList.contains('hidden'); }
  function topModalId() { return modalStack.length ? modalStack[modalStack.length - 1].id : ''; }
  function focusables(root) {
    return /** @type {HTMLElement[]} */ (Array.from(root.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'))
      .filter(el => /** @type {HTMLElement} */ (el).offsetParent !== null));
  }
  function focusModal(id) {
    const panel = $(id).querySelector('.modal-panel');
    const auto = panel.querySelector('[data-autofocus]');
    (auto || panel).focus({ preventScroll: true });
  }
  function openModal(id) {
    if (!isModalOpen(id)) {
      const a = /** @type {HTMLElement | null} */ (document.activeElement);
      modalStack.push({ id: id, opener: a, fk: a && a.getAttribute ? a.getAttribute('data-fk') : null });
      $(id).classList.remove('hidden');
      document.body.classList.add('modal-open');
      syncInert();
    }
    focusModal(id);
  }
  function closeModal(id) {
    if (!$(id) || !isModalOpen(id)) return;
    $(id).classList.add('hidden');
    const idx = modalStack.findIndex(m => m.id === id);
    const entry = idx !== -1 ? modalStack.splice(idx, 1)[0] : null;
    if (modalStack.length === 0) {
      document.body.classList.remove('modal-open');
    }
    syncInert();
    if (id === 'task-modal') {
      hideDiscardBar('task-modal');
      state.taskId = ''; state.taskMode = 'view'; state.taskSnapshot = null;
    }
    if (id === 'timetable-modal') {
      hideDiscardBar('timetable-modal');
      hideTtClearBar();
      state.tt.draft = null;
      state.tt.baseCells = null;
    }
    if (id === 'member-modal') state.member = '';
    if (!entry) return;

    /** @type {any} */
    let target = entry.opener && document.contains(entry.opener) && entry.opener.offsetParent !== null ? entry.opener : null;
    if (!target && entry.fk) target = findFocusableByKey(entry.fk);
    if (!target && modalStack.length) target = $(topModalId()).querySelector('.modal-panel');
    if (target && target.focus) target.focus({ preventScroll: true });
  }

  // ==========================================
  // 画面の切り替え
  // ==========================================
  function switchTab(tab) {
    if (TABS.indexOf(tab) === -1) return;
    state.tab = tab;
    TABS.forEach(k => $('view-' + k).classList.toggle('hidden', k !== tab));

    // サイドバー（PC）と下部ナビ（スマホ）の両方を同期
    document.querySelectorAll('[data-action="tab"]').forEach(btn => {
      const active = btn.getAttribute('data-tab') === tab;
      btn.classList.toggle('is-active', active);
      if (active) btn.setAttribute('aria-current', 'page'); else btn.removeAttribute('aria-current');
    });
    if (state.loaded && dirtyTabs[tab]) renderTab(tab);
    if (tab === 'timetable') {
      const tt = state.tt;
      if (!tt.loaded || tt.stale) fetchTimetable({ background: tt.loaded });
      else if (Date.now() - tt.fetchedAt > TT_TTL_MS) fetchTimetable({ background: true });
    }
    window.scrollTo(0, 0);

    const ganttId = { annual: 'annual-chart-container', monthly: 'monthly-chart-container' }[tab];
    if (ganttId) {
      const c = $(ganttId);
      if (c.dataset.needsTodayScroll === '1') scrollGanttToToday(c);
    }
  }

  // ==========================================
  // 操作の受け付け（ボタンなどの data-action / data-change をここでまとめて処理する）
  // ==========================================
  const attr = (el, name) => el.getAttribute(name) || '';
  const ACTIONS = {
    'tab': el => switchTab(attr(el, 'data-tab')),
    'refresh': () => {
      fetchData(true);
      if (state.tab === 'timetable') fetchTimetable({ background: state.tt.loaded, userRefresh: true });
      else if (state.tt.loaded) state.tt.stale = true;
    },
    'retry': () => fetchData(false),
    'tt-retry': () => fetchTimetable({ background: false }),
    'tt-edit': () => openTimetableModal(),
    'tt-touch': () => touchTimetable(),
    'tt-group': el => {
      state.tt.group = attr(el, 'data-group') || 'ALL';
      keepFocus(renderTimetable);
    },
    'tt-pick-member': el => {
      const m = attr(el, 'data-member');
      if (!m) return;
      const list = state.tt.selectedMembers;
      const idx = list.indexOf(m);
      if (idx === -1) list.push(m); else list.splice(idx, 1);
      keepFocus(renderTimetable);
    },
    'tt-clear-members': () => {
      state.tt.selectedMembers = [];
      keepFocus(renderTimetable);
    },
    'tt-slot': el => {
      const key = attr(el, 'data-slot');
      state.tt.selectedSlot = key;
      keepFocus(renderTimetable);
      if (window.matchMedia && window.matchMedia('(max-width: 767px)').matches) {
        const panel = $('tt-detail-panel');
        if (panel && panel.scrollIntoView) panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    },
    'tt-paint-cell': el => {
      const key = attr(el, 'data-slot');
      if (!state.tt.draft || !key) return;
      hideTtClearBar();
      state.tt.draft[key] = state.tt.brush;
      keepFocus(renderTimetableModal);
    },
    'tt-paint-group': el => {
      if (!state.tt.draft || !state.tt.data) return;
      const kind = attr(el, 'data-kind');
      const grp = attr(el, 'data-group');
      const val = attr(el, 'data-val');
      hideTtClearBar();
      (state.tt.data.slots || []).forEach(s => {
        if (s.group === grp && ((kind === 'day' && s.day === val) || (kind === 'period' && s.period === val))) {
          state.tt.draft[s.key] = state.tt.brush;
        }
      });
      keepFocus(renderTimetableModal);
    },
    'tt-fill-busy': () => {
      if (!state.tt.draft || !state.tt.data) return;
      hideTtClearBar();
      (state.tt.data.slots || []).forEach(s => {
        if (!state.tt.draft[s.key]) state.tt.draft[s.key] = 'N';
      });
      keepFocus(renderTimetableModal);
    },
    'tt-clear-ask': () => {
      hideDiscardBar('timetable-modal');
      const bar = $('tt-clear-bar');
      if (bar) {
        bar.classList.remove('hidden');
        const btn = bar.querySelector('[data-action="tt-clear-cancel"]');
        if (btn) btn.focus({ preventScroll: true });
      }
    },
    'tt-clear-cancel': () => { hideTtClearBar(); focusModal('timetable-modal'); },
    'tt-clear-confirm': () => {
      hideTtClearBar();
      if (!state.tt.draft || !state.tt.data) return;
      (state.tt.data.slots || []).forEach(s => { state.tt.draft[s.key] = ''; });
      renderTimetableModal();
      focusModal('timetable-modal');
    },
    'tt-save': () => saveTimetableDraft(),
    'task': el => openTask(attr(el, 'data-id')),
    'member': el => openMember(attr(el, 'data-member')),
    'day': el => selectMonthlyDay(Number(attr(el, 'data-day')), true),
    'day-step': el => keepFocus(() => stepMonthlyDay(Number(attr(el, 'data-step')), false)),
    'today': el => goToToday(attr(el, 'data-view')),
    'year': el => { state.annualYear += Number(attr(el, 'data-delta')) || 0; renderAnnualGantt(); },
    'month': el => changeMonth(Number(attr(el, 'data-delta')) || 0),
    'sec-toggle': el => {
      const key = attr(el, 'data-key');
      if (state.expanded.has(key)) state.expanded.delete(key); else state.expanded.add(key);
      keepFocus(renderSectionsView);
    },
    'sec-all': el => expandAllSections(attr(el, 'data-open') === '1'),
    'sec-filter': el => { state.secFilter = attr(el, 'data-group') || 'ALL'; keepFocus(renderSectionsView); },
    'jump-section': el => jumpToGroupSection(attr(el, 'data-group'), attr(el, 'data-section')),
    'dismiss-who-tip': () => { state.whoTipDismissed = true; store.set(PREF_KEYS.dismissWhoTip, '1'); renderHome(); },
    'close-modal': el => {
      const id = attr(el, 'data-modal');
      const guard = modalGuards[id];
      if (guard && guard.isActive()) requestLeaveModal(id, () => closeModal(id));
      else closeModal(id);
    },
    'task-mode': el => {
      const next = attr(el, 'data-mode') === 'edit' ? 'edit' : attr(el, 'data-mode') === 'delete' ? 'delete' : 'view';
      if (next === 'view' && state.taskMode !== 'view') requestLeaveTaskForm(() => setTaskMode('view'));
      else setTaskMode(next);
    },
    'discard-stay': el => {
      const id = attr(el, 'data-modal') || state.discardModal || topModalId();
      hideDiscardBar(id);
      if (id) focusModal(id);
    },
    'discard-confirm': el => {
      const id = attr(el, 'data-modal') || state.discardModal;
      const fn = state.discardNext;
      hideDiscardBar(id);
      if (fn) fn();
    },
    'edit-member-all': () => setAllEditMembers(true),
    'edit-member-clear': () => setAllEditMembers(false),
    'delete-cancel': () => cancelDeleteRequest(),
    'logout': () => logout(),
    'toast-action': () => { const fn = toastAction; hideToast(); if (fn) fn(); }
  };

  let pressedOnBackdrop = false;
  document.addEventListener('mousedown', e => {
    const t = /** @type {HTMLElement | null} */ (e.target);
    pressedOnBackdrop = !!(t && t.classList && t.classList.contains('modal'));
  });

  document.addEventListener('click', e => {
    const target = /** @type {HTMLElement | null} */ (e.target);
    if (!target || !target.closest) return;

    // モーダルの外側（暗い部分）を押したら閉じる。入力途中のフォームは誤って閉じない。
    if (target.classList.contains('modal')) {
      const guard = modalGuards[target.id];
      if (pressedOnBackdrop && !(guard && guard.isActive())) closeModal(target.id);
      return;
    }

    const link = target.closest('a');
    if (link && link.classList.contains('skip-link')) { e.preventDefault(); $('main').focus(); return; }

    const el = /** @type {any} */ (target.closest('[data-action]'));
    if (!el || el.disabled) return;
    const fn = ACTIONS[attr(el, 'data-action')];
    if (fn) fn(el, e);
  });

  document.addEventListener('change', e => {
    const el = /** @type {any} */ (e.target);
    if (!el || !el.getAttribute) return;
    if (el.id === 'month-year' || el.id === 'month-num') {
      const y = Number($('month-year').value);
      const m = Number($('month-num').value);
      if (y >= 2000 && y <= 2100 && m >= 1 && m <= 12) {
        state.monthlyYear = y;
        state.monthlyMonth = m;
      }
      renderMonthlyGantt();
      return;
    }
    if (el.id === 'te-start') {
      const end = $('te-end');
      if (el.value && end && (!end.value || end.value < el.value)) end.value = el.value;
      return;
    }
    const kind = attr(el, 'data-change');
    if (kind === 'status') {
      changeStatus(attr(el, 'data-id'), el.value, false);
    } else if (kind === 'who') {
      state.who = el.value !== 'ALL' && knownMembers().indexOf(el.value) !== -1 ? el.value : 'ALL';
      whoChosen = true;
      store.set(PREF_KEYS.who, state.who);
      renderAll();
    } else if (kind === 'hide-done') {
      state.hideDone = !!el.checked;
      store.set(PREF_KEYS.ganttHideDone, state.hideDone ? '1' : '0');
      dirtyTabs.annual = true;
      dirtyTabs.monthly = true;
      keepFocus(() => {
        renderFilters();
        if (state.tab === 'annual' || state.tab === 'monthly') renderTab(state.tab);
      });
    } else if (kind === 'edit-member') {
      updateEditMemberSummary();
    } else if (kind === 'tt-include-maybe') {
      state.tt.includeMaybe = !!el.checked;
      keepFocus(renderTimetable);
    } else if (kind === 'tt-brush') {
      const v = el.value;
      if (v === 'Y' || v === 'M' || v === 'N' || v === '') {
        state.tt.brush = v;
        keepFocus(renderTimetableModal);
      }
    }
  });

  document.addEventListener('input', e => {
    const t = /** @type {HTMLElement | null} */ (e.target);
    if (!t) return;
    if (t.id === 'member-search') filterMemberRows();
    else if (t.id === 'te-member-search') filterEditMembers();
  });

  document.addEventListener('submit', e => {
    e.preventDefault(); // この画面のフォームはページを移動させない
    const t = /** @type {HTMLElement | null} */ (e.target);
    if (!t) return;
    if (t.id === 'task-edit-form') saveTaskEdit();
    else if (t.id === 'task-delete-form') sendDeleteRequest();
  });

  document.addEventListener('keydown', e => {
    const top = topModalId();
    const t = /** @type {any} */ (e.target);

    // 編集モーダルの担当者絞り込み欄で Enter を押してもフォームを送信しない
    if (e.key === 'Enter' && !e.isComposing && t && t.id === 'te-member-search') {
      e.preventDefault();
      return;
    }

    if (e.key === 'Escape') {
      if (e.isComposing) return; // 日本語IMEの変換キャンセルでモーダルを閉じない
      if (top) {
        e.preventDefault();
        if (top === 'timetable-modal' && $('tt-clear-bar') && !$('tt-clear-bar').classList.contains('hidden')) {
          hideTtClearBar();
          focusModal('timetable-modal');
          return;
        }
        const guard = modalGuards[top];
        if (guard && guard.isActive()) {
          if (!$(guard.barId).classList.contains('hidden')) {
            hideDiscardBar(top);
            focusModal(top);
          } else {
            requestLeaveModal(top, guard.escapeAction);
          }
        } else {
          closeModal(top);
        }
      } else if (t && t.id === 'member-search') {
        t.value = '';
        filterMemberRows();
      }
      return;
    }

    // モーダルが開いている間は、Tab での移動を中に閉じ込める
    if (e.key === 'Tab' && top) {
      const panel = $(top).querySelector('.modal-panel');
      const list = focusables(panel);
      const a = document.activeElement;
      if (list.length === 0) { e.preventDefault(); panel.focus(); return; }
      if (!panel.contains(a)) { e.preventDefault(); list[0].focus(); }
      else if (e.shiftKey && (a === list[0] || a === panel)) { e.preventDefault(); list[list.length - 1].focus(); }
      else if (!e.shiftKey && a === list[list.length - 1]) { e.preventDefault(); list[0].focus(); }
      return;
    }

    if (!t || !t.closest) return;

    // 月別の日付: ← → で1日ずつ移動
    if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && t.closest('.g-day')) {
      e.preventDefault();
      stepMonthlyDay(e.key === 'ArrowRight' ? 1 : -1, true);
      return;
    }

    // 担当者検索: Enter で、1人に絞れていればそのまま開く
    if (e.key === 'Enter' && t.id === 'member-search' && !e.isComposing) {
      const visible = Array.from(document.querySelectorAll('#members-grid-cards button.m-row:not(.hidden)'));
      if (visible.length === 1) { t.blur(); openMember(attr(visible[0], 'data-member')); }
    }
  });

  // ==========================================
  // 開始
  // ==========================================
  setMonthPicker();
  $('annual-year-display').textContent = state.annualYear + '年';
  fetchData(false);
}
