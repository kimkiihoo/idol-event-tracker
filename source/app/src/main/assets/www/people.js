(function (root) {
  'use strict';

  const peopleViewState = {
    section: 'members',
    query: '',
    member: '',
    order: 'latest',
    limit: 30,
    memberSort: 'count',
    memberKind: 'individual',
    memberLimit: 30,
  };

  const SECTION_LABELS = {
    overview: '总览',
    members: '成员',
    photos: '拍切记录',
    groups: '团体',
    footprints: '足迹',
  };

  const IMAGE_BADGE_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="8.5" cy="9.5" r="1.5" fill="currentColor" stroke="none"/><path d="M21 15.5l-4.8-4.8a1.2 1.2 0 0 0-1.7 0L6.5 18.5"/></svg>';
  const VIDEO_BADGE_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="3"/><polygon points="10,9.2 16,12 10,14.8" fill="currentColor" stroke="none"/></svg>';

  let activeAvatarReceiver = null;

  function nextPickerToken(ctx) {
    return ctx.uid ? ctx.uid() : String(Date.now()) + Math.random().toString(36).slice(2);
  }

  function confirmAction(ctx, options, onConfirm) {
    if (ctx.askConfirm) {
      ctx.askConfirm(options, onConfirm);
    } else if (confirm(options.message || options)) {
      onConfirm();
    }
  }

  function bindSearchInput(ctx, selector, onSearch, includeChange) {
    let composing = false;
    let timer = null;
    const useDebounce = typeof root.requestAnimationFrame === 'function';
    const handleInput = event => {
      if (event.isComposing || composing) return;
      const val = event.target.value;
      const type = event.type;
      if (useDebounce && type === 'input') {
        clearTimeout(timer);
        timer = setTimeout(() => onSearch(val, type), 80);
      } else {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        onSearch(val, type);
      }
    };
    ctx.on(selector, 'compositionstart', () => { composing = true; });
    ctx.on(selector, 'compositionend', event => { composing = false; handleInput(event); });
    ctx.on(selector, 'input', handleInput);
    if (includeChange) ctx.on(selector, 'change', handleInput);
  }

  function copySocialText(ctx, text) {
    if (!text) return;
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      navigator.clipboard.writeText(text).then(
        () => ctx.notify('已复制账号：' + text),
        () => fallbackCopyText(ctx, text)
      );
      return;
    }
    fallbackCopyText(ctx, text);
  }

  function fallbackCopyText(ctx, text) {
    try {
      if (typeof document.createElement === 'function' && document.body && typeof document.execCommand === 'function') {
        const area = document.createElement('textarea');
        area.value = text;
        area.style.position = 'fixed';
        area.style.opacity = '0';
        document.body.appendChild(area);
        area.select();
        document.execCommand('copy');
        document.body.removeChild(area);
      }
    } catch (_) {}
    ctx.notify('已复制账号：' + text);
  }

  function avatar(ctx, profile, extraClass) {
    const entity = profile || {};
    const color = /^#[0-9a-f]{6}$/i.test(entity.color || '') ? entity.color : '#FFFFFF';
    const face = entity.avatar
      ? '<img src="' + ctx.esc(entity.avatar) + '" alt="' + ctx.esc(entity.name || '') + '的头像">'
      : ctx.esc(Array.from(entity.name || '?')[0]);
    return '<span class="member-avatar' + (extraClass ? ' ' + extraClass : '') + '" style="--member-color:' + color + '">' + face + '</span>';
  }

  function setupAvatarPicker(ctx, token, checkSelector, previewSelector, entity, onAvatar) {
    const updateAvatar = data => {
      const anchor = document.querySelector(checkSelector);
      if (document.querySelector('#modal').classList.contains('hidden') || !anchor || anchor.dataset.token !== token) return;
      onAvatar(data);
      const preview = document.querySelector(previewSelector);
      if (preview) preview.innerHTML = avatar(ctx, Object.assign({}, entity, { avatar: data }));
    };

    const anchor = document.querySelector(checkSelector);
    if (anchor) anchor.dataset.token = token;
    activeAvatarReceiver = { token, receive: updateAvatar };

    ctx.on('#choose-avatar', 'click', () => {
      if (root.AndroidBridge) {
        root.AndroidBridge.pickAvatar(token);
        return;
      }
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = 'image/png,image/jpeg,image/webp';
      input.onchange = async () => {
        try {
          const file = input.files[0];
          if (!file) return;
          if (file.size > 20 * 1024 * 1024) throw new Error('请选择 20 MB 以内的头像图片');
          const url = URL.createObjectURL(file);
          const picture = new Image();
          picture.onload = () => {
            const canvas = document.createElement('canvas');
            canvas.width = canvas.height = 256;
            const context = canvas.getContext('2d');
            context.fillStyle = '#ffffff';
            context.fillRect(0, 0, 256, 256);
            const size = Math.min(picture.width, picture.height);
            context.drawImage(picture, (picture.width - size) / 2, (picture.height - size) / 2, size, size, 0, 0, 256, 256);
            updateAvatar(canvas.toDataURL('image/jpeg', 0.85));
            URL.revokeObjectURL(url);
          };
          picture.onerror = () => {
            URL.revokeObjectURL(url);
            ctx.notify('无法读取头像图片');
          };
          picture.src = url;
        } catch (error) {
          ctx.notify(error.message);
        }
      };
      input.click();
    });

    ctx.on('#clear-avatar', 'click', () => updateAvatar(''));
  }

  function navigation() {
    return '<div class="stats-tabs" aria-label="统计目录">' +
      Object.entries(SECTION_LABELS)
        .map(([key, label]) => '<button data-stats-section="' + key + '" class="' + (peopleViewState.section === key ? 'active' : '') + '">' + label + '</button>')
        .join('') +
      '</div>';
  }

  function profileFor(ctx, name) {
    return ctx.C.resolveMember(ctx.state, name);
  }

  function mediaBadgeButton(ctx, attachments, eventId, itemIndex) {
    if (!attachments || !attachments.length) return '';
    const isVid = item => !!(root.IdolPhotos && typeof root.IdolPhotos.isVideo === 'function' && root.IdolPhotos.isVideo(item));
    const videoCount = attachments.filter(isVid).length;
    const imageCount = attachments.length - videoCount;
    const mediaKind = videoCount && imageCount ? 'mixed' : videoCount ? 'video' : 'image';
    const iconHtml = mediaKind === 'mixed'
      ? '<span class="media-badge-icons">' + IMAGE_BADGE_SVG + VIDEO_BADGE_SVG + '</span>'
      : (mediaKind === 'video' ? VIDEO_BADGE_SVG : IMAGE_BADGE_SVG);
    const labelText = attachments.length > 1 ? String(attachments.length) : (videoCount ? '视频' : '照片');
    const ariaText = mediaKind === 'video' ? '查看视频' : mediaKind === 'mixed' ? '查看照片与视频' : '查看照片';
    return '<button type="button" class="media-jump-btn media-kind-' + mediaKind + '" data-row-media-event="' + ctx.esc(eventId) +
      '" data-row-media-item="' + itemIndex + '" data-media-kind="' + mediaKind + '" aria-label="' + ariaText + '">' +
      iconHtml + '<span>' + ctx.esc(labelText) + '</span></button>';
  }

  function renderInteractionRowCard(ctx, row) {
    const C = ctx.C;
    const itemKind = C.kind(row.item);
    const isProd = itemKind === 'merch' || itemKind === 'special_drink';
    const itemTitle = C.itemName(row.item);
    const mediaBtn = mediaBadgeButton(ctx, row.item.attachments, row.event.id, row.itemIndex == null ? -1 : row.itemIndex);
    const headRow = '<div class="row"><small>' + ctx.esc((row.date || '').slice(0, 10)) + '</small><strong>' + ctx.money(C.itemTotal(row.item)) + '</strong></div>';

    let faces = '';
    let titleHtml = '';
    let detailLines = '';
    if (isProd) {
      const memberIds = C.linkedMemberIds(row.item, ctx.state);
      const groupList = row.groups || C.itemGroups(row.item, ctx.state, row.event);
      faces = memberIds.length
        ? memberIds.map(id => avatar(ctx, profileFor(ctx, id))).join('')
        : groupList.slice(0, 3).map(groupName => avatar(ctx, C.groupProfile(ctx.state, groupName))).join('');
      const isDrink = itemKind === 'special_drink';
      const typeTag = '<span class="tag ' + (isDrink ? 'warm' : 'gray') + ' row-kind-tag">' + (isDrink ? '特调' : '周边') + '</span>';
      const memberNames = memberIds.length ? ' · ' + memberIds.map(id => profileFor(ctx, id).name).join(' / ') : '';
      titleHtml = '<strong>' + typeTag + ctx.esc(itemTitle) + '</strong>';
      detailLines = '<p>' + (isDrink ? '特调' : '周边') + ' · ' + C.count(row.item) + ' ' + (isDrink ? '杯' : '件') + ctx.esc(memberNames) + '</p>' +
        '<p>' + ctx.esc(row.event.event_name || '未命名活动') + '</p>' +
        (groupList.length ? '<p>' + ctx.esc(groupList.join(' / ')) + '</p>' : '');
    } else {
      const isGroup = C.isGroupItem(row.item);
      const participants = C.participantIds(row.item);
      faces = isGroup
        ? avatar(ctx, C.groupProfile(ctx.state, itemTitle))
        : participants.map(id => avatar(ctx, profileFor(ctx, id))).join('');
      const benefitText = C.benefitLabel(row.item, ctx.state, row.event);
      const prefix = itemKind === 'multi'
        ? '多人特典 · '
        : isGroup
          ? (itemKind === 'phone' ? '团体 · ' : (/^(?:团体特典|\u56e2\u5207)/.test(benefitText) ? '' : '团体特典 · '))
          : '';
      const extraGroups = isGroup ? row.groups.filter(groupName => groupName !== itemTitle) : row.groups;
      titleHtml = '<strong>' + ctx.esc(itemTitle) + '</strong>';
      detailLines = '<p>' + ctx.esc(prefix + benefitText) + ' · ' + C.count(row.item) + ' 张</p>' +
        '<p>' + ctx.esc(row.event.event_name || '未命名活动') + '</p>' +
        (extraGroups.length ? '<p>' + ctx.esc(extraGroups.join(' / ')) + '</p>' : '');
    }

    return '<div class="interaction-card interaction-card-shell" data-interaction-event="' + ctx.esc(row.event.id) + '" role="button" tabindex="0">' +
      headRow +
      '<div class="interaction-card-lower"><div class="interaction-card-body">' +
      '<div class="interaction-target">' + (faces ? '<div class="avatar-stack">' + faces + '</div>' : '') + titleHtml + '</div>' +
      detailLines +
      (row.item.note ? '<p>' + ctx.esc(row.item.note) + '</p>' : '') +
      '</div>' + mediaBtn + '</div></div>';
  }

  function bindCardTrigger(ctx, selector, onOpen) {
    ctx.allOn(selector, 'click', (element, event) => {
      if (event && event.target && typeof event.target.closest === 'function' && event.target.closest('[data-row-media-event]')) return;
      onOpen(element);
    });
    ctx.allOn(selector, 'keydown', (element, event) => {
      if (!event || (event.key !== 'Enter' && event.key !== ' ')) return;
      if (event.target && typeof event.target.closest === 'function' && event.target.closest('[data-row-media-event]')) return;
      if (typeof event.preventDefault === 'function') event.preventDefault();
      onOpen(element);
    });
  }

  function bindMediaBadges(ctx) {
    ctx.allOn('[data-row-media-event]', 'click', (element, event) => {
      if (event && typeof event.stopPropagation === 'function') event.stopPropagation();
      if (root.IdolPhotos && typeof root.IdolPhotos.openItemMedia === 'function') {
        root.IdolPhotos.openItemMedia(ctx.fresh ? ctx.fresh() : ctx, element.dataset.rowMediaEvent, Number(element.dataset.rowMediaItem));
      }
    });
  }

  function bindRows(ctx) {
    bindCardTrigger(ctx, '[data-interaction-event]', element => ctx.onEvent(element.dataset.interactionEvent));
    bindMediaBadges(ctx);
  }

  function render(ctx) {
    if (peopleViewState.section === 'overview') return ctx.renderOverview();
    if (peopleViewState.section === 'footprints') return ctx.renderFootprints();
    if (peopleViewState.section === 'photos') {
      const members = ctx.C.rankedMembers ? ctx.C.rankedMembers(ctx.state) : ctx.C.memberCatalog(ctx.state).map(p => ({ id: p.id, label: ctx.C.memberLabel(p, ctx.state) }));
      const memberOptions = Object.fromEntries([['', '全部成员'], ...members.map(row => [row.id, row.label])]);
      return '<div class="filter-grid">' +
        ctx.select('成员', 'photo-member', memberOptions, peopleViewState.member) +
        ctx.select('时间顺序', 'photo-order', { latest: '最新拍摄在前', oldest: '最早拍摄在前' }, peopleViewState.order) +
        '</div>' +
        '<input id="photo-search" class="search search-below-filters" autocomplete="off" placeholder="搜索成员、活动、备注或拼音" value="' + ctx.esc(peopleViewState.query) + '">' +
        '<div id="photo-results"></div>';
    }
    if (peopleViewState.section === 'members') {
      return '<div class="filter-grid">' +
        ctx.select('排行对象', 'member-kind', { individual: '个人', group: '团体特典' }, peopleViewState.memberKind) +
        ctx.select('排序', 'member-order', { count: '按互动数量', cost: '按金额', latest: '按最新拍切日期' }, peopleViewState.memberSort) +
        '</div>' +
        '<div class="row search-row">' +
        '<input id="member-search" autocomplete="off" placeholder="搜索成员、团体、社媒账号" value="' + ctx.esc(peopleViewState.query) + '">' +
        '<button id="add-profile" class="primary compact member-add">＋ 新建成员</button>' +
        '</div>' +
        '<p id="member-scope-note" class="subtle"></p>' +
        '<div id="member-results" class="member-list"></div>';
    }
    return '<input id="group-search" autocomplete="off" placeholder="搜索团体名称或拼音" value="' + ctx.esc(peopleViewState.query) + '">' +
      '<div id="group-results" class="member-list"></div>';
  }

  function bind(ctx) {
    ctx.allOn('[data-stats-section]', 'click', element => {
      peopleViewState.section = element.dataset.statsSection;
      peopleViewState.query = '';
      peopleViewState.limit = 30;
      peopleViewState.memberLimit = 30;
      ctx.onSection(peopleViewState.section);
    });

    if (peopleViewState.section === 'overview') {
      ctx.bindOverview();
      return;
    }
    if (peopleViewState.section === 'footprints') {
      ctx.bindFootprints();
      return;
    }

    if (peopleViewState.section === 'photos') {
      const renderPhotoResults = () => {
        const rows = ctx.C.interactionRows(ctx.state, {
          start: ctx.range.start,
          end: ctx.range.end,
          photosOnly: true,
          member: peopleViewState.member,
          query: peopleViewState.query,
          pinyin: root.IdolPinyin,
          order: peopleViewState.order,
        });
        const totalTickets = rows.reduce((sum, row) => sum + ctx.C.count(row.item), 0);
        document.querySelector('#photo-results').innerHTML =
          '<p class="filter-hint">' + rows.length + ' 条记录 · ' + totalTickets + ' 张</p>' +
          rows.slice(0, peopleViewState.limit).map(row => renderInteractionRowCard(ctx, row)).join('') +
          (rows.length ? '' : ctx.empty('本时段没有匹配的拍切记录')) +
          (rows.length > peopleViewState.limit ? '<button id="more-photos" class="outline">再显示 30 条</button>' : '');
        bindRows(ctx);
        ctx.on('#more-photos', 'click', () => {
          peopleViewState.limit += 30;
          renderPhotoResults();
        });
      };
      bindSearchInput(ctx, '#photo-search', (value, eventType) => {
        peopleViewState.query = value;
        if (eventType === 'input') peopleViewState.limit = 30;
        renderPhotoResults();
      });
      ctx.on('#photo-member', 'change', event => {
        peopleViewState.member = event.target.value;
        peopleViewState.limit = 30;
        renderPhotoResults();
      });
      ctx.on('#photo-order', 'change', event => {
        peopleViewState.order = event.target.value;
        renderPhotoResults();
      });
      renderPhotoResults();
      return;
    }

    if (peopleViewState.section === 'members') {
      const renderMemberResults = () => {
        const range = ctx.range;
        const members = ctx.C.memberMetrics(ctx.state, {
          start: range.start,
          end: range.end,
          photosOnly: false,
          breakdown: true,
          kind: peopleViewState.memberKind,
          sort: peopleViewState.memberSort,
        });
        const filtered = members.filter(member => {
          if (member.count <= 0) return false;
          if (peopleViewState.memberKind === 'group') {
            const groupProf = ctx.C.groupProfile(ctx.state, member.name);
            return ctx.C.search(Object.assign({}, groupProf, member), peopleViewState.query, root.IdolPinyin);
          }
          const profile = profileFor(ctx, member.id);
          return !profile.archived && ctx.C.search(Object.assign({}, profile, member), peopleViewState.query, root.IdolPinyin);
        });
        document.querySelector('#member-scope-note').textContent =
          (range.start ? range.start + ' 至 ' + range.end : '全部历史') + ' · 拍立得特典张数 · 多人特典金额按参与人数均摊';
        document.querySelector('#member-results').innerHTML =
          filtered.slice(0, peopleViewState.memberLimit).map((member, index) => {
            const isGroup = peopleViewState.memberKind === 'group';
            const profile = isGroup ? null : profileFor(ctx, member.id);
            const groupProf = isGroup ? ctx.C.groupProfile(ctx.state, member.name) : null;
            const lastDay = (member.last_date || '').slice(0, 10);
            const primaryText = peopleViewState.memberSort === 'cost'
              ? ctx.money(member.cost)
              : peopleViewState.memberSort === 'latest'
                ? (lastDay || '暂无拍切')
                : member.count + ' 张';
            const rowAvatar = isGroup ? avatar(ctx, groupProf) : avatar(ctx, profile);
            const subLine = isGroup ? (groupProf.organizers || []).join(' / ') : profile.groups.join(' / ');
            const displayName = isGroup ? member.name : ctx.C.memberLabel(profile, ctx.state);
            const secondaryText = peopleViewState.memberSort === 'cost' ? member.count + ' 张' : ctx.money(member.cost);
            return '<button class="profile-row member-ranking" data-member-profile="' + ctx.esc(member.name) + '" data-member-id="' + ctx.esc(member.id) + '">' +
              '<span class="rank-index">' + (index + 1) + '</span>' + rowAvatar +
              '<span class="member-identity"><strong>' + ctx.esc(displayName) + '</strong><small>' + ctx.esc(subLine) + '</small><small>最近 ' + ctx.esc(lastDay || '暂无记录') + '</small></span>' +
              '<span class="member-numbers"><strong>' + ctx.esc(primaryText) + '</strong><small>' + secondaryText + '</small></span>' +
              '</button>';
          }).join('') +
          (filtered.length ? '' : ctx.empty('暂无匹配的成员记录')) +
          (filtered.length > peopleViewState.memberLimit ? '<button id="more-members" class="outline">再显示 30 位</button>' : '');

        ctx.allOn('[data-member-profile]', 'click', element => {
          const target = Object.assign({}, ctx, { range });
          if (peopleViewState.memberKind === 'group') showGroup(target, element.dataset.memberProfile);
          else showMember(target, element.dataset.memberId);
        });
        ctx.on('#more-members', 'click', () => {
          peopleViewState.memberLimit += 30;
          renderMemberResults();
        });
      };
      bindSearchInput(ctx, '#member-search', (value, eventType) => {
        peopleViewState.query = value;
        if (eventType === 'input') peopleViewState.memberLimit = 30;
        renderMemberResults();
      });
      for (const [id, key] of [['member-kind', 'memberKind'], ['member-order', 'memberSort']]) {
        ctx.on('#' + id, 'change', event => {
          peopleViewState[key] = event.target.value;
          peopleViewState.memberLimit = 30;
          renderMemberResults();
        });
      }
      ctx.on('#add-profile', 'click', () => editProfile(ctx, ''));
      renderMemberResults();
      return;
    }

    const renderGroupResults = () => {
      const C = ctx.C;
      const start = ctx.range.start;
      const end = ctx.range.end;
      const query = peopleViewState.query;
      const groupBuckets = new Map();
      const ensureBucket = name => {
        if (!groupBuckets.has(name)) groupBuckets.set(name, { name, count: 0, cost: 0, events: 0 });
        return groupBuckets.get(name);
      };

      const shareAmount = (totalCents, index, len) => Math.floor(totalCents / len) + (index < totalCents % len ? 1 : 0);
      const allRows = C.interactionRows(ctx.state, { start, end, includeExtras: true });
      for (const row of allRows) {
        const item = row.item;
        const total = C.itemTotal(item);
        const touched = new Set();
        const itemKind = C.kind(item);
        if (itemKind === 'merch' || itemKind === 'special_drink') {
          const memberIds = C.linkedMemberIds(item, ctx.state);
          const explicitGroups = C.names(item.affiliated_groups || item.affiliated_group);
          if (itemKind === 'special_drink' && !explicitGroups.length && memberIds.length) {
            memberIds.forEach((id, index) => {
              const memberShare = shareAmount(total, index, memberIds.length);
              const groupList = C.identityGroups(item, ctx.state, row.event, id);
              groupList.forEach((groupName, gIdx) => {
                const bucket = ensureBucket(groupName);
                bucket.cost += shareAmount(memberShare, gIdx, groupList.length);
                touched.add(groupName);
              });
            });
          } else {
            const groups = C.itemGroups(item, ctx.state, row.event);
            groups.forEach((groupName, index) => {
              const bucket = ensureBucket(groupName);
              bucket.cost += shareAmount(total, index, groups.length);
              touched.add(groupName);
            });
          }
        } else if (C.isGroupItem(item)) {
          const groupName = String(item.group_name || '未知团体');
          ensureBucket(groupName).cost += total;
          touched.add(groupName);
        } else {
          const ids = C.participantIds(item);
          ids.forEach((id, index) => {
            const share = shareAmount(total, index, ids.length);
            for (const groupName of C.identityGroups(item, ctx.state, row.event, id)) {
              ensureBucket(groupName).cost += share;
              touched.add(groupName);
            }
          });
        }
        for (const groupName of touched) ensureBucket(groupName).count++;
      }

      for (const event of C.filterRecords(ctx.state.records, { start, end })) {
        for (const name of C.names(event.performing_groups)) {
          if (groupBuckets.has(name)) groupBuckets.get(name).events++;
        }
      }

      const groups = C.groupCatalog(ctx.state)
        .filter(name => C.search({ name }, query, root.IdolPinyin))
        .map(name => groupBuckets.get(name) || { name, count: 0, cost: 0, events: 0 })
        .filter(group => group.count > 0)
        .sort((a, b) => b.count - a.count || b.cost - a.cost || a.name.localeCompare(b.name, 'zh'));
      document.querySelector('#group-results').innerHTML = groups.map(group =>
        '<button class="profile-row" data-group-profile="' + ctx.esc(group.name) + '">' +
        avatar(ctx, ctx.C.groupProfile(ctx.state, group.name)) +
        '<span><strong>' + ctx.esc(group.name) + '</strong><small>' + group.count + ' 条互动 · ' + ctx.money(group.cost) + ' · ' + group.events + ' 场参演活动</small></span>' +
        '<span>›</span></button>'
      ).join('') || ctx.empty('暂无匹配的团体');
      ctx.allOn('[data-group-profile]', 'click', element => showGroup(ctx, element.dataset.groupProfile));
    };
    bindSearchInput(ctx, '#group-search', value => {
      peopleViewState.query = value;
      renderGroupResults();
    });
    renderGroupResults();
  }

  function renderHistoryModal(ctx, title, options, profileHtml) {
    const init = options.initialState || {};
    let limit = Number(init.limit) > 0 ? Number(init.limit) : 30;
    let order = init.order === 'oldest' ? 'oldest' : 'latest';
    let kindFilter = init.kindFilter || 'all';

    function matchesKindFilter(row) {
      if (kindFilter === 'all') return true;
      const itemKind = ctx.C.kind(row.item);
      if (kindFilter === 'phone') return ctx.C.isPhone(row.item, row.event);
      if (kindFilter === 'cheki') return !ctx.C.isPhone(row.item, row.event) && itemKind !== 'merch' && itemKind !== 'special_drink';
      return itemKind === kindFilter;
    }

    function paint(keepScroll) {
      const allRows = ctx.C.interactionRows(ctx.state, Object.assign({ start: ctx.range.start, end: ctx.range.end, order }, options));
      const rows = options.includeExtras ? allRows.filter(matchesKindFilter) : allRows;
      const cost = rows.reduce((sum, row) => sum + ctx.C.itemTotal(row.item), 0);
      const controlsHtml = options.includeExtras
        ? '<div class="filter-grid">' +
          ctx.select('记录类型', 'history-kind', { all: '全部记录', cheki: '拍立得 / 特典', phone: '手机合影', special_drink: '特调', merch: '周边' }, kindFilter) +
          ctx.select('时间顺序', 'history-order', { latest: '最新日期在前', oldest: '最早日期在前' }, order) +
          '</div>'
        : ctx.select('时间顺序', 'history-order', { latest: '最新拍摄在前', oldest: '最早拍摄在前' }, order);
      const navMeta = options.navMeta
        ? Object.assign({}, options.navMeta, { snapshot: () => ({ limit, order, kindFilter }), preserveScroll: !!keepScroll })
        : null;

      ctx.modal(
        title,
        (profileHtml || '') +
          '<p class="subtle">' + ctx.esc(ctx.range.label || '全部历史') +
          (options.dateBasis === 'activity' ? ' · 按活动日期' : ' · 按拍摄日期') +
          ' · ' + rows.length + ' 条互动' +
          (options.hideCost ? '' : ' · 关联记录金额 ' + ctx.money(cost)) + '</p>' +
          controlsHtml +
          '<div id="person-history">' + rows.slice(0, limit).map(row => renderInteractionRowCard(ctx, row)).join('') + '</div>' +
          (rows.length ? '' : ctx.empty('本时段暂无互动记录')) +
          (rows.length > limit ? '<button id="more-history" class="outline">再显示 30 条</button>' : ''),
        false,
        navMeta
      );

      bindRows(ctx);
      if (options.includeExtras) {
        ctx.on('#history-kind', 'change', event => {
          kindFilter = event.target.value;
          limit = 30;
          paint(true);
        });
      }
      ctx.on('#history-order', 'change', event => {
        order = event.target.value;
        paint(true);
      });
      ctx.on('#more-history', 'click', () => {
        limit += 30;
        paint(true);
      });
      if (options.member) {
        ctx.on('#edit-profile', 'click', () => editProfile(ctx, options.member));
        ctx.on('#quick-member', 'click', () => ctx.onQuick(options.member));
      }
      if (options.onPaint) options.onPaint();
    }
    paint();
  }

  function daysSince(dateText) {
    if (!dateText || !/^\d{4}-\d{2}-\d{2}$/.test(dateText)) return '暂无';
    const now = new Date();
    const todayUtc = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
    const [year, month, day] = dateText.split('-').map(Number);
    const firstUtc = Date.UTC(year, month - 1, day);
    if (firstUtc > todayUtc) return '0 天';
    return (Math.floor((todayUtc - firstUtc) / 86400000) + 1) + ' 天';
  }

  function showMember(ctx, key, dateBasis, restoredState) {
    const profile = profileFor(ctx, key);
    const summary = ctx.C.memberSummary(ctx.state, profile.id, { start: ctx.range.start, end: ctx.range.end, dateBasis });
    const allTime = (ctx.range && (ctx.range.start || ctx.range.end))
      ? ctx.C.memberSummary(ctx.state, profile.id, { dateBasis })
      : summary;
    const socialList = profile.social_accounts || [];
    const accounts = socialList.map((account, idx) =>
      '<div class="social-copy-row">' +
      '<div class="social-copy-meta"><small>' + ctx.esc(account.platform) + '</small><strong>' + ctx.esc(account.account) + '</strong></div>' +
      '<button type="button" class="outline compact social-copy-btn" data-copy-social="' + idx + '">复制</button>' +
      '</div>'
    ).join('');
    const aliases = profile.aliases.length ? ctx.detailLine('曾用名', profile.aliases.join(' / ')) : '';
    const metaCard = (accounts || aliases) ? '<div class="card member-meta-card">' + aliases + accounts + '</div>' : '';
    const totalTickets = allTime.count;
    const nextMilestone = Math.max(100, Math.floor(totalTickets / 100 + 1) * 100);
    const firstMetDate = profile.first_met || (allTime.first || '').slice(0, 10);
    const firstMet = firstMetDate || '暂无';
    const groupChips = profile.groups.length
      ? '<div class="chips" style="margin:6px 0 0">' +
        profile.groups.map((groupName, idx) =>
          '<button type="button" class="organizer-chip" data-member-group="' + idx + '">' +
          avatar(ctx, ctx.C.groupProfile(ctx.state, groupName), 'sm') +
          '<span>' + ctx.esc(groupName) + ' ›</span></button>'
        ).join('') +
        '</div>'
      : '<p>未设置团体</p>';

    const html = '<div class="profile-heading">' + avatar(ctx, profile) + '<div><h2>' + ctx.esc(profile.name) + '</h2>' + groupChips + '</div></div>' +
      '<div class="actions member-actions"><button id="edit-profile" class="outline">编辑资料</button><button id="quick-member" class="primary">＋ 补记互动</button></div>' +
      metaCard +
      '<div class="card">' +
      ctx.detailLine('累计特典', summary.count + ' 张') +
      (summary.phoneCount ? ctx.detailLine('手机合影', summary.phoneCount + ' 张') : '') +
      (summary.specialDrinkCount ? ctx.detailLine('特调', summary.specialDrinkCount + ' 杯') : '') +
      (summary.merchCount ? ctx.detailLine('周边', summary.merchCount + ' 件') : '') +
      ctx.detailLine('初识天数', daysSince(firstMetDate)) +
      ctx.detailLine('初次见面', firstMet) +
      ctx.detailLine('最近互动', (summary.latest || '').slice(0, 10) || '暂无') +
      (nextMilestone ? ctx.detailLine(nextMilestone === 100 ? '距离百切' : '距离' + nextMilestone + '切', (nextMilestone - totalTickets) + ' 张') : '') +
      '</div>' +
      (summary.forms.length ? '<details class="member-details"><summary>特典分类</summary>' + summary.forms.map(row => ctx.detailLine(row.name, row.count + ' 张')).join('') + '</details>' : '') +
      (summary.months.length ? '<details class="member-details"><summary>互动趋势 · 按拍摄月份</summary>' + summary.months.map(row => ctx.detailLine(row.name, row.count + ' 张')).join('') + '</details>' : '') +
      (profile.note ? '<p class="notice" style="margin-top:12px">' + ctx.esc(profile.note) + '</p>' : '') +
      '<p class="subtle">距离百切按全部时间特典券累计计算，以下互动列表包含拍切、手机合影、特调及周边记录。</p>';

    renderHistoryModal(ctx, profile.name + ' · 互动记录', {
      member: profile.id,
      dateBasis,
      includeExtras: true,
      initialState: restoredState,
      navMeta: {
        key: 'member:' + profile.id,
        restore: saved => showMember(ctx.fresh ? Object.assign({}, ctx.fresh(), { range: ctx.range }) : ctx, profile.id, dateBasis, saved),
      },
      onPaint: () => {
        ctx.allOn('[data-member-group]', 'click', btn => {
          const groupName = profile.groups[Number(btn.dataset.memberGroup)];
          if (groupName) showGroup(ctx, groupName, dateBasis);
        });
        ctx.allOn('[data-copy-social]', 'click', btn => {
          const account = socialList[Number(btn.dataset.copySocial)];
          if (account) copySocialText(ctx, account.account);
        });
      },
    }, html);
  }

  function buildEntitySortMaps(ctx) {
    const spend = ctx.C.entitySpendingSummary(ctx.state, ctx.state.records);
    return {
      metricMap: new Map(ctx.C.memberMetrics(ctx.state, {}).map(item => [item.id, item])),
      memberSpend: new Map(spend.members.map(row => [row.id, row])),
      groupSpend: new Map(spend.groups.map(row => [row.id, row])),
      orgSpend: new Map(spend.organizers.map(row => [row.id, row])),
    };
  }

  function manageMembers(ctx, restoredState) {
    const init = restoredState || {};
    let query = init.query || '';
    let limit = Number(init.limit) > 0 ? Number(init.limit) : 30;
    const { metricMap, memberSpend } = buildEntitySortMaps(ctx);

    ctx.modal(
      '成员档案管理',
      '<div class="row"><input id="manage-query" autocomplete="off" placeholder="搜索姓名、曾用名或团体" value="' + ctx.esc(query) + '">' +
        '<button id="manage-create" class="primary compact">新建成员</button></div>' +
        '<p class="subtle">按互动次数与花费排序，包含未记账与已归档成员。</p><div id="managed-members"></div>',
      false,
      { key: 'mgr:members', snapshot: () => ({ query, limit }), restore: saved => manageMembers(ctx.fresh ? ctx.fresh() : ctx, saved) }
    );

    function renderList() {
      const profiles = ctx.C.memberCatalog(ctx.state)
        .filter(profile => ctx.C.search(profile, query, root.IdolPinyin))
        .sort((a, b) => {
          const spendA = memberSpend.get(a.id) || { count: 0, cost: 0 };
          const spendB = memberSpend.get(b.id) || { count: 0, cost: 0 };
          const metricA = metricMap.get(a.id) || { count: 0, phone_count: 0, cost: 0, last_date: '' };
          const metricB = metricMap.get(b.id) || { count: 0, phone_count: 0, cost: 0, last_date: '' };
          const countA = spendA.count || (metricA.count + metricA.phone_count);
          const countB = spendB.count || (metricB.count + metricB.phone_count);
          const costA = spendA.cost || metricA.cost;
          const costB = spendB.cost || metricB.cost;
          return countB - countA || costB - costA ||
            String(metricB.last_date || '').localeCompare(String(metricA.last_date || '')) ||
            ctx.C.memberLabel(a, ctx.state).localeCompare(ctx.C.memberLabel(b, ctx.state), 'zh');
        });
      document.querySelector('#managed-members').innerHTML = profiles.slice(0, limit).map(profile => {
        const spend = memberSpend.get(profile.id) || { count: 0, cost: 0 };
        const metric = metricMap.get(profile.id) || { count: 0, phone_count: 0, cost: 0 };
        const count = spend.count || (metric.count + metric.phone_count);
        const cost = spend.cost || metric.cost;
        const meta = [profile.groups.join(' / ') || '未设置团体', count ? count + ' 次 · ' + ctx.money(cost) : '', profile.archived ? '已归档' : '']
          .filter(Boolean).join(' · ');
        return '<button class="profile-row" data-manage-member="' + ctx.esc(profile.id) + '">' +
          avatar(ctx, profile) + '<span><strong>' + ctx.esc(ctx.C.memberLabel(profile, ctx.state)) + '</strong><small>' + ctx.esc(meta) + '</small></span><span>编辑 ›</span></button>';
      }).join('') +
        (profiles.length ? '' : ctx.empty('暂无匹配的成员')) +
        (profiles.length > limit ? '<button id="manage-more" class="outline">再显示 30 位</button>' : '');
      ctx.allOn('[data-manage-member]', 'click', button => editProfile(ctx, button.dataset.manageMember, true));
      ctx.on('#manage-more', 'click', () => {
        limit += 30;
        renderList();
      });
    }

    ctx.on('#manage-create', 'click', () => editProfile(ctx, '', true));
    bindSearchInput(ctx, '#manage-query', value => {
      query = value;
      limit = 30;
      renderList();
    }, true);
    renderList();
  }

  function refreshCtx(ctx, nextState) {
    return Object.assign({}, ctx, { state: ctx.C.validateState(nextState) });
  }

  function openBatchChecklistModal(ctx, config) {
    let query = '';
    let onlyUnassigned = false;
    const chosen = new Set(config.selected || []);

    const getVisibleItems = () => config.items.filter(item =>
      (!onlyUnassigned || !chosen.has(item.key)) &&
      ctx.C.search({ name: item.search || item.title + ' ' + (item.meta || '') }, query, root.IdolPinyin)
    );

    function renderBody() {
      const visible = getVisibleItems();
      document.querySelector('#batch-summary').textContent = '已选 ' + chosen.size + ' 项';
      document.querySelector('#batch-list').innerHTML = visible.map((item, idx) => {
        const selected = chosen.has(item.key);
        return '<button type="button" class="profile-row batch-item' + (selected ? ' active' : '') + '" data-batch-index="' + idx + '" data-batch-key="' + ctx.esc(item.key) + '">' +
          '<span class="batch-mark" aria-hidden="true">' + (selected ? '✓' : '') + '</span>' +
          (item.avatarHtml || '') +
          '<span><strong>' + ctx.esc(item.title) + '</strong>' + (item.meta ? '<small>' + ctx.esc(item.meta) + '</small>' : '') + '</span>' +
          '<span>' + (selected ? '已选' : '选择') + '</span></button>';
      }).join('') || ctx.empty(config.emptyText || '暂无可选项');
      ctx.allOn('[data-batch-index]', 'click', button => {
        const item = visible[Number(button.dataset.batchIndex)];
        if (!item) return;
        if (chosen.has(item.key)) chosen.delete(item.key);
        else chosen.add(item.key);
        renderBody();
      });
    }

    ctx.modal(
      config.title,
      '<p class="subtle">' + ctx.esc(config.hint || '') + '</p>' +
        '<div class="row"><input id="batch-query" autocomplete="off" placeholder="' + ctx.esc(config.placeholder || '搜索名称或拼音') + '"><button type="button" id="batch-toggle-filter" class="outline compact">仅看未选</button></div>' +
        '<div class="row" style="margin:10px 0"><small id="batch-summary">已选 ' + chosen.size + ' 项</small><button type="button" id="batch-select-visible" class="text">全选当前列表</button></div>' +
        '<div id="batch-list" class="batch-list"></div>' +
        '<div id="form-error" class="error"></div>' +
        '<div class="actions"><button type="button" id="batch-back" class="outline">返回</button><button type="button" id="save-batch-assign" class="primary">保存批量设置</button></div>',
      true
    );

    bindSearchInput(ctx, '#batch-query', value => {
      query = value;
      renderBody();
    });
    ctx.on('#batch-toggle-filter', 'click', () => {
      onlyUnassigned = !onlyUnassigned;
      document.querySelector('#batch-toggle-filter').classList.toggle('active', onlyUnassigned);
      renderBody();
    });
    ctx.on('#batch-select-visible', 'click', () => {
      getVisibleItems().forEach(item => chosen.add(item.key));
      renderBody();
    });
    ctx.on('#batch-back', 'click', () => {
      if (ctx.hasPrevModal && ctx.hasPrevModal()) ctx.popModal(true);
      else config.onBack(ctx);
    });
    ctx.on('#save-batch-assign', 'click', () => config.onSave(Array.from(chosen)));
    renderBody();
  }

  function batchAssignEvents(ctx, organizerName) {
    const events = ctx.state.records.slice().sort((a, b) =>
      ((a.event_type === 'performance' ? 0 : 1) - (b.event_type === 'performance' ? 0 : 1)) || b.date.localeCompare(a.date)
    );
    const current = events.filter(event => ctx.C.eventOrganizers(event).includes(organizerName)).map(event => event.id);
    openBatchChecklistModal(ctx, {
      title: '批量设置主办演出 · ' + organizerName,
      hint: '勾选由该事务所主办的演出或活动，保存后会批量关联到该事务所，不影响联合主办的其他事务所。',
      placeholder: '搜索活动名称、城市、场地或日期',
      emptyText: '暂无活动记录',
      selected: current,
      items: events.map(event => {
        const orgs = ctx.C.eventOrganizers(event);
        return {
          key: event.id,
          title: event.event_name || '未命名活动',
          meta: event.date + (event.venue && event.venue !== '-' ? ' · ' + event.venue : '') + (orgs.length ? ' · ' + orgs.join(' / ') : ''),
          search: [event.event_name, event.date, event.city, event.venue, ...orgs].join(' '),
        };
      }),
      onBack: currentCtx => showOrganizer(currentCtx, organizerName),
      onSave: keys => {
        const res = ctx.C.setOrganizerEvents(ctx.state, organizerName, keys);
        ctx.persist(res.state);
        ctx.rerender();
        ctx.notify('已更新「' + organizerName + '」主办的 ' + keys.length + ' 场活动');
        showOrganizer(refreshCtx(ctx, res.state), organizerName);
      },
    });
  }

  function batchAssignGroups(ctx, organizerName) {
    const { groupSpend } = buildEntitySortMaps(ctx);
    const catalog = ctx.C.groupCatalog(ctx.state).slice().sort((a, b) => {
      const spendA = groupSpend.get(a) || { count: 0, cost: 0 };
      const spendB = groupSpend.get(b) || { count: 0, cost: 0 };
      return spendB.count - spendA.count || spendB.cost - spendA.cost || a.localeCompare(b, 'zh');
    });
    const current = catalog.filter(name => (ctx.C.groupProfile(ctx.state, name).organizers || []).includes(organizerName));
    openBatchChecklistModal(ctx, {
      title: '批量添加旗下团体 · ' + organizerName,
      hint: '勾选归属于该事务所的团体，支持多团批量关联或调整归属。',
      placeholder: '搜索团体名称或拼音',
      emptyText: '暂无团体档案',
      selected: current,
      items: catalog.map(name => {
        const groupProf = ctx.C.groupProfile(ctx.state, name);
        return {
          key: name,
          avatarHtml: avatar(ctx, groupProf),
          title: name,
          meta: (groupProf.organizers || []).length ? '所属：' + groupProf.organizers.join(' / ') : '暂未关联事务所',
          search: [name, ...(groupProf.organizers || [])].join(' '),
        };
      }),
      onBack: currentCtx => showOrganizer(currentCtx, organizerName),
      onSave: keys => {
        const res = ctx.C.setOrganizerGroups(ctx.state, organizerName, keys);
        ctx.persist(res.state);
        ctx.rerender();
        ctx.notify('已更新「' + organizerName + '」旗下团体（共 ' + keys.length + ' 个）');
        showOrganizer(refreshCtx(ctx, res.state), organizerName);
      },
    });
  }

  function editOrganizer(ctx, originalName, onBack) {
    const profile = ctx.C.organizerProfile(ctx.state, originalName || '');
    let pendingAvatar = profile.avatar;
    const token = nextPickerToken(ctx);
    const eventsCount = originalName ? ctx.state.records.filter(event => ctx.C.eventOrganizers(event).includes(originalName)).length : 0;

    let orgDirtyGuard = null;
    ctx.modal(
      originalName ? '编辑事务所资料' : '新建事务所',
      (originalName ? '<div class="card">' + ctx.detailLine('当前名称', originalName) + ctx.detailLine('关联活动', eventsCount + ' 场') + '</div>' : '') +
        '<div class="avatar-picker-row"><span id="entity-avatar-preview">' + avatar(ctx, Object.assign({}, profile, { name: originalName || '社' })) +
        '</span><button type="button" id="choose-avatar" class="outline">选择头像</button><button type="button" id="clear-avatar" class="text">移除头像</button></div>' +
        ctx.field(originalName ? '事务所名称（修改将一键同步全部关联活动与团体）' : '事务所名称', 'organizer-rename-input', originalName || '', 'text', 'maxlength="300" autocomplete="off"') +
        ctx.textArea('备注', 'organizer-note', profile.note || '') +
        '<div id="form-error" class="error"></div>' +
        '<button type="button" id="confirm-organizer-rename" class="primary" style="width:100%">' + (originalName ? '保存并同步记录' : '保存事务所') + '</button>' +
        '<button type="button" id="organizer-edit-back" class="outline" style="width:100%;margin-top:8px">返回</button>',
      () => (orgDirtyGuard ? orgDirtyGuard() : false)
    );
    orgDirtyGuard = ctx.dirtyTracker
      ? ctx.dirtyTracker(() => ({
          name: document.querySelector('#organizer-rename-input') ? document.querySelector('#organizer-rename-input').value : '',
          note: document.querySelector('#organizer-note') ? document.querySelector('#organizer-note').value : '',
          avatar: pendingAvatar || '',
        }))
      : null;

    setupAvatarPicker(ctx, token, '#confirm-organizer-rename', '#entity-avatar-preview', Object.assign({}, profile, { name: originalName || '社' }), data => {
      pendingAvatar = data;
    });
    ctx.on('#organizer-edit-back', 'click', () => {
      if (ctx.hasPrevModal && ctx.hasPrevModal()) ctx.popModal(true);
      else if (onBack) onBack(ctx);
      else if (originalName) showOrganizer(ctx, originalName);
      else manageOrganizers(ctx);
    });
    ctx.on('#confirm-organizer-rename', 'click', () => {
      const nextName = ctx.read('organizer-rename-input');
      if (!nextName) throw new Error('请填写事务所名称');
      if (!originalName && ctx.C.organizerCatalog(ctx.state).includes(nextName)) throw new Error('该事务所已存在');
      const runSave = () => {
        const saved = ctx.C.saveOrganizerProfile(ctx.state, originalName || '', { name: nextName, avatar: pendingAvatar, note: ctx.read('organizer-note') });
        ctx.persist(saved.state);
        if (originalName && originalName !== saved.name && ctx.onRenameOrganizer) ctx.onRenameOrganizer(originalName, saved.name);
        ctx.rerender();
        ctx.notify(saved.updated ? '已保存「' + saved.name + '」，同步更新 ' + saved.updated + ' 条活动' : '已保存事务所「' + saved.name + '」');
        const nextCtx = refreshCtx(ctx, saved.state);
        if (originalName) showOrganizer(nextCtx, saved.name);
        else manageOrganizers(nextCtx);
      };
      if (originalName && nextName !== originalName && ctx.C.organizerCatalog(ctx.state).includes(nextName)) {
        confirmAction(ctx, {
          title: '合并事务所',
          message: '事务所「' + nextName + '」已存在，是否将「' + originalName + '」及全部关联记录合并到该事务所？',
          okText: '确认合并',
        }, runSave);
        return;
      }
      runSave();
    });
  }

  function showOrganizer(ctx, name) {
    const profile = ctx.C.organizerProfile(ctx.state, name);
    const events = ctx.state.records.filter(event => ctx.C.eventOrganizers(event).includes(name)).sort((a, b) => b.date.localeCompare(a.date));
    const groups = ctx.C.groupCatalog(ctx.state).filter(groupName => (ctx.C.groupProfile(ctx.state, groupName).organizers || []).includes(name));
    const groupHtml = groups.length
      ? groups.map((groupName, idx) => {
          const groupProf = ctx.C.groupProfile(ctx.state, groupName);
          return '<button class="profile-row" data-organizer-group="' + idx + '">' +
            avatar(ctx, groupProf) +
            '<span><strong>' + ctx.esc(groupName) + '</strong><small>' + ctx.esc(groupProf.note || '旗下团体') + '</small></span>' +
            '<span>详情 ›</span></button>';
        }).join('')
      : ctx.empty('暂无旗下团体，可点击上方「批量添团体」关联');
    const eventHtml = events.length
      ? events.slice(0, 30).map(event => {
          const badge = mediaBadgeButton(ctx, event.attachments, event.id, -1);
          const sub = '<p>' + ctx.esc(event.date + (event.venue && event.venue !== '-' ? ' · ' + event.venue : '')) + '</p>';
          return '<div class="interaction-card interaction-card-shell" data-organizer-event="' + ctx.esc(event.id) + '" role="button" tabindex="0">' +
            '<div class="row"><strong>' + ctx.esc(event.event_name || '未命名活动') + '</strong><strong>' + ctx.money(ctx.C.eventTotal(event)) + '</strong></div>' +
            '<div class="interaction-card-lower"><div class="interaction-card-body">' + sub + '</div>' + badge + '</div></div>';
        }).join('')
      : ctx.empty('暂未关联主办演出');

    ctx.modal(
      name + ' · 事务所详情',
      '<div class="profile-heading">' + avatar(ctx, profile) + '<div><h2>' + ctx.esc(name) + '</h2><p>' + groups.length + ' 个旗下团体 · ' + events.length + ' 场主办活动</p></div></div>' +
        '<div class="actions member-actions"><button id="edit-organizer-profile" class="outline">编辑 / 一键更名</button><button id="organizer-batch-groups" class="outline">批量添团体</button><button id="organizer-batch-events" class="primary">批量设主办演出</button></div>' +
        (profile.note ? '<p class="notice" style="margin-bottom:12px">' + ctx.esc(profile.note) + '</p>' : '') +
        '<div class="section-title row"><h3>旗下团体</h3><small>' + groups.length + ' 个</small></div>' + groupHtml +
        '<div class="section-title row"><h3>主办演出</h3><small>' + events.length + ' 场</small></div>' + eventHtml +
        '<div class="actions"><button id="organizer-back-list" class="outline">返回列表</button>' +
        (events.length
          ? '<button id="organizer-view-records" class="outline">在记录页查看全部 (' + events.length + ')</button>'
          : (!groups.length ? '<button id="remove-unused-organizer" class="danger">移除未使用预设</button>' : '')) +
        '</div>',
      false,
      { key: 'organizer:' + name, restore: () => showOrganizer(ctx.fresh ? Object.assign({}, ctx.fresh(), { range: ctx.range }) : ctx, name) }
    );

    ctx.on('#edit-organizer-profile', 'click', () => editOrganizer(ctx, name, currentCtx => showOrganizer(currentCtx, name)));
    ctx.on('#organizer-batch-groups', 'click', () => batchAssignGroups(ctx, name));
    ctx.on('#organizer-batch-events', 'click', () => batchAssignEvents(ctx, name));
    ctx.allOn('[data-organizer-group]', 'click', btn => {
      const groupName = groups[Number(btn.dataset.organizerGroup)];
      if (groupName) showGroup(ctx, groupName, 'activity');
    });
    bindCardTrigger(ctx, '[data-organizer-event]', btn => ctx.onEvent(btn.dataset.organizerEvent));
    bindMediaBadges(ctx);
    ctx.on('#organizer-back-list', 'click', () => {
      if (ctx.hasPrevModal && ctx.hasPrevModal('mgr:organizers')) ctx.popModal(true);
      else manageOrganizers(ctx);
    });
    ctx.on('#organizer-view-records', 'click', () => {
      ctx.closeModal(true);
      if (ctx.onFilterOrganizer) ctx.onFilterOrganizer(name);
    });
    ctx.on('#remove-unused-organizer', 'click', () => {
      const next = ctx.C.clone(ctx.state);
      next.config.organizers = (next.config.organizers || []).filter(item => item !== name);
      if (Array.isArray(next.config.organizer_profiles)) {
        next.config.organizer_profiles = next.config.organizer_profiles.filter(item => item.name !== name);
      }
      ctx.persist(next);
      ctx.rerender();
      ctx.notify('已移除未使用事务所「' + name + '」');
      manageOrganizers(refreshCtx(ctx, next));
    });
  }

  function manageOrganizers(ctx, restoredState) {
    const init = restoredState || {};
    let query = init.query || '';
    let limit = Number(init.limit) > 0 ? Number(init.limit) : 30;
    const { orgSpend } = buildEntitySortMaps(ctx);
    const eventCounts = new Map();
    const groupCounts = new Map();
    for (const event of ctx.state.records) {
      for (const name of ctx.C.eventOrganizers(event)) eventCounts.set(name, (eventCounts.get(name) || 0) + 1);
    }
    for (const groupName of ctx.C.groupCatalog(ctx.state)) {
      for (const org of (ctx.C.groupProfile(ctx.state, groupName).organizers || [])) {
        groupCounts.set(org, (groupCounts.get(org) || 0) + 1);
      }
    }

    ctx.modal(
      '事务所管理',
      '<div class="row"><input id="organizer-query" autocomplete="off" placeholder="搜索事务所名称或拼音" value="' + ctx.esc(query) + '">' +
        '<button id="organizer-create" class="primary compact">＋ 新建</button></div>' +
        '<p class="subtle">按互动与主办次数及花费排序，支持设置头像备注与批量关联。</p>' +
        '<div id="managed-organizers"></div>',
      false,
      { key: 'mgr:organizers', snapshot: () => ({ query, limit }), restore: saved => manageOrganizers(ctx.fresh ? ctx.fresh() : ctx, saved) }
    );

    function renderList() {
      const catalog = ctx.C.organizerCatalog(ctx.state)
        .filter(name => ctx.C.search({ name }, query, root.IdolPinyin))
        .sort((a, b) => {
          const spendA = orgSpend.get(a) || { count: 0, cost: 0 };
          const spendB = orgSpend.get(b) || { count: 0, cost: 0 };
          const eventA = eventCounts.get(a) || 0;
          const eventB = eventCounts.get(b) || 0;
          const groupA = groupCounts.get(a) || 0;
          const groupB = groupCounts.get(b) || 0;
          return spendB.count - spendA.count || eventB - eventA || spendB.cost - spendA.cost || groupB - groupA || a.localeCompare(b, 'zh');
        });
      document.querySelector('#managed-organizers').innerHTML =
        catalog.slice(0, limit).map((name, index) => {
          const eventCount = eventCounts.get(name) || 0;
          const groupCount = groupCounts.get(name) || 0;
          const spend = orgSpend.get(name) || { count: 0, cost: 0 };
          const desc = [groupCount ? groupCount + ' 个旗下团体' : '', eventCount ? eventCount + ' 场主办' : '', spend.cost ? ctx.money(spend.cost) : '']
            .filter(Boolean).join(' · ') || '预设事务所 · 暂未关联';
          return '<button class="profile-row" data-manage-organizer="' + index + '">' +
            avatar(ctx, ctx.C.organizerProfile(ctx.state, name)) +
            '<span><strong>' + ctx.esc(name) + '</strong><small>' + ctx.esc(desc) + '</small></span>' +
            '<span>详情 ›</span></button>';
        }).join('') +
        (catalog.length ? '' : ctx.empty('暂无匹配的事务所，可点击右上角新建')) +
        (catalog.length > limit ? '<button id="organizer-more" class="outline" style="width:100%">再显示 30 个</button>' : '');
      ctx.allOn('[data-manage-organizer]', 'click', button => {
        const picked = catalog[Number(button.dataset.manageOrganizer)];
        if (picked) showOrganizer(ctx, picked);
      });
      ctx.on('#organizer-more', 'click', () => {
        limit += 30;
        renderList();
      });
    }

    ctx.on('#organizer-create', 'click', () => editOrganizer(ctx, '', currentCtx => manageOrganizers(currentCtx)));
    bindSearchInput(ctx, '#organizer-query', value => {
      query = value;
      limit = 30;
      renderList();
    }, true);
    renderList();
  }

  function editGroup(ctx, originalName, onBack) {
    const profile = ctx.C.groupProfile(ctx.state, originalName || '');
    let pendingAvatar = profile.avatar;
    const token = nextPickerToken(ctx);

    let groupDirtyGuard = null;
    ctx.modal(
      originalName ? '编辑团体资料' : '新建团体',
      '<div class="avatar-picker-row"><span id="entity-avatar-preview">' + avatar(ctx, Object.assign({}, profile, { name: originalName || '团' })) +
        '</span><button type="button" id="choose-avatar" class="outline">选择头像</button><button type="button" id="clear-avatar" class="text">移除头像</button></div>' +
        ctx.field(originalName ? '团体名称（修改将一键同步全部成员与活动记录）' : '团体名称', 'group-rename-input', originalName || '', 'text', 'maxlength="300" autocomplete="off"') +
        ctx.field('归属事务所，多个用逗号分隔', 'group-organizers', (profile.organizers || []).join('，'), 'text', 'autocomplete="off"') +
        ctx.historyPicker('group-organizer-history') +
        ctx.textArea('备注', 'group-note', profile.note || '') +
        '<div id="form-error" class="error"></div>' +
        '<button type="button" id="confirm-group-save" class="primary" style="width:100%">' + (originalName ? '保存并同步记录' : '保存团体') + '</button>' +
        '<button type="button" id="group-edit-back" class="outline" style="width:100%;margin-top:8px">返回</button>',
      () => (groupDirtyGuard ? groupDirtyGuard() : false)
    );

    setupAvatarPicker(ctx, token, '#confirm-group-save', '#entity-avatar-preview', Object.assign({}, profile, { name: originalName || '团' }), data => {
      pendingAvatar = data;
    });
    ctx.bindHistory('group-organizer-history', 'group-organizers', () => ctx.C.rankedOrganizers(ctx.state).map(row => row.name), (selected, previous) => {
      document.querySelector('#group-organizers').value = ctx.C.names([].concat(ctx.C.names(previous), [selected])).join('，');
    });
    groupDirtyGuard = ctx.dirtyTracker
      ? ctx.dirtyTracker(() => ({
          name: document.querySelector('#group-rename-input') ? document.querySelector('#group-rename-input').value : '',
          orgs: document.querySelector('#group-organizers') ? document.querySelector('#group-organizers').value : '',
          note: document.querySelector('#group-note') ? document.querySelector('#group-note').value : '',
          avatar: pendingAvatar || '',
        }))
      : null;
    ctx.on('#group-edit-back', 'click', () => {
      if (ctx.hasPrevModal && ctx.hasPrevModal()) ctx.popModal(true);
      else if (onBack) onBack(ctx);
      else if (originalName) showGroup(ctx, originalName);
      else manageGroups(ctx);
    });
    ctx.on('#confirm-group-save', 'click', () => {
      const nextName = ctx.read('group-rename-input');
      if (!nextName) throw new Error('请填写团体名称');
      if (!originalName && ctx.C.groupCatalog(ctx.state).includes(nextName)) throw new Error('该团体已存在');
      const runSave = () => {
        const saved = ctx.C.saveGroupProfile(ctx.state, originalName || '', {
          name: nextName,
          avatar: pendingAvatar,
          organizers: ctx.C.names(ctx.read('group-organizers')),
          note: ctx.read('group-note'),
        });
        ctx.persist(saved.state);
        ctx.rerender();
        ctx.notify(saved.updated ? '已保存「' + saved.name + '」，同步更新 ' + saved.updated + ' 处关联记录' : '已保存团体「' + saved.name + '」');
        const nextCtx = refreshCtx(ctx, saved.state);
        if (originalName) showGroup(nextCtx, saved.name);
        else manageGroups(nextCtx);
      };
      if (originalName && nextName !== originalName && ctx.C.groupCatalog(ctx.state).includes(nextName)) {
        confirmAction(ctx, {
          title: '合并团体',
          message: '团体「' + nextName + '」已存在，是否将「' + originalName + '」及全部关联记录合并到该团体？',
          okText: '确认合并',
        }, runSave);
        return;
      }
      runSave();
    });
  }

  function manageGroups(ctx, restoredState) {
    const init = restoredState || {};
    let query = init.query || '';
    let limit = Number(init.limit) > 0 ? Number(init.limit) : 30;
    const { groupSpend } = buildEntitySortMaps(ctx);
    const memberCounts = new Map();
    for (const member of ctx.C.memberCatalog(ctx.state)) {
      for (const groupName of member.groups || []) memberCounts.set(groupName, (memberCounts.get(groupName) || 0) + 1);
    }

    ctx.modal(
      '团体管理',
      '<div class="row"><input id="group-manage-query" autocomplete="off" placeholder="搜索团体名称或拼音" value="' + ctx.esc(query) + '">' +
        '<button id="group-manage-create" class="primary compact">＋ 新建</button></div>' +
        '<p class="subtle">按互动次数与花费排序，支持设置头像、归属事务所与备注。</p>' +
        '<div id="managed-groups"></div>',
      false,
      { key: 'mgr:groups', snapshot: () => ({ query, limit }), restore: saved => manageGroups(ctx.fresh ? ctx.fresh() : ctx, saved) }
    );

    function renderList() {
      const catalog = ctx.C.groupCatalog(ctx.state)
        .filter(name => ctx.C.search({ name }, query, root.IdolPinyin))
        .sort((a, b) => {
          const spendA = groupSpend.get(a) || { count: 0, cost: 0 };
          const spendB = groupSpend.get(b) || { count: 0, cost: 0 };
          const memberA = memberCounts.get(a) || 0;
          const memberB = memberCounts.get(b) || 0;
          return spendB.count - spendA.count || spendB.cost - spendA.cost || memberB - memberA || a.localeCompare(b, 'zh');
        });
      document.querySelector('#managed-groups').innerHTML =
        catalog.slice(0, limit).map((name, index) => {
          const groupProf = ctx.C.groupProfile(ctx.state, name);
          const members = memberCounts.get(name) || 0;
          const spend = groupSpend.get(name) || { count: 0, cost: 0 };
          const meta = [
            (groupProf.organizers || []).length ? '所属：' + groupProf.organizers.join(' / ') : '',
            spend.count ? spend.count + ' 次 · ' + ctx.money(spend.cost) : '',
            members ? members + ' 位成员' : '',
          ].filter(Boolean).join(' · ') || '暂未关联成员或事务所';
          return '<button class="profile-row" data-manage-group="' + index + '">' + avatar(ctx, groupProf) +
            '<span><strong>' + ctx.esc(name) + '</strong><small>' + ctx.esc(meta) + '</small></span><span>详情 ›</span></button>';
        }).join('') +
        (catalog.length ? '' : ctx.empty('暂无匹配的团体，可点击右上角新建')) +
        (catalog.length > limit ? '<button id="group-manage-more" class="outline" style="width:100%">再显示 30 个</button>' : '');
      ctx.allOn('[data-manage-group]', 'click', button => {
        const picked = catalog[Number(button.dataset.manageGroup)];
        if (picked) showGroup(ctx, picked, 'activity');
      });
      ctx.on('#group-manage-more', 'click', () => {
        limit += 30;
        renderList();
      });
    }

    ctx.on('#group-manage-create', 'click', () => editGroup(ctx, '', currentCtx => manageGroups(currentCtx)));
    bindSearchInput(ctx, '#group-manage-query', value => {
      query = value;
      limit = 30;
      renderList();
    }, true);
    renderList();
  }

  function mergeDialog(ctx, sourceId) {
    const source = profileFor(ctx, sourceId);
    const ranked = ctx.C.rankedMembers
      ? ctx.C.rankedMembers(ctx.state).filter(row => row.id !== sourceId)
      : ctx.C.memberCatalog(ctx.state).filter(profile => profile.id !== sourceId).map(profile => ({
          id: profile.id,
          label: ctx.C.memberLabel(profile, ctx.state),
        }));
    const targetItems = ranked.map(row => ({
      value: row.id,
      label: row.label,
      search: row.profile ? [row.profile.name, ...(row.profile.aliases || []), ...(row.profile.groups || [])].join(' ') : row.label,
    }));
    const fieldHtml = ctx.searchableSelect
      ? ctx.searchableSelect('保留的成员档案', 'merge-member-target', targetItems, targetItems[0] && targetItems[0].value, '搜索目标成员姓名、曾用名或拼音')
      : ctx.select('保留的成员档案', 'merge-member-target', Object.fromEntries(targetItems.map(item => [item.value, item.label])), targetItems[0] && targetItems[0].value);
    ctx.modal(
      '合并成员档案',
      '<p class="notice">将 ' + ctx.esc(source.name) + ' 的历史互动和团体资料并入所选档案，同一条合影的重复身份会合并。消费金额与照片数量保留。</p>' +
        fieldHtml +
        '<div id="form-error" class="error"></div><button id="confirm-member-merge" class="primary" style="width:100%">确认合并</button>'
    );
    if (ctx.bindSearchableSelect) ctx.bindSearchableSelect('merge-member-target', targetItems);
    ctx.on('#confirm-member-merge', 'click', () => {
      if (!targetItems.length) throw new Error('请先创建另一份成员档案');
      confirmAction(ctx, {
        title: '合并成员档案',
        message: '确认合并这两份成员档案？保存前会保留上一份状态。',
        okText: '确认合并',
      }, () => {
        ctx.persist(ctx.C.mergeMember(ctx.state, sourceId, ctx.read('merge-member-target')));
        ctx.closeModal(true);
        ctx.rerender();
        ctx.notify('档案与全部历史记录已合并');
      });
    });
  }

  function showGroup(ctx, name, dateBasis, restoredState) {
    const profile = ctx.C.groupProfile(ctx.state, name);
    const rangedRecords = ctx.C.filterRecords(ctx.state.records, { start: ctx.range.start, end: ctx.range.end });
    const events = rangedRecords.filter(event => ctx.C.names(event.performing_groups).includes(name));
    const hostedEvents = rangedRecords.filter(event => ctx.C.eventOrganizers(event).includes(name));
    const orgHtml = (profile.organizers || []).length
      ? '<div class="chips" style="margin:6px 0 0">' +
        (profile.organizers || []).map((org, idx) => '<button type="button" data-group-organizer="' + idx + '">' + ctx.esc(org) + ' ›</button>').join('') +
        '</div>'
      : '<p>暂未关联事务所</p>';
    const heading = '<div class="profile-heading">' + avatar(ctx, profile) + '<div><h2>' + ctx.esc(name) + '</h2>' + orgHtml + '</div></div>' +
      '<div class="actions member-actions"><button id="edit-group-profile" class="outline">编辑团体资料</button></div>' +
      (profile.note ? '<p class="notice" style="margin-bottom:12px">' + ctx.esc(profile.note) + '</p>' : '');
    const renderEventFolder = (title, list) => list.length
      ? '<details class="group-performances"><summary>' + title + ' ' + list.length + ' 场</summary>' +
        list.map(event => {
          const badge = mediaBadgeButton(ctx, event.attachments, event.id, -1);
          return '<div class="interaction-card interaction-card-shell" data-interaction-event="' + ctx.esc(event.id) + '" role="button" tabindex="0">' +
            '<div class="interaction-card-lower compact"><div class="interaction-card-body"><strong>' + ctx.esc(event.date + ' · ' + event.event_name) + '</strong></div>' + badge + '</div></div>';
        }).join('') + '</details>'
      : '';
    const lineup = renderEventFolder('参演活动', events) + renderEventFolder('主办活动', hostedEvents);

    const summary = ctx.C.groupSummary(ctx.state, name, { start: ctx.range.start, end: ctx.range.end, dateBasis });
    const distRows = [];
    for (const member of summary.members) {
      const memberProfile = ctx.C.resolveMember(ctx.state, member.id);
      const parts = [];
      if (member.chekiCount) parts.push('拍立得 ' + member.chekiCount + ' 张');
      if (member.phoneCount) parts.push('手机合影 ' + member.phoneCount + ' 张');
      if (member.specialDrinkCount) parts.push('特调 ' + member.specialDrinkCount + ' 杯');
      if (member.merchCount) parts.push('周边 ' + member.merchCount + ' 件');
      if (!parts.length && member.count) parts.push(member.count + ' 次');
      distRows.push(
        '<button type="button" class="member-dist-row" data-dist-member="' + ctx.esc(member.id) + '">' +
        '<span class="member-dist-left">' + avatar(ctx, memberProfile, 'sm') + '<strong>' + ctx.esc(ctx.C.memberLabel(memberProfile, ctx.state)) + '</strong></span>' +
        '<span class="member-dist-right"><strong>' + ctx.money(member.cost) + ' ›</strong><small>' + ctx.esc(parts.join(' · ')) + '</small></span>' +
        '</button>'
      );
    }

    const staticGroupBuckets = [
      ['groupCheki', '团体特典', '拍立得 ', ' 张'],
      ['groupPhone', '团体手机合影', '手机合影 ', ' 张'],
      ['groupSpecialDrink', '团体特调', '特调 ', ' 杯'],
      ['groupMerch', '团体周边', '周边 ', ' 件'],
    ];
    for (const [key, label, prefix, unit] of staticGroupBuckets) {
      const bucket = summary[key];
      if (bucket && bucket.count > 0) {
        distRows.push(
          '<div class="member-dist-row static">' +
          '<span class="member-dist-left">' + avatar(ctx, profile, 'sm') + '<strong>' + label + '</strong></span>' +
          '<span class="member-dist-right"><strong>' + ctx.money(bucket.cost) + '</strong><small>' + prefix + bucket.count + unit + '</small></span>' +
          '</div>'
        );
      }
    }

    const distribution = '<div class="card">' + ctx.detailLine('总花费', ctx.money(summary.shared)) + '</div>' +
      '<details class="member-details"><summary>成员互动分布</summary>' +
      (distRows.length ? '<div class="member-dist-list">' + distRows.join('') + '</div>' : '<p class="subtle">本时段暂无互动分布</p>') +
      '</details>';

    renderHistoryModal(ctx, name + ' · 团体', {
      group: name,
      dateBasis,
      hideCost: true,
      includeExtras: true,
      initialState: restoredState,
      navMeta: {
        key: 'group:' + name,
        restore: saved => showGroup(ctx.fresh ? Object.assign({}, ctx.fresh(), { range: ctx.range }) : ctx, name, dateBasis, saved),
      },
      onPaint: () => {
        ctx.on('#edit-group-profile', 'click', () => editGroup(ctx, name, currentCtx => showGroup(currentCtx, name, dateBasis)));
        ctx.allOn('[data-group-organizer]', 'click', btn => {
          const org = (profile.organizers || [])[Number(btn.dataset.groupOrganizer)];
          if (org) showOrganizer(ctx, org);
        });
        ctx.allOn('[data-dist-member]', 'click', btn => {
          if (btn.dataset.distMember) showMember(ctx, btn.dataset.distMember, dateBasis);
        });
      },
    }, heading + lineup + distribution + '<p class="subtle">同一条互动在本团体中只计一次，跨团合影可同时出现在多个团体中。</p>');
  }

  function editProfile(ctx, originalName, fromManager) {
    const profile = ctx.C.clone(profileFor(ctx, originalName));
    if (!originalName) profile.id = ctx.uid();
    let pendingAvatar = profile.avatar;
    const defaultFirstMet = (ctx.C.memberSummary(ctx.state, profile.id, {}).first || '').slice(0, 10);
    let clearedFirstMet = false;
    const token = nextPickerToken(ctx);
    const palette = [
      ['红色', '#FF3B30'], ['水色', '#7EDFFF'], ['蓝色', '#2563EB'], ['黄色', '#FFD93D'],
      ['淡粉色', '#FFCCE0'], ['玫粉色', '#E83E8C'], ['紫色', '#9B5DE5'], ['橙色', '#FF9500'],
      ['绿色', '#34C759'], ['白色', '#FFFFFF'], ['黑色', '#111111'],
    ];
    const rgb = [1, 3, 5].map(index => parseInt(profile.color.slice(index, index + 2), 16));
    let accounts = ctx.C.clone(profile.social_accounts || []);
    let profileDirtyGuard = null;

    ctx.modal(
      originalName ? '编辑成员资料' : '新建成员',
      ctx.field('成员姓名', 'profile-name', profile.name, 'text', 'maxlength="300" autocomplete="off"') +
        ctx.field('曾用名，多个用逗号分隔', 'profile-aliases', (profile.aliases || []).join('，'), 'text', 'autocomplete="off"') +
        ctx.select('档案状态', 'profile-archived', { active: '正常显示', archived: '归档' }, profile.archived ? 'archived' : 'active') +
        '<div class="avatar-picker-row"><span id="profile-avatar-preview">' + avatar(ctx, profile) +
        '</span><button id="choose-avatar" class="outline">选择头像</button><button id="clear-avatar" class="text">移除头像</button></div>' +
        ctx.field('初次见面日期', 'profile-first-met', profile.first_met || defaultFirstMet || '', 'date') +
        (defaultFirstMet
          ? '<div class="row" style="margin:-8px 0 8px"><small class="muted">默认使用历史首次互动日期 ' + defaultFirstMet + '</small><button type="button" id="reset-first-met" class="text">恢复默认</button></div>'
          : '<p class="subtle" style="margin:-8px 0 8px">未填写时默认采用最早一次互动的日期。</p>') +
        '<h3>应援色</h3><input id="profile-color" type="hidden" value="' + ctx.esc(profile.color) + '">' +
        '<div class="color-palette">' +
        palette.map(([label, color]) => '<button type="button" data-cheer-color="' + color + '" aria-label="' + label + '"><i style="background:' + color + '"></i><span>' + label + '</span></button>').join('') +
        '</div>' +
        '<div class="rgb-fields">' +
        ['R', 'G', 'B'].map((label, index) => ctx.field(label, 'profile-' + label.toLowerCase(), rgb[index], 'number', 'min="0" max="255" inputmode="numeric"')).join('') +
        '</div><div class="color-result"><i id="profile-color-preview" style="background:' + profile.color + '"></i><span id="profile-color-code">' + profile.color + '</span></div>' +
        ctx.field('归属团体，多个用逗号分隔', 'profile-groups', profile.groups.join('，'), 'text', 'autocomplete="off"') +
        ctx.historyPicker('profile-group-history') +
        '<div class="section-title row"><h3>社媒账号</h3><button id="add-social" class="outline compact">＋ 添加社媒</button></div>' +
        '<div class="chips social-quick-chips">' +
        ['微博', '抖音', '小红书', 'B站', 'X'].map(name => '<button type="button" data-quick-social="' + name + '">＋ ' + name + '</button>').join('') +
        '</div><div id="social-accounts"></div>' +
        ctx.textArea('备注', 'profile-note', profile.note || '') +
        '<div id="form-error" class="error"></div><button id="save-profile" class="primary" style="width:100%">保存成员资料</button>' +
        (originalName ? '<button id="merge-profile" class="outline" style="width:100%;margin-top:8px">合并到其它成员</button>' : ''),
      () => (profileDirtyGuard ? profileDirtyGuard() : false)
    );

    ctx.on('#reset-first-met', 'click', () => {
      clearedFirstMet = true;
      const input = document.querySelector('#profile-first-met');
      if (input) input.value = defaultFirstMet || '';
      ctx.notify('保存后恢复默认初次互动日期');
    });
    ctx.on('#profile-first-met', 'input', () => { clearedFirstMet = false; });
    ctx.on('#profile-first-met', 'change', () => { clearedFirstMet = false; });
    ctx.on('#merge-profile', 'click', () => mergeDialog(ctx, profile.id));
    ctx.bindHistory('profile-group-history', 'profile-groups', () => ctx.C.rankedGroups(ctx.state).map(row => row.name), (selected, previous) => {
      document.querySelector('#profile-groups').value = ctx.C.names([].concat(ctx.C.names(previous), [selected])).join('，');
    });

    function readRgbHexColor() {
      const channels = ['r', 'g', 'b'].map(channel => ctx.read('profile-' + channel));
      if (channels.some(channel => !/^\d{1,3}$/.test(channel) || Number(channel) > 255)) {
        throw new Error('RGB 各通道须为 0 至 255 的整数');
      }
      return '#' + channels.map(channel => Number(channel).toString(16).padStart(2, '0')).join('').toUpperCase();
    }

    function updateColorPreview() {
      const color = readRgbHexColor();
      document.querySelector('#profile-color').value = color;
      document.querySelector('#profile-color-preview').style.backgroundColor = color;
      document.querySelector('#profile-color-code').textContent = color;
      document.querySelectorAll('[data-cheer-color]').forEach(button => {
        button.classList.toggle('active', button.dataset.cheerColor.toUpperCase() === color);
      });
    }

    ctx.allOn('[data-cheer-color]', 'click', button => {
      [1, 3, 5].forEach((offset, idx) => {
        document.querySelector('#profile-' + ['r', 'g', 'b'][idx]).value = parseInt(button.dataset.cheerColor.slice(offset, offset + 2), 16);
      });
      updateColorPreview();
    });
    for (const channel of ['r', 'g', 'b']) {
      ctx.on('#profile-' + channel, 'input', () => { try { updateColorPreview(); } catch (_) {} });
    }
    updateColorPreview();

    function collectAccounts() {
      return accounts.map((_, index) => ({
        platform: ctx.read('social-platform-' + index),
        account: ctx.read('social-account-' + index),
      }));
    }

    function renderAccounts() {
      document.querySelector('#social-accounts').innerHTML = accounts.map((account, index) =>
        '<div class="social-account-row">' +
        ctx.field('平台名称', 'social-platform-' + index, account.platform, 'text', 'maxlength="80"') +
        ctx.field('账号或主页地址', 'social-account-' + index, account.account, 'text', 'maxlength="2000"') +
        '<button type="button" class="text danger" data-remove-social="' + index + '">删除</button></div>'
      ).join('');
      ctx.allOn('[data-remove-social]', 'click', button => {
        accounts = collectAccounts();
        accounts.splice(Number(button.dataset.removeSocial), 1);
        renderAccounts();
      });
    }

    ctx.on('#add-social', 'click', () => {
      accounts = collectAccounts();
      if (accounts.length >= 32) throw new Error('最多添加 32 条社媒账号');
      accounts.push({ platform: '', account: '' });
      renderAccounts();
    });
    ctx.allOn('[data-quick-social]', 'click', button => {
      accounts = collectAccounts();
      if (accounts.length >= 32) throw new Error('最多添加 32 条社媒账号');
      accounts.push({ platform: button.dataset.quickSocial, account: '' });
      renderAccounts();
    });
    renderAccounts();
    setupAvatarPicker(ctx, token, '#save-profile', '#profile-avatar-preview', profile, data => { pendingAvatar = data; });
    profileDirtyGuard = ctx.dirtyTracker
      ? ctx.dirtyTracker(() => ({
          name: document.querySelector('#profile-name') ? document.querySelector('#profile-name').value : '',
          aliases: document.querySelector('#profile-aliases') ? document.querySelector('#profile-aliases').value : '',
          archived: document.querySelector('#profile-archived') ? document.querySelector('#profile-archived').value : '',
          avatar: pendingAvatar || '',
          firstMet: document.querySelector('#profile-first-met') ? document.querySelector('#profile-first-met').value : '',
          color: document.querySelector('#profile-color') ? document.querySelector('#profile-color').value : '',
          groups: document.querySelector('#profile-groups') ? document.querySelector('#profile-groups').value : '',
          accounts: collectAccounts(),
          note: document.querySelector('#profile-note') ? document.querySelector('#profile-note').value : '',
        }))
      : null;

    ctx.on('#save-profile', 'click', () => {
      const next = ctx.C.clone(ctx.state);
      const name = ctx.read('profile-name');
      if (!name) throw new Error('请填写成员姓名');
      const rawFirstMet = ctx.read('profile-first-met');
      let savedFirstMet = '';
      if (rawFirstMet) {
        const validFirst = ctx.C.validDate(rawFirstMet);
        savedFirstMet = (clearedFirstMet || (!profile.first_met && validFirst === defaultFirstMet)) ? '' : validFirst;
      }
      if (originalName) ctx.C.renameMember(next, profile.id, name);
      const updated = Object.assign({}, profile, {
        id: profile.id,
        name,
        aliases: ctx.C.names([...ctx.C.names(ctx.read('profile-aliases')), ...(originalName && profile.name !== name ? [profile.name] : [])]).filter(alias => alias !== name),
        archived: ctx.read('profile-archived') === 'archived',
        avatar: pendingAvatar,
        first_met: savedFirstMet,
        color: readRgbHexColor(),
        groups: ctx.C.names(ctx.read('profile-groups')),
        social_accounts: collectAccounts().filter(account => account.platform || account.account),
        note: ctx.read('profile-note'),
      });
      const index = next.members.findIndex(member => member.id === profile.id);
      if (index < 0) next.members.push(updated);
      else next.members[index] = updated;
      ctx.persist(next);
      if (originalName && peopleViewState.member === originalName) peopleViewState.member = profile.id;
      ctx.closeModal(true);
      ctx.rerender();
      ctx.notify('成员资料已保存');
      if (fromManager) manageMembers(refreshCtx(ctx, next));
    });
  }

  root.onNativeAvatar = (token, data) => {
    if (activeAvatarReceiver && activeAvatarReceiver.token === token) activeAvatarReceiver.receive(data);
  };

  root.IdolPeople = {
    render,
    bind,
    manageMembers,
    manageOrganizers,
    manageGroups,
    showOrganizer,
    avatar,
    profileFor,
    showMember,
    showGroup,
    mediaBadge: mediaBadgeButton,
    navigation,
    setSection: section => { peopleViewState.section = section; },
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
