(function (root) {
  'use strict';
  const EVENT_LABELS = { performance: '演出', phone_photo:'手机合影', online_cheki: '电切', bonus_only: '单独特典会', off_meeting: 'off会', theme_homework: '宿题/主题', merch_only: '周边', other: '其它活动' };
  const FORM_LABELS = { cheki: '普通切', signed: '签名切', unsigned: '无签切', online: '电切', theme: '主题切', homework: '宿题/主题', other: '其它特典' };
  const view = { citiesExpanded: false, venuesExpanded: false, citiesSort: 'cost', venuesSort: 'cost', merchExpanded: false, monthsExpanded: false, membersExpanded: false, groupsExpanded: false, organizersExpanded: false };
  let current = null;
  const fallbackEscape = value => String(value == null ? '' : value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
  const e = (ctx, value) => (ctx.esc || fallbackEscape)(String(value == null ? '' : value));
  const currency = (ctx, value) => e(ctx, ctx.money ? ctx.money(value) : '¥' + ctx.C.money(value));
  const today = () => { const date = new Date(); return String(date.getFullYear()).padStart(4, '0') + '-' + String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0'); };
  function dateObject(text) { const [y, m, d] = text.split('-').map(Number); const date = new Date(0); date.setUTCHours(0, 0, 0, 0); date.setUTCFullYear(y, m - 1, d); return date; }
  function dateText(date) { return String(date.getUTCFullYear()).padStart(4, '0') + '-' + String(date.getUTCMonth() + 1).padStart(2, '0') + '-' + String(date.getUTCDate()).padStart(2, '0'); }
  function nextDay(text, delta) { const date = dateObject(text); date.setUTCDate(date.getUTCDate() + delta); return dateText(date); }
  function calendar(y, m, d) { const date = new Date(0); date.setUTCHours(0, 0, 0, 0); date.setUTCFullYear(y, m - 1, d); return dateText(date); }
  function bounds(ctx) {
    const dates = ctx.records.map(row => row.date).sort();
    const start = ctx.range && ctx.range.start || dates[0] || today();
    const end = ctx.range && ctx.range.end || dates[dates.length - 1] || start;
    return { start, end };
  }
  function rangeLabel(ctx) {
    if (ctx.range && ctx.range.start && ctx.range.end) return ctx.range.start + ' 至 ' + ctx.range.end;
    if (!ctx.records.length) return '全部时间 · 暂无活动';
    const range = bounds(ctx);
    return '全部时间 · ' + range.start + ' 至 ' + range.end;
  }
  function metric(ctx, label, value, note, kind) {
    return '<button class="card metric" data-stats-action="detail" data-detail="'+kind+'"><small>' + e(ctx, label)+' ›' + '</small><strong>' + value + '</strong><small>' + e(ctx, note || '') + '</small></button>';
  }
  function percent(value, total) { return total > 0 ? (value / total * 100).toFixed(1) + '%' : '0.0%'; }
  function bar(ctx, label, cost, total, note, kind) {
    const width = total > 0 ? Math.max(0, Math.min(100, cost / total * 100)) : 0;
    return '<'+(kind?'button':'div')+' class="bar-row"'+(kind?' data-stats-action="detail" data-detail="'+e(ctx,kind)+'"':'')+'><div class="row"><span>' + e(ctx, label) + '</span><strong>' + currency(ctx, cost) + '</strong></div><div class="bar-track" aria-hidden="true"><i style="width:' + width.toFixed(3) + '%"></i></div><div class="row stats-bar-note"><small>' + e(ctx, note || '') + '</small><small>' + percent(cost, total) + '</small></div></'+(kind?'button':'div')+'>';
  }
  function comparison(ctx, stats) {
    const range = ctx.range;
    if (!range || !range.previousStart || !range.previousEnd) return '';
    const previous = ctx.C.stats(ctx.C.filterRecords(ctx.state.records, { start: range.previousStart, end: range.previousEnd }));
    const delta = stats.total - previous.total;
    const change = previous.total === 0 ? (stats.total === 0 ? '两期均无支出' : '上期为 0，不计算涨幅') : (delta > 0 ? '增加 ' : delta < 0 ? '减少 ' : '持平 ') + (delta === 0 ? '' : (Math.abs(delta) / previous.total * 100).toFixed(1) + '%');
    const unfinished = range.end >= today() && range.start <= today();
    const future = range.start > today();
    const note = unfinished ? '本期尚未结束；以下与上一个完整周期比较。' : future ? '本期为未来时段；只统计已经录入的活动。' : '与上一个完整周期比较。';
    return '<div class="card stats-comparison"><div class="row wrap"><h3>与上期比较</h3><span class="tag gray">' + e(ctx, change) + '</span></div><p class="chart-note">' + e(ctx, note) + '</p><div class="stats-compare-grid"><div><small>本期支出</small><strong>' + currency(ctx, stats.total) + '</strong></div><div><small>上期支出</small><strong>' + currency(ctx, previous.total) + '</strong></div><div><small>金额变化</small><strong>' + (delta > 0 ? '+' : '') + currency(ctx, delta) + '</strong></div></div><div class="stats-compare-facts"><span>活动 ' + previous.eventCount + ' → ' + stats.eventCount + ' 条</span><span>演出 ' + (previous.eventTypes.performance || 0) + ' → ' + (stats.eventTypes.performance || 0) + ' 场</span><span>特典 ' + previous.ticketCount + ' → ' + stats.ticketCount + ' 张</span></div><p class="chart-note">上期：' + e(ctx, range.previousStart) + ' 至 ' + e(ctx, range.previousEnd) + '</p><button class="text stats-period-link" data-stats-action="previous">查看上期统计 →</button></div>';
  }
  function buildTrend(ctx) {
    const range = bounds(ctx);
    const span = Math.round((dateObject(range.end) - dateObject(range.start)) / 86400000) + 1;
    const months = (Number(range.end.slice(0, 4)) - Number(range.start.slice(0, 4))) * 12 + Number(range.end.slice(5, 7)) - Number(range.start.slice(5, 7)) + 1;
    const unit = span <= 31 ? 'day' : span <= 120 ? 'week' : months <= 60 ? 'month' : 'year';
    const label = { day: '按日', week: '按周', month: '按月', year: '按年' }[unit];
    const buckets = [];
    let cursor = range.start;
    while (cursor <= range.end && buckets.length < 10000) {
      const [y, m, d] = cursor.split('-').map(Number);
      let end, key, text;
      if (unit === 'day') { end = cursor; key = cursor; text = m + '/' + d; }
      else if (unit === 'week') {
        const weekday = (dateObject(cursor).getUTCDay() + 6) % 7;
        end = nextDay(cursor, 6 - weekday);
        key = nextDay(cursor, -weekday);
        text = m + '/' + d;
      } else if (unit === 'month') { end = calendar(y, m + 1, 0); key = cursor.slice(0, 7); text = months > 12 ? String(y).slice(-2) + '/' + m : m + '月'; }
      else { end = calendar(y, 12, 31); key = String(y); text = y + '年'; }
      if (end > range.end) end = range.end;
      buckets.push({ start: cursor, end, key, text, cost: 0, count: 0 });
      cursor = nextDay(end, 1);
    }
    const byKey = new Map(buckets.map(row => [row.key, row]));
    for (const record of ctx.records) {
      let key = record.date;
      if (unit === 'week') key = nextDay(key, -((dateObject(key).getUTCDay() + 6) % 7));
      else if (unit === 'month') key = key.slice(0, 7);
      else if (unit === 'year') key = key.slice(0, 4);
      const row = byKey.get(key);
      if (row) { row.cost += ctx.C.eventTotal(record); row.count++; }
    }
    return { unit, label, buckets };
  }
  function trend(ctx, data) {
    const peak = Math.max(0, ...data.buckets.map(row => row.cost));
    const peakRow = data.buckets.find(row => row.cost === peak);
    const chart = data.buckets.map((row, index) => {
      const height = peak ? row.cost / peak * 78 : 0;
      const future = row.start > today();
      return '<button class="chart-column stats-column' + (future ? ' stats-future' : '') + '" data-stats-action="trend" data-index="' + index + '" aria-label="' + e(ctx, row.start + ' 至 ' + row.end + '，' + (ctx.money ? ctx.money(row.cost) : ctx.C.money(row.cost)) + '，' + row.count + ' 条活动') + '"><i class="' + (row.cost === 0 ? 'stats-zero' : '') + '" style="height:' + height.toFixed(3) + '%"></i><small>' + e(ctx, row.text) + '</small></button>';
    }).join('');
    const note = ctx.records.length && peakRow ? '最高时段：' + peakRow.start + (peakRow.start === peakRow.end ? '' : ' 至 ' + peakRow.end) + ' · ' + (ctx.money ? ctx.money(peak) : ctx.C.money(peak)) : '当前时段没有支出记录。';
    return '<div class="section-title row"><h2>支出趋势</h2><button class="text" data-stats-action="monthly-detail">详情 · 月度汇总 ›</button></div><div class="card"><div class="row"><small id="stats-trend-caption">最高时段支出</small><strong id="stats-trend-amount">' + currency(ctx, peak) + '</strong></div><div class="stats-chart-scroll"><div class="chart stats-chart"' + (data.buckets.length > 16 ? ' style="min-width:' + (data.buckets.length * 30) + 'px"' : '') + '>' + chart + '</div></div><div id="stats-trend-detail" class="chart-note">' + e(ctx, note) + '</div><p class="chart-note">点按柱形查看金额与活动数；空白时段按 0 计入。' + (data.unit === 'week' ? '每周从周一开始，首尾仅包含所选日期。' : '') + (data.unit === 'year' ? '历史跨度超过 60 个月，改为按年展示。' : '') + '</p></div>';
  }
  function sortLocations(rows, order) {
    const compareText = (a, b) => a.localeCompare(b, 'zh') || (a < b ? -1 : a > b ? 1 : 0);
    return rows.slice().sort((a, b) => (order === 'latest' ? String(b.last_date || '').localeCompare(String(a.last_date || '')) || b.cost - a.cost : order === 'count' ? b.count - a.count || b.cost - a.cost : b.cost - a.cost || b.count - a.count) || compareText(a.name, b.name) || compareText(a.city || '', b.city || ''));
  }
  function locationControls(which) {
    return '<div class="segmented stats-location-sort" aria-label="' + (which === 'cities' ? '城市' : '场地') + '排序">' + [['cost', '按金额'], ['count', '按次数'], ['latest', '按最新日期']].map(([key, label]) => '<button data-stats-action="location-sort" data-location="' + which + '" data-sort="' + key + '" class="' + (view[which + 'Sort'] === key ? 'active' : '') + '">' + label + '</button>').join('') + '</div>';
  }
  function locations(ctx, stats, which) {
    const isVenue = which === 'venues', rows = sortLocations(stats[which], view[which + 'Sort']), expanded = view[which + 'Expanded'];
    if (!rows.length) return '<div class="empty">本时段暂无' + (isVenue ? '场地' : '城市') + '记录。</div>';
    return rows.slice(0, expanded ? rows.length : 8).map(row => '<button class="stats-location" data-stats-action="location-detail" data-location="'+which+'" data-name="'+e(ctx,row.name)+'" data-city="'+e(ctx,row.city||'')+'"><div><strong>' + e(ctx, row.name === '-' ? '未指定 / 线上' : row.name) + '</strong><small>' + (isVenue && ctx.C.isPhysicalLocation(row.city) ? e(ctx,row.city) + ' · ' : '') + row.count + ' 条活动' + (row.last_date ? ' · 最近 ' + e(ctx,row.last_date) : '') + '</small></div><strong>' + currency(ctx, row.cost) + '</strong></button>').join('') + (rows.length > 8 ? '<button class="text stats-show-all" data-stats-action="' + which + '-expanded">' + (expanded ? '收起' : '查看全部 ' + rows.length + ' 项') + '</button>' : '');
  }
  function merchandiseRows(ctx, stats) {
    const rows = stats.merchRanking.slice().sort((a, b) => b.cost - a.cost || a.name.localeCompare(b.name, 'zh'));
    if (!rows.length) return '<div class="empty">本时段没有周边购买记录。</div>';
    return rows.slice(0, view.merchExpanded ? rows.length : 10).map((row, index) => '<div class="rank stats-product"><span class="num">' + (index + 1) + '</span><span><strong>' + e(ctx, row.name) + '</strong><small>数量：' + row.count + '</small></span><span class="right"><strong>' + currency(ctx, row.cost) + '</strong><small>' + percent(row.cost, stats.merch) + ' 周边支出</small></span></div>').join('') + (rows.length > 10 ? '<button class="text stats-show-all" data-stats-action="merch-expanded">' + (view.merchExpanded ? '收起' : '查看全部 ' + rows.length + ' 种商品') + '</button>' : '');
  }
  function merchandise(ctx, stats) {
    return '<div class="section-title row"><h2>周边商品</h2><small>' + stats.merchCount + ' 件 · ' + stats.merchRanking.length + ' 种</small></div><div class="card"><div class="row"><small>本期周边总额 · 按金额排序</small><strong>' + currency(ctx, stats.merch) + '</strong></div><div id="stats-merchandise">' + merchandiseRows(ctx, stats) + '</div><p class="chart-note">仅统计周边明细，同名商品合并；数量按各明细的购买数量求和。商品金额合计与本期周边支出一致。</p></div>';
  }
  function buildMonthly(ctx) {
    const range = bounds(ctx);
    const startIndex = Number(range.start.slice(0, 4)) * 12 + Number(range.start.slice(5, 7)) - 1;
    const endIndex = Number(range.end.slice(0, 4)) * 12 + Number(range.end.slice(5, 7)) - 1;
    const actualStart = Math.max(startIndex, endIndex - 119), byMonth = new Map();
    for (const record of ctx.records) {
      const key = record.date.slice(0, 7);
      if (!byMonth.has(key)) byMonth.set(key, []);
      byMonth.get(key).push(record);
    }
    const rows = [];
    for (let index = endIndex; index >= actualStart; index--) {
      const y = Math.floor(index / 12), m = index % 12 + 1;
      const key = String(y).padStart(4, '0') + '-' + String(m).padStart(2, '0');
      const start = key + '-01', end = calendar(y, m + 1, 0);
      const summary = ctx.C.stats(byMonth.get(key) || []);
      if (!summary.eventCount) continue;
      rows.push({ key, start: start < range.start ? range.start : start, end: end > range.end ? range.end : end, events: summary.eventCount, performances: summary.eventTypes.performance || 0, benefits: summary.ticketCount, total: summary.total });
    }
    return { rows, truncated: actualStart > startIndex, totalMonths: endIndex - startIndex + 1 };
  }
  function monthlyRows(ctx, data) {
    const rows = data.rows.slice(0, view.monthsExpanded ? data.rows.length : 12);
    const visibleTotal = rows.reduce((sum, row) => sum + row.total, 0);
    let html = '<div class="stats-month-scroll"><table class="stats-month-table"><thead><tr><th scope="col">年月</th><th scope="col">活动</th><th scope="col">演出</th><th scope="col">特典<br>张</th><th scope="col">支出</th></tr></thead><tbody>';
    html += rows.map(row => '<tr><th scope="row"><button class="text" data-stats-action="month-period" data-start="' + row.start + '" data-end="' + row.end + '">' + row.key + '</button></th><td>' + row.events + '</td><td>' + row.performances + '</td><td>' + row.benefits + '</td><td>' + currency(ctx, row.total) + '</td></tr>').join('');
    html += '</tbody></table></div><div class="row stats-month-total"><small>展示 ' + rows.length + ' 个月的支出合计</small><strong>' + currency(ctx, visibleTotal) + '</strong></div>';
    if (data.rows.length > 12) html += '<button class="text stats-show-all" data-stats-action="months-expanded">' + (view.monthsExpanded ? '收起为最近 12 个月' : '展开 ' + data.rows.length + ' 个月') + '</button>';
    return html;
  }
  function monthly(ctx, data) {
    if (!data) return '';
    if (!data.rows.length) return '<div class="empty">本时段暂无活动记录。</div>';
    return '<p class="chart-note">仅显示有活动记录的月份</p><div class="card"><div id="stats-monthly">' + monthlyRows(ctx, data) + '</div><p class="chart-note">按当前所选日期汇总，首尾月份仅计算范围内的记录，与上方趋势口径一致。点按月份查看该月。' + (data.truncated ? '本范围共 ' + data.totalMonths + ' 个月，表格仅显示最近 120 个月；总览与趋势仍包含全部所选记录。' : '') + '</p></div>';
  }
  function entityAvatar(ctx, kind, id, name) {
    if (root.IdolPeople && typeof root.IdolPeople.avatar === 'function' && ctx.state) {
      const profile = kind === 'members'
        ? ctx.C.resolveMember(ctx.state, id)
        : kind === 'groups'
          ? ctx.C.groupProfile(ctx.state, id)
          : ctx.C.organizerProfile(ctx.state, id);
      return root.IdolPeople.avatar(ctx, profile, 'sm');
    }
    return '<span class="avatar sm" aria-hidden="true">' + e(ctx, String(name || '?').slice(0, 1)) + '</span>';
  }
  function entityRows(ctx, kind, rows, periodTotal, emptyMsg) {
    if (!rows.length) return '<div class="empty">' + e(ctx, emptyMsg) + '</div>';
    const expanded = !!view[kind + 'Expanded'];
    const visible = rows.slice(0, expanded ? rows.length : 5);
    const topCost = Math.max(1, rows[0].cost || 0);
    return visible.map((row, index) => {
      const parts = [];
      if (row.chekiCount) parts.push('特典 ' + row.chekiCount + ' 张');
      if (row.phoneCount) parts.push('手机 ' + row.phoneCount + ' 张');
      if (row.specialDrinkCount) parts.push('特调 ' + row.specialDrinkCount + ' 杯');
      if (row.merchCount) parts.push('周边 ' + row.merchCount + ' 件');
      if (row.eventCount) parts.push('主办 ' + row.eventCount + ' 场');
      if (periodTotal > 0) parts.push('占本期 ' + percent(row.cost, periodTotal));
      const width = row.cost > 0 ? Math.max(4, Math.min(100, row.cost / topCost * 100)) : 0;
      return '<button type="button" class="stats-entity-row" data-stats-action="entity-open" data-entity="' + e(ctx, kind) + '" data-id="' + e(ctx, row.id) + '">' +
        '<div class="stats-entity-top">' +
        '<span class="stats-entity-left"><span class="rank-index">' + (index + 1) + '</span>' + entityAvatar(ctx, kind, row.id, row.name) +
        '<span class="stats-entity-meta"><strong>' + e(ctx, row.name) + '</strong><small>' + e(ctx, parts.join(' · ') || '暂无消费数量') + '</small></span></span>' +
        '<span class="stats-entity-right"><strong>' + currency(ctx, row.cost) + '</strong><span class="muted">›</span></span>' +
        '</div>' +
        '<div class="bar-track" aria-hidden="true"><i style="width:' + width.toFixed(2) + '%"></i></div>' +
        '</button>';
    }).join('') + (rows.length > 5 ? '<button type="button" class="text stats-show-all" data-stats-action="entity-expand" data-entity="' + e(ctx, kind) + '">' + (expanded ? '收起' : '查看全部 ' + rows.length + ' 项') + '</button>' : '');
  }
  function entitySpendSection(ctx, stats, entitySpend) {
    const scopeLabel = ctx.range && ctx.range.label ? ctx.range.label : '全部时间';
    const blocks = [
      { kind: 'members', title: '成员花费', unit: '位', empty: '本时段暂无成员消费记录', rows: entitySpend.members || [] },
      { kind: 'groups', title: '团体花费', unit: '个', empty: '本时段暂无团体消费记录', rows: entitySpend.groups || [] },
      { kind: 'organizers', title: '事务所花费', unit: '家', empty: '本时段暂无事务所消费记录', rows: entitySpend.organizers || [] },
    ];
    return '<div class="section-title row"><h2>对象花费</h2><small>' + e(ctx, scopeLabel + ' · 按金额降序') + '</small></div>' +
      blocks.map(block => {
        const sum = block.rows.reduce((total, row) => total + row.cost, 0);
        return '<div class="card entity-spend-card"><div class="row entity-spend-head"><h3>' + e(ctx, block.title) + '</h3><small>' +
          (block.rows.length ? block.rows.length + ' ' + block.unit + ' · 合计 ' + currency(ctx, sum) : '暂无消费') +
          '</small></div><div id="stats-entity-' + block.kind + '">' + entityRows(ctx, block.kind, block.rows, stats.total, block.empty) + '</div></div>';
      }).join('') +
      '<p class="chart-note">均按所选时段与花费金额由高到低排序；多人合影按人数均摊至分；事务所花费统计其主办活动的门票及旗下偶像团体的全部花费；点按条目可查看详情。</p>';
  }
  function render(ctx) {
    const C = ctx.C, stats = C.stats(ctx.records), data = buildTrend(ctx), activeDays = new Set(ctx.records.map(row => row.date)).size;
    const forms = Object.entries(stats.forms).sort((a, b) => b[1].cost - a[1].cost || b[1].count - a[1].count);
    const totalCount = stats.eventCount;
    const types = Object.keys(stats.eventTypes).filter(type=>stats.eventTypes[type]>0).sort((a, b) => (stats.eventTypes[b] || 0) - (stats.eventTypes[a] || 0) || a.localeCompare(b, 'zh'));
    const months = buildMonthly(ctx);
    const entitySpend = typeof C.entitySpendingSummary === 'function' ? C.entitySpendingSummary(ctx.state || { records: ctx.records, members: [], config: {} }, ctx.records) : { members: [], groups: [], organizers: [] };
    current = { ctx, stats, data, months, entitySpend };
    let html = '<section id="idol-stats"><div class="actions"><button data-stats-action="calendar" class="outline">偶活日历</button><button data-stats-action="annual" class="outline">年度回顾</button></div><p class="stats-scope">统计范围：' + e(ctx, rangeLabel(ctx)) + '</p><div class="metric-grid">';
    html += metric(ctx, '总支出', currency(ctx, stats.total), stats.eventCount + ' 条活动，含全部消费', 'total');
    html += metric(ctx, '演出场次', String(stats.eventTypes.performance || 0), '仅活动类型为演出的记录', 'performances');
    html += metric(ctx, '特典张', String(stats.ticketCount), stats.ranking.filter(row => row.kind === 'individual' && row.count > 0).length + ' 位成员 · ' + stats.ranking.filter(row => row.kind === 'group' && row.count > 0).length + ' 个团体', 'benefits');
    html += metric(ctx, '有记录的日期', String(activeDays) + '<span class="stats-unit"> 天</span>', '同一天多条活动只计 1 天', 'days');
    html += '</div><div class="card stats-averages"><div><small>每条活动平均</small><strong>' + currency(ctx, totalCount ? Math.round(stats.total / totalCount) : 0) + '</strong></div><div><small>每个活动日平均</small><strong>' + currency(ctx, activeDays ? Math.round(stats.total / activeDays) : 0) + '</strong></div>' + (ctx.periodKind === 'year' ? '<div><small>全年月均 · 除以 12</small><strong>' + currency(ctx, Math.round(stats.total / 12)) + '</strong></div>' : '') + '</div>';
    html += entitySpendSection(ctx, stats, entitySpend);
    const tickets=C.ticketSummary(ctx.records);
    const categories = [
      {label:'门票',kind:'ticket',cost:stats.ticket,present:tickets.quantity>0||stats.ticket>0},
      {label:'Drink 代',kind:'drink',cost:stats.drink,present:stats.drink>0},
      {label:'特典',kind:'benefits',cost:stats.benefit,present:stats.ticketCount>0||stats.benefit>0,note:stats.ticketCount+' 张'},
      {label:'手机合影',kind:'phone',cost:stats.phone||0,present:(stats.phoneCount||0)>0||(stats.phone||0)>0,note:(stats.phoneCount||0)+' 张'},
      {label:'特调',kind:'special_drink',cost:stats.specialDrink||0,present:(stats.specialDrinkCount||0)>0||(stats.specialDrink||0)>0,note:(stats.specialDrinkCount||0)+' 杯'},
      {label:'周边',kind:'merch',cost:stats.merch,present:stats.merchCount>0||stats.merch>0}
    ].filter(category=>category.present).sort((a, b) => b.cost - a.cost || a.label.localeCompare(b.label, 'zh'));
    html += '<div class="section-title row"><h2>钱花在哪里</h2><small>按金额排序 · 占本期总支出</small></div><div class="card">' + (categories.map(category=>bar(ctx,category.label,category.cost,stats.total,category.note,category.kind)).join('')||'<div class="empty">本时段暂无消费明细。</div>') + '</div>';
    html += comparison(ctx, stats);
    html += trend(ctx, data);
    html += '<div class="section-title row"><h2>活动分布</h2><small>共 ' + totalCount + ' 条</small></div><div class="card"><div class="stats-type-grid">' + types.map(type => '<button class="stats-type" data-stats-action="type" data-type="' + e(ctx, type) + '"><span>' + e(ctx, EVENT_LABELS[type] || type) + '</span><strong>' + (stats.eventTypes[type] || 0) + '<small> 条</small></strong></button>').join('') + '</div>'+(types.length?'':'<div class="empty">本时段暂无活动记录。</div>')+'<p class="chart-note">按活动次数由高到低排列；点按类型查看记录。</p></div>';
    html += '<div class="section-title"><h2>特典形式</h2></div><div class="card">' + (forms.length ? forms.map(([format, row]) => bar(ctx, ctx.C.benefitTypes(ctx.state)[format] || FORM_LABELS[format] || format, row.cost, stats.benefit, row.count + ' 张', 'form.'+format)).join('') : '<div class="empty">本时段没有特典记录。</div>') + '<p class="chart-note">金额占比以特典支出为基数。旧记录未指定形式时，按活动类型兼容归类。</p></div>';
    if(tickets.quantity)html+='<div class="section-title"><h2>门票</h2></div><div class="card"><p>'+tickets.quantity+' 张 · 免费 '+tickets.free+' 张 · 付费 '+tickets.paid+' 张</p>'+tickets.types.slice().sort((a,b)=>b.cost-a.cost||b.count-a.count).map(type=>'<div class="detail-line"><span>'+e(ctx,type.name)+' · '+type.count+' 张</span><strong>'+currency(ctx,type.cost)+'</strong></div>').join('')+'</div>';
    html += merchandise(ctx, stats);
    html += '<p class="subtle">统计范围：' + e(ctx, rangeLabel(ctx)) + '。按活动日期归属，金额计算精确到分；平均值四舍五入至分。团体特典不计入个人排行。所有录入均为实付价，兼容旧版导入记录的历史金额。' + (ctx.periodKind === 'year' ? '全年月均固定除以 12，包含没有记录及尚未结束的月份。' : '') + '</p></section>';
    return html;
  }
  function renderFootprints(ctx) {
    const stats = ctx.C.stats(ctx.records);
    let html = '<section id="idol-stats"><p class="stats-scope">' + e(ctx,rangeLabel(ctx)) + '</p>';
    html += '<div class="section-title row"><h2>城市足迹</h2><small>金额 / 次数</small></div><div class="card">' + locationControls('cities') + '<div id="stats-cities">' + locations(ctx, stats, 'cities') + '</div></div>';
    html += '<div class="section-title row"><h2>场地</h2><small>金额 / 次数</small></div><div class="card">' + locationControls('venues') + '<div id="stats-venues">' + locations(ctx, stats, 'venues') + '</div><p class="chart-note">相同场地名按城市分别统计；次数为活动条数，金额包含归属于该活动的门票、Drink、特典、特调及周边。</p></div>';
    return html + '</section>';
  }
  function showMonthly(ctx) {
    const data = buildMonthly(ctx);
    if (!ctx.modal) return;
    ctx.modal('月度汇总', monthly(ctx,data), false, { key: 'monthly', restore: () => showMonthly(ctx.fresh ? ctx.fresh() : ctx) });
    const host=document.querySelector('#modal-body');
    host.onclick=event=>{
      const button=event.target.closest('[data-stats-action]');
      if(!button||!host.contains(button))return;
      try{
        if(button.dataset.statsAction==='months-expanded'){
          view.monthsExpanded=!view.monthsExpanded;
          host.querySelector('#stats-monthly').innerHTML=monthlyRows(ctx,data);
        }else if(button.dataset.statsAction==='month-period'){
          ctx.closeModal(true);
          if(ctx.onCustom)ctx.onCustom(button.dataset.start,button.dataset.end);
        }
      }catch(error){if(ctx.notify)ctx.notify(error.message);}
    };
  }
  function bind(ctx) {
    const host = document.querySelector('#main #idol-stats');
    if (!host) return;
    const snapshot = current && current.ctx === ctx ? current : {
      ctx,
      stats: ctx.C.stats(ctx.records),
      data: buildTrend(ctx),
      months: buildMonthly(ctx),
      entitySpend: typeof ctx.C.entitySpendingSummary === 'function' ? ctx.C.entitySpendingSummary(ctx.state || { records: ctx.records, members: [], config: {} }, ctx.records) : { members: [], groups: [], organizers: [] },
    };
    host.onclick = event => {
      const button = event.target.closest('[data-stats-action]');
      if (!button || !host.contains(button)) return;
      const action = button.dataset.statsAction;
      try {
        if (action === 'entity-expand') {
          const kind = button.dataset.entity;
          if (!['members', 'groups', 'organizers'].includes(kind)) return;
          view[kind + 'Expanded'] = !view[kind + 'Expanded'];
          const emptyMsg = kind === 'members' ? '本时段暂无成员消费记录' : kind === 'groups' ? '本时段暂无团体消费记录' : '本时段暂无事务所消费记录';
          host.querySelector('#stats-entity-' + kind).innerHTML = entityRows(ctx, kind, (snapshot.entitySpend && snapshot.entitySpend[kind]) || [], snapshot.stats.total, emptyMsg);
        } else if (action === 'entity-open') {
          const kind = button.dataset.entity, id = button.dataset.id;
          if (kind === 'members' && ctx.onMember) ctx.onMember(id);
          else if (kind === 'groups' && ctx.onGroup) ctx.onGroup(id);
          else if (kind === 'organizers' && ctx.onOrganizer) ctx.onOrganizer(id);
        }
        else if(action==='location-detail'){if(ctx.onLocation)ctx.onLocation(button.dataset.location,button.dataset.name,button.dataset.city);}
        else if(action==='calendar'){root.IdolExtras.calendar(ctx);}
        else if(action==='annual'){root.IdolExtras.annual(ctx);}
        else if (action === 'detail') { if(ctx.onDetail) ctx.onDetail(button.dataset.detail); }
        else if (action === 'monthly-detail') { showMonthly(ctx); }
        else if (action === 'type') { if (ctx.onFilter) ctx.onFilter(button.dataset.type); }
        else if (action === 'merch-expanded') {
          view.merchExpanded = !view.merchExpanded;
          host.querySelector('#stats-merchandise').innerHTML = merchandiseRows(ctx, snapshot.stats);
        } else if (action === 'location-sort') {
          const which = button.dataset.location, order = button.dataset.sort;
          if (!['cities', 'venues'].includes(which) || !['cost', 'count', 'latest'].includes(order)) return;
          view[which + 'Sort'] = order;
          host.querySelector('#stats-' + which).innerHTML = locations(ctx, snapshot.stats, which);
          for (const control of host.querySelectorAll('[data-stats-action="location-sort"][data-location="' + which + '"]')) control.classList.toggle('active', control.dataset.sort === order);
        } else if (action === 'months-expanded') {
          view.monthsExpanded = !view.monthsExpanded;
          host.querySelector('#stats-monthly').innerHTML = monthlyRows(ctx, snapshot.months);
        } else if (action === 'month-period') {
          if (ctx.onCustom) ctx.onCustom(button.dataset.start, button.dataset.end);
        }
        else if (action === 'previous') {
          if (ctx.periodKind !== 'custom' && ctx.onPeriod) ctx.onPeriod(ctx.periodKind, ctx.range.previousStart);
          else if (ctx.onCustom) ctx.onCustom(ctx.range.previousStart, ctx.range.previousEnd);
        } else if (action === 'cities-expanded' || action === 'venues-expanded') {
          const which = action.split('-')[0];
          view[which + 'Expanded'] = !view[which + 'Expanded'];
          host.querySelector('#stats-' + which).innerHTML = locations(ctx, snapshot.stats, which);
        } else if (action === 'trend') {
          const index = Number(button.dataset.index), row = snapshot.data.buckets[index];
          if (!row) return;
          for (const column of host.querySelectorAll('[data-stats-action="trend"]')) column.classList.toggle('selected', column === button);
          host.querySelector('#stats-trend-caption').textContent = { day: '所选日期支出', week: '所选周支出', month: '所选月份支出', year: '所选年份支出' }[snapshot.data.unit] || '所选时段支出';
          host.querySelector('#stats-trend-amount').innerHTML = currency(ctx, row.cost);
          host.querySelector('#stats-trend-detail').innerHTML = '<strong>' + e(ctx, row.start + (row.start === row.end ? '' : ' 至 ' + row.end)) + '</strong><br>' + currency(ctx, row.cost) + ' · ' + row.count + ' 条活动' + (ctx.onCustom ? '<button class="text stats-period-link" data-stats-action="trend-period" data-index="' + index + '">查看此时段 →</button>' : '');
        } else if (action === 'trend-period') {
          const row = snapshot.data.buckets[Number(button.dataset.index)];
          if (row && ctx.onCustom) ctx.onCustom(row.start, row.end);
        }
      } catch (error) { if (ctx.notify) ctx.notify(error.message || '操作未完成'); }
    };
  }
  root.IdolStats = { render, bind, renderFootprints, showMonthly, sortLocations };
})(typeof globalThis !== 'undefined' ? globalThis : this);
