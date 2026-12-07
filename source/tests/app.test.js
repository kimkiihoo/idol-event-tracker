'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const base = path.resolve(__dirname, '../app/src/main/assets/www');
const C = require(path.join(base, 'core.js'));
const decode = text => String(text).replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

// Small event/field DOM adapter, not a browser renderer. The app is executed
// unchanged; tests operate its public controls, never export private functions.
class MiniNode {
  constructor(doc, tag, attrs = {}, parent = null) {
    this.doc = doc; this.tagName = tag.toUpperCase(); this.attrs = attrs;
    this.parent = parent; this.value = attrs.value || ''; this.style = {};
    this.listeners = {}; this._html = ''; this._text = ''; this.dataset = {}; this.open = Object.hasOwn(attrs, 'open');
    this.classes = new Set((attrs.class || '').split(/\s+/).filter(Boolean));
    this.classList = { contains: name => this.classes.has(name), add: name => this.classes.add(name), remove: name => this.classes.delete(name), toggle: (name, force) => { const active = force == null ? !this.classes.has(name) : force; active ? this.classes.add(name) : this.classes.delete(name); return active; } };
    for (const [key, value] of Object.entries(attrs)) if (key.startsWith('data-')) this.dataset[key.slice(5).replace(/-([a-z])/g, (_, x) => x.toUpperCase())] = value;
    doc.nodes.push(this);
  }
  set value(value) { this._value=String(value); }
  get value() { return this._value||''; }
  contains(node) { for (let n = node; n; n = n.parent) if (n === this) return true; return false; }
  set innerHTML(html) { this.doc.nodes = this.doc.nodes.filter(n => n === this || !this.contains(n)); this._html = String(html); this._text = ''; this.doc.parse(this, this._html); }
  get innerHTML() { return this._html; }
  insertAdjacentHTML(position,html){this._html=position==='afterbegin'?String(html)+this._html:this._html+String(html);this.doc.parse(this,String(html));}
  set textContent(text) { this._text = String(text); }
  get textContent() { return this._text || decode(this._html.replace(/<[^>]*>/g, '')); }
  get innerText() { return this.textContent; }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  closest(selector) { for (let n = this; n; n = n.parent) if (this.doc.matches(n, selector)) return n; return null; }
  dispatch(type) { for (const fn of this.listeners[type] || []) fn({ target: this, preventDefault() {}, stopPropagation() {} }); if (type === 'click') { for (let p = this; p; p = p.parent) if (typeof p.onclick === 'function') p.onclick({ target: this, preventDefault() {}, stopPropagation() {} }); } }
  click() { this.dispatch('click'); }
  focus() { this.doc.activeElement = this; this.dispatch('focus'); }
  scrollIntoView() {}
  querySelector(selector) { return this.doc.find(selector, this)[0] || null; }
  querySelectorAll(selector) { return this.doc.find(selector, this); }
}
class MiniDocument {
  constructor() {
    this.nodes = []; this.documentElement = { dataset: {}, style: { setProperty() {} } }; this.body = new MiniNode(this, 'body');new MiniNode(this,'header',{class:'app-header'},this.body);
    for (const id of ['main', 'modal-title', 'modal-body', 'modal-close', 'add-event', 'toast']) new MiniNode(this, id.includes('close') || id === 'add-event' ? 'button' : 'div', { id }, this.body);
    new MiniNode(this, 'div', { id: 'modal', class: 'hidden' }, this.body);
    new MiniNode(this, 'button', { id: 'modal-back', class: 'icon hidden' }, this.body);
    new MiniNode(this, 'div', { id: 'photo-lightbox', class: 'lightbox hidden' }, this.body);
    const prog = new MiniNode(this, 'div', { id: 'progress-overlay', class: 'progress-overlay hidden' }, this.body);
    new MiniNode(this, 'div', { id: 'progress-title' }, prog);
    new MiniNode(this, 'div', { id: 'progress-detail' }, prog);
    new MiniNode(this, 'div', { id: 'progress-bar' }, prog);
    new MiniNode(this, 'div', { class: 'sheet' }, this.body);
    const nav = new MiniNode(this, 'nav', { id: 'nav' }, this.body);
    for (const tab of ['home', 'records', 'stats', 'photos', 'backup']) new MiniNode(this, 'button', { 'data-tab': tab }, nav);
  }
  matches(node, selector) {
    if (selector.startsWith('#')) return node.attrs.id === selector.slice(1);
    if (selector.startsWith('.')) return node.classes.has(selector.slice(1));
    const attr = /^\[([^=\]]+)(?:=["']?([^"'\]]+)["']?)?\]$/.exec(selector);
    if (attr) return Object.hasOwn(node.attrs, attr[1]) && (attr[2] == null || node.attrs[attr[1]] === attr[2]);
    return node.tagName.toLowerCase() === selector;
  }
  find(selector, within) {
    const parts = selector.trim().split(/\s+/), last = parts.pop();
    return this.nodes.filter(node => (!within || within.contains(node)) && this.matches(node, last) && parts.every(part => { for (let p = node.parent; p; p = p.parent) if (this.matches(p, part)) return true; return false; }));
  }
  getElementById(id){return this.querySelector('#'+id);}
  querySelector(selector) { return this.find(selector)[0] || null; }
  querySelectorAll(selector) { return this.find(selector); }
  parse(parent, html) {
    let scope = parent;
    for (const match of html.matchAll(/<(\/?[a-z][a-z0-9-]*)\b([^>]*)>/gi)) {
      if (match[1].toLowerCase() === '/section') { scope = parent; continue; }
      if (match[1].startsWith('/')) continue;
      const attrs = {};
      for (const a of match[2].matchAll(/([\w-]+)(?:="([^"]*)"|='([^']*)')?/g)) attrs[a[1]] = decode(a[2] ?? a[3] ?? '');
      if (match[1].toLowerCase() !== 'details' && !attrs.id && !Object.keys(attrs).some(k => k.startsWith('data-'))) continue;
      const node = new MiniNode(this, match[1], attrs, scope);
      if (match[1].toLowerCase() === 'section' && attrs.id === 'idol-stats') scope = node;
      const rest = html.slice(match.index + match[0].length);
      if (match[1] === 'textarea') node.value = decode(rest.split('</textarea>')[0]);
      if (match[1] === 'select') {
        const options = rest.split('</select>')[0];
        const chosen = /<option\b[^>]*value="([^"]*)"[^>]*\bselected[^>]*>/.exec(options) || /<option\b[^>]*value="([^"]*)"[^>]*>/.exec(options);
        node.value = chosen ? decode(chosen[1]) : '';
      }
    }
  }
}
function fixture(records) { return { ...C.createEmptyState(), records }; }
function event(id = 'event-1', interactions = []) { return { id, date: '2026-10-28', event_type: 'performance', event_name: '测试演出', city: '测试城市', venue: '测试场地', ticket_fee: 0, drink_fee: 0, interactions }; }
function launch(input, options = {}) {
  const document = new MiniDocument(), writes = [], exports = [], csvExports = [], appearances = [], confirms = [], photoRequests=[], photoLimits=[], photoAllowVideos=[], savedPhotos=[], playedVideos=[];
  let cleanupCalls = 0;
  const snapshots = Array.isArray(options.snapshots) ? options.snapshots : [];
  const snapshotData = options.snapshotData || {};
  const bridge = {
    readState: () => JSON.stringify(input),
    pickPhoto: token=>{photoRequests.push(token);photoLimits.push(1);photoAllowVideos.push(false);},
    pickPhotos: (token,max)=>{photoRequests.push(token);photoLimits.push(max);photoAllowVideos.push(false);},
    pickMedia: (token,max,allowVideo)=>{photoRequests.push(token);photoLimits.push(max);photoAllowVideos.push(!!allowVideo);},
    playVideo: (src,title)=>playedVideos.push({src,title}),
    savePhotoToGallery: src=>savedPhotos.push(src),
    lastExportTime:()=>options.lastExportTime||0,
    writeState: text => { writes.push(JSON.parse(text)); return '{"ok":true}'; },
    exportBackup: text => { if (Buffer.byteLength(text) > 50 * 1024 * 1024) throw new Error('数据超过 10 MB'); exports.push(text); },
    exportCsv: (content, filename) => { csvExports.push({ filename, content }); return '{"ok":true}'; },
    setSystemAppearance: mode => appearances.push(mode),
    listSnapshots: () => JSON.stringify(snapshots),
    readSnapshot: id => snapshotData[id] || '',
    getStorageStats: () => JSON.stringify(options.storageStats || { ok: true, imageCount: 2, videoCount: 1, totalBytes: 4096, unusedCount: 1, unusedBytes: 1024, gcSafe: true }),
    cleanupUnusedMedia: () => { cleanupCalls++; return JSON.stringify(options.cleanupResult || { ok: true, removedCount: 1, freedBytes: 1024 }); },
    readPreviousState: () => options.previous || '', importBackup() {}
  };
  let sequence=0;
  const sandbox = { document, AndroidBridge: bridge, console, confirm: msg => { confirms.push(msg); return options.confirmResult !== undefined ? !!options.confirmResult : true; }, setTimeout: () => 1, clearTimeout() {}, scrollY: 0, scrollTo(x, y) { sandbox.scrollY = Number(y) || 0; }, crypto: { randomUUID: () => '01234567-89ab-cdef-0123-'+String(++sequence).padStart(12,'0') } };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(base, 'core.js'), 'utf8'), sandbox);
  if (options.loadPinyin) vm.runInContext(fs.readFileSync(path.join(base, 'pinyin.js'), 'utf8'), sandbox);
  // Statistics rendering has its own tests. This widget invokes the exact
  // public callback the real ranked-name button uses, with core-derived names.
  sandbox.IdolStats = {
    render: () => '<button id="review-ranked-name">查看成员</button>',
    renderFootprints: () => '',
    bind: ctx => document.querySelector('#review-ranked-name')?.addEventListener('click', () => { const row = ctx.C.stats(ctx.records).ranking[0]; ctx.onMember(row.name, row.kind); })
  };
  if (options.realStats) vm.runInContext(fs.readFileSync(path.join(base, 'stats-ui.js'), 'utf8'), sandbox);
  vm.runInContext(fs.readFileSync(path.join(base, 'people.js'), 'utf8'), sandbox);
  for(const name of ['extras.js','photos.js'])vm.runInContext(fs.readFileSync(path.join(base,name),'utf8'),sandbox);
  vm.runInContext(fs.readFileSync(path.join(base, 'app.js'), 'utf8'), sandbox);
  const get = selector => { const node = document.querySelector(selector); assert.ok(node, 'Missing control: ' + selector); return node; };
  return { document, sandbox, writes, exports, csvExports, appearances, confirms, getCleanupCalls: () => cleanupCalls, photoRequests, photoLimits, photoAllowVideos, savedPhotos, playedVideos, get, click: selector => get(selector).click() };
}

test('UI export preserves a valid near-limit state without pretty-print expansion', () => {
  const item = { id: 'item-a', type: 'cheki', cheki_type: 'individual', member: '甲', benefit_format: 'cheki', price_per_ticket: 1, tickets: 1, total_cost: 1, note: '备注' };
  const records = Array.from({ length: 22000 }, (_, i) => ({ ...event('id-' + i, [item]), created_at: '2026-10-28T12:00:00' }));
  const input = fixture(records);
  assert.ok(Buffer.byteLength(JSON.stringify(input)) < 10 * 1024 * 1024);
  assert.ok(Buffer.byteLength(JSON.stringify(input, null, 2)) > 10 * 1024 * 1024);
  const app = launch(input);
  app.click('#nav [data-tab=backup]'); app.click('#export-full');
  assert.equal(app.exports.length, 1, 'valid saved data must remain exportable');
  assert.ok(Buffer.byteLength(app.exports[0]) < 50 * 1024 * 1024);
  assert.equal(JSON.parse(app.exports[0]).records.length, records.length);
});

test('numeric legacy member names open the same totals shown by rankings', () => {
  const app = launch(fixture([event('numeric-member', [{ type: 'individual', member: 42, tickets: 1, total_cost: 10 }])]));
  app.click('#nav [data-tab=records]'); app.click('[data-period=all]'); app.click('#nav [data-tab=stats]'); app.click('[data-stats-section=overview]'); app.click('[data-period=all]'); app.click('#review-ranked-name');
  assert.match(app.get('#modal-body').innerHTML, /1 张/);
  assert.match(app.get('#modal-body').innerHTML, /¥10\.00/);
});

test('backup and detail UI contain no image controls or image retention claims', () => {
  const input = fixture([event('old-picture', [{ type: 'individual', member: '测试成员', tickets: 1, total_cost: 10, image: 'legacy.jpg' }])]);
  input.assets = { images: { 'legacy.jpg': 'data:image/jpeg;base64,AAAA' } };
  const app = launch(input);
  app.click('[data-event]');
  assert.doesNotMatch(app.get('#modal-body').innerHTML, /<img\b|附图|记录附图/);
  app.click('#modal-close'); app.click('#nav [data-tab=backup]');
  assert.doesNotMatch(app.get('#main').innerHTML, /张图片|包含图片|预算与图片|活动和图片/);
  app.click('#export-full');
  const exported = app.exports[0];
  assert.ok(exported);
  assert.doesNotMatch(exported, /legacy\.jpg|data:image/);
});


test('editing notes keeps discounted totals; changing quantity updates only the same activity', () => {
  const app = launch(fixture([event('discounted', [{ id: 'discount-item', type: 'cheki', cheki_type: 'individual', member: '测试成员', benefit_format: 'cheki', price_per_ticket: 50, tickets: 2, total_cost: 90, note: '原备注' }])]));
  app.click('[data-event]'); app.click('[data-edit-item]');
  app.get('#i-note').value = '修改备注'; app.click('#save-item');
  assert.equal(app.writes.at(-1).records[0].interactions[0].total_cost, 90);
  app.click('[data-edit-item]'); app.get('#i-qty').value = '3'; app.get('#i-qty').dispatch('input'); app.click('#save-item');
  const saved = app.writes.at(-1);
  assert.equal(saved.records.length, 1); assert.equal(saved.records[0].id, 'discounted');
  assert.equal(saved.records[0].interactions[0].total_cost, 150);
  assert.equal(saved.records[0].interactions[0].id, 'discount-item');
});

test('invalid backup does not write data and a damaged startup can restore the previous state', () => {
  const current = fixture([event('preserved')]);
  const app = launch(current);
  app.sandbox.onNativeImport('{"records":42}');
  assert.equal(app.writes.length, 0);
  app.click('#nav [data-tab=backup]'); app.click('#export-full');
  assert.equal(JSON.parse(app.exports[0]).records[0].id, 'preserved');
  const recovering = launch({ __storageError: '主数据损坏' }, { previous: JSON.stringify(current) });
  recovering.click('#error-previous');
  assert.equal(recovering.writes.length, 0, 'preview must not change data');
  recovering.click('#replace-import');
  assert.equal(recovering.writes.length, 1);
  assert.equal(recovering.writes[0].records[0].id, 'preserved');
  assert.doesNotMatch(recovering.get('#main').innerHTML, /数据需要恢复/);
});


test('custom activity names survive Chinese composition without native suggestion popups', () => {
  const app = launch(fixture([event()]));
  app.click('#add-event');
  const name = app.get('#e-name');
  assert.equal(name.attrs.list, undefined);
  assert.equal(name.attrs.autocomplete, 'off');
  assert.doesNotMatch(app.get('#modal-body').innerHTML, /<datalist|\slist=/);
  assert.equal(app.document.querySelector('#event-names-picker'),null);
  name.focus(); name.dispatch('compositionstart');
  name.value = 'xin huo dong'; name.dispatch('input');
  assert.equal(name.value, 'xin huo dong');
  name.value = '新活动 自定义名称'; name.dispatch('compositionend'); name.dispatch('input');
  assert.equal(app.writes.length, 0);
  app.click('#save-event');
  const saved = app.writes.at(-1);
  assert.equal(saved.records.length, 2);
  assert.equal(saved.records.find(row => row.id !== 'event-1').event_name, '新活动 自定义名称');
});

test('activity name is free text without a history picker',()=>{
 const app=launch(fixture([event()]));app.click('#add-event');
 assert.equal(app.document.querySelector('#event-names-picker'),null);
 app.get('#e-name').value='自定义新名称';app.click('#save-event');
 assert.equal(app.writes.at(-1).records.find(row=>row.id!=='event-1').event_name,'自定义新名称');
});

test('city history refreshes venue choices and item history still triggers matching price suggestions', () => {
  const app = launch(fixture([event('event-1', [{type:'cheki',member:'示例成员',tickets:1,price_per_ticket:25,total_cost:25}])]));
  app.click('#add-event');
  app.click('#cities [data-history-index]');
  assert.equal(app.get('#e-city').value, '测试城市');
  app.click('#venues [data-history-index]');
  assert.equal(app.get('#e-venue').value, '测试场地');
  app.click('#modal-close'); app.click('[data-event]'); app.click('#add-item');
  assert.equal(app.get('#i-name').attrs.list, undefined);
  app.click('#names [data-history-index]');
  assert.equal(app.get('#i-name').value, '示例成员');
  app.click('[data-price]');
  app.click('#save-item');
  assert.equal(app.writes.at(-1).records[0].interactions.length, 2);
  assert.equal(app.writes.at(-1).records[0].interactions[1].total_cost, 25);
});


test('member profile editor persists social accounts, multiple groups, color and avatar via normal controls', () => {
  const app=launch(fixture([event('event-1',[{member:'甲',tickets:1,total_cost:10}])]));
  app.click('#nav [data-tab=stats]');app.click('[data-stats-section=members]');app.click('[data-period=all]');
  app.click('[data-member-profile]');app.click('#edit-profile');
  app.get('#profile-r').value='18';app.get('#profile-g').value='52';app.get('#profile-b').value='86';app.get('#profile-groups').value='团A，团B';
  app.click('#add-social');app.get('#social-platform-0').value='自选平台';app.get('#social-account-0').value='自选账号';
  app.sandbox.onNativeAvatar(app.get('#save-profile').dataset.token,'data:image/png;base64,AAAA');
  app.click('#save-profile');
  const saved=app.writes.at(-1);
  assert.equal(saved.members[0].avatar,'data:image/png;base64,AAAA');
  assert.equal(saved.members[0].groups.join(','),'团A,团B');
  assert.equal(saved.members[0].social_accounts[0].account,'自选账号');assert.equal(saved.members[0].color,'#123456');
  app.click('[data-stats-section=groups]');assert.equal(app.document.querySelector('[data-group-profile]'),null);
  app.click('#nav [data-tab=records]');app.click('[data-period=all]');app.click('[data-event]');app.click('[data-edit-item]');
  app.get('#item-identities-role-0').value='团A';app.click('#save-item');
  assert.equal(app.writes.at(-1).records[0].interactions[0].participant_groups[0].group,'团A');
});

test('multi-photo editor and statistics member filter preserve shared identity and money', () => {
  const app=launch(fixture([event()]));
  app.click('[data-event]');app.click('#add-item');
  app.get('#i-kind').value='multi';app.get('#i-kind').dispatch('change');
  app.get('#i-name').value='甲，乙';app.get('#i-name').dispatch('input');
  app.get('#i-price').value='10.01';app.get('#i-price').dispatch('input');
  app.get('#i-shot').value='2026-10-28';app.click('#save-item');
  const saved=app.writes.at(-1);
  assert.equal(saved.records[0].interactions[0].members.join(','),'甲,乙');
  assert.equal(saved.records[0].interactions[0].total_cost,10.01);
  app.click('#modal-close');app.click('#nav [data-tab=stats]');app.click('[data-stats-section=photos]');app.click('[data-period=all]');
  app.get('#photo-member').value='乙';app.get('#photo-member').dispatch('change');
  assert.match(app.get('#photo-results').innerHTML,/甲 \/ 乙/);
  assert.match(app.get('#photo-results').innerHTML,/2026-10-28/);assert.doesNotMatch(app.get('#photo-results').innerHTML,/19:30/);
  assert.match(app.get('#photo-results').innerHTML,/¥10.01/);
});


test('statistics enters members with tabs and Android back returns home',()=>{
 const app=launch(fixture([]));app.click('#nav [data-tab=stats]');
 assert.ok(app.document.querySelector('#member-results'));
 assert.equal(app.document.querySelectorAll('[data-stats-section]').length,5);
 assert.equal(app.sandbox.onNativeBack(),true);
 assert.match(app.get('#main').innerHTML,/本月手账/);
});


test('event organizers and multiple lineups are separate from notes and can be selected across modules',()=>{
 const initial=fixture([event('old')]);initial.members=[{name:'成员甲',groups:['档案团'],color:'#FFFFFF'}];
 const app=launch(initial);app.click('#add-event');
 assert.equal(app.document.querySelector('#event-names-picker'),null);
 app.get('#e-name').value='新演出';app.get('#e-organizer').value='新事务所';
 app.click('#performers [data-history-index]');
 app.get('#e-performing').value+='，新团';app.get('#e-note').value='独立备注';app.click('#save-event');
 const latest=app.writes.at(-1).records.find(row=>row.id!=='old');
 assert.equal(latest.organizer,'新事务所');assert.equal(latest.performing_groups.join(','),'档案团,新团');assert.equal(latest.note,'独立备注');
 app.click('#modal-close');app.click('#nav [data-tab=stats]');app.click('[data-stats-section=members]');app.click('#add-profile');
 assert.match(app.get('#profile-group-history').innerHTML,/新团/);
 assert.equal(app.document.querySelectorAll('[data-cheer-color]').length,11);
 assert.equal(app.get('#profile-color').value,'#FFFFFF');
 assert.equal(app.document.querySelector('#social-platform-0'),null);
 app.click('[data-cheer-color="#7EDFFF"]');assert.equal(app.get('#profile-color').value,'#7EDFFF');
 app.get('#profile-name').value='新成员';app.click('#profile-group-history [data-history-index]');app.click('#save-profile');
 assert.equal(app.writes.at(-1).members.find(row=>row.name==='新成员').groups.length,1);
 app.click('[data-stats-section=photos]');assert.equal(app.get('#photo-member').value,'');
});

test('records and statistics hide shared header while record filters preserve their intersection',()=>{
 const input=fixture([event('one',[{member:'甲',total_cost:1}]),{...event('two',[{member:'乙',total_cost:2}]),organizer:'主办乙'}]);
 const app=launch(input);app.click('#nav [data-tab=records]');app.click('[data-period=all]');
 assert.equal(app.document.querySelector('.app-header').classList.contains('hidden'),true);
 app.get('#record-organizer').value='主办乙';app.get('#record-organizer').dispatch('change');
 app.get('#record-member').value='甲';app.get('#record-member').dispatch('change');
 assert.match(app.get('#records-results').innerHTML,/共 0 条/);
 app.get('#record-member').value='乙';app.get('#record-member').dispatch('change');assert.match(app.get('#records-results').innerHTML,/共 1 条/);
 app.click('#nav [data-tab=stats]');assert.ok(app.document.querySelector('#member-results'));
 assert.doesNotMatch(app.get('#main').innerHTML,/统计与回顾/);
 app.click('#nav [data-tab=home]');assert.equal(app.document.querySelector('.app-header').classList.contains('hidden'),false);
 assert.doesNotMatch(app.get('#main').innerHTML,/MY IDOL JOURNAL|每次相见，都值得记下/);
});

test('member ranking defaults to full-history photo counts and profile social rows are removable',()=>{
 const input=fixture([{...event('old',[{member:'甲',tickets:3,total_cost:100}]),date:'2026-01-01'},{...event('new',[{member:'乙',tickets:3,total_cost:30}]),date:'2026-11-10'}]);
 const app=launch(input);app.click('#nav [data-tab=stats]');app.click('[data-stats-section=members]');
 assert.ok(app.get('#member-results').innerHTML.indexOf('data-member-profile="乙"')<app.get('#member-results').innerHTML.indexOf('data-member-profile="甲"'));
 app.get('#member-order').value='cost';app.get('#member-order').dispatch('change');
 assert.ok(app.get('#member-results').innerHTML.indexOf('data-member-profile="甲"')<app.get('#member-results').innerHTML.indexOf('data-member-profile="乙"'));
 app.click('[data-member-profile]');app.click('#edit-profile');app.click('#add-social');
 app.get('#social-platform-0').value='自选平台';app.get('#social-account-0').value='账号';app.click('[data-remove-social]');
 app.click('#save-profile');assert.equal(app.writes.at(-1).members[0].social_accounts.length,0);
});

test('statistics tab order and default periods follow the selected section',()=>{
 const app=launch(fixture([]));app.click('#nav [data-tab=stats]');
 assert.ok(app.document.querySelector('#member-results'));
 assert.equal(app.get('[data-period=all]').classList.contains('active'),true);
 assert.deepEqual(app.document.querySelectorAll('[data-stats-section]').map(node=>node.dataset.statsSection),['overview','members','photos','groups','footprints']);
 for(const section of ['overview','photos','groups','footprints','members']){
  app.click('[data-stats-section='+section+']');
  assert.equal(app.get('[data-period='+(section==='overview'?'month':'all')+']').classList.contains('active'),true);
  app.click('[data-period=year]');
 }
 assert.equal(app.document.querySelector('#member-content'),null);
 assert.equal(app.document.querySelector('#member-scope'),null);
});

test('member metrics include all benefits and follow the top date controls',()=>{
 const input=fixture([{...event('old',[{member:'甲',benefit_format:'homework',tickets:3,total_cost:120}]),date:'2026-01-01'},event('theme',[{member:'乙',benefit_format:'theme',tickets:1,total_cost:60}])]);
 const app=launch(input);app.click('#nav [data-tab=stats]');
 assert.equal(app.get('[data-member-profile]').dataset.memberProfile,'甲');
 app.click('[data-member-profile]');assert.match(app.get('#modal-body').innerHTML,/宿题\/主题/);assert.match(app.get('#modal-body').innerHTML,/¥120.00/);app.click('#modal-close');
 app.click('[data-period=custom]');app.get('#range-start').value='2026-10-01';app.get('#range-start').dispatch('change');app.get('#range-end').value='2026-10-31';app.get('#range-end').dispatch('change');
 assert.equal(app.get('[data-member-profile]').dataset.memberProfile,'乙');
 assert.equal(app.document.querySelector('[data-member-profile=甲]'),null);
});

test('joint organizer editing appends history choices and places venue fees before organizers',()=>{
 const input=fixture([{...event(),organizer:'主办乙'}]);const app=launch(input);app.click('#add-event');
 const html=app.get('#modal-body').innerHTML;
 for(const id of ['e-city','e-venue','e-ticket','e-drink'])assert.ok(html.indexOf('id="'+id+'"')<html.indexOf('id="e-organizer"'));
 app.get('#e-name').value='联合公演';app.get('#e-organizer').value='主办甲';app.click('#organizers [data-history-index]');app.click('#save-event');
 const saved=app.writes.at(-1).records.find(e=>e.id!=='event-1');
 assert.equal(saved.organizers.join(','),'主办甲,主办乙');
 app.click('#modal-close');app.click('#nav [data-tab=records]');app.click('[data-period=all]');
 for(const name of saved.organizers){app.get('#record-organizer').value=name;app.get('#record-organizer').dispatch('change');assert.match(app.get('#records-results').innerHTML,/联合公演/);}
});

test('multi-photo identities save individually and activity changes synchronize every interaction',()=>{
 const input=fixture([event('identity',[{id:'old',member:'甲',tickets:1,total_cost:20}])]);input.members=[{name:'甲',groups:['团A','团B']},{name:'乙',groups:['团A']}];
 const app=launch(input);app.click('[data-event]');app.click('#add-item');app.get('#i-kind').value='multi';app.get('#i-kind').dispatch('change');app.get('#i-name').value='甲，乙';app.get('#i-name').dispatch('input');
 assert.equal(app.get('#item-identities-role-0').value,'团A');assert.equal(app.get('#item-identities-role-1').value,'团A');
 app.get('#item-identities-role-0').value='团B';app.get('#i-price').value='60';app.get('#i-price').dispatch('input');app.click('#save-item');
 let saved=app.writes.at(-1);assert.equal(saved.records[0].interactions[0].participant_groups[0].group,'团A');
 assert.equal(saved.records[0].interactions[1].participant_groups[1].group,'团A');
 app.click('#edit-basics');app.get('#event-identities-role-0').value='团A';app.click('#save-event');
 saved=app.writes.at(-1);assert.equal(saved.records[0].interactions[0].participant_groups[0].group,'团A');assert.equal(saved.records[0].interactions[1].participant_groups[0].group,'团B');
 assert.match(app.get('#modal-body').innerHTML,/甲（团A）/);
 app.click('#modal-close');app.click('#nav [data-tab=stats]');app.click('[data-member-profile="甲"]');app.click('#edit-profile');app.get('#profile-name').value='新甲';app.click('#save-profile');
 saved=app.writes.at(-1);assert.equal(saved.records[0].member_roles[0].member,'新甲');for(const item of saved.records[0].interactions)assert.ok(item.participant_groups.some(role=>role.member==='新甲'));
 app.click('#nav [data-tab=backup]');app.click('#export-full');assert.equal(JSON.parse(app.exports.at(-1)).records[0].member_roles[0].member,'新甲');
});

test('group list sorts by interaction row count independently of amount or ticket quantity',()=>{
 const input=fixture([event('groups',[
  {type:'group',group_name:'金额高',tickets:100,total_cost:1000},
  {type:'group',group_name:'互动多',tickets:1,total_cost:1},
  {type:'group',group_name:'互动多',tickets:1,total_cost:1}
 ])]);const app=launch(input);app.click('#nav [data-tab=stats]');app.click('[data-stats-section=groups]');
 assert.equal(app.get('[data-group-profile]').dataset.groupProfile,'互动多');
});

test('home overview detail amounts counts and pagination agree with summary metrics',()=>{
 const date=new Date(),month=date.getFullYear()+'-'+String(date.getMonth()+1).padStart(2,'0');
 const input=fixture([{...event('overview',[{member:'甲',tickets:2,total_cost:80},{type:'merch',item_name:'周边',quantity:3,total_cost:20}]),date:month+'-01',ticket_fee:30,drink_fee:10}]);
 const app=launch(input);
 for(const [kind,amount,count] of [['total','140.00','1 条'],['performances','140.00','1 条'],['benefits','80.00','2 张'],['merch','20.00','3 件'],['ticket','30.00','1 条'],['drink','10.00','1 条']]){
  app.click('[data-overview-detail='+kind+']');assert.ok(app.get('#modal-body').innerHTML.includes(amount));assert.ok(app.get('#modal-body').innerHTML.includes(count));app.click('#modal-close');
 }
 app.click('[data-overview-detail=benefits]');app.click('[data-detail-event]');assert.ok(app.document.querySelector('#add-item'));
});

test('one profile save renames every benefit format and participant across all historical activities',()=>{
 const formats=['cheki','signed','unsigned','online','homework','theme','other'];
 const records=formats.map((format,index)=>({...event('rename-'+index,[{id:'item-'+index,member:'旧名',benefit_format:format,tickets:index+1,total_cost:index+10}]),date:'2025-01-'+String(index+1).padStart(2,'0')}));
 records.push({...event('shared',[{cheki_type:'multi',members:['旧名','另一成员'],participant_groups:[{member:'旧名',group:'团A'}],tickets:1,total_cost:99}]),member_roles:[{member:'旧名',group:'团A'}]});
 const input=fixture(records);input.members=[{name:'旧名',groups:['团A']}];
 const baseline=C.stats(records);const app=launch(input);app.click('#nav [data-tab=stats]');app.click('[data-member-profile="旧名"]');app.click('#edit-profile');app.get('#profile-name').value='新名';app.click('#save-profile');
 const saved=app.writes.at(-1);assert.ok(saved);assert.equal(saved.records.flatMap(e=>e.interactions).filter(i=>C.participants(i).includes('新名')).length,8);
 assert.ok(saved.records.every(e=>e.interactions.every(i=>!C.participants(i).includes('旧名'))));
 assert.equal(C.stats(saved.records).total,baseline.total);assert.equal(C.stats(saved.records).ticketCount,baseline.ticketCount);
 assert.equal(saved.members[0].name,'新名');
 app.click('[data-member-profile="新名"]');assert.match(app.get('#modal-body').innerHTML,/8 条互动/);
});

test('statistics hides members and groups without interactions while zero-cost interactions remain visible',()=>{
 const input=fixture([event('free',[{member:'有记录',tickets:1,total_cost:0,affiliated_group:'有互动团'}])]);
 input.members=[{name:'有记录',groups:['有互动团']},{name:'无记录',groups:['空团']}];
 const app=launch(input);app.click('#nav [data-tab=stats]');
 assert.ok(app.document.querySelector('[data-member-profile=有记录]'));assert.equal(app.document.querySelector('[data-member-profile=无记录]'),null);
 app.click('[data-stats-section=groups]');assert.ok(app.document.querySelector('[data-group-profile=有互动团]'));assert.equal(app.document.querySelector('[data-group-profile=空团]'),null);
 app.click('[data-period=custom]');app.get('#range-start').value='2020-01-01';app.get('#range-start').dispatch('change');app.get('#range-end').value='2020-12-31';app.get('#range-end').dispatch('change');
 assert.equal(app.document.querySelector('[data-group-profile]'),null);
 app.click('[data-stats-section=members]');app.click('[data-period=custom]');assert.equal(app.document.querySelector('[data-member-profile]'),null);
});

test('editing an ambiguous legacy affiliation retains its data until an identity is selected',()=>{
 const input=fixture([event('legacy-identity',[{member:'甲',affiliated_groups:['团A','团B'],tickets:1,total_cost:50}])]);
 input.members=[{name:'甲',groups:['团A','团B']}];const app=launch(input);app.click('[data-event]');app.click('[data-edit-item]');app.get('#i-note').value='仅修改备注';app.click('#save-item');
 const saved=app.writes.at(-1);assert.equal(saved.records[0].interactions[0].affiliated_groups.join(','),'团A,团B');assert.equal(saved.records[0].member_roles[0].group,'团A');
});

test('homework activity type remains selectable and new theme cheki is an independent benefit format',()=>{
 const app=launch(fixture([]));app.click('#add-event');app.get('#e-type').value='theme_homework';app.get('#e-type').dispatch('change');app.get('#e-name').value='主题切订单';app.click('#save-event');
 assert.match(app.get('#modal-body').innerHTML,/宿题\/主题/);app.click('#add-item');assert.equal(app.get('#i-form').value,'theme');app.get('#i-name').value='甲';app.get('#i-name').dispatch('input');app.get('#i-price').value='60';app.get('#i-price').dispatch('input');app.click('#save-item');
 assert.equal(app.writes.at(-1).records[0].event_type,'theme_homework');assert.equal(app.writes.at(-1).records[0].interactions[0].benefit_format,'theme');
});

test('independent profile manager can create edit and archive members with no recorded interactions',()=>{
 const app=launch(fixture([]));app.click('#nav [data-tab=backup]');app.click('#backup-members');app.click('#manage-create');app.get('#profile-name').value='未互动成员';app.get('#profile-groups').value='团A，团B';app.click('#save-profile');
 const saved=app.writes.at(-1);assert.equal(saved.members[0].groups.join(','),'团A,团B');assert.ok(app.document.querySelector('[data-manage-member]'));
 app.click('[data-manage-member]');app.get('#profile-name').value='新名字';app.get('#profile-archived').value='archived';app.click('#save-profile');
 assert.equal(app.writes.at(-1).members[0].name,'新名字');assert.equal(app.writes.at(-1).members[0].archived,true);assert.ok(app.writes.at(-1).members[0].aliases.includes('未互动成员'));assert.match(app.get('#modal-body').innerHTML,/已归档/);
 app.click('#modal-close');assert.equal(app.document.querySelector('[data-member-profile]'),null);
});

test('same-name member creation works through profile management with distinct stable IDs',()=>{
 const app=launch(fixture([]));app.click('#nav [data-tab=backup]');app.click('#backup-members');
 for(const group of ['团A','团B']){app.click('#manage-create');app.get('#profile-name').value='同名';app.get('#profile-groups').value=group;app.click('#save-profile');}
 const saved=app.writes.at(-1);assert.equal(saved.members.length,2);assert.notEqual(saved.members[0].id,saved.members[1].id);assert.equal(app.document.querySelectorAll('[data-manage-member]').length,2);
});

test('identity dropdown excludes unrelated event lineups and follows the first profile group',()=>{
 const input=fixture([{...event('show',[{member:'甲',tickets:1,total_cost:10}]),performing_groups:['别人的团']}]);input.members=[{name:'甲',groups:['团A','团B']},{name:'乙',groups:['乙的团']}];
 const app=launch(input);app.click('[data-event]');app.click('[data-edit-item]');const html=app.get('#item-identities').innerHTML;
 assert.match(html,/<select/);assert.match(html,/团A/);assert.match(html,/团B/);assert.doesNotMatch(html,/别人的团|乙的团/);assert.equal(app.get('#item-identities-role-0').value,'团A');
});

test('custom benefit creation and price presets drive quick entry while keeping actual paid totals',()=>{
 const input=fixture([event('show')]);input.members=[{name:'甲',groups:['团A']}];const app=launch(input);app.click('#nav [data-tab=backup]');app.click('#backup-pricing');app.click('#add-benefit-type');app.get('#benefit-name').value='宽幅主题切';app.get('#benefit-photo').value='yes';app.click('#save-benefit');
 const type=app.writes.at(-1).config.benefit_types[0];assert.equal(type.counts_as_photo,true);
 app.click('#add-price');app.get('#preset-name').value='团A宽幅';app.get('#preset-target').value='团A';app.get('#preset-format').value='custom:'+type.id;app.get('#preset-price').value='88';app.click('#save-price');assert.equal(app.writes.at(-1).config.price_presets[0].price,88);
 app.click('#modal-close');app.click('#nav [data-tab=records]');app.click('[data-period=all]');app.click('[data-event]');app.click('#add-item');app.get('#i-name').value='甲';app.get('#i-name').dispatch('input');app.get('#i-form').value='custom:'+type.id;app.get('#i-form').dispatch('change');assert.equal(app.get('#i-price').value,'88.00');assert.equal(app.document.querySelector('#i-total'),null);
 app.get('#i-size').value='5';app.get('#i-signature').value='signed';assert.equal(app.document.querySelector('#i-themed'),null);app.get('#i-price').value='80';app.get('#i-price').dispatch('input');app.click('#save-item');
 const item=app.writes.at(-1).records[0].interactions[0];assert.equal(item.total_cost,80);assert.equal(item.photo_size,'5');assert.equal(item.signature,'signed');assert.equal(item.benefit_label,'宽幅主题切');
});

test('member quick entry keeps the chosen event supports consecutive saves and undo',()=>{
 const input=fixture([event('show',[{member:'甲',tickets:1,total_cost:10}])]);const app=launch(input);app.click('#nav [data-tab=stats]');app.click('[data-member-profile]');app.click('#quick-member');app.click('#quick-open');assert.equal(app.get('#i-name').value,'甲');assert.equal(app.document.querySelector('#save-next-item'),null);
 app.get('#i-price').value='20';app.get('#i-price').dispatch('input');app.click('#save-item');assert.equal(app.writes.at(-1).records[0].interactions.length,2);app.click('#undo-last-item');assert.equal(app.writes.at(-1).records[0].interactions.length,1);
});

test('free multi-ticket event details persist quantity ticket type and session without changing cheki counts',()=>{
 const app=launch(fixture([]));app.click('#add-event');app.get('#e-name').value='免费昼场';app.get('#e-ticket-status').value='free';app.get('#e-ticket-status').dispatch('change');app.get('#e-ticket-quantity').value='2';app.get('#e-ticket-type').value='女性票';app.get('#e-session').value='昼场';app.click('#save-event');
 const saved=app.writes.at(-1).records[0];assert.equal(saved.ticket_is_free,true);assert.equal(saved.ticket_quantity,2);assert.equal(saved.ticket_type,'女性票');assert.equal(saved.session,'昼场');assert.equal(saved.ticket_fee,0);assert.equal(C.stats([saved]).ticketCount,0);assert.match(app.get('#modal-body').innerHTML,/女性票/);
});

test('display and backup reminder settings persist with no update-check control',()=>{
 const app=launch(fixture([]));app.click('#nav [data-tab=backup]');app.click('#backup-preferences');app.get('#pref-theme').value='dark';app.get('#pref-font').value='1.3';app.click('#save-preferences');
 const settings=app.writes.at(-1).config;assert.equal(settings.theme,'dark');assert.equal(settings.font_scale,1.3);assert.equal(settings.backup_reminder_days,0);assert.doesNotMatch(app.get('#main').innerHTML,/检查更新/);
});

test('activity and cheki photo selection captions deletion and exports work through visible controls',()=>{
 const app=launch(fixture([event('show',[{member:'甲',tickets:1,total_cost:10}])]));app.click('[data-event]');app.click('#edit-basics');app.click('#event-photos-add');app.sandbox.onNativePhoto(app.photoRequests.at(-1),'data:image/png;base64,AAAA');app.get('#event-photos-caption-0').value='活动纪念';app.get('#event-photos-caption-0').dispatch('input');app.click('#save-event');assert.equal(app.writes.at(-1).records[0].attachments[0].caption,'活动纪念');
 app.click('[data-edit-item]');app.click('#item-photos-add');app.sandbox.onNativePhoto(app.photoRequests.at(-1),'data:image/jpeg;base64,AAAA');app.click('#save-item');assert.equal(app.writes.at(-1).records[0].interactions[0].attachments.length,1);assert.match(app.get('#modal-body').innerHTML,/data:image\/jpeg;base64,AAAA/);
 app.click('#modal-close');app.click('#nav [data-tab=backup]');app.click('#export-full');let exported=JSON.parse(app.exports.at(-1));assert.equal(exported.records[0].attachments.length,1);assert.equal(exported.records[0].interactions[0].attachments.length,1);
 app.click('#nav [data-tab=records]');app.click('[data-period=all]');app.click('[data-event]');app.click('[data-edit-item]');app.click('#item-photos [data-photo-remove]');app.click('#save-item');assert.equal(app.writes.at(-1).records[0].interactions[0].attachments.length,0);assert.equal(app.writes.at(-1).records[0].attachments.length,1);
});

test('changing only an old interaction identity keeps unknown unit price and actual paid total',()=>{
 const input=fixture([event('show',[{member:'甲',tickets:2,total_cost:61}])]);input.members=[{name:'甲',groups:['团A','团B']}];const app=launch(input);app.click('[data-event]');app.click('[data-edit-item]');app.get('#item-identities-role-0').value='团B';app.get('#item-identities').dispatch('change');app.click('#save-item');const saved=app.writes.at(-1).records[0].interactions[0];assert.equal(saved.total_cost,61);assert.equal(saved.participant_groups[0].group,'团B');
});

test('member merge UI combines two archives and keeps the shared event total',()=>{
 const input=fixture([event('show',[{member:'旧档案',tickets:1,total_cost:50},{member:'主档案',tickets:2,total_cost:100}])]);const app=launch(input);app.click('#nav [data-tab=stats]');app.click('[data-member-profile="旧档案"]');app.click('#edit-profile');app.click('#merge-profile');app.get('#merge-member-target').value=C.legacyMemberId('主档案');app.click('#confirm-member-merge');const saved=app.writes.at(-1);assert.equal(C.stats(saved.records).total,15000);assert.equal(C.memberMetrics(saved).filter(member=>member.count>0).length,1);assert.equal(C.memberMetrics(saved).find(member=>member.name==='主档案').count,3);
});

test('member archive hides the ranking row while preserving all recorded financial totals',()=>{
 const app=launch(fixture([event('show',[{member:'甲',tickets:3,total_cost:90}])]));app.click('#nav [data-tab=stats]');app.click('[data-member-profile]');app.click('#edit-profile');app.get('#profile-archived').value='archived';app.click('#save-profile');const saved=app.writes.at(-1);assert.equal(C.stats(saved.records).total,9000);assert.equal(C.stats(saved.records).ticketCount,3);assert.equal(app.document.querySelector('[data-member-profile]'),null);app.click('#nav [data-tab=backup]');app.click('#backup-members');assert.ok(app.document.querySelector('[data-manage-member]'));
});

test('stale photo callback cannot alter a newly opened editor with the same host name',()=>{
 const app=launch(fixture([event('show')]));app.click('[data-event]');app.click('#add-item');app.click('#item-photos-add');const stale=app.photoRequests.at(-1);app.click('#modal-close');app.click('[data-event]');app.click('#add-item');app.sandbox.onNativePhoto(stale,'data:image/jpeg;base64,AAAA');assert.doesNotMatch(app.get('#item-photos').innerHTML,/<img/);
});

test('desktop record imports inherit local stable IDs groups and aliases before records are normalized',()=>{
 const input=fixture([]);input.members=[{id:'current-person',name:'现名',aliases:['旧名'],groups:['团A']}];const app=launch(input);app.sandbox.onNativeImport(JSON.stringify([event('desktop',[{member:'旧名',tickets:1,total_cost:50}])]));assert.equal(app.document.querySelector('#merge-import'),null);assert.match(app.get('#toast').textContent,/桌面|v1\.2\.0/);app.sandbox.onNativeImport(JSON.stringify({format:C.FORMAT,version:6,app_version:'1.1.5',records:[event('v115')]}));assert.equal(app.document.querySelector('#merge-import'),null);app.sandbox.onNativeImport(JSON.stringify({format:C.FORMAT,version:7,app_version:'1.2.0',records:[event('mobile120',[{member:'现名',member_id:'current-person',tickets:1,total_cost:50}])]}));app.click('#merge-import');const saved=app.writes.at(-1);assert.equal(saved.records[0].interactions[0].member_id,'current-person');assert.equal(saved.records[0].interactions[0].member,'现名');assert.equal(C.memberCatalog(saved).length,1);
});

test('quick entry can create a new activity and carries the selected stable member into its first interaction',()=>{
 const app=launch(fixture([event('old',[{member:'甲',tickets:1,total_cost:10}])]));app.click('#nav [data-tab=stats]');app.click('[data-member-profile]');app.click('#quick-member');app.click('#quick-new-event');app.get('#e-name').value='快捷创建的新活动';app.click('#save-event');assert.equal(app.get('#i-name').value,'甲');app.get('#i-price').value='20';app.get('#i-price').dispatch('input');app.click('#save-item');const saved=app.writes.at(-1);assert.equal(saved.records.length,2);assert.equal(saved.records.find(record=>record.event_name==='快捷创建的新活动').interactions[0].member_id,C.legacyMemberId('甲'));assert.equal(saved.records.find(record=>record.id==='old').interactions.length,1);
});

test('backup reminders remain disabled even for older enabled preferences',()=>{const input=fixture([event()]);input.config.backup_reminder_days=7;const app=launch(input);assert.equal(app.document.querySelector('#backup-reminder'),null);app.click('#nav [data-tab=backup]');app.click('#backup-preferences');assert.equal(app.document.querySelector('#pref-backup'),null);});

test('photo editor enforces twenty attachments before another native file picker is opened',async()=>{
 const app=launch(fixture([event()]));app.click('[data-event]');app.click('#edit-basics');for(let index=0;index<20;index++){app.click('#event-photos-add');app.sandbox.onNativePhoto(app.photoRequests.at(-1),'data:image/png;base64,AAAA');}app.click('#event-photos-add');await Promise.resolve();assert.equal(app.photoRequests.length,20);assert.match(app.get('#form-error').textContent,/20/);app.click('#save-event');assert.equal(app.writes.at(-1).records[0].attachments.length,20);
});

test('saving waits for pending photo processing and cancellation restores a usable draft',()=>{
 const app=launch(fixture([event('show')]));app.click('[data-event]');app.click('#edit-basics');app.click('#event-photos-add');const token=app.photoRequests.at(-1);app.click('#save-event');assert.equal(app.writes.length,0);assert.match(app.get('#form-error').textContent,/照片仍在处理/);app.sandbox.onNativePhoto(token,null);app.click('#save-event');assert.equal(app.writes.at(-1).records[0].attachments.length,0);
});

test('member ranking has no classification expansion while detail keeps it and uses hundred-cheki wording',()=>{
 const app=launch(fixture([event('show',[{member:'长名字成员',tickets:88,total_cost:1760}])]));app.click('#nav [data-tab=stats]');assert.doesNotMatch(app.get('#member-results').innerHTML,/<details|特典分类/);app.click('[data-member-profile]');assert.match(app.get('#modal-body').innerHTML,/特典分类/);assert.match(app.get('#modal-body').innerHTML,/距离百切/);assert.match(app.get('#modal-body').innerHTML,/12 张/);assert.doesNotMatch(app.get('#modal-body').innerHTML,/张\s*\/\s*份/);
});

test('independent phone photos are saved under a member and can move into and out of a specific activity',()=>{
 const input=fixture([event('show')]);input.members=[{name:'甲',groups:['团A']}];const app=launch(input);app.click('#nav [data-tab=photos]');app.click('#add-phone-photo');app.get('#i-name').value='甲';app.get('#i-name').dispatch('input');app.click('#item-photos-add');app.sandbox.onNativePhoto(app.photoRequests.at(-1),'data:image/jpeg;base64,AAAA');app.click('#save-item');let saved=app.writes.at(-1),standalone=saved.records.find(event=>event.standalone_phone);assert.ok(standalone);assert.equal(standalone.interactions[0].member_id,C.legacyMemberId('甲'));assert.equal(C.stats(saved.records).ticketCount,0);const itemId=standalone.interactions[0].id;app.click('[data-edit-item]');app.get('#i-phone-event').value='show';app.click('#save-item');saved=app.writes.at(-1);assert.equal(saved.records.filter(event=>event.standalone_phone).length,0);assert.equal(saved.records.find(event=>event.id==='show').interactions[0].id,itemId);app.click('[data-edit-item]');app.get('#i-phone-event').value='';app.click('#save-item');saved=app.writes.at(-1);assert.equal(saved.records.find(event=>event.id==='show').interactions.length,0);assert.equal(saved.records.find(event=>event.standalone_phone).interactions[0].id,itemId);
});

test('photo navigation has event cheki and phone categories with search-only filtering',()=>{
 const photo={id:'p',data:'data:image/png;base64,AAAA',caption:'匿名'};const input=fixture([{...event('old',[{member:'甲',tickets:1,total_cost:10,attachments:[photo]}]),date:'2026-01-01',attachments:[photo]},{...event('new',[{type:'phone',member:'乙',tickets:1,total_cost:0,attachments:[photo]}]),date:'2026-11-01'}]);const app=launch(input);app.click('#nav [data-tab=photos]');assert.equal(app.document.querySelector('#album-member'),null);assert.equal(app.document.querySelectorAll('[data-album-photo]').length,3);app.click('[data-album-category=phone]');assert.equal(app.document.querySelectorAll('[data-album-photo]').length,1);app.get('#album-search').value='甲';app.get('#album-search').dispatch('input');assert.equal(app.document.querySelectorAll('[data-album-photo]').length,0);app.get('#album-search').value='乙';app.get('#album-search').dispatch('input');app.click('[data-album-photo]');assert.match(app.get('#modal-body').innerHTML,/乙/);
});

test('v1.2.3 UI updates: avatars, synced phone picker, settings rename, organizer management, lightbox, gallery save, and all-time milestone',()=>{
 const now=new Date(),month=now.getFullYear()+'-'+String(now.getMonth()+1).padStart(2,'0');
 const photo={id:'p1',data:'data:image/png;base64,AAAA',caption:'合照说明'};
 const input=fixture([
  {...event('m1',[{member:'甲',tickets:3,total_cost:150},{type:'phone',cheki_type:'group',group_name:'团A',tickets:1,total_cost:30,attachments:[photo]}]),date:month+'-02',organizer:'旧事务所',organizers:['旧事务所'],attachments:[photo]},
  {...event('old1',[{member:'甲',tickets:12,total_cost:600}]),date:'2025-05-01',organizer:'旧事务所',organizers:['旧事务所','联合社']}
 ]);
 input.members=[{name:'甲',groups:['团A'],color:'#123456'}];
 const app=launch(input);
 // Overview displays updated settings hint and separates phone photos from benefits with avatars
 assert.match(app.get('#main').innerHTML,/在设置页设置/);
 assert.doesNotMatch(app.get('#main').innerHTML,/在备份页设置/);
 app.click('[data-overview-detail=benefits]');
 assert.match(app.get('#modal-body').innerHTML,/member-avatar/);
 assert.doesNotMatch(app.get('#modal-body').innerHTML,/团A/);
 app.click('#modal-close');
 app.click('[data-overview-detail=phone]');
 assert.match(app.get('#modal-body').innerHTML,/团A/);
 app.click('#modal-close');
 // Event detail consumption items show member avatars; edit form uses 备注 and omits 本条实付总额 & 保存并记下一位
 app.click('[data-event=m1]');
 assert.match(app.get('#modal-body').innerHTML,/member-avatar/);
 // Event photo preview supports fullscreen zoom lightbox & save to gallery
 app.click('[data-photo-view="event-photo-0"]');
 app.click('#preview-save-photo');
 assert.equal(app.savedPhotos.length,1);
 app.click('#preview-fullscreen');
 assert.equal(app.get('#photo-lightbox').classList.contains('hidden'),false);
 assert.equal(app.get('#lightbox-zoom-reset').textContent,'100%');
 app.click('#lightbox-zoom-in');
 assert.equal(app.get('#lightbox-zoom-reset').textContent,'150%');
 app.click('#lightbox-zoom-out');
 assert.equal(app.get('#lightbox-zoom-reset').textContent,'100%');
 app.click('#lightbox-save');
 assert.equal(app.savedPhotos.length,2);
 assert.equal(app.sandbox.onNativeBack(),true);
 assert.equal(app.get('#photo-lightbox').classList.contains('hidden'),true);
 assert.equal(app.get('#modal').classList.contains('hidden'),false);
 app.click('#photo-back');
 app.click('#add-item');
 assert.equal(app.document.querySelector('#i-total'),null);
 assert.equal(app.document.querySelector('#save-next-item'),null);
 assert.doesNotMatch(app.get('#modal-body').innerHTML,/宿题\/主题题目/);
 assert.match(app.get('#modal-body').innerHTML,/<span>备注<\/span>/);
 app.click('#modal-close');
 // Member detail uses all-time ticket count for 距离百切 even under month filter, and omits 分摊支出 / 每条互动平均
 app.click('#nav [data-tab=stats]');app.click('[data-period=month]');app.click('[data-member-profile="甲"]');
 const memberBody=app.get('#modal-body').innerHTML;
 assert.match(memberBody,/class="actions member-actions"><button id="edit-profile"[^>]*>编辑资料<\/button><button id="quick-member"/);
 assert.match(memberBody,/<span>累计特典<\/span><span>3 张<\/span>/);
 assert.match(memberBody,/<span>距离百切<\/span><span>85 张<\/span>/);
 assert.doesNotMatch(memberBody,/分摊支出|每条互动平均/);
 app.click('#modal-close');
 // Photos page supports fullscreen zoom & save to gallery, and phone form syncs target dropdown
 app.click('#nav [data-tab=photos]');
 app.click('[data-album-photo="0"]');
 app.click('#album-save-photo');
 assert.equal(app.savedPhotos.length,3);
 app.click('#album-preview-img');
 assert.equal(app.get('#photo-lightbox').classList.contains('hidden'),false);
 app.click('#lightbox-close');
 assert.equal(app.get('#photo-lightbox').classList.contains('hidden'),true);
 app.click('#modal-close');
 app.click('#add-phone-photo');
 assert.equal(app.document.querySelector('select#i-kind'),null);
 assert.equal(app.get('#i-kind').value,'phone');
 assert.equal(app.get('#i-name-label').textContent,'成员 / 团体');
 assert.match(app.get('#names').innerHTML,/成员 · 甲/);
 assert.doesNotMatch(app.get('#names').innerHTML,/团体 · 团A/);
 app.click('[data-phone-target=group]');
 assert.match(app.get('#names').innerHTML,/团体 · 团A/);
 assert.doesNotMatch(app.get('#names').innerHTML,/成员 · 甲/);
 app.click('[data-phone-target=member]');
 assert.match(app.get('#names').innerHTML,/成员 · 甲/);
 app.click('[data-phone-target=group]');
 app.click('#names [data-history-index="0"]');
 assert.equal(app.get('#i-name').value,'团A');
 app.get('#i-price').value='40';app.get('#i-price').dispatch('input');
 app.click('#save-item');
 const saved=app.writes.at(-1).records.find(r=>r.standalone_phone);
 assert.equal(saved.interactions[0].group_name,'团A');
 assert.equal(saved.interactions[0].total_cost,40);
 assert.equal(C.stats(app.writes.at(-1).records).ticketCount,15);
 assert.equal(C.stats(app.writes.at(-1).records).phoneCount,2);
 // Settings tab (formerly Backup) removes retired descriptions, retains version, and manages organizers + one-click rename
 app.click('#modal-close');app.click('#nav [data-tab=backup]');
 const backupHtml=app.get('#main').innerHTML;
 assert.match(backupHtml,/<h1>设置<\/h1>/);
 assert.doesNotMatch(backupHtml,/备份与设置|KEEP YOUR MEMORIES SAFE|完整备份包含活动|使用说明|消费按活动日期/);
 assert.match(backupHtml,/1\.4\.1.*Android 8\.0/);
 assert.doesNotMatch(backupHtml,/导出桌面兼容记录|电脑记录|每月预算/);
 app.click('#backup-organizers');
 app.click('#organizer-create');
 app.get('#organizer-rename-input').value='新预设社';
 app.click('#confirm-organizer-rename');
 assert.ok(app.writes.at(-1).config.organizers.includes('新预设社'));
 app.get('#organizer-query').value='旧事务所';
 app.get('#organizer-query').dispatch('input');
 app.click('[data-manage-organizer="0"]');
 app.click('#edit-organizer-profile');
 app.get('#organizer-rename-input').value='联合社';
 app.click('#confirm-organizer-rename');
 const afterRename=app.writes.at(-1);
 assert.equal(afterRename.records.filter(r=>C.eventOrganizers(r).includes('旧事务所')).length,0);
 assert.deepEqual(C.eventOrganizers(afterRename.records.find(r=>r.id==='m1')),['联合社']);
 assert.deepEqual(C.eventOrganizers(afterRename.records.find(r=>r.id==='old1')),['联合社']);
 const indexHtml=fs.readFileSync(path.join(base,'index.html'),'utf8');
 assert.doesNotMatch(indexHtml,/留住每一次相见|<b>⇄<\/b>备份/);
 assert.match(indexHtml,/Idol Recorder/);
 assert.match(indexHtml,/设置<\/button>/);
});

test('v1.2.4 UI updates: member ranking cleanup, first_met/daysSince, day-only dates, settings header hidden, per-month budgets, group/organizer avatars & batch ops, and multi-photo pick',()=>{
 const now=new Date(),month=now.getFullYear()+'-'+String(now.getMonth()+1).padStart(2,'0');
 const av='data:image/jpeg;base64,AAAA';
 const p1={id:'a1',data:'data:image/png;base64,AAAA',caption:''};
 const input=fixture([
  {...event('perf-1',[{member:'甲',tickets:4,total_cost:200,shot_at:'2025-05-05T19:03',attachments:[p1]},{type:'phone',member:'甲',tickets:2,total_cost:60,shot_at:'2025-06-06T21:15'},{type:'group',group_name:'星光团',tickets:3,total_cost:150}]),date:month+'-02',organizer:'幻影社',organizers:['幻影社'],performing_groups:['星光团']},
  {...event('perf-2',[]),date:month+'-03',organizer:'友社',organizers:['友社'],performing_groups:['月光团']}
 ]);
 input.members=[{name:'甲',groups:['星光团'],color:'#123456'}];
 input.config.organizer_profiles=[{name:'幻影社',avatar:av,note:'幻影简介'}];
 input.config.group_profiles=[{name:'星光团',avatar:av,note:'星光简介',organizers:['幻影社']}];
 const app=launch(input);
 // Overview cards show organizer avatar badges
 assert.match(app.get('#main').innerHTML,/organizer-badge/);
 assert.match(app.get('#main').innerHTML,/member-avatar sm/);
 assert.equal(app.document.querySelector('.app-header').classList.contains('hidden'),false);
 // Event detail shows clickable organizer chip with avatar, and day-only shot date
 app.click('[data-event=perf-1]');
 assert.match(app.get('#modal-body').innerHTML,/organizer-chip/);
 assert.doesNotMatch(app.get('#modal-body').innerHTML,/19:03/);
 assert.match(app.get('#modal-body').innerHTML,/拍摄 2025-05-05/);
 app.click('[data-event-organizer="0"]');
 // Clicking organizer opens Organizer Detail with affiliated groups + avatars & batch buttons
 const orgModal=app.get('#modal-body').innerHTML;
 assert.match(orgModal,/幻影简介/);
 assert.match(orgModal,/星光团/);
 assert.match(orgModal,/data-organizer-group/);
 assert.match(orgModal,/member-avatar/);
 // Batch assign perf-2 to 幻影社
 app.click('#organizer-batch-events');
 app.click('[data-batch-key="perf-2"]');
 app.click('#save-batch-assign');
 assert.ok(C.eventOrganizers(app.writes.at(-1).records.find(r=>r.id==='perf-2')).includes('幻影社'));
 // Batch assign 月光团 to 幻影社
 app.click('#organizer-batch-groups');
 app.click('[data-batch-key="月光团"]');
 app.click('#save-batch-assign');
 assert.ok(C.groupProfile(app.writes.at(-1),'月光团').organizers.includes('幻影社'));
 app.click('#modal-close');
 // Stats -> Members: hides #manage-members, #open-pricing, phone count & HH:mm, keeps group avatar in 团体/团体特典
 app.click('#nav [data-tab=stats]');
 assert.equal(app.document.querySelector('#manage-members'),null);
 assert.equal(app.document.querySelector('#open-pricing'),null);
 const rankHtml=app.get('#member-results').innerHTML;
 assert.doesNotMatch(rankHtml,/手机\s*2\s*张|19:03|21:15/);
 assert.match(rankHtml,/4 张/);
 assert.match(rankHtml,/最近 2025-06-06/);
 // Switching memberKind to group shows group avatar
 app.get('#member-kind').value='group';app.get('#member-kind').dispatch('change');
 assert.match(app.get('#member-results').innerHTML,/member-avatar/);
 assert.match(app.get('#member-results').innerHTML,/星光团/);
 // Switching to 团体 stats section shows group avatar
 app.click('[data-stats-section=groups]');
 assert.match(app.get('#group-results').innerHTML,/member-avatar/);
 // Member detail uses 初次见面 (defaulting to earliest interaction) and 初识天数 (days from 初次见面 to today), manually editable
 app.click('[data-stats-section=members]');
 app.get('#member-kind').value='individual';app.get('#member-kind').dispatch('change');
 app.click('[data-member-profile="甲"]');
 let memberHtml=app.get('#modal-body').innerHTML;
 assert.doesNotMatch(memberHtml,/首次互动|互动天数/);
 assert.match(memberHtml,/<span>初次见面<\/span><span>2025-05-05<\/span>/);
 assert.match(memberHtml,/<span>初识天数<\/span><span>\d+ 天<\/span>/);
 assert.doesNotMatch(memberHtml,/19:03/);
 app.click('#edit-profile');
 assert.equal(app.get('#profile-first-met').value,'2025-05-05');
 app.get('#profile-first-met').value='2024-01-01';
 app.get('#profile-first-met').dispatch('change');
 app.click('#save-profile');
 assert.equal(app.writes.at(-1).members[0].first_met,'2024-01-01');
 app.click('[data-member-profile="甲"]');
 assert.match(app.get('#modal-body').innerHTML,/<span>初次见面<\/span><span>2024-01-01<\/span>/);
 // Edit item uses date input for #i-shot
 app.click('#quick-member');app.click('#quick-open');
 assert.equal(app.get('#i-shot').attrs.type,'date');
 // Multi-photo upload via pickPhotos + onNativePhotos
 app.click('#item-photos-add');
 assert.equal(app.photoLimits.at(-1),20);
 app.sandbox.onNativePhotos(app.photoRequests.at(-1),['data:image/png;base64,AAAA','data:image/jpeg;base64,BBBB','data:image/png;base64,CCCC']);
 assert.equal(app.document.querySelectorAll('#item-photos [data-photo-view]').length,3);
 app.click('#modal-close');
 // Settings tab hides .app-header (logo + +记一笔), removes #export-desktop & inline budget, has 管理团体 & 预算管理
 app.click('#nav [data-tab=backup]');
 assert.equal(app.document.querySelector('.app-header').classList.contains('hidden'),true);
 assert.equal(app.document.querySelector('#export-desktop'),null);
 assert.equal(app.document.querySelector('#budget'),null);
 // Group management + one-click rename
 app.click('#backup-groups');
 assert.match(app.get('#managed-groups').innerHTML,/星光团/);
 app.click('[data-manage-group="0"]');
 app.click('#edit-group-profile');
 app.get('#group-rename-input').value='耀光团';
 app.click('#confirm-group-save');
 assert.equal(app.writes.at(-1).members[0].groups[0],'耀光团');
 assert.deepEqual(app.writes.at(-1).records.find(r=>r.id==='perf-1').performing_groups,['耀光团']);
 app.click('#modal-close');
 // Per-month budget manager sets current month's budget and reflects on Home Overview
 app.click('#backup-budget');
 app.get('#budget-month').value=month;app.get('#budget-month').dispatch('change');
 app.get('#budget-month-amount').value='1500';
 app.click('#save-month-budget');
 assert.equal(app.writes.at(-1).config.monthly_budgets[month],1500);
 app.click('#modal-close');
 app.click('#nav [data-tab=home]');
 assert.match(app.get('#main').innerHTML,/月预算 ¥1500\.00/);
 // Verify redesigned vector icons and soft pastel pink theme
 const idxHtml=fs.readFileSync(path.join(base,'index.html'),'utf8');
 const styleCss=fs.readFileSync(path.join(base,'style.css'),'utf8');
 assert.doesNotMatch(idxHtml,/[⌂▤▥▧⚙]/);
 assert.equal((idxHtml.match(/class="nav-ico"/g)||[]).length,5);
 assert.match(styleCss,/--bg:#fdf6f8/);
 assert.doesNotMatch(styleCss,/--green:#174e46|--bg:#f5f4ee/);
});

test('v1.2.5 UI updates: group 总花费, activity type rules, multi-merch & multi-entity links, terminology, and idol brand icon',()=>{
 const input=fixture([
  {...event('cross',[{type:'cheki',cheki_type:'multi',members:['甲','乙'],tickets:1,price_per_ticket:100,total_cost:100}]),performing_groups:['团A','团B']}
 ]);
 input.members=[{name:'甲',groups:['团A']},{name:'乙',groups:['团B']}];
 const app=launch(input);
 // Req 1: Group detail shows 总花费 (50.00 shared), removing 关联明细金额 and 成员分摊金额
 app.click('#nav [data-tab=stats]');
 app.click('[data-stats-section=groups]');
 app.click('[data-group-profile="团A"]');
 const groupHtml=app.get('#modal-body').innerHTML;
 assert.doesNotMatch(groupHtml,/关联明细金额|成员分摊金额/);
 assert.match(groupHtml,/<span>总花费<\/span><span>¥50\.00<\/span>/);
 app.click('#modal-close');
 // Req 3a,b,d,e: +记一笔 hides phone_photo, uses 电切 / 单独特典会 / off会 / 周边, hides city/venue/fees for 电切 & saves venue=线上购买
 app.click('#add-event');
 const typeHtml=app.get('#modal-body').innerHTML.match(/<select id="e-type">.*?<\/select>/)[0];
 assert.doesNotMatch(typeHtml,/value="phone_photo"|电切 \/ 网签|Off会|仅特典/);
 assert.match(typeHtml,/单独特典会/);
 assert.match(typeHtml,/电切/);
 assert.match(typeHtml,/off会/);
 assert.match(typeHtml,/value="merch_only"[^>]*>周边<\/option>/);
 app.get('#e-type').value='online_cheki';app.get('#e-type').dispatch('change');
 assert.equal(app.get('#event-location-fields').classList.contains('hidden'),true);
 assert.equal(app.get('#event-fee-fields').classList.contains('hidden'),true);
 app.get('#e-name').value='线上电切场';
 app.click('#save-event');
 const savedOnline=app.writes.at(-1).records.find(r=>r.event_name==='线上电切场');
 assert.equal(savedOnline.venue,'线上购买');
 assert.equal(savedOnline.city,'-');
 // Req 3c,f,g: 周边 mode in +记一笔 hides performing_groups and opens multi-merch form with multi-targets & no #i-themed
 app.click('#modal-close');
 app.click('#add-event');
 app.get('#e-type').value='merch_only';app.get('#e-type').dispatch('change');
 assert.equal(app.get('#event-performing-field').classList.contains('hidden'),true);
 app.get('#e-name').value='冬日周边订单';
 app.click('#save-event');
 const kindHtml=app.get('#modal-body').innerHTML.match(/<select id="i-kind">.*?<\/select>/)[0];
 assert.match(kindHtml,/多人特典/);
 assert.match(kindHtml,/团体特典/);
 assert.doesNotMatch(kindHtml,/多人合影|团切/);
 assert.equal(app.document.querySelector('#i-themed'),null);
 assert.equal(app.get('#i-shot-field').classList.contains('hidden'),true);
 // Add 2 merch items in one entry linked to multiple members, groups, and organizers
 app.get('#i-name').value='亚克力立牌';app.get('#i-price').value='68';app.get('#i-price').dispatch('input');app.get('#i-qty').value='1';
 app.click('#add-merch-line');
 app.get('#merch-sub-name-0').value='生写Pack';app.get('#merch-sub-price-0').value='30';app.get('#merch-sub-qty-0').value='2';
 app.get('#merch-members').value='甲，乙';
 app.get('#i-group').value='团A，团B';
 app.get('#merch-organizers').value='幻影社';
 app.click('#save-item');
 const merchOrder=app.writes.at(-1).records.find(r=>r.event_name==='冬日周边订单');
 assert.equal(merchOrder.venue,'线上购买');
 assert.equal(merchOrder.interactions.length,2);
 assert.deepEqual(merchOrder.interactions[0].merch_members,['甲','乙']);
 assert.deepEqual(merchOrder.interactions[0].affiliated_groups,['团A','团B']);
 assert.deepEqual(merchOrder.interactions[0].merch_organizers,['幻影社']);
 assert.equal(merchOrder.interactions[1].item_name,'生写Pack');
 assert.equal(merchOrder.interactions[1].total_cost,60);
 app.click('#modal-close');
 // Merch entry is created from '+ 记一笔' dropdown (no standalone + 记周边 button or reset-filter button on Records)
 app.click('#nav [data-tab=records]');
 assert.equal(app.document.querySelector('#add-merch-record'),null);
 assert.equal(app.document.querySelector('#reset-filter'),null);
 app.click('#add-event');
 app.get('#e-type').value='merch_only';app.get('#e-type').dispatch('change');
 app.get('#e-name').value='单独徽章订单';
 app.click('#save-event');
 app.get('#i-name').value='单独徽章';app.get('#i-price').value='25';app.get('#i-price').dispatch('input');
 app.get('#merch-organizers').value='友社';
 app.click('#save-item');
 assert.ok(app.writes.at(-1).records.some(r=>r.event_type==='merch_only'&&r.venue==='线上购买'&&r.interactions[0].item_name==='单独徽章'));
 // Top idol brand SVG path & custom confirm dialog exist in index.html
 const idx=fs.readFileSync(path.join(base,'index.html'),'utf8');
 assert.match(idx,/class="brand-icon"[^>]*><svg viewBox="18 36 72 36"/);
 assert.match(idx,/id="confirm-dialog"/);
});

test('v1.3.0 UI updates: search box placement, overview per-member/group/organizer spending & layout order, and phone video support',()=>{
 const now=new Date(),month=now.getFullYear()+'-'+String(now.getMonth()+1).padStart(2,'0');
 const vHash='c'.repeat(64);
 const input=fixture([
  {...event('m-now-1',[{type:'cheki',cheki_type:'individual',member:'高花费',tickets:2,price_per_ticket:150,total_cost:300,participant_groups:[{member:'高花费',group:'主推团'}]},{type:'cheki',cheki_type:'individual',member:'低花费',tickets:1,price_per_ticket:60,total_cost:60,participant_groups:[{member:'低花费',group:'副团'}]}]),date:month+'-05',organizers:['主社'],performing_groups:['主推团','副团'],ticket_fee:80,drink_fee:20},
  {...event('m-now-2',[{type:'merch',item_name:'应援棒',quantity:1,price:120,total_cost:120,merch_members:['高花费'],affiliated_groups:['主推团'],merch_organizers:['周边社']}]),date:month+'-08',event_type:'merch_only',city:'-',venue:'线上购买'}
 ]);
 input.members=[{name:'高花费',groups:['主推团']},{name:'低花费',groups:['副团']}];
 input.config.group_profiles=[{name:'主推团',organizers:['主社']},{name:'副团',organizers:['周边社']}];
 const app=launch(input,{realStats:true});
 // 1. Records search box placed below 4 dropdowns; removed buttons stay absent; event detail wraps主办事务所 safely without shrinking label
 app.click('#nav [data-tab=records]');
 const recHtml=app.get('#main').innerHTML;
 assert.equal(app.document.querySelector('#add-merch-record'),null);
 assert.equal(app.document.querySelector('#reset-filter'),null);
 assert.ok(recHtml.indexOf('class="filter-grid"')>=0&&recHtml.indexOf('id="search"')>recHtml.indexOf('id="record-organizer"'));
 app.click('[data-event="m-now-1"]');
 assert.match(app.get('#modal-body').innerHTML,/class="card event-detail-card"/);
 assert.match(app.get('#modal-body').innerHTML,/class="detail-line detail-line-chips"><span>主办方<\/span>/);
 assert.doesNotMatch(app.get('#modal-body').innerHTML,/<span>标签<\/span>/);
 app.click('#modal-close');
 // Members & Photos search boxes placed below dropdowns
 app.click('#nav [data-tab=stats]');
 const memHtml=app.get('#main').innerHTML;
 assert.ok(memHtml.indexOf('class="filter-grid"')>=0&&memHtml.indexOf('id="member-search"')>memHtml.indexOf('id="member-order"'));
 app.click('[data-stats-section=photos]');
 const photoHtml=app.get('#main').innerHTML;
 assert.ok(photoHtml.indexOf('class="filter-grid"')>=0&&photoHtml.indexOf('id="photo-search"')>photoHtml.indexOf('id="photo-order"'));
 // 2. Stats Overview displays current month spending on members, groups, and organizers sorted descending + drill-down
 app.click('[data-stats-section=overview]');
 const statsHtml=app.get('#main').innerHTML;
 assert.ok(statsHtml.includes('对象花费'));
 assert.ok(statsHtml.includes('成员花费')&&statsHtml.includes('团体花费')&&statsHtml.includes('事务所花费'));
 // Members: 高花费 (300+120=420) appears before 低花费 (60)
 assert.ok(statsHtml.indexOf('高花费')>0&&statsHtml.indexOf('高花费')<statsHtml.indexOf('低花费'));
 // Groups: 主推团 (300+120=420) appears before 副团 (60)
 assert.ok(statsHtml.indexOf('主推团')<statsHtml.indexOf('副团'));
 // Organizers: 主社 (80+20+300+60=460) appears before 周边社 (120)
 assert.ok(statsHtml.indexOf('主社')<statsHtml.indexOf('周边社'));
 // Section layout hierarchy: 对象花费 -> 钱花在哪里 -> 与上期比较 -> 支出趋势 -> 活动分布 -> 特典形式 -> 门票 -> 周边商品
 assert.ok(statsHtml.indexOf('对象花费')<statsHtml.indexOf('钱花在哪里'));
 assert.ok(statsHtml.indexOf('钱花在哪里')<statsHtml.indexOf('与上期比较'));
 assert.ok(statsHtml.indexOf('与上期比较')<statsHtml.indexOf('支出趋势'));
 // Drill-down clicks on member / group / organizer open their detail modals
 app.click('[data-id="主推团"]');
 assert.match(app.get('#modal-title').textContent,/主推团/);
 app.click('#modal-close');
 app.click('[data-id="主社"]');
 assert.match(app.get('#modal-title').textContent,/主社/);
 app.click('#modal-close');
 // 3. Phone photo allows video pickMedia(allowVideo=true), switching away blocks video, album categories keep 全部/演出/拍立得/手机合影/其它
 app.click('#nav [data-tab=photos]');
 assert.deepEqual(app.document.querySelectorAll('[data-album-category]').map(b=>b.dataset.albumCategory),['all','event','cheki','phone','other']);
 app.click('#add-phone-photo');
 app.click('#item-photos-add');
 assert.equal(app.photoAllowVideos.at(-1),true);
 app.sandbox.onNativePhotos(app.photoRequests.at(-1),['https://idol.local/photos/'+vHash+'.mp4']);
 assert.match(app.get('#item-photos').innerHTML,/https:\/\/idol\.local\/thumbs\/c{64}\.mp4\.jpg/);
 assert.match(app.get('#item-photos').innerHTML,/▶ 视频/);
 app.get('#i-name').value='高花费';app.get('#i-name').dispatch('input');
 app.click('#save-item');
 assert.equal(app.get('#toast').textContent,'手机合影已保存');
 app.click('#modal-close');
 // Verify video appears in 全部 & 手机合影, opens playable video detail, native player & lightbox, and saves to gallery
 app.click('[data-album-category=phone]');
 assert.equal(app.document.querySelectorAll('[data-album-photo]').length,1);
 app.click('[data-album-photo="0"]');
 assert.match(app.get('#modal-body').innerHTML,/<video id="album-preview-video"[^>]+controls/);
 app.click('#album-native-play');
 assert.equal(app.playedVideos.at(-1).src,'https://idol.local/photos/'+vHash+'.mp4');
 app.click('#album-save-photo');
 assert.equal(app.savedPhotos.at(-1),'https://idol.local/photos/'+vHash+'.mp4');
 app.click('#album-fullscreen');
 assert.equal(app.get('#photo-lightbox').classList.contains('hidden'),false);
 assert.match(app.get('#photo-lightbox').innerHTML,/<video id="lightbox-video"[^>]+controls/);
 app.click('#lightbox-close');
 assert.equal(app.get('#photo-lightbox').classList.contains('hidden'),true);
 app.click('#modal-close');
});

test('v1.3.1 UI updates: records dropdown scoping & frequency/date sorting and entity manager count/spend sorting',()=>{
 const now=new Date(),month=now.getFullYear()+'-'+String(now.getMonth()+1).padStart(2,'0');
 const input=fixture([
  {...event('cur-a1',[{type:'cheki',member:'乙',tickets:3,price_per_ticket:100,total_cost:300,participant_groups:[{member:'乙',group:'高次团'}]}]),date:month+'-02',event_type:'performance',venue:'高频馆',organizers:['高频社']},
  {...event('cur-a2',[{type:'cheki',member:'甲',tickets:1,price_per_ticket:10,total_cost:10,participant_groups:[{member:'甲',group:'新近团'}]}]),date:month+'-15',event_type:'performance',venue:'101Live',organizers:['较新社']},
  {...event('cur-a3',[{type:'cheki',member:'乙',tickets:2,price_per_ticket:100,total_cost:200,participant_groups:[{member:'乙',group:'高次团'}]}]),date:month+'-09',event_type:'bonus_only',venue:'高频馆',organizers:['高频社']},
  {...event('cur-a4',[{type:'cheki',member:'丙',tickets:1,price_per_ticket:50,total_cost:50,participant_groups:[{member:'丙',group:'中间团'}]}]),date:month+'-04',event_type:'off_meeting',venue:'较早馆',organizers:['较早社']},
  {...event('old-1',[{type:'cheki',member:'历史人',tickets:10,price_per_ticket:100,total_cost:1000,participant_groups:[{member:'历史人',group:'历史团'}]}]),date:'2025-05-01',event_type:'other',venue:'历史场地',organizers:['历史社']}
 ]);
 input.members=[{name:'甲',groups:['新近团']},{name:'乙',groups:['高次团']},{name:'丙',groups:['中间团']},{name:'历史人',groups:['历史团']}];
 input.config.group_profiles=[{name:'高次团',organizers:['高频社']},{name:'新近团',organizers:['较新社']},{name:'中间团',organizers:['较早社']},{name:'历史团',organizers:['历史社']}];
 const app=launch(input);
 // 1. Records dropdowns default to current month, exclude out-of-range options, keep 全部* first, and sort remaining by count desc then latest date desc
 app.click('#nav [data-tab=records]');
 const html=app.get('#main').innerHTML;
 const selHtml=id=>{const m=new RegExp('<select id="'+id+'"[^>]*>([\\s\\S]*?)</select>').exec(html);assert.ok(m,'Missing select '+id);return m[1];};
 const typeSel=selHtml('event-type');
 assert.ok(typeSel.startsWith('<option value=""'),typeSel);
 assert.ok(!typeSel.includes('value="other"'),'out-of-period type excluded');
 assert.ok(typeSel.indexOf('value="performance"')<typeSel.indexOf('value="bonus_only"'));
 assert.ok(typeSel.indexOf('value="bonus_only"')<typeSel.indexOf('value="off_meeting"'));
 const venueSel=selHtml('record-venue');
 assert.ok(venueSel.startsWith('<option value=""'),venueSel);
 assert.ok(!venueSel.includes('历史场地'));
 assert.ok(venueSel.indexOf('高频馆')<venueSel.indexOf('101Live'));
 assert.ok(venueSel.indexOf('101Live')<venueSel.indexOf('较早馆'));
 const memberSel=selHtml('record-member');
 assert.ok(memberSel.startsWith('<option value=""'),memberSel);
 assert.ok(!memberSel.includes('历史人'));
 assert.ok(memberSel.indexOf('>乙<')<memberSel.indexOf('>甲<'));
 assert.ok(memberSel.indexOf('>甲<')<memberSel.indexOf('>丙<'));
 const orgSel=selHtml('record-organizer');
 assert.ok(orgSel.startsWith('<option value=""'),orgSel);
 assert.ok(!orgSel.includes('历史社'));
 assert.ok(orgSel.indexOf('高频社')<orgSel.indexOf('较新社'));
 assert.ok(orgSel.indexOf('较新社')<orgSel.indexOf('较早社'));
 // 2. Settings managers (Members / Groups / Organizers) sort by count then spend descending
 app.click('#nav [data-tab=backup]');
 app.click('#backup-members');
 const memMgr=app.get('#managed-members').innerHTML;
 assert.ok(memMgr.indexOf('>历史人<')<memMgr.indexOf('>乙<'));
 assert.ok(memMgr.indexOf('>乙<')<memMgr.indexOf('>甲<'));
 app.click('#modal-close');
 app.click('#backup-groups');
 const grpMgr=app.get('#managed-groups').innerHTML;
 assert.ok(grpMgr.indexOf('>历史团<')<grpMgr.indexOf('>高次团<'));
 app.click('#modal-close');
 app.click('#backup-organizers');
 const orgMgr=app.get('#managed-organizers').innerHTML;
 assert.ok(orgMgr.indexOf('>历史社<')<orgMgr.indexOf('>高频社<'));
 app.click('#modal-close');
});

test('v1.3.2 UI fixes: group cheki deduplication, photo date synchronization on bind and event date edit, and group ranking safety',()=>{
 const photo={id:'p-132',data:'data:image/png;base64,AAAA',caption:'现场合影'};
 const input=fixture([
  {...event('ev-past',[
   {type:'cheki',cheki_type:'group',group_name:'星光团',benefit_format:'custom:grp',benefit_label:'团切',tickets:1,price_per_ticket:120,total_cost:120,attachments:[photo]}
  ]),date:'2026-10-05',event_name:'十月Live',attachments:[{id:'p-ev',data:'data:image/png;base64,AAAA',caption:''}]}
 ]);
 input.config.benefit_types=[{id:'grp',label:'团切',counts_as_photo:true}];
 input.members=[{name:'星光团',groups:['其它团'],archived:true},{name:'成员甲',groups:['星光团']}];
 input.config.group_profiles=[{name:'星光团',organizers:['星光社']}];
 const app=launch(input);
 // 1. Group detail and event detail do not duplicate group name or 团体特典 prefix, and group detail hides retired 关联记录金额
 app.click('[data-event=ev-past]');
 const evHtml=app.get('#modal-body').innerHTML;
 assert.doesNotMatch(evHtml,/团体特典 · 团切/);
 assert.match(evHtml,/member-avatar/);
 app.click('#modal-close');
 app.click('#nav [data-tab=stats]');
 app.click('[data-stats-section=groups]');
 app.click('[data-group-profile="星光团"]');
 const grpHtml=app.get('#modal-body').innerHTML;
 assert.doesNotMatch(grpHtml,/关联记录金额/);
 assert.doesNotMatch(grpHtml,/团体特典 · 团切/);
 const histIdx=grpHtml.indexOf('<div id="person-history">');
 assert.ok(histIdx>=0,'person-history container present');
 const cardHtml=grpHtml.slice(histIdx);
 assert.equal((cardHtml.match(/星光团/g)||[]).length,1,'group cheki card should display group name once, not twice');
 app.click('#modal-close');
 // 2. Stats -> 成员 -> 团体特典 does not break or hide group when an archived member shares the same name
 app.click('[data-stats-section=members]');
 app.get('#member-kind').value='group';app.get('#member-kind').dispatch('change');
 assert.match(app.get('#member-results').innerHTML,/星光团/);
 assert.match(app.get('#member-results').innerHTML,/星光社/);
 // 3. Adding a phone photo and binding it to an existing past event syncs #i-phone-date and displays the event date in 照片 tab
 app.click('#nav [data-tab=photos]');
 assert.match(app.get('#album-results').innerHTML,/<strong>十月Live<\/strong><small>2026-10-05<\/small><small>演出合影<\/small>/);
 app.click('#add-phone-photo');
 app.get('#i-name').value='成员甲';app.get('#i-name').dispatch('input');
 app.get('#i-phone-event').value='ev-past';app.get('#i-phone-event').dispatch('change');
 assert.equal(app.get('#i-phone-date').value,'2026-10-05');
 app.click('#item-photos-add');
 app.sandbox.onNativePhotos(app.get('#item-photos').dataset.photoToken,['data:image/png;base64,AAAA']);
 app.click('#save-item');
 const boundPhone=app.writes.at(-1).records.find(r=>r.id==='ev-past').interactions.find(i=>i.type==='phone');
 assert.equal(boundPhone.shot_at,undefined,'bound phone photo matching event date omits redundant shot_at');
 // 4. Editing event date synchronizes photo dates in 照片 tab
 app.click('#edit-basics');
 app.get('#e-date').value='2026-10-08';
 app.click('#save-event');
 app.click('#modal-close');
 app.click('#nav [data-tab=photos]');
 const albumAfterEdit=app.get('#album-results').innerHTML;
 assert.match(albumAfterEdit,/2026-10-08/);
 assert.doesNotMatch(albumAfterEdit,/2026-10-05/);
 // 5. Standalone phone photo edited via editEvent shows 手机合影 (not raw phone_photo) and syncs photo date
 app.click('#add-phone-photo');
 app.get('#i-name').value='成员甲';app.get('#i-name').dispatch('input');
 app.get('#i-phone-date').value='2026-10-10';
 app.click('#item-photos-add');
 app.sandbox.onNativePhotos(app.get('#item-photos').dataset.photoToken,['data:image/png;base64,AAAA']);
 app.click('#save-item');
 assert.match(app.get('#modal-body').innerHTML,/未绑定具体活动/);
 app.click('#edit-basics');
 assert.match(app.get('#modal-body').innerHTML,/<option value="phone_photo" selected>手机合影<\/option>/);
 assert.doesNotMatch(app.get('#modal-body').innerHTML,/>phone_photo</);
 app.get('#e-date').value='2026-10-12';
 app.click('#save-event');
 app.click('#modal-close');
 app.click('#nav [data-tab=photos]');
 assert.match(app.get('#album-results').innerHTML,/2026-10-12/);
 assert.doesNotMatch(app.get('#album-results').innerHTML,/2026-10-10/);
});

test('v1.3.3 UI updates: clickable performing groups & member avatars in event detail, group member distribution breakdown, and modal back stack',()=>{
 const now=new Date(),month=now.getFullYear()+'-'+String(now.getMonth()+1).padStart(2,'0');
 const input=fixture([
  {...event('ev-133',[
   {type:'cheki',cheki_type:'individual',member:'成员甲',tickets:2,price_per_ticket:80,total_cost:160,participant_groups:[{member:'成员甲',group:'星光团'}]},
   {type:'phone',cheki_type:'individual',member:'成员甲',tickets:1,price_per_ticket:0,total_cost:0,participant_groups:[{member:'成员甲',group:'星光团'}]},
   {type:'cheki',cheki_type:'multi',members:['成员甲','成员乙'],tickets:1,price_per_ticket:100,total_cost:100,participant_groups:[{member:'成员甲',group:'星光团'},{member:'成员乙',group:'星光团'}]},
   {type:'cheki',cheki_type:'group',group_name:'星光团',tickets:1,price_per_ticket:150,total_cost:150},
   {type:'phone',cheki_type:'group',group_name:'星光团',tickets:1,price_per_ticket:30,total_cost:30}
  ]),date:month+'-05',event_name:'星光祭',city:'北京',venue:'星光剧场',organizers:['星光社'],performing_groups:['星光团']}
 ]);
 input.members=[{name:'成员甲',groups:['星光团']},{name:'成员乙',groups:['星光团']}];
 input.config.group_profiles=[{name:'星光团',organizers:['星光社']}];
 const app=launch(input);
 // 1. Open activity detail: performing group has avatar chip, member & group items are clickable, back button starts hidden
 app.click('[data-event=ev-133]');
 assert.equal(app.get('#modal-back').classList.contains('hidden'),true);
 const evHtml=app.get('#modal-body').innerHTML;
 assert.match(evHtml,/data-event-group="0"[\s\S]*member-avatar[\s\S]*星光团/);
 assert.match(evHtml,/data-item-member=/);
 assert.match(evHtml,/data-item-group="星光团"/);
 assert.match(evHtml,/data-event-city="北京"/);
 assert.match(evHtml,/data-event-venue="星光剧场"/);
 // 2. Click performing group -> opens group detail with separated 拍立得 / 手机合影 / 团体特典 / 团体手机合影 distribution, and back button appears
 app.click('[data-event-group="0"]');
 assert.equal(app.get('#modal-back').classList.contains('hidden'),false);
 assert.match(app.get('#modal-title').textContent,/星光团 · 团体/);
 const grpHtml=app.get('#modal-body').innerHTML;
 assert.match(grpHtml,/拍立得 3 张 · 手机合影 1 张/);
 assert.match(grpHtml,/团体特典[\s\S]*拍立得 1 张/);
 assert.match(grpHtml,/团体手机合影[\s\S]*手机合影 1 张/);
 // 3. Click member inside group member distribution -> opens member detail; back returns to group detail, then back returns to event detail, then back closes modal
 const distBtn=app.document.querySelector('[data-dist-member]');
 assert.ok(distBtn,'clickable member row in group distribution');
 distBtn.dispatch('click');
 assert.match(app.get('#modal-title').textContent,/成员甲 · 互动记录/);
 assert.equal(app.get('#modal-back').classList.contains('hidden'),false);
 // Step back #1 via #modal-back -> returns to group detail
 app.click('#modal-back');
 assert.match(app.get('#modal-title').textContent,/星光团 · 团体/);
 assert.equal(app.get('#modal-back').classList.contains('hidden'),false);
 // Step back #2 via Android system back -> returns to event detail
 assert.equal(app.sandbox.onNativeBack(),true);
 assert.equal(app.get('#modal-title').textContent,'星光祭');
 assert.equal(app.get('#modal-back').classList.contains('hidden'),true);
 // Step back #3 via Android system back -> closes modal
 assert.equal(app.sandbox.onNativeBack(),true);
 assert.equal(app.get('#modal').classList.contains('hidden'),true);
 // 4. Clicking member avatar directly inside event detail opens member detail and back returns to event detail
 app.click('[data-event=ev-133]');
 app.document.querySelector('[data-item-member]').dispatch('click');
 assert.match(app.get('#modal-title').textContent,/成员甲 · 互动记录/);
 assert.equal(app.sandbox.onNativeBack(),true);
 assert.equal(app.get('#modal-title').textContent,'星光祭');
 app.click('#modal-close');
});

test('v1.3.4 UI updates: editor video preview poster, video pause on lightbox/native play, and decoder release on close',()=>{
 const vHash='d'.repeat(64);
 const input=fixture([
  {...event('ev-v134',[
   {id:'i-v',type:'phone',cheki_type:'individual',member:'成员甲',tickets:1,price_per_ticket:0,total_cost:0,attachments:[{id:'vid-1',data:'https://idol.local/photos/'+vHash+'.mov',media_type:'video',caption:'MOV预览'}]}
  ]),date:'2026-11-21',event_name:'视频演出'}
 ]);
 const app=launch(input);
 // 1. Editor video preview includes videoPosterUrl & id="item-photos-preview-video"
 app.click('#nav [data-tab=photos]');
 app.click('#add-phone-photo');
 app.click('#item-photos-add');
 app.sandbox.onNativePhotos(app.photoRequests.at(-1),['https://idol.local/photos/'+vHash+'.mp4']);
 app.click('[data-photo-view="item-photos-0"]');
 const edHtml=app.get('#item-photos-preview').innerHTML;
 assert.match(edHtml,/<video id="item-photos-preview-video"[^>]+poster="https:\/\/idol\.local\/thumbs\/d{64}\.mp4\.jpg"/);
 app.click('#modal-close');
 // 2. Album video detail: spy pause/release across fullscreen lightbox, native playback, and modal close
 app.click('[data-album-photo="0"]');
 const modalVideo=app.get('#album-preview-video');
 let mPaused=0,mRemoved=0,mLoaded=0;
 modalVideo.pause=()=>{mPaused++;};
 modalVideo.removeAttribute=name=>{if(name==='src')mRemoved++;};
 modalVideo.load=()=>{mLoaded++;};
 app.click('#album-native-play');
 assert.equal(mPaused,1);
 assert.equal(app.playedVideos.at(-1).src,'https://idol.local/photos/'+vHash+'.mov');
 app.click('#album-fullscreen');
 assert.equal(mPaused,2);
 const lbVideo=app.get('#lightbox-video');
 assert.match(app.get('#photo-lightbox').innerHTML,/preload="auto"/);
 let lbPaused=0,lbRemoved=0,lbLoaded=0;
 lbVideo.pause=()=>{lbPaused++;};
 lbVideo.removeAttribute=name=>{if(name==='src')lbRemoved++;};
 lbVideo.load=()=>{lbLoaded++;};
 app.click('#lightbox-native-play');
 assert.equal(lbPaused,1);
 assert.equal(mPaused,3);
 app.click('#lightbox-close');
 assert.equal(lbPaused,2);
 assert.equal(lbRemoved,1);
 assert.equal(lbLoaded,1);
 app.click('#modal-close');
 assert.equal(mPaused,4);
 assert.equal(mRemoved,1);
 assert.equal(mLoaded,1);
 // 3. IdolPhotos pauseVideos & releaseVideos handle empty/non-video containers safely
 app.sandbox.IdolPhotos.pauseVideos(null);
 app.sandbox.IdolPhotos.releaseVideos(app.document.body);
});

test('v1.3.5 UI updates: photos other category for merch/special_drink, special_drink entry via 补记, member/group records with merch/drink & clickable media jump badges',()=>{
 const now=new Date(),month=now.getFullYear()+'-'+String(now.getMonth()+1).padStart(2,'0');
 const pImg='data:image/png;base64,AAAA';
 const vHash='e'.repeat(64);
 const vSrc='https://idol.local/photos/'+vHash+'.mp4';
 const input=fixture([
  {...event('ev-135',[
   {id:'i-c',type:'cheki',cheki_type:'individual',member:'甲',tickets:2,price_per_ticket:80,total_cost:160,attachments:[{id:'att-c',data:pImg,caption:'拍立得图'}]},
   {id:'i-m',type:'merch',item_name:'巡演毛巾',quantity:1,price:100,total_cost:100,merch_members:['甲'],affiliated_groups:['星光团'],attachments:[{id:'att-m',data:pImg,caption:'周边实物'}]}
  ]),date:month+'-18',event_name:'秋日公演',organizers:['星光社'],performing_groups:['星光团'],attachments:[{id:'att-ev',data:pImg,caption:'演出开场'}]}
 ]);
 input.members=[{name:'甲',groups:['星光团']}];
 input.config.group_profiles=[{name:'星光团',organizers:['星光社']}];
 const app=launch(input,{realStats:true});
 // 1. Photos tab has 全部 / 演出 / 拍立得 / 手机合影 / 其它; merch photo appears in 全部 and 其它
 app.click('#nav [data-tab=photos]');
 assert.deepEqual(app.document.querySelectorAll('[data-album-category]').map(b=>b.dataset.albumCategory),['all','event','cheki','phone','other']);
 assert.match(app.get('#main').innerHTML,/全部[\s\S]*演出[\s\S]*拍立得[\s\S]*手机合影[\s\S]*其它/);
 assert.equal(app.document.querySelectorAll('[data-album-photo]').length,3);
 app.click('[data-album-category=other]');
 assert.equal(app.document.querySelectorAll('[data-album-photo]').length,1);
 assert.match(app.get('#album-results').innerHTML,/巡演毛巾/);
 app.click('[data-album-photo="0"]');
 const merchMediaHtml=app.get('#modal-body').innerHTML;
 assert.match(merchMediaHtml,/周边 · 巡演毛巾/);
 assert.match(merchMediaHtml,/data-album-member/);
 assert.match(merchMediaHtml,/data-album-group="星光团"/);
 app.click('#modal-close');
 // 2. Add 特调 via 补记 inside the event: must bind member or group
 app.click('#nav [data-tab=records]');
 app.click('[data-event=ev-135]');
 app.click('#add-item');
 app.get('#i-kind').value='special_drink';app.get('#i-kind').dispatch('change');
 app.get('#i-name').value='草莓特调';
 app.get('#i-price').value='68';app.get('#i-price').dispatch('input');
 app.click('#save-item');
 assert.match(app.get('#form-error').textContent,/至少绑定一位成员或一个团体/);
 assert.equal(app.writes.length,0);
 // Now bind member 甲 and attach a video + photo, save successfully
 app.get('#merch-members').value='甲';
 app.click('#item-photos-add');
 assert.equal(app.photoAllowVideos.at(-1),true);
 app.sandbox.onNativePhotos(app.photoRequests.at(-1),[pImg,vSrc]);
 app.click('#save-item');
 assert.equal(app.writes.length,1);
 const savedDrink=app.writes.at(-1).records[0].interactions[2];
 assert.equal(savedDrink.type,'special_drink');
 assert.equal(savedDrink.item_name,'草莓特调');
 assert.equal(savedDrink.total_cost,68);
 assert.deepEqual(savedDrink.merch_members,['甲']);
 assert.match(app.get('#modal-body').innerHTML,/特调.*草莓特调.*1 杯/);
 app.click('#modal-close');
 // Verify special_drink media appears in Photos -> 其它 & Home/Stats include 特调
 app.click('#nav [data-tab=photos]');
 app.click('[data-album-category=other]');
 assert.equal(app.document.querySelectorAll('[data-album-photo]').length,3);
 app.click('#nav [data-tab=home]');
 assert.match(app.get('#main').innerHTML,/<span>特调<\/span><span>¥68\.00/);
 app.click('[data-overview-detail=special_drink]');
 assert.match(app.get('#modal-body').innerHTML,/草莓特调/);
 assert.ok(app.document.querySelector('[data-row-media-event]'),'overview detail shows clickable media jump badge');
 app.click('#modal-close');
 // 3. Member detail shows cheki, special_drink, and merch records + clickable photo/video badge jump & back-stack restore
 app.click('#nav [data-tab=stats]');
 app.click('[data-member-profile="甲"]');
 const mModal=app.get('#modal-body').innerHTML;
 assert.match(mModal,/<span>累计特典<\/span><span>2 张<\/span>/);
 assert.match(mModal,/<span>特调<\/span><span>1 杯<\/span>/);
 assert.match(mModal,/<span>周边<\/span><span>1 件<\/span>/);
 assert.match(mModal,/巡演毛巾/);
 assert.match(mModal,/草莓特调/);
 assert.equal(app.document.querySelectorAll('[data-row-media-event]').length,3);
 // Filter member history to 特调 only
 app.get('#history-kind').value='special_drink';app.get('#history-kind').dispatch('change');
 assert.equal(app.document.querySelectorAll('[data-interaction-event]').length,1);
 // Click the mixed media badge beside 草莓特调 -> jumps directly to media detail with switcher & back stack returns to member detail
 app.click('[data-row-media-event]');
 assert.match(app.get('#modal-body').innerHTML,/特调 · 草莓特调/);
 assert.equal(app.document.querySelectorAll('[data-media-switch]').length,2);
 app.click('[data-media-switch="1"]');
 assert.match(app.get('#modal-body').innerHTML,/<video id="album-preview-video"/);
 app.click('#modal-back');
 assert.match(app.get('#modal-title').textContent,/甲 · 互动记录/);
 app.click('#modal-close');
 // Group detail also shows special_drink and merch breakdown and media jump badge
 app.click('[data-stats-section=groups]');
 app.click('[data-group-profile="星光团"]');
 const gModal=app.get('#modal-body').innerHTML;
 assert.match(gModal,/拍立得 2 张 · 特调 1 杯 · 周边 1 件/);
 assert.match(gModal,/草莓特调/);
 assert.match(gModal,/巡演毛巾/);
 app.click('#modal-close');
});

test('v1.3.6 UI updates: aligned top-right prices on badged cards and scroll/state restoration on back navigation',()=>{
 const pImg='data:image/png;base64,AAAA';
 const interactions=[];
 const events=[];
 for(let i=0;i<36;i++){
  const day=String(28-(i%28)).padStart(2,'0');
  const month=i<28?'2026-10':'2026-09';
  const item=i%2===0
   ?{id:'it-'+i,type:'cheki',cheki_type:'individual',member:'甲',tickets:1,price_per_ticket:70,total_cost:70,attachments:[{id:'p-'+i,data:pImg,caption:'图'+i}]}
   :{id:'it-'+i,type:'cheki',cheki_type:'individual',member:'甲',tickets:1,price_per_ticket:80,total_cost:80};
  events.push({...event('ev-'+i,[item]),date:month+'-'+day,event_name:'演出-'+i,organizers:['星光社'],performing_groups:['星光团'],attachments:i%3===0?[{id:'evp-'+i,data:pImg,caption:'现场'+i}]:[]});
 }
 const input=fixture(events);
 input.members=[{name:'甲',groups:['星光团']}];
 input.config.group_profiles=[{name:'星光团',organizers:['星光社']}];
 const app=launch(input,{realStats:true});
 const sheet=app.get('.sheet');

 // 1. Top .row sits directly inside .interaction-card-shell BEFORE .interaction-card-lower on both badged and unbadged cards
 app.click('#nav [data-tab=stats]');
 app.click('[data-member-profile="甲"]');
 const memberHtml=app.get('#modal-body').innerHTML;
 assert.doesNotMatch(memberHtml,/interaction-card-main/);
 assert.match(memberHtml,/<div class="interaction-card interaction-card-shell" data-interaction-event="ev-0" role="button" tabindex="0"><div class="row"><small>2026-10-28<\/small><strong>¥70\.00<\/strong><\/div><div class="interaction-card-lower"><div class="interaction-card-body">[\s\S]*?<\/div><button type="button" class="media-jump-btn/);
 assert.match(memberHtml,/<div class="interaction-card interaction-card-shell" data-interaction-event="ev-1" role="button" tabindex="0"><div class="row"><small>2026-10-27<\/small><strong>¥80\.00<\/strong><\/div><div class="interaction-card-lower"><div class="interaction-card-body">[\s\S]*?<\/div><\/div><\/div>/);

 // Clicking media badge (even with simulated bubbling up to card shell) opens media detail instead of event detail
 const card0=app.get('[data-interaction-event="ev-0"]');
 const badge0=app.get('[data-row-media-event="ev-0"]');
 assert.ok(card0.listeners.click.length>0);
 card0.listeners.click[0]({target:badge0,preventDefault(){},stopPropagation(){}});
 assert.match(app.get('#modal-title').textContent,/甲 · 互动记录/,'card click handler ignores bubbled clicks inside media badge');
 badge0.click();
 assert.match(app.get('#modal-title').textContent,/照片详情/);
 app.click('#modal-back');
 assert.match(app.get('#modal-title').textContent,/甲 · 互动记录/);

 // Also verify Overview Detail & Organizer Detail use aligned .interaction-card-lower markup
 app.click('#modal-close');
 app.click('#nav [data-tab=stats]');
 app.click('[data-stats-section=overview]');
 app.click('[data-period=all]');
 app.click('[data-detail=benefits]');
 const ovHtml=app.get('#modal-body').innerHTML;
 assert.match(ovHtml,/<div class="interaction-card interaction-card-shell" data-detail-event="ev-0" role="button" tabindex="0"><div class="row">[\s\S]*?<strong class="nowrap">¥70\.00<\/strong><\/div><div class="interaction-card-lower"><div class="interaction-card-body">/);
 assert.doesNotMatch(ovHtml,/interaction-card-main/);
 app.click('[data-detail-event="ev-0"]');
 app.click('[data-event-organizer="0"]');
 const orgHtml=app.get('#modal-body').innerHTML;
 assert.match(orgHtml,/<div class="interaction-card interaction-card-shell" data-organizer-event="ev-0" role="button" tabindex="0"><div class="row">[\s\S]*?<\/div><div class="interaction-card-lower"><div class="interaction-card-body">/);
 app.click('#modal-close');

 // 2. Pagination preserves sheet.scrollTop; deep navigation & Back preserve scrollTop, pagination, filters, and open <details>
 app.click('#nav [data-tab=stats]');
 app.click('[data-stats-section=members]');
 app.sandbox.scrollY=480;
 app.click('[data-member-profile="甲"]');
 assert.equal(sheet.scrollTop,0);
 assert.equal(app.document.querySelectorAll('[data-interaction-event]').length,30);
 const memberDetails=app.document.querySelectorAll('#modal-body details');
 assert.ok(memberDetails.length>=1);
 memberDetails[0].open=true;
 sheet.scrollTop=320;
 app.click('#more-history');
 assert.equal(app.document.querySelectorAll('[data-interaction-event]').length,36);
 assert.equal(sheet.scrollTop,320,'loading more items preserves sheet scrollTop');
 assert.equal(app.document.querySelectorAll('#modal-body details')[0].open,true,'loading more items keeps expanded details open');

 app.get('#history-order').value='oldest';
 app.get('#history-order').dispatch('change');
 assert.equal(sheet.scrollTop,320,'changing history order preserves sheet scrollTop');
 sheet.scrollTop=640;

 // Navigate Member(640) -> Event -> scroll(220) -> Group -> Back -> Event(220) -> Photo -> #photo-back -> Event(220) -> Back -> Member(640)
 app.click('[data-interaction-event="ev-35"]');
 assert.equal(sheet.scrollTop,0,'navigating forward starts new modal at top');
 sheet.scrollTop=220;
 app.click('[data-event-group="0"]');
 assert.equal(sheet.scrollTop,0);
 app.click('#modal-back');
 assert.equal(app.get('#modal-title').textContent,'演出-35');
 assert.equal(sheet.scrollTop,220,'Back from group restores event scrollTop');

 // Edit an item inside Event and click #back-event -> returns to Event at 220 without duplicate stack frame
 app.click('#add-item');
 assert.equal(sheet.scrollTop,0);
 app.click('#back-event');
 assert.equal(sheet.scrollTop,220,'#back-event restores event scrollTop');

 // Step back from ev-35 -> restores Member at 640, then open ev-0 -> test #photo-back restores Event scrollTop
 assert.equal(app.sandbox.onNativeBack(),true);
 assert.match(app.get('#modal-title').textContent,/甲 · 互动记录/);
 assert.equal(sheet.scrollTop,640,'Back from ev-35 restores Member scrollTop');
 app.click('[data-interaction-event="ev-0"]');
 sheet.scrollTop=215;
 app.click('[data-photo-view="event-photo-0"]');
 app.click('#photo-back');
 assert.equal(app.get('#modal-title').textContent,'演出-0');
 assert.equal(sheet.scrollTop,215,'#photo-back restores Event scrollTop');

 // Edit & Save item in Event -> Back should pop directly to Member(640), NOT Event twice!
 app.click('#add-item');
 app.get('#i-name').value='乙';app.get('#i-name').dispatch('input');
 app.get('#i-price').value='50';app.get('#i-price').dispatch('input');
 app.click('#save-item');
 assert.equal(app.get('#modal-title').textContent,'演出-0');
 assert.equal(app.sandbox.onNativeBack(),true);
 assert.match(app.get('#modal-title').textContent,/甲 · 互动记录/);
 assert.equal(sheet.scrollTop,640,'Back after item edit restores Member scrollTop');
 assert.equal(app.document.querySelectorAll('[data-interaction-event]').length,36,'Back restores expanded pagination limit');
 assert.equal(app.get('#history-order').value,'oldest','Back restores selected history order');
 assert.equal(app.document.querySelectorAll('#modal-body details')[0].open,true,'Back restores expanded <details> state');

 // From scrolled Member(640), click media badge -> Back restores 640 too
 app.click('[data-row-media-event="ev-0"]');
 assert.match(app.get('#modal-title').textContent,/照片详情/);
 assert.equal(app.sandbox.onNativeBack(),true);
 assert.equal(sheet.scrollTop,640,'Back from media jump badge restores Member scrollTop');

 // Closing modal restores main page scrollY
 app.click('#modal-close');
 assert.equal(app.sandbox.scrollY,480,'closing modal restores main window scrollY');
});

test('v1.3.6 scroll & state restoration across group, overview detail, calendar, annual, and entity managers',()=>{
 const pImg='data:image/png;base64,AAAA';
 const now=new Date(),ym=now.getFullYear()+'-'+String(now.getMonth()+1).padStart(2,'0');
 const events=[];
 const members=[];
 for(let i=0;i<35;i++){
  const mName='测试偶像'+String(i).padStart(2,'0');
  members.push({name:mName,groups:['星光团']});
  events.push({
   ...event('g-ev-'+i,[{id:'git-'+i,type:'cheki',cheki_type:'individual',member:mName,tickets:1,price_per_ticket:70,total_cost:70,attachments:i%2===0?[{id:'gp-'+i,data:pImg,caption:'切'+i}]:[]}]),
   date:ym+'-'+String((i%25)+1).padStart(2,'0'),
   event_name:'星光公演-'+i,
   organizers:['主办'+i],
   performing_groups:['星光团'],
   attachments:i%2===0?[{id:'gep-'+i,data:pImg,caption:'场'+i}]:[]
  });
 }
 const input=fixture(events);
 input.members=members;
 input.config.group_profiles=[{name:'星光团',organizers:['主办0']}];
 const app=launch(input,{realStats:true});
 const sheet=app.get('.sheet');

 // 1. Overview detail pagination + scrollTop preserved across event drill-down and Back
 app.click('[data-overview-detail=benefits]');
 assert.equal(app.document.querySelectorAll('[data-detail-event]').length,30);
 sheet.scrollTop=380;
 app.click('#more-overview-detail');
 assert.equal(app.document.querySelectorAll('[data-detail-event]').length,35);
 assert.equal(sheet.scrollTop,380);
 sheet.scrollTop=710;
 app.click('[data-detail-event="g-ev-34"]');
 assert.equal(sheet.scrollTop,0);
 app.click('#modal-back');
 assert.equal(sheet.scrollTop,710);
 assert.equal(app.document.querySelectorAll('[data-detail-event]').length,35);
 app.click('#modal-close');

 // 2. Group detail filter/pagination + scrollTop preserved across lineup / member jumps
 app.click('#nav [data-tab=stats]');
 app.click('[data-stats-section=groups]');
 app.click('[data-group-profile="星光团"]');
 assert.match(app.get('#modal-body').innerHTML,/interaction-card-lower compact/);
 assert.equal(app.document.querySelectorAll('[data-interaction-event]').length,35+30);
 sheet.scrollTop=290;
 app.click('#more-history');
 assert.equal(app.document.querySelectorAll('[data-interaction-event]').length,70);
 assert.equal(sheet.scrollTop,290);
 sheet.scrollTop=540;
 app.click('[data-dist-member]');
 assert.match(app.get('#modal-title').textContent,/互动记录/);
 app.click('#modal-back');
 assert.match(app.get('#modal-title').textContent,/星光团 · 团体/);
 assert.equal(sheet.scrollTop,540);
 assert.equal(app.document.querySelectorAll('[data-interaction-event]').length,70);
 app.click('#modal-close');

 // 3. Settings -> manageOrganizers query/limit/scrollTop restored via #organizer-back-list & #organizer-edit-back
 app.click('#nav [data-tab=backup]');
 app.click('#backup-organizers');
 app.get('#organizer-query').value='主办0';
 app.get('#organizer-query').dispatch('input');
 sheet.scrollTop=180;
 app.click('[data-manage-organizer="0"]');
 assert.match(app.get('#modal-title').textContent,/主办0 · 事务所详情/);
 sheet.scrollTop=145;
 app.click('#edit-organizer-profile');
 app.click('#organizer-edit-back');
 assert.match(app.get('#modal-title').textContent,/主办0 · 事务所详情/);
 assert.equal(sheet.scrollTop,145);
 app.click('#organizer-back-list');
 assert.equal(app.get('#modal-title').textContent,'事务所管理');
 assert.equal(app.get('#organizer-query').value,'主办0');
 assert.equal(sheet.scrollTop,180);
 app.click('#modal-close');

 // 4. Calendar selected day + scrollTop restored via Back from event
 app.click('#nav [data-tab=stats]');
 app.click('[data-stats-section=overview]');
 app.click('[data-stats-action=calendar]');
 sheet.scrollTop=240;
 app.click('[data-calendar-date="'+ym+'-01"]');
 assert.equal(sheet.scrollTop,240);
 app.click('[data-calendar-event]');
 app.click('#modal-back');
 assert.equal(app.get('#modal-title').textContent,'偶活日历');
 assert.equal(sheet.scrollTop,240);
 app.click('#modal-close');
});

test('v1.4.0 UI: all-event-types host & group-as-host routing, searchable frequency pickers, duplicate event & smart dirty guard', () => {
 const ym = new Date().toISOString().slice(0, 7);
 const input = fixture([
  { ...event('e1', [{ id: 'i1', type: 'cheki', cheki_type: 'individual', member: 'Z高频成员', benefit_format: 'signature', tickets: 2, price_per_ticket: 80, total_cost: 160 }]), date: ym + '-02', organizers: ['Z高频社'], performing_groups: ['Z高频团'], ticket_type: 'S席' },
  { ...event('e2', [{ id: 'i2', type: 'cheki', cheki_type: 'individual', member: 'Z高频成员', benefit_format: 'signature', tickets: 1, price_per_ticket: 80, total_cost: 80 }]), date: ym + '-03', organizers: ['Z高频社'], performing_groups: ['Z高频团'], ticket_type: 'S席' },
  { ...event('e3', [{ id: 'i3', type: 'cheki', cheki_type: 'individual', member: 'A低频成员', benefit_format: 'cheki', tickets: 1, price_per_ticket: 50, total_cost: 50 }]), date: ym + '-01', organizers: ['A低频社'], performing_groups: ['A低频团'], ticket_type: 'A席' }
 ]);
 input.members = [{ name: 'A低频成员', groups: ['A低频团'] }, { name: 'Z高频成员', groups: ['Z高频团'] }];
 input.config.group_profiles = [{ name: 'A低频团', organizers: ['A低频社'] }, { name: 'Z高频团', organizers: ['Z高频社'] }];
 const app = launch(input, { loadPinyin: true });

 // 1. bonus_only supports organizer & selecting a group as host
 app.click('#add-event');
 app.get('#e-type').value = 'bonus_only';
 app.get('#e-type').dispatch('change');
 assert.ok(app.document.querySelector('#e-organizer'), 'bonus_only must expose organizer input');
 const orgHtml = app.get('#organizers').innerHTML;
 assert.ok(orgHtml.indexOf('Z高频社') < orgHtml.indexOf('A低频社'), 'organizers picker sorts by frequency desc');
 assert.ok(orgHtml.includes('Z高频团'), 'host picker includes groups as well as agencies');
 const perfHtml = app.get('#performers').innerHTML;
 assert.ok(perfHtml.indexOf('Z高频团') < perfHtml.indexOf('A低频团'), 'performing groups sorted by frequency desc');
 app.get('#e-name').value = '团体单独特典会';
 app.get('#e-organizer').value = 'Z高频团';
 app.click('#save-event');
 const created = app.writes.at(-1).records.find(r => r.event_name === '团体单独特典会');
 assert.equal(created.event_type, 'bonus_only');
 assert.deepEqual(created.organizers, ['Z高频团']);

 // Clicking a group host chip in Event Detail routes directly to Group Detail with hosted events section
 app.click('[data-event="' + created.id + '"]');
 assert.match(app.get('#modal-body').innerHTML, /class="detail-line detail-line-chips"><span>主办方<\/span>/);
 app.click('[data-event-organizer="0"]');
 assert.match(app.get('#modal-title').textContent, /Z高频团 · 团体/);
 assert.match(app.get('#modal-body').innerHTML, /主办活动/);
 app.click('#modal-close');

 // 2. Duplicate event copies structure cleanly & dirty guard only prompts when edited
 app.click('[data-event="e1"]');
 app.click('#duplicate-event');
 assert.match(app.get('#modal-title').textContent, /复制并新建活动/);
 // Closing untouched duplicated/edit form asks no confirm? Check untouched editEvent first:
 app.click('#modal-close');
 const confirmsBeforeUntouched = app.confirms.length;
 app.click('[data-event="e1"]');
 app.click('#edit-basics');
 app.click('#modal-close');
 assert.equal(app.confirms.length, confirmsBeforeUntouched, 'untouched editEvent closes without dirty confirm');
 app.click('[data-event="e1"]');
 app.click('#edit-basics');
 app.get('#e-name').value = '已改动标题';
 app.get('#e-name').dispatch('input');
 app.click('#modal-close');
 assert.equal(app.confirms.length, confirmsBeforeUntouched + 1, 'edited form triggers dirty close confirmation');

 // 3. Modal pickers (#ticket-types in event form, #names in item form) sort by frequency desc
 app.click('#add-event');
 const ticketsHtml = app.get('#ticket-types').innerHTML;
 assert.ok(ticketsHtml.indexOf('S席') < ticketsHtml.indexOf('A席'));
 app.click('#modal-close');
 app.click('[data-event="e1"]');
 app.click('#add-item');
 const namesHtml = app.get('#names').innerHTML;
 assert.ok(namesHtml.indexOf('Z高频成员') < namesHtml.indexOf('A低频成员'));
 app.click('#modal-close');

 // 4. Searchable select pickers (quick member event, member merge & price preset) filter by keyword and pinyin
 app.click('#nav [data-tab=stats]');
 app.click('[data-member-profile="A低频成员"]');
 app.click('#quick-member');
 assert.ok(app.document.querySelector('#quick-event-search'));
 app.get('#quick-event-search').value = 'ceshi';
 app.get('#quick-event-search').dispatch('input');
 assert.match(app.get('#quick-event').innerHTML, /测试演出/);
 app.click('#modal-close');

 app.click('#nav [data-tab=stats]');
 app.click('[data-member-profile="A低频成员"]');
 app.click('#edit-profile');
 app.click('#merge-profile');
 assert.ok(app.document.querySelector('#merge-member-target-search'));
 app.get('#merge-member-target-search').value = 'gaopin';
 app.get('#merge-member-target-search').dispatch('input');
 assert.match(app.get('#merge-member-target').innerHTML, /Z高频成员/);
 assert.doesNotMatch(app.get('#merge-member-target').innerHTML, /其它不存在/);
 app.click('#modal-close');

 app.click('#nav [data-tab=backup]');
 app.click('#backup-pricing');
 app.click('#add-price');
 app.get('#preset-scope').value = 'member';
 app.get('#preset-scope').dispatch('change');
 assert.ok(app.document.querySelector('#preset-target-search'));
 app.get('#preset-target-search').value = 'gaopin';
 app.get('#preset-target-search').dispatch('input');
 assert.match(app.get('#preset-target').innerHTML, /Z高频成员/);
 app.click('#modal-close');
});

test('v1.4.0 UI: records/album filters, photo reorder & lightbox nav, social copy/chips, location manager, CSV, snapshots, storage GC, progress & theme', () => {
 const ym = new Date().toISOString().slice(0, 7);
 const img1 = 'data:image/png;base64,AAAA';
 const vid1 = 'data:video/mp4;base64,BBBB';
 const input = fixture([
  { ...event('rec-cheap', [{ id: 'it1', type: 'cheki', member: '星光甲', tickets: 1, price_per_ticket: 50, total_cost: 50, attachments: [{ id: 'p1', data: img1, caption: '图一' }, { id: 'p2', data: img1, caption: '图二' }] }]), date: ym + '-02', city: '上海', venue: '老场馆A', tags: ['夜场'], performing_groups: ['星光团'] },
  { ...event('rec-video', [{ id: 'it2', type: 'phone', member: '星光甲', tickets: 1, price_per_ticket: 200, total_cost: 200, attachments: [{ id: 'v1', data: vid1, media_type: 'video', caption: '视频一' }] }]), date: '2025-08-05', city: '上海', venue: '老场馆B', tags: ['昼场'], performing_groups: ['星光团'] }
 ]);
 input.members = [{ name: '星光甲', groups: ['星光团'], social_accounts: [{ platform: '微博', account: '@xga' }, { platform: 'X', account: '@xga_jp' }] }];
 input.config.group_profiles = [{ name: '星光团', organizers: ['星光社'] }];
 const snapState = JSON.stringify({ ...input, records: [input.records[0]] });
 const app = launch(input, {
  realStats: true,
  snapshots: [
   { id: 'snap-01.json', savedAt: Date.now() - 3600000, records: 1, members: 1 },
   { id: 'snap-02.json', savedAt: Date.now() - 7200000, records: 2, members: 1 }
  ],
  snapshotData: { 'snap-01.json': snapState, 'snap-02.json': JSON.stringify(input) },
  storageStats: { ok: true, imageCount: 2, videoCount: 1, totalBytes: 4096, unusedCount: 2, unusedBytes: 2048, gcSafe: true },
  cleanupResult: { ok: true, removedCount: 2, freedBytes: 2048 }
 });

 // 1. Records sort, media filter & tag filter
 app.click('#nav [data-tab=records]');
 app.click('[data-period=all]');
 app.get('#record-sort').value = 'cost_desc';
 app.get('#record-sort').dispatch('change');
 let cards = app.document.querySelectorAll('[data-event]');
 assert.equal(cards[0].dataset.event, 'rec-video');
 app.get('#record-media').value = 'video';
 app.get('#record-media').dispatch('change');
 assert.equal(app.document.querySelectorAll('[data-event]').length, 1);
 app.get('#record-media').value = 'any';
 app.get('#record-media').dispatch('change');
 app.get('#record-tag').value = '夜场';
 app.get('#record-tag').dispatch('change');
 assert.equal(app.document.querySelectorAll('[data-event]').length, 1);

 // 2. Attachment reorder & multi-photo lightbox navigation
 app.click('[data-event="rec-cheap"]');
 app.click('[data-edit-item]');
 assert.equal(app.document.querySelectorAll('[data-photo-move="0:1"]').length >= 1, true);
 app.click('[data-photo-move="0:1"]');
 app.click('#save-item');
 assert.equal(app.writes.at(-1).records[0].interactions[0].attachments[0].caption, '图二');
 app.click('[data-photo-view="item-photo-0-0"]');
 app.click('#preview-fullscreen');
 assert.ok(app.document.querySelector('#lightbox-nav-info'));
 assert.match(app.get('#photo-lightbox').innerHTML, /1 \/ 2/);
 app.click('#lightbox-next');
 assert.match(app.get('#photo-lightbox').innerHTML, /2 \/ 2/);
 app.click('#lightbox-close');
 app.click('#modal-close');

 // 3. Album media-type chips & year dropdown
 app.click('#nav [data-tab=photos]');
 app.click('[data-album-media="video"]');
 assert.match(app.get('#album-results').innerHTML, /2025-08-05/);
 assert.equal(app.document.querySelectorAll('[data-album-photo]').length, 1);
 app.click('[data-album-media="image"]');
 assert.doesNotMatch(app.get('#album-results').innerHTML, /2025-08-05/);
 assert.equal(app.document.querySelectorAll('[data-album-photo]').length, 2);
 app.get('#album-year').value = '2025';
 app.get('#album-year').dispatch('change');
 app.click('[data-album-media="all"]');
 assert.match(app.get('#album-results').innerHTML, /2025-08-05/);
 assert.equal(app.document.querySelectorAll('[data-album-photo]').length, 1);

 // 4. Social copy button & quick platform chips
 app.click('#nav [data-tab=stats]');
 app.click('[data-member-profile="星光甲"]');
 assert.ok(app.document.querySelectorAll('[data-copy-social]').length >= 1);
 app.click('#edit-profile');
 assert.ok(app.document.querySelectorAll('[data-quick-social]').length >= 3);
 app.click('[data-quick-social]');
 assert.match(app.get('#social-accounts').innerHTML, /微博/);
 app.click('#modal-close');

 // 5. Footprints location manager (batch rename)
 app.click('[data-stats-section=footprints]');
 app.click('#footprints-manage-locations');
 app.click('[data-loc-edit="0"]');
 app.get('#loc-new-name').value = '新大场地';
 app.click('#confirm-loc-rename');
 assert.ok(app.writes.at(-1).records.some(r => r.venue === '新大场地'));
 app.click('#modal-close');

 // 6. Settings: storage stats & cleanup, CSV export, 5-snapshot restore, progress overlay, dark system appearance & annual review
 app.click('#nav [data-tab=backup]');
 assert.match(app.get('#storage-stats-panel').innerHTML, /清理未引用媒体/);
 app.click('#cleanup-media');
 assert.equal(app.getCleanupCalls(), 1);
 app.click('#export-csv');
 assert.ok(app.document.querySelector('#confirm-export-csv'));
 app.click('#confirm-export-csv');
 assert.equal(app.csvExports.length, 1);
 assert.ok(app.csvExports[0].content.startsWith('\uFEFF'));
 app.click('#restore-previous');
 assert.ok(app.document.querySelector('[data-snapshot-id="snap-01.json"]'));
 app.click('[data-snapshot-id="snap-01.json"]');
 assert.match(app.get('#modal-body').innerHTML, /1 条 \/ 1 条/);
 app.click('#replace-import');
 assert.equal(app.writes.at(-1).records.length, 1);

 // Theme dark mode syncs native appearance
 app.click('#backup-preferences');
 app.get('#pref-theme').value = 'dark';
 app.click('#save-preferences');
 assert.equal(app.appearances.at(-1), true);

 // Native progress callback updates overlay
 app.sandbox.window.onNativeProgress({ action: 'export', done: 3, total: 10, finished: false });
 assert.equal(app.get('#progress-overlay').classList.contains('hidden'), false);
 assert.match(app.get('#progress-detail').textContent, /3 \/ 10/);
 app.sandbox.window.onNativeProgress({ finished: true });
 assert.equal(app.get('#progress-overlay').classList.contains('hidden'), true);

 // Annual review modal includes export card button
 app.click('#nav [data-tab=stats]');
 app.click('[data-stats-section=overview]');
 app.click('[data-stats-action=annual]');
 assert.ok(app.document.querySelector('#export-annual-card'));
 app.click('#modal-close');
});

test('v1.4.1 UI: main-page zoom lock in viewport/CSS/WebView and video lightbox zoom controls', () => {
 const html = fs.readFileSync(path.join(base, 'index.html'), 'utf8');
 assert.match(html, /name="viewport"[^>]*maximum-scale=1/);
 assert.match(html, /name="viewport"[^>]*user-scalable=no/);

 const css = fs.readFileSync(path.join(base, 'style.css'), 'utf8');
 assert.match(css, /html\s*\{[^}]*touch-action:\s*pan-x pan-y/);
 assert.match(css, /body\s*\{[^}]*touch-action:\s*pan-x pan-y/);
 assert.match(css, /\.lightbox-stage\s*\{[^}]*touch-action:\s*none/);

 const mainJava = fs.readFileSync(path.resolve(__dirname, '../app/src/main/java/cn/local/idoltracker/MainActivity.java'), 'utf8');
 assert.ok(mainJava.includes('settings.setSupportZoom(false)'));
 assert.ok(mainJava.includes('settings.setBuiltInZoomControls(false)'));
 assert.ok(mainJava.includes('settings.setDisplayZoomControls(false)'));

 const ym = new Date().toISOString().slice(0, 7);
 const vid = 'data:video/mp4;base64,AAAA';
 const input = fixture([
  { ...event('ev-v', [{ id: 'it-v', type: 'phone', member: '星光甲', tickets: 1, price_per_ticket: 50, total_cost: 50, attachments: [{ id: 'vid-1', data: vid, media_type: 'video', caption: '视频Zoom' }] }]), date: ym + '-05', performing_groups: ['星光团'] }
 ]);
 const app = launch(input);
 app.click('#nav [data-tab=photos]');
 app.click('[data-album-photo="0"]');
 app.click('#album-fullscreen');
 assert.match(app.get('#photo-lightbox').innerHTML, /<video id="lightbox-video"[^>]+controls/);
 assert.equal(app.get('#lightbox-zoom-reset').textContent, '100%');
 app.click('#lightbox-zoom-in');
 assert.equal(app.get('#lightbox-zoom-reset').textContent, '150%');
 assert.equal(app.get('#lightbox-video').style.transform, 'translate3d(0px,0px,0) scale(1.5)');
 app.click('#lightbox-zoom-out');
 assert.equal(app.get('#lightbox-zoom-reset').textContent, '100%');
 app.click('#lightbox-close');
});
