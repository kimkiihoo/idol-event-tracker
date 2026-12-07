(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.IdolCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const FORMAT = 'idol-tracker-backup';
  const SCHEMA_VERSION = 7;
  const APP_VERSION = '1.4.1';
  const MAX_MONEY = 99999999999999;

  const IMAGE_FIELDS = new Set([
    'image', 'image_name', 'photo', 'photo_name', 'images', 'photos',
    'image_files', 'image_data', 'photo_data', 'image_url', 'photo_url',
    'image_path', 'photo_path',
  ]);
  const UNSAFE_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
  const UNSET_TICKET_TYPES = new Set(['未设票种', '未设置', '未指定']);
  const DEFAULT_BENEFIT_LABELS = {
    cheki: '普通切',
    signed: '签名切',
    unsigned: '无签切',
    online: '电切',
    theme: '主题切',
    homework: '宿题/主题',
    other: '其它特典',
  };

  const AVATAR_DATA_URL_PATTERN = /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/;
  const INLINE_IMAGE_DATA_URL_PATTERN = /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/;
  const VIDEO_DATA_URL_PATTERN = /^data:video\/(?:mp4|webm|quicktime|x-matroska|3gpp);base64,[A-Za-z0-9+/]+={0,2}$/;
  const LOCAL_MEDIA_URL_PATTERN = /^https:\/\/idol\.local\/photos\/[0-9a-f]{64}\.(?:jpg|png|webp|mp4|webm|mov|mkv|3gp|m4v)$/;
  const NON_PHYSICAL_LOCATION_PATTERN = /^(?:[-—–_/\\|·.]+|线上(?:购买|[\/／、]邮寄)?|在线|网购|网络|邮寄|未统计|未记录|未填写|未指定(?:[\/／、]线上)?|未知(?:城市|场地)?|未知地点|未设置|未填|未标注|不详|待补充|未(?:指定|统计|记录|填写)(?:城市|场地|地点)|无|暂无|n\/?a|null|undefined)$/;
  const VIDEO_ATTACHMENT_EXT_PATTERN = /\.(?:mp4|webm|mov|mkv|3gp|m4v)(?:$|\?)/i;

  const memberIndexCache = new WeakMap();
  const entityIndexCache = new WeakMap();
  const pinyinExpansionCache = new WeakMap();

  function invalidateStateCaches(state) {
    if (state && typeof state === 'object') {
      memberIndexCache.delete(state);
      entityIndexCache.delete(state);
    }
  }

  const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
  const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const throwValidationError = message => { throw new Error(message); };

  function toSafeInteger(value) {
    if (!Number.isSafeInteger(value)) throwValidationError('统计金额或数量超出安全范围');
    return value;
  }

  // 将整数分金额按参与方平均分摊，余数分按序分配给前几位以保证总和精确相等
  function shareCents(totalCents, index, participantCount) {
    return Math.floor(totalCents / participantCount) + (index < totalCents % participantCount ? 1 : 0);
  }

  function createDefaultMemberProfile(id, name) {
    return {
      id,
      name,
      aliases: [],
      archived: false,
      groups: [],
      color: '#FFFFFF',
      avatar: '',
      first_met: '',
      social_accounts: [],
      note: '',
    };
  }

  function clone(value, depth, omitImages) {
    depth = depth || 0;
    if (depth > 80) throwValidationError('数据嵌套过深');
    const isDataImage = item => typeof item === 'string' && /^\s*data:image\//i.test(item);
    if (Array.isArray(value)) {
      return value
        .filter(item => !omitImages || !isDataImage(item))
        .map(item => clone(item, depth + 1, omitImages));
    }
    if (isPlainObject(value)) {
      const copy = {};
      for (const key of Object.keys(value)) {
        if (omitImages && ((depth === 0 && key === 'members') || key === 'attachments' || key === 'group_profiles' || key === 'organizer_profiles')) {
          copy[key] = clone(value[key], depth + 1, false);
          continue;
        }
        if (omitImages && (IMAGE_FIELDS.has(key.toLowerCase()) || isDataImage(value[key]))) continue;
        if (UNSAFE_OBJECT_KEYS.has(key)) throwValidationError('备份包含不安全的字段名称');
        copy[key] = clone(value[key], depth + 1, omitImages);
      }
      return copy;
    }
    if (typeof value === 'number' && !Number.isFinite(value)) throwValidationError('数据包含无效数值');
    if (value === undefined || typeof value === 'function' || typeof value === 'symbol') throwValidationError('数据包含非 JSON 值');
    return value;
  }

  function cents(value) {
    if (!['string', 'number'].includes(typeof value)) throwValidationError('金额须为非负数，最多两位小数');
    const text = String(value).normalize('NFKC').trim().replace(/^[¥￥]\s*/, '');
    if (!/^(?:\d+(?:\.\d{0,2})?|\.\d{1,2})$/.test(text)) throwValidationError('金额须为非负数，最多两位小数');
    const parts = text.split('.');
    const result = Number(parts[0] || 0) * 100 + Number((parts[1] || '').padEnd(2, '0'));
    if (!Number.isSafeInteger(result) || result > MAX_MONEY) throwValidationError('金额过大');
    return result;
  }

  function amount(value) {
    return toSafeInteger(value) / 100;
  }

  function money(value) {
    toSafeInteger(value);
    const sign = value < 0 ? '-' : '';
    const abs = Math.abs(value);
    return sign + Math.floor(abs / 100) + '.' + String(abs % 100).padStart(2, '0');
  }

  function quantity(value) {
    const text = String(value).normalize('NFKC').trim();
    const parsed = Number(text);
    if (!/^\d+$/.test(text) || parsed <= 0 || !Number.isSafeInteger(parsed)) throwValidationError('数量必须为正整数');
    return parsed;
  }

  function validDate(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throwValidationError('活动日期格式须为 YYYY-MM-DD');
    const [year, month, day] = value.split('-').map(Number);
    const isLeap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    const daysInMonth = [31, isLeap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    if (year < 1 || month < 1 || month > 12 || day < 1 || day > daysInMonth[month - 1]) throwValidationError('活动日期无效');
    return value;
  }

  function serializeCanonical(value) {
    if (Array.isArray(value)) return '[' + value.map(serializeCanonical).join(',') + ']';
    if (isPlainObject(value)) {
      return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + serializeCanonical(value[key])).join(',') + '}';
    }
    return JSON.stringify(value);
  }

  function computeHash(value) {
    const text = typeof value === 'string' ? value : serializeCanonical(value);
    let h1 = 2166136261;
    let h2 = 2246822507;
    for (let i = 0; i < text.length; i++) {
      h1 = Math.imul(h1 ^ text.charCodeAt(i), 16777619);
      h2 = Math.imul(h2 ^ text.charCodeAt(i), 3266489909);
    }
    return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
  }

  function kind(item) {
    if (item.type === 'phone') return 'phone';
    if (item.type === 'merch') return 'merch';
    if (item.type === 'special_drink') return 'special_drink';
    if (item.type === 'group' || item.cheki_type === 'group') return 'group';
    return item.cheki_type === 'multi' ? 'multi' : 'individual';
  }

  function isProductItem(item) {
    const itemKind = kind(item);
    return itemKind === 'merch' || itemKind === 'special_drink';
  }

  function isGroupItem(item) {
    return kind(item) === 'group' || (kind(item) === 'phone' && (item.cheki_type === 'group' || (!item.member && !item.member_id && !!item.group_name)));
  }

  function isPhone(item, event) {
    return kind(item) === 'phone' || (!isProductItem(item) && form(item, event && event.event_type, event) === 'phone');
  }

  function names(value) {
    const source = Array.isArray(value) ? value : String(value || '').split(/[,，、;；\n]/);
    return Array.from(new Set(source.map(name => String(name).trim()).filter(Boolean)));
  }

  function replaceNameInList(list, oldName, newName) {
    return names(list.map(name => (name === oldName ? newName : name)));
  }

  function participants(item) {
    if (kind(item) === 'multi') return Array.isArray(item.member_ids) ? item.members.map(String) : names(item.members);
    return (kind(item) === 'individual' || (kind(item) === 'phone' && !isGroupItem(item)))
      ? [String(item.member || '未知成员')]
      : [];
  }

  function itemName(item) {
    if (kind(item) === 'multi') return participants(item).join(' / ');
    if (kind(item) === 'special_drink') return String(item.item_name || '特调');
    if (isGroupItem(item)) return String(item.group_name || item.member || '未命名');
    return String(item.member || item.group_name || item.item_name || '未命名');
  }

  function linkedMemberIds(item, state) {
    if (isProductItem(item)) {
      return Array.isArray(item.merch_member_ids) && item.merch_member_ids.length
        ? item.merch_member_ids.slice()
        : names(item.merch_members).map(name => resolveMember(state, name).id);
    }
    return participantIds(item);
  }

  function itemGroups(item, state, event) {
    if (kind(item) === 'merch') return names(item.affiliated_groups || item.affiliated_group);
    if (kind(item) === 'special_drink') {
      const explicit = names(item.affiliated_groups || item.affiliated_group);
      if (explicit.length) return explicit;
      const inferred = [];
      for (const memberId of linkedMemberIds(item, state)) {
        const profile = resolveMember(state, memberId);
        const role = findMemberRole(event && event.member_roles, profile);
        if (role && role.group) inferred.push(role.group);
        else if (profile.groups && profile.groups.length) inferred.push(profile.groups[0]);
      }
      return names(inferred);
    }
    return interactionGroups(item, state, event);
  }

  function validateAvatar(value, label) {
    const avatar = value == null ? '' : value;
    if (typeof avatar !== 'string' || avatar.length > 250000 || (avatar && !AVATAR_DATA_URL_PATTERN.test(avatar))) {
      throwValidationError((label || '头像') + '格式无效或超过大小限制');
    }
    return avatar;
  }

  function validateMembers(input) {
    if (input == null) return [];
    if (!Array.isArray(input)) throwValidationError('成员档案必须为列表');
    const seenIds = new Set();
    return input.map(profile => {
      if (!isPlainObject(profile) || typeof profile.name !== 'string' || !profile.name.trim()) throwValidationError('请填写成员姓名');
      const clean = clone(profile, 1, true);
      clean.avatar = validateAvatar(profile.avatar, '成员头像');
      clean.name = clean.name.trim();
      clean.id = clean.id || legacyMemberId(clean.name);
      if (typeof clean.id !== 'string' || clean.id.length > 300 || !clean.id || clean.name.length > 300 || seenIds.has(clean.id)) {
        throwValidationError('成员编号重复或姓名过长');
      }
      seenIds.add(clean.id);
      clean.aliases = names(clean.aliases);
      clean.archived = clean.archived === true;
      clean.groups = names(clean.groups);
      clean.color = clean.color || '#FFFFFF';
      if (!/^#[0-9a-fA-F]{6}$/.test(clean.color)) throwValidationError('应援色须为六位颜色值');
      if (clean.first_met == null || clean.first_met === '') {
        clean.first_met = '';
      } else {
        if (typeof clean.first_met !== 'string') throwValidationError('初次见面日期格式错误');
        clean.first_met = validDate(clean.first_met.trim());
      }
      for (const key of ['weibo', 'douyin', 'xiaohongshu', 'note']) {
        if (clean[key] == null) clean[key] = '';
        if (typeof clean[key] !== 'string' || clean[key].length > 2000) throwValidationError('成员资料字段格式错误');
      }
      if (!hasOwn(clean, 'social_accounts')) {
        clean.social_accounts = [['微博', clean.weibo], ['抖音', clean.douyin], ['小红书', clean.xiaohongshu]]
          .filter(row => row[1])
          .map(row => ({ platform: row[0], account: row[1] }));
      }
      if (!Array.isArray(clean.social_accounts) || clean.social_accounts.length > 32) {
        throwValidationError('社媒账号须为列表，最多 32 条');
      }
      clean.social_accounts = clean.social_accounts.map(account => {
        if (!isPlainObject(account) || typeof account.platform !== 'string' || typeof account.account !== 'string') {
          throwValidationError('社媒账号格式错误');
        }
        const platform = account.platform.trim();
        const value = account.account.trim();
        if (!platform || !value || platform.length > 80 || value.length > 2000) throwValidationError('请完整填写社媒平台和账号');
        return { platform, account: value };
      });
      delete clean.weibo;
      delete clean.douyin;
      delete clean.xiaohongshu;
      return clean;
    });
  }

  function legacyMemberId(name) {
    return 'person-' + computeHash(String(name));
  }

  function participantIds(item) {
    if (kind(item) === 'multi') return item.member_ids || participants(item).map(legacyMemberId);
    return (kind(item) === 'individual' || (kind(item) === 'phone' && !isGroupItem(item)))
      ? [item.member_id || legacyMemberId(participants(item)[0])]
      : [];
  }

  function buildMemberIndex(state) {
    if (state && typeof state === 'object' && memberIndexCache.has(state)) {
      return memberIndexCache.get(state);
    }
    const catalogMap = new Map(
      ((state && state.members) || []).map(profile => {
        const id = profile.id || legacyMemberId(profile.name);
        return [id, Object.assign({}, clone(profile), { id })];
      })
    );
    for (const event of (state && state.records) || []) {
      for (const item of event.interactions || []) {
        participants(item).forEach((name, index) => {
          const id = participantIds(item)[index];
          if (!catalogMap.has(id)) catalogMap.set(id, createDefaultMemberProfile(id, name));
        });
        if (isProductItem(item)) {
          const memberNames = names(item.merch_members);
          const memberIds = Array.isArray(item.merch_member_ids) ? item.merch_member_ids.map(String) : [];
          const length = Math.max(memberNames.length, memberIds.length);
          for (let index = 0; index < length; index++) {
            const name = String(memberNames[index] || memberIds[index] || '');
            const id = memberIds[index] || legacyMemberId(name);
            if (name && !catalogMap.has(id) && (memberIds[index] || !Array.from(catalogMap.values()).some(profile => profile.name === name))) {
              catalogMap.set(id, createDefaultMemberProfile(id, name));
            }
          }
        }
      }
    }
    const catalog = Array.from(catalogMap.values()).sort((a, b) => a.name.localeCompare(b.name, 'zh') || a.id.localeCompare(b.id));
    const byId = new Map();
    const byName = new Map();
    const byAlias = new Map();
    for (const profile of catalog) {
      byId.set(profile.id, profile);
      if (!byName.has(profile.name)) byName.set(profile.name, []);
      byName.get(profile.name).push(profile);
      for (const alias of profile.aliases || []) {
        if (!byAlias.has(alias)) byAlias.set(alias, []);
        byAlias.get(alias).push(profile);
      }
    }
    const labelById = new Map();
    const byLabel = new Map();
    for (const profile of catalog) {
      const sameName = byName.get(profile.name) || [];
      let label = profile.name;
      if (sameName.length >= 2) {
        let suffix = profile.id.slice(-6);
        const collides = sameName.some(other =>
          other.id !== profile.id &&
          (other.groups[0] || '') === (profile.groups[0] || '') &&
          other.id.slice(-6) === suffix
        );
        if (collides) suffix = profile.id;
        label = profile.name + '（' + (profile.groups[0] || '未设置团体') + ' · ' + suffix + '）';
      }
      labelById.set(profile.id, label);
      byLabel.set(label, profile);
    }
    const index = { catalog, byId, byName, byAlias, labelById, byLabel };
    if (state && typeof state === 'object') memberIndexCache.set(state, index);
    return index;
  }

  function memberCatalog(state) {
    return buildMemberIndex(state).catalog;
  }

  function memberLabel(profile, state) {
    const idx = buildMemberIndex(state);
    if (profile && idx.labelById.has(profile.id)) return idx.labelById.get(profile.id);
    const sameName = (profile && idx.byName.get(profile.name)) || [];
    if (sameName.length < 2) return profile.name;
    let suffix = profile.id.slice(-6);
    const collides = sameName.some(other =>
      other.id !== profile.id &&
      (other.groups[0] || '') === (profile.groups[0] || '') &&
      other.id.slice(-6) === suffix
    );
    if (collides) suffix = profile.id;
    return profile.name + '（' + (profile.groups[0] || '未设置团体') + ' · ' + suffix + '）';
  }

  function resolveMember(state, key) {
    const idx = buildMemberIndex(state);
    const byId = idx.byId.get(key);
    if (byId) return byId;
    const exact = idx.byName.get(key);
    if (exact) {
      if (exact.length > 1) throwValidationError('存在同名成员，请从历史列表选取具体档案');
      return exact[0];
    }
    const byLabel = idx.byLabel.get(key);
    if (byLabel) return byLabel;
    const byAlias = idx.byAlias.get(key);
    if (byAlias) {
      if (byAlias.length > 1) throwValidationError('曾用名对应多位成员，请选择具体档案');
      return byAlias[0];
    }
    return createDefaultMemberProfile(legacyMemberId(key), key);
  }

  function roleMatches(role, key) {
    return role.member_id ? role.member_id === key : role.member === key;
  }

  function findMemberRole(roles, profile) {
    return (roles || []).find(role => roleMatches(role, profile.id) || (!role.member_id && role.member === profile.name));
  }

  function memberGroups(state, key) {
    const profile = resolveMember(state, key);
    const groups = [...profile.groups];
    for (const event of state.records) {
      for (const item of event.interactions || []) {
        if (!participantIds(item).includes(profile.id)) continue;
        const itemRole = findMemberRole(item.participant_groups, profile);
        const eventRole = findMemberRole(event.member_roles, profile);
        if (itemRole && itemRole.group) groups.push(itemRole.group);
        else if (eventRole && eventRole.group) groups.push(eventRole.group);
        else groups.push(...names(item.affiliated_groups || item.affiliated_group));
      }
    }
    return names(groups);
  }

  function entityStateSig(state) {
    const cfg = (state && state.config) || {};
    return [
      ((state && state.records) || []).length,
      ((state && state.members) || []).length,
      (cfg.group_profiles || []).length,
      (cfg.organizers || []).length,
      (cfg.organizer_profiles || []).length,
    ].join(':');
  }

  function buildEntityIndex(state) {
    const sig = entityStateSig(state);
    if (state && typeof state === 'object' && entityIndexCache.has(state)) {
      const cached = entityIndexCache.get(state);
      if (cached.sig === sig) return cached;
    }
    const cfg = (state && state.config) || {};
    const groupList = [
      ...(cfg.group_profiles || []).map(profile => profile.name),
      ...((state && state.members) || []).flatMap(profile => profile.groups || []),
    ];
    for (const event of (state && state.records) || []) {
      groupList.push(...names(event.performing_groups), ...(event.member_roles || []).map(role => role.group));
      for (const item of event.interactions || []) {
        groupList.push(...names(item.affiliated_groups), ...names(item.affiliated_group), ...(item.participant_groups || []).map(role => role.group));
        if (isGroupItem(item)) groupList.push(String(item.group_name || '未知团体'));
      }
    }
    const groups = names(groupList).sort((a, b) => a.localeCompare(b, 'zh'));
    const groupSet = new Set(groups);

    const explicitList = [
      ...(Array.isArray(cfg.organizers) ? cfg.organizers : []),
      ...(cfg.organizer_profiles || []).map(profile => profile.name),
      ...(cfg.group_profiles || []).flatMap(profile => profile.organizers || []),
    ];
    const explicitOrgs = new Set(names(explicitList));
    const groupHostSet = new Set();
    for (const name of groupSet) {
      if (!explicitOrgs.has(name)) groupHostSet.add(name);
    }

    const recordedOrgs = ((state && state.records) || []).flatMap(event => [
      ...eventOrganizers(event).filter(name => explicitOrgs.has(name) || !groupSet.has(name)),
      ...(event.interactions || []).flatMap(item => names(item.merch_organizers)),
    ]);
    const organizers = names([...explicitOrgs, ...recordedOrgs]).sort((a, b) => a.localeCompare(b, 'zh'));

    const index = { sig, groups, groupSet, explicitOrgs, groupHostSet, organizers };
    if (state && typeof state === 'object') entityIndexCache.set(state, index);
    return index;
  }

  function groupCatalog(state) {
    return buildEntityIndex(state).groups;
  }

  function memberMetrics(state, options) {
    options = options || {};
    const metrics = new Map();
    const catalog = new Map(memberCatalog(state).map(profile => [profile.id, profile]));
    if (options.kind !== 'group') {
      for (const profile of catalog.values()) {
        metrics.set(profile.id, { id: profile.id, name: profile.name, count: 0, cost: 0, last_date: '' });
      }
    }
    for (const row of interactionRows(state, options)) {
      const isGroup = isGroupItem(row.item);
      if (isGroup !== (options.kind === 'group')) continue;
      const targets = isGroup ? [String(row.item.group_name || '未知团体')] : participantIds(row.item);
      const cost = itemTotal(row.item);
      const phone = isPhone(row.item, row.event);
      const itemCount = count(row.item);
      targets.forEach((id, index) => {
        const name = isGroup ? id : (catalog.get(id) || {}).name || participants(row.item)[index];
        if (!metrics.has(id)) metrics.set(id, { id, name, count: 0, cost: 0, last_date: '' });
        const target = metrics.get(id);
        if (phone) target.phone_count = (target.phone_count || 0) + itemCount;
        else target.count = toSafeInteger(target.count + itemCount);
        target.cost = toSafeInteger(target.cost + shareCents(cost, index, targets.length));
        if (options.breakdown && !phone) {
          if (!target.breakdown) target.breakdown = Object.create(null);
          const label = benefitLabel(row.item, state, row.event);
          Object.defineProperty(target.breakdown, label, {
            value: (target.breakdown[label] || 0) + itemCount,
            writable: true,
            enumerable: true,
            configurable: true,
          });
        }
        if (row.date > target.last_date) target.last_date = row.date;
      });
    }
    return Array.from(metrics.values()).sort((a, b) => {
      const latest = b.last_date.localeCompare(a.last_date);
      const primary = options.sort === 'latest' ? latest : options.sort === 'cost' ? b.cost - a.cost : b.count - a.count;
      return primary || latest || a.name.localeCompare(b.name, 'zh') || a.id.localeCompare(b.id);
    });
  }

  function normalizeMemberLinks(state, upgrading) {
    const byId = new Map(state.members.map(profile => [profile.id, profile]));
    const byName = new Map();
    const nameCounts = new Map();
    for (const profile of state.members) nameCounts.set(profile.name, (nameCounts.get(profile.name) || 0) + 1);
    for (const profile of state.members) {
      for (const name of [profile.name, ...profile.aliases]) {
        if (!byName.has(name)) byName.set(name, profile);
      }
    }

    function linkMember(name, id) {
      if (!id && (nameCounts.get(String(name)) || 0) > 1) {
        throwValidationError('同名成员的记录缺少成员编号，请先指定对应档案');
      }
      const profile = id ? byId.get(id) : byName.get(String(name));
      return {
        member: profile ? profile.name : String(name),
        member_id: id || (profile && profile.id) || legacyMemberId(name),
      };
    }

    for (const event of state.records) {
      event.member_roles = (event.member_roles || []).map(role => Object.assign({}, role, linkMember(role.member, role.member_id)));
      const declaredRoleIds = new Set(event.member_roles.map(role => role.member_id));

      for (const item of event.interactions) {
        const itemKind = kind(item);
        if (itemKind === 'individual' || (itemKind === 'phone' && !isGroupItem(item))) {
          const person = linkMember(participants(item)[0], item.member_id);
          item.member = person.member;
          item.member_id = person.member_id;
        } else if (itemKind === 'multi') {
          if (item.member_ids && (!Array.isArray(item.member_ids) || item.member_ids.length !== item.members.length)) {
            throwValidationError('多人特典成员编号与名单不匹配');
          }
          const links = participants(item).map((name, index) => linkMember(name, item.member_ids && item.member_ids[index]));
          item.members = links.map(role => role.member);
          item.member_ids = links.map(role => role.member_id);
          if (new Set(item.member_ids).size !== item.member_ids.length) throwValidationError('多人特典不能重复同一成员');
        } else if (isProductItem(item)) {
          if (item.merch_members != null || item.merch_member_ids != null) {
            const rawNames = names(item.merch_members);
            const rawIds = Array.isArray(item.merch_member_ids) ? item.merch_member_ids.map(String) : [];
            const entries = new Map();
            const totalLen = Math.max(rawNames.length, rawIds.length);
            for (let index = 0; index < totalLen; index++) {
              const resolved = linkMember(rawNames[index] || rawIds[index], rawIds[index]);
              entries.set(resolved.member_id, resolved.member);
            }
            item.merch_member_ids = Array.from(entries.keys());
            item.merch_members = Array.from(entries.values());
            if (item.merch_member_ids.some(id => typeof id !== 'string' || !id || id.length > 300)) {
              throwValidationError('成员编号无效');
            }
          }
          if (item.merch_organizers != null) item.merch_organizers = names(item.merch_organizers);
          if (itemKind === 'special_drink' && !(item.merch_member_ids && item.merch_member_ids.length) && !names(item.affiliated_groups || item.affiliated_group).length) {
            throwValidationError('特调需至少绑定一位成员或一个团体');
          }
        }

        if (participantIds(item).some(id => typeof id !== 'string' || !id || id.length > 300)) {
          throwValidationError('成员编号无效');
        }
        item.participant_groups = (item.participant_groups || []).map(role => Object.assign({}, role, linkMember(role.member, role.member_id)));
        participants(item).forEach((name, index) => {
          const id = participantIds(item)[index];
          const existing = item.participant_groups.find(role => role.member_id === id);
          const activityRole = event.member_roles.find(role => role.member_id === id);
          const profileGroups = (byId.get(id) || {}).groups || [];
          const legacyGroups = names(item.affiliated_groups || item.affiliated_group);
          const fallbackGroup = (declaredRoleIds.has(id) && activityRole && activityRole.group) ||
            (legacyGroups.length === 1 && legacyGroups[0]) ||
            (activityRole && activityRole.group) ||
            profileGroups[0] ||
            '';
          if (existing && activityRole && existing.group && existing.group !== activityRole.group) existing.override = true;
          if (!existing) {
            item.participant_groups.push({
              member: name,
              member_id: id,
              group: fallbackGroup,
              ...(activityRole && activityRole.group !== fallbackGroup ? { override: true } : {}),
            });
          } else if (upgrading && !existing.group) {
            existing.group = fallbackGroup;
          }
          if (!activityRole) {
            const lastRole = existing || item.participant_groups[item.participant_groups.length - 1];
            event.member_roles.push({ member: name, member_id: id, group: lastRole.group });
          } else if (upgrading && !activityRole.group) {
            activityRole.group = fallbackGroup;
          }
        });

        if (item.photo_size != null && !['', '3', '5', 'other'].includes(item.photo_size)) throwValidationError('拍立得尺寸无效');
        if (item.signature != null && !['', 'signed', 'unsigned'].includes(item.signature)) throwValidationError('签名属性无效');
      }

      for (const key of ['ticket_type', 'session']) {
        if (event[key] != null && (typeof event[key] !== 'string' || event[key].length > 100)) {
          throwValidationError('门票票种或场次格式无效');
        }
      }
      if (event.ticket_is_free != null && typeof event.ticket_is_free !== 'boolean') throwValidationError('免费票标记无效');
      if (event.ticket_quantity != null) {
        const qty = Number(event.ticket_quantity);
        if (!Number.isInteger(qty) || qty < 0 || qty > 1000000) throwValidationError('门票张数无效');
        event.ticket_quantity = qty;
      }
      const ticket = admission(event);
      if (!event.ticket_type || UNSET_TICKET_TYPES.has(event.ticket_type.trim())) {
        event.ticket_type = ticket.type;
        if (ticket.count) event.ticket_quantity = ticket.count;
      }
      event.ticket_is_free = ticket.free;
    }
  }

  function isPhysicalLocation(value) {
    const text = String(value || '').normalize('NFKC').trim().replace(/\s+/g, '').toLowerCase();
    if (!text || NON_PHYSICAL_LOCATION_PATTERN.test(text)) return false;
    const parts = text.split(/[\/\\、|]+/).filter(Boolean);
    return !(parts.length > 1 && parts.every(part => !isPhysicalLocation(part)));
  }

  function benefitTypes(state) {
    const customEntries = (state.config.benefit_types || []).map(type => ['custom:' + type.id, type.label]);
    return Object.assign({}, DEFAULT_BENEFIT_LABELS, Object.fromEntries(customEntries));
  }

  function isPhotoBenefit(item, state, event) {
    if (isProductItem(item) || isPhone(item, event)) return false;
    const format = form(item, event.event_type, event);
    return ['cheki', 'signed', 'unsigned', 'online', 'theme'].includes(format) ||
      (state.config.benefit_types || []).some(type => 'custom:' + type.id === format && type.counts_as_photo);
  }

  function benefitLabel(item, state, event) {
    const format = form(item, event.event_type, event);
    const typeName = format === 'phone' ? '手机合影' : (benefitTypes(state)[format] || item.benefit_label || '其它特典');
    return [
      typeName,
      item.photo_size ? (item.photo_size === 'other' ? '其它尺寸' : item.photo_size + '寸') : '',
      item.signature ? (item.signature === 'signed' ? '有签' : '无签') : '',
      item.is_theme && format !== 'theme' ? '主题' : '',
    ].filter(Boolean).join(' · ');
  }

  function validateEntityProfiles(input, withOrganizers, label) {
    if (!Array.isArray(input) || input.length > 2000) throwValidationError(label + '列表格式错误');
    const seenNames = new Set();
    return input.map(item => {
      if (!isPlainObject(item) || typeof item.name !== 'string') throwValidationError(label + '资料格式错误');
      const name = item.name.trim();
      if (!name || name.length > 300 || /[,，、;；\n]/.test(name) || seenNames.has(name)) {
        throwValidationError(label + '名称无效或重复');
      }
      seenNames.add(name);
      const avatar = validateAvatar(item.avatar, label + '头像');
      const note = item.note == null ? '' : item.note;
      if (typeof note !== 'string' || note.length > 2000) throwValidationError(label + '备注格式错误');
      const clean = { name, avatar, note };
      if (withOrganizers) {
        const organizers = names(item.organizers);
        if (organizers.some(org => org.length > 300)) throwValidationError('所属事务所名称过长');
        clean.organizers = organizers;
      }
      return clean;
    }).sort((a, b) => a.name.localeCompare(b.name, 'zh'));
  }

  function budgetForMonth(config, month) {
    if (config && isPlainObject(config.monthly_budgets) && month && hasOwn(config.monthly_budgets, month)) {
      return cents(config.monthly_budgets[month]);
    }
    return cents(config && config.monthly_budget != null ? config.monthly_budget : 0);
  }

  function validatePreferences(config) {
    if (config.benefit_types != null) {
      if (!Array.isArray(config.benefit_types) || config.benefit_types.length > 200) throwValidationError('自定义特典格式错误');
      const ids = new Set();
      for (const type of config.benefit_types) {
        if (!isPlainObject(type) || typeof type.id !== 'string' || !type.id || typeof type.label !== 'string' || !type.label.trim() || type.label.length > 100 || ids.has(type.id)) {
          throwValidationError('自定义特典名称或编号无效');
        }
        ids.add(type.id);
        type.label = type.label.trim();
        type.counts_as_photo = type.counts_as_photo === true;
      }
    }
    if (config.price_presets != null) {
      if (!Array.isArray(config.price_presets) || config.price_presets.length > 1000) throwValidationError('价格预设格式错误');
      const ids = new Set();
      for (const preset of config.price_presets) {
        if (!isPlainObject(preset) || typeof preset.id !== 'string' || !preset.id || ids.has(preset.id) ||
          !['all', 'member', 'group'].includes(preset.scope) || typeof preset.target !== 'string' ||
          typeof preset.format !== 'string' || typeof preset.name !== 'string' || !preset.name.trim()) {
          throwValidationError('价格预设内容无效');
        }
        ids.add(preset.id);
        preset.price = amount(cents(preset.price));
        if (preset.scope !== 'all' && !preset.target) throwValidationError('请选择预设对应的成员或团体');
      }
    }
    if (config.theme != null && !['system', 'light', 'dark'].includes(config.theme)) throwValidationError('主题设置无效');
    if (config.font_scale != null && ![1, 1.15, 1.3].includes(config.font_scale)) throwValidationError('字号设置无效');
    if (config.backup_reminder_days != null && ![0, 7, 30].includes(config.backup_reminder_days)) throwValidationError('备份提醒间隔无效');
    if (config.monthly_budgets != null) {
      if (!isPlainObject(config.monthly_budgets) || Object.keys(config.monthly_budgets).length > 1200) {
        throwValidationError('指定月预算格式错误');
      }
      const normalized = {};
      for (const [month, value] of Object.entries(config.monthly_budgets)) {
        if (!/^\d{4}-(?:0[1-9]|1[0-2])$/.test(month) || Number(month.slice(0, 4)) < 1) {
          throwValidationError('预算月份格式须为 YYYY-MM');
        }
        normalized[month] = amount(cents(value));
      }
      config.monthly_budgets = normalized;
    }
    if (config.organizers != null) {
      if (!Array.isArray(config.organizers) || config.organizers.length > 1000) throwValidationError('事务所列表格式错误');
      config.organizers = names(config.organizers.map(name => {
        if (typeof name !== 'string' || !name.trim() || name.trim().length > 300) throwValidationError('事务所名称无效');
        return name.trim();
      }));
    }
    if (config.organizer_profiles != null) config.organizer_profiles = validateEntityProfiles(config.organizer_profiles, false, '事务所');
    if (config.group_profiles != null) config.group_profiles = validateEntityProfiles(config.group_profiles, true, '团体');
  }

  function presetPrice(state, options) {
    const scopeWeight = { member: 3, group: 2, all: 1 };
    return (state.config.price_presets || [])
      .filter(preset =>
        preset.format === options.format &&
        (!preset.size || preset.size === options.size) &&
        (!preset.signature || preset.signature === options.signature) &&
        (!preset.themed || options.themed) &&
        (preset.scope === 'all' || (preset.scope === 'member' && preset.target === options.member) || (preset.scope === 'group' && preset.target === options.group))
      )
      .sort((a, b) =>
        (scopeWeight[b.scope] - scopeWeight[a.scope]) ||
        (Number(!!b.size) + Number(!!b.signature) + Number(!!b.themed) - Number(!!a.size) - Number(!!a.signature) - Number(!!a.themed))
      )[0] || null;
  }

  function renameMember(state, id, name) {
    const profile = resolveMember(state, id);
    const oldName = profile.name;
    const index = state.members.findIndex(member => member.id === profile.id);
    profile.name = name;
    profile.aliases = names([...(profile.aliases || []), oldName]).filter(alias => alias !== name);
    if (index < 0) state.members.push(profile);
    else state.members[index] = profile;

    for (const event of state.records) {
      for (const role of event.member_roles || []) {
        if (role.member_id === profile.id) role.member = name;
      }
      for (const item of event.interactions) {
        if ((kind(item) === 'individual' || (kind(item) === 'phone' && !isGroupItem(item))) && item.member_id === profile.id) {
          item.member = name;
        }
        if (kind(item) === 'multi') {
          item.members = item.members.map((member, idx) => (item.member_ids[idx] === profile.id ? name : member));
        }
        if (isProductItem(item) && Array.isArray(item.merch_member_ids)) {
          item.merch_members = (item.merch_members || []).map((member, idx) => (item.merch_member_ids[idx] === profile.id ? name : member));
        }
        for (const role of item.participant_groups || []) {
          if (role.member_id === profile.id) role.member = name;
        }
      }
    }
    invalidateStateCaches(state);
    return state;
  }

  function mergeMember(state, sourceId, targetId) {
    state = validateState(state);
    if (sourceId === targetId) throwValidationError('请选择另一位成员');
    const source = resolveMember(state, sourceId);
    const target = resolveMember(state, targetId);
    const catalog = memberCatalog(state);
    if (!catalog.some(profile => profile.id === sourceId) || !catalog.some(profile => profile.id === targetId)) {
      throwValidationError('成员已不存在');
    }

    function mergeRoles(list) {
      const merged = new Map();
      for (const role of list || []) {
        const updated = Object.assign({}, role);
        if (updated.member_id === sourceId) {
          updated.member_id = targetId;
          updated.member = target.name;
        }
        if (!merged.has(updated.member_id) || role.member_id === targetId) {
          merged.set(updated.member_id, updated);
        }
      }
      return Array.from(merged.values());
    }

    function mergeMemberPairList(memberIds, memberNames, fallbackName) {
      const entries = new Map();
      memberIds.forEach((id, index) => {
        const key = id === sourceId ? targetId : id;
        if (!entries.has(key)) entries.set(key, key === targetId ? target.name : (memberNames[index] || fallbackName));
      });
      return { ids: Array.from(entries.keys()), names: Array.from(entries.values()) };
    }

    for (const event of state.records) {
      event.member_roles = mergeRoles(event.member_roles);
      for (const item of event.interactions) {
        if ((kind(item) === 'individual' || (kind(item) === 'phone' && !isGroupItem(item))) && item.member_id === sourceId) {
          item.member_id = targetId;
          item.member = target.name;
        }
        if (kind(item) === 'multi') {
          const merged = mergeMemberPairList(item.member_ids, item.members);
          item.member_ids = merged.ids;
          item.members = merged.names;
          if (item.member_ids.length === 1) {
            item.cheki_type = 'individual';
            item.member_id = item.member_ids[0];
            item.member = item.members[0];
            delete item.member_ids;
            delete item.members;
          }
        }
        if (isProductItem(item) && Array.isArray(item.merch_member_ids)) {
          const merged = mergeMemberPairList(item.merch_member_ids, item.merch_members || [], target.name);
          item.merch_member_ids = merged.ids;
          item.merch_members = merged.names;
        }
        item.participant_groups = mergeRoles(item.participant_groups);
      }
    }

    target.groups = names([...target.groups, ...source.groups]);
    target.aliases = names([...target.aliases, ...source.aliases, source.name]).filter(name => name !== target.name);
    if (!target.avatar) target.avatar = source.avatar;
    if (target.first_met && source.first_met) {
      target.first_met = target.first_met <= source.first_met ? target.first_met : source.first_met;
    } else {
      target.first_met = target.first_met || source.first_met || '';
    }
    target.social_accounts = Array.from(
      new Map([...(target.social_accounts || []), ...(source.social_accounts || [])].map(account => [account.platform + '\u0000' + account.account, account])).values()
    );
    if (target.social_accounts.length > 32) throwValidationError('合并后社媒超过 32 条，请先整理重复或不需要的账号');
    if (source.note && source.note !== target.note) {
      target.note = target.note ? target.note + '\n\n合并档案「' + source.name + '」的备注\n' + source.note : source.note;
    }
    state.members = state.members.filter(profile => profile.id !== sourceId && profile.id !== targetId);
    state.members.push(target);
    for (const preset of state.config.price_presets || []) {
      if (preset.scope === 'member' && preset.target === sourceId) preset.target = targetId;
    }
    invalidateStateCaches(state);
    return validateState(state);
  }

  function memberSummary(state, key, options) {
    const profile = resolveMember(state, key);
    const rows = interactionRows(state, Object.assign({}, options, { member: profile.id }));
    const allRows = interactionRows(state, Object.assign({}, options, { member: profile.id, includeExtras: true }));
    const metric = memberMetrics(state, options).find(row => row.id === profile.id) || { count: 0, cost: 0 };
    const forms = new Map();
    const months = new Map();
    const days = new Set();

    for (const row of rows) {
      const month = row.date.slice(0, 7);
      days.add(row.date.slice(0, 10));
      if (isPhone(row.item, row.event)) continue;
      const label = benefitLabel(row.item, state, row.event);
      const qty = count(row.item);
      forms.set(label, (forms.get(label) || 0) + qty);
      months.set(month, (months.get(month) || 0) + qty);
    }

    let merchCount = 0;
    let merchCost = 0;
    let specialDrinkCount = 0;
    let specialDrinkCost = 0;
    for (const row of allRows) {
      if (!isProductItem(row.item)) continue;
      const memberIds = linkedMemberIds(row.item, state);
      const memberIndex = memberIds.indexOf(profile.id);
      const total = itemTotal(row.item);
      const qty = count(row.item);
      const share = memberIds.length && memberIndex >= 0 ? shareCents(total, memberIndex, memberIds.length) : 0;
      if (kind(row.item) === 'merch') {
        merchCount = toSafeInteger(merchCount + qty);
        merchCost = toSafeInteger(merchCost + share);
      } else {
        specialDrinkCount = toSafeInteger(specialDrinkCount + qty);
        specialDrinkCost = toSafeInteger(specialDrinkCost + share);
      }
    }

    const inPersonRows = allRows.filter(row => kind(row.item) !== 'merch');
    const first = inPersonRows.length ? inPersonRows[inPersonRows.length - 1].date : (allRows.length ? allRows[allRows.length - 1].date : '');
    const latest = allRows.length ? allRows[0].date : '';
    return {
      count: metric.count,
      phoneCount: metric.phone_count || 0,
      merchCount,
      merchCost,
      specialDrinkCount,
      specialDrinkCost,
      cost: metric.cost,
      totalCost: toSafeInteger(metric.cost + merchCost + specialDrinkCost),
      records: allRows.length,
      days: days.size,
      average: rows.length ? Math.round(metric.cost / rows.length) : 0,
      first,
      latest,
      forms: Array.from(forms, ([name, formCount]) => ({ name, count: formCount })),
      months: Array.from(months, ([name, monthCount]) => ({ name, count: monthCount })).sort((a, b) => b.name.localeCompare(a.name)),
    };
  }

  function groupSummary(state, name, options) {
    const rows = interactionRows(state, Object.assign({}, options, { group: name, includeExtras: true }));
    let cost = 0;
    let shared = 0;
    const members = new Map();
    const groupCheki = { count: 0, cost: 0 };
    const groupPhone = { count: 0, cost: 0 };
    const groupSpecialDrink = { count: 0, cost: 0 };
    const groupMerch = { count: 0, cost: 0 };

    const ensureMember = id => {
      if (!members.has(id)) {
        members.set(id, { id, name: resolveMember(state, id).name, count: 0, chekiCount: 0, phoneCount: 0, specialDrinkCount: 0, merchCount: 0, cost: 0 });
      }
      return members.get(id);
    };

    for (const row of rows) {
      const total = itemTotal(row.item);
      const qty = count(row.item);
      const phone = isPhone(row.item, row.event);
      cost = toSafeInteger(cost + total);

      if (isProductItem(row.item)) {
        const itemKind = kind(row.item);
        const memberIds = linkedMemberIds(row.item, state);
        const explicitGroups = names(row.item.affiliated_groups || row.item.affiliated_group);

        if (itemKind === 'special_drink' && !explicitGroups.length && memberIds.length) {
          memberIds.forEach((id, index) => {
            const memberGroupList = identityGroups(row.item, state, row.event, id);
            if (!memberGroupList.includes(name)) return;
            const memberShare = shareCents(total, index, memberIds.length);
            const groupShare = shareCents(memberShare, memberGroupList.indexOf(name), memberGroupList.length);
            shared = toSafeInteger(shared + groupShare);
            const member = ensureMember(id);
            member.count = toSafeInteger(member.count + qty);
            member.specialDrinkCount = toSafeInteger(member.specialDrinkCount + qty);
            member.cost = toSafeInteger(member.cost + groupShare);
          });
          continue;
        }

        const groups = itemGroups(row.item, state, row.event);
        const groupIndex = groups.indexOf(name);
        const groupShare = groups.length ? (groupIndex >= 0 ? shareCents(total, groupIndex, groups.length) : Math.floor(total / groups.length)) : total;
        shared = toSafeInteger(shared + groupShare);

        if (!memberIds.length) {
          const bucket = itemKind === 'special_drink' ? groupSpecialDrink : groupMerch;
          bucket.count = toSafeInteger(bucket.count + qty);
          bucket.cost = toSafeInteger(bucket.cost + groupShare);
          continue;
        }

        const inGroupIds = memberIds.filter(id => (resolveMember(state, id).groups || []).includes(name) || identityGroups(row.item, state, row.event, id).includes(name));
        const targets = inGroupIds.length ? inGroupIds : memberIds;
        targets.forEach((id, index) => {
          const share = shareCents(groupShare, index, targets.length);
          const member = ensureMember(id);
          member.count = toSafeInteger(member.count + qty);
          if (itemKind === 'special_drink') member.specialDrinkCount = toSafeInteger(member.specialDrinkCount + qty);
          else member.merchCount = toSafeInteger(member.merchCount + qty);
          member.cost = toSafeInteger(member.cost + share);
        });
        continue;
      }

      if (isGroupItem(row.item)) {
        shared = toSafeInteger(shared + total);
        const bucket = phone ? groupPhone : groupCheki;
        bucket.count = toSafeInteger(bucket.count + qty);
        bucket.cost = toSafeInteger(bucket.cost + total);
        continue;
      }

      const ids = participantIds(row.item);
      ids.forEach((id, index) => {
        if (!identityGroups(row.item, state, row.event, id).includes(name)) return;
        const share = shareCents(total, index, ids.length);
        shared = toSafeInteger(shared + share);
        const member = ensureMember(id);
        member.count = toSafeInteger(member.count + qty);
        if (phone) member.phoneCount = toSafeInteger(member.phoneCount + qty);
        else member.chekiCount = toSafeInteger(member.chekiCount + qty);
        member.cost = toSafeInteger(member.cost + share);
      });
    }

    return {
      records: rows.length,
      cost,
      shared,
      groupCheki,
      groupPhone,
      groupSpecialDrink,
      groupMerch,
      members: Array.from(members.values()).sort((a, b) => b.count - a.count || b.cost - a.cost || a.id.localeCompare(b.id)),
    };
  }

  function admission(event) {
    const cost = toSafeInteger(cents(event.ticket_fee || 0) + cents(event.drink_fee || 0));
    const trimmedType = typeof event.ticket_type === 'string' ? event.ticket_type.trim() : '';
    const hasNamedType = Boolean(trimmedType && !UNSET_TICKET_TYPES.has(trimmedType));
    const present = cost > 0 || event.ticket_quantity > 0 || (!hasNamedType && (event.event_type || 'performance') === 'performance');
    return {
      cost,
      count: present ? (event.ticket_quantity > 0 ? event.ticket_quantity : 1) : 0,
      free: cost === 0,
      type: hasNamedType ? trimmedType : (cost > 0 ? '付费' : '免费'),
    };
  }

  function ticketSummary(records) {
    let totalCount = 0;
    let freeCount = 0;
    let cost = 0;
    const types = new Map();
    for (const event of records) {
      const ticket = admission(event);
      if (!ticket.count) continue;
      totalCount += ticket.count;
      if (ticket.free) freeCount += ticket.count;
      cost += ticket.cost;
      if (!types.has(ticket.type)) types.set(ticket.type, { name: ticket.type, count: 0, cost: 0 });
      const row = types.get(ticket.type);
      row.count += ticket.count;
      row.cost += ticket.cost;
    }
    return { quantity: totalCount, free: freeCount, paid: totalCount - freeCount, cost, types: Array.from(types.values()) };
  }

  function calendarSummary(state, month) {
    const days = new Map();
    const ensureDay = date => {
      if (!days.has(date)) days.set(date, { date, events: [], interactions: [], total: 0, photos: 0 });
      return days.get(date);
    };
    for (const event of state.records) {
      if (event.date.slice(0, 7) === month) {
        const entry = ensureDay(event.date);
        entry.events.push(event);
        entry.total += eventTotal(event);
      }
    }
    for (const row of interactionRows(state)) {
      const date = row.date.slice(0, 10);
      if (date.slice(0, 7) !== month) continue;
      const entry = ensureDay(date);
      entry.interactions.push(row);
      if (isPhotoBenefit(row.item, state, row.event)) entry.photos += count(row.item);
    }
    return Array.from(days.values()).sort((a, b) => a.date.localeCompare(b.date));
  }

  function annualSummary(state, year) {
    if (!/^\d{4}$/.test(String(year)) || Number(year) < 1) throwValidationError('请输入有效年份');
    const start = year + '-01-01';
    const end = year + '-12-31';
    const records = filterRecords(state.records, { start, end });
    const summary = stats(records);
    const monthly = new Map();
    for (const event of records) {
      const month = event.date.slice(0, 7);
      monthly.set(month, (monthly.get(month) || 0) + eventTotal(event));
    }
    const firstDates = new Map();
    for (const row of interactionRows(state, { order: 'oldest' })) {
      for (const id of participantIds(row.item)) {
        if (!firstDates.has(id)) firstDates.set(id, row.date.slice(0, 10));
      }
    }
    return {
      year,
      stats: summary,
      tickets: ticketSummary(records),
      cities: summary.cities.length,
      days: new Set(records.map(event => event.date)).size,
      members: memberMetrics(state, { start, end }).filter(member => member.count > 0 || member.phone_count > 0),
      newMembers: Array.from(firstDates).filter(([, date]) => date >= start && date <= end).map(([id]) => resolveMember(state, id)),
      months: Array.from(monthly, ([name, cost]) => ({ name, cost })).sort((a, b) => b.cost - a.cost || a.name.localeCompare(b.name)),
    };
  }

  function eventOrganizers(event) {
    return names(event.organizers == null ? event.organizer : event.organizers);
  }

  // 若名称属于已知团体且未显式登记为事务所，则判定为“团体作为主办方”
  function isGroupHost(state, name) {
    const clean = String(name || '').trim();
    return clean ? buildEntityIndex(state).groupHostSet.has(clean) : false;
  }

  function organizerCatalog(state) {
    return buildEntityIndex(state).organizers;
  }

  function organizerProfile(state, name) {
    const found = ((state.config && state.config.organizer_profiles) || []).find(profile => profile.name === name);
    return found ? clone(found) : { name: String(name || ''), avatar: '', note: '' };
  }

  function groupProfile(state, name) {
    const found = ((state.config && state.config.group_profiles) || []).find(profile => profile.name === name);
    return found ? clone(found) : { name: String(name || ''), avatar: '', note: '', organizers: [] };
  }

  function validEntityName(name, label) {
    const clean = String(name || '').trim();
    if (!clean) throwValidationError('请填写' + label + '名称');
    if (clean.length > 300) throwValidationError(label + '名称过长');
    if (/[,，、;；\n]/.test(clean)) throwValidationError(label + '名称不能包含逗号或分号分隔符');
    return clean;
  }

  function mergeProfileNote(targetNote, sourceNote) {
    if (!sourceNote || sourceNote === targetNote) return targetNote || '';
    return targetNote ? targetNote + '\n' + sourceNote : sourceNote;
  }

  function upsertEntityProfile(list, profile) {
    const next = list.filter(item => item.name !== profile.name);
    next.push(profile);
    return next;
  }

  function renameOrganizer(state, oldName, newName) {
    state = validateState(state);
    const oldKey = String(oldName || '').trim();
    const nextName = validEntityName(newName, '事务所');
    if (!oldKey) throwValidationError('请填写事务所名称');
    if (oldKey === nextName) throwValidationError('新名称与原名称相同');

    let updated = 0;
    for (const event of state.records) {
      let eventChanged = false;
      const current = eventOrganizers(event);
      if (current.includes(oldKey)) {
        const replaced = replaceNameInList(current, oldKey, nextName);
        event.organizers = replaced;
        event.organizer = replaced.join('，');
        eventChanged = true;
      }
      for (const item of event.interactions || []) {
        const merchOrgs = names(item.merch_organizers);
        if (merchOrgs.includes(oldKey)) {
          item.merch_organizers = replaceNameInList(merchOrgs, oldKey, nextName);
          eventChanged = true;
        }
      }
      if (eventChanged) updated++;
    }
    if (Array.isArray(state.config.organizers)) {
      state.config.organizers = replaceNameInList(state.config.organizers, oldKey, nextName);
    }
    const orgProfiles = state.config.organizer_profiles || [];
    const oldProfile = orgProfiles.find(profile => profile.name === oldKey);
    if (oldProfile) {
      const targetProfile = orgProfiles.find(profile => profile.name === nextName) || { name: nextName, avatar: '', note: '' };
      targetProfile.avatar = targetProfile.avatar || oldProfile.avatar || '';
      targetProfile.note = mergeProfileNote(targetProfile.note, oldProfile.note);
      state.config.organizer_profiles = upsertEntityProfile(orgProfiles.filter(profile => profile.name !== oldKey), targetProfile);
    }
    if (Array.isArray(state.config.group_profiles)) {
      for (const group of state.config.group_profiles) {
        if ((group.organizers || []).includes(oldKey)) {
          group.organizers = replaceNameInList(group.organizers, oldKey, nextName);
        }
      }
    }
    invalidateStateCaches(state);
    return { state: validateState(state), updated };
  }

  function saveOrganizerProfile(state, originalName, updates) {
    let working = validateState(state);
    const nextName = validEntityName(updates.name, '事务所');
    const oldKey = String(originalName || '').trim();
    let updated = 0;
    if (oldKey && oldKey !== nextName) {
      const renamed = renameOrganizer(working, oldKey, nextName);
      working = renamed.state;
      updated = renamed.updated;
    } else {
      working.config.organizers = names([...(working.config.organizers || []), nextName]);
    }
    const existing = organizerProfile(working, nextName);
    const nextProfile = {
      name: nextName,
      avatar: updates.avatar != null ? updates.avatar : existing.avatar,
      note: updates.note != null ? String(updates.note) : existing.note,
    };
    working.config.organizer_profiles = upsertEntityProfile(working.config.organizer_profiles || [], nextProfile);
    return { state: validateState(working), name: nextName, updated };
  }

  function renameGroup(state, oldName, newName) {
    state = validateState(state);
    const oldKey = String(oldName || '').trim();
    const nextName = validEntityName(newName, '团体');
    if (!oldKey) throwValidationError('请填写团体名称');
    if (oldKey === nextName) throwValidationError('新名称与原名称相同');

    let updated = 0;
    for (const member of state.members) {
      if ((member.groups || []).includes(oldKey)) {
        member.groups = replaceNameInList(member.groups, oldKey, nextName);
        updated++;
      }
    }
    for (const event of state.records) {
      let eventChanged = false;
      const currentHosts = eventOrganizers(event);
      if (currentHosts.includes(oldKey)) {
        const replacedHosts = replaceNameInList(currentHosts, oldKey, nextName);
        event.organizers = replacedHosts;
        event.organizer = replacedHosts.join('，');
        eventChanged = true;
      }
      if (Array.isArray(event.performing_groups) && event.performing_groups.includes(oldKey)) {
        event.performing_groups = replaceNameInList(event.performing_groups, oldKey, nextName);
        eventChanged = true;
      }
      for (const role of event.member_roles || []) {
        if (role.group === oldKey) {
          role.group = nextName;
          eventChanged = true;
        }
      }
      for (const item of event.interactions || []) {
        if (isGroupItem(item) && item.group_name === oldKey) {
          item.group_name = nextName;
          eventChanged = true;
        }
        const affiliated = names(item.affiliated_groups || item.affiliated_group);
        if (affiliated.includes(oldKey)) {
          const nextAffiliated = replaceNameInList(affiliated, oldKey, nextName);
          if (item.affiliated_groups != null) item.affiliated_groups = nextAffiliated;
          if (item.affiliated_group != null) item.affiliated_group = nextAffiliated.join('，');
          eventChanged = true;
        }
        for (const role of item.participant_groups || []) {
          if (role.group === oldKey) {
            role.group = nextName;
            eventChanged = true;
          }
        }
      }
      if (eventChanged) updated++;
    }
    for (const preset of state.config.price_presets || []) {
      if (preset.scope === 'group' && preset.target === oldKey) preset.target = nextName;
    }
    const groupProfiles = state.config.group_profiles || [];
    const oldProfile = groupProfiles.find(profile => profile.name === oldKey);
    if (oldProfile) {
      const targetProfile = groupProfiles.find(profile => profile.name === nextName) || { name: nextName, avatar: '', note: '', organizers: [] };
      targetProfile.avatar = targetProfile.avatar || oldProfile.avatar || '';
      targetProfile.organizers = names([...(targetProfile.organizers || []), ...(oldProfile.organizers || [])]);
      targetProfile.note = mergeProfileNote(targetProfile.note, oldProfile.note);
      state.config.group_profiles = upsertEntityProfile(groupProfiles.filter(profile => profile.name !== oldKey), targetProfile);
    }
    invalidateStateCaches(state);
    return { state: validateState(state), updated };
  }

  function saveGroupProfile(state, originalName, updates) {
    let working = validateState(state);
    const nextName = validEntityName(updates.name, '团体');
    const oldKey = String(originalName || '').trim();
    let updated = 0;
    if (oldKey && oldKey !== nextName) {
      const renamed = renameGroup(working, oldKey, nextName);
      working = renamed.state;
      updated = renamed.updated;
    }
    const existing = groupProfile(working, nextName);
    const nextProfile = {
      name: nextName,
      avatar: updates.avatar != null ? updates.avatar : existing.avatar,
      note: updates.note != null ? String(updates.note) : existing.note,
      organizers: updates.organizers != null ? names(updates.organizers) : (existing.organizers || []),
    };
    working.config.group_profiles = upsertEntityProfile(working.config.group_profiles || [], nextProfile);
    return { state: validateState(working), name: nextName, updated };
  }

  function setOrganizerEvents(state, organizerName, selectedIds) {
    const cleanOrg = validEntityName(organizerName, '事务所');
    const working = validateState(state);
    const chosen = new Set(selectedIds || []);
    let updated = 0;
    for (const event of working.records) {
      const current = eventOrganizers(event);
      const hasOrg = current.includes(cleanOrg);
      const wantOrg = chosen.has(event.id);
      if (hasOrg === wantOrg) continue;
      const nextOrgs = wantOrg ? names([...current, cleanOrg]) : current.filter(name => name !== cleanOrg);
      event.organizers = nextOrgs;
      event.organizer = nextOrgs.join('，');
      updated++;
    }
    working.config.organizers = names([...(working.config.organizers || []), cleanOrg]);
    return { state: validateState(working), updated };
  }

  function setOrganizerGroups(state, organizerName, selectedGroups) {
    const cleanOrg = validEntityName(organizerName, '事务所');
    const working = validateState(state);
    const chosen = new Set(names(selectedGroups || []));
    const allGroups = names([...groupCatalog(working), ...chosen]);
    let profiles = working.config.group_profiles || [];
    let updated = 0;
    for (const groupName of allGroups) {
      const existing = profiles.find(profile => profile.name === groupName) || { name: groupName, avatar: '', note: '', organizers: [] };
      const currentOrgs = existing.organizers || [];
      const hasOrg = currentOrgs.includes(cleanOrg);
      const wantOrg = chosen.has(groupName);
      if (hasOrg === wantOrg) continue;
      existing.organizers = wantOrg ? names([...currentOrgs, cleanOrg]) : currentOrgs.filter(name => name !== cleanOrg);
      profiles = upsertEntityProfile(profiles, existing);
      updated++;
    }
    working.config.group_profiles = profiles;
    working.config.organizers = names([...(working.config.organizers || []), cleanOrg]);
    return { state: validateState(working), updated };
  }

  function normalizeRoles(input) {
    if (!Array.isArray(input)) throwValidationError('成员活动身份须为列表');
    const seen = new Set();
    return input.map(role => {
      if (!isPlainObject(role) || typeof role.member !== 'string' || typeof role.group !== 'string') {
        throwValidationError('成员活动身份格式错误');
      }
      const member = role.member.trim();
      const group = role.group.trim();
      const dedupKey = role.member_id || member;
      if (!member || member.length > 300 || group.length > 300 || seen.has(dedupKey)) {
        throwValidationError('成员活动身份重复或名称过长');
      }
      seen.add(dedupKey);
      if (role.member_id != null && (typeof role.member_id !== 'string' || !role.member_id || role.member_id.length > 300)) {
        throwValidationError('身份成员编号无效');
      }
      return Object.assign({ member, group }, role.member_id ? { member_id: role.member_id } : {}, role.override ? { override: true } : {});
    });
  }

  function identityGroups(item, state, event, member) {
    const profile = resolveMember(state, member);
    const recorded = findMemberRole(item.participant_groups, profile);
    if (recorded) return recorded.group ? [recorded.group] : [];
    const activity = findMemberRole(event && event.member_roles, profile);
    if (activity) return activity.group ? [activity.group] : [];
    const explicit = names(item.affiliated_groups || item.affiliated_group);
    return explicit.length ? explicit : profile.groups.slice(0, 1);
  }

  function preferredIdentity(item, state, event, member) {
    const profile = resolveMember(state, member);
    const recorded = findMemberRole(item.participant_groups, profile);
    if (recorded) return recorded.group;
    const activity = findMemberRole(event.member_roles, profile);
    if (activity) return activity.group;
    const groups = identityGroups(item, state, event, member);
    return groups[0] || memberGroups(state, member)[0] || '';
  }

  function interactionGroups(item, state, event) {
    if (isGroupItem(item)) return names(item.group_name);
    return names(participantIds(item).flatMap(member => identityGroups(item, state, event, member)));
  }

  function interactionRows(state, options) {
    options = options || {};
    const rows = [];
    state.records.forEach((event, eventIndex) => (event.interactions || []).forEach((item, itemIndex) => {
      const prod = isProductItem(item);
      if (prod && (!options.includeExtras || options.photosOnly)) return;
      if (options.photosOnly && !isPhotoBenefit(item, state, event)) return;
      const memberIds = prod ? linkedMemberIds(item, state) : participantIds(item);
      if (options.member && !memberIds.includes(resolveMember(state, options.member).id)) return;
      const groups = prod ? itemGroups(item, state, event) : interactionGroups(item, state, event);
      if (options.group) {
        const matchedGroups = (options.member && (!prod || (kind(item) === 'special_drink' && !names(item.affiliated_groups || item.affiliated_group).length)))
          ? identityGroups(item, state, event, options.member)
          : groups;
        if (!matchedGroups.includes(options.group)) return;
      }
      const date = prod ? event.date : (item.shot_at || event.date);
      const periodDate = options.dateBasis === 'activity' ? event.date : date.slice(0, 10);
      if ((options.start && periodDate < options.start) || (options.end && periodDate > options.end)) return;
      if (options.query && !search({ event, item, profiles: memberIds.map(id => resolveMember(state, id)) }, options.query, options.pinyin)) return;
      rows.push({ event, item, eventIndex, itemIndex, date, groups });
    }));
    const direction = options.order === 'oldest' ? 1 : -1;
    return rows.sort((a, b) =>
      direction * (
        a.date.localeCompare(b.date) ||
        String(a.item.created_at || '').localeCompare(String(b.item.created_at || '')) ||
        (b.eventIndex - a.eventIndex) ||
        (a.itemIndex - b.itemIndex)
      )
    );
  }

  function form(item, eventType, event) {
    if (kind(item) === 'phone') return 'phone';
    const saved = item.benefit_format;
    const legacyHomework = saved === 'homework' || (!saved && (eventType === 'theme_homework' || item.type === 'theme_homework'));
    const description = [event && event.event_name, item.note].filter(value => typeof value === 'string').join(' ');
    if (legacyHomework && /主题\s*(?:切|拍立得|cheki)/i.test(description)) return 'theme';
    return saved || (eventType === 'theme_homework' || item.type === 'theme_homework' ? 'homework' : eventType === 'online_cheki' ? 'online' : 'cheki');
  }

  function count(item) {
    const rawCount = isProductItem(item)
      ? (item.quantity == null ? 1 : item.quantity)
      : (item.tickets == null ? (item.quantity == null ? 1 : item.quantity) : item.tickets);
    return quantity(rawCount);
  }

  function itemTotal(item) {
    if (item.total_cost != null) return cents(item.total_cost);
    const price = isProductItem(item) ? item.price : item.price_per_ticket;
    return toSafeInteger(cents(price == null ? 0 : price) * count(item));
  }

  function eventTotal(event) {
    const baseFee = toSafeInteger(cents(event.ticket_fee == null ? 0 : event.ticket_fee) + cents(event.drink_fee == null ? 0 : event.drink_fee));
    return (event.interactions || []).reduce((sum, item) => toSafeInteger(sum + itemTotal(item)), baseFee);
  }

  function validateAttachments(value) {
    if (value == null) return [];
    if (!Array.isArray(value) || value.length > 20) throwValidationError('每条记录最多保存 20 个照片或视频');
    const seenIds = new Set();
    return value.map(media => {
      if (!isPlainObject(media) || typeof media.id !== 'string' || !media.id || media.id.length > 300 || seenIds.has(media.id) || typeof media.data !== 'string') {
        throwValidationError('媒体格式无效或超过大小限制');
      }
      const isLocalMedia = LOCAL_MEDIA_URL_PATTERN.test(media.data);
      const isImageData = media.data.length <= 700000 && INLINE_IMAGE_DATA_URL_PATTERN.test(media.data);
      const isVideoData = media.data.length <= 15000000 && VIDEO_DATA_URL_PATTERN.test(media.data);
      if (!isLocalMedia && !isImageData && !isVideoData) throwValidationError('媒体格式无效或超过大小限制');
      if (media.media_type != null && !['image', 'video'].includes(media.media_type)) throwValidationError('媒体类型无效');
      seenIds.add(media.id);
      if (media.caption != null && (typeof media.caption !== 'string' || media.caption.length > 500)) throwValidationError('照片说明过长');
      return Object.assign(
        { id: media.id, data: media.data, caption: media.caption || '' },
        media.media_type ? { media_type: media.media_type } : {}
      );
    });
  }

  function normalizeRecords(records) {
    if (!Array.isArray(records)) throwValidationError('记录文件必须是活动列表');
    const seenEventIds = new Set();
    const generatedIdCounts = new Map();
    const normalized = records.map((event, index) => {
      if (!isPlainObject(event)) throwValidationError('第 ' + (index + 1) + ' 条活动格式错误');
      validDate(event.date);
      if (event.attachments != null) event.attachments = validateAttachments(event.attachments);
      if (!event.id) {
        const baseId = 'legacy-' + computeHash(event);
        const occurrence = (generatedIdCounts.get(baseId) || 0) + 1;
        generatedIdCounts.set(baseId, occurrence);
        event.id = baseId + (occurrence > 1 ? '-' + occurrence : '');
      }
      if (typeof event.id !== 'string' || event.id.length > 512) throwValidationError('活动 ID 无效');
      if (seenEventIds.has(event.id)) throwValidationError('备份含重复活动 ID：' + event.id);
      seenEventIds.add(event.id);

      event.event_type = event.event_type || 'performance';
      if (event.organizer != null && (typeof event.organizer !== 'string' || event.organizer.length > 2000)) throwValidationError('主办事务所格式错误');
      if (event.organizers != null) {
        event.organizers = names(event.organizers);
        if (event.organizers.some(name => name.length > 300)) throwValidationError('主办事务所名称过长');
      }
      if (event.member_roles != null) event.member_roles = normalizeRoles(event.member_roles);
      if (event.performing_groups != null) event.performing_groups = names(event.performing_groups);
      if (typeof event.event_type !== 'string') throwValidationError('活动类型无效');
      for (const key of ['ticket_fee', 'drink_fee']) {
        event[key] = amount(cents(event[key] == null ? 0 : event[key]));
      }

      if (event.interactions === undefined) event.interactions = [];
      if (!Array.isArray(event.interactions)) throwValidationError('消费明细必须为列表');
      const seenItemIds = new Set();
      for (const item of event.interactions) {
        if (!isPlainObject(item)) throwValidationError('消费明细格式错误');
        if (item.attachments != null) item.attachments = validateAttachments(item.attachments);
        // 物流/收货状态跟踪自 1.1.0 起已下线，旧备份中的相关字段作为不透明兼容数据原样保留
        if (item.id != null) {
          if (typeof item.id !== 'string' || !item.id || item.id.length > 512 || seenItemIds.has(item.id)) {
            throwValidationError('消费明细 ID 无效或重复');
          }
          seenItemIds.add(item.id);
        }
        if (kind(item) === 'multi') {
          item.members = Array.isArray(item.member_ids) ? item.members.map(String) : names(item.members);
          if (item.members.length < 2) throwValidationError('多人特典至少选择两位不同成员');
        }
        // 清理旧版本团体手机合影错误写入的“未知成员”占位信息
        if (kind(item) === 'phone' && item.cheki_type === 'group' && item.group_name && item.member === '未知成员') {
          delete item.member;
          delete item.member_id;
          if (Array.isArray(item.participant_groups) && item.participant_groups.every(role => role && role.member === '未知成员')) {
            delete item.participant_groups;
          }
        }
        if (item.shot_at) {
          if (typeof item.shot_at !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:T(?:[01]\d|2[0-3]):[0-5]\d)?$/.test(item.shot_at)) {
            throwValidationError('拍摄时间格式错误');
          }
          validDate(item.shot_at.slice(0, 10));
        }
        if (item.participant_groups != null) {
          item.participant_groups = normalizeRoles(item.participant_groups);
          if (item.participant_groups.some(role => !participants(item).includes(role.member))) {
            throwValidationError('身份信息中的成员不在本条互动中');
          }
        }
        const qty = count(item);
        if (isProductItem(item)) item.quantity = qty;
        else item.tickets = qty;
        for (const key of ['price', 'price_per_ticket']) {
          if (item[key] != null) item[key] = amount(cents(item[key]));
        }
        item.total_cost = amount(itemTotal(item));
        cents(item.total_cost);
      }
      eventTotal(event);
      return event;
    });
    return normalized.sort((a, b) => b.date.localeCompare(a.date));
  }

  function validateState(input) {
    // 早期版本的内联图片容器已废弃，校验前先剥离旧图片字段避免阻塞合法账本迁移
    const state = clone(input, 0, true);
    if (!isPlainObject(state)) throwValidationError('备份格式不正确');
    if (state.format != null && state.format !== FORMAT) throwValidationError('这不是偶像活动备份文件');
    if (state.version != null && ![1, 2, 3, 4, 5, 6, SCHEMA_VERSION].includes(state.version)) throwValidationError('暂不支持此备份版本');

    const upgrading = !state.version || state.version < SCHEMA_VERSION;
    state.format = FORMAT;
    state.version = SCHEMA_VERSION;
    state.app_version = APP_VERSION;
    state.records = normalizeRecords(state.records);
    state.members = validateMembers(state.members);
    normalizeMemberLinks(state, upgrading);

    if (state.config == null) state.config = {};
    if (!isPlainObject(state.config)) throwValidationError('设置格式错误');
    if (state.config.monthly_budget != null) state.config.monthly_budget = amount(cents(state.config.monthly_budget));
    state.config.backup_reminder_days = 0;
    validatePreferences(state.config);

    if (state.assets == null) state.assets = { images: {} };
    if (!isPlainObject(state.assets)) throwValidationError('附件格式错误');
    state.assets.images = {};

    stats(state.records);
    return state;
  }

  function createEmptyState() {
    return {
      format: FORMAT,
      version: SCHEMA_VERSION,
      app_version: APP_VERSION,
      records: [],
      members: [],
      config: { monthly_budget: 0, backup_reminder_days: 0 },
      assets: { images: {} },
    };
  }

  function isSupportedBackupVersion(versionText) {
    if (typeof versionText !== 'string') return false;
    const match = /^(\d+)\.(\d+)(?:\.(\d+))?/.exec(versionText.trim());
    if (!match) return false;
    const major = Number(match[1]);
    const minor = Number(match[2]);
    return major > 1 || (major === 1 && minor >= 2);
  }

  function parseBackup(text, options) {
    if (typeof text !== 'string') throwValidationError('备份内容必须为文本');
    if (text.length > 50 * 1024 * 1024) throwValidationError('备份文件超过 50 MB 限制');
    let data;
    try {
      data = JSON.parse(text.replace(/^\uFEFF/, ''));
    } catch (_) {
      throwValidationError('备份不是有效的 JSON 文件');
    }
    const allowLegacy = isPlainObject(options) && options.allowLegacy === true;
    if (Array.isArray(data)) {
      throwValidationError('已停止支持桌面记录列表，请导入 v1.2.0 及以上版本的手机完整备份');
    }
    if (!allowLegacy) {
      if (!isPlainObject(data) || data.format !== FORMAT || data.version !== SCHEMA_VERSION || (data.app_version != null && !isSupportedBackupVersion(data.app_version))) {
        throwValidationError('仅支持导入 v1.2.0 及以上版本的手机完整备份');
      }
    }
    return validateState(data);
  }

  function stats(records) {
    const out = {
      total: 0,
      ticket: 0,
      drink: 0,
      benefit: 0,
      phone: 0,
      merch: 0,
      specialDrink: 0,
      eventCount: records.length,
      interactionCount: 0,
      ticketCount: 0,
      phoneCount: 0,
      merchCount: 0,
      specialDrinkCount: 0,
      merchRanking: [],
      eventTypes: {},
      ranking: [],
      venues: [],
      cities: [],
      forms: {},
    };
    const types = new Map();
    const ranks = new Map();
    const merchandise = new Map();
    const venues = new Map();
    const cities = new Map();
    const forms = new Map();

    for (const event of records) {
      out.ticket = toSafeInteger(out.ticket + cents(event.ticket_fee == null ? 0 : event.ticket_fee));
      out.drink = toSafeInteger(out.drink + cents(event.drink_fee == null ? 0 : event.drink_fee));
      const eventType = event.event_type || 'performance';
      types.set(eventType, (types.get(eventType) || 0) + 1);

      const city = String(event.city || '未知城市');
      const venue = String(event.venue || '未知场地');
      const venueKey = city + '\u0000' + venue;
      if (!cities.has(city)) cities.set(city, { name: city, cost: 0, count: 0, last_date: '' });
      if (!venues.has(venueKey)) venues.set(venueKey, { name: venue, city, cost: 0, count: 0, last_date: '' });
      for (const row of [cities.get(city), venues.get(venueKey)]) {
        row.cost = toSafeInteger(row.cost + eventTotal(event));
        row.count++;
        if (event.date > row.last_date) row.last_date = event.date;
      }

      for (const item of event.interactions || []) {
        const itemKind = kind(item);
        const cost = itemTotal(item);
        const qty = count(item);
        const phone = isPhone(item, event);
        out.interactionCount++;

        const categoryField = itemKind === 'merch' ? 'merch' : itemKind === 'special_drink' ? 'specialDrink' : phone ? 'phone' : 'benefit';
        out[categoryField] = toSafeInteger(out[categoryField] + cost);

        if (itemKind === 'merch') {
          out.merchCount = toSafeInteger(out.merchCount + qty);
          const name = String(item.item_name || '未命名商品');
          if (!merchandise.has(name)) merchandise.set(name, { name, cost: 0, count: 0 });
          const product = merchandise.get(name);
          product.cost = toSafeInteger(product.cost + cost);
          product.count = toSafeInteger(product.count + qty);
        } else if (itemKind === 'special_drink') {
          out.specialDrinkCount = toSafeInteger(out.specialDrinkCount + qty);
        }

        if (!isProductItem(item)) {
          if (phone) {
            out.phoneCount = toSafeInteger(out.phoneCount + qty);
          } else {
            out.ticketCount = toSafeInteger(out.ticketCount + qty);
            const format = String(form(item, eventType, event));
            if (!forms.has(format)) forms.set(format, { cost: 0, count: 0 });
            const formatRow = forms.get(format);
            formatRow.cost = toSafeInteger(formatRow.cost + cost);
            formatRow.count = toSafeInteger(formatRow.count + qty);
          }

          const groupTarget = isGroupItem(item);
          const targetNames = groupTarget ? [String(item.group_name || '未知团体')] : participants(item);
          targetNames.forEach((name, index) => {
            const rankKind = groupTarget ? 'group' : 'individual';
            const memberId = rankKind === 'individual' ? participantIds(item)[index] : name;
            const key = rankKind + '\u0000' + memberId;
            if (!ranks.has(key)) ranks.set(key, { id: memberId, name, kind: rankKind, cost: 0, count: 0, last_date: '' });
            const row = ranks.get(key);
            row.cost = toSafeInteger(row.cost + shareCents(cost, index, targetNames.length));
            if (phone) row.phone_count = (row.phone_count || 0) + qty;
            else row.count = toSafeInteger(row.count + qty);
            const date = item.shot_at ? item.shot_at.slice(0, 10) : event.date;
            if (date > row.last_date) row.last_date = date;
          });
        }
      }
    }

    for (const [key, value] of types) Object.defineProperty(out.eventTypes, key, { value, enumerable: true, writable: true, configurable: true });
    for (const [key, value] of forms) Object.defineProperty(out.forms, key, { value, enumerable: true, writable: true, configurable: true });
    out.total = toSafeInteger(out.ticket + out.drink + out.benefit + out.phone + out.merch + out.specialDrink);
    out.ranking = Array.from(ranks.values()).sort((a, b) => b.count - a.count || b.cost - a.cost || b.last_date.localeCompare(a.last_date) || a.name.localeCompare(b.name, 'zh'));
    out.merchRanking = Array.from(merchandise.values()).sort((a, b) => b.cost - a.cost || a.name.localeCompare(b.name, 'zh'));
    out.cities = Array.from(cities.values()).filter(row => isPhysicalLocation(row.name)).sort((a, b) => b.cost - a.cost || b.count - a.count || a.name.localeCompare(b.name, 'zh'));
    out.venues = Array.from(venues.values()).filter(row => isPhysicalLocation(row.name)).sort((a, b) => b.cost - a.cost || b.count - a.count || a.name.localeCompare(b.name, 'zh'));
    return out;
  }

  function entitySpendingSummary(state, records) {
    const membersMap = new Map();
    const groupsMap = new Map();
    const orgsMap = new Map();
    const groupOrganizers = new Map();

    for (const profile of (state && state.config && state.config.group_profiles) || []) {
      const orgs = names(profile && profile.organizers);
      if (orgs.length) groupOrganizers.set(profile.name, orgs);
    }

    function ensureEntityRow(map, id, name) {
      if (!map.has(id)) {
        map.set(id, { id, name, cost: 0, count: 0, chekiCount: 0, phoneCount: 0, specialDrinkCount: 0, merchCount: 0, eventCount: 0 });
      }
      return map.get(id);
    }

    function splitAdd(map, keys, totalCents, getName, updater) {
      if (!keys.length) return;
      keys.forEach((key, index) => {
        const share = shareCents(totalCents, index, keys.length);
        const row = ensureEntityRow(map, key, getName(key));
        row.cost = toSafeInteger(row.cost + share);
        if (updater) updater(row, share, index);
      });
    }

    function creditGroupAndOrganizers(groupName, amountCents, metricField, qty, seenGroups, seenOrgs) {
      const groupRow = ensureEntityRow(groupsMap, groupName, groupName);
      groupRow.cost = toSafeInteger(groupRow.cost + amountCents);
      if (!seenGroups.has(groupName)) {
        groupRow[metricField] += qty;
        groupRow.count += qty;
        seenGroups.add(groupName);
      }
      const orgs = groupOrganizers.get(groupName) || [];
      if (orgs.length) {
        splitAdd(orgsMap, orgs, amountCents, org => org, orgRow => {
          if (!seenOrgs.has(orgRow.id)) {
            orgRow[metricField] += qty;
            orgRow.count += qty;
            seenOrgs.add(orgRow.id);
          }
        });
      }
    }

    for (const event of records || []) {
      // 主办方支持事务所与团体：团体主办时门票先计入该团体并同步归属其所属事务所（不含 Drink 代）
      const eventOrgs = eventOrganizers(event);
      if (eventOrgs.length) {
        const ticketCost = cents(event.ticket_fee == null ? 0 : event.ticket_fee);
        const seenEventOrgs = new Set();
        const seenEventGroups = new Set();
        eventOrgs.forEach((host, index) => {
          const share = shareCents(ticketCost, index, eventOrgs.length);
          if (isGroupHost(state, host)) {
            const groupRow = ensureEntityRow(groupsMap, host, host);
            groupRow.cost = toSafeInteger(groupRow.cost + share);
            if (!seenEventGroups.has(host)) {
              groupRow.eventCount++;
              groupRow.count++;
              seenEventGroups.add(host);
            }
            const parentOrgs = groupOrganizers.get(host) || [];
            if (parentOrgs.length) {
              splitAdd(orgsMap, parentOrgs, share, org => org, orgRow => {
                if (!seenEventOrgs.has(orgRow.id)) {
                  orgRow.eventCount++;
                  orgRow.count++;
                  seenEventOrgs.add(orgRow.id);
                }
              });
            }
          } else {
            const orgRow = ensureEntityRow(orgsMap, host, host);
            orgRow.cost = toSafeInteger(orgRow.cost + share);
            if (!seenEventOrgs.has(host)) {
              orgRow.eventCount++;
              orgRow.count++;
              seenEventOrgs.add(host);
            }
          }
        });
      }

      for (const item of event.interactions || []) {
        const itemKind = kind(item);
        const total = itemTotal(item);
        const qty = count(item);
        const phone = isPhone(item, event);
        const seenGroups = new Set();
        const seenOrgs = new Set();

        if (itemKind === 'merch' || itemKind === 'special_drink') {
          const metricField = itemKind === 'merch' ? 'merchCount' : 'specialDrinkCount';
          const memberIds = linkedMemberIds(item, state);
          splitAdd(membersMap, memberIds, total, id => memberLabel(resolveMember(state, id), state), row => {
            row[metricField] += qty;
            row.count += qty;
          });
          const explicitGroups = names(item.affiliated_groups || item.affiliated_group);
          if (explicitGroups.length) {
            explicitGroups.forEach((groupName, index) => {
              creditGroupAndOrganizers(groupName, shareCents(total, index, explicitGroups.length), metricField, qty, seenGroups, seenOrgs);
            });
          } else if (itemKind === 'special_drink' && memberIds.length) {
            memberIds.forEach((id, index) => {
              const memberShare = shareCents(total, index, memberIds.length);
              const memberGroupsList = identityGroups(item, state, event, id);
              memberGroupsList.forEach((groupName, groupIdx) => {
                creditGroupAndOrganizers(groupName, shareCents(memberShare, groupIdx, memberGroupsList.length), metricField, qty, seenGroups, seenOrgs);
              });
            });
          }
          continue;
        }

        const metricField = phone ? 'phoneCount' : 'chekiCount';
        if (isGroupItem(item)) {
          creditGroupAndOrganizers(String(item.group_name || '未知团体'), total, metricField, qty, seenGroups, seenOrgs);
          continue;
        }

        const ids = participantIds(item);
        ids.forEach((id, index) => {
          const share = shareCents(total, index, ids.length);
          const profile = resolveMember(state, id);
          const memberRow = ensureEntityRow(membersMap, id, memberLabel(profile, state));
          memberRow.cost = toSafeInteger(memberRow.cost + share);
          memberRow[metricField] += qty;
          memberRow.count += qty;
          const memberGroupsList = identityGroups(item, state, event, id);
          memberGroupsList.forEach((groupName, groupIdx) => {
            creditGroupAndOrganizers(groupName, shareCents(share, groupIdx, memberGroupsList.length), metricField, qty, seenGroups, seenOrgs);
          });
        });
      }
    }

    const sortRows = map => Array.from(map.values())
      .filter(row => row.cost > 0 || row.count > 0)
      .sort((a, b) => b.cost - a.cost || b.count - a.count || a.name.localeCompare(b.name, 'zh'));
    return {
      members: sortRows(membersMap),
      groups: sortRows(groupsMap),
      organizers: sortRows(orgsMap),
    };
  }

  function frequent(records, field, options) {
    options = options || {};
    const scores = new Map();
    const lookupMapping = {
      member: 'individual',
      group: 'group',
      group_name: 'group',
      item_name: 'merch',
      special_drink_name: 'special_drink',
    };

    for (const event of records) {
      if (field === 'venue' && options.city && event.city !== options.city) continue;
      let values;
      if (['city', 'venue', 'event_name'].includes(field)) {
        values = [[event[field], 1]];
      } else {
        const expected = lookupMapping[field];
        const lookupField = field === 'group' ? 'group_name' : field === 'special_drink_name' ? 'item_name' : field;
        values = (event.interactions || []).flatMap(item => {
          if (field === 'member') return participants(item).map(name => [name, count(item)]);
          const matchesKind = expected === 'group' ? isGroupItem(item) : kind(item) === expected;
          return matchesKind ? [[item[lookupField], count(item)]] : [];
        });
      }
      for (const [name, qty] of values) {
        if (typeof name !== 'string' || !name || ['-', '无', '未知', '未命名活动'].includes(name)) continue;
        const score = scores.get(name) || [0, 0, '', 0];
        score[0] += options.eventType != null && (event.event_type || 'performance') === options.eventType ? 1 : 0;
        score[1]++;
        if (event.date > score[2]) score[2] = event.date;
        score[3] += qty;
        scores.set(name, score);
      }
    }

    return Array.from(scores.keys())
      .sort((a, b) => {
        const x = scores.get(a);
        const y = scores.get(b);
        return y[0] - x[0] || y[1] - x[1] || y[2].localeCompare(x[2]) || y[3] - x[3] || b.localeCompare(a, 'zh');
      })
      .slice(0, options.limit == null ? 8 : options.limit);
  }

  function prices(records, name, expectedKind, expectedForm, eventType, limit, attributes) {
    const fieldKey = { individual: 'member', group: 'group_name', merch: 'item_name', special_drink: 'item_name' }[expectedKind];
    const isProd = expectedKind === 'merch' || expectedKind === 'special_drink';
    const candidates = [];

    for (const event of records) {
      for (const item of event.interactions || []) {
        const targetMatches = expectedKind === 'multi'
          ? (serializeCanonical(participants(item).slice().sort()) === serializeCanonical(names(name).sort()) ||
            serializeCanonical(participantIds(item).slice().sort()) === serializeCanonical(names(name).sort()))
          : expectedKind === 'individual'
            ? (participantIds(item)[0] === name || item.member === name)
            : ((expectedKind === 'special_drink' && !name) || item[fieldKey] === name);

        if (kind(item) !== expectedKind || !targetMatches || (!isProd && form(item, event.event_type || 'performance', event) !== expectedForm)) {
          continue;
        }
        if (attributes) {
          const format = form(item, event.event_type, event);
          const signature = item.signature || (['signed', 'unsigned'].includes(format) ? format : '');
          if (
            (attributes.size && item.photo_size !== attributes.size) ||
            (attributes.signature && signature !== attributes.signature) ||
            (attributes.themed != null && Boolean(item.is_theme || format === 'theme') !== attributes.themed)
          ) {
            continue;
          }
        }
        const price = item[isProd ? 'price' : 'price_per_ticket'];
        try {
          let value;
          if (price == null) {
            value = itemTotal(item) / count(item);
            if (!Number.isSafeInteger(value)) continue;
          } else {
            value = cents(price);
          }
          candidates.push({
            value,
            match: (event.event_type || 'performance') === eventType ? 1 : 0,
            date: event.date,
            created: typeof event.created_at === 'string' ? event.created_at : '',
          });
        } catch (_) {
          // 跳过不可解析的历史异常单价，不纳入推荐列表
        }
      }
    }

    candidates.sort((a, b) => b.match - a.match || b.date.localeCompare(a.date) || b.created.localeCompare(a.created));
    return Array.from(new Set(candidates.map(row => amount(row.value)))).slice(0, limit == null ? 5 : limit);
  }

  function rankedMembers(state, options) {
    options = options || {};
    const statsById = new Map();
    for (const profile of memberCatalog(state)) {
      statsById.set(profile.id, { profile, count: 0, cost: 0, latest: '' });
    }
    for (const event of state.records || []) {
      const eventDate = String(event.date || '').slice(0, 10);
      for (const item of event.interactions || []) {
        const total = itemTotal(item);
        const qty = count(item);
        const ids = linkedMemberIds(item, state);
        const date = (!isProductItem(item) && item.shot_at) ? item.shot_at.slice(0, 10) : eventDate;
        ids.forEach((id, index) => {
          const share = shareCents(total, index, ids.length);
          const profile = resolveMember(state, id);
          if (!statsById.has(id)) statsById.set(id, { profile, count: 0, cost: 0, latest: '' });
          const row = statsById.get(id);
          row.count = toSafeInteger(row.count + qty);
          row.cost = toSafeInteger(row.cost + share);
          if (date > row.latest) row.latest = date;
        });
      }
    }
    return Array.from(statsById.values())
      .filter(row => !options.activeOnly || !row.profile.archived)
      .sort((a, b) =>
        b.count - a.count ||
        b.cost - a.cost ||
        b.latest.localeCompare(a.latest) ||
        a.profile.name.localeCompare(b.profile.name, 'zh') ||
        a.profile.id.localeCompare(b.profile.id)
      )
      .map(row => ({
        id: row.profile.id,
        profile: row.profile,
        label: memberLabel(row.profile, state),
        count: row.count,
        cost: row.cost,
        latest: row.latest,
      }));
  }

  function rankedGroups(state, precomputedSpend) {
    const spend = precomputedSpend || entitySpendingSummary(state, state.records);
    const spendByName = new Map(spend.groups.map(row => [row.id, row]));
    const statsByName = new Map();
    const ensureGroup = name => {
      if (!statsByName.has(name)) {
        const sp = spendByName.get(name);
        statsByName.set(name, { name, count: sp ? sp.count : 0, cost: sp ? sp.cost : 0, events: 0, latest: '' });
      }
      return statsByName.get(name);
    };
    for (const name of groupCatalog(state)) ensureGroup(name);
    for (const event of state.records || []) {
      const date = String(event.date || '').slice(0, 10);
      const eventGroups = names([
        ...names(event.performing_groups),
        ...eventOrganizers(event).filter(host => isGroupHost(state, host)),
      ]);
      for (const name of eventGroups) {
        const row = ensureGroup(name);
        row.events++;
        if (date > row.latest) row.latest = date;
      }
      for (const item of event.interactions || []) {
        const itemDate = (!isProductItem(item) && item.shot_at) ? item.shot_at.slice(0, 10) : date;
        for (const name of itemGroups(item, state, event)) {
          const row = ensureGroup(name);
          if (itemDate > row.latest) row.latest = itemDate;
        }
      }
    }
    return Array.from(statsByName.values())
      .map(row => Object.assign({}, row, { sortWeight: row.count + row.events }))
      .sort((a, b) =>
        b.count - a.count ||
        b.events - a.events ||
        b.cost - a.cost ||
        b.latest.localeCompare(a.latest) ||
        a.name.localeCompare(b.name, 'zh')
      );
  }

  function rankedOrganizers(state, precomputedSpend) {
    const spend = precomputedSpend || entitySpendingSummary(state, state.records);
    const spendByName = new Map(spend.organizers.map(row => [row.id, row]));
    const groupOrgs = new Map();
    for (const profile of (state && state.config && state.config.group_profiles) || []) {
      const orgs = names(profile && profile.organizers);
      if (orgs.length) groupOrgs.set(profile.name, orgs);
    }
    const statsByName = new Map();
    const ensureOrg = name => {
      if (!statsByName.has(name)) {
        const sp = spendByName.get(name);
        statsByName.set(name, { name, count: sp ? sp.count : 0, cost: sp ? sp.cost : 0, events: 0, latest: '' });
      }
      return statsByName.get(name);
    };
    for (const name of organizerCatalog(state)) ensureOrg(name);
    for (const event of state.records || []) {
      const date = String(event.date || '').slice(0, 10);
      for (const host of eventOrganizers(event)) {
        const targets = isGroupHost(state, host) ? (groupOrgs.get(host) || []) : [host];
        for (const org of targets) {
          const row = ensureOrg(org);
          row.events++;
          if (date > row.latest) row.latest = date;
        }
      }
      for (const item of event.interactions || []) {
        const itemDate = (!isProductItem(item) && item.shot_at) ? item.shot_at.slice(0, 10) : date;
        const relOrgs = new Set(names(item.merch_organizers));
        for (const groupName of itemGroups(item, state, event)) {
          for (const org of groupOrgs.get(groupName) || []) relOrgs.add(org);
        }
        for (const org of relOrgs) {
          const row = ensureOrg(org);
          if (itemDate > row.latest) row.latest = itemDate;
        }
      }
    }
    return Array.from(statsByName.values()).sort((a, b) =>
      b.count - a.count ||
      b.events - a.events ||
      b.cost - a.cost ||
      b.latest.localeCompare(a.latest) ||
      a.name.localeCompare(b.name, 'zh')
    );
  }

  function rankedHosts(state) {
    const spend = entitySpendingSummary(state, state.records);
    const directHostStats = new Map();
    for (const event of state.records || []) {
      const date = String(event.date || '').slice(0, 10);
      for (const host of eventOrganizers(event)) {
        const row = directHostStats.get(host) || { count: 0, latest: '' };
        row.count++;
        if (date > row.latest) row.latest = date;
        directHostStats.set(host, row);
      }
    }
    const merged = new Map();
    for (const org of rankedOrganizers(state, spend)) {
      const direct = directHostStats.get(org.name) || { count: 0, latest: '' };
      merged.set(org.name, {
        value: org.name,
        kind: 'organizer',
        label: '事务所 · ' + org.name,
        search: org.name,
        hostCount: direct.count,
        count: org.count,
        cost: org.cost,
        latest: direct.latest > org.latest ? direct.latest : org.latest,
      });
    }
    for (const group of rankedGroups(state, spend)) {
      if (merged.has(group.name)) continue;
      const direct = directHostStats.get(group.name) || { count: 0, latest: '' };
      merged.set(group.name, {
        value: group.name,
        kind: 'group',
        label: '团体 · ' + group.name,
        search: group.name,
        hostCount: direct.count,
        count: group.count,
        cost: group.cost,
        latest: direct.latest > group.latest ? direct.latest : group.latest,
      });
    }
    return Array.from(merged.values()).sort((a, b) =>
      b.hostCount - a.hostCount ||
      b.count - a.count ||
      b.cost - a.cost ||
      b.latest.localeCompare(a.latest) ||
      a.value.localeCompare(b.value, 'zh')
    );
  }

  function rankedTicketTypes(state) {
    const counts = new Map();
    for (const event of state.records || []) {
      const type = typeof event.ticket_type === 'string' ? event.ticket_type.trim() : '';
      if (!type || UNSET_TICKET_TYPES.has(type)) continue;
      const row = counts.get(type) || { name: type, count: 0, latest: '' };
      row.count++;
      if ((event.date || '') > row.latest) row.latest = event.date || '';
      counts.set(type, row);
    }
    return Array.from(counts.values())
      .sort((a, b) => b.count - a.count || b.latest.localeCompare(a.latest) || a.name.localeCompare(b.name, 'zh'))
      .map(row => row.name);
  }

  function search(record, query, pinyin) {
    const normalizedQuery = String(query || '').normalize('NFKC').toLowerCase().trim();
    if (!normalizedQuery) return true;
    const pieces = [];
    function collectText(value) {
      if (typeof value === 'string' || typeof value === 'number') pieces.push(String(value));
      else if (Array.isArray(value)) value.forEach(collectText);
      else if (isPlainObject(value)) {
        for (const [key, item] of Object.entries(value)) {
          if (!['id', 'image', 'avatar', 'attachments', 'created_at'].includes(key)) collectText(item);
        }
      }
    }
    collectText(record);
    let textCache = null;
    if (pinyin && typeof pinyin === 'object') {
      textCache = pinyinExpansionCache.get(pinyin);
      if (!textCache) {
        textCache = new Map();
        pinyinExpansionCache.set(pinyin, textCache);
      }
    }
    return pieces.some(value => {
      const normal = value.normalize('NFKC').toLowerCase();
      if (normal.includes(normalizedQuery)) return true;
      if (!pinyin) return false;
      let pair = textCache ? textCache.get(normal) : null;
      if (!pair) {
        const tokens = Array.from(normal).map(ch => pinyin[ch] || ch);
        pair = [tokens.join(''), tokens.map(token => token[0] || '').join('')];
        if (textCache) {
          if (textCache.size >= 4000) textCache.clear();
          textCache.set(normal, pair);
        }
      }
      return pair[0].includes(normalizedQuery) || pair[1].includes(normalizedQuery);
    });
  }

  function isAttachmentVideo(attachment) {
    if (!attachment) return false;
    if (attachment.media_type === 'video') return true;
    if (attachment.media_type === 'image') return false;
    return typeof attachment.data === 'string' &&
      (VIDEO_DATA_URL_PATTERN.test(attachment.data) || VIDEO_ATTACHMENT_EXT_PATTERN.test(attachment.data));
  }

  function eventHasMedia(event, mode) {
    const attachments = [...(event.attachments || []), ...(event.interactions || []).flatMap(item => item.attachments || [])];
    if (!attachments.length) return false;
    if (mode === 'video') return attachments.some(isAttachmentVideo);
    if (mode === 'image') return attachments.some(att => !isAttachmentVideo(att));
    return true;
  }

  function filterRecords(records, options) {
    options = options || {};
    const period = String(options.period || 'all').toUpperCase();
    let matchesPeriod = () => true;
    if (options.start || options.end) {
      const start = options.start ? validDate(options.start) : '';
      const end = options.end ? validDate(options.end) : '';
      if (start && end && start > end) throwValidationError('开始日期不能晚于结束日期');
      matchesPeriod = event => (!start || event.date >= start) && (!end || event.date <= end);
    } else if (period !== 'ALL' && period !== '') {
      if (/^\d{4}-Q[1-4]$/.test(period) && Number(period.slice(0, 4)) > 0) {
        matchesPeriod = event => event.date.slice(0, 4) === period.slice(0, 4) &&
          Math.floor((Number(event.date.slice(5, 7)) - 1) / 3) + 1 === Number(period.slice(-1));
      } else if (/^\d{4}$/.test(period) && Number(period) > 0) {
        matchesPeriod = event => event.date.startsWith(period);
      } else if (/^\d{4}-(?:0[1-9]|1[0-2])$/.test(period) && Number(period.slice(0, 4)) > 0) {
        matchesPeriod = event => event.date.startsWith(period);
      } else {
        throwValidationError('时间范围格式须为 YYYY、YYYY-MM 或 YYYY-Q1');
      }
    }

    const matchedProfileIds = options.state && options.query
      ? new Set(memberCatalog(options.state).filter(profile => search(profile, options.query, options.pinyin)).map(profile => profile.id))
      : null;
    const fallbackState = options.state || { records, members: [], config: {} };

    const filtered = records.filter(event => {
      if (options.type && options.type !== 'all' && (event.event_type || 'performance') !== options.type) return false;
      if (options.city && event.city !== options.city) return false;
      if (options.venue && event.venue !== options.venue) return false;
      if (options.tag && !names(event.tags).includes(options.tag)) return false;
      if (options.hasMedia && options.hasMedia !== 'all' && !eventHasMedia(event, options.hasMedia)) return false;
      if (options.organizer && !eventOrganizers(event).includes(options.organizer) &&
        !(event.interactions || []).some(item => names(item.merch_organizers).includes(options.organizer))) {
        return false;
      }
      if (options.group &&
        !names(event.performing_groups).includes(options.group) &&
        !eventOrganizers(event).includes(options.group) &&
        !(event.interactions || []).some(item => itemGroups(item, fallbackState, event).includes(options.group))) {
        return false;
      }
      if (options.member && !(event.interactions || []).some(item =>
        participantIds(item).includes(options.member) ||
        participants(item).includes(options.member) ||
        (item.merch_member_ids || []).includes(options.member) ||
        names(item.merch_members).includes(options.member)
      )) {
        return false;
      }
      if (!matchesPeriod(event)) return false;
      return search(event, options.query, options.pinyin) ||
        (matchedProfileIds && (event.interactions || []).some(item =>
          participantIds(item).some(id => matchedProfileIds.has(id)) ||
          (item.merch_member_ids || []).some(id => matchedProfileIds.has(id))
        ));
    });

    const sortMode = options.sort || 'date_desc';
    return filtered.sort((a, b) => {
      if (sortMode === 'date_asc') return a.date.localeCompare(b.date);
      if (sortMode === 'cost_desc') return eventTotal(b) - eventTotal(a) || b.date.localeCompare(a.date);
      if (sortMode === 'cost_asc') return eventTotal(a) - eventTotal(b) || b.date.localeCompare(a.date);
      return b.date.localeCompare(a.date);
    });
  }

  function renameLocation(state, which, oldName, newName, city) {
    if (which !== 'cities' && which !== 'venues') throwValidationError('仅支持城市或场地更名');
    const working = validateState(state);
    const oldKey = String(oldName || '').trim();
    const nextName = String(newName || '').trim();
    const label = which === 'cities' ? '城市' : '场地';
    if (!oldKey) throwValidationError('请指定原' + label + '名称');
    if (!nextName || nextName === '-') throwValidationError('请填写新的' + label + '名称');
    if (nextName.length > 300) throwValidationError(label + '名称过长');
    if (oldKey === nextName) throwValidationError('新名称与原名称相同');

    let updated = 0;
    for (const event of working.records) {
      if (which === 'cities') {
        if (event.city === oldKey) {
          event.city = nextName;
          updated++;
        }
      } else if (event.venue === oldKey && (!city || (event.city || '未知城市') === city)) {
        event.venue = nextName;
        updated++;
      }
    }
    return { state: validateState(working), updated };
  }

  function csvCell(value) {
    let text = value == null ? '' : String(value);
    if (/^[=+\-@\t\r]/.test(text)) text = "'" + text;
    if (/[",\r\n]/.test(text)) return '"' + text.replace(/"/g, '""') + '"';
    return text;
  }

  function buildCsv(state, options) {
    options = options || {};
    const valid = (state && isPlainObject(state) && Array.isArray(state.records) && isPlainObject(state.config))
      ? state
      : validateState(state);
    const records = filterRecords(valid.records, {
      start: options.start || '',
      end: options.end || '',
      sort: options.sort || 'date_desc',
    });
    const typeLabels = {
      performance: '演出',
      bonus_only: '单独特典会',
      online_cheki: '电切',
      theme_homework: '宿题/主题',
      merch_only: '周边',
      off_meeting: 'off会',
      phone_photo: '手机合影',
      other: '其它活动',
    };
    const rows = [];
    if (options.mode === 'items') {
      rows.push([
        '活动日期', '拍摄日期', '活动名称', '城市', '场地/渠道', '消费类别',
        '对象/商品', '关联成员', '所属团体', '主办/关联事务所', '特典形式',
        '单价(元)', '数量', '小计(元)', '订单号', '备注',
      ]);
      for (const event of records) {
        const eventHosts = eventOrganizers(event).join(' / ');
        for (const item of event.interactions || []) {
          const itemKind = kind(item);
          const phone = isPhone(item, event);
          const category = itemKind === 'merch'
            ? '周边'
            : itemKind === 'special_drink'
              ? '特调'
              : phone
                ? '手机合影'
                : itemKind === 'group'
                  ? '团体特典'
                  : itemKind === 'multi'
                    ? '多人特典'
                    : '单人特典';
          const memberNames = isProductItem(item)
            ? linkedMemberIds(item, valid).map(id => resolveMember(valid, id).name).join(' / ')
            : participants(item).join(' / ');
          const groupNames = itemGroups(item, valid, event).join(' / ');
          const orgNames = itemKind === 'merch'
            ? names([...eventOrganizers(event), ...names(item.merch_organizers)]).join(' / ')
            : eventHosts;
          const rawUnit = isProductItem(item) ? item.price : item.price_per_ticket;
          const unitCost = rawUnit != null ? money(cents(rawUnit)) : money(Math.round(itemTotal(item) / count(item)));
          rows.push([
            event.date,
            (!isProductItem(item) && item.shot_at) ? item.shot_at.slice(0, 10) : '',
            event.event_name || '',
            event.city || '',
            event.venue || '',
            category,
            itemName(item),
            memberNames,
            groupNames,
            orgNames,
            isProductItem(item) ? '' : benefitLabel(item, valid, event),
            unitCost,
            count(item),
            money(itemTotal(item)),
            item.order_number || '',
            item.note || '',
          ]);
        }
      }
    } else {
      rows.push([
        '日期', '活动名称', '活动类型', '城市', '场地/渠道', '主办方',
        '参演团体', '标签', '门票(元)', '门票张数', '票种', '场次',
        'Drink代(元)', '明细条数', '活动总支出(元)', '备注',
      ]);
      for (const event of records) {
        rows.push([
          event.date,
          event.event_name || '',
          typeLabels[event.event_type] || event.event_type || '',
          event.city || '',
          event.venue || '',
          eventOrganizers(event).join(' / '),
          names(event.performing_groups).join(' / '),
          names(event.tags).join(' / '),
          money(cents(event.ticket_fee || 0)),
          event.ticket_quantity || 0,
          event.ticket_type || '',
          event.session || '',
          money(cents(event.drink_fee || 0)),
          (event.interactions || []).length,
          money(eventTotal(event)),
          event.note || '',
        ]);
      }
    }
    return '\uFEFF' + rows.map(line => line.map(csvCell).join(',')).join('\r\n');
  }

  // 全程使用 UTC 做日历运算，避免设备本地夏令时或时区切换造成日期偏移
  function createUtcDate(year, month, day) {
    const date = new Date(0);
    date.setUTCHours(0, 0, 0, 0);
    date.setUTCFullYear(year, month - 1, day);
    return date;
  }

  function formatUtcDate(date) {
    const year = date.getUTCFullYear();
    if (year < 1 || year > 9999) throwValidationError('日期范围超出 0001 至 9999 年');
    return String(year).padStart(4, '0') + '-' + String(date.getUTCMonth() + 1).padStart(2, '0') + '-' + String(date.getUTCDate()).padStart(2, '0');
  }

  function periodRange(periodKind, anchorDate) {
    if (periodKind === 'all') return { start: '', end: '', label: '全部时间', previousStart: '', previousEnd: '' };
    validDate(anchorDate);
    const [year, month, day] = anchorDate.split('-').map(Number);
    let start, end, previousStart, previousEnd, label;
    if (periodKind === 'week') {
      const weekday = (createUtcDate(year, month, day).getUTCDay() + 6) % 7;
      start = createUtcDate(year, month, day - weekday);
      end = createUtcDate(year, month, day - weekday + 6);
      previousStart = createUtcDate(year, month, day - weekday - 7);
      previousEnd = createUtcDate(year, month, day - weekday - 1);
      label = formatUtcDate(start) + ' 至 ' + formatUtcDate(end);
    } else if (periodKind === 'month') {
      start = createUtcDate(year, month, 1);
      end = createUtcDate(year, month + 1, 0);
      previousStart = createUtcDate(year, month - 1, 1);
      previousEnd = createUtcDate(year, month, 0);
      label = year + '年' + month + '月';
    } else if (periodKind === 'quarter') {
      const quarter = Math.floor((month - 1) / 3);
      start = createUtcDate(year, quarter * 3 + 1, 1);
      end = createUtcDate(year, quarter * 3 + 4, 0);
      previousStart = createUtcDate(year, quarter * 3 - 2, 1);
      previousEnd = createUtcDate(year, quarter * 3 + 1, 0);
      label = year + '年第' + (quarter + 1) + '季度';
    } else if (periodKind === 'year') {
      start = createUtcDate(year, 1, 1);
      end = createUtcDate(year, 12, 31);
      previousStart = createUtcDate(year - 1, 1, 1);
      previousEnd = createUtcDate(year - 1, 12, 31);
      label = year + '年';
    } else {
      throwValidationError('不支持的统计周期');
    }
    return {
      start: formatUtcDate(start),
      end: formatUtcDate(end),
      label,
      previousStart: formatUtcDate(previousStart),
      previousEnd: formatUtcDate(previousEnd),
    };
  }

  function mergeStates(current, incoming) {
    const state = validateState(current);
    const imported = validateState(incoming);
    let added = 0;
    let conflicts = 0;
    let skipped = 0;
    let memberConflicts = 0;
    let membersAdded = 0;

    const profilesById = new Map(state.members.map(profile => [profile.id, profile]));
    for (const profile of imported.members) {
      if (!profilesById.has(profile.id)) {
        state.members.push(profile);
        profilesById.set(profile.id, profile);
        membersAdded++;
      } else if (serializeCanonical(profilesById.get(profile.id)) !== serializeCanonical(profile)) {
        memberConflicts++;
      }
    }

    const eventsById = new Map(state.records.map(event => [event.id, event]));
    for (const event of imported.records) {
      if (eventsById.has(event.id)) {
        if (serializeCanonical(eventsById.get(event.id)) === serializeCanonical(event)) skipped++;
        else conflicts++;
      } else {
        state.records.push(event);
        eventsById.set(event.id, event);
        added++;
      }
    }

    // 合并时保留当前配置与预算，仅增量补充新增事务所、团体档案及未知扩展字段
    if (Array.isArray(imported.config.organizers)) {
      state.config.organizers = names([...(state.config.organizers || []), ...imported.config.organizers]);
    }
    if (Array.isArray(imported.config.organizer_profiles)) {
      const existingOrgNames = new Set((state.config.organizer_profiles || []).map(profile => profile.name));
      const addedOrgs = imported.config.organizer_profiles.filter(profile => !existingOrgNames.has(profile.name));
      if (addedOrgs.length) state.config.organizer_profiles = [...(state.config.organizer_profiles || []), ...addedOrgs];
    }
    if (Array.isArray(imported.config.group_profiles)) {
      const existingGroupNames = new Set((state.config.group_profiles || []).map(profile => profile.name));
      const addedGroups = imported.config.group_profiles.filter(profile => !existingGroupNames.has(profile.name));
      if (addedGroups.length) state.config.group_profiles = [...(state.config.group_profiles || []), ...addedGroups];
    }
    for (const [key, value] of Object.entries(imported)) if (!hasOwn(state, key)) state[key] = value;
    for (const [key, value] of Object.entries(imported.config)) if (!hasOwn(state.config, key)) state.config[key] = value;
    for (const [key, value] of Object.entries(imported.assets)) if (!hasOwn(state.assets, key)) state.assets[key] = value;

    return { state: validateState(state), added, conflicts, skipped, membersAdded, memberConflicts };
  }

  return {
    FORMAT,
    SCHEMA_VERSION,
    APP_VERSION,
    createEmptyState,
    budgetForMonth,
    entitySpendingSummary,
    admission,
    memberSummary,
    groupSummary,
    ticketSummary,
    calendarSummary,
    annualSummary,
    legacyMemberId,
    participantIds,
    linkedMemberIds,
    itemGroups,
    resolveMember,
    memberLabel,
    memberGroups,
    renameMember,
    mergeMember,
    isPhysicalLocation,
    isGroupItem,
    isPhone,
    benefitTypes,
    benefitLabel,
    presetPrice,
    names,
    participants,
    itemName,
    memberCatalog,
    groupCatalog,
    organizerCatalog,
    organizerProfile,
    groupProfile,
    saveOrganizerProfile,
    saveGroupProfile,
    renameOrganizer,
    renameGroup,
    setOrganizerEvents,
    setOrganizerGroups,
    memberMetrics,
    eventOrganizers,
    isGroupHost,
    rankedMembers,
    rankedGroups,
    rankedOrganizers,
    rankedHosts,
    rankedTicketTypes,
    renameLocation,
    buildCsv,
    identityGroups,
    preferredIdentity,
    interactionGroups,
    interactionRows,
    cents,
    amount,
    money,
    quantity,
    validDate,
    kind,
    form,
    count,
    itemTotal,
    eventTotal,
    stats,
    parseBackup,
    validateState,
    mergeStates,
    search,
    filterRecords,
    periodRange,
    frequent,
    prices,
    clone,
  };
});
