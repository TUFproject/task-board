(function () {
  'use strict';

  if (!auth.get()) return;

  let existingTasks = [];
  let masterMembers = [];
  let groupMap = {};
  let groupSections = {};
  let pendingTask = null;
  let formReady = false;
  let suppressSuggest = false; // 入力欄へフォーカスを戻すときに、候補を開き直さないための印

  // 端末のローカル日付で今日を 'yyyy-MM-dd' にする（toISOString は UTC のため朝9時前に前日になる）
  function todayStr() {
    const d = new Date();
    const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }

  function setBackgroundInert(on) {
    document.querySelectorAll('.topbar, main.page').forEach(el => {
      if (on) el.setAttribute('inert', ''); else el.removeAttribute('inert');
    });
  }

  window.onload = function() {
    document.getElementById('start-date').value = todayStr();
    document.getElementById('end-date').value = todayStr();

    // 開始日を終了日より後にしたら、終了日も同じ日に合わせる（入力し直す手間を減らす）
    document.getElementById('start-date').addEventListener('change', function () {
      const end = document.getElementById('end-date');
      if (this.value && (!end.value || end.value < this.value)) end.value = this.value;
    });

    const submitBtn = document.getElementById('submit-btn');
    api('getEntryFormData').then(onFormDataLoaded, err => {
      submitBtn.textContent = '登録する';
      showFormError('担当者の一覧を読み込めませんでした。ページを開き直してください（' + (err && err.message ? err.message : err) + '）');
    });
  };

  function onFormDataLoaded(data) {
    data = data || {};
    existingTasks = Array.isArray(data.tasks) ? data.tasks : [];
    masterMembers = Array.isArray(data.masterMembers) ? data.masterMembers : [];
    groupMap = data.groups || {};
    groupSections = data.groupSections || {};
    if (data.limits && typeof data.limits === 'object') {
      // 文字数の上限はサーバーの設定に合わせる
      const setMax = (id, n) => { if (Number(n) > 0) document.getElementById(id).maxLength = Number(n); };
      setMax('name', data.limits.name); setMax('section', data.limits.section);
      setMax('category', data.limits.category); setMax('note', data.limits.note);
    }

    const me = String(data.me || '').trim();
    const userEl = document.getElementById('auth-user');
    const logoutBtn = document.getElementById('logout-btn');
    if (userEl) {
      userEl.textContent = me ? 'ログイン中: ' + me : '';
      userEl.classList.toggle('hidden', !me);
    }
    if (logoutBtn) logoutBtn.classList.toggle('hidden', !me);

    renderGroupCheckboxes();
    renderMemberCheckboxes();

    // URLパラメータ（?group=...&section=...）があれば初期選択に反映（すでに入力済みなら上書きしない）
    const params = new URLSearchParams(location.search);
    const paramSection = params.get('section') || '';
    const paramGroup = params.get('group') || '';
    const secInput = document.getElementById('section');
    if (paramSection && !secInput.value.trim()) {
      secInput.value = paramSection;
    }
    if (paramGroup && getSelectedTokens().length === 0) {
      document.querySelectorAll('.group-cb').forEach(cb => {
        if (cb.value === paramGroup) cb.checked = true;
      });
    }
    onSelectionChange();

    formReady = true;
    const submitBtn = document.getElementById('submit-btn');
    submitBtn.disabled = false;
    submitBtn.textContent = '登録する';
  }

  // ダッシュボードと同じく「4年→3年→2年→1年→その他」の順に並べる
  function gradeOf(groupName) {
    const normalized = String(groupName).trim().replace(/[０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0));
    const m = normalized.match(/^(\d+)\s*年/);
    return m ? Number(m[1]) : null;
  }

  function sortGroupsByGrade(groupNames) {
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
      const searchText = [g, ...members].join(' ');
      return `
        <label class="pick-row" data-search="${escapeHtml(searchText)}">
          <input type="checkbox" value="${escapeHtml(g)}" data-type="group" class="group-cb">
          <span class="pick-box">${CHECK_SVG}</span>
          <span class="pick-text">
            <span>${escapeHtml(g)} <span class="num" style="color: var(--text-sub); font-size: 13px;">${members.length}名</span></span>
            ${members.length ? `<span class="pick-sub">${escapeHtml(members.join('、'))}</span>` : ''}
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

    container.innerHTML = masterMembers.map(m => `
      <label class="pick-row" data-search="${escapeHtml(m)}">
        <input type="checkbox" value="${escapeHtml(m)}" data-type="member" class="member-cb">
        <span class="pick-box">${CHECK_SVG}</span>
        <span class="pick-text">${escapeHtml(m)}</span>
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
    const search = document.getElementById('member-search');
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

  function filterPicker(query) {
    const q = String(query || '').trim().toLowerCase();
    let visibleTotal = 0;
    [['group-section', 'group-checkbox-list'], ['member-section', 'member-checkbox-list']].forEach(([sectionId, listId]) => {
      const rows = document.querySelectorAll(`#${listId} .pick-row`);
      let visible = 0;
      rows.forEach(row => {
        const hit = !q || row.dataset.search.toLowerCase().includes(q);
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

  // 選択内容を、閉じているときのボタンとパネル下部の件数に反映する
  function onSelectionChange() {
    const selected = getSelectedTokens();
    const display = document.getElementById('selected-members-display');
    const count = document.getElementById('picker-count');
    const allMembersSelected = masterMembers.length > 0 &&
      document.querySelectorAll('.member-cb:checked').length === masterMembers.length &&
      document.querySelectorAll('.group-cb:checked').length === 0;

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
    const selected = [];
    document.querySelectorAll('.group-cb:checked').forEach(cb => selected.push(cb.value));
    document.querySelectorAll('.member-cb:checked').forEach(cb => selected.push(cb.value));
    return selected;
  }

  function selectQuickMember(type) {
    document.querySelectorAll('.group-cb').forEach(cb => cb.checked = false);
    document.querySelectorAll('.member-cb').forEach(cb => cb.checked = (type === 'all'));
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
    const input = document.getElementById('section');
    const q = input.value.trim().toLowerCase();
    const current = input.value.trim();

    const checkedGroups = Array.from(document.querySelectorAll('.group-cb:checked')).map(cb => cb.value);
    const allGroups = sortGroupsByGrade(Object.keys(groupSections).filter(g => (groupSections[g] || []).length > 0));
    // 選択中のグループを先頭に
    const ordered = [...allGroups.filter(g => checkedGroups.includes(g)), ...allGroups.filter(g => !checkedGroups.includes(g))];

    let html = '';
    ordered.forEach(g => {
      // 入力中の文字がグループ名に含まれる場合は、そのグループのセクションをすべて出す
      const groupHit = q && g.toLowerCase().includes(q);
      const secs = (groupSections[g] || []).filter(s => !q || groupHit || s.toLowerCase().includes(q));
      if (secs.length === 0) return;
      const selected = checkedGroups.includes(g);
      html += `<div class="suggest-group${selected ? ' is-selected' : ''}">${escapeHtml(g)}${selected ? '（選択中）' : ''}</div>`;
      html += secs.map(s => `
        <button type="button" class="suggest-item${s === current ? ' is-current' : ''}" role="option" aria-selected="${s === current}"
                data-section="${escapeHtml(s)}">
          <span>${escapeHtml(s)}</span>
          ${s === current ? CHECK_SVG : ''}
        </button>`).join('');
    });

    if (!html) {
      closeSectionSuggest();
      return;
    }
    box.innerHTML = html;
    box.classList.remove('hidden');
    input.setAttribute('aria-expanded', 'true');
  }

  function pickSection(sectionName) {
    document.getElementById('section').value = sectionName;
    closeSuggestAndFocusInput();
  }

  // 外側を押したら閉じる
  document.addEventListener('mousedown', e => {
    if (!document.getElementById('section-wrap').contains(e.target)) closeSectionSuggest();
    const picker = document.getElementById('member-picker');
    if (!isNarrow() && !picker.contains(e.target)) closePicker(false);
  });

  // セクション欄：↓で候補へ移動、Escで閉じる
  document.getElementById('section').addEventListener('keydown', e => {
    if (e.key === 'ArrowDown') {
      const first = document.querySelector('#section-suggest .suggest-item');
      if (first) { e.preventDefault(); first.focus(); }
    } else if (e.key === 'Escape' && !e.isComposing) {
      closeSectionSuggest();
    }
  });
  document.getElementById('section-suggest').addEventListener('keydown', e => {
    const items = Array.from(document.querySelectorAll('#section-suggest .suggest-item'));
    const i = items.indexOf(document.activeElement);
    if (e.key === 'ArrowDown' && i < items.length - 1) { e.preventDefault(); items[i + 1].focus(); }
    if (e.key === 'ArrowUp') { e.preventDefault(); (i > 0 ? items[i - 1] : document.getElementById('section')).focus(); }
    if (e.key === 'Escape' && !e.isComposing) { closeSuggestAndFocusInput(); }
  });
  document.getElementById('section-wrap').addEventListener('focusout', e => {
    if (!document.getElementById('section-wrap').contains(e.relatedTarget)) closeSectionSuggest();
  });

  // ==========================================
  // 送信
  // ==========================================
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
    const nameInput = document.getElementById('name');
    const startInput = document.getElementById('start-date');
    const endInput = document.getElementById('end-date');
    const hoursInput = document.getElementById('hours');
    const startDate = startInput.value;
    const endDate = endInput.value;

    if (!nameInput.value.trim()) {
      showFormError('タスク内容を入力してください。', nameInput);
      return;
    }
    if (!startDate) {
      showFormError('開始日を入力してください。', startInput);
      return;
    }
    if (!endDate) {
      showFormError('終了日を入力してください。', endInput);
      return;
    }
    if (startDate > endDate) {
      showFormError('終了日は開始日と同じ日か、それより後にしてください。', endInput);
      return;
    }
    const hoursValue = hoursInput.value.trim();
    if (hoursValue !== '' && (!isFinite(Number(hoursValue)) || Number(hoursValue) < 0 || Number(hoursValue) > 9999)) {
      showFormError('想定工数は 0〜9999 の数字で入力してください。', hoursInput);
      return;
    }

    const selectedType = document.querySelector('input[name="task-type"]:checked').value;
    const selectedTokens = getSelectedTokens();

    // 個人を全員選び、グループを選んでいないときだけ「全員」として登録する
    const allMembersSelected = masterMembers.length > 0 &&
      document.querySelectorAll('.member-cb:checked').length === masterMembers.length &&
      document.querySelectorAll('.group-cb:checked').length === 0;
    let memberString = '未定';
    if (allMembersSelected) {
      memberString = '全員';
    } else if (selectedTokens.length > 0) {
      memberString = selectedTokens.join(', ');
    }

    pendingTask = {
      name: nameInput.value.trim(),
      type: selectedType,
      category: document.getElementById('category').value.trim(),
      section: document.getElementById('section').value.trim(),
      member: memberString,
      startDate: startDate,
      endDate: endDate,
      hours: hoursValue,
      status: document.getElementById('status').value,
      note: document.getElementById('note').value.trim()
    };

    // グループを選択している場合、グループメンバーを展開して重複チェック
    const resolvedTargetMembers = resolveTokensToMembers(selectedTokens);
    const warningMembers = checkOverlapsForMembers(pendingTask.startDate, pendingTask.endDate, resolvedTargetMembers);

    if (warningMembers.length > 0) {
      document.getElementById('warning-message').innerHTML = `
        <p style="margin: 0;"><b class="num">${escapeHtml(pendingTask.startDate)} 〜 ${escapeHtml(pendingTask.endDate)}</b> の期間に、次の担当者はすでに5件以上のタスクを持っています。</p>
        <ul class="num">${warningMembers.map(w => `<li>${escapeHtml(w.member)}（${w.count}件）</li>`).join('')}</ul>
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

        const tMembers = t.resolvedMembers || resolveTokensToMembers(String(t.member).split(/[,、]+/).map(s => s.trim()));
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
    const items = Array.from(document.querySelectorAll('#warning-modal button'));
    const i = items.indexOf(document.activeElement);
    if (e.shiftKey && i <= 0) { e.preventDefault(); items[items.length - 1].focus(); }
    else if (!e.shiftKey && i === items.length - 1) { e.preventDefault(); items[0].focus(); }
  });

  // 入力欄で Enter を押しても登録しない（登録は「登録する」ボタンだけ）。
  // 日本語の変換確定の Enter と、備考欄の改行には影響させない。
  document.getElementById('task-entry-form').addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.isComposing && e.target.tagName === 'INPUT') e.preventDefault();
  });

  let sending = false; // 二重送信の防止

  function executeAddTask() {
    closeWarningModal(false, false);
    if (sending || !pendingTask) return;

    const btn = document.getElementById('submit-btn');
    const task = pendingTask;
    const done = () => {
      sending = false;
      btn.disabled = false;
      btn.textContent = '登録する';
    };
    sending = true;
    btn.disabled = true;
    btn.textContent = '登録しています…';

    api('addTask', [task]).then(res => {
      done();
      if (res && res.success) {
        // 続けて登録するときの重なりチェックに使うため、登録した内容を手元の一覧に加える
        existingTasks.push(res.task || task);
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
      showFormError('通信エラーのため登録できませんでした。もう一度お試しください（' + (err && err.message ? err.message : err) + '）');
    });
  }

  function resetFormForNext() {
    document.getElementById('task-entry-form').reset();
    clearMemberSelection();
    hideFormError();
    document.getElementById('start-date').value = todayStr();
    document.getElementById('end-date').value = todayStr();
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
  document.getElementById('member-search').addEventListener('input', e => filterPicker(e.target.value));
  document.getElementById('picker-select-all').addEventListener('click', () => selectQuickMember('all'));
  document.getElementById('picker-clear').addEventListener('click', clearMemberSelection);
  document.getElementById('picker-done').addEventListener('click', () => closePicker());
  document.getElementById('member-panel').addEventListener('change', e => {
    if (e.target && (e.target.classList.contains('group-cb') || e.target.classList.contains('member-cb'))) {
      onSelectionChange();
    }
  });
  const sectionInputEl = document.getElementById('section');
  sectionInputEl.addEventListener('focus', openSectionSuggest);
  sectionInputEl.addEventListener('input', openSectionSuggest);
  const sectionSuggestEl = document.getElementById('section-suggest');
  sectionSuggestEl.addEventListener('mousedown', e => {
    if (e.target && e.target.closest('.suggest-item')) e.preventDefault();
  });
  sectionSuggestEl.addEventListener('click', e => {
    const item = e.target && e.target.closest('.suggest-item');
    if (item) pickSection(item.dataset.section);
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

  function escapeHtml(str) {
    if (str == null) return '';
    return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
})();
