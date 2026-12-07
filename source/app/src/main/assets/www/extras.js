(function (root) {
  'use strict';

  function saveAndRefresh(ctx, nextState) {
    ctx.persist(nextState);
    ctx.state = ctx.C.validateState(nextState);
    ctx.rerender();
  }

  function confirmAction(ctx, options, onConfirm) {
    if (ctx.askConfirm) {
      ctx.askConfirm(options, onConfirm);
    } else if (confirm(options.message || options)) {
      onConfirm();
    }
  }

  function parseValidMonth(value, errorMessage) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(value) || value.startsWith('0000')) {
      throw new Error(errorMessage);
    }
    return value;
  }

  function showPricingManager(ctx) {
    const C = ctx.C;
    const types = C.benefitTypes(ctx.state);
    const presets = ctx.state.config.price_presets || [];

    const presetCards = presets.map(preset => {
      const targetText = preset.scope === 'all'
        ? '通用'
        : preset.scope === 'member'
          ? C.memberLabel(C.resolveMember(ctx.state, preset.target), ctx.state)
          : preset.target;
      const detail = targetText + ' · ' + (types[preset.format] || preset.format) +
        (preset.size ? ' · ' + preset.size + '寸' : '') +
        (preset.signature ? ' · ' + (preset.signature === 'signed' ? '有签' : '无签') : '') +
        (preset.themed ? ' · 主题' : '');
      return '<div class="card"><div class="row"><strong>' + ctx.esc(preset.name) + '</strong><strong>' + ctx.money(C.cents(preset.price)) + '</strong></div>' +
        '<p>' + ctx.esc(detail) + '</p>' +
        '<div class="actions"><button data-edit-price="' + ctx.esc(preset.id) + '">编辑</button>' +
        '<button data-delete-price="' + ctx.esc(preset.id) + '" class="danger">删除</button></div></div>';
    }).join('');

    const customBenefitRows = (ctx.state.config.benefit_types || []).map(type =>
      '<div class="row"><span>' + ctx.esc(type.label) + (type.counts_as_photo ? ' · 计入拍切' : ' · 计入全部特典') + '</span>' +
      '<button data-edit-benefit="' + ctx.esc(type.id) + '">编辑</button>' +
      '<button data-delete-benefit="' + ctx.esc(type.id) + '" class="text danger">删除</button></div>'
    ).join('');

    ctx.modal(
      '价格与自定义特典',
      '<div class="actions"><button id="add-price" class="primary">新增价格预设</button><button id="add-benefit-type" class="outline">新增特典类型</button></div>' +
        '<p class="subtle">单人录入时优先采用成员预设，其次团体预设，再采用通用预设。实际成交金额保存在每条记录中。</p>' +
        '<h3>常用价格</h3>' +
        presetCards +
        (presets.length ? '' : ctx.empty('尚未设置价格预设')) +
        '<h3>自定义特典</h3>' +
        customBenefitRows
    );

    ctx.on('#add-price', 'click', () => showPricePresetForm(ctx));
    ctx.on('#add-benefit-type', 'click', () => showBenefitTypeForm(ctx));
    ctx.allOn('[data-edit-price]', 'click', button => showPricePresetForm(ctx, button.dataset.editPrice));
    ctx.allOn('[data-delete-price]', 'click', button => {
      confirmAction(ctx, { title: '删除价格预设', message: '确认删除这个价格预设？', okText: '确认删除', danger: true }, () => {
        const next = C.clone(ctx.state);
        next.config.price_presets = presets.filter(preset => preset.id !== button.dataset.deletePrice);
        saveAndRefresh(ctx, next);
        showPricingManager(ctx);
      });
    });
    ctx.allOn('[data-edit-benefit]', 'click', button => showBenefitTypeForm(ctx, button.dataset.editBenefit));
    ctx.allOn('[data-delete-benefit]', 'click', button => {
      const key = 'custom:' + button.dataset.deleteBenefit;
      const inUse = ctx.state.records.some(event => event.interactions.some(item => item.benefit_format === key)) ||
        presets.some(preset => preset.format === key);
      if (inUse) {
        ctx.notify('这个类型已有记录或价格预设，可编辑名称与分类');
        return;
      }
      const next = C.clone(ctx.state);
      next.config.benefit_types = next.config.benefit_types.filter(type => type.id !== button.dataset.deleteBenefit);
      saveAndRefresh(ctx, next);
      showPricingManager(ctx);
    });
  }

  function showPricePresetForm(ctx, id) {
    const C = ctx.C;
    const old = (ctx.state.config.price_presets || []).find(preset => preset.id === id) || {
      id: ctx.uid(),
      name: '',
      scope: 'group',
      target: '',
      format: 'cheki',
      price: 0,
    };

    ctx.modal(
      id ? '编辑价格预设' : '新增价格预设',
      ctx.field('预设名称', 'preset-name', old.name, 'text', 'maxlength="100"') +
        ctx.select('适用范围', 'preset-scope', { group: '指定团体', member: '指定成员', all: '通用' }, old.scope) +
        '<div id="preset-target-field"></div>' +
        ctx.select('特典形式', 'preset-format', C.benefitTypes(ctx.state), old.format) +
        '<div class="form-grid">' +
        ctx.select('尺寸条件', 'preset-size', { '': '任意尺寸', 3: '3寸', 5: '5寸', other: '其它尺寸' }, old.size || '') +
        ctx.select('签名条件', 'preset-signature', { '': '任意', signed: '有签', unsigned: '无签' }, old.signature || '') +
        '</div>' +
        ctx.field('单价（元）', 'preset-price', C.money(C.cents(old.price)), 'text', 'inputmode="decimal"') +
        '<div id="form-error" class="error"></div><button id="save-price" class="primary" style="width:100%">保存价格预设</button>',
      true
    );

    function renderTargetSelector() {
      const scope = ctx.read('preset-scope');
      const rankedMembers = C.rankedMembers
        ? C.rankedMembers(ctx.state)
        : C.memberCatalog(ctx.state).map(profile => ({ id: profile.id, profile, label: C.memberLabel(profile, ctx.state) }));
      const memberItems = rankedMembers.map(row => ({
        value: row.id,
        label: row.label,
        search: row.profile ? [row.profile.name, ...(row.profile.aliases || []), ...(row.profile.groups || [])].join(' ') : row.label,
      }));
      document.querySelector('#preset-target-field').innerHTML = scope === 'all'
        ? ''
        : scope === 'member'
          ? (ctx.searchableSelect
              ? ctx.searchableSelect('成员', 'preset-target', memberItems, old.target, '搜索成员姓名或拼音')
              : ctx.select('成员', 'preset-target', Object.fromEntries(memberItems.map(item => [item.value, item.label])), old.target))
          : ctx.field('团体', 'preset-target', old.scope === 'group' ? old.target : '', 'text', 'autocomplete="off"') +
            ctx.historyPicker('preset-groups');
      if (scope === 'group') ctx.bindHistory('preset-groups', 'preset-target', () => (C.rankedGroups ? C.rankedGroups(ctx.state).map(row => row.name) : C.groupCatalog(ctx.state)));
      if (scope === 'member' && ctx.bindSearchableSelect) ctx.bindSearchableSelect('preset-target', memberItems);
    }

    renderTargetSelector();
    ctx.on('#preset-scope', 'change', renderTargetSelector);
    ctx.on('#save-price', 'click', () => {
      const next = C.clone(ctx.state);
      const scope = ctx.read('preset-scope');
      const name = ctx.read('preset-name');
      if (!name) throw new Error('请填写预设名称');
      const preset = {
        id: old.id,
        name,
        scope,
        target: scope === 'all' ? '' : ctx.read('preset-target'),
        format: ctx.read('preset-format'),
        size: ctx.read('preset-size'),
        signature: ctx.read('preset-signature'),
        themed: ctx.read('preset-format') === 'theme' || Boolean(old.themed),
        price: C.amount(C.cents(ctx.read('preset-price'))),
      };
      next.config.price_presets = (next.config.price_presets || []).filter(row => row.id !== old.id).concat(preset);
      saveAndRefresh(ctx, next);
      showPricingManager(ctx);
      ctx.notify('价格预设已保存');
    });
  }

  function showBenefitTypeForm(ctx, id) {
    const old = (ctx.state.config.benefit_types || []).find(type => type.id === id) || { id: ctx.uid(), label: '', counts_as_photo: false };
    ctx.modal(
      id ? '编辑特典类型' : '新增特典类型',
      ctx.field('特典名称', 'benefit-name', old.label, 'text', 'maxlength="100"') +
        ctx.select('统计分类', 'benefit-photo', { no: '全部特典', yes: '全部特典，并计入拍切记录' }, old.counts_as_photo ? 'yes' : 'no') +
        '<div id="form-error" class="error"></div><button id="save-benefit" class="primary" style="width:100%">保存特典类型</button>',
      true
    );
    ctx.on('#save-benefit', 'click', () => {
      const label = ctx.read('benefit-name');
      if (!label) throw new Error('请填写特典名称');
      const next = ctx.C.clone(ctx.state);
      next.config.benefit_types = (next.config.benefit_types || [])
        .filter(type => type.id !== old.id)
        .concat({ id: old.id, label, counts_as_photo: ctx.read('benefit-photo') === 'yes' });
      saveAndRefresh(ctx, next);
      showPricingManager(ctx);
    });
  }

  function showDisplaySettings(ctx) {
    ctx.modal(
      '显示设置',
      ctx.select('外观', 'pref-theme', { system: '跟随系统', light: '浅色', dark: '深色' }, ctx.state.config.theme || 'system') +
        ctx.select('字号', 'pref-font', { 1: '标准', 1.15: '较大', 1.3: '大字' }, String(ctx.state.config.font_scale || 1)) +
        '<button id="save-preferences" class="primary" style="width:100%">保存设置</button>'
    );
    ctx.on('#save-preferences', 'click', () => {
      const next = ctx.C.clone(ctx.state);
      next.config.theme = ctx.read('pref-theme');
      next.config.font_scale = Number(ctx.read('pref-font'));
      next.config.backup_reminder_days = 0;
      saveAndRefresh(ctx, next);
      ctx.closeModal(true);
      ctx.notify('设置已保存');
    });
  }

  function showActivityCalendar(ctx, restoredState) {
    const init = restoredState || {};
    let month = init.month || ctx.anchor.slice(0, 7);
    let selected = init.selected || '';

    function paint(keepScroll) {
      const summaries = ctx.C.calendarSummary(ctx.state, month);
      const byDate = new Map(summaries.map(day => [day.date, day]));
      const firstDay = new Date(month + '-01T12:00:00');
      const daysInMonth = new Date(firstDay.getFullYear(), firstDay.getMonth() + 1, 0).getDate();
      const leadingBlanks = (firstDay.getDay() + 6) % 7;
      const chosenDay = byDate.get(selected);
      const dayEvents = chosenDay
        ? Array.from(new Map([...chosenDay.events, ...chosenDay.interactions.map(row => row.event)].map(event => [event.id, event])).values())
        : [];

      const calendarCells = ['一', '二', '三', '四', '五', '六', '日'].map(day => '<small>' + day + '</small>').join('') +
        Array.from({ length: leadingBlanks }, () => '<span></span>').join('') +
        Array.from({ length: daysInMonth }, (_, index) => {
          const date = month + '-' + String(index + 1).padStart(2, '0');
          const day = byDate.get(date);
          return '<button data-calendar-date="' + date + '" class="' + (date === selected ? 'active ' : '') + (day ? 'has-record' : '') +
            '" aria-label="' + date + (day ? '，有记录' : '，无记录') + '">' + (index + 1) +
            (day ? '<small>' + day.events.length + '场 / ' + day.photos + '张</small>' : '') + '</button>';
        }).join('');

      const dayDetailsHtml = selected
        ? '<h3>' + ctx.esc(selected) + '</h3>' +
          (chosenDay
            ? ctx.detailLine('活动 / 拍切', chosenDay.events.length + ' 场 / ' + chosenDay.photos + ' 张') +
              ctx.detailLine('活动日支出', ctx.money(chosenDay.total)) +
              dayEvents.map(event => '<button class="interaction-card" data-calendar-event="' + ctx.esc(event.id) + '">' + ctx.esc(event.date + ' · ' + event.event_name) + '</button>').join('')
            : ctx.empty('当天暂无记录'))
        : '<p class="subtle">点选日期查看当天摘要与关联活动。</p>';

      ctx.modal(
        '偶活日历',
        ctx.field('月份', 'calendar-month', month, 'month') +
          '<p class="subtle">活动与支出按活动日期，拍切按拍摄日期。金额为 0 的真实活动也会标记。</p>' +
          '<div class="calendar-grid">' + calendarCells + '</div>' +
          '<div id="calendar-day">' + dayDetailsHtml + '</div>',
        false,
        {
          key: 'calendar',
          snapshot: () => ({ month, selected }),
          preserveScroll: !!keepScroll,
          restore: saved => showActivityCalendar(ctx.fresh ? ctx.fresh() : ctx, saved),
        }
      );

      ctx.on('#calendar-month', 'change', () => {
        month = parseValidMonth(ctx.read('calendar-month'), '请选择有效月份');
        selected = '';
        paint();
      });
      ctx.allOn('[data-calendar-date]', 'click', button => {
        selected = button.dataset.calendarDate;
        paint(true);
      });
      ctx.allOn('[data-calendar-event]', 'click', button => ctx.onEvent(button.dataset.calendarEvent));
    }
    paint();
  }

  function exportAnnualSummaryCard(ctx, review, spend) {
    if (typeof document.createElement !== 'function') return;
    const canvas = document.createElement('canvas');
    const context = canvas && typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null;
    if (!context) {
      ctx.notify('当前环境不支持生成长图');
      return;
    }
    const width = 1080;
    const height = 1560;
    canvas.width = width;
    canvas.height = height;

    const grad = context.createLinearGradient(0, 0, width, height);
    grad.addColorStop(0, '#fff2f6');
    grad.addColorStop(0.55, '#fde2ec');
    grad.addColorStop(1, '#f8c9da');
    context.fillStyle = grad;
    context.fillRect(0, 0, width, height);

    context.fillStyle = 'rgba(255,255,255,0.88)';
    context.fillRect(56, 56, width - 112, height - 112);

    context.fillStyle = '#cc4b78';
    context.font = 'bold 54px sans-serif';
    context.fillText(review.year + ' 年度偶活回顾', 100, 154);
    context.fillStyle = '#8b6876';
    context.font = '28px sans-serif';
    context.fillText('偶像活动手账 · Idol Recorder', 100, 206);

    const kpis = [
      ['年度总支出', ctx.money(review.stats.total)],
      ['活动 / 演出', review.stats.eventCount + ' 条 / ' + (review.stats.eventTypes.performance || 0) + ' 场'],
      ['记录天数 / 城市', review.days + ' 天 / ' + review.cities + ' 城'],
      ['特典 / 手机合影', review.stats.ticketCount + ' 张 / ' + (review.stats.phoneCount || 0) + ' 张'],
    ];
    let y = 274;
    for (const [k, v] of kpis) {
      context.fillStyle = '#fdf6f8';
      context.fillRect(100, y, width - 200, 86);
      context.fillStyle = '#8b6876';
      context.font = '26px sans-serif';
      context.fillText(k, 130, y + 52);
      context.fillStyle = '#3d222c';
      context.font = 'bold 34px sans-serif';
      context.fillText(String(v), 520, y + 54);
      y += 104;
    }

    const monthlyMap = new Map(review.months.map(m => [m.name, m.cost]));
    const months = Array.from({ length: 12 }, (_, idx) => {
      const key = review.year + '-' + String(idx + 1).padStart(2, '0');
      return { label: String(idx + 1) + '月', cost: monthlyMap.get(key) || 0 };
    });
    const peak = Math.max(1, ...months.map(m => m.cost));
    context.fillStyle = '#3d222c';
    context.font = 'bold 30px sans-serif';
    context.fillText('月度消费分布', 100, 742);
    const barTop = 780;
    const barMaxH = 180;
    const barW = 54;
    const gap = 18;
    months.forEach((m, idx) => {
      const x = 100 + idx * (barW + gap);
      const h = Math.max(4, Math.round((m.cost / peak) * barMaxH));
      context.fillStyle = m.cost > 0 ? '#df5e8c' : '#ebd4dd';
      context.fillRect(x, barTop + barMaxH - h, barW, h);
      context.fillStyle = '#8b6876';
      context.font = '20px sans-serif';
      context.fillText(m.label, x + 6, barTop + barMaxH + 30);
    });

    const highlights = [
      ['最常互动成员', review.members[0] ? review.members[0].name + ' · ' + review.members[0].count + ' 张' : '暂无'],
      ['年度支出最高团体', spend.groups[0] ? spend.groups[0].name + ' · ' + ctx.money(spend.groups[0].cost) : '暂无'],
      ['年度支出最高主办', spend.organizers[0] ? spend.organizers[0].name + ' · ' + ctx.money(spend.organizers[0].cost) : '暂无'],
      ['到访最多城市/场地', review.stats.venues[0] ? review.stats.venues[0].name + '（' + review.stats.venues[0].count + ' 次）' : '暂无'],
      ['年度首次见面成员', review.newMembers.length + ' 位'],
    ];
    let hy = 1054;
    for (const [label, val] of highlights) {
      context.fillStyle = '#8b6876';
      context.font = '24px sans-serif';
      context.fillText(label, 100, hy);
      context.fillStyle = '#3d222c';
      context.font = 'bold 28px sans-serif';
      context.fillText(String(val).slice(0, 34), 100, hy + 40);
      hy += 84;
    }

    const dataUrl = canvas.toDataURL('image/png');
    if (root.AndroidBridge && typeof root.AndroidBridge.savePhotoToGallery === 'function') {
      root.AndroidBridge.savePhotoToGallery(dataUrl);
    } else {
      const link = document.createElement('a');
      link.href = dataUrl;
      link.download = 'idol-annual-' + review.year + '.png';
      link.click();
      ctx.notify('年度回顾长图已生成');
    }
  }

  function showAnnualReview(ctx, restoredState) {
    const init = restoredState || {};
    let year = init.year || ctx.anchor.slice(0, 4);

    function paint() {
      const review = ctx.C.annualSummary(ctx.state, year);
      const stats = review.stats;
      const yearRecords = ctx.C.filterRecords(ctx.state.records, { start: year + '-01-01', end: year + '-12-31' });
      const spend = ctx.C.entitySpendingSummary(ctx.state, yearRecords);
      const monthlyCostMap = new Map(review.months.map(row => [row.name, row.cost]));
      const monthSlots = Array.from({ length: 12 }, (_, idx) => {
        const key = String(year).padStart(4, '0') + '-' + String(idx + 1).padStart(2, '0');
        return { label: String(idx + 1), cost: monthlyCostMap.get(key) || 0 };
      });
      const monthPeak = Math.max(1, ...monthSlots.map(slot => slot.cost));
      const miniBarsHtml = '<div class="annual-bars" aria-label="全年各月支出分布">' +
        monthSlots.map(slot => {
          const pct = slot.cost > 0 ? Math.max(8, Math.round(slot.cost / monthPeak * 100)) : 3;
          return '<div class="annual-bar-col"><i style="height:' + pct + '%"></i><small>' + slot.label + '</small></div>';
        }).join('') +
        '</div>';

      const memberRowsHtml = review.members.map(member => {
        const profile = ctx.C.resolveMember(ctx.state, member.id);
        const avatarHtml = root.IdolPeople ? root.IdolPeople.avatar(ctx, profile) : '';
        return '<button class="profile-row" data-review-member="' + ctx.esc(member.id) + '">' + avatarHtml +
          '<span>' + ctx.esc(ctx.C.memberLabel(profile, ctx.state)) + '</span>' +
          '<span>' + member.count + ' 张' + (member.phone_count ? ' · 手机 ' + member.phone_count + '张' : '') + ' · ' + ctx.money(member.cost) + '</span></button>';
      }).join('');

      ctx.modal(
        '年度回顾',
        '<div class="row">' + ctx.field('年份', 'review-year', year, 'number', 'min="1" max="9999"') +
          '<button type="button" id="export-annual-card" class="primary compact" style="margin-top:16px;white-space:nowrap">生成长图</button></div>' +
          '<div class="card">' +
          ctx.detailLine('年度总支出', ctx.money(stats.total)) +
          ctx.detailLine('演出 / 活动日', (stats.eventTypes.performance || 0) + ' 场 / ' + review.days + ' 天') +
          ctx.detailLine('真实城市', review.cities + ' 个') +
          ctx.detailLine('门票 / 免费票', review.tickets.quantity + ' 张 / ' + review.tickets.free + ' 张') +
          ctx.detailLine('手机合影', (stats.phoneCount || 0) + ' 张') +
          ctx.detailLine('首次互动成员', review.newMembers.length + ' 位') +
          (review.months.length ? ctx.detailLine('支出最高月份', review.months[0].name + ' · ' + ctx.money(review.months[0].cost)) : '') +
          (spend.groups[0] ? ctx.detailLine('年度支出最高团体', spend.groups[0].name + ' · ' + ctx.money(spend.groups[0].cost)) : '') +
          (spend.organizers[0] ? ctx.detailLine('年度支出最高主办', spend.organizers[0].name + ' · ' + ctx.money(spend.organizers[0].cost)) : '') +
          (stats.venues[0] ? ctx.detailLine('最常去场地', stats.venues[0].name + ' · ' + stats.venues[0].count + ' 次') : '') +
          miniBarsHtml +
          '</div><h3>年度成员互动</h3>' +
          memberRowsHtml +
          (review.members.length ? '' : ctx.empty('这一年暂无成员互动')) +
          '<details><summary>首次互动成员</summary>' +
          review.newMembers.map(profile => '<p>' + ctx.esc(ctx.C.memberLabel(profile, ctx.state)) + '</p>').join('') +
          '</details><p class="subtle">消费与足迹按活动日期，成员按拍摄日期。首次互动依据现有全部历史记录计算。</p>',
        false,
        { key: 'annual', snapshot: () => ({ year }), restore: saved => showAnnualReview(ctx.fresh ? ctx.fresh() : ctx, saved) }
      );

      ctx.on('#export-annual-card', 'click', () => exportAnnualSummaryCard(ctx, review, spend));
      ctx.on('#review-year', 'change', () => {
        year = ctx.read('review-year');
        paint();
      });
      ctx.allOn('[data-review-member]', 'click', button => {
        root.IdolPeople.showMember(Object.assign({}, ctx, { range: ctx.C.periodRange('year', year + '-01-01') }), button.dataset.reviewMember);
      });
    }
    paint();
  }

  function showLocationManager(ctx, restoredState) {
    const init = restoredState || {};
    let mode = init.mode === 'cities' ? 'cities' : 'venues';
    let query = init.query || '';

    function renderLocationRows() {
      const summary = ctx.C.stats(ctx.state.records);
      const list = (mode === 'cities' ? summary.cities : summary.venues)
        .filter(row => ctx.C.search(row, query, root.IdolPinyin))
        .sort((a, b) => b.count - a.count || b.cost - a.cost || String(b.last_date || '').localeCompare(String(a.last_date || '')) || a.name.localeCompare(b.name, 'zh'));
      const host = document.querySelector('#loc-mgr-list');
      if (!host) return;
      host.innerHTML = list.map((row, idx) =>
        '<button type="button" class="profile-row" data-loc-edit="' + idx + '">' +
        '<span><strong>' + ctx.esc(row.name) + '</strong>' +
        '<small>' + (mode === 'venues' && ctx.C.isPhysicalLocation(row.city) ? ctx.esc(row.city) + ' · ' : '') + row.count + ' 次 · ' + ctx.money(row.cost) + '</small></span>' +
        '<span>规范 / 合并 ›</span></button>'
      ).join('') || ctx.empty('暂无匹配的' + (mode === 'cities' ? '城市' : '场地'));

      ctx.allOn('[data-loc-edit]', 'click', btn => {
        const target = list[Number(btn.dataset.locEdit)];
        if (!target) return;
        const label = mode === 'cities' ? '城市' : '场地';
        const candidates = list.filter(item => item.name !== target.name).map(item => item.name);
        ctx.modal(
          '规范或合并' + label,
          '<div class="card">' +
            ctx.detailLine('当前' + label, target.name) +
            (mode === 'venues' && target.city ? ctx.detailLine('所属城市', target.city) : '') +
            ctx.detailLine('关联活动', target.count + ' 场') +
            '</div>' +
            ctx.field('修改为新的' + label + '名称（填已有名称将自动合并）', 'loc-new-name', target.name, 'text', 'maxlength="300" autocomplete="off"') +
            ctx.historyPicker('loc-merge-history', '从已有' + label + '选择合并目标') +
            '<div id="form-error" class="error"></div>' +
            '<button type="button" id="confirm-loc-rename" class="primary" style="width:100%">保存并同步所有活动</button>',
          true
        );
        ctx.bindHistory('loc-merge-history', 'loc-new-name', () => candidates);
        ctx.on('#confirm-loc-rename', 'click', () => {
          const nextName = ctx.read('loc-new-name');
          if (!nextName || nextName === '-') throw new Error('请填写有效的' + label + '名称');
          if (nextName === target.name) throw new Error('新名称与原名称相同');
          const runRename = () => {
            const res = ctx.C.renameLocation(ctx.state, mode, target.name, nextName, mode === 'venues' ? target.city : '');
            saveAndRefresh(ctx, res.state);
            ctx.notify('已将「' + target.name + '」更新为「' + nextName + '」（同步 ' + res.updated + ' 场活动）');
            showLocationManager(Object.assign({}, ctx, { state: res.state }), { mode, query });
          };
          if (candidates.includes(nextName)) {
            confirmAction(ctx, {
              title: '合并' + label + '名称',
              message: '确定将「' + target.name + '」关联的 ' + target.count + ' 场活动合并到「' + nextName + '」？',
              okText: '确认合并',
            }, runRename);
            return;
          }
          runRename();
        });
      });
    }

    ctx.modal(
      '城市与场地规范管理',
      '<div class="segmented"><button type="button" data-loc-mode="venues" class="' + (mode === 'venues' ? 'active' : '') + '">场地</button>' +
        '<button type="button" data-loc-mode="cities" class="' + (mode === 'cities' ? 'active' : '') + '">城市</button></div>' +
        '<input id="loc-mgr-query" class="search" autocomplete="off" placeholder="搜索城市、场地名称或拼音" value="' + ctx.esc(query) + '">' +
        '<p class="subtle">按活动次数与消费金额排序。点按任一项可一键更名或将多个别名合并为同一名称。</p>' +
        '<div id="loc-mgr-list"></div>',
      false,
      { key: 'mgr:locations', snapshot: () => ({ mode, query }), restore: saved => showLocationManager(ctx.fresh ? ctx.fresh() : ctx, saved) }
    );

    ctx.allOn('[data-loc-mode]', 'click', btn => {
      mode = btn.dataset.locMode === 'cities' ? 'cities' : 'venues';
      document.querySelectorAll('[data-loc-mode]').forEach(el => el.classList.toggle('active', el === btn));
      renderLocationRows();
    });
    const searchHandler = event => {
      if (event.isComposing) return;
      query = event.target.value;
      renderLocationRows();
    };
    ctx.on('#loc-mgr-query', 'input', searchHandler);
    ctx.on('#loc-mgr-query', 'compositionend', searchHandler);
    renderLocationRows();
  }

  function showBudgetManager(ctx) {
    const now = new Date();
    const fallbackMonth = String(now.getFullYear()).padStart(4, '0') + '-' + String(now.getMonth() + 1).padStart(2, '0');
    let month = ctx.anchor && /^\d{4}-\d{2}/.test(ctx.anchor) ? ctx.anchor.slice(0, 7) : fallbackMonth;

    function paint() {
      const overrides = ctx.state.config.monthly_budgets || {};
      const defaultBudget = ctx.state.config.monthly_budget || 0;
      const hasOverride = Object.prototype.hasOwnProperty.call(overrides, month);
      const currentValue = hasOverride ? overrides[month] : defaultBudget;
      const entries = Object.entries(overrides).sort((a, b) => b[0].localeCompare(a[0]));

      ctx.modal(
        '预算管理',
        '<div class="card"><h3>指定月份预算</h3>' +
          ctx.field('月份', 'budget-month', month, 'month') +
          ctx.field('该月预算金额（元）；0 表示不设预算', 'budget-month-amount', currentValue, 'text', 'inputmode="decimal"') +
          '<p class="subtle">' + (hasOverride ? '本月已单独设置预算，将优先于默认月预算。' : '本月暂未单独设置，当前沿用默认月预算。') + '</p>' +
          '<div class="actions"><button id="save-month-budget" class="primary">保存该月预算</button>' +
          (hasOverride ? '<button id="clear-month-budget" class="outline">恢复默认</button>' : '') +
          '</div></div>' +
          '<div class="section-title"><h3>默认每月预算</h3></div>' +
          '<div class="card">' +
          ctx.field('默认金额（元）；未单独设置的月份使用', 'budget-default-amount', defaultBudget, 'text', 'inputmode="decimal"') +
          '<button id="save-default-budget" class="outline" style="width:100%">保存默认月预算</button></div>' +
          (entries.length
            ? '<div class="section-title row"><h3>已单独设置的月份</h3><small>' + entries.length + ' 个</small></div>' +
              entries.map(([key, value]) =>
                '<button class="profile-row" data-budget-month="' + ctx.esc(key) + '">' +
                '<span><strong>' + ctx.esc(key) + '</strong><small>单独预算 ' + ctx.esc(ctx.money(ctx.C.cents(value))) + '</small></span>' +
                '<span>修改 ›</span></button>'
              ).join('')
            : '') +
          '<div id="form-error" class="error"></div>' +
          '<p class="subtle">预算按自然月使用，总览界面自动读取当月对应预算。</p>'
      );

      ctx.on('#budget-month', 'change', () => {
        month = parseValidMonth(ctx.read('budget-month'), '请选择有效的月份（YYYY-MM）');
        paint();
      });
      ctx.on('#save-month-budget', 'click', () => {
        month = parseValidMonth(ctx.read('budget-month'), '请选择有效的月份（YYYY-MM）');
        const next = ctx.C.clone(ctx.state);
        next.config.monthly_budgets = Object.assign({}, next.config.monthly_budgets || {}, {
          [month]: ctx.C.amount(ctx.C.cents(ctx.read('budget-month-amount'))),
        });
        saveAndRefresh(ctx, next);
        ctx.notify('已保存 ' + month + ' 预算');
        paint();
      });
      ctx.on('#clear-month-budget', 'click', () => {
        const next = ctx.C.clone(ctx.state);
        if (next.config.monthly_budgets) {
          delete next.config.monthly_budgets[month];
          if (!Object.keys(next.config.monthly_budgets).length) delete next.config.monthly_budgets;
        }
        saveAndRefresh(ctx, next);
        ctx.notify('已恢复 ' + month + ' 使用默认预算');
        paint();
      });
      ctx.on('#save-default-budget', 'click', () => {
        const next = ctx.C.clone(ctx.state);
        next.config.monthly_budget = ctx.C.amount(ctx.C.cents(ctx.read('budget-default-amount')));
        saveAndRefresh(ctx, next);
        ctx.notify('默认月预算已保存');
        paint();
      });
      ctx.allOn('[data-budget-month]', 'click', button => {
        month = button.dataset.budgetMonth;
        paint();
      });
    }
    paint();
  }

  root.IdolExtras = {
    pricing: showPricingManager,
    preferences: showDisplaySettings,
    calendar: showActivityCalendar,
    annual: showAnnualReview,
    budgetManager: showBudgetManager,
    locationManager: showLocationManager,
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
