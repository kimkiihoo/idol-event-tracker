(function () {
  'use strict';

  const Core = window.IdolCore;
  const $ = selector => document.querySelector(selector);
  const $$ = selector => Array.from(document.querySelectorAll(selector));

  const EVENT_TYPE_LABELS = {
    performance: '演出',
    bonus_only: '单独特典会',
    online_cheki: '电切',
    theme_homework: '宿题/主题',
    merch_only: '周边',
    off_meeting: 'off会',
    phone_photo: '手机合影',
    other: '其它活动',
  };

  const CREATABLE_EVENT_TYPE_LABELS = {
    performance: '演出',
    bonus_only: '单独特典会',
    online_cheki: '电切',
    theme_homework: '宿题/主题',
    merch_only: '周边',
    off_meeting: 'off会',
    other: '其它活动',
  };

  const ONLINE_EVENT_TYPES = new Set(['online_cheki', 'theme_homework', 'merch_only']);

  const escapeHtml = value =>
    String(value == null ? '' : value).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

  const formatCurrency = value => '¥' + Core.money(value);

  const getTodayDate = () => {
    const now = new Date();
    return now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0');
  };

  const generateId = () =>
    (window.crypto && window.crypto.randomUUID)
      ? window.crypto.randomUUID().replace(/-/g, '')
      : Date.now().toString(36) + Math.random().toString(36).slice(2);

  let ledgerState;
  let storageErrorMessage = '';
  let activeTab = 'home';
  let activePeriod = 'month';
  let anchorDate = getTodayDate();
  let customStartDate = getTodayDate().slice(0, 7) + '-01';
  let customEndDate = getTodayDate();
  let recordSearchQuery = '';
  let recordTypeFilter = '';
  let recordVenueFilter = '';
  let recordMemberFilter = '';
  let recordOrganizerFilter = '';
  let recordSortOrder = 'date_desc';
  let recordMediaFilter = 'all';
  let recordTagFilter = '';
  let recordDisplayLimit = 30;
  let unsavedCloseGuard = null;
  let toastTimerId;
  let modalHistoryStack = [];
  let activeModalNav = null;
  let isPoppingModal = false;
  let savedWindowScrollY = 0;
  let modalRenderSeq = 0;
  let windowScrollSeq = 0;
  let systemThemeListenerBound = false;

  const formatBytes = bytes => {
    const num = Math.max(0, Number(bytes) || 0);
    if (num < 1024) return num + ' B';
    if (num < 1024 * 1024) return (num / 1024).toFixed(1) + ' KB';
    if (num < 1024 * 1024 * 1024) return (num / (1024 * 1024)).toFixed(2) + ' MB';
    return (num / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
  };

  function showToast(message) {
    clearTimeout(toastTimerId);
    $('#toast').textContent = message;
    $('#toast').classList.remove('hidden');
    toastTimerId = setTimeout(() => $('#toast').classList.add('hidden'), 5000);
  }
  window.onNativeNotice = message => showToast(message);

  function showError(err) {
    const target = $('#modal').classList.contains('hidden') ? null : $('#form-error');
    if (target) {
      target.textContent = err.message;
      target.scrollIntoView({ block: 'nearest' });
    } else {
      showToast(err.message);
    }
  }

  function withErrorHandling(fn) {
    return function (event) {
      try {
        const result = fn(event);
        if (result && typeof result.then === 'function') result.catch(showError);
        return result;
      } catch (err) {
        showError(err);
      }
    };
  }

  function bindEvent(selector, eventType, handler) {
    const el = $(selector);
    if (el) el.addEventListener(eventType, withErrorHandling(handler));
  }

  function bindAllEvents(selector, eventType, handler) {
    $$(selector).forEach(el => el.addEventListener(eventType, withErrorHandling(event => handler(el, event))));
  }

  function readInputValue(id) {
    return $('#' + id).value.trim();
  }

  function normalizeSelectItems(mapOrEntries) {
    if (Array.isArray(mapOrEntries)) {
      return mapOrEntries.map(item => (Array.isArray(item)
        ? { value: String(item[0] == null ? '' : item[0]), label: String(item[1] == null ? '' : item[1]), search: String(item[1] == null ? '' : item[1]) }
        : { value: String(item.value == null ? '' : item.value), label: String(item.label == null ? item.value : item.label), search: String(item.search || item.label || item.value || '') }));
    }
    return Object.entries(mapOrEntries || {}).map(([key, label]) => ({
      value: String(key),
      label: String(label == null ? key : label),
      search: String(label == null ? key : label),
    }));
  }

  function renderSelectOptions(mapOrEntries, selectedValue) {
    const items = normalizeSelectItems(mapOrEntries);
    if (selectedValue && !items.some(item => item.value === selectedValue)) {
      items.push({ value: selectedValue, label: selectedValue, search: selectedValue });
    }
    return items.map(item =>
      '<option value="' + escapeHtml(item.value) + '"' + (item.value === selectedValue ? ' selected' : '') + '>' + escapeHtml(item.label) + '</option>'
    ).join('');
  }

  function renderSearchableSelect(label, id, mapOrEntries, selectedValue, placeholder) {
    return '<div class="searchable-select-wrap">' +
      '<label class="field"><span>' + label + '</span>' +
      '<input id="' + id + '-search" class="select-search" type="text" autocomplete="off" placeholder="' + escapeHtml(placeholder || '输入关键词或拼音筛选') + '">' +
      '<select id="' + id + '">' + renderSelectOptions(mapOrEntries, selectedValue) + '</select>' +
      '</label>' +
      '<div id="' + id + '-quick" class="history-options select-quick-list hidden"></div>' +
      '</div>';
  }

  function bindSearchableSelect(id, getItems, onChoose) {
    const selectEl = $('#' + id);
    const searchEl = $('#' + id + '-search');
    const quickEl = $('#' + id + '-quick');
    if (!selectEl || !searchEl) return () => {};

    const resolveItems = () => normalizeSelectItems(typeof getItems === 'function' ? getItems() : getItems);

    const refresh = () => {
      const allItems = resolveItems();
      const currentVal = selectEl.value;
      const query = searchEl.value.trim();
      const filtered = query
        ? allItems.filter(item => item.value === '' || Core.search({ name: item.search || item.label }, query, window.IdolPinyin))
        : allItems;
      const targetVal = filtered.some(item => item.value === currentVal)
        ? currentVal
        : ((query && filtered.find(item => item.value !== '') || filtered[0] || {}).value || '');
      selectEl.innerHTML = renderSelectOptions(filtered, targetVal);
      selectEl.value = targetVal;
      if (quickEl) {
        if (!query) {
          quickEl.classList.add('hidden');
          quickEl.innerHTML = '';
        } else {
          const picks = filtered.filter(item => item.value !== '').slice(0, 30);
          quickEl.classList.remove('hidden');
          quickEl.innerHTML = picks.map((item, idx) =>
            '<button type="button" data-select-pick="' + id + '" data-pick-index="' + idx + '">' + escapeHtml(item.label) + '</button>'
          ).join('') || '<p class="subtle">暂无匹配项</p>';
          bindAllEvents('[data-select-pick="' + id + '"]', 'click', btn => {
            const chosen = picks[Number(btn.dataset.pickIndex)];
            if (!chosen) return;
            searchEl.value = '';
            selectEl.innerHTML = renderSelectOptions(allItems, chosen.value);
            selectEl.value = chosen.value;
            quickEl.classList.add('hidden');
            quickEl.innerHTML = '';
            if (typeof selectEl.dispatch === 'function') selectEl.dispatch('change');
            else if (typeof selectEl.dispatchEvent === 'function' && typeof Event === 'function') selectEl.dispatchEvent(new Event('change'));
            if (onChoose) onChoose(chosen.value, chosen);
          });
        }
      }
    };

    let composing = false;
    bindEvent('#' + id + '-search', 'compositionstart', () => { composing = true; });
    bindEvent('#' + id + '-search', 'compositionend', () => { composing = false; refresh(); });
    bindEvent('#' + id + '-search', 'input', () => { if (!composing) refresh(); });
    return refresh;
  }

  function bindDebouncedSearch(selector, onSearch) {
    let composing = false;
    let timer = null;
    const useDebounce = typeof window.requestAnimationFrame === 'function';
    const trigger = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      onSearch(readInputValue(selector.slice(1)));
    };
    bindEvent(selector, 'compositionstart', () => { composing = true; });
    bindEvent(selector, 'compositionend', () => { composing = false; trigger(); });
    bindEvent(selector, 'input', () => {
      if (composing) return;
      if (useDebounce) {
        clearTimeout(timer);
        timer = setTimeout(trigger, 80);
      } else {
        trigger();
      }
    });
  }

  function createDirtyTracker(snapshotFn) {
    let initial = '';
    try { initial = JSON.stringify(snapshotFn()); } catch (_) {}
    return () => {
      try { return JSON.stringify(snapshotFn()) !== initial; }
      catch (_) { return true; }
    };
  }

  function renderInputField(label, id, value = '', type = 'text', extra = '') {
    return '<label class="field"><span>' + label + '</span><input id="' + id + '" type="' + type + '" value="' + escapeHtml(value) + '" ' + extra + '></label>';
  }

  function renderSelectField(label, id, optionsMap, selectedValue) {
    return '<label class="field"><span>' + label + '</span><select id="' + id + '">' + renderSelectOptions(optionsMap, selectedValue) + '</select></label>';
  }

  function renderTextareaField(label, id, value = '') {
    return '<label class="field"><span>' + label + '</span><textarea id="' + id + '">' + escapeHtml(value) + '</textarea></label>';
  }

  function renderEmptyState(message = '这一时段还没有记录') {
    return '<div class="empty">' + escapeHtml(message) + '</div>';
  }

  function renderDetailRow(label, value) {
    return '<div class="detail-line"><span>' + escapeHtml(label) + '</span><span>' + escapeHtml(value) + '</span></div>';
  }

  const isOnlineEventType = eventType => ONLINE_EVENT_TYPES.has(eventType);

  const appendCommaNames = (previousText, selectedName) => Core.names([].concat(Core.names(previousText), [selectedName])).join('，');

  function resetRecordFilters(overrides) {
    const cfg = overrides || {};
    recordSearchQuery = cfg.query || '';
    recordTypeFilter = cfg.type || '';
    recordVenueFilter = cfg.venue || '';
    recordMemberFilter = cfg.member || '';
    recordOrganizerFilter = cfg.organizer || '';
    recordSortOrder = cfg.sort || 'date_desc';
    recordMediaFilter = cfg.media || 'all';
    recordTagFilter = cfg.tag || '';
    recordDisplayLimit = 30;
  }

  function createStandaloneEvent(eventKind, date) {
    return eventKind === 'merch'
      ? { id: generateId(), date, event_name: '仅买周边', event_type: 'merch_only', standalone_merch: true, city: '-', venue: '线上购买', ticket_fee: 0, drink_fee: 0, interactions: [] }
      : { id: generateId(), date, event_name: '独立手机合影', event_type: 'phone_photo', standalone_phone: true, city: '-', venue: '-', ticket_fee: 0, drink_fee: 0, interactions: [] };
  }

  function getWindowScrollY() {
    if (typeof window.scrollY === 'number' && Number.isFinite(window.scrollY)) return window.scrollY;
    if (typeof window.pageYOffset === 'number' && Number.isFinite(window.pageYOffset)) return window.pageYOffset;
    const docEl = document.documentElement;
    return docEl && typeof docEl.scrollTop === 'number' ? docEl.scrollTop : 0;
  }

  // 在内容重绘或返回弹层后等待两帧再恢复滚动位置，兼容 WebView 异步布局完成时机
  function scheduleDoubleFrame(isCurrent, applyFn) {
    applyFn();
    if (typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(() => {
        if (!isCurrent()) return;
        applyFn();
        window.requestAnimationFrame(() => {
          if (isCurrent()) applyFn();
        });
      });
    }
  }

  function applyWindowScroll(y) {
    const target = Math.max(0, Number(y) || 0);
    const seq = windowScrollSeq;
    scheduleDoubleFrame(
      () => seq === windowScrollSeq,
      () => {
        if (typeof window.scrollTo === 'function') window.scrollTo(0, target);
        if (document.documentElement) document.documentElement.scrollTop = target;
      }
    );
  }

  function applySheetScroll(scrollTop) {
    const sheet = $('.sheet');
    if (!sheet) return;
    const target = Math.max(0, Number(scrollTop) || 0);
    const seq = modalRenderSeq;
    scheduleDoubleFrame(
      () => seq === modalRenderSeq && !$('#modal').classList.contains('hidden'),
      () => {
        const currentSheet = $('.sheet');
        if (currentSheet) currentSheet.scrollTop = target;
      }
    );
  }

  function captureModalFrame(nav) {
    const sheet = $('.sheet');
    let savedState;
    if (typeof nav.snapshot === 'function') {
      try { savedState = nav.snapshot(); } catch (_) {}
    }
    return Object.assign({}, nav, {
      scrollTop: sheet && typeof sheet.scrollTop === 'number' ? sheet.scrollTop : 0,
      detailsOpen: $$('#modal-body details').map(details => !!details.open),
      savedState,
    });
  }

  function restoreDetailsOpenState(detailsOpen) {
    if (!Array.isArray(detailsOpen) || !detailsOpen.length) return;
    const list = $$('#modal-body details');
    for (let i = 0; i < list.length && i < detailsOpen.length; i++) {
      list[i].open = !!detailsOpen[i];
    }
  }

  function hasPrevModal(key) {
    return modalHistoryStack.length > 0 && (!key || modalHistoryStack[modalHistoryStack.length - 1].key === key);
  }

  function syncModalBackButton() {
    const btn = $('#modal-back');
    if (btn) btn.classList.toggle('hidden', modalHistoryStack.length === 0);
  }

  function openModal(title, html, guardClose, navMeta) {
    const alreadyOpen = !$('#modal').classList.contains('hidden');
    const sheet = $('.sheet');
    const prevScrollTop = sheet && typeof sheet.scrollTop === 'number' ? sheet.scrollTop : 0;
    const prevDetailsOpen = alreadyOpen ? $$('#modal-body details').map(details => !!details.open) : null;
    if (!alreadyOpen) savedWindowScrollY = getWindowScrollY();

    const nextNav = navMeta && typeof navMeta.restore === 'function' ? navMeta : null;
    const sameKey = !!(alreadyOpen && activeModalNav && nextNav && nextNav.key === activeModalNav.key);
    if (!isPoppingModal && alreadyOpen && activeModalNav && !sameKey) {
      modalHistoryStack.push(captureModalFrame(activeModalNav));
      if (modalHistoryStack.length > 30) modalHistoryStack.shift();
    }
    // 编辑后重新进入同一父级详情页时，弹出旧帧防止返回栈出现重复页面
    if (!isPoppingModal && alreadyOpen && !activeModalNav && nextNav && modalHistoryStack.length && modalHistoryStack[modalHistoryStack.length - 1].key === nextNav.key) {
      modalHistoryStack.pop();
    }

    activeModalNav = nextNav;
    modalRenderSeq++;
    if (window.IdolPhotos && window.IdolPhotos.releaseVideos) window.IdolPhotos.releaseVideos($('#modal-body'));
    $('#modal-title').textContent = title;
    $('#modal-body').onclick = null;
    $('#modal-body').innerHTML = html;
    $('#modal').classList.remove('hidden');

    if (!isPoppingModal) {
      if (navMeta && navMeta.preserveScroll && alreadyOpen) {
        restoreDetailsOpenState(prevDetailsOpen);
        applySheetScroll(prevScrollTop);
      } else if (sheet) {
        sheet.scrollTop = 0;
      }
    }
    document.body.style.overflow = 'hidden';
    unsavedCloseGuard = guardClose || null;
    syncModalBackButton();
  }

  function askConfirm(opts, onYes) {
    const cfg = typeof opts === 'string' ? { message: opts } : Object.assign({}, opts);
    const box = $('#confirm-dialog');
    if (!box) {
      if (confirm(cfg.message)) onYes();
      return;
    }
    $('#confirm-title').textContent = cfg.title || '请确认';
    $('#confirm-message').textContent = cfg.message || '';
    const ok = $('#confirm-ok');
    const cancel = $('#confirm-cancel');
    ok.textContent = cfg.okText || '确认';
    cancel.textContent = cfg.cancelText || '取消';
    ok.classList.toggle('danger', !!cfg.danger);
    ok.classList.toggle('primary', !cfg.danger);
    box.classList.remove('hidden');
    cancel.onclick = () => box.classList.add('hidden');
    ok.onclick = () => {
      box.classList.add('hidden');
      onYes();
    };
  }

  function finishCloseModal() {
    if (window.IdolPhotos && window.IdolPhotos.releaseVideos) window.IdolPhotos.releaseVideos($('#modal-body'));
    modalHistoryStack = [];
    activeModalNav = null;
    modalRenderSeq++;
    syncModalBackButton();
    $('#modal').classList.add('hidden');
    document.body.style.overflow = '';
    unsavedCloseGuard = null;
    const scrollY = savedWindowScrollY;
    savedWindowScrollY = 0;
    if (scrollY > 0) {
      windowScrollSeq++;
      applyWindowScroll(scrollY);
    }
  }

  function popModal(force) {
    if (!modalHistoryStack.length) {
      closeModal(force);
      return;
    }
    const executePop = () => {
      while (modalHistoryStack.length) {
        const previous = modalHistoryStack.pop();
        unsavedCloseGuard = null;
        isPoppingModal = true;
        try {
          previous.restore(previous.savedState);
          isPoppingModal = false;
          restoreDetailsOpenState(previous.detailsOpen);
          applySheetScroll(previous.scrollTop);
          syncModalBackButton();
          return;
        } catch (_) {
          isPoppingModal = false;
        }
      }
      finishCloseModal();
    };
    if (!force && (typeof unsavedCloseGuard === 'function' ? unsavedCloseGuard() : unsavedCloseGuard)) {
      askConfirm({
        title: '放弃尚未保存的修改？',
        message: '当前填写或调整的内容还未保存，返回上一页后将不会保留。',
        okText: '放弃并返回',
        cancelText: '继续编辑',
        danger: true,
      }, executePop);
      return;
    }
    executePop();
  }

  function closeModal(force) {
    if (!force && (typeof unsavedCloseGuard === 'function' ? unsavedCloseGuard() : unsavedCloseGuard)) {
      askConfirm({
        title: '放弃尚未保存的修改？',
        message: '当前填写或调整的内容还未保存，关闭后将不会保留。',
        okText: '放弃修改',
        cancelText: '继续编辑',
        danger: true,
      }, finishCloseModal);
      return;
    }
    finishCloseModal();
  }

  bindEvent('#modal-back', 'click', () => popModal(false));
  bindEvent('#modal-close', 'click', () => closeModal(false));

  window.onNativeBack = () => {
    const confirmDialog = $('#confirm-dialog');
    if (confirmDialog && !confirmDialog.classList.contains('hidden')) {
      confirmDialog.classList.add('hidden');
      return true;
    }
    if (window.IdolPhotos && window.IdolPhotos.closeLightbox && window.IdolPhotos.closeLightbox()) return true;
    if (!$('#modal').classList.contains('hidden')) {
      if (modalHistoryStack.length) popModal(false);
      else closeModal(false);
      return true;
    }
    if (activeTab !== 'home') {
      navigate('home');
      return true;
    }
    return false;
  };

  function persistState(next) {
    let valid = Core.validateState(next);
    valid.updated_at = new Date().toISOString();
    const serialized = JSON.stringify(valid);
    if (window.AndroidBridge) {
      const result = JSON.parse(AndroidBridge.writeState(serialized));
      if (!result.ok) throw new Error(result.error || '保存失败，请重试');
      if (result.state) valid = Core.validateState(result.state);
    } else {
      localStorage.setItem('idol-previous', localStorage.getItem('idol-state') || '');
      localStorage.setItem('idol-state', serialized);
    }
    ledgerState = valid;
    storageErrorMessage = '';
    return true;
  }

  function commitEvent(event, isNew) {
    const next = Core.clone(ledgerState);
    const index = next.records.findIndex(record => record.id === event.id);
    event.updated_at = new Date().toISOString();
    if (index >= 0) next.records[index] = event;
    else if (isNew) next.records.push(event);
    else throw new Error('活动已不存在，请重新打开');
    persistState(next);
    render();
  }

  function getActiveRange() {
    if (activePeriod === 'custom') {
      Core.validDate(customStartDate);
      Core.validDate(customEndDate);
      if (customStartDate > customEndDate) throw new Error('开始日期不能晚于结束日期');
      return { start: customStartDate, end: customEndDate, label: customStartDate + ' 至 ' + customEndDate };
    }
    return Core.periodRange(activePeriod, anchorDate);
  }

  function filterRecordsByActiveRange(records) {
    const activeRange = getActiveRange();
    return activePeriod === 'all' ? records : Core.filterRecords(records, { start: activeRange.start, end: activeRange.end });
  }

  function renderPeriodBar() {
    const activeRange = getActiveRange();
    const periodTabs = Object.entries({ week: '周', month: '月', quarter: '季度', year: '年', all: '全部', custom: '自定义' })
      .map(([key, label]) => '<button data-period="' + key + '" class="' + (activePeriod === key ? 'active' : '') + '">' + label + '</button>')
      .join('');
    const body = activePeriod === 'all'
      ? '<div class="period-note">全部历史记录</div>'
      : activePeriod === 'custom'
        ? '<div class="filter-grid">' + renderInputField('开始日期', 'range-start', customStartDate, 'date') + renderInputField('结束日期', 'range-end', customEndDate, 'date') + '</div>'
        : '<div class="period-controls"><button id="prev-period" aria-label="上一时段">‹</button>' +
          '<input id="anchor" type="date" value="' + escapeHtml(anchorDate) + '" aria-label="选择日期">' +
          '<button id="next-period" aria-label="下一时段">›</button></div>' +
          '<div class="period-note">' + escapeHtml(activeRange.start) + ' — ' + escapeHtml(activeRange.end) + (activePeriod === 'week' ? ' · 周一至周日' : '') + '</div>';
    return '<div class="filters"><div class="segmented">' + periodTabs + '</div>' + body + '</div>';
  }

  function shiftPeriod(direction) {
    const date = new Date(anchorDate + 'T12:00:00');
    if (activePeriod === 'week') {
      date.setDate(date.getDate() + 7 * direction);
    } else if (activePeriod === 'month' || activePeriod === 'quarter') {
      date.setDate(1);
      date.setMonth(date.getMonth() + (activePeriod === 'quarter' ? 3 : 1) * direction);
    } else {
      date.setDate(1);
      date.setMonth(0);
      date.setFullYear(date.getFullYear() + direction);
    }
    anchorDate = date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0');
    recordDisplayLimit = 30;
    render();
  }

  function bindPeriodControls() {
    bindAllEvents('[data-period]', 'click', el => {
      activePeriod = el.dataset.period;
      recordDisplayLimit = 30;
      render();
    });
    bindEvent('#anchor', 'change', () => {
      anchorDate = Core.validDate(readInputValue('anchor'));
      recordDisplayLimit = 30;
      render();
    });
    bindEvent('#prev-period', 'click', () => shiftPeriod(-1));
    bindEvent('#next-period', 'click', () => shiftPeriod(1));
    bindEvent('#range-start', 'change', () => {
      const value = Core.validDate(readInputValue('range-start'));
      if (value > customEndDate) throw new Error('开始日期不能晚于结束日期');
      customStartDate = value;
      render();
    });
    bindEvent('#range-end', 'change', () => {
      const value = Core.validDate(readInputValue('range-end'));
      if (value < customStartDate) throw new Error('结束日期不能早于开始日期');
      customEndDate = value;
      render();
    });
  }

  function renderOrganizerBadges(event) {
    const orgs = Core.eventOrganizers(event);
    if (!orgs.length || !window.IdolPeople || !window.IdolPeople.avatar) return '';
    const ctx = { esc: escapeHtml, C: Core, state: ledgerState };
    return '<div class="event-organizers">' + orgs.map(name => {
      const profile = Core.isGroupHost(ledgerState, name)
        ? Core.groupProfile(ledgerState, name)
        : Core.organizerProfile(ledgerState, name);
      return '<span class="organizer-badge">' + window.IdolPeople.avatar(ctx, profile, 'sm') + '<span>' + escapeHtml(name) + '</span></span>';
    }).join('') + '</div>';
  }

  function renderEventCard(event) {
    const targetNames = Array.from(new Set((event.interactions || []).map(item => Core.itemName(item)).filter(Boolean)));
    const locationText = [event.city, event.venue].filter(text => text && text !== '-').join(' · ') || '未填写场地';
    return '<article class="card event click" data-event="' + escapeHtml(event.id) + '">' +
      '<div class="row"><span class="tag">' + escapeHtml(EVENT_TYPE_LABELS[event.event_type] || event.event_type) + '</span><small>' + escapeHtml(event.date) + '</small></div>' +
      '<div class="row" style="margin-top:10px"><h3>' + escapeHtml(event.event_name || '未命名活动') + '</h3><span class="amount">' + formatCurrency(Core.eventTotal(event)) + '</span></div>' +
      '<div class="meta">' + escapeHtml(locationText) + '</div>' +
      renderOrganizerBadges(event) +
      (targetNames.length ? '<div class="names">' + escapeHtml(targetNames.slice(0, 5).join(' / ')) + (targetNames.length > 5 ? ' 等' : '') + '</div>' : '') +
      '<div class="foot"><small>' + event.interactions.length + ' 条消费明细</small><span class="muted">查看 / 补记 ›</span></div>' +
      '</article>';
  }

  function bindEventCards() {
    bindAllEvents('[data-event]', 'click', el => showEvent(el.dataset.event));
  }

  function renderOverviewMetric(kind, label, value) {
    return '<button class="overview-metric" data-overview-detail="' + kind + '"><strong>' + value + '</strong><small>' + label + ' ›</small></button>';
  }

  function renderItemAvatars(item) {
    if (!item || !window.IdolPeople || !window.IdolPeople.avatar) return '';
    const ctx = { esc: escapeHtml, C: Core, state: ledgerState };
    const itemKind = Core.kind(item);
    if (itemKind === 'merch' || itemKind === 'special_drink') {
      const memberIds = Core.linkedMemberIds(item, ledgerState);
      if (memberIds.length) {
        return '<div class="avatar-stack">' + memberIds.map(id => window.IdolPeople.avatar(ctx, Core.resolveMember(ledgerState, id))).join('') + '</div>';
      }
      const groupList = Core.itemGroups(item, ledgerState, null);
      if (groupList.length) {
        return '<div class="avatar-stack">' + groupList.slice(0, 3).map(groupName => window.IdolPeople.avatar(ctx, Core.groupProfile(ledgerState, groupName))).join('') + '</div>';
      }
      return '';
    }
    if (Core.isGroupItem(item)) {
      return '<div class="avatar-stack">' + window.IdolPeople.avatar(ctx, Core.groupProfile(ledgerState, Core.itemName(item))) + '</div>';
    }
    const ids = Core.participantIds(item);
    if (!ids.length) return '';
    return '<div class="avatar-stack">' + ids.map(id => window.IdolPeople.avatar(ctx, Core.resolveMember(ledgerState, id))).join('') + '</div>';
  }

  function bindInteractiveCards(selector, onOpen) {
    bindAllEvents(selector, 'click', (element, event) => {
      if (event && event.target && typeof event.target.closest === 'function' && event.target.closest('[data-row-media-event]')) return;
      onOpen(element);
    });
    bindAllEvents(selector, 'keydown', (element, event) => {
      if (!event || (event.key !== 'Enter' && event.key !== ' ')) return;
      if (event.target && typeof event.target.closest === 'function' && event.target.closest('[data-row-media-event]')) return;
      if (typeof event.preventDefault === 'function') event.preventDefault();
      onOpen(element);
    });
    bindAllEvents('[data-row-media-event]', 'click', (element, event) => {
      if (event && typeof event.stopPropagation === 'function') event.stopPropagation();
      if (window.IdolPhotos && window.IdolPhotos.openItemMedia) {
        window.IdolPhotos.openItemMedia(peopleContext(), element.dataset.rowMediaEvent, Number(element.dataset.rowMediaItem));
      }
    });
  }

  function showOverviewDetail(kind, records, label, restoredState) {
    const titles = {
      total: '总支出',
      events: '活动记录',
      performances: '演出场次',
      benefits: '特典',
      phone: '手机合影',
      days: '有记录的日期',
      ticket: '门票',
      drink: 'Drink代',
      merch: '周边',
      special_drink: '特调',
    };
    const sourceRecords = typeof records === 'function' ? records() : records;
    const rows = [];
    for (const event of sourceRecords) {
      if (kind === 'performances' && event.event_type !== 'performance') continue;
      if (['benefits', 'phone', 'merch', 'special_drink'].includes(kind) || kind.startsWith('form.')) {
        for (const item of event.interactions) {
          const itemKind = Core.kind(item);
          const isProd = itemKind === 'merch' || itemKind === 'special_drink';
          const phone = Core.isPhone(item, event);
          if (kind === 'benefits' && (isProd || phone)) continue;
          if (kind === 'phone' && !phone) continue;
          if (kind === 'merch' && itemKind !== 'merch') continue;
          if (kind === 'special_drink' && itemKind !== 'special_drink') continue;
          if (kind.startsWith('form.') && (isProd || phone || Core.form(item, event.event_type, event) !== kind.slice(5))) continue;
          rows.push({ event, item, cost: Core.itemTotal(item) });
        }
      } else {
        const cost = kind === 'ticket' ? Core.cents(event.ticket_fee) : kind === 'drink' ? Core.cents(event.drink_fee) : Core.eventTotal(event);
        if ((kind === 'drink' && !cost) || (kind === 'ticket' && !cost && !(event.ticket_quantity > 0))) continue;
        rows.push({ event, cost });
      }
    }

    let visible = restoredState && Number(restoredState.visible) > 0 ? Number(restoredState.visible) : 30;
    const unit = kind === 'merch' ? ' 件' : kind === 'special_drink' ? ' 杯' : ' 张';
    const badgeCtx = { esc: escapeHtml, C: Core, state: ledgerState };
    const benefitLabels = Core.benefitTypes(ledgerState);

    function paint(keepScroll) {
      const total = rows.reduce((sum, row) => sum + row.cost, 0);
      const count = rows.reduce((sum, row) => sum + (row.item ? Core.count(row.item) : 1), 0);
      const days = new Set(rows.map(row => row.event.date)).size;
      const listHtml = rows.slice(0, visible).map(row => {
        const faces = row.item ? renderItemAvatars(row.item) : '';
        const title = escapeHtml(row.item ? Core.itemName(row.item) : row.event.event_name);
        const heading = faces ? '<div class="item-member">' + faces + '<strong>' + title + '</strong></div>' : '<strong>' + title + '</strong>';
        const attachments = row.item ? row.item.attachments : row.event.attachments;
        const itemIdx = row.item ? row.event.interactions.indexOf(row.item) : -1;
        const badge = window.IdolPeople && window.IdolPeople.mediaBadge
          ? window.IdolPeople.mediaBadge(badgeCtx, attachments, row.event.id, itemIdx)
          : '';
        const meta = '<p>' + escapeHtml(row.event.date + ' · ' + (row.item ? row.event.event_name : [row.event.city, row.event.venue].filter(Boolean).join(' · '))) + '</p>' +
          (row.item ? '<p>' + Core.count(row.item) + unit + '</p>' : '');
        return '<div class="interaction-card interaction-card-shell" data-detail-event="' + escapeHtml(row.event.id) + '" role="button" tabindex="0">' +
          '<div class="row">' + heading + '<strong class="nowrap">' + formatCurrency(row.cost) + '</strong></div>' +
          '<div class="interaction-card-lower"><div class="interaction-card-body">' + meta + '</div>' + badge + '</div></div>';
      }).join('');

      openModal(
        (titles[kind] || benefitLabels[kind.slice(5)] || '消费') + ' · 详情',
        '<p class="subtle">' + escapeHtml(label || '全部历史') + ' · 按活动日期</p>' +
          '<div class="card">' +
          renderDetailRow('金额合计', formatCurrency(total)) +
          renderDetailRow('记录数', rows.length + ' 条') +
          (rows.some(row => row.item) ? renderDetailRow('数量合计', count + unit) : renderDetailRow('有记录的日期', days + ' 天')) +
          '</div>' +
          listHtml +
          (rows.length ? '' : renderEmptyState('本时段暂无记录')) +
          (rows.length > visible ? '<button id="more-overview-detail" class="outline" style="width:100%">再显示 30 条</button>' : ''),
        false,
        {
          key: 'overview:' + kind + ':' + (label || ''),
          snapshot: () => ({ visible }),
          preserveScroll: !!keepScroll,
          restore: saved => showOverviewDetail(kind, records, label, saved),
        }
      );

      bindInteractiveCards('[data-detail-event]', element => showEvent(element.dataset.detailEvent));
      bindEvent('#more-overview-detail', 'click', () => {
        visible += 30;
        paint(true);
      });
    }
    paint();
  }

  function renderHome() {
    const month = getTodayDate().slice(0, 7);
    const monthRecords = ledgerState.records.filter(event => event.date.startsWith(month));
    const summary = Core.stats(monthRecords);
    const budget = Core.budgetForMonth(ledgerState.config, month);
    const remaining = budget - summary.total;
    const homeCosts = [
      ['ticket', '门票', summary.ticket],
      ['drink', 'Drink代', summary.drink],
      ['benefits', '特典', summary.benefit],
      ...(summary.phone || summary.phoneCount ? [['phone', '手机合影', summary.phone]] : []),
      ...(summary.specialDrink || summary.specialDrinkCount ? [['special_drink', '特调', summary.specialDrink]] : []),
      ['merch', '周边', summary.merch],
    ];
    const budgetProgressHtml = budget
      ? '<div class="budget-track"><i class="' + (remaining < 0 ? 'over' : '') + '" style="width:' + Math.min(100, summary.total / budget * 100) + '%"></i></div>'
      : '';

    return '<div class="intro"><p>' + escapeHtml(month) + ' · 本月手账</p></div>' +
      '<div class="home-columns">' +
      '<section class="hero"><small>本月总支出</small>' +
      '<button class="value overview-metric" data-overview-detail="total" aria-label="查看总支出详情"><span>¥ </span>' + Core.money(summary.total) + ' ›</button>' +
      '<div class="hero-grid">' +
      renderOverviewMetric('events', '活动记录', summary.eventCount) +
      renderOverviewMetric('performances', '演出场次', summary.eventTypes.performance || 0) +
      renderOverviewMetric('benefits', '特典张', summary.ticketCount) +
      '</div><div class="separator"></div>' +
      '<div class="row"><small>' + (budget ? '月预算 ' + formatCurrency(budget) : '尚未设置月预算') + '</small>' +
      '<small>' + (budget ? (remaining >= 0 ? '剩余 ' + formatCurrency(remaining) : '超出 ' + formatCurrency(-remaining)) : '在设置页设置') + '</small></div>' +
      budgetProgressHtml + '</section>' +
      '<section><div class="section-title"><h3>本月消费</h3></div><div class="card">' +
      homeCosts.map(([kind, label, value]) => '<button class="overview-cost" data-overview-detail="' + kind + '">' + renderDetailRow(label, formatCurrency(value) + ' ›') + '</button>').join('') +
      '</div><button id="month-stats" class="outline" style="margin-top:12px;width:100%">打开本月详细统计 ↗</button></section>' +
      '</div>' +
      '<div class="section-title row"><h3>最近的相见</h3><button class="text" id="all-records">全部 ' + ledgerState.records.length + ' 条 ›</button></div>' +
      ledgerState.records.slice(0, 5).map(renderEventCard).join('') +
      (ledgerState.records.length ? '' : renderEmptyState('还没有记录，点右上角记下第一场活动'));
  }

  function rankedOptions(records, getKeys, allLabel, labelFor) {
    const counts = new Map();
    for (const event of records) {
      const seen = new Set();
      for (const raw of getKeys(event)) {
        const key = raw == null ? '' : String(raw);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        let row = counts.get(key);
        if (!row) {
          row = { key, label: String(labelFor ? labelFor(key) : key), count: 0, latest: '' };
          counts.set(key, row);
        }
        row.count++;
        if ((event.date || '') > row.latest) row.latest = event.date || '';
      }
    }
    const sorted = Array.from(counts.values()).sort((a, b) =>
      b.count - a.count || String(b.latest || '').localeCompare(String(a.latest || '')) || a.label.localeCompare(b.label, 'zh')
    );
    return [['', allLabel], ...sorted.map(row => [row.key, row.label])];
  }

  function renderRecords() {
    const scoped = filterRecordsByActiveRange(ledgerState.records);
    const typeOpts = rankedOptions(scoped, event => [event.event_type || 'performance'], '全部活动类型', key => EVENT_TYPE_LABELS[key] || key);
    const venueOpts = rankedOptions(scoped, event => (event.venue && event.venue !== '-' ? [event.venue] : []), '全部场地');
    const memberOpts = rankedOptions(
      scoped,
      event => (event.interactions || []).flatMap(item => Core.linkedMemberIds(item, ledgerState)),
      '全部成员',
      id => Core.memberLabel(Core.resolveMember(ledgerState, id), ledgerState)
    );
    const organizerOpts = rankedOptions(
      scoped,
      event => [...Core.eventOrganizers(event), ...(event.interactions || []).flatMap(item => Core.names(item.merch_organizers))],
      '全部主办'
    );
    const tagOpts = rankedOptions(scoped, event => Core.names(event.tags), '全部标签');

    if (recordTypeFilter && !typeOpts.some(([key]) => key === recordTypeFilter)) recordTypeFilter = '';
    if (recordVenueFilter && !venueOpts.some(([key]) => key === recordVenueFilter)) recordVenueFilter = '';
    if (recordMemberFilter && !memberOpts.some(([key]) => key === recordMemberFilter)) recordMemberFilter = '';
    if (recordOrganizerFilter && !organizerOpts.some(([key]) => key === recordOrganizerFilter)) recordOrganizerFilter = '';
    if (recordTagFilter && !tagOpts.some(([key]) => key === recordTagFilter)) recordTagFilter = '';

    return '<div class="intro"><h1>活动记录</h1></div>' +
      renderPeriodBar() +
      '<div class="filter-grid">' +
      renderSelectField('活动类型', 'event-type', typeOpts, recordTypeFilter) +
      renderSelectField('场地', 'record-venue', venueOpts, recordVenueFilter) +
      renderSelectField('成员', 'record-member', memberOpts, recordMemberFilter) +
      renderSelectField('主办方', 'record-organizer', organizerOpts, recordOrganizerFilter) +
      '</div>' +
      '<input id="search" class="search search-below-filters" placeholder="搜索活动、成员、场地、主办或拼音" value="' + escapeHtml(recordSearchQuery) + '">' +
      '<div class="filter-grid record-extra-bar">' +
      renderSelectField('排序方式', 'record-sort', { date_desc: '最新日期在前', date_asc: '最早日期在前', cost_desc: '金额由高到低', cost_asc: '金额由低到高' }, recordSortOrder) +
      renderSelectField('媒体附件', 'record-media', { all: '全部记录', any: '仅含照片/视频', video: '仅含视频' }, recordMediaFilter) +
      (tagOpts.length > 1 ? renderSelectField('标签', 'record-tag', tagOpts, recordTagFilter) : '') +
      '</div>' +
      '<div id="records-results"></div>';
  }

  function renderRecordResults() {
    const rows = Core.filterRecords(filterRecordsByActiveRange(ledgerState.records), {
      state: ledgerState,
      query: recordSearchQuery,
      type: recordTypeFilter,
      venue: recordVenueFilter,
      member: recordMemberFilter,
      organizer: recordOrganizerFilter,
      tag: recordTagFilter,
      hasMedia: recordMediaFilter,
      sort: recordSortOrder,
      pinyin: window.IdolPinyin,
    });
    $('#records-results').innerHTML =
      '<div class="filter-hint">共 ' + rows.length + ' 条 · 合计 ' + formatCurrency(Core.stats(rows).total) + '</div>' +
      rows.slice(0, recordDisplayLimit).map(renderEventCard).join('') +
      (rows.length > recordDisplayLimit ? '<button id="load-more" class="outline" style="width:100%">再显示 30 条</button>' : '') +
      (rows.length ? '' : renderEmptyState());
    bindEventCards();
    bindEvent('#load-more', 'click', () => {
      recordDisplayLimit += 30;
      renderRecordResults();
    });
  }

  function lastBackupTime() {
    return window.AndroidBridge
      ? (AndroidBridge.lastExportTime ? Number(AndroidBridge.lastExportTime()) : 0)
      : Number(localStorage.getItem('idol-last-export') || 0);
  }

  function backupTimeLabel() {
    const timestamp = lastBackupTime();
    return timestamp ? '最近完整备份导出 ' + new Date(timestamp).toLocaleString('zh-CN') : '';
  }
  window.onNativeExported = () => {
    if (activeTab === 'backup') render();
  };

  function showFootprintDetail(which, name, city, restoredState) {
    const rows = filterRecordsByActiveRange(ledgerState.records).filter(event =>
      which === 'cities' ? event.city === name : event.venue === name && (event.city || '未知城市') === city
    );
    let visible = restoredState && Number(restoredState.visible) > 0 ? Number(restoredState.visible) : 30;

    function paint(keepScroll) {
      openModal(
        name + ' · 足迹详情',
        '<p class="subtle">' + escapeHtml(getActiveRange().label) + ' · 按活动日期</p>' +
          '<div class="card">' + renderDetailRow('活动次数', rows.length + ' 次') + renderDetailRow('支出合计', formatCurrency(Core.stats(rows).total)) + '</div>' +
          rows.slice(0, visible).map(renderEventCard).join('') +
          (rows.length ? '' : renderEmptyState()) +
          (rows.length > visible ? '<button id="more-footprint" class="outline">再显示 30 条</button>' : ''),
        false,
        {
          key: 'footprint:' + which + ':' + name + ':' + (city || ''),
          snapshot: () => ({ visible }),
          preserveScroll: !!keepScroll,
          restore: saved => showFootprintDetail(which, name, city, saved),
        }
      );
      bindEventCards();
      bindEvent('#more-footprint', 'click', () => {
        visible += 30;
        paint(true);
      });
    }
    paint();
  }

  function renderUiIcon(body) {
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + body + '</svg>';
  }

  function renderBackup() {
    const icons = {
      pref: renderUiIcon('<path d="M4 7h10M18 7h2M14 4.5v5M4 17h4M12 17h8M8 14.5v5"/>'),
      price: renderUiIcon('<path d="M12.5 4H6a2 2 0 0 0-2 2v6.5a2 2 0 0 0 .6 1.4l6.5 6.5a2 2 0 0 0 2.8 0l6.5-6.5a2 2 0 0 0 0-2.8L13.9 4.6a2 2 0 0 0-1.4-.6z"/><circle cx="8.5" cy="8.5" r="1.2" fill="currentColor" stroke="none"/>'),
      member: renderUiIcon('<circle cx="12" cy="8.2" r="3.4"/><path d="M5.2 19.6a6.8 6.8 0 0 1 13.6 0"/>'),
      group: renderUiIcon('<circle cx="9.2" cy="8.8" r="2.9"/><path d="M3.8 19a5.4 5.4 0 0 1 10.8 0"/><circle cx="16.4" cy="9.6" r="2.2"/><path d="M16.4 13.8a4 4 0 0 1 4 4.2"/>'),
      org: renderUiIcon('<rect x="4" y="5" width="16" height="15" rx="2.8"/><path d="M8.5 10h2M13.5 10h2M8.5 14h2M13.5 14h2M10.5 20v-2.6a1.5 1.5 0 0 1 3 0V20"/>'),
      budget: renderUiIcon('<rect x="3.5" y="6" width="17" height="12.5" rx="2.8"/><path d="M15.5 12.2h5M3.5 9.5h17"/>'),
      loc: renderUiIcon('<path d="M12 21s-6-5.4-6-10.2a6 6 0 0 1 12 0C18 15.6 12 21 12 21z"/><circle cx="12" cy="10.8" r="2.1"/>'),
      csv: renderUiIcon('<rect x="4" y="4" width="16" height="16" rx="2.8"/><path d="M4 9.5h16M4 14.5h16M9.5 4v16"/>'),
      exp: renderUiIcon('<path d="M12 14.5V4.5m0 0l-3.8 3.8M12 4.5l3.8 3.8M4.5 14.8v2.7A2 2 0 0 0 6.5 19.5h11a2 2 0 0 0 2-2v-2.7"/>'),
      imp: renderUiIcon('<path d="M12 4.5v10m0 0l-3.8-3.8M12 14.5l3.8-3.8M4.5 14.8v2.7A2 2 0 0 0 6.5 19.5h11a2 2 0 0 0 2-2v-2.7"/>'),
      undo: renderUiIcon('<path d="M4.5 11.5A7.5 7.5 0 1 1 6.7 16.8"/><path d="M4.5 6.8v4.7h4.7"/>'),
    };
    const renderShortcut = (id, iconKey, label) =>
      '<button id="' + id + '" class="outline"><span class="shortcut-ico" aria-hidden="true">' + icons[iconKey] + '</span><span>' + label + '</span></button>';

    return '<div class="intro"><h1>设置</h1></div>' +
      '<div class="settings-shortcuts">' +
      renderShortcut('backup-preferences', 'pref', '显示设置') +
      renderShortcut('backup-pricing', 'price', '价格与特典') +
      renderShortcut('backup-members', 'member', '管理成员') +
      renderShortcut('backup-groups', 'group', '管理团体') +
      renderShortcut('backup-organizers', 'org', '管理事务所') +
      renderShortcut('backup-locations', 'loc', '管理城市场地') +
      renderShortcut('backup-budget', 'budget', '预算管理') +
      '</div>' +
      '<p class="subtle" id="last-backup-time">' + escapeHtml(backupTimeLabel()) + '</p>' +
      '<div class="card"><div class="hero-grid backup-counts">' +
      '<div><strong>' + ledgerState.records.length + '</strong><small>条活动</small></div>' +
      '<div><strong>' + Core.stats(ledgerState.records).interactionCount + '</strong><small>条明细</small></div>' +
      '</div><p class="subtle">本机离线保存 · 每次保存自动保留最近 5 份本地快照。</p>' +
      '<div id="storage-stats-panel" class="storage-stats-panel"></div></div>' +
      '<div class="stack" style="margin-top:16px">' +
      '<button id="export-full" class="backup-action"><span class="symbol" aria-hidden="true">' + icons.exp + '</span><span><strong>导出完整备份</strong><small>保存 ZIP 备份，包含活动、照片、设置与头像，上限 10 GB</small></span></button>' +
      '<button id="export-csv" class="backup-action"><span class="symbol" aria-hidden="true">' + icons.csv + '</span><span><strong>导出 CSV 表格</strong><small>导出 UTF-8 账单表格（按活动或按明细），便于 Excel 对账整理</small></span></button>' +
      '<button id="import" class="backup-action"><span class="symbol" aria-hidden="true">' + icons.imp + '</span><span><strong>导入备份</strong><small>仅支持导入 v1.2.0 及以上版本的手机完整备份（ZIP / JSON）</small></span></button>' +
      '<button id="restore-previous" class="backup-action"><span class="symbol" aria-hidden="true">' + icons.undo + '</span><span><strong>恢复历史版本</strong><small>从最近保存的本地快照中预览并恢复，误删或误改时使用</small></span></button>' +
      '</div>' +
      '<p class="subtle">偶像活动手账 ' + escapeHtml(Core.APP_VERSION) + ' · 离线版 · 适用于 Android 8.0 及以上</p>';
  }

  function renderStorageStatsPanel() {
    const panel = $('#storage-stats-panel');
    if (!panel) return;
    if (!window.AndroidBridge || typeof AndroidBridge.getStorageStats !== 'function') {
      panel.innerHTML = '';
      return;
    }
    try {
      const stats = JSON.parse(AndroidBridge.getStorageStats());
      if (!stats || !stats.ok) return;
      const summaryText = '本机媒体 ' + stats.imageCount + ' 张照片 · ' + stats.videoCount + ' 个视频 · 占用 ' + formatBytes(stats.totalBytes) +
        (stats.unusedCount > 0 ? '（含未引用冗余 ' + stats.unusedCount + ' 项 / ' + formatBytes(stats.unusedBytes) + '）' : ' · 暂无冗余文件');
      panel.innerHTML = '<div class="storage-stats-row"><small>' + escapeHtml(summaryText) + '</small>' +
        (stats.unusedCount > 0 && stats.gcSafe ? '<button id="cleanup-media" class="outline compact">清理未引用媒体</button>' : '') +
        '</div>';
      bindEvent('#cleanup-media', 'click', () => {
        askConfirm({
          title: '清理未引用媒体',
          message: '将清理已不再被当前账本或近 5 份历史快照引用的 ' + stats.unusedCount + ' 项媒体与缓存（约 ' + formatBytes(stats.unusedBytes) + '），不会影响任何已保存记录。',
          okText: '确认清理',
          danger: true,
        }, () => {
          const res = JSON.parse(AndroidBridge.cleanupUnusedMedia());
          if (!res.ok) throw new Error(res.error || '清理失败');
          renderStorageStatsPanel();
          showToast('已清理 ' + res.deletedCount + ' 项未引用媒体，释放 ' + formatBytes(res.freedBytes));
        });
      });
    } catch (_) {}
  }

  function selectStatsSection(section) {
    window.IdolPeople.setSection(section);
    activePeriod = section === 'overview' ? 'month' : 'all';
    anchorDate = getTodayDate();
    render();
  }

  function navigate(targetTab, section) {
    if (targetTab === 'stats' && (activeTab !== 'stats' || section)) {
      const targetSection = section || 'members';
      window.IdolPeople.setSection(targetSection);
      activePeriod = targetSection === 'overview' ? 'month' : 'all';
      anchorDate = getTodayDate();
    }
    windowScrollSeq++;
    activeTab = targetTab;
    render();
    window.scrollTo(0, 0);
  }

  function render() {
    applyAppearance();
    if (storageErrorMessage) {
      renderStorageError();
      return;
    }
    $('.app-header').classList.toggle('hidden', activeTab !== 'home');
    $$('#nav button').forEach(btn => btn.classList.toggle('active', btn.dataset.tab === activeTab));

    if (activeTab === 'home') {
      $('#main').innerHTML = renderHome();
    } else if (activeTab === 'records') {
      $('#main').innerHTML = renderRecords();
    } else if (activeTab === 'backup') {
      $('#main').innerHTML = renderBackup();
    } else if (activeTab === 'photos') {
      const ctx = peopleContext();
      $('#main').innerHTML = window.IdolPhotos.page(ctx);
      window.IdolPhotos.bindPage(ctx);
    } else {
      const ctx = peopleContext();
      $('#main').innerHTML = window.IdolPeople.navigation() + renderPeriodBar() + window.IdolPeople.render(ctx);
      window.IdolPeople.bind(ctx);
    }

    bindPeriodControls();
    bindEventCards();
    bindAllEvents('[data-overview-detail]', 'click', element => {
      const currentMonth = getTodayDate().slice(0, 7);
      showOverviewDetail(element.dataset.overviewDetail, () => ledgerState.records.filter(event => event.date.startsWith(currentMonth)), currentMonth);
    });
    bindEvent('#month-stats', 'click', () => {
      activePeriod = 'month';
      anchorDate = getTodayDate();
      navigate('stats', 'overview');
    });
    bindEvent('#all-records', 'click', () => {
      activePeriod = 'all';
      resetRecordFilters();
      navigate('records');
    });

    if (activeTab === 'records') {
      renderRecordResults();
      bindDebouncedSearch('#search', value => {
        recordSearchQuery = value;
        recordDisplayLimit = 30;
        renderRecordResults();
      });
      for (const [selector, setter] of [
        ['#event-type', value => { recordTypeFilter = value; }],
        ['#record-venue', value => { recordVenueFilter = value; }],
        ['#record-member', value => { recordMemberFilter = value; }],
        ['#record-organizer', value => { recordOrganizerFilter = value; }],
        ['#record-sort', value => { recordSortOrder = value || 'date_desc'; }],
        ['#record-media', value => { recordMediaFilter = value || 'all'; }],
        ['#record-tag', value => { recordTagFilter = value; }],
      ]) {
        bindEvent(selector, 'change', () => {
          setter(readInputValue(selector.slice(1)));
          recordDisplayLimit = 30;
          renderRecordResults();
        });
      }
    }
    if (activeTab === 'backup') {
      bindBackupActions();
      renderStorageStatsPanel();
    }
  }

  function statsContext() {
    return {
      C: Core,
      state: ledgerState,
      records: filterRecordsByActiveRange(ledgerState.records),
      range: getActiveRange(),
      periodKind: activePeriod,
      anchor: anchorDate,
      esc: escapeHtml,
      money: formatCurrency,
      onMember: showMember,
      onGroup: name => window.IdolPeople.showGroup(peopleContext(), name, 'activity'),
      onOrganizer: name => window.IdolPeople.showOrganizer(peopleContext(), name),
      onLocation: (which, name, city) => showFootprintDetail(which, name, city),
      onDetail: kind => showOverviewDetail(kind, () => filterRecordsByActiveRange(ledgerState.records), getActiveRange().label),
      onFilter: type => {
        resetRecordFilters({ type });
        navigate('records');
      },
      onPeriod: (nextPeriod, nextAnchor) => {
        activePeriod = nextPeriod;
        anchorDate = nextAnchor || anchorDate;
        render();
      },
      onCustom: (start, end) => {
        customStartDate = start;
        customEndDate = end;
        activePeriod = 'custom';
        render();
      },
      notify: showToast,
    };
  }

  function peopleContext() {
    const ctx = statsContext();
    return Object.assign(ctx, {
      on: bindEvent,
      allOn: bindAllEvents,
      field: renderInputField,
      select: renderSelectField,
      searchableSelect: renderSearchableSelect,
      bindSearchableSelect,
      dirtyTracker: createDirtyTracker,
      textArea: renderTextareaField,
      detailLine: renderDetailRow,
      modal: openModal,
      closeModal,
      popModal,
      hasPrevModal,
      fresh: peopleContext,
      askConfirm,
      read: readInputValue,
      empty: renderEmptyState,
      persist: persistState,
      historyPicker,
      bindHistory,
      rerender: render,
      onSection: selectStatsSection,
      onEvent: showEvent,
      uid: generateId,
      onQuick: quickMember,
      onEditEvent: editEvent,
      onEditItem: editItem,
      onFilterOrganizer: organizer => {
        resetRecordFilters({ organizer });
        activePeriod = 'all';
        navigate('records');
      },
      onRenameOrganizer: (oldName, newName) => {
        if (recordOrganizerFilter === oldName) recordOrganizerFilter = newName;
      },
      renderOverview: () => window.IdolStats.render(ctx),
      bindOverview: () => window.IdolStats.bind(ctx),
      renderFootprints: () => window.IdolStats.renderFootprints(ctx),
      bindFootprints: () => window.IdolStats.bind(ctx),
    });
  }

  function showEvent(id, opts) {
    const event = ledgerState.records.find(record => record.id === id);
    if (!event) throw new Error('未找到活动');
    const ctx = peopleContext();
    const onlineType = isOnlineEventType(event.event_type);
    const orgList = Core.eventOrganizers(event);
    const orgLine = orgList.length
      ? '<div class="detail-line detail-line-chips"><span>主办方</span><div class="chips event-org-chips">' +
        orgList.map((org, idx) => {
          const isGrp = Core.isGroupHost(ledgerState, org);
          const profile = isGrp ? Core.groupProfile(ledgerState, org) : Core.organizerProfile(ledgerState, org);
          return '<button type="button" class="organizer-chip" data-event-organizer="' + idx + '" data-host-kind="' + (isGrp ? 'group' : 'organizer') + '">' +
            window.IdolPeople.avatar(ctx, profile, 'sm') +
            '<span>' + escapeHtml(org) + '</span></button>';
        }).join('') +
        '</div></div>'
      : '';
    const perfList = event.event_type !== 'merch_only' ? Core.names(event.performing_groups) : [];
    const perfLine = perfList.length
      ? '<div class="detail-line detail-line-chips"><span>参演团体</span><div class="chips event-org-chips">' +
        perfList.map((groupName, idx) =>
          '<button type="button" class="organizer-chip" data-event-group="' + idx + '">' +
          window.IdolPeople.avatar(ctx, Core.groupProfile(ledgerState, groupName), 'sm') +
          '<span>' + escapeHtml(groupName) + '</span></button>'
        ).join('') +
        '</div></div>'
      : '';

    const venueText = event.standalone_merch
      ? '不绑定活动（仅买周边）'
      : event.standalone_phone
        ? '未绑定具体活动'
        : onlineType
          ? (event.venue && event.venue !== '-' ? event.venue : '线上购买')
          : [event.city, event.venue].filter(Boolean).join(' · ');

    const locParts = [];
    if (!onlineType && !event.standalone_phone) {
      if (Core.isPhysicalLocation(event.city)) {
        locParts.push('<button type="button" class="detail-link-btn" data-event-city="' + escapeHtml(event.city) + '">' + escapeHtml(event.city) + '</button>');
      }
      if (Core.isPhysicalLocation(event.venue)) {
        locParts.push('<button type="button" class="detail-link-btn" data-event-venue="' + escapeHtml(event.venue) + '" data-event-venue-city="' + escapeHtml(event.city || '未知城市') + '">' + escapeHtml(event.venue) + '</button>');
      }
    }
    const locLine = locParts.length
      ? '<div class="detail-line"><span>城市 / 场地</span><span class="detail-links">' + locParts.join('') + '</span></div>'
      : renderDetailRow(onlineType ? '购买渠道' : event.standalone_phone ? '所属活动' : '城市 / 场地', venueText);

    const showFees = (!onlineType && !event.standalone_phone) || Core.cents(event.ticket_fee) > 0 || Core.cents(event.drink_fee) > 0 || event.ticket_quantity > 0;
    const feeLines = showFees
      ? renderDetailRow('门票', formatCurrency(Core.cents(event.ticket_fee)) + (event.ticket_quantity ? ' · ' + event.ticket_quantity + ' 张 · ' + (event.ticket_type || '未设票种') + (event.ticket_is_free ? ' · 免费' : '') : '')) +
        (event.session ? renderDetailRow('场次', event.session) : '') +
        renderDetailRow('Drink代', formatCurrency(Core.cents(event.drink_fee)))
      : '';

    const itemsHtml = event.interactions.map((item, idx) => {
      const itemKind = Core.kind(item);
      const isProd = itemKind === 'merch' || itemKind === 'special_drink';
      const isGrp = Core.isGroupItem(item);
      const ids = Core.participantIds(item);
      let heading = '';
      if (itemKind === 'merch') {
        heading = '<strong>' + escapeHtml(Core.itemName(item)) + '</strong>';
      } else if (itemKind === 'special_drink') {
        heading = '<strong><span class="tag warm row-kind-tag">特调</span>' + escapeHtml(Core.itemName(item)) + '</strong>';
      } else if (isGrp) {
        const groupName = Core.itemName(item);
        heading = '<button type="button" class="item-target-btn" data-item-group="' + escapeHtml(groupName) + '">' +
          window.IdolPeople.avatar(ctx, Core.groupProfile(ledgerState, groupName)) +
          '<span>' + escapeHtml(groupName) + '</span></button>';
      } else if (itemKind === 'multi' && ids.length) {
        heading = '<div class="item-member-list">' + ids.map(memberId => {
          const profile = Core.resolveMember(ledgerState, memberId);
          return '<button type="button" class="item-member-pill" data-item-member="' + escapeHtml(memberId) + '">' +
            window.IdolPeople.avatar(ctx, profile, 'sm') + '<span>' + escapeHtml(profile.name) + '</span></button>';
        }).join('') + '</div>';
      } else if (ids.length) {
        const profile = Core.resolveMember(ledgerState, ids[0]);
        heading = '<button type="button" class="item-target-btn" data-item-member="' + escapeHtml(ids[0]) + '">' +
          window.IdolPeople.avatar(ctx, profile) + '<span>' + escapeHtml(Core.itemName(item)) + '</span></button>';
      } else {
        heading = '<strong>' + escapeHtml(Core.itemName(item)) + '</strong>';
      }

      const benefitText = isProd ? '' : Core.benefitLabel(item, ledgerState, event);
      const kindText = itemKind === 'merch'
        ? '周边'
        : itemKind === 'special_drink'
          ? '特调'
          : (isGrp ? (itemKind === 'phone' ? '团体 · ' : (/^(?:团体特典|\u56e2\u5207)/.test(benefitText) ? '' : '团体特典 · ')) : itemKind === 'multi' ? '多人特典 · ' : '单人 · ') + benefitText;
      const unitText = itemKind === 'merch' ? ' 件' : itemKind === 'special_drink' ? ' 杯' : ' 张';

      let merchChips = '';
      if (isProd) {
        const linkedMembers = Core.linkedMemberIds(item, ledgerState);
        const linkedGroups = Core.names(item.affiliated_groups || item.affiliated_group);
        const linkedOrgs = itemKind === 'merch' ? Core.names(item.merch_organizers) : [];
        const chipButtons = [
          ...linkedMembers.map(memberId => {
            const profile = Core.resolveMember(ledgerState, memberId);
            return '<button type="button" class="organizer-chip" data-item-member="' + escapeHtml(memberId) + '">' +
              window.IdolPeople.avatar(ctx, profile, 'sm') + '<span>' + escapeHtml(profile.name) + '</span></button>';
          }),
          ...linkedGroups.map(groupName =>
            '<button type="button" class="organizer-chip" data-item-group="' + escapeHtml(groupName) + '">' +
            window.IdolPeople.avatar(ctx, Core.groupProfile(ledgerState, groupName), 'sm') + '<span>' + escapeHtml(groupName) + '</span></button>'
          ),
          ...linkedOrgs.map(orgName =>
            '<button type="button" class="organizer-chip" data-item-organizer="' + escapeHtml(orgName) + '">' +
            window.IdolPeople.avatar(ctx, Core.organizerProfile(ledgerState, orgName), 'sm') + '<span>' + escapeHtml(orgName) + '</span></button>'
          ),
        ];
        if (chipButtons.length) merchChips = '<div class="chips item-merch-chips">' + chipButtons.join('') + '</div>';
      }

      const identityDesc = identityDescription(item, event);
      return '<div class="item-card"><div class="row">' + heading + '<strong class="nowrap">' + formatCurrency(Core.itemTotal(item)) + '</strong></div>' +
        '<div class="item-note">' + escapeHtml(kindText) + ' · ' + Core.count(item) + unitText + (identityDesc ? ' · ' + escapeHtml(identityDesc) : '') + '</div>' +
        merchChips +
        (!isProd && item.shot_at ? '<div class="item-note">拍摄 ' + escapeHtml(item.shot_at.slice(0, 10)) + '</div>' : '') +
        (item.note ? '<div class="item-note">' + escapeHtml(item.note) + '</div>' : '') +
        (item.order_number ? '<div class="item-note">订单 / 运单 ' + escapeHtml(item.order_number) + '</div>' : '') +
        window.IdolPhotos.gallery(ctx, item.attachments, 'item-photo-' + idx) +
        '<div class="buttons"><button data-edit-item="' + idx + '">修改明细</button><button class="danger" data-delete-item="' + idx + '">删除</button></div></div>';
    }).join('');

    const html = '<div class="card event-detail-card"><div class="row event-detail-head">' +
      '<span class="tag">' + escapeHtml(EVENT_TYPE_LABELS[event.event_type] || event.event_type) + '</span>' +
      '<strong>' + formatCurrency(Core.eventTotal(event)) + '</strong></div>' +
      renderDetailRow('日期', event.date) +
      locLine +
      orgLine +
      perfLine +
      feeLines +
      (Core.names(event.tags).length ? renderDetailRow('标签', Core.names(event.tags).join(' / ')) : '') +
      '</div>' +
      (event.note ? '<div class="notice" style="margin-top:10px">' + escapeHtml(event.note) + '</div>' : '') +
      window.IdolPhotos.gallery(ctx, event.attachments, 'event-photo') +
      '<div class="actions"><button id="edit-basics" class="outline">修改活动</button><button id="duplicate-event" class="outline">复制活动</button><button id="delete-event" class="danger">删除活动</button></div>' +
      '<div class="section-title row"><h3>消费明细 · ' + event.interactions.length + ' 条</h3><button id="add-item" class="primary compact">＋ 补记</button></div>' +
      itemsHtml +
      (event.interactions.length ? '' : renderEmptyState('可以只看演出，也可以稍后补记特典、特调和周边。'));

    openModal(event.event_name || '活动详情', html, false, {
      key: 'event:' + id,
      preserveScroll: !!(opts && opts.preserveScroll),
      restore: () => showEvent(id),
    });

    bindAllEvents('[data-event-organizer]', 'click', btn => {
      const org = orgList[Number(btn.dataset.eventOrganizer)];
      if (!org) return;
      if (Core.isGroupHost(ledgerState, org)) window.IdolPeople.showGroup(peopleContext(), org, 'activity');
      else window.IdolPeople.showOrganizer(peopleContext(), org);
    });
    bindAllEvents('[data-event-group]', 'click', btn => {
      const groupName = perfList[Number(btn.dataset.eventGroup)];
      if (groupName) window.IdolPeople.showGroup(peopleContext(), groupName, 'activity');
    });
    bindAllEvents('[data-event-city]', 'click', btn => showFootprintDetail('cities', btn.dataset.eventCity));
    bindAllEvents('[data-event-venue]', 'click', btn => showFootprintDetail('venues', btn.dataset.eventVenue, btn.dataset.eventVenueCity));
    bindAllEvents('[data-item-member]', 'click', btn => showMember(btn.dataset.itemMember));
    bindAllEvents('[data-item-group]', 'click', btn => window.IdolPeople.showGroup(peopleContext(), btn.dataset.itemGroup, 'activity'));
    bindAllEvents('[data-item-organizer]', 'click', btn => window.IdolPeople.showOrganizer(peopleContext(), btn.dataset.itemOrganizer));
    window.IdolPhotos.bindGallery(peopleContext(), event.attachments || [], 'event-photo', () => showEvent(id));
    event.interactions.forEach((item, index) => window.IdolPhotos.bindGallery(peopleContext(), item.attachments || [], 'item-photo-' + index, () => showEvent(id)));

    bindEvent('#edit-basics', 'click', () => editEvent(id));
    bindEvent('#duplicate-event', 'click', () => {
      const copy = Core.clone(event);
      copy.id = generateId();
      copy.date = getTodayDate();
      copy.interactions = [];
      copy.attachments = [];
      copy.member_roles = [];
      delete copy.created_at;
      delete copy.updated_at;
      editEvent(null, null, copy);
    });
    bindEvent('#add-item', 'click', () => editItem(id));
    bindEvent('#delete-event', 'click', () => {
      askConfirm({
        title: '删除活动',
        message: '删除这场活动及其全部消费明细？可在设置页恢复上一次保存。',
        okText: '确认删除',
        danger: true,
      }, () => {
        const next = Core.clone(ledgerState);
        next.records = next.records.filter(record => record.id !== id);
        persistState(next);
        if (modalHistoryStack.length) popModal(true);
        else closeModal(true);
        render();
        showToast('活动已删除');
      });
    });
    bindAllEvents('[data-edit-item]', 'click', el => editItem(id, Number(el.dataset.editItem)));
    bindAllEvents('[data-delete-item]', 'click', el => {
      askConfirm({ title: '删除消费明细', message: '确认删除这条消费明细？', okText: '确认删除', danger: true }, () => {
        const nextEvent = Core.clone(event);
        nextEvent.interactions.splice(Number(el.dataset.deleteItem), 1);
        commitEvent(nextEvent);
        showEvent(id, { preserveScroll: true });
      });
    });
  }

  // 历史选择面板保留在文档流内，避免输入法触发 WebView 原生 datalist 弹层冲突
  function historyPicker(id, summaryText) {
    return '<details class="history-picker" id="' + id + '-picker">' +
      '<summary id="' + id + '-summary">' + (summaryText || '从历史记录选择') + '</summary>' +
      '<input id="' + id + '-search" type="text" autocomplete="off" placeholder="搜索历史名称或拼音" aria-label="搜索历史名称">' +
      '<div class="history-options" id="' + id + '"></div>' +
      '</details>';
  }

  function bindHistory(id, inputId, values, onChoose) {
    const panel = $('#' + id + '-picker');
    const searchInput = $('#' + id + '-search');
    const input = $('#' + inputId);

    function refresh() {
      const entries = values().map(item => (typeof item === 'string' ? { value: item, label: item, search: item } : item));
      const matches = entries.filter(item => Core.search({ name: item.search || item.label || item.value }, searchInput.value, window.IdolPinyin));
      const visible = matches.slice(0, 80);
      $('#' + id).innerHTML = visible.map((item, index) => '<button type="button" data-history-index="' + index + '">' + escapeHtml(item.label) + '</button>').join('') +
        (matches.length > 80 ? '<p class="subtle">显示前 80 项，请搜索缩小范围。</p>' : '') +
        (matches.length ? '' : '<p class="subtle">暂无匹配的历史名称，可直接在上方填写。</p>');
      bindAllEvents('#' + id + ' [data-history-index]', 'click', el => {
        const chosen = visible[Number(el.dataset.historyIndex)];
        const previous = input.value;
        input.value = chosen.value;
        panel.open = false;
        searchInput.value = '';
        if (onChoose) onChoose(input.value, previous, chosen);
        input.focus();
      });
    }

    let composing = false;
    bindEvent('#' + id + '-search', 'compositionstart', () => { composing = true; });
    bindEvent('#' + id + '-search', 'compositionend', () => { composing = false; refresh(); });
    bindEvent('#' + id + '-search', 'input', () => { if (!composing) refresh(); });
    panel.addEventListener('toggle', withErrorHandling(() => { if (panel.open) refresh(); }));
    bindEvent('#' + inputId, 'focus', () => { panel.open = false; });
    refresh();
    return refresh;
  }

  function identityDescription(item, event) {
    return Core.participantIds(item)
      .map(id => Core.resolveMember(ledgerState, id).name + '（' + (Core.identityGroups(item, ledgerState, event, id).join(' / ') || '身份未指定') + '）')
      .join('、');
  }

  function createIdentityEditor(host, event, item) {
    const values = new Map();
    let members = [];

    function collect() {
      return members.map((profile, index) => {
        const group = readInputValue(host + '-role-' + index);
        const activityRole = (event.member_roles || []).find(role => role.member_id === profile.id);
        return {
          member: profile.name,
          member_id: profile.id,
          group,
          ...(host === 'item-identities' && activityRole && activityRole.group !== group ? { override: true } : {}),
        };
      });
    }

    function refresh(nextMembers) {
      for (const role of collect()) values.set(role.member_id, role.group);
      members = Core.names(nextMembers).map(member => Core.resolveMember(ledgerState, member));
      $('#' + host).innerHTML = members.length
        ? '<h3>' + (host === 'item-identities' ? '本条互动成员身份' : '本场默认成员身份') + '</h3>' +
          '<p class="subtle">候选来自该成员资料和实际互动过的团体。本条互动可单独调整身份。</p>' +
          members.map((profile, index) => {
            const id = profile.id;
            const value = values.has(id) ? values.get(id) : Core.preferredIdentity(item, ledgerState, event, id);
            const groupOptions = Object.fromEntries([['', '未指定'], ...Core.memberGroups(ledgerState, id).map(group => [group, group])]);
            return renderSelectField(profile.name + ' · 代表团体', host + '-role-' + index, groupOptions, value);
          }).join('')
        : '';
    }
    return { refresh, collect };
  }

  function applyRoles(event, roles, propagate) {
    const merged = new Map((event.member_roles || []).map(role => [role.member_id, role]));
    for (const role of roles) {
      if (propagate || !merged.has(role.member_id)) merged.set(role.member_id, role);
    }
    event.member_roles = Array.from(merged.values());
    if (propagate) {
      for (const item of event.interactions) {
        const defaults = new Map((item.participant_groups || []).map(role => [role.member_id, role]));
        for (const role of roles) {
          if (Core.participantIds(item).includes(role.member_id) && !(defaults.get(role.member_id) || {}).override) {
            defaults.set(role.member_id, Core.clone(role));
          }
        }
        item.participant_groups = Array.from(defaults.values());
      }
    }
  }

  function quickMember(id) {
    const member = Core.resolveMember(ledgerState, id);
    const recent = ledgerState.records[0];
    const eventOptions = ledgerState.records.map(event => [event.id, event.date + ' · ' + event.event_name]);
    openModal(
      '给 ' + member.name + ' 补记',
      renderSearchableSelect('归入活动', 'quick-event', eventOptions, recent && recent.id, '搜索活动名称、日期或拼音') +
        '<div id="form-error" class="error"></div>' +
        '<div class="actions"><button id="quick-open" class="primary">继续补记</button><button id="quick-new-event" class="outline">新建活动</button></div>'
    );
    bindSearchableSelect('quick-event', eventOptions);
    bindEvent('#quick-open', 'click', () => {
      const eventId = readInputValue('quick-event');
      if (!eventId) throw new Error('请先创建活动');
      editItem(eventId, null, id);
    });
    bindEvent('#quick-new-event', 'click', () => editEvent(null, id));
  }

  function resolveDarkAppearance(themeSetting) {
    if (themeSetting === 'dark') return true;
    if (themeSetting === 'light') return false;
    return !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
  }

  function applyAppearance() {
    const root = document.documentElement;
    if (!root) return;
    const theme = (ledgerState && ledgerState.config.theme) || 'system';
    root.dataset.theme = theme;
    root.style.setProperty('--font-scale', String((ledgerState && ledgerState.config.font_scale) || 1));
    const dark = resolveDarkAppearance(theme);
    const themeMeta = document.querySelector ? document.querySelector('meta[name="theme-color"]') : null;
    if (themeMeta && themeMeta.setAttribute) themeMeta.setAttribute('content', dark ? '#181014' : '#fdf5f8');
    if (window.AndroidBridge && typeof AndroidBridge.setSystemAppearance === 'function') {
      try { AndroidBridge.setSystemAppearance(dark); } catch (_) {}
    }
    if (!systemThemeListenerBound && window.matchMedia) {
      systemThemeListenerBound = true;
      const mq = window.matchMedia('(prefers-color-scheme: dark)');
      const onChange = () => {
        if (((ledgerState && ledgerState.config.theme) || 'system') === 'system') applyAppearance();
      };
      if (typeof mq.addEventListener === 'function') mq.addEventListener('change', onChange);
      else if (typeof mq.addListener === 'function') mq.addListener(onChange);
    }
  }

  function editEvent(id, quickMemberId, duplicateSeed) {
    const old = id ? ledgerState.records.find(event => event.id === id) : null;
    const event = old
      ? Core.clone(old)
      : duplicateSeed
        ? Core.clone(duplicateSeed)
        : { id: generateId(), date: getTodayDate(), event_type: 'performance', event_name: '', city: '', venue: '', ticket_fee: 0, drink_fee: 0, interactions: [], created_at: new Date().toISOString() };
    if (!old && !event.created_at) event.created_at = new Date().toISOString();

    const ticketStatusValue = (event.ticket_quantity || Core.cents(event.ticket_fee))
      ? (event.ticket_is_free || !Core.cents(event.ticket_fee) ? 'free' : 'paid')
      : 'none';
    const ticketQuantityValue = event.ticket_quantity == null ? (Core.cents(event.ticket_fee) > 0 ? 1 : 0) : event.ticket_quantity;

    let photos = null;
    const snapshotEventForm = () => ({
      date: $('#e-date') ? $('#e-date').value : '',
      type: $('#e-type') ? $('#e-type').value : '',
      name: $('#e-name') ? $('#e-name').value : '',
      city: $('#e-city') ? $('#e-city').value : '',
      venue: $('#e-venue') ? $('#e-venue').value : '',
      ticket: $('#e-ticket') ? $('#e-ticket').value : '',
      drink: $('#e-drink') ? $('#e-drink').value : '',
      qty: $('#e-ticket-quantity') ? $('#e-ticket-quantity').value : '',
      tStatus: $('#e-ticket-status') ? $('#e-ticket-status').value : '',
      tType: $('#e-ticket-type') ? $('#e-ticket-type').value : '',
      session: $('#e-session') ? $('#e-session').value : '',
      org: $('#e-organizer') ? $('#e-organizer').value : '',
      perf: $('#e-performing') ? $('#e-performing').value : '',
      tags: $('#e-tags') ? $('#e-tags').value : '',
      note: $('#e-note') ? $('#e-note').value : '',
      photos: photos && photos.peek ? photos.peek().map(p => p.id + ':' + (p.caption || '')).join('|') : '',
    });
    let eventDirtyGuard = null;

    openModal(
      old ? '修改活动' : (duplicateSeed ? '复制并新建活动' : '记一场新的活动'),
      '<div class="form-grid">' +
        renderInputField('日期', 'e-date', event.date, 'date') +
        renderSelectField('活动类型', 'e-type', old || event.event_type === 'phone_photo' ? EVENT_TYPE_LABELS : CREATABLE_EVENT_TYPE_LABELS, event.event_type) +
        '</div>' +
        '<div id="event-name-wrap">' + renderInputField('活动名称', 'e-name', event.event_name, 'text', 'maxlength="300" autocomplete="off"') + '</div>' +
        '<p id="online-type-notice" class="notice hidden">线上进行（购买渠道默认线上购买），无需填写城市、场地、门票及 Drink 代。</p>' +
        '<div id="event-location-fields" class="form-grid"><div>' +
        renderInputField('城市', 'e-city', event.city, 'text', 'autocomplete="off"') + historyPicker('cities') +
        '</div><div>' +
        renderInputField('场地 / 购买渠道', 'e-venue', event.venue, 'text', 'autocomplete="off"') + historyPicker('venues') +
        '</div></div>' +
        '<div id="event-fee-fields"><div class="form-grid">' +
        renderInputField('门票（元）', 'e-ticket', Core.money(Core.cents(event.ticket_fee)), 'text', 'inputmode="decimal"') +
        renderInputField('Drink代（元）', 'e-drink', Core.money(Core.cents(event.drink_fee)), 'text', 'inputmode="decimal"') +
        '</div>' +
        '<details><summary>门票票种与场次</summary><div class="form-grid">' +
        renderInputField('门票张数', 'e-ticket-quantity', ticketQuantityValue, 'number', 'min="0" max="1000000" inputmode="numeric"') +
        renderSelectField('门票状态', 'e-ticket-status', { none: '未记录门票', paid: '付费', free: '免费' }, ticketStatusValue) +
        '</div>' +
        renderInputField('票种', 'e-ticket-type', event.ticket_type || '', 'text', 'maxlength="100" placeholder="预售 / 现场 / 学生 / 女性 / VIP"') +
        historyPicker('ticket-types') +
        renderInputField('场次', 'e-session', event.session || '', 'text', 'maxlength="100" placeholder="第一部 / 第二部 / 昼 / 夜"') +
        '<p class="subtle">上方门票金额填写本场门票实付金额，免费场也可记录张数。</p></details></div>' +
        '<div id="organizer-field">' +
        renderInputField('主办方（事务所或团体），联合主办用逗号分隔', 'e-organizer', Core.eventOrganizers(event).join('，'), 'text', 'maxlength="2000" autocomplete="off"') +
        historyPicker('organizers', '从历史主办（事务所/团体）选择') +
        '</div>' +
        '<div id="event-performing-field">' +
        renderInputField('参演团体，多个用逗号分隔', 'e-performing', Core.names(event.performing_groups).join('，'), 'text', 'autocomplete="off"') +
        historyPicker('performers') +
        '<div id="event-identities"></div></div>' +
        renderInputField('标签（逗号分隔）', 'e-tags', Array.isArray(event.tags) ? event.tags.join('，') : (event.tags || '')) +
        renderTextareaField('活动备注', 'e-note', event.note || '') +
        '<div id="event-photos"></div>' +
        '<p id="event-type-hint" class="subtle"></p><div id="form-error" class="error"></div>' +
        '<button id="save-event" class="primary" style="width:100%">保存活动' + (old ? '' : '，继续补记') + '</button>',
      () => (eventDirtyGuard ? eventDirtyGuard() : false)
    );

    photos = window.IdolPhotos.editor(peopleContext(), 'event-photos', event.attachments);
    bindHistory('ticket-types', 'e-ticket-type', () => Core.rankedTicketTypes(ledgerState));
    bindEvent('#e-ticket', 'input', () => {
      try {
        if (Core.cents(readInputValue('e-ticket')) > 0) {
          $('#e-ticket-status').value = 'paid';
          if (Number(readInputValue('e-ticket-quantity')) === 0) $('#e-ticket-quantity').value = 1;
        }
      } catch (_) {}
    });
    bindEvent('#e-ticket-status', 'change', () => {
      const status = readInputValue('e-ticket-status');
      if (status === 'none') {
        $('#e-ticket-quantity').value = 0;
        $('#e-ticket').value = '0.00';
      } else {
        if (Number(readInputValue('e-ticket-quantity')) === 0) $('#e-ticket-quantity').value = 1;
        if (status === 'free') $('#e-ticket').value = '0.00';
      }
    });

    bindHistory('performers', 'e-performing', () => Core.rankedGroups(ledgerState).map(row => row.name), (selected, previous) => {
      $('#e-performing').value = appendCommaNames(previous, selected);
    });
    bindHistory('organizers', 'e-organizer', () => Core.rankedHosts(ledgerState), (selected, previous) => {
      $('#e-organizer').value = appendCommaNames(previous, selected);
    });

    const identities = createIdentityEditor('event-identities', event, {});
    identities.refresh(event.interactions.flatMap(Core.participantIds));
    const refreshVenues = bindHistory('venues', 'e-venue', () =>
      Core.frequent(ledgerState.records, 'venue', { city: readInputValue('e-city'), eventType: readInputValue('e-type'), limit: Number.MAX_SAFE_INTEGER })
    );
    bindHistory('cities', 'e-city', () => Core.frequent(ledgerState.records, 'city', { limit: Number.MAX_SAFE_INTEGER }), refreshVenues);

    function updateTypeVisibility() {
      const type = readInputValue('e-type');
      const online = isOnlineEventType(type);
      const isMerch = type === 'merch_only';
      $('#event-location-fields').classList.toggle('hidden', online);
      $('#event-fee-fields').classList.toggle('hidden', online);
      $('#event-performing-field').classList.toggle('hidden', isMerch);
      $('#online-type-notice').classList.toggle('hidden', !online);
      const nameLabel = $('#event-name-wrap .field>span');
      if (nameLabel) nameLabel.textContent = isMerch ? '购买名称 / 订单说明' : '活动名称';
      const saveBtn = $('#save-event');
      if (saveBtn) saveBtn.textContent = old ? '保存修改' : (isMerch ? '保存并添加周边' : '保存活动，继续补记');
      $('#event-type-hint').textContent = isMerch
        ? '周边通常线上购买（无城市、场地、门票及参演团体），保存后可直接一次录入多种周边并关联成员、团体或事务所。'
        : online
          ? '该类型为线上购买，无需填写城市、场地、门票与 Drink 代。'
          : '保存活动后可继续补记拍切、宿题/主题、特调或周边；各类活动均支持关联主办事务所或团体。';
      if (!online) refreshVenues();
    }

    bindEvent('#e-city', 'input', updateTypeVisibility);
    bindEvent('#e-type', 'change', updateTypeVisibility);
    updateTypeVisibility();
    eventDirtyGuard = createDirtyTracker(snapshotEventForm);

    let savingEvent = false;
    bindEvent('#save-event', 'click', () => {
      if (savingEvent) return;
      savingEvent = true;
      try {
        const prevDate = old ? old.date : '';
        event.date = Core.validDate(readInputValue('e-date'));
        event.event_type = readInputValue('e-type');
        event.event_name = readInputValue('e-name');
        if (!event.event_name) throw new Error(event.event_type === 'merch_only' ? '请填写周边购买名称' : '请填写活动名称');
        if (prevDate && event.date !== prevDate) {
          for (const entry of event.interactions || []) {
            if (event.standalone_phone) entry.shot_at = event.date;
            else if (entry.shot_at && entry.shot_at.slice(0, 10) === prevDate) entry.shot_at = event.date + entry.shot_at.slice(10);
          }
        }
        const online = isOnlineEventType(event.event_type);
        const hosts = Core.names(readInputValue('e-organizer'));
        if (hosts.length) {
          event.organizers = hosts;
          event.organizer = hosts.join('，');
        } else {
          delete event.organizers;
          delete event.organizer;
        }
        applyRoles(event, identities.collect(), true);
        event.performing_groups = event.event_type === 'merch_only' ? [] : Core.names(readInputValue('e-performing'));
        if (online) {
          event.city = '-';
          event.venue = '线上购买';
          event.ticket_fee = 0;
          event.drink_fee = 0;
          event.ticket_quantity = 0;
          event.ticket_type = '';
          event.session = '';
          event.ticket_is_free = true;
        } else {
          event.city = readInputValue('e-city') || '-';
          event.venue = readInputValue('e-venue') || '-';
          event.ticket_fee = Core.amount(Core.cents(readInputValue('e-ticket')));
          event.drink_fee = Core.amount(Core.cents(readInputValue('e-drink')));
          event.ticket_quantity = Number(readInputValue('e-ticket-quantity'));
          if (event.ticket_fee > 0 && event.ticket_quantity === 0) event.ticket_quantity = 1;
          event.ticket_type = readInputValue('e-ticket-type');
          event.session = readInputValue('e-session');
          event.ticket_is_free = readInputValue('e-ticket-status') === 'free';
        }
        event.tags = Core.names(readInputValue('e-tags'));
        event.note = readInputValue('e-note');
        event.attachments = photos.get();

        commitEvent(event, !old);
        showToast(event.event_type === 'merch_only' ? '周边订单已保存' : '活动已保存');
        if (!old && event.event_type === 'merch_only') editItem(event.id, null, quickMemberId, 'merch');
        else if (quickMemberId) editItem(event.id, null, quickMemberId);
        else showEvent(event.id);
      } catch (err) {
        savingEvent = false;
        throw err;
      }
    });
  }

  function editItem(eventId, index, selectedMember, overrideKind) {
    const merchMode = overrideKind === 'merch';
    const phoneMode = overrideKind === 'phone';
    const original = eventId
      ? ledgerState.records.find(event => event.id === eventId)
      : createStandaloneEvent(merchMode ? 'merch' : 'phone', getTodayDate());
    if (!original) throw new Error('活动不存在');

    const old = index == null ? null : original.interactions[index];
    const item = old
      ? Core.clone(old)
      : {
          id: generateId(),
          type: 'cheki',
          cheki_type: 'individual',
          benefit_format: original.event_type === 'theme_homework' ? 'homework' : original.event_type === 'online_cheki' ? 'online' : 'cheki',
          tickets: 1,
          note: '',
          created_at: new Date().toISOString(),
        };
    if (phoneMode && !old) {
      item.type = 'phone';
      item.cheki_type = 'individual';
      item.price_per_ticket = 0;
      item.total_cost = 0;
    }
    if ((merchMode || (!phoneMode && original.event_type === 'merch_only')) && !old) {
      item.type = 'merch';
      item.quantity = 1;
    }

    let prefillMemberLabel = '';
    if (selectedMember && !old) {
      const profile = Core.resolveMember(ledgerState, selectedMember);
      prefillMemberLabel = Core.memberLabel(profile, ledgerState);
      item.member = profile.name;
      item.member_id = profile.id;
      if (item.type === 'merch') {
        item.merch_members = [profile.name];
        item.merch_member_ids = [profile.id];
      }
    }

    const initialKind = Core.kind(item);
    const initialPrice = (initialKind === 'merch' || initialKind === 'special_drink') ? item.price : item.price_per_ticket;
    let phoneTarget = old && Core.isGroupItem(item) ? 'group' : 'member';
    let phoneTargetManual = false;
    let prevKind = initialKind;

    const initialName = initialKind === 'multi'
      ? Core.participantIds(item).map(id => Core.memberLabel(Core.resolveMember(ledgerState, id), ledgerState)).join('，')
      : (initialKind === 'individual' || (initialKind === 'phone' && phoneTarget === 'member')) && item.member
        ? Core.memberLabel(Core.resolveMember(ledgerState, item.member_id || item.member), ledgerState)
        : Core.itemName(item) === '未命名' ? '' : Core.itemName(item);

    const linkedEventEntries = ledgerState.records
      .filter(ev => !ev.standalone_phone && !ev.standalone_merch)
      .map(ev => [ev.id, ev.date + ' · ' + ev.event_name]);
    const phoneEventList = [['', '不绑定具体活动'], ...linkedEventEntries];
    const merchEventList = [['', '不绑定具体活动（仅买周边）'], ...linkedEventEntries];
    const merchMembersValue = (item.merch_member_ids
      ? item.merch_member_ids.map(id => Core.memberLabel(Core.resolveMember(ledgerState, id), ledgerState))
      : Core.names(item.merch_members)).join('，');

    const modalTitle = phoneMode
      ? (old ? '修改手机合影' : '补记手机合影')
      : (merchMode && !eventId)
        ? '补记周边购买'
        : (old ? '修改消费明细' : '补记消费明细');

    const nameLabelText = initialKind === 'phone'
      ? '成员 / 团体'
      : initialKind === 'merch'
        ? '周边商品名称'
        : initialKind === 'special_drink'
          ? '特调名称（选填，默认“特调”）'
          : '成员 / 团体名称';

    let photos = null;
    let extraMerch = [];
    const snapshotItemForm = () => ({
      kind: $('#i-kind') ? $('#i-kind').value : '',
      name: $('#i-name') ? $('#i-name').value : '',
      phoneDate: $('#i-phone-date') ? $('#i-phone-date').value : '',
      phoneEvent: $('#i-phone-event') ? $('#i-phone-event').value : '',
      merchDate: $('#merch-date') ? $('#merch-date').value : '',
      merchEvent: $('#merch-event') ? $('#merch-event').value : '',
      form: $('#i-form') ? $('#i-form').value : '',
      size: $('#i-size') ? $('#i-size').value : '',
      signature: $('#i-signature') ? $('#i-signature').value : '',
      merchMembers: $('#merch-members') ? $('#merch-members').value : '',
      group: $('#i-group') ? $('#i-group').value : '',
      merchOrgs: $('#merch-organizers') ? $('#merch-organizers').value : '',
      shot: $('#i-shot') ? $('#i-shot').value : '',
      price: $('#i-price') ? $('#i-price').value : '',
      qty: $('#i-qty') ? $('#i-qty').value : '',
      note: $('#i-note') ? $('#i-note').value : '',
      order: $('#i-order') ? $('#i-order').value : '',
      extraLen: extraMerch.length,
      photos: photos && photos.peek ? photos.peek().map(p => p.id + ':' + (p.caption || '')).join('|') : '',
    });
    let itemDirtyGuard = null;

    openModal(
      modalTitle,
      (eventId ? '<div class="notice">' + escapeHtml(original.date + ' · ' + original.event_name) + '</div>' : '') +
        (phoneMode
          ? '<input id="i-kind" type="hidden" value="phone">'
          : renderSelectField('消费类别', 'i-kind', { individual: '单人特典', multi: '多人特典', group: '团体特典', merch: '周边商品', special_drink: '特调', phone: '手机合影' }, initialKind)) +
        '<label class="field"><span id="i-name-label">' + nameLabelText + '</span><input id="i-name" type="text" value="' + escapeHtml(initialName) + '" autocomplete="off" maxlength="1000"></label>' +
        '<div id="phone-target-row" class="chips"><button type="button" data-phone-target="member">按成员</button><button type="button" data-phone-target="group">按团体</button></div>' +
        '<p id="multi-hint" class="subtle">多人特典请填写所有成员，使用逗号分隔，至少两位。实付单价填写单张特典的实付金额。</p>' +
        historyPicker('names', initialKind === 'phone' ? '选择成员或团体' : '从历史记录选择') +
        '<div id="phone-event-link">' +
        renderInputField('合影日期', 'i-phone-date', (item.shot_at || original.date).slice(0, 10), 'date') +
        renderSearchableSelect('绑定活动（选填）', 'i-phone-event', phoneEventList, original.standalone_phone ? '' : original.id, '搜索活动名称、日期或拼音') +
        '</div>' +
        '<div id="merch-event-link" class="hidden">' +
        renderInputField('购买日期', 'merch-date', original.date, 'date') +
        renderSearchableSelect('绑定活动（选填）', 'merch-event', merchEventList, original.standalone_merch ? '' : original.id, '搜索活动名称、日期或拼音') +
        '</div>' +
        '<div id="form-field">' + renderSelectField('特典形式', 'i-form', Core.benefitTypes(ledgerState), Core.form(item, original.event_type, original)) + '</div>' +
        '<div id="benefit-attributes" class="form-grid">' +
        renderSelectField('尺寸', 'i-size', { '': '未指定', 3: '3寸', 5: '5寸', other: '其它尺寸' }, item.photo_size || '') +
        renderSelectField('签名', 'i-signature', { '': '未指定', signed: '有签', unsigned: '无签' }, item.signature || (item.benefit_format === 'signed' ? 'signed' : item.benefit_format === 'unsigned' ? 'unsigned' : '')) +
        '</div>' +
        '<div id="item-identities"></div>' +
        '<div id="merch-targets" class="hidden"><label class="field"><span id="merch-members-label">关联成员，多个用逗号分隔（选填）</span>' +
        '<input id="merch-members" type="text" value="' + escapeHtml(merchMembersValue) + '" autocomplete="off"></label>' +
        historyPicker('merch-member-history', '从历史成员选择') + '</div>' +
        '<div id="item-group-field"><label class="field"><span id="item-group-label">所属团体，多个用逗号分隔（选填）</span>' +
        '<input id="i-group" type="text" value="' + escapeHtml(Core.names(item.affiliated_groups || item.affiliated_group).join('，')) + '" autocomplete="off"></label>' +
        historyPicker('item-groups') + '</div>' +
        '<div id="merch-org-field" class="hidden">' +
        renderInputField('关联事务所，多个用逗号分隔（选填）', 'merch-organizers', Core.names(item.merch_organizers).join('，'), 'text', 'autocomplete="off"') +
        historyPicker('merch-org-history', '从历史事务所选择') + '</div>' +
        '<div id="i-shot-field">' + renderInputField('拍摄日期（选填，未填采用活动日期）', 'i-shot', (item.shot_at || '').slice(0, 10), 'date') + '</div>' +
        '<div class="form-grid">' +
        renderInputField('实付单价（元）', 'i-price', initialPrice == null ? '' : Core.money(Core.cents(initialPrice)), 'text', 'inputmode="decimal"') +
        '<label class="field"><span id="i-qty-label">数量（张 / 件）</span><input id="i-qty" type="text" value="' + escapeHtml(Core.count(item)) + '" inputmode="numeric"></label>' +
        '</div><div id="price-options" class="chips"></div>' +
        (!old ? '<div id="merch-extra-panel" class="hidden"><div id="merch-extra-rows"></div><button type="button" id="add-merch-line" class="outline compact" style="margin:6px 0 12px">＋ 再加一种周边商品</button></div>' : '') +
        renderTextareaField('备注', 'i-note', item.note || '') +
        renderInputField('订单号（选填）', 'i-order', item.order_number || '') +
        '<div id="item-photos"></div><div id="form-error" class="error"></div>' +
        '<div class="actions"><button id="back-event" class="outline">' + (eventId ? '返回活动' : '取消') + '</button><button id="save-item" class="primary">保存明细</button></div>',
      () => (itemDirtyGuard ? itemDirtyGuard() : false)
    );

    photos = window.IdolPhotos.editor(peopleContext(), 'item-photos', item.attachments, {
      allowVideo: initialKind === 'phone' || initialKind === 'special_drink',
    });
    bindSearchableSelect('i-phone-event', phoneEventList);
    bindSearchableSelect('merch-event', merchEventList);
    let pricingChanged = false;
    let pickedKind = '';
    const identities = createIdentityEditor('item-identities', original, item);

    const appendChoice = (targetId, selected, previous) => {
      $('#' + targetId).value = appendCommaNames(previous, selected);
    };
    bindHistory('item-groups', 'i-group', () => Core.rankedGroups(ledgerState).map(row => row.name), (selected, previous) => appendChoice('i-group', selected, previous));
    bindHistory('merch-member-history', 'merch-members', () => Core.rankedMembers(ledgerState, { activeOnly: true }).map(row => row.label), (selected, previous) => appendChoice('merch-members', selected, previous));
    bindHistory('merch-org-history', 'merch-organizers', () => Core.rankedOrganizers(ledgerState).map(row => row.name), (selected, previous) => appendChoice('merch-organizers', selected, previous));

    function syncExtraMerch() {
      extraMerch = extraMerch.map((_, idx) => ({
        name: $('#merch-sub-name-' + idx) ? $('#merch-sub-name-' + idx).value : '',
        price: $('#merch-sub-price-' + idx) ? $('#merch-sub-price-' + idx).value : '',
        qty: $('#merch-sub-qty-' + idx) ? $('#merch-sub-qty-' + idx).value : '1',
      }));
    }

    function renderExtraMerch() {
      const host = $('#merch-extra-rows');
      if (!host) return;
      host.innerHTML = extraMerch.map((row, idx) =>
        '<div class="merch-sub-card" data-merch-row="' + idx + '">' +
        '<div class="row"><strong>第 ' + (idx + 2) + ' 件周边</strong><button type="button" class="text danger" data-merch-del="' + idx + '">移除</button></div>' +
        renderInputField('商品名称', 'merch-sub-name-' + idx, row.name, 'text', 'maxlength="300" autocomplete="off"') +
        '<div class="form-grid">' +
        renderInputField('实付单价（元）', 'merch-sub-price-' + idx, row.price, 'text', 'inputmode="decimal"') +
        renderInputField('数量（件）', 'merch-sub-qty-' + idx, row.qty, 'text', 'inputmode="numeric"') +
        '</div></div>'
      ).join('');
      bindAllEvents('[data-merch-del]', 'click', btn => {
        syncExtraMerch();
        extraMerch.splice(Number(btn.dataset.merchDel), 1);
        renderExtraMerch();
      });
    }

    if (!old) {
      bindEvent('#add-merch-line', 'click', () => {
        syncExtraMerch();
        if (extraMerch.length >= 30) throw new Error('单次最多同时添加 31 件周边');
        extraMerch.push({ name: '', price: '', qty: '1' });
        renderExtraMerch();
      });
    }

    const refreshNames = bindHistory('names', 'i-name', () => {
      const currentKind = readInputValue('i-kind');
      if (currentKind === 'phone') {
        if (phoneTarget === 'group') {
          return Core.rankedGroups(ledgerState).map(group => ({ value: group.name, label: '团体 · ' + group.name, search: group.name, kind: 'group' }));
        }
        return Core.rankedMembers(ledgerState, { activeOnly: true }).map(entry => ({
          value: entry.label,
          label: '成员 · ' + entry.label,
          search: [entry.profile.name, ...(entry.profile.aliases || []), ...(entry.profile.groups || [])].join(' '),
          kind: 'member',
        }));
      }
      if (currentKind === 'individual' || currentKind === 'multi') {
        return Core.rankedMembers(ledgerState, { activeOnly: true }).map(entry => entry.label);
      }
      if (currentKind === 'special_drink') {
        return Core.frequent(ledgerState.records, 'special_drink_name', { eventType: original.event_type, limit: Number.MAX_SAFE_INTEGER });
      }
      return currentKind === 'merch'
        ? Core.frequent(ledgerState.records, 'item_name', { eventType: original.event_type, limit: Number.MAX_SAFE_INTEGER })
        : Core.rankedGroups(ledgerState).map(row => row.name);
    }, (selected, previous, chosen) => {
      if (readInputValue('i-kind') === 'multi') $('#i-name').value = appendCommaNames(previous, selected);
      if (readInputValue('i-kind') === 'phone' && chosen && chosen.kind) {
        phoneTarget = chosen.kind;
        phoneTargetManual = true;
        pickedKind = chosen.kind;
      }
      onContextChanged();
    });

    function syncPhoneTarget() {
      if (readInputValue('i-kind') !== 'phone') return;
      const typed = readInputValue('i-name');
      if (!phoneTargetManual && typed) {
        const inGroup = Core.groupCatalog(ledgerState).includes(typed);
        const inMember = Core.memberCatalog(ledgerState).some(profile =>
          profile.name === typed || Core.memberLabel(profile, ledgerState) === typed || (profile.aliases || []).includes(typed)
        );
        if (inGroup && !inMember) phoneTarget = 'group';
        else if (inMember) phoneTarget = 'member';
      }
      $$('[data-phone-target]').forEach(btn => btn.classList.toggle('active', btn.dataset.phoneTarget === phoneTarget));
    }

    const markPricing = () => { pricingChanged = true; };

    function refreshRecommendations() {
      const currentKind = readInputValue('i-kind');
      const isMerch = currentKind === 'merch';
      const isDrink = currentKind === 'special_drink';
      const isProd = isMerch || isDrink;
      if (photos && photos.setAllowVideo) photos.setAllowVideo(currentKind === 'phone' || isDrink);
      syncPhoneTarget();

      $('#i-name-label').textContent = currentKind === 'phone'
        ? '成员 / 团体'
        : isMerch
          ? '周边商品名称'
          : isDrink
            ? '特调名称（选填，默认“特调”）'
            : '成员 / 团体名称';
      $('#i-name').placeholder = currentKind === 'phone'
        ? (phoneTarget === 'group' ? '输入或选择团体名称' : '输入或选择成员姓名')
        : isMerch
          ? '输入商品名称，如 立牌 / 生写'
          : isDrink
            ? '如 草莓特调 / 樱花莫吉托（留空默认“特调”）'
            : '';
      $('#names-summary').textContent = currentKind === 'phone'
        ? (phoneTarget === 'group' ? '选择团体' : '选择成员')
        : isDrink
          ? '从历史特调名称选择'
          : '从历史记录选择';

      $('#phone-target-row').classList.toggle('hidden', currentKind !== 'phone');
      $('#form-field').classList.toggle('hidden', isProd || currentKind === 'phone');
      $('#phone-event-link').classList.toggle('hidden', currentKind !== 'phone');
      $('#merch-event-link').classList.toggle('hidden', !isMerch);
      $('#merch-targets').classList.toggle('hidden', !isProd);
      $('#merch-org-field').classList.toggle('hidden', !isMerch);
      if ($('#merch-extra-panel')) $('#merch-extra-panel').classList.toggle('hidden', !isMerch);
      $('#benefit-attributes').classList.toggle('hidden', isProd || currentKind === 'phone');
      $('#item-group-field').classList.toggle('hidden', !isProd);
      if ($('#merch-members-label')) {
        $('#merch-members-label').textContent = isDrink ? '绑定成员，多个用逗号分隔（成员或团体至少填一项）' : '关联成员，多个用逗号分隔（选填）';
      }
      if ($('#item-group-label')) {
        $('#item-group-label').textContent = isDrink ? '绑定团体，多个用逗号分隔（成员或团体至少填一项）' : '关联团体，多个用逗号分隔（选填）';
      }
      if ($('#i-qty-label')) $('#i-qty-label').textContent = isDrink ? '数量（杯）' : isMerch ? '数量（件）' : '数量（张）';
      $('#i-shot-field').classList.toggle('hidden', currentKind === 'phone' || isProd);

      let options = [];
      try {
        const currentName = readInputValue('i-name');
        identities.refresh(
          (currentKind === 'individual' || (currentKind === 'phone' && phoneTarget === 'member'))
            ? [currentName].filter(Boolean)
            : currentKind === 'multi'
              ? Core.names(currentName)
              : []
        );
        const historyTarget = currentKind === 'individual' && currentName
          ? Core.resolveMember(ledgerState, currentName).id
          : currentKind === 'multi'
            ? Core.names(currentName).map(name => Core.resolveMember(ledgerState, name).id).join('，')
            : currentName;
        options = Core.prices(
          ledgerState.records,
          historyTarget,
          currentKind,
          readInputValue('i-form'),
          original.event_type,
          5,
          isProd ? null : { size: readInputValue('i-size'), signature: readInputValue('i-signature'), themed: readInputValue('i-form') === 'theme' }
        );
        if (currentKind === 'individual' && (!old || pricingChanged)) {
          const person = currentName ? Core.resolveMember(ledgerState, currentName) : null;
          const roles = identities.collect();
          const preset = Core.presetPrice(ledgerState, {
            member: person && person.id,
            group: (roles[0] && roles[0].group) || readInputValue('i-group'),
            format: readInputValue('i-form'),
            size: readInputValue('i-size'),
            signature: readInputValue('i-signature'),
            themed: readInputValue('i-form') === 'theme',
          });
          if (preset && readInputValue('i-price') === '') {
            $('#i-price').value = Core.money(Core.cents(preset.price));
            markPricing();
          }
        }
      } catch (_) {
        identities.refresh([]);
      }

      $('#multi-hint').classList.toggle('hidden', currentKind !== 'multi');
      refreshNames();
      $('#price-options').innerHTML = options.length
        ? '<small style="width:100%">' + (isDrink && !readInputValue('i-name') ? '历史特调单价' : '同对象、同形式的历史单价') + '</small>' +
          options.map(price => '<button data-price="' + price + '">' + formatCurrency(Core.cents(price)) + '</button>').join('')
        : (currentKind === 'phone' ? '' : '<small>没有匹配的历史单价，请按实际填写。</small>');
      bindAllEvents('[data-price]', 'click', element => {
        $('#i-price').value = element.dataset.price;
        markPricing();
      });
    }

    function onContextChanged() {
      pricingChanged = true;
      $('#i-price').value = '';
      refreshRecommendations();
      if (readInputValue('i-kind') === 'phone') {
        $('#i-price').value = '0.00';
        markPricing();
      }
    }

    bindAllEvents('[data-phone-target]', 'click', btn => {
      const nextTarget = btn.dataset.phoneTarget;
      if (pickedKind && pickedKind !== nextTarget) {
        $('#i-name').value = '';
        pickedKind = '';
      }
      phoneTarget = nextTarget;
      phoneTargetManual = true;
      if ($('#names-search')) $('#names-search').value = '';
      refreshRecommendations();
    });

    bindEvent('#i-kind', 'change', () => {
      const nextKind = readInputValue('i-kind');
      const wasProd = prevKind === 'merch' || prevKind === 'special_drink';
      const isProd = nextKind === 'merch' || nextKind === 'special_drink';
      if (!old && !wasProd && isProd) {
        const currentTarget = readInputValue('i-name');
        if (!readInputValue('merch-members') && currentTarget && prevKind !== 'group') {
          try {
            const labels = Core.names(currentTarget).map(name => Core.memberLabel(Core.resolveMember(ledgerState, name), ledgerState));
            if (labels.length) $('#merch-members').value = labels.join('，');
          } catch (_) {}
        } else if (!readInputValue('merch-members') && prefillMemberLabel) {
          $('#merch-members').value = prefillMemberLabel;
        }
        if (!readInputValue('i-group') && currentTarget && prevKind === 'group') $('#i-group').value = currentTarget;
        $('#i-name').value = '';
      } else if (!old && wasProd && !isProd && !readInputValue('i-name') && prefillMemberLabel && nextKind !== 'group') {
        $('#i-name').value = prefillMemberLabel;
      }
      prevKind = nextKind;
      onContextChanged();
    });

    bindEvent('#i-name', 'input', event => {
      if (!event.isComposing) {
        pickedKind = '';
        phoneTargetManual = false;
        onContextChanged();
      }
    });
    bindEvent('#i-name', 'compositionend', () => {
      pickedKind = '';
      phoneTargetManual = false;
      onContextChanged();
    });
    bindEvent('#i-form', 'change', () => {
      const format = readInputValue('i-form');
      if (format === 'signed' || format === 'unsigned') $('#i-signature').value = format;
      onContextChanged();
    });
    for (const id of ['i-size', 'i-signature']) bindEvent('#' + id, 'change', onContextChanged);
    bindEvent('#item-identities', 'change', () => { if (!old) onContextChanged(); });
    for (const id of ['i-price', 'i-qty']) {
      bindEvent('#' + id, 'input', markPricing);
      bindEvent('#' + id, 'change', markPricing);
    }
    bindEvent('#i-phone-event', 'change', () => {
      const evId = readInputValue('i-phone-event');
      const ev = evId && ledgerState.records.find(record => record.id === evId);
      if (ev && $('#i-phone-date')) $('#i-phone-date').value = ev.date;
    });
    bindEvent('#merch-event', 'change', () => {
      const evId = readInputValue('merch-event');
      const ev = evId && ledgerState.records.find(record => record.id === evId);
      if (ev && $('#merch-date')) $('#merch-date').value = ev.date;
    });

    refreshRecommendations();
    itemDirtyGuard = createDirtyTracker(snapshotItemForm);
    bindEvent('#back-event', 'click', () => {
      if (!eventId) {
        closeModal(false);
        return;
      }
      const goBack = () => {
        if (hasPrevModal('event:' + eventId)) popModal(true);
        else showEvent(eventId);
      };
      if (itemDirtyGuard && itemDirtyGuard()) {
        askConfirm({
          title: '放弃本条修改？',
          message: '放弃本条尚未保存的修改，返回活动详情？',
          okText: '放弃并返回',
          cancelText: '继续编辑',
          danger: true,
        }, goBack);
      } else {
        goBack();
      }
    });

    let savingItem = false;
    function saveItem() {
      if (savingItem) return;
      savingItem = true;
      try {
        const before = Core.clone(ledgerState);
        const itemKind = readInputValue('i-kind');
        const target = readInputValue('i-name');
        if (!target && itemKind !== 'special_drink') {
          throw new Error(itemKind === 'phone' ? '请填写成员或团体' : itemKind === 'merch' ? '请填写周边商品名称' : '请填写成员或团体名称');
        }
        const itemCount = Core.quantity(readInputValue('i-qty'));
        const priceInput = readInputValue('i-price');
        const keepOldPrice = !pricingChanged && old && (
          (initialPrice == null && priceInput === '') ||
          (initialPrice != null && priceInput === Core.money(Core.cents(initialPrice)))
        );
        const unitPrice = (priceInput === '' && old && initialPrice == null && !pricingChanged) ? null : Core.amount(Core.cents(priceInput));
        const total = keepOldPrice ? Core.amount(Core.itemTotal(old)) : Core.amount(Core.cents(priceInput) * itemCount);

        const extraMerchItems = [];
        if (itemKind === 'merch' || itemKind === 'special_drink') {
          const isDrink = itemKind === 'special_drink';
          const linkedProfiles = Core.names(readInputValue('merch-members')).map(name => Core.resolveMember(ledgerState, name));
          const linkedGroups = Core.names(readInputValue('i-group'));
          if (isDrink && !linkedProfiles.length && !linkedGroups.length) throw new Error('特调需至少绑定一位成员或一个团体');

          item.type = isDrink ? 'special_drink' : 'merch';
          item.item_name = isDrink ? (target || '特调') : target;
          item.quantity = itemCount;
          if (unitPrice != null) item.price = unitPrice;
          const linkedOrgs = isDrink ? [] : Core.names(readInputValue('merch-organizers'));
          if (linkedProfiles.length) {
            item.merch_members = linkedProfiles.map(profile => profile.name);
            item.merch_member_ids = linkedProfiles.map(profile => profile.id);
          } else {
            delete item.merch_members;
            delete item.merch_member_ids;
          }
          if (linkedOrgs.length) item.merch_organizers = linkedOrgs;
          else delete item.merch_organizers;

          for (const obsoleteKey of ['cheki_type', 'member', 'member_id', 'members', 'member_ids', 'group_name', 'tickets', 'price_per_ticket', 'benefit_format', 'benefit_label', 'shot_at', 'photo_size', 'signature', 'is_theme']) {
            delete item[obsoleteKey];
          }
          if (!isDrink) {
            syncExtraMerch();
            for (let idx = 0; idx < extraMerch.length; idx++) {
              const sub = extraMerch[idx];
              const subName = (sub.name || '').trim();
              if (!subName && !(sub.price || '').trim()) continue;
              if (!subName) throw new Error('请填写第 ' + (idx + 2) + ' 件周边的商品名称');
              const subQty = Core.quantity(sub.qty || '1');
              const subCents = Core.cents(sub.price || '0');
              const subObj = {
                id: generateId(),
                type: 'merch',
                item_name: subName,
                quantity: subQty,
                price: Core.amount(subCents),
                total_cost: Core.amount(subCents * subQty),
                affiliated_groups: linkedGroups,
                affiliated_group: linkedGroups.join('，'),
                note: readInputValue('i-note'),
                order_number: readInputValue('i-order'),
                created_at: new Date().toISOString(),
              };
              if (linkedProfiles.length) {
                subObj.merch_members = [...item.merch_members];
                subObj.merch_member_ids = [...item.merch_member_ids];
              }
              if (linkedOrgs.length) subObj.merch_organizers = [...linkedOrgs];
              extraMerchItems.push(subObj);
            }
          }
        } else {
          item.type = itemKind === 'phone' ? 'phone' : 'cheki';
          item.cheki_type = itemKind === 'phone' ? (phoneTarget === 'group' ? 'group' : 'individual') : itemKind;
          item.tickets = itemCount;
          for (const obsoleteKey of ['item_name', 'price', 'quantity', 'member', 'member_id', 'members', 'member_ids', 'group_name', 'merch_members', 'merch_member_ids', 'merch_organizers']) {
            delete item[obsoleteKey];
          }
          if (itemKind === 'multi') {
            const profiles = Core.names(target).map(name => Core.resolveMember(ledgerState, name));
            item.members = profiles.map(profile => profile.name);
            item.member_ids = profiles.map(profile => profile.id);
            if (new Set(item.member_ids).size < 2) throw new Error('多人特典至少填写两位不同成员');
          } else if (itemKind === 'individual' || (itemKind === 'phone' && phoneTarget !== 'group')) {
            const profile = Core.resolveMember(ledgerState, target);
            item.member = profile.name;
            item.member_id = profile.id;
          } else {
            item.group_name = target;
          }
          if (itemKind === 'phone') {
            item.benefit_format = 'phone';
            item.benefit_label = '手机合影';
            item.photo_size = '';
            item.signature = '';
            item.is_theme = false;
          } else {
            item.benefit_format = readInputValue('i-form');
            item.benefit_label = Core.benefitTypes(ledgerState)[item.benefit_format] || item.benefit_label || '其它特典';
            item.photo_size = readInputValue('i-size');
            item.signature = readInputValue('i-signature');
            item.is_theme = item.benefit_format === 'theme';
          }
          if (unitPrice != null) item.price_per_ticket = unitPrice;
          if (itemKind !== 'phone' && readInputValue('i-shot')) item.shot_at = Core.validDate(readInputValue('i-shot').slice(0, 10));
          else delete item.shot_at;
        }

        item.total_cost = total;
        item.note = readInputValue('i-note');
        item.order_number = readInputValue('i-order');
        item.attachments = photos.get();

        const next = Core.clone(original);
        if (itemKind === 'individual' || itemKind === 'multi' || (itemKind === 'phone' && phoneTarget !== 'group')) {
          item.participant_groups = identities.collect();
          applyRoles(next, item.participant_groups);
        } else {
          delete item.participant_groups;
          if (itemKind === 'phone' || itemKind === 'group') {
            delete item.affiliated_groups;
            delete item.affiliated_group;
          } else {
            item.affiliated_groups = Core.names(readInputValue('i-group'));
            item.affiliated_group = item.affiliated_groups.join('，');
          }
        }

        const allNewItems = [item, ...extraMerchItems];
        if (itemKind !== 'phone' && itemKind !== 'special_drink' && allNewItems.some(entry => (entry.attachments || []).some(att => window.IdolPhotos.isVideo(att)))) {
          throw new Error('仅手机合影与特调支持保存视频，请先移除视频或切换消费类别');
        }
        if (index == null) next.interactions.push(...allNewItems);
        else next.interactions[index] = item;

        let destinationId = original.id;
        let standalonePhoneSaved = false;
        if (itemKind === 'phone' || itemKind === 'merch') {
          const isPhone = itemKind === 'phone';
          const linkedEventId = isPhone ? readInputValue('i-phone-event') : readInputValue('merch-event');
          standalonePhoneSaved = isPhone && !linkedEventId;
          const targetDate = Core.validDate(isPhone ? readInputValue('i-phone-date') : readInputValue('merch-date'));
          const isSameStandalone = isPhone ? (!linkedEventId && original.standalone_phone) : (!linkedEventId && original.standalone_merch);
          const targetEventId = isSameStandalone ? original.id : linkedEventId;
          if (isSameStandalone) next.date = targetDate;

          if (targetEventId !== original.id) {
            const updated = Core.clone(ledgerState);
            const sourceEvent = updated.records.find(ev => ev.id === original.id);
            if (sourceEvent && index != null) sourceEvent.interactions.splice(index, 1);
            let destination = linkedEventId ? updated.records.find(ev => ev.id === linkedEventId) : null;
            if (linkedEventId && !destination) throw new Error('所选活动已不存在');
            if (!destination) {
              destination = createStandaloneEvent(isPhone ? 'phone' : 'merch', targetDate);
              updated.records.push(destination);
            }
            if (isPhone) {
              if (linkedEventId && targetDate === destination.date) delete item.shot_at;
              else item.shot_at = targetDate;
            }
            destination.interactions.push(...allNewItems);
            destinationId = destination.id;
            updated.records = updated.records.filter(ev => (!ev.standalone_phone && !ev.standalone_merch) || ev.interactions.length > 0 || (ev.attachments || []).length > 0);
            persistState(updated);
            render();
          } else {
            if (isPhone) {
              if (linkedEventId && targetDate === next.date) delete item.shot_at;
              else item.shot_at = targetDate;
            }
            commitEvent(next, !eventId);
          }
        } else {
          commitEvent(next, !eventId);
        }

        const expectedSnapshot = JSON.stringify(ledgerState);
        showEvent(destinationId);
        $('#modal-body').insertAdjacentHTML('afterbegin', '<button id="undo-last-item" class="text">撤销刚才的保存</button>');
        bindEvent('#undo-last-item', 'click', () => {
          if (JSON.stringify(ledgerState) !== expectedSnapshot) {
            throw new Error('后续数据已更新，可通过设置页恢复上一份状态');
          }
          persistState(before);
          render();
          if (eventId && ledgerState.records.some(event => event.id === eventId)) showEvent(eventId);
          else closeModal(true);
          showToast('刚才的明细保存已撤销');
        });
        showToast(
          standalonePhoneSaved
            ? '手机合影已保存'
            : itemKind === 'merch'
              ? '已保存 ' + allNewItems.length + ' 项周边'
              : itemKind === 'special_drink'
                ? '特调已保存，归入原活动'
                : '明细已保存，归入原活动'
        );
      } catch (err) {
        savingItem = false;
        throw err;
      }
    }
    bindEvent('#save-item', 'click', saveItem);
  }

  function showMember(name, memberKind) {
    const ctx = peopleContext();
    if (memberKind === 'group') window.IdolPeople.showGroup(ctx, name, 'activity');
    else window.IdolPeople.showMember(ctx, name, 'activity');
  }

  function exportData() {
    const text = JSON.stringify(ledgerState);
    if (window.AndroidBridge) {
      AndroidBridge.exportBackup(text);
    } else {
      const blob = new Blob([text], { type: 'application/json' });
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = 'idol-backup-' + getTodayDate() + '.json';
      link.click();
      localStorage.setItem('idol-last-export', String(Date.now()));
      if (activeTab === 'backup') render();
      setTimeout(() => URL.revokeObjectURL(link.href), 3000);
    }
  }

  function requestImport() {
    if (window.AndroidBridge) {
      AndroidBridge.importBackup();
    } else {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = '.json,application/json';
      input.onchange = withErrorHandling(async () => {
        if (input.files[0].size > 50 * 1024 * 1024) throw new Error('文件不能超过 50 MB');
        window.onNativeImport(await input.files[0].text());
      });
      input.click();
    }
  }

  window.onNativeProgress = info => {
    const box = $('#progress-overlay');
    if (!box || !info) return;
    if (info.finished) {
      box.classList.add('hidden');
      return;
    }
    const titleEl = $('#progress-title');
    const detailEl = $('#progress-detail');
    const barEl = $('#progress-bar');
    const total = Number(info.total) || 0;
    const done = Number(info.done) || 0;
    const pct = total > 0 ? Math.max(0, Math.min(100, Math.round(done / total * 100))) : 100;
    if (titleEl) titleEl.textContent = info.action === 'import' ? '正在导入备份…' : '正在导出完整备份…';
    if (detailEl) {
      detailEl.textContent = total > 0
        ? '已处理媒体 ' + done + ' / ' + total + ' 项（' + formatBytes(info.bytes) + '）'
        : '正在读写记录数据（' + formatBytes(info.bytes) + '）…';
    }
    if (barEl && barEl.style) barEl.style.width = pct + '%';
    box.classList.remove('hidden');
  };

  window.onNativeImport = text => {
    try {
      const dirty = typeof unsavedCloseGuard === 'function' ? unsavedCloseGuard() : unsavedCloseGuard;
      if (dirty) {
        askConfirm({
          title: '打开备份预览？',
          message: '打开备份预览会放弃当前未保存的修改，是否继续？',
          okText: '继续打开',
          danger: true,
        }, () => previewImport(text, '导入备份'));
        return;
      }
      previewImport(text, '导入备份');
    } catch (err) {
      showToast('无法导入：' + err.message);
    }
  };

  function previewImport(text, title, onlyReplace, allowLegacy) {
    const incoming = Core.parseBackup(text, { allowLegacy: !!allowLegacy });
    const incomingStats = Core.stats(incoming.records);
    const merged = ledgerState ? Core.mergeStates(ledgerState, incoming) : null;

    openModal(
      title,
      '<div class="card">' +
        renderDetailRow('活动 / 明细', incoming.records.length + ' 条 / ' + incomingStats.interactionCount + ' 条') +
        renderDetailRow('总支出', formatCurrency(incomingStats.total)) +
        renderDetailRow('成员档案', incoming.members.length + ' 位') +
        renderDetailRow('时间范围', incoming.records.length ? incoming.records[incoming.records.length - 1].date + ' 至 ' + incoming.records[0].date : '无记录') +
        '</div>' +
        '<div class="notice warn" style="margin-top:14px">恢复整份将覆盖本机现有记录、预算、成员、团体与事务所档案。</div>' +
        (merged && !onlyReplace
          ? '<div class="notice" style="margin-top:12px">合并预览：新增 ' + merged.added + ' 条，完全重复 ' + merged.skipped + ' 条，同 ID 冲突 ' + merged.conflicts + ' 条。<br>' +
            '成员档案新增 ' + merged.membersAdded + ' 位，资料冲突 ' + merged.memberConflicts + ' 位。冲突保留本机内容，合并保留本机预算。</div>'
          : '') +
        '<div class="actions">' +
        (merged && !onlyReplace ? '<button id="merge-import" class="primary">合并新增记录</button>' : '') +
        '<button id="replace-import" class="' + (merged ? 'outline' : 'primary') + '">恢复整份备份</button>' +
        '</div>' +
        '<p class="subtle">仅支持 v1.2.0 及以上版本的手机完整备份。执行前会自动保存当前状态为上一个版本。</p>' +
        '<div id="form-error" class="error"></div>'
    );

    bindEvent('#merge-import', 'click', () => {
      persistState(merged.state);
      closeModal(true);
      render();
      showToast('合并完成：新增 ' + merged.added + ' 条，保留本机冲突 ' + merged.conflicts + ' 条');
    });
    bindEvent('#replace-import', 'click', () => {
      askConfirm({
        title: '恢复整份备份',
        message: '确定用这份备份的 ' + incoming.records.length + ' 条活动替换本机全部记录？执行前会自动保留上一份状态。',
        okText: '确认替换',
        danger: true,
      }, () => {
        persistState(incoming);
        closeModal(true);
        render();
        showToast('备份恢复完成');
      });
    });
  }

  function showCsvExportModal() {
    openModal(
      '导出 CSV 表格',
      renderSelectField('表格内容', 'csv-mode', {
        events: '活动汇总表（每场活动一行，含门票、Drink、主办、总支出）',
        items: '消费明细展开表（每条拍切/手机合影/特调/周边一行）',
      }, 'events') +
        renderSelectField('时间范围', 'csv-scope', {
          all: '全部历史记录（' + ledgerState.records.length + ' 场）',
          current: '当前筛选时段（' + getActiveRange().label + '）',
        }, 'all') +
        '<p class="subtle">导出 UTF-8 编码 CSV（含 BOM，Excel 打开中文不乱码），并对公式前导符号做了安全转义。</p>' +
        '<button id="confirm-export-csv" class="primary" style="width:100%">导出 CSV 文件</button>'
    );
    bindEvent('#confirm-export-csv', 'click', () => {
      const mode = readInputValue('csv-mode');
      const scope = readInputValue('csv-scope');
      const range = scope === 'current' ? getActiveRange() : { start: '', end: '' };
      const csv = Core.buildCsv(ledgerState, { mode, start: range.start, end: range.end });
      const fileName = '偶像活动手账-' + (mode === 'items' ? '消费明细-' : '活动汇总-') + getTodayDate() + '.csv';
      if (window.AndroidBridge && typeof AndroidBridge.exportCsv === 'function') {
        AndroidBridge.exportCsv(csv, fileName);
      } else {
        const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = fileName;
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 3000);
        showToast('CSV 表格已开始下载');
      }
      closeModal(true);
    });
  }

  function restorePreviousState() {
    if (window.AndroidBridge && typeof AndroidBridge.listSnapshots === 'function') {
      let snapshots = [];
      try { snapshots = JSON.parse(AndroidBridge.listSnapshots() || '[]'); } catch (_) {}
      if (Array.isArray(snapshots) && snapshots.length > 0) {
        if (snapshots.length === 1 && typeof AndroidBridge.readSnapshot === 'function') {
          const single = AndroidBridge.readSnapshot(snapshots[0].id);
          if (single) {
            previewImport(single, '恢复上一次保存', true, true);
            return;
          }
        }
        openModal(
          '恢复历史版本',
          '<p class="subtle">自动保留最近 5 次保存前的本地快照，选择任一版本预览后可决定是否恢复：</p>' +
            snapshots.map((snap, idx) => {
              const ts = snap.savedAt ? new Date(snap.savedAt) : new Date(snap.mtime || 0);
              const label = Number.isNaN(ts.getTime()) ? snap.id : ts.toLocaleString('zh-CN');
              return '<button class="profile-row" data-snapshot-id="' + escapeHtml(snap.id) + '">' +
                '<span><strong>' + (idx === 0 ? '最近一次保存 · ' : '') + escapeHtml(label) + '</strong>' +
                '<small>' + snap.records + ' 条活动 · ' + snap.interactions + ' 条明细 · ' + formatBytes(snap.bytes) + '</small></span>' +
                '<span>预览 ›</span></button>';
            }).join('')
        );
        bindAllEvents('[data-snapshot-id]', 'click', btn => {
          const raw = AndroidBridge.readSnapshot(btn.dataset.snapshotId);
          if (!raw) throw new Error('无法读取所选历史快照');
          previewImport(raw, '恢复历史快照', true, true);
        });
        return;
      }
    }
    const text = window.AndroidBridge ? AndroidBridge.readPreviousState() : localStorage.getItem('idol-previous');
    if (!text) throw new Error('暂无上一次保存的副本');
    previewImport(text, '恢复上一次保存', true, true);
  }

  function bindBackupActions() {
    bindEvent('#backup-preferences', 'click', () => window.IdolExtras.preferences(peopleContext()));
    bindEvent('#backup-pricing', 'click', () => window.IdolExtras.pricing(peopleContext()));
    bindEvent('#backup-members', 'click', () => window.IdolPeople.manageMembers(peopleContext()));
    bindEvent('#backup-groups', 'click', () => window.IdolPeople.manageGroups(peopleContext()));
    bindEvent('#backup-organizers', 'click', () => window.IdolPeople.manageOrganizers(peopleContext()));
    bindEvent('#backup-locations', 'click', () => window.IdolExtras.locationManager(peopleContext()));
    bindEvent('#backup-budget', 'click', () => window.IdolExtras.budgetManager(peopleContext()));
    bindEvent('#export-full', 'click', exportData);
    bindEvent('#export-csv', 'click', showCsvExportModal);
    bindEvent('#import', 'click', requestImport);
    bindEvent('#restore-previous', 'click', restorePreviousState);
  }

  function renderStorageError() {
    $('#main').innerHTML =
      '<div class="intro"><h1>数据需要恢复</h1></div>' +
      '<div class="notice warn">' + escapeHtml(storageErrorMessage) + '<br>原数据未被清空，请选择恢复副本或导入备份。</div>' +
      '<div class="stack" style="margin-top:20px"><button id="error-previous" class="primary">预览上一次保存</button><button id="error-import">导入备份</button></div>';
    bindEvent('#error-previous', 'click', restorePreviousState);
    bindEvent('#error-import', 'click', requestImport);
  }

  bindAllEvents('#nav [data-tab]', 'click', el => {
    if (!storageErrorMessage) navigate(el.dataset.tab);
  });
  bindEvent('#add-event', 'click', () => {
    if (storageErrorMessage) throw new Error('请先恢复数据');
    editEvent();
  });

  if (typeof document.addEventListener === 'function') {
    const blockPagePinch = event => {
      if (!event.touches || event.touches.length <= 1) return;
      const target = event.target;
      if (target && typeof target.closest === 'function' && target.closest('#photo-lightbox, .photo-preview')) return;
      event.preventDefault();
    };
    document.addEventListener('touchstart', blockPagePinch, { passive: false });
    document.addEventListener('touchmove', blockPagePinch, { passive: false });
  }

  async function startApp() {
    try {
      const stored = window.AndroidBridge ? AndroidBridge.readState() : localStorage.getItem('idol-state');
      if (stored) {
        const meta = JSON.parse(stored);
        if (meta.__storageError) throw new Error(meta.__storageError);
        const normalized = Core.parseBackup(stored, { allowLegacy: true });
        if (meta.version !== Core.SCHEMA_VERSION || meta.app_version !== Core.APP_VERSION) {
          persistState(normalized);
          showToast('已升级到 ' + Core.APP_VERSION + '，本机记录和预算已保留');
        } else {
          ledgerState = normalized;
        }
      } else {
        persistState(Core.createEmptyState());
      }
      render();
    } catch (err) {
      storageErrorMessage = err.message;
      renderStorageError();
    }
  }

  startApp();
})();
