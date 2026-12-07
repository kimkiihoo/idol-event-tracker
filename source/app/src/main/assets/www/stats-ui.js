(function (root) {
  'use strict';

  const EVENT_LABELS = {
    performance: '演出',
    phone_photo: '手机合影',
    online_cheki: '电切',
    bonus_only: '单独特典会',
    off_meeting: 'off会',
    theme_homework: '宿题/主题',
    merch_only: '周边',
    other: '其它活动',
  };

  const FORM_LABELS = {
    cheki: '普通切',
    signed: '签名切',
    unsigned: '无签切',
    online: '电切',
    theme: '主题切',
    homework: '宿题/主题',
    other: '其它特典',
  };

  const ENTITY_SPEND_META = [
    { kind: 'members', title: '成员花费', unit: '位', empty: '本时段暂无成员消费记录' },
    { kind: 'groups', title: '团体花费', unit: '个', empty: '本时段暂无团体消费记录' },
    { kind: 'organizers', title: '事务所花费', unit: '家', empty: '本时段暂无事务所消费记录' },
  ];

  const statsViewState = {
    citiesExpanded: false,
    venuesExpanded: false,
    citiesSort: 'cost',
    venuesSort: 'cost',
    merchExpanded: false,
    monthsExpanded: false,
    membersExpanded: false,
    groupsExpanded: false,
    organizersExpanded: false,
  };

  let latestSnapshot = null;

  const fallbackEscape = value =>
    String(value == null ? '' : value).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

  const escapeText = (ctx, value) => (ctx.esc || fallbackEscape)(String(value == null ? '' : value));

  const formatMoneyHtml = (ctx, value) => escapeText(ctx, ctx.money ? ctx.money(value) : '¥' + ctx.C.money(value));

  function getLocalToday() {
    const date = new Date();
    return String(date.getFullYear()).padStart(4, '0') + '-' + String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0');
  }

  function parseUtcDate(text) {
    const [year, month, day] = text.split('-').map(Number);
    const date = new Date(0);
    date.setUTCHours(0, 0, 0, 0);
    date.setUTCFullYear(year, month - 1, day);
    return date;
  }

  function formatUtcDate(date) {
    return String(date.getUTCFullYear()).padStart(4, '0') + '-' + String(date.getUTCMonth() + 1).padStart(2, '0') + '-' + String(date.getUTCDate()).padStart(2, '0');
  }

  function shiftUtcDay(text, delta) {
    const date = parseUtcDate(text);
    date.setUTCDate(date.getUTCDate() + delta);
    return formatUtcDate(date);
  }

  function formatUtcCalendarDate(year, month, day) {
    const date = new Date(0);
    date.setUTCHours(0, 0, 0, 0);
    date.setUTCFullYear(year, month - 1, day);
    return formatUtcDate(date);
  }

  function getDateBounds(ctx) {
    const dates = ctx.records.map(row => row.date).sort();
    const start = (ctx.range && ctx.range.start) || dates[0] || getLocalToday();
    const end = (ctx.range && ctx.range.end) || dates[dates.length - 1] || start;
    return { start, end };
  }

  function formatRangeLabel(ctx) {
    if (ctx.range && ctx.range.start && ctx.range.end) return ctx.range.start + ' 至 ' + ctx.range.end;
    if (!ctx.records.length) return '全部时间 · 暂无活动';
    const range = getDateBounds(ctx);
    return '全部时间 · ' + range.start + ' 至 ' + range.end;
  }

  function renderMetricCard(ctx, label, value, note, kind) {
    return '<button class="card metric" data-stats-action="detail" data-detail="' + kind + '">' +
      '<small>' + escapeText(ctx, label) + ' ›</small>' +
      '<strong>' + value + '</strong>' +
      '<small>' + escapeText(ctx, note || '') + '</small>' +
      '</button>';
  }

  function formatPercent(value, total) {
    return total > 0 ? (value / total * 100).toFixed(1) + '%' : '0.0%';
  }

  function renderRatioBar(ctx, label, cost, total, note, kind) {
    const width = total > 0 ? Math.max(0, Math.min(100, cost / total * 100)) : 0;
    const tag = kind ? 'button' : 'div';
    const attr = kind ? ' data-stats-action="detail" data-detail="' + escapeText(ctx, kind) + '"' : '';
    return '<' + tag + ' class="bar-row"' + attr + '>' +
      '<div class="row"><span>' + escapeText(ctx, label) + '</span><strong>' + formatMoneyHtml(ctx, cost) + '</strong></div>' +
      '<div class="bar-track" aria-hidden="true"><i style="width:' + width.toFixed(3) + '%"></i></div>' +
      '<div class="row stats-bar-note"><small>' + escapeText(ctx, note || '') + '</small><small>' + formatPercent(cost, total) + '</small></div>' +
      '</' + tag + '>';
  }

  function renderPeriodComparison(ctx, stats) {
    const range = ctx.range;
    if (!range || !range.previousStart || !range.previousEnd) return '';
    const previous = ctx.C.stats(ctx.C.filterRecords(ctx.state.records, { start: range.previousStart, end: range.previousEnd }));
    const delta = stats.total - previous.total;
    const change = previous.total === 0
      ? (stats.total === 0 ? '两期均无支出' : '上期为 0，不计算涨幅')
      : (delta > 0 ? '增加 ' : delta < 0 ? '减少 ' : '持平 ') + (delta === 0 ? '' : (Math.abs(delta) / previous.total * 100).toFixed(1) + '%');
    const todayText = getLocalToday();
    const unfinished = range.end >= todayText && range.start <= todayText;
    const future = range.start > todayText;
    const note = unfinished ? '本期尚未结束；以下与上一个完整周期比较。' : future ? '本期为未来时段；只统计已经录入的活动。' : '与上一个完整周期比较。';
    return '<div class="card stats-comparison">' +
      '<div class="row wrap"><h3>与上期比较</h3><span class="tag gray">' + escapeText(ctx, change) + '</span></div>' +
      '<p class="chart-note">' + escapeText(ctx, note) + '</p>' +
      '<div class="stats-compare-grid">' +
      '<div><small>本期支出</small><strong>' + formatMoneyHtml(ctx, stats.total) + '</strong></div>' +
      '<div><small>上期支出</small><strong>' + formatMoneyHtml(ctx, previous.total) + '</strong></div>' +
      '<div><small>金额变化</small><strong>' + (delta > 0 ? '+' : '') + formatMoneyHtml(ctx, delta) + '</strong></div>' +
      '</div>' +
      '<div class="stats-compare-facts">' +
      '<span>活动 ' + previous.eventCount + ' → ' + stats.eventCount + ' 条</span>' +
      '<span>演出 ' + (previous.eventTypes.performance || 0) + ' → ' + (stats.eventTypes.performance || 0) + ' 场</span>' +
      '<span>特典 ' + previous.ticketCount + ' → ' + stats.ticketCount + ' 张</span>' +
      '</div>' +
      '<p class="chart-note">上期：' + escapeText(ctx, range.previousStart) + ' 至 ' + escapeText(ctx, range.previousEnd) + '</p>' +
      '<button class="text stats-period-link" data-stats-action="previous">查看上期统计 →</button>' +
      '</div>';
  }

  function buildTrendData(ctx) {
    const range = getDateBounds(ctx);
    const spanDays = Math.round((parseUtcDate(range.end) - parseUtcDate(range.start)) / 86400000) + 1;
    const spanMonths = (Number(range.end.slice(0, 4)) - Number(range.start.slice(0, 4))) * 12 +
      Number(range.end.slice(5, 7)) - Number(range.start.slice(5, 7)) + 1;
    const unit = spanDays <= 31 ? 'day' : spanDays <= 120 ? 'week' : spanMonths <= 60 ? 'month' : 'year';
    const label = { day: '按日', week: '按周', month: '按月', year: '按年' }[unit];

    const buckets = [];
    let cursor = range.start;
    while (cursor <= range.end && buckets.length < 10000) {
      const [year, month, day] = cursor.split('-').map(Number);
      let end, key, text;
      if (unit === 'day') {
        end = cursor;
        key = cursor;
        text = month + '/' + day;
      } else if (unit === 'week') {
        const weekday = (parseUtcDate(cursor).getUTCDay() + 6) % 7;
        end = shiftUtcDay(cursor, 6 - weekday);
        key = shiftUtcDay(cursor, -weekday);
        text = month + '/' + day;
      } else if (unit === 'month') {
        end = formatUtcCalendarDate(year, month + 1, 0);
        key = cursor.slice(0, 7);
        text = spanMonths > 12 ? String(year).slice(-2) + '/' + month : month + '月';
      } else {
        end = formatUtcCalendarDate(year, 12, 31);
        key = String(year);
        text = year + '年';
      }
      if (end > range.end) end = range.end;
      buckets.push({ start: cursor, end, key, text, cost: 0, count: 0 });
      cursor = shiftUtcDay(end, 1);
    }

    const byKey = new Map(buckets.map(row => [row.key, row]));
    for (const record of ctx.records) {
      let key = record.date;
      if (unit === 'week') key = shiftUtcDay(key, -((parseUtcDate(key).getUTCDay() + 6) % 7));
      else if (unit === 'month') key = key.slice(0, 7);
      else if (unit === 'year') key = key.slice(0, 4);
      const bucket = byKey.get(key);
      if (bucket) {
        bucket.cost += ctx.C.eventTotal(record);
        bucket.count++;
      }
    }
    return { unit, label, buckets };
  }

  function renderTrendChart(ctx, data) {
    const peak = Math.max(0, ...data.buckets.map(row => row.cost));
    const peakRow = data.buckets.find(row => row.cost === peak);
    const todayText = getLocalToday();
    const chart = data.buckets.map((row, index) => {
      const height = peak ? row.cost / peak * 78 : 0;
      const isFuture = row.start > todayText;
      const aria = row.start + ' 至 ' + row.end + '，' + (ctx.money ? ctx.money(row.cost) : ctx.C.money(row.cost)) + '，' + row.count + ' 条活动';
      return '<button class="chart-column stats-column' + (isFuture ? ' stats-future' : '') + '" data-stats-action="trend" data-index="' + index + '" aria-label="' + escapeText(ctx, aria) + '">' +
        '<i class="' + (row.cost === 0 ? 'stats-zero' : '') + '" style="height:' + height.toFixed(3) + '%"></i>' +
        '<small>' + escapeText(ctx, row.text) + '</small></button>';
    }).join('');
    const note = ctx.records.length && peakRow
      ? '最高时段：' + peakRow.start + (peakRow.start === peakRow.end ? '' : ' 至 ' + peakRow.end) + ' · ' + (ctx.money ? ctx.money(peak) : ctx.C.money(peak))
      : '当前时段没有支出记录。';
    const minWidthAttr = data.buckets.length > 16 ? ' style="min-width:' + (data.buckets.length * 30) + 'px"' : '';
    return '<div class="section-title row"><h2>支出趋势</h2><button class="text" data-stats-action="monthly-detail">详情 · 月度汇总 ›</button></div>' +
      '<div class="card">' +
      '<div class="row"><small id="stats-trend-caption">最高时段支出</small><strong id="stats-trend-amount">' + formatMoneyHtml(ctx, peak) + '</strong></div>' +
      '<div class="stats-chart-scroll"><div class="chart stats-chart"' + minWidthAttr + '>' + chart + '</div></div>' +
      '<div id="stats-trend-detail" class="chart-note">' + escapeText(ctx, note) + '</div>' +
      '<p class="chart-note">点按柱形查看金额与活动数；空白时段按 0 计入。' +
      (data.unit === 'week' ? '每周从周一开始，首尾仅包含所选日期。' : '') +
      (data.unit === 'year' ? '历史跨度超过 60 个月，改为按年展示。' : '') +
      '</p></div>';
  }

  function sortLocations(rows, order) {
    const compareText = (a, b) => a.localeCompare(b, 'zh') || (a < b ? -1 : a > b ? 1 : 0);
    return rows.slice().sort((a, b) => {
      const primary = order === 'latest'
        ? String(b.last_date || '').localeCompare(String(a.last_date || '')) || (b.cost - a.cost)
        : order === 'count'
          ? (b.count - a.count) || (b.cost - a.cost)
          : (b.cost - a.cost) || (b.count - a.count);
      return primary || compareText(a.name, b.name) || compareText(a.city || '', b.city || '');
    });
  }

  function renderLocationControls(which) {
    const sortLabels = [['cost', '按金额'], ['count', '按次数'], ['latest', '按最新日期']];
    return '<div class="segmented stats-location-sort" aria-label="' + (which === 'cities' ? '城市' : '场地') + '排序">' +
      sortLabels.map(([key, label]) =>
        '<button data-stats-action="location-sort" data-location="' + which + '" data-sort="' + key + '" class="' +
        (statsViewState[which + 'Sort'] === key ? 'active' : '') + '">' + label + '</button>'
      ).join('') +
      '</div>';
  }

  function renderLocationList(ctx, stats, which) {
    const isVenue = which === 'venues';
    const rows = sortLocations(stats[which], statsViewState[which + 'Sort']);
    const expanded = statsViewState[which + 'Expanded'];
    if (!rows.length) return '<div class="empty">本时段暂无' + (isVenue ? '场地' : '城市') + '记录。</div>';
    return rows.slice(0, expanded ? rows.length : 8).map(row =>
      '<button class="stats-location" data-stats-action="location-detail" data-location="' + which + '" data-name="' + escapeText(ctx, row.name) + '" data-city="' + escapeText(ctx, row.city || '') + '">' +
      '<div><strong>' + escapeText(ctx, row.name === '-' ? '未指定 / 线上' : row.name) + '</strong>' +
      '<small>' + (isVenue && ctx.C.isPhysicalLocation(row.city) ? escapeText(ctx, row.city) + ' · ' : '') +
      row.count + ' 条活动' + (row.last_date ? ' · 最近 ' + escapeText(ctx, row.last_date) : '') + '</small></div>' +
      '<strong>' + formatMoneyHtml(ctx, row.cost) + '</strong></button>'
    ).join('') +
      (rows.length > 8 ? '<button class="text stats-show-all" data-stats-action="' + which + '-expanded">' + (expanded ? '收起' : '查看全部 ' + rows.length + ' 项') + '</button>' : '');
  }

  function renderMerchandiseRows(ctx, stats) {
    const rows = stats.merchRanking.slice().sort((a, b) => b.cost - a.cost || a.name.localeCompare(b.name, 'zh'));
    if (!rows.length) return '<div class="empty">本时段没有周边购买记录。</div>';
    return rows.slice(0, statsViewState.merchExpanded ? rows.length : 10).map((row, index) =>
      '<div class="rank stats-product">' +
      '<span class="num">' + (index + 1) + '</span>' +
      '<span><strong>' + escapeText(ctx, row.name) + '</strong><small>数量：' + row.count + '</small></span>' +
      '<span class="right"><strong>' + formatMoneyHtml(ctx, row.cost) + '</strong><small>' + formatPercent(row.cost, stats.merch) + ' 周边支出</small></span>' +
      '</div>'
    ).join('') +
      (rows.length > 10 ? '<button class="text stats-show-all" data-stats-action="merch-expanded">' + (statsViewState.merchExpanded ? '收起' : '查看全部 ' + rows.length + ' 种商品') + '</button>' : '');
  }

  function renderMerchandiseSection(ctx, stats) {
    return '<div class="section-title row"><h2>周边商品</h2><small>' + stats.merchCount + ' 件 · ' + stats.merchRanking.length + ' 种</small></div>' +
      '<div class="card">' +
      '<div class="row"><small>本期周边总额 · 按金额排序</small><strong>' + formatMoneyHtml(ctx, stats.merch) + '</strong></div>' +
      '<div id="stats-merchandise">' + renderMerchandiseRows(ctx, stats) + '</div>' +
      '<p class="chart-note">仅统计周边明细，同名商品合并；数量按各明细的购买数量求和。商品金额合计与本期周边支出一致。</p>' +
      '</div>';
  }

  function buildMonthlyData(ctx) {
    const range = getDateBounds(ctx);
    const startIndex = Number(range.start.slice(0, 4)) * 12 + Number(range.start.slice(5, 7)) - 1;
    const endIndex = Number(range.end.slice(0, 4)) * 12 + Number(range.end.slice(5, 7)) - 1;
    const actualStart = Math.max(startIndex, endIndex - 119);
    const byMonth = new Map();
    for (const record of ctx.records) {
      const key = record.date.slice(0, 7);
      if (!byMonth.has(key)) byMonth.set(key, []);
      byMonth.get(key).push(record);
    }
    const rows = [];
    for (let index = endIndex; index >= actualStart; index--) {
      const year = Math.floor(index / 12);
      const month = index % 12 + 1;
      const key = String(year).padStart(4, '0') + '-' + String(month).padStart(2, '0');
      const start = key + '-01';
      const end = formatUtcCalendarDate(year, month + 1, 0);
      const summary = ctx.C.stats(byMonth.get(key) || []);
      if (!summary.eventCount) continue;
      rows.push({
        key,
        start: start < range.start ? range.start : start,
        end: end > range.end ? range.end : end,
        events: summary.eventCount,
        performances: summary.eventTypes.performance || 0,
        benefits: summary.ticketCount,
        total: summary.total,
      });
    }
    return { rows, truncated: actualStart > startIndex, totalMonths: endIndex - startIndex + 1 };
  }

  function renderMonthlyTableRows(ctx, data) {
    const rows = data.rows.slice(0, statsViewState.monthsExpanded ? data.rows.length : 12);
    const visibleTotal = rows.reduce((sum, row) => sum + row.total, 0);
    let html = '<div class="stats-month-scroll"><table class="stats-month-table">' +
      '<thead><tr><th scope="col">年月</th><th scope="col">活动</th><th scope="col">演出</th><th scope="col">特典<br>张</th><th scope="col">支出</th></tr></thead><tbody>';
    html += rows.map(row =>
      '<tr><th scope="row"><button class="text" data-stats-action="month-period" data-start="' + row.start + '" data-end="' + row.end + '">' + row.key + '</button></th>' +
      '<td>' + row.events + '</td><td>' + row.performances + '</td><td>' + row.benefits + '</td><td>' + formatMoneyHtml(ctx, row.total) + '</td></tr>'
    ).join('');
    html += '</tbody></table></div><div class="row stats-month-total"><small>展示 ' + rows.length + ' 个月的支出合计</small><strong>' + formatMoneyHtml(ctx, visibleTotal) + '</strong></div>';
    if (data.rows.length > 12) {
      html += '<button class="text stats-show-all" data-stats-action="months-expanded">' +
        (statsViewState.monthsExpanded ? '收起为最近 12 个月' : '展开 ' + data.rows.length + ' 个月') + '</button>';
    }
    return html;
  }

  function renderMonthlyModalContent(ctx, data) {
    if (!data) return '';
    if (!data.rows.length) return '<div class="empty">本时段暂无活动记录。</div>';
    const truncatedHint = data.truncated
      ? '本范围共 ' + data.totalMonths + ' 个月，表格仅显示最近 120 个月；总览与趋势仍包含全部所选记录。'
      : '';
    return '<p class="chart-note">仅显示有活动记录的月份</p><div class="card"><div id="stats-monthly">' +
      renderMonthlyTableRows(ctx, data) +
      '</div><p class="chart-note">按当前所选日期汇总，首尾月份仅计算范围内的记录，与上方趋势口径一致。点按月份查看该月。' + truncatedHint + '</p></div>';
  }

  function renderEntityAvatar(ctx, kind, id, name) {
    if (root.IdolPeople && typeof root.IdolPeople.avatar === 'function' && ctx.state) {
      const profile = kind === 'members'
        ? ctx.C.resolveMember(ctx.state, id)
        : kind === 'groups'
          ? ctx.C.groupProfile(ctx.state, id)
          : ctx.C.organizerProfile(ctx.state, id);
      return root.IdolPeople.avatar(ctx, profile, 'sm');
    }
    return '<span class="avatar sm" aria-hidden="true">' + escapeText(ctx, String(name || '?').slice(0, 1)) + '</span>';
  }

  function renderEntitySpendRows(ctx, kind, rows, periodTotal, emptyMessage) {
    if (!rows.length) return '<div class="empty">' + escapeText(ctx, emptyMessage) + '</div>';
    const expanded = !!statsViewState[kind + 'Expanded'];
    const visible = rows.slice(0, expanded ? rows.length : 5);
    const topCost = Math.max(1, rows[0].cost || 0);
    return visible.map((row, index) => {
      const parts = [];
      if (row.chekiCount) parts.push('特典 ' + row.chekiCount + ' 张');
      if (row.phoneCount) parts.push('手机 ' + row.phoneCount + ' 张');
      if (row.specialDrinkCount) parts.push('特调 ' + row.specialDrinkCount + ' 杯');
      if (row.merchCount) parts.push('周边 ' + row.merchCount + ' 件');
      if (row.eventCount) parts.push('主办 ' + row.eventCount + ' 场');
      if (periodTotal > 0) parts.push('占本期 ' + formatPercent(row.cost, periodTotal));
      const width = row.cost > 0 ? Math.max(4, Math.min(100, row.cost / topCost * 100)) : 0;
      return '<button type="button" class="stats-entity-row" data-stats-action="entity-open" data-entity="' + escapeText(ctx, kind) + '" data-id="' + escapeText(ctx, row.id) + '">' +
        '<div class="stats-entity-top">' +
        '<span class="stats-entity-left"><span class="rank-index">' + (index + 1) + '</span>' + renderEntityAvatar(ctx, kind, row.id, row.name) +
        '<span class="stats-entity-meta"><strong>' + escapeText(ctx, row.name) + '</strong><small>' + escapeText(ctx, parts.join(' · ') || '暂无消费数量') + '</small></span></span>' +
        '<span class="stats-entity-right"><strong>' + formatMoneyHtml(ctx, row.cost) + '</strong><span class="muted">›</span></span>' +
        '</div>' +
        '<div class="bar-track" aria-hidden="true"><i style="width:' + width.toFixed(2) + '%"></i></div>' +
        '</button>';
    }).join('') +
      (rows.length > 5 ? '<button type="button" class="text stats-show-all" data-stats-action="entity-expand" data-entity="' + escapeText(ctx, kind) + '">' + (expanded ? '收起' : '查看全部 ' + rows.length + ' 项') + '</button>' : '');
  }

  function renderEntitySpendSection(ctx, stats, entitySpend) {
    const scopeLabel = (ctx.range && ctx.range.label) || '全部时间';
    return '<div class="section-title row"><h2>对象花费</h2><small>' + escapeText(ctx, scopeLabel + ' · 按金额降序') + '</small></div>' +
      ENTITY_SPEND_META.map(meta => {
        const rows = entitySpend[meta.kind] || [];
        const sum = rows.reduce((total, row) => total + row.cost, 0);
        return '<div class="card entity-spend-card"><div class="row entity-spend-head"><h3>' + escapeText(ctx, meta.title) + '</h3><small>' +
          (rows.length ? rows.length + ' ' + meta.unit + ' · 合计 ' + formatMoneyHtml(ctx, sum) : '暂无消费') +
          '</small></div><div id="stats-entity-' + meta.kind + '">' + renderEntitySpendRows(ctx, meta.kind, rows, stats.total, meta.empty) + '</div></div>';
      }).join('') +
      '<p class="chart-note">均按所选时段与花费金额由高到低排序；多人合影按人数均摊至分；事务所花费统计其主办活动的门票及旗下偶像团体的全部花费；点按条目可查看详情。</p>';
  }

  function buildStatsSnapshot(ctx) {
    return {
      ctx,
      stats: ctx.C.stats(ctx.records),
      data: buildTrendData(ctx),
      months: buildMonthlyData(ctx),
      entitySpend: ctx.C.entitySpendingSummary(ctx.state || { records: ctx.records, members: [], config: {} }, ctx.records),
    };
  }

  function render(ctx) {
    const C = ctx.C;
    const snapshot = buildStatsSnapshot(ctx);
    latestSnapshot = snapshot;
    const { stats, data, entitySpend } = snapshot;
    const activeDays = new Set(ctx.records.map(row => row.date)).size;
    const forms = Object.entries(stats.forms).sort((a, b) => b[1].cost - a[1].cost || b[1].count - a[1].count);
    const totalCount = stats.eventCount;
    const types = Object.keys(stats.eventTypes)
      .filter(type => stats.eventTypes[type] > 0)
      .sort((a, b) => (stats.eventTypes[b] || 0) - (stats.eventTypes[a] || 0) || a.localeCompare(b, 'zh'));

    let html = '<section id="idol-stats"><div class="actions">' +
      '<button data-stats-action="calendar" class="outline">偶活日历</button>' +
      '<button data-stats-action="annual" class="outline">年度回顾</button>' +
      '</div><p class="stats-scope">统计范围：' + escapeText(ctx, formatRangeLabel(ctx)) + '</p><div class="metric-grid">';
    html += renderMetricCard(ctx, '总支出', formatMoneyHtml(ctx, stats.total), stats.eventCount + ' 条活动，含全部消费', 'total');
    html += renderMetricCard(ctx, '演出场次', String(stats.eventTypes.performance || 0), '仅活动类型为演出的记录', 'performances');
    html += renderMetricCard(
      ctx,
      '特典张',
      String(stats.ticketCount),
      stats.ranking.filter(row => row.kind === 'individual' && row.count > 0).length + ' 位成员 · ' +
        stats.ranking.filter(row => row.kind === 'group' && row.count > 0).length + ' 个团体',
      'benefits'
    );
    html += renderMetricCard(ctx, '有记录的日期', String(activeDays) + '<span class="stats-unit"> 天</span>', '同一天多条活动只计 1 天', 'days');
    html += '</div><div class="card stats-averages">' +
      '<div><small>每条活动平均</small><strong>' + formatMoneyHtml(ctx, totalCount ? Math.round(stats.total / totalCount) : 0) + '</strong></div>' +
      '<div><small>每个活动日平均</small><strong>' + formatMoneyHtml(ctx, activeDays ? Math.round(stats.total / activeDays) : 0) + '</strong></div>' +
      (ctx.periodKind === 'year' ? '<div><small>全年月均 · 除以 12</small><strong>' + formatMoneyHtml(ctx, Math.round(stats.total / 12)) + '</strong></div>' : '') +
      '</div>';

    if (ctx.periodKind === 'month' && ctx.range && ctx.range.start && ctx.state && ctx.state.config && typeof C.budgetForMonth === 'function') {
      const monthKey = ctx.range.start.slice(0, 7);
      const monthBudget = C.budgetForMonth(ctx.state.config, monthKey);
      if (monthBudget > 0) {
        const diff = monthBudget - stats.total;
        const pct = Math.min(100, stats.total / monthBudget * 100);
        html += '<div class="card">' +
          '<div class="row"><small>本月预算 ' + formatMoneyHtml(ctx, monthBudget) + '（已用 ' + (stats.total / monthBudget * 100).toFixed(1) + '%）</small>' +
          '<strong>' + (diff >= 0 ? '剩余 ' + formatMoneyHtml(ctx, diff) : '超出 ' + formatMoneyHtml(ctx, -diff)) + '</strong></div>' +
          '<div class="budget-track" aria-hidden="true"><i class="' + (diff < 0 ? 'over' : '') + '" style="width:' + pct.toFixed(2) + '%"></i></div>' +
          '</div>';
      }
    }

    html += renderEntitySpendSection(ctx, stats, entitySpend);

    const tickets = C.ticketSummary(ctx.records);
    const categories = [
      { label: '门票', kind: 'ticket', cost: stats.ticket, present: tickets.quantity > 0 || stats.ticket > 0 },
      { label: 'Drink 代', kind: 'drink', cost: stats.drink, present: stats.drink > 0 },
      { label: '特典', kind: 'benefits', cost: stats.benefit, present: stats.ticketCount > 0 || stats.benefit > 0, note: stats.ticketCount + ' 张' },
      { label: '手机合影', kind: 'phone', cost: stats.phone || 0, present: (stats.phoneCount || 0) > 0 || (stats.phone || 0) > 0, note: (stats.phoneCount || 0) + ' 张' },
      { label: '特调', kind: 'special_drink', cost: stats.specialDrink || 0, present: (stats.specialDrinkCount || 0) > 0 || (stats.specialDrink || 0) > 0, note: (stats.specialDrinkCount || 0) + ' 杯' },
      { label: '周边', kind: 'merch', cost: stats.merch, present: stats.merchCount > 0 || stats.merch > 0 },
    ].filter(category => category.present).sort((a, b) => b.cost - a.cost || a.label.localeCompare(b.label, 'zh'));

    html += '<div class="section-title row"><h2>钱花在哪里</h2><small>按金额排序 · 占本期总支出</small></div><div class="card">' +
      (categories.map(category => renderRatioBar(ctx, category.label, category.cost, stats.total, category.note, category.kind)).join('') || '<div class="empty">本时段暂无消费明细。</div>') +
      '</div>';
    html += renderPeriodComparison(ctx, stats);
    html += renderTrendChart(ctx, data);
    html += '<div class="section-title row"><h2>活动分布</h2><small>共 ' + totalCount + ' 条</small></div><div class="card"><div class="stats-type-grid">' +
      types.map(type => '<button class="stats-type" data-stats-action="type" data-type="' + escapeText(ctx, type) + '"><span>' + escapeText(ctx, EVENT_LABELS[type] || type) + '</span><strong>' + (stats.eventTypes[type] || 0) + '<small> 条</small></strong></button>').join('') +
      '</div>' + (types.length ? '' : '<div class="empty">本时段暂无活动记录。</div>') + '<p class="chart-note">按活动次数由高到低排列；点按类型查看记录。</p></div>';
    html += '<div class="section-title"><h2>特典形式</h2></div><div class="card">' +
      (forms.length
        ? forms.map(([format, row]) => renderRatioBar(ctx, C.benefitTypes(ctx.state)[format] || FORM_LABELS[format] || format, row.cost, stats.benefit, row.count + ' 张', 'form.' + format)).join('')
        : '<div class="empty">本时段没有特典记录。</div>') +
      '<p class="chart-note">金额占比以特典支出为基数。旧记录未指定形式时，按活动类型兼容归类。</p></div>';
    if (tickets.quantity) {
      html += '<div class="section-title"><h2>门票</h2></div><div class="card"><p>' + tickets.quantity + ' 张 · 免费 ' + tickets.free + ' 张 · 付费 ' + tickets.paid + ' 张</p>' +
        tickets.types.slice().sort((a, b) => b.cost - a.cost || b.count - a.count)
          .map(type => '<div class="detail-line"><span>' + escapeText(ctx, type.name) + ' · ' + type.count + ' 张</span><strong>' + formatMoneyHtml(ctx, type.cost) + '</strong></div>')
          .join('') +
        '</div>';
    }
    html += renderMerchandiseSection(ctx, stats);
    html += '<p class="subtle">统计范围：' + escapeText(ctx, formatRangeLabel(ctx)) +
      '。按活动日期归属，金额计算精确到分；平均值四舍五入至分。团体特典不计入个人排行。所有录入均为实付价，兼容旧版导入记录的历史金额。' +
      (ctx.periodKind === 'year' ? '全年月均固定除以 12，包含没有记录及尚未结束的月份。' : '') + '</p></section>';
    return html;
  }

  function renderFootprints(ctx) {
    const stats = ctx.C.stats(ctx.records);
    let html = '<section id="idol-stats"><p class="stats-scope">' + escapeText(ctx, formatRangeLabel(ctx)) + '</p>';
    html += '<div class="section-title row"><h2>城市足迹</h2><small>金额 / 次数</small></div><div class="card">' +
      renderLocationControls('cities') + '<div id="stats-cities">' + renderLocationList(ctx, stats, 'cities') + '</div></div>';
    html += '<div class="section-title row"><h2>场地</h2><small>金额 / 次数</small></div><div class="card">' +
      renderLocationControls('venues') + '<div id="stats-venues">' + renderLocationList(ctx, stats, 'venues') + '</div>' +
      '<p class="chart-note">相同场地名按城市分别统计；次数为活动条数，金额包含归属于该活动的门票、Drink、特典、特调及周边。</p></div>' +
      '<button id="footprints-manage-locations" data-stats-action="manage-locations" class="outline" style="width:100%;margin-top:8px">规范 / 合并城市与场地</button>';
    return html + '</section>';
  }

  function showMonthly(ctx) {
    const data = buildMonthlyData(ctx);
    if (!ctx.modal) return;
    ctx.modal('月度汇总', renderMonthlyModalContent(ctx, data), false, {
      key: 'monthly',
      restore: () => showMonthly(ctx.fresh ? ctx.fresh() : ctx),
    });
    const host = document.querySelector('#modal-body');
    host.onclick = event => {
      const button = event.target.closest('[data-stats-action]');
      if (!button || !host.contains(button)) return;
      try {
        if (button.dataset.statsAction === 'months-expanded') {
          statsViewState.monthsExpanded = !statsViewState.monthsExpanded;
          host.querySelector('#stats-monthly').innerHTML = renderMonthlyTableRows(ctx, data);
        } else if (button.dataset.statsAction === 'month-period') {
          ctx.closeModal(true);
          if (ctx.onCustom) ctx.onCustom(button.dataset.start, button.dataset.end);
        }
      } catch (error) {
        if (ctx.notify) ctx.notify(error.message);
      }
    };
  }

  function bind(ctx) {
    const host = document.querySelector('#main #idol-stats');
    if (!host) return;
    const snapshot = latestSnapshot && latestSnapshot.ctx === ctx ? latestSnapshot : buildStatsSnapshot(ctx);

    host.onclick = event => {
      const button = event.target.closest('[data-stats-action]');
      if (!button || !host.contains(button)) return;
      const action = button.dataset.statsAction;
      try {
        if (action === 'entity-expand') {
          const kind = button.dataset.entity;
          const meta = ENTITY_SPEND_META.find(item => item.kind === kind);
          if (!meta) return;
          statsViewState[kind + 'Expanded'] = !statsViewState[kind + 'Expanded'];
          host.querySelector('#stats-entity-' + kind).innerHTML = renderEntitySpendRows(
            ctx,
            kind,
            (snapshot.entitySpend && snapshot.entitySpend[kind]) || [],
            snapshot.stats.total,
            meta.empty
          );
        } else if (action === 'entity-open') {
          const kind = button.dataset.entity;
          const id = button.dataset.id;
          if (kind === 'members' && ctx.onMember) ctx.onMember(id);
          else if (kind === 'groups' && ctx.onGroup) ctx.onGroup(id);
          else if (kind === 'organizers' && ctx.onOrganizer) ctx.onOrganizer(id);
        } else if (action === 'location-detail') {
          if (ctx.onLocation) ctx.onLocation(button.dataset.location, button.dataset.name, button.dataset.city);
        } else if (action === 'calendar') {
          root.IdolExtras.calendar(ctx);
        } else if (action === 'annual') {
          root.IdolExtras.annual(ctx);
        } else if (action === 'detail') {
          if (ctx.onDetail) ctx.onDetail(button.dataset.detail);
        } else if (action === 'monthly-detail') {
          showMonthly(ctx);
        } else if (action === 'type') {
          if (ctx.onFilter) ctx.onFilter(button.dataset.type);
        } else if (action === 'merch-expanded') {
          statsViewState.merchExpanded = !statsViewState.merchExpanded;
          host.querySelector('#stats-merchandise').innerHTML = renderMerchandiseRows(ctx, snapshot.stats);
        } else if (action === 'location-sort') {
          const which = button.dataset.location;
          const order = button.dataset.sort;
          if (!['cities', 'venues'].includes(which) || !['cost', 'count', 'latest'].includes(order)) return;
          statsViewState[which + 'Sort'] = order;
          host.querySelector('#stats-' + which).innerHTML = renderLocationList(ctx, snapshot.stats, which);
          for (const control of host.querySelectorAll('[data-stats-action="location-sort"][data-location="' + which + '"]')) {
            control.classList.toggle('active', control.dataset.sort === order);
          }
        } else if (action === 'months-expanded') {
          statsViewState.monthsExpanded = !statsViewState.monthsExpanded;
          host.querySelector('#stats-monthly').innerHTML = renderMonthlyTableRows(ctx, snapshot.months);
        } else if (action === 'month-period') {
          if (ctx.onCustom) ctx.onCustom(button.dataset.start, button.dataset.end);
        } else if (action === 'previous') {
          if (ctx.periodKind !== 'custom' && ctx.onPeriod) ctx.onPeriod(ctx.periodKind, ctx.range.previousStart);
          else if (ctx.onCustom) ctx.onCustom(ctx.range.previousStart, ctx.range.previousEnd);
        } else if (action === 'cities-expanded' || action === 'venues-expanded') {
          const which = action.split('-')[0];
          statsViewState[which + 'Expanded'] = !statsViewState[which + 'Expanded'];
          host.querySelector('#stats-' + which).innerHTML = renderLocationList(ctx, snapshot.stats, which);
        } else if (action === 'trend') {
          const index = Number(button.dataset.index);
          const row = snapshot.data.buckets[index];
          if (!row) return;
          for (const column of host.querySelectorAll('[data-stats-action="trend"]')) {
            column.classList.toggle('selected', column === button);
          }
          host.querySelector('#stats-trend-caption').textContent =
            { day: '所选日期支出', week: '所选周支出', month: '所选月份支出', year: '所选年份支出' }[snapshot.data.unit] || '所选时段支出';
          host.querySelector('#stats-trend-amount').innerHTML = formatMoneyHtml(ctx, row.cost);
          host.querySelector('#stats-trend-detail').innerHTML =
            '<strong>' + escapeText(ctx, row.start + (row.start === row.end ? '' : ' 至 ' + row.end)) + '</strong><br>' +
            formatMoneyHtml(ctx, row.cost) + ' · ' + row.count + ' 条活动' +
            (ctx.onCustom ? '<button class="text stats-period-link" data-stats-action="trend-period" data-index="' + index + '">查看此时段 →</button>' : '');
        } else if (action === 'trend-period') {
          const row = snapshot.data.buckets[Number(button.dataset.index)];
          if (row && ctx.onCustom) ctx.onCustom(row.start, row.end);
        } else if (action === 'manage-locations') {
          if (root.IdolExtras && typeof root.IdolExtras.locationManager === 'function') {
            root.IdolExtras.locationManager(ctx);
          }
        }
      } catch (error) {
        if (ctx.notify) ctx.notify(error.message || '操作未完成');
      }
    };
  }

  root.IdolStats = { render, bind, renderFootprints, showMonthly, sortLocations };
})(typeof globalThis !== 'undefined' ? globalThis : this);
