// @ts-check
import { auth, logout, api } from './lib/api.js';
import { html, raw } from './lib/html.js';
import { todayStr, sortGroupsByGrade, searchKey, tokensOf, isAllMembersSelected, DEFAULT_LIMITS, validateTaskFields } from './lib/domain.js';

/** @typedef {import('./lib/types.js').EntryFormData} EntryFormData */
/** @typedef {import('./lib/types.js').EntryTaskSummary} EntryTaskSummary */
/** @typedef {import('./lib/types.js').AddTaskResult} AddTaskResult */
/** @typedef {import('./lib/types.js').Limits} Limits */

if (auth.get()) {
  init();
}

function init() {
  /** @type {EntryTaskSummary[]} */
  let existingTasks = [];
  /** @type {string[]} */
  let masterMembers = [];
  /** @type {Record<string, string[]>} */
  let groupMap = {};
  /** @type {Record<string, string[]>} */
  let groupSections = {};
  /** @type {Limits} */
  let limits = Object.assign({}, DEFAULT_LIMITS);
  /** @type {Record<string, string> | null} */
  let pendingTask = null;
  let formReady = false;
  let suppressSuggest = false; // 入力欄へフォーカスを戻すときに、候補を開き直さないための印

  /** @param {boolean} on */
  function setBackgroundInert(on) {
    document.querySelectorAll('.topbar, main.page').forEach(el => {
      if (on) el.setAttribute('inert', ''); else el.removeAttribute('inert');
    });
  }

  let currentUserName = '';

  function showReadOnlyMode() {
    formReady = false;
    pendingTask = null;
    document.getElementById('task-entry-form').classList.add('hidden');
    const pageTitle = document.getElementById('entry-page-title');
    const pageLead = document.getElementById('entry-page-lead');
    if (pageTitle) pageTitle.classList.add('hidden');
    if (pageLead) pageLead.classList.add('hidden');
    const userEl = document.getElementById('auth-user');
    if (userEl && currentUserName) userEl.textContent = currentUserName + '（閲覧専用）';
    const roBox = document.getElementById('readonly-box');
    if (roBox) {
      roBox.classList.remove('hidden');
      const heading = document.getElementById('readonly-title');
      if (heading) heading.focus({ preventScroll: true });
    }
  }

  /** @param {EntryFormData} data */
  function onFormDataLoaded(data) {
    data = data || /** @type {EntryFormData} */ ({});
    existingTasks = Array.isArray(data.tasks) ? data.tasks : [];
    masterMembers = Array.isArray(data.masterMembers) ? data.masterMembers : [];
    groupMap = data.groups || {};
    groupSections = data.groupSections || {};
    if (data.limits && typeof data.limits === 'object') {
      limits = Object.assign({}, limits, data.limits);
      // 文字数・工数の上限はサーバーの設定に合わせる
      const setMax = (id, n) => {
        const el = /** @type {HTMLInputElement | HTMLTextAreaElement | null} */ (document.getElementById(id));
        if (el && Number(n) > 0) el.maxLength = Number(n);
      };
      setMax('name', limits.name); setMax('section', limits.section);
      setMax('category', limits.category); setMax('note', limits.note);
      const hoursEl = /** @type {HTMLInputElement | null} */ (document.getElementById('hours'));
      if (hoursEl && Number(limits.hoursMax) > 0) hoursEl.max = String(limits.hoursMax);
    }

    const me = String(data.me || '').trim();
    const ro = Boolean(data.readOnly);
    currentUserName = me;
    const userEl = document.getElementById('auth-user');
    const logoutBtn = document.getElementById('logout-btn');
    if (userEl) {
      userEl.textContent = me ? me + (ro ? '（閲覧専用）' : '') : '';
      userEl.classList.toggle('hidden', !me);
    }
    if (logoutBtn) logoutBtn.classList.toggle('hidden', !me);

    if (ro) {
      showReadOnlyMode();
      return;
    }

    renderGroupCheckboxes();
    renderMemberCheckboxes();

    // URLパラメータ（?group=...&section=...）があれば初期選択に反映（すでに入力済みなら上書きしない）
    const params = new URLSearchParams(location.search);
    const paramSection = params.get('section') || '';
    const paramGroup = params.get('group') || '';
    const secInput = /** @type {HTMLInputElement} */ (document.getElementById('section'));
    if (paramSection && !secInput.value.trim()) {
      secInput.value = paramSection.slice(0, Number(limits.section) || 50);
    }
    if (paramGroup && getSelectedTokens().length === 0) {
      document.querySelectorAll('.group-cb').forEach(node => {
        const cb = /** @type {HTMLInputElement} */ (node);
        if (cb.value === paramGroup) cb.checked = true;
      });
    }
    onSelectionChange();

    formReady = true;
    const submitBtn = /** @type {HTMLButtonElement} */ (document.getElementById('submit-btn'));
    submitBtn.disabled = false;
    submitBtn.textContent = '登録する';
  }

  // ==========================================
  // 担当者ピッカー
  // ==========================================
  const CHECK_SVG = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12l5 5 9-10"/></svg>';
  const isNarrow = () => window.matchMedia('(max-width: 639px)').matches;

  function renderGroupCheckboxes() {
    const container = document.getElementById('group-checkbox-list');
    const groupSection = document.getElementById('group-section');
    const groupNames = sortGroupsByGrade(Array.from(new Set([...Object.keys(groupMap), ...Object.keys(groupSections)])));

    if (groupNames.length === 0) {
      groupSection.classList.add('hidden');
      return;
    }

    groupSection.classList.remove('hidden');
    container.innerHTML = groupNames.map(g => {
      const members = groupMap[g] || [];
      const searchText = searchKey([g, ...members].join(' '));
      return html`
        <label class="pick-row" data-search="${searchText}">
          <input type="checkbox" value="${g}" data-type="group" class="group-cb">
          <span class="pick-box">${raw(CHECK_SVG)}</span>
          <span class="pick-text">
            <span>${g} <span class="num" style="color: var(--text-sub); font-size: 13px;">${members.length}名</span></span>
            ${members.length ? raw(html`<span class="pick-sub">${members.join('、')}</span>`) : ''}
          </span>
        </label>
      `;
    }).join('');
  }

  function renderMemberCheckboxes() {
    const container = document.getElementById('member-checkbox-list');
    if (masterMembers.length === 0) {
      container.innerHTML = '<span class="hint">担当者マスタにメンバーがいません</span>';
      return;
    }

    container.innerHTML = masterMembers.map(m => html`
      <label class="pick-row" data-search="${searchKey(m)}">
        <input type="checkbox" value="${m}" data-type="member" class="member-cb">
        <span class="pick-box">${raw(CHECK_SVG)}</span>
        <span class="pick-text">${m}</span>
      </label>
    `).join('');
  }

  function togglePicker() {
    const panel = document.getElementById('member-panel');
    if (panel.classList.contains('hidden')) openPicker();
    else closePicker();
  }

  function openPicker() {
    closeSectionSuggest();
    document.getElementById('member-panel').classList.remove('hidden');
    document.getElementById('picker-backdrop').classList.remove('hidden');
    document.getElementById('member-trigger').setAttribute('aria-expanded', 'true');
    if (isNarrow()) document.body.style.overflow = 'hidden'; // 背面のスクロールを止める
    const search = /** @type {HTMLInputElement} */ (document.getElementById('member-search'));
    search.value = '';
    filterPicker('');
    // スマホではキーボードが画面を覆うので、自動で検索欄にフォーカスしない
    if (!isNarrow()) search.focus();
  }

  function closePicker(returnFocus = true) {
    const panel = document.getElementById('member-panel');
    if (panel.classList.contains('hidden')) return;
    panel.classList.add('hidden');
    document.getElementById('picker-backdrop').classList.add('hidden');
    document.getElementById('member-trigger').setAttribute('aria-expanded', 'false');
    document.body.style.overflow = '';
    if (returnFocus) document.getElementById('member-trigger').focus();
  }

  /** @param {string} query */
  function filterPicker(query) {
    const q = searchKey(query);
    let visibleTotal = 0;
    [['group-section', 'group-checkbox-list'], ['member-section', 'member-checkbox-list']].forEach(([sectionId, listId]) => {
      const rows = document.querySelectorAll(`#${listId} .pick-row`);
      let visible = 0;
      rows.forEach(node => {
        const row = /** @type {HTMLElement} */ (node);
        const hit = !q || (row.dataset.search || '').includes(q);
        row.classList.toggle('hidden', !hit);
        if (hit) visible++;
      });
      const section = document.getElementById(sectionId);
      // グループが1件も無いときは見出しごと隠したまま
      if (rows.length > 0) section.classList.toggle('hidden', visible === 0);
      visibleTotal += visible;
    });
    document.getElementById('picker-empty').classList.toggle('hidden', visibleTotal > 0);
  }

  function isAllSelected() {
    return isAllMembersSelected(
      masterMembers.length,
      document.querySelectorAll('.member-cb:checked').length,
      document.querySelectorAll('.group-cb:checked').length
    );
  }

  // 選択内容を、閉じているときのボタンとパネル下部の件数に反映する
  function onSelectionChange() {
    const selected = getSelectedTokens();
    const display = document.getElementById('selected-members-display');
    const count = document.getElementById('picker-count');
    const allMembersSelected = isAllSelected();

    if (selected.length === 0) {
      display.innerHTML = '<span class="placeholder">未定</span>';
      count.textContent = '未選択';
    } else if (allMembersSelected) {
      display.textContent = `全員（${masterMembers.length}名）`;
      count.textContent = `全員 ${masterMembers.length}名`;
    } else {
      const shown = selected.slice(0, 5).join('、');
      display.textContent = selected.length > 5 ? `${shown} ほか${selected.length - 5}件` : shown;
      count.textContent = `${selected.length}件選択中`;
    }

    // セクション候補は選択中グループのものを先に出すので、開いていれば描き直す
    if (!document.getElementById('section-suggest').classList.contains('hidden')) renderSectionSuggest();
  }

  function getSelectedTokens() {
    /** @type {string[]} */
    const selected = [];
    document.querySelectorAll('.group-cb:checked').forEach(cb => selected.push(/** @type {HTMLInputElement} */ (cb).value));
    document.querySelectorAll('.member-cb:checked').forEach(cb => selected.push(/** @type {HTMLInputElement} */ (cb).value));
    return selected;
  }

  /** @param {'all' | 'none'} type */
  function selectQuickMember(type) {
    document.querySelectorAll('.group-cb').forEach(cb => { /** @type {HTMLInputElement} */ (cb).checked = false; });
    document.querySelectorAll('.member-cb').forEach(cb => { /** @type {HTMLInputElement} */ (cb).checked = (type === 'all'); });
    onSelectionChange();
  }

  function clearMemberSelection() {
    selectQuickMember('none');
  }

  // ==========================================
  // セクション候補（入力欄を押すと出る）
  // ==========================================
  function openSectionSuggest() {
    if (suppressSuggest) return;
    closePicker(false);
    renderSectionSuggest();
  }

  function closeSectionSuggest() {
    document.getElementById('section-suggest').classList.add('hidden');
    document.getElementById('section').setAttribute('aria-expanded', 'false');
  }

  // 候補を閉じて、入力欄にフォーカスを戻す（onfocus で候補が開き直さないようにする）
  function closeSuggestAndFocusInput() {
    closeSectionSuggest();
    suppressSuggest = true;
    document.getElementById('section').focus();
    suppressSuggest = false;
  }

  function renderSectionSuggest() {
    const box = document.getElementById('section-suggest');
    const input = /** @type {HTMLInputElement} */ (document.getElementById('section'));
    const q = input.value.trim().toLowerCase();
    const current = input.value.trim();

    const checkedGroups = Array.from(document.querySelectorAll('.group-cb:checked')).map(cb => /** @type {HTMLInputElement} */ (cb).value);
    const allGroups = sortGroupsByGrade(Object.keys(groupSections).filter(g => (groupSections[g] || []).length > 0));
    // 選択中のグループを先頭に
    const ordered = [...allGroups.filter(g => checkedGroups.includes(g)), ...allGroups.filter(g => !checkedGroups.includes(g))];

    let out = '';
    ordered.forEach(g => {
      // 入力中の文字がグループ名に含まれる場合は、そのグループのセクションをすべて出す
      const groupHit = q && g.toLowerCase().includes(q);
      const secs = (groupSections[g] || []).filter(s => !q || groupHit || s.toLowerCase().includes(q));
      if (secs.length === 0) return;
      const selected = checkedGroups.includes(g);
      out += html`<div class="suggest-group${selected ? ' is-selected' : ''}">${g}${selected ? '（選択中）' : ''}</div>`;
      out += secs.map(s => html`
        <button type="button" class="suggest-item${s === current ? ' is-current' : ''}" role="option" aria-selected="${s === current ? 'true' : 'false'}"
                data-section="${s}">
          <span>${s}</span>
          ${s === current ? raw(CHECK_SVG) : ''}
        </button>`).join('');
    });

    if (!out) {
      closeSectionSuggest();
      return;
    }
    box.innerHTML = out;
    box.classList.remove('hidden');
    input.setAttribute('aria-expanded', 'true');
  }

  /** @param {string} sectionName */
  function pickSection(sectionName) {
    /** @type {HTMLInputElement} */ (document.getElementById('section')).value = sectionName;
    closeSuggestAndFocusInput();
  }

  // 外側を押したら閉じる
  document.addEventListener('mousedown', e => {
    const t = /** @type {Node} */ (e.target);
    if (!document.getElementById('section-wrap').contains(t)) closeSectionSuggest();
    const picker = document.getElementById('member-picker');
    if (!isNarrow() && !picker.contains(t)) closePicker(false);
  });

  // セクション欄：↓で候補へ移動、Escで閉じる
  document.getElementById('section').addEventListener('keydown', e => {
    if (e.key === 'ArrowDown') {
      const first = /** @type {HTMLElement | null} */ (document.querySelector('#section-suggest .suggest-item'));
      if (first) { e.preventDefault(); first.focus(); }
    } else if (e.key === 'Escape' && !e.isComposing) {
      closeSectionSuggest();
    }
  });
  document.getElementById('section-suggest').addEventListener('keydown', e => {
    const items = /** @type {HTMLElement[]} */ (Array.from(document.querySelectorAll('#section-suggest .suggest-item')));
    const i = items.indexOf(/** @type {HTMLElement} */ (document.activeElement));
    if (e.key === 'ArrowDown' && i < items.length - 1) { e.preventDefault(); items[i + 1].focus(); }
    if (e.key === 'ArrowUp') { e.preventDefault(); (i > 0 ? items[i - 1] : document.getElementById('section')).focus(); }
    if (e.key === 'Escape' && !e.isComposing) { closeSuggestAndFocusInput(); }
  });
  document.getElementById('section-wrap').addEventListener('focusout', e => {
    if (!document.getElementById('section-wrap').contains(/** @type {Node | null} */ (e.relatedTarget))) closeSectionSuggest();
  });

  // ==========================================
  // 送信
  // ==========================================
  /**
   * @param {string} message
   * @param {HTMLElement | null} [field]
   */
  function showFormError(message, field) {
    const el = document.getElementById('form-error');
    el.textContent = message;
    if (field) {
      field.setAttribute('aria-invalid', 'true');
      field.setAttribute('aria-describedby', 'form-error');
      field.focus();
    } else {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }

  function hideFormError() {
    document.getElementById('form-error').textContent = '';
    document.querySelectorAll('[aria-invalid="true"]').forEach(x => {
      x.removeAttribute('aria-invalid');
      if (x.getAttribute('aria-describedby') === 'form-error') x.removeAttribute('aria-describedby');
    });
  }

  function handleFormSubmit(e) {
    e.preventDefault();
    hideFormError();
    closePicker(false);
    closeSectionSuggest();

    if (sending || !formReady) return;
    const nameInput = /** @type {HTMLInputElement} */ (document.getElementById('name'));
    const startInput = /** @type {HTMLInputElement} */ (document.getElementById('start-date'));
    const endInput = /** @type {HTMLInputElement} */ (document.getElementById('end-date'));
    const hoursInput = /** @type {HTMLInputElement} */ (document.getElementById('hours'));
    const startDate = startInput.value;
    const endDate = endInput.value;

    const nameValue = nameInput.value.trim();
    const hoursBad = !!(hoursInput.validity && hoursInput.validity.badInput);
    const hoursValue = hoursInput.value.trim();
    const err = validateTaskFields({ name: nameValue, startDate, endDate, hours: hoursValue, hoursBad }, limits);
    if (err) {
      const fieldMap = { name: nameInput, startDate: startInput, endDate: endInput, hours: hoursInput };
      showFormError(err.message, fieldMap[err.field]);
      return;
    }

    const selectedType = /** @type {HTMLInputElement} */ (document.querySelector('input[name="task-type"]:checked')).value;
    const selectedTokens = getSelectedTokens();

    // 個人を全員選び、グループを選んでいないときだけ「全員」として登録する
    const allMembersSelected = isAllSelected();
    let memberString = '未定';
    if (allMembersSelected) {
      memberString = '全員';
    } else if (selectedTokens.length > 0) {
      memberString = selectedTokens.join(', ');
    }

    pendingTask = {
      name: nameValue,
      type: selectedType,
      category: /** @type {HTMLInputElement} */ (document.getElementById('category')).value.trim(),
      section: /** @type {HTMLInputElement} */ (document.getElementById('section')).value.trim(),
      member: memberString,
      startDate: startDate,
      endDate: endDate,
      hours: hoursValue,
      status: /** @type {HTMLSelectElement} */ (document.getElementById('status')).value,
      note: /** @type {HTMLTextAreaElement} */ (document.getElementById('note')).value.trim()
    };

    // グループを選択している場合、グループメンバーを展開して重複チェック（完了済みの登録は対象外）
    const resolvedTargetMembers = resolveTokensToMembers(selectedTokens);
    const warningMembers = pendingTask.status === '完了'
      ? []
      : checkOverlapsForMembers(pendingTask.startDate, pendingTask.endDate, resolvedTargetMembers);

    if (warningMembers.length > 0) {
      document.getElementById('warning-message').innerHTML = html`
        <p style="margin: 0;"><b class="num">${pendingTask.startDate} 〜 ${pendingTask.endDate}</b> の期間に、次の担当者はすでに5件以上のタスクを持っています。</p>
        <ul class="num">${warningMembers.map(w => raw(html`<li>${w.member}（${w.count}件）</li>`))}</ul>
      `;
      openWarningModal();
    } else {
      executeAddTask();
    }
  }

  // グループ名や個人名をすべて個人名の配列へ展開
  function resolveTokensToMembers(tokens) {
    const set = new Set();
    tokens.forEach(t => {
      const members = Object.prototype.hasOwnProperty.call(groupMap, t) && Array.isArray(groupMap[t]) ? groupMap[t] : null;
      if (members) members.forEach(m => set.add(m));
      else set.add(t);
    });
    return Array.from(set);
  }

  function checkOverlapsForMembers(newStartStr, newEndStr, membersList) {
    // 「未定」やメンバーのいないグループは、個人の予定の重なりを調べようがないので対象外
    if (membersList.length === 0) return [];
    const warnings = [];

    membersList.forEach(m => {
      const overlapCount = existingTasks.filter(t => {
        if (t.status === '完了' || t.status === '削除依頼中') return false;

        const tMembers = Array.isArray(t.resolvedMembers) ? t.resolvedMembers : resolveTokensToMembers(tokensOf(t.member));
        if (!tMembers.includes(m) && t.member !== '全員') return false;

        // 'yyyy-MM-dd' 形式は文字列比較で日付の前後関係をそのまま判定できる
        return (t.startDate <= newEndStr && t.endDate >= newStartStr);
      }).length;

      if (overlapCount >= 5) {
        warnings.push({ member: m, count: overlapCount });
      }
    });

    return warnings;
  }

  function openWarningModal() {
    document.getElementById('warning-modal').classList.remove('hidden');
    document.body.style.overflow = 'hidden';
    setBackgroundInert(true);
    document.getElementById('warning-review-btn').focus();
  }

  // returnFocus: 「日程を見直す」や Esc で閉じたときは開始日へ戻す。登録に進むときは戻さない
  function closeWarningModal(returnFocus = true, clearPending = true) {
    const modal = document.getElementById('warning-modal');
    if (modal.classList.contains('hidden')) return;
    modal.classList.add('hidden');
    document.body.style.overflow = '';
    setBackgroundInert(false);
    if (clearPending) pendingTask = null;
    if (returnFocus) document.getElementById('start-date').focus();
  }

  // 警告モーダルの Tab 移動をモーダル内に閉じ込める
  document.getElementById('warning-modal').addEventListener('keydown', e => {
    if (e.key !== 'Tab') return;
    const items = /** @type {HTMLButtonElement[]} */ (Array.from(document.querySelectorAll('#warning-modal button')));
    const i = items.indexOf(/** @type {HTMLButtonElement} */ (document.activeElement));
    if (e.shiftKey && i <= 0) { e.preventDefault(); items[items.length - 1].focus(); }
    else if (!e.shiftKey && i === items.length - 1) { e.preventDefault(); items[0].focus(); }
  });

  // 入力欄で Enter を押しても登録しない（登録は「登録する」ボタンだけ）。
  // 日本語の変換確定の Enter と、備考欄の改行には影響させない。
  document.getElementById('task-entry-form').addEventListener('keydown', e => {
    const t = /** @type {HTMLElement | null} */ (e.target);
    if (e.key === 'Enter' && !e.isComposing && t && t.tagName === 'INPUT') e.preventDefault();
  });

  let sending = false; // 二重送信の防止

  function executeAddTask() {
    closeWarningModal(false, false);
    if (sending || !pendingTask) return;

    const btn = /** @type {HTMLButtonElement} */ (document.getElementById('submit-btn'));
    const task = pendingTask;
    const done = () => {
      sending = false;
      btn.disabled = false;
      btn.textContent = '登録する';
    };
    sending = true;
    btn.disabled = true;
    btn.textContent = '登録しています…';

    api('addTask', [task]).then(/** @param {AddTaskResult} res */ res => {
      done();
      if (res && res.success) {
        // 続けて登録するときの重なりチェックに使うため、登録した内容を手元の一覧に加える
        existingTasks.push(res.task || /** @type {any} */ (task));
        pendingTask = null;
        document.getElementById('success-title').textContent = `「${task.name}」を登録しました`;
        document.getElementById('task-entry-form').classList.add('hidden');
        const box = document.getElementById('success-box');
        box.classList.remove('hidden');
        window.scrollTo({ top: 0, behavior: 'smooth' });
        const next = box.querySelector('button');
        if (next) next.focus({ preventScroll: true });
      } else {
        showFormError('登録できませんでした: ' + ((res && res.error) || '不明なエラー'));
      }
    }, err => {
      done();
      if (err && err.code === 'forbidden') {
        showReadOnlyMode();
        return;
      }
      showFormError('通信エラーのため登録できませんでした。もう一度お試しください（' + (err && err.message ? err.message : err) + '）');
    });
  }

  function resetFormForNext() {
    /** @type {HTMLFormElement} */ (document.getElementById('task-entry-form')).reset();
    clearMemberSelection();
    hideFormError();
    /** @type {HTMLInputElement} */ (document.getElementById('start-date')).value = todayStr();
    /** @type {HTMLInputElement} */ (document.getElementById('end-date')).value = todayStr();
    document.getElementById('success-box').classList.add('hidden');
    document.getElementById('task-entry-form').classList.remove('hidden');
    document.getElementById('name').focus();
  }

  // ==========================================
  // イベント登録（CSP script-src 'self' 対応）
  // ==========================================
  document.getElementById('logout-btn').addEventListener('click', () => logout());
  document.getElementById('reset-next-btn').addEventListener('click', resetFormForNext);
  document.getElementById('task-entry-form').addEventListener('submit', handleFormSubmit);
  document.getElementById('member-trigger').addEventListener('click', togglePicker);
  document.getElementById('picker-backdrop').addEventListener('click', () => closePicker());
  document.getElementById('member-search').addEventListener('input', e => filterPicker(/** @type {HTMLInputElement} */ (e.target).value));
  document.getElementById('picker-select-all').addEventListener('click', () => selectQuickMember('all'));
  document.getElementById('picker-clear').addEventListener('click', clearMemberSelection);
  document.getElementById('picker-done').addEventListener('click', () => closePicker());
  document.getElementById('member-panel').addEventListener('change', e => {
    const t = /** @type {HTMLElement | null} */ (e.target);
    if (t && (t.classList.contains('group-cb') || t.classList.contains('member-cb'))) {
      onSelectionChange();
    }
  });
  const sectionInputEl = document.getElementById('section');
  sectionInputEl.addEventListener('focus', openSectionSuggest);
  sectionInputEl.addEventListener('input', openSectionSuggest);
  const sectionSuggestEl = document.getElementById('section-suggest');
  sectionSuggestEl.addEventListener('mousedown', e => {
    const t = /** @type {HTMLElement | null} */ (e.target);
    if (t && t.closest('.suggest-item')) e.preventDefault();
  });
  sectionSuggestEl.addEventListener('click', e => {
    const t = /** @type {HTMLElement | null} */ (e.target);
    const item = /** @type {HTMLElement | null} */ (t && t.closest('.suggest-item'));
    if (item) pickSection(item.dataset.section || '');
  });
  document.getElementById('warning-continue-btn').addEventListener('click', executeAddTask);
  document.getElementById('warning-review-btn').addEventListener('click', () => closeWarningModal());

  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !e.isComposing) {
      if (!document.getElementById('warning-modal').classList.contains('hidden')) {
        closeWarningModal();
      } else {
        closePicker();
      }
    }
  });

  // ==========================================
  // 初期表示・マスタ取得
  // ==========================================
  const startDateEl = /** @type {HTMLInputElement} */ (document.getElementById('start-date'));
  const endDateEl = /** @type {HTMLInputElement} */ (document.getElementById('end-date'));
  startDateEl.value = todayStr();
  endDateEl.value = todayStr();

  // 開始日を終了日より後にしたら、終了日も同じ日に合わせる（入力し直す手間を減らす）
  startDateEl.addEventListener('change', function () {
    if (this.value && (!endDateEl.value || endDateEl.value < this.value)) endDateEl.value = this.value;
  });

  const initSubmitBtn = /** @type {HTMLButtonElement} */ (document.getElementById('submit-btn'));
  api('getEntryFormData').then(onFormDataLoaded, err => {
    initSubmitBtn.textContent = '登録する';
    showFormError('担当者の一覧を読み込めませんでした。ページを開き直してください（' + (err && err.message ? err.message : err) + '）');
  });
}
