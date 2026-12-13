'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { build } = require('../tools/build-gas.js');
build();
const { loadBackend } = require('./helpers/backend.js');

function setup() {
  const b = loadBackend();
  b.setup();
  const cal = b.state.calendar;
  const task = (id) => b.call('tasks').data.find((t) => t['任務ID'] === id);
  const ok = (r) => { assert.equal(r.ok, true, JSON.stringify(r)); return r.data; };
  return { b, cal, task, ok };
}
const base = { '任務名稱': '繳牌照稅', '狀態': '待辦', '優先順序': '', '星標': false, '重複規則': '', '備註': '', '分類': [], '所屬專案': '', '子任務': [] };

test('沒勾「寫進日曆」的任務完全不碰日曆（還沒授權也能照常存）', () => {
  const { b, cal, ok } = setup();
  cal.denied = true;
  const r = ok(b.call('create_task', Object.assign({}, base, { '到期日': '2026-04-01' })));
  ok(b.call('update_task', Object.assign({}, base, { '任務ID': r.id, '到期日': '2026-04-02' })));
  ok(b.call('set_task_status', { '任務ID': r.id, '狀態': '已完成' }));
  ok(b.call('set_task_dues', { items: [{ '任務ID': r.id, '到期日': '2026-04-05' }] }));
  ok(b.call('delete_task', { '任務ID': r.id }));
  assert.equal(cal.calls, 0);
});

test('勾了才建全天行程；改名稱、改日期跟著改同一個行程；事件ID 存在任務上', () => {
  const { b, cal, task, ok } = setup();
  const r = ok(b.call('create_task', Object.assign({}, base, { '到期日': '2026-04-01', '寫進日曆': true })));
  assert.equal(r.calendarError, undefined);
  assert.equal(cal.live().length, 1);
  const ev = cal.live()[0];
  assert.equal(ev.title, '繳牌照稅');
  assert.equal(ev.date, '2026-04-01');
  assert.match(ev.description, /個人工作台/);
  const t = task(r.id);
  assert.equal(t['寫進日曆'], true);
  assert.equal(t['日曆事件ID'], ev.id);
  // 舊試算表會被補上 L、M 兩欄表頭
  assert.deepEqual(b.ss.sheet('任務').dump()[0].slice(11, 13), ['寫進日曆', '日曆事件ID']);

  ok(b.call('update_task', Object.assign({}, base, { '任務ID': r.id, '任務名稱': '繳牌照稅（機車）', '到期日': '2026-04-10', '寫進日曆': true })));
  assert.equal(cal.live().length, 1, '同一個行程，不會多建');
  assert.equal(cal.live()[0].title, '繳牌照稅（機車）');
  assert.equal(cal.live()[0].date, '2026-04-10');

  ok(b.call('set_task_dues', { items: [{ '任務ID': r.id, '到期日': '2026-04-20' }] }));
  assert.equal(cal.live()[0].date, '2026-04-20');
  assert.equal(cal.live()[0].id, ev.id);
});

test('舊版前端沒帶「寫進日曆」欄位時不會把勾選清掉', () => {
  const { b, cal, task, ok } = setup();
  const r = ok(b.call('create_task', Object.assign({}, base, { '到期日': '2026-04-01', '寫進日曆': true })));
  const p = Object.assign({}, base, { '任務ID': r.id, '到期日': '2026-04-03' });
  ok(b.call('update_task', p));
  assert.equal(task(r.id)['寫進日曆'], true);
  assert.equal(cal.live()[0].date, '2026-04-03');
});

test('完成：行程保留、標題加 ✅；改回待辦就拿掉；取消、跳過、拿掉日期、取消勾選、刪除都會刪行程', () => {
  const { b, cal, task, ok } = setup();
  const r = ok(b.call('create_task', Object.assign({}, base, { '到期日': '2026-04-01', '寫進日曆': true })));
  ok(b.call('set_task_status', { '任務ID': r.id, '狀態': '已完成' }));
  assert.equal(cal.live()[0].title, '✅ 繳牌照稅');
  ok(b.call('set_task_status', { '任務ID': r.id, '狀態': '待辦' }));
  assert.equal(cal.live()[0].title, '繳牌照稅');
  ok(b.call('set_task_status', { '任務ID': r.id, '狀態': '已取消' }));
  assert.equal(cal.live().length, 0);
  assert.equal(task(r.id)['日曆事件ID'], '');
  ok(b.call('set_task_status', { '任務ID': r.id, '狀態': '待辦' }));
  assert.equal(cal.live().length, 1, '改回待辦又會建回來');

  ok(b.call('update_task', Object.assign({}, base, { '任務ID': r.id, '到期日': '', '寫進日曆': true })));
  assert.equal(cal.live().length, 0, '沒有到期日就沒有行程');
  ok(b.call('update_task', Object.assign({}, base, { '任務ID': r.id, '到期日': '2026-04-02', '寫進日曆': true })));
  assert.equal(cal.live().length, 1);
  ok(b.call('update_task', Object.assign({}, base, { '任務ID': r.id, '到期日': '2026-04-02', '寫進日曆': false })));
  assert.equal(cal.live().length, 0, '取消勾選就刪行程');
  assert.equal(task(r.id)['寫進日曆'], false);

  ok(b.call('update_task', Object.assign({}, base, { '任務ID': r.id, '到期日': '2026-04-02', '寫進日曆': true })));
  assert.equal(cal.live().length, 1);
  ok(b.call('delete_task', { '任務ID': r.id }));
  assert.equal(cal.live().length, 0, '刪任務也刪行程');
});

test('重複任務：完成或跳過後，下一輪也寫進日曆，這一輪的行程留著標 ✅（跳過的刪掉）', () => {
  const { b, cal, ok } = setup();
  const rule = JSON.stringify({ freq: 'month', interval: 1 });
  const r = ok(b.call('create_task', Object.assign({}, base, { '任務名稱': '繳房租', '到期日': '2026-04-05', '重複規則': rule, '寫進日曆': true })));
  const done = ok(b.call('set_task_status', { '任務ID': r.id, '狀態': '已完成' }));
  assert.equal(done.nextTaskCreated, true);
  const live = cal.live().map((e) => [e.title, e.date]).sort();
  assert.deepEqual(live, [['✅ 繳房租', '2026-04-05'], ['繳房租', '2026-05-05']]);

  const next = b.call('tasks').data.find((t) => t['到期日'] === '2026-05-05');
  ok(b.call('skip_task', { '任務ID': next['任務ID'] }));
  const live2 = cal.live().map((e) => [e.title, e.date]).sort();
  assert.deepEqual(live2, [['✅ 繳房租', '2026-04-05'], ['繳房租', '2026-06-05']]);
});

test('使用者自己在日曆把行程刪了：下次同步會重建', () => {
  const { b, cal, task, ok } = setup();
  const r = ok(b.call('create_task', Object.assign({}, base, { '到期日': '2026-04-01', '寫進日曆': true })));
  cal.live()[0].deleteEvent();
  ok(b.call('set_task_dues', { items: [{ '任務ID': r.id, '到期日': '2026-04-08' }] }));
  assert.equal(cal.live().length, 1);
  assert.equal(cal.live()[0].date, '2026-04-08');
  assert.equal(task(r.id)['日曆事件ID'], cal.live()[0].id);
});

test('還沒授權日曆：任務照存，回應帶 calendarError 提示怎麼授權', () => {
  const { b, cal, task, ok } = setup();
  cal.denied = true;
  const r = ok(b.call('create_task', Object.assign({}, base, { '到期日': '2026-04-01', '寫進日曆': true })));
  assert.match(r.calendarError, /授權/);
  assert.equal(task(r.id)['任務名稱'], '繳牌照稅');
  assert.equal(task(r.id)['寫進日曆'], true);
  // 授權之後，下一次存檔就補建
  cal.denied = false;
  const u = ok(b.call('update_task', Object.assign({}, base, { '任務ID': r.id, '到期日': '2026-04-01', '寫進日曆': true })));
  assert.equal(u.calendarError, undefined);
  assert.equal(cal.live().length, 1);
  assert.match(b.ctx.calendarAuthCheck(), /可以存取/);
});

// ---------- 選要寫進哪個日曆（2.13.0） ----------
const PERSONAL = 'personal@group.calendar.google.com';
const FAMILY = 'family@group.calendar.google.com';
const DEFAULT_CAL = 'owner@example.com';

test('task_calendars：列出自己的日曆（預設日曆排第一個），記住上次選的日曆', () => {
  const { b, ok } = setup();
  const r = ok(b.call('task_calendars'));
  assert.equal(r.defaultId, DEFAULT_CAL);
  // 預設日曆排第一個；其餘依名稱排序，排序會跟著電腦語系，所以這裡不檢查其餘的先後
  assert.equal(r.calendars[0].name, 'owner@example.com');
  assert.deepEqual(r.calendars.slice(1).map((c) => c.name).sort(), ['Personal', '家庭'].sort());
  assert.equal(r.calendars[0].primary, true);
  assert.equal(r.lastId, '');
  ok(b.call('create_task', Object.assign({}, base, { '到期日': '2026-04-01', '寫進日曆': true, '日曆': PERSONAL })));
  assert.equal(ok(b.call('task_calendars')).lastId, PERSONAL);
  // 沒勾寫進日曆的任務不會改到「上次選的」
  ok(b.call('create_task', Object.assign({}, base, { '到期日': '2026-04-01', '日曆': FAMILY })));
  assert.equal(ok(b.call('task_calendars')).lastId, PERSONAL);
});

test('選了日曆就寫進那個日曆；改選別的日曆會把行程搬過去（舊的刪掉、新的建起來）', () => {
  const { b, cal, task, ok } = setup();
  const r = ok(b.call('create_task', Object.assign({}, base, { '到期日': '2026-04-01', '寫進日曆': true, '日曆': PERSONAL })));
  assert.equal(cal.live().length, 1);
  assert.equal(cal.live()[0].calId, PERSONAL);
  assert.equal(task(r.id)['日曆'], PERSONAL);
  assert.equal(task(r.id)['行程所在日曆'], PERSONAL);
  assert.deepEqual(b.ss.sheet('任務').dump()[0].slice(11, 15), ['寫進日曆', '日曆事件ID', '日曆', '行程所在日曆']);

  ok(b.call('update_task', Object.assign({}, base, { '任務ID': r.id, '到期日': '2026-04-01', '寫進日曆': true, '日曆': FAMILY })));
  assert.equal(cal.live().length, 1, '只剩一個行程');
  assert.equal(cal.live()[0].calId, FAMILY);
  assert.equal(task(r.id)['行程所在日曆'], FAMILY);
  assert.equal(task(r.id)['日曆事件ID'], cal.live()[0].id);

  // 沒帶「日曆」欄位（舊版前端／只改狀態）就保留原本選的
  ok(b.call('update_task', Object.assign({}, base, { '任務ID': r.id, '到期日': '2026-04-02', '寫進日曆': true })));
  assert.equal(task(r.id)['日曆'], FAMILY);
  assert.equal(cal.live()[0].calId, FAMILY);
  assert.equal(cal.live()[0].date, '2026-04-02');

  ok(b.call('delete_task', { '任務ID': r.id }));
  assert.equal(cal.live().length, 0, '刪任務會刪掉在「家庭」日曆的行程');
});

test('2.12.0 建在預設日曆的舊行程：選預設日曆不會重建，選別的日曆才搬', () => {
  const { b, cal, task, ok } = setup();
  const r = ok(b.call('create_task', Object.assign({}, base, { '到期日': '2026-04-01', '寫進日曆': true })));
  const first = cal.live()[0];
  assert.equal(first.calId, DEFAULT_CAL);
  // 模擬 2.12.0 的資料：O 欄（行程所在日曆）是空的
  const sh = b.ss.sheet('任務');
  const rowIdx = sh.dump().findIndex((row) => row[0] === r.id);
  sh.getRange(rowIdx + 1, 15).setValue('');
  ok(b.call('update_task', Object.assign({}, base, { '任務ID': r.id, '到期日': '2026-04-01', '寫進日曆': true, '日曆': DEFAULT_CAL })));
  assert.equal(cal.live().length, 1);
  assert.equal(cal.live()[0].id, first.id, '同一個行程，沒有重建');
  ok(b.call('update_task', Object.assign({}, base, { '任務ID': r.id, '到期日': '2026-04-01', '寫進日曆': true, '日曆': PERSONAL })));
  assert.equal(cal.live().length, 1);
  assert.equal(cal.live()[0].calId, PERSONAL);
  assert.equal(task(r.id)['行程所在日曆'], PERSONAL);
});

test('選的日曆被刪掉了就寫進預設日曆；取消勾選會刪掉選定日曆裡的行程', () => {
  const { b, cal, ok } = setup();
  cal.cals = cal.cals.filter((c) => c.getId() !== FAMILY);
  const r = ok(b.call('create_task', Object.assign({}, base, { '到期日': '2026-04-01', '寫進日曆': true, '日曆': FAMILY })));
  assert.equal(r.calendarError, undefined);
  assert.equal(cal.live()[0].calId, DEFAULT_CAL);
  ok(b.call('update_task', Object.assign({}, base, { '任務ID': r.id, '到期日': '2026-04-01', '寫進日曆': true, '日曆': PERSONAL })));
  assert.equal(cal.live()[0].calId, PERSONAL);
  ok(b.call('update_task', Object.assign({}, base, { '任務ID': r.id, '到期日': '2026-04-01', '寫進日曆': false, '日曆': PERSONAL })));
  assert.equal(cal.live().length, 0);
});

test('重複任務的下一輪寫進同一個日曆', () => {
  const { b, cal, ok } = setup();
  const rule = JSON.stringify({ freq: 'month', interval: 1 });
  const r = ok(b.call('create_task', Object.assign({}, base, { '任務名稱': '繳房租', '到期日': '2026-04-05', '重複規則': rule, '寫進日曆': true, '日曆': FAMILY })));
  ok(b.call('set_task_status', { '任務ID': r.id, '狀態': '已完成' }));
  const next = b.call('tasks').data.find((t) => t['到期日'] === '2026-05-05');
  assert.equal(next['日曆'], FAMILY);
  assert.deepEqual(cal.live().map((e) => [e.date, e.calId]).sort(), [['2026-04-05', FAMILY], ['2026-05-05', FAMILY]]);
});
