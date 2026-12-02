'use strict';
/** shared/logic.js（前後端共用邏輯）的單元測試：重複規則的邊界日期、習慣判斷、任務統計 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ctx = vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(__dirname, '../shared/logic.js'), 'utf8') + '\nthis.WbLogic = WbLogic;', ctx);
const L = ctx.WbLogic;
const rule = (o) => JSON.stringify(o);

test('重複規則：每天／每 N 天、跨月跨年', () => {
  assert.equal(L.nextDueDate('2026-12-31', rule({ freq: 'day', interval: 1 })), '2027-01-01');
  assert.equal(L.nextDueDate('2026-02-27', rule({ freq: 'day', interval: 3 })), '2026-03-02');
});

test('重複規則：每月遇到月底（1/31 → 2/28、閏年 2/29）、每月最後一天', () => {
  assert.equal(L.nextDueDate('2026-01-31', rule({ freq: 'month', interval: 1 })), '2026-02-28');
  assert.equal(L.nextDueDate('2028-01-31', rule({ freq: 'month', interval: 1 })), '2028-02-29');
  assert.equal(L.nextDueDate('2026-03-31', rule({ freq: 'month', interval: 1 })), '2026-04-30');
  assert.equal(L.nextDueDate('2026-11-15', rule({ freq: 'month', interval: 2 })), '2027-01-15');
  assert.equal(L.nextDueDate('2026-01-31', rule({ freq: 'month', interval: 1, lastDayOfMonth: true })), '2026-02-28');
  assert.equal(L.nextDueDate('2026-02-28', rule({ freq: 'month', interval: 1, lastDayOfMonth: true })), '2026-03-31');
  assert.equal(L.nextDueDate('2026-12-31', rule({ freq: 'month', interval: 2, lastDayOfMonth: true })), '2027-02-28');
});

test('重複規則：每年（閏日 2/29 的下一年是 2/28）', () => {
  assert.equal(L.nextDueDate('2028-02-29', rule({ freq: 'year', interval: 1 })), '2029-02-28');
  assert.equal(L.nextDueDate('2026-10-11', rule({ freq: 'year', interval: 2 })), '2028-10-11');
});

test('重複規則：每週指定星期、每兩週、跨年', () => {
  // 2026-10-12 是週一
  assert.equal(L.nextDueDate('2026-10-12', rule({ freq: 'week', interval: 1, weekdays: [1, 3] })), '2026-10-14');
  assert.equal(L.nextDueDate('2026-10-14', rule({ freq: 'week', interval: 1, weekdays: [1, 3] })), '2026-10-19');
  assert.equal(L.nextDueDate('2026-10-14', rule({ freq: 'week', interval: 2, weekdays: [1, 3] })), '2026-10-26', '每兩週：跳過下一週');
  // 2026-12-30 週三 → 每兩週的週一、週三 → 2027-01-11（週一）
  assert.equal(L.nextDueDate('2026-12-30', rule({ freq: 'week', interval: 2, weekdays: [1, 3] })), '2027-01-11');
  assert.equal(L.nextDueDate('2026-12-28', rule({ freq: 'week', interval: 1 })), '2027-01-04', '沒指定星期＝7 天後');
});

test('重複規則：自訂文字、空的、沒到期日都不產生下一次', () => {
  assert.equal(L.nextDueDate('2026-10-11', '牌照稅'), '');
  assert.equal(L.nextDueDate('2026-10-11', ''), '');
  assert.equal(L.nextDueDate('', rule({ freq: 'day', interval: 1 })), '');
  assert.equal(L.parseRepeatRule('{"freq":"hour"}'), null);
});

test('重複規則：截止日期、次數限制', () => {
  const byDate = { freq: 'day', interval: 1, end: { type: 'date', date: '2026-10-12' } };
  assert.equal(L.applyRepeatEnd(byDate, rule(byDate), '2026-10-12').stop, false);
  assert.equal(L.applyRepeatEnd(byDate, rule(byDate), '2026-10-13').stop, true);
  const byCount = { freq: 'day', interval: 1, end: { type: 'count', count: 3 }, occurrence: 2 };
  const r = L.applyRepeatEnd(byCount, rule(byCount), '2026-10-12');
  assert.equal(r.stop, false);
  assert.equal(JSON.parse(r.nextRuleRaw).occurrence, 3);
  const last = Object.assign({}, byCount, { occurrence: 3 });
  assert.equal(L.applyRepeatEnd(last, rule(last), '2026-10-12').stop, true);
});

test('習慣：完成判斷與三級制等級；指定星期', () => {
  const tick = { '類型': '打勾' };
  assert.equal(L.isHabitDoneForDay(tick, 1), true);
  assert.equal(L.isHabitDoneForDay(tick, 0), false);
  const count = { '類型': '計數', '目標值': 8 };
  assert.equal(L.isHabitDoneForDay(count, 7), false);
  assert.equal(L.isHabitDoneForDay(count, 8), true);
  assert.equal(L.habitTierForValue(count, 8), null, '沒開三級制沒有等級');
  const tier = { '類型': '計數', '目標值': 8, '啟用分級': true, '基礎值': 4, '超標值': 10 };
  assert.equal(L.isHabitDoneForDay(tier, 4), true, '基礎以上就算完成');
  assert.deepEqual([3, 4, 8, 10].map((v) => L.habitTierForValue(tier, v)), [null, '基礎', '達標', '超標']);
  const wd = { '頻率類型': 'weekday', '星期幾': [1, 3] };
  assert.equal(L.isRequiredDay(wd, '2026-10-12'), true);
  assert.equal(L.isRequiredDay(wd, '2026-10-13'), false);
  assert.equal(L.isRequiredDay({ '頻率類型': 'daily' }, '2026-10-13'), true);
});

test('任務統計：逾期、即將到期、星標、已取消／已跳過不算', () => {
  const tasks = [
    { '狀態': '待辦', '到期日': '2026-10-10' }, // 逾期
    { '狀態': '待辦', '到期日': '2026-10-14', '星標': true }, // 即將到期＋星標
    { '狀態': '已完成', '到期日': '2026-10-01', '星標': true },
    { '狀態': '已取消', '到期日': '2026-10-01' },
    { '狀態': '已跳過', '到期日': '2026-10-12' },
    { '狀態': '待辦', '到期日': '2026-10-20' },
    { '狀態': '待辦' },
  ];
  assert.deepEqual(JSON.parse(JSON.stringify(L.taskStats(tasks, '2026-10-11', '2026-10-14'))), { total: 7, completed: 1, overdue: 1, dueSoon: 1, starredOpen: 1 });
});

test('一次改多筆到期日：同一天、整批順延（保持間隔、跨月、沒日期的跳過）、每天排 N 筆（照原本先後順序）；參數不合法回 null', () => {
  const P = (tasks, mode, opts) => JSON.parse(JSON.stringify(L.planReschedule(tasks, mode, opts)));
  const T = (id, due, name) => ({ '任務ID': id, '到期日': due, '任務名稱': name || id });
  // 故意不照日期排：回傳要照原本到期日排，同一天的照傳入順序，沒日期的最後
  const tasks = [T('c5', '2026-11-05'), T('c3', '2026-11-04'), T('c4', '2026-11-05'), T('x', ''), T('c6', '2026-11-06')];
  assert.deepEqual(P(tasks, 'same', { date: '2026-11-13' }).map((r) => [r.id, r.from, r.to]),
    [['c3', '2026-11-04', '2026-11-13'], ['c5', '2026-11-05', '2026-11-13'], ['c4', '2026-11-05', '2026-11-13'], ['c6', '2026-11-06', '2026-11-13'], ['x', '', '2026-11-13']]);
  // 順延 9 天：間隔不變；沒日期的 skip
  const sh = P(tasks, 'shift', { days: 9 });
  assert.deepEqual(sh.map((r) => r.to), ['2026-11-13', '2026-11-14', '2026-11-14', '2026-11-15', '']);
  assert.equal(sh[4].skip, true); assert.equal(sh[0].skip, undefined);
  assert.deepEqual(P([T('a', '2026-11-28'), T('b', '2026-12-30')], 'shift', { days: 5 }).map((r) => r.to), ['2026-12-03', '2027-01-04'], '跨月、跨年');
  assert.deepEqual(P([T('a', '2026-03-03')], 'shift', { days: -3 }).map((r) => r.to), ['2026-02-28'], '負數＝往前');
  // 每天 2 筆，從 11/13 起
  assert.deepEqual(P(tasks, 'spread', { start: '2026-11-13', perDay: 2 }).map((r) => [r.id, r.to]),
    [['c3', '2026-11-13'], ['c5', '2026-11-13'], ['c4', '2026-11-14'], ['c6', '2026-11-14'], ['x', '2026-11-15']]);
  // 她的實際情況：16 筆、每天 2 筆、從 11/13 → 最後一筆 11/20
  const loma = Array.from({ length: 16 }, (_, i) => T('L' + i, '2026-11-' + String(4 + Math.floor(i / 2)).padStart(2, '0')));
  const sp = P(loma, 'spread', { start: '2026-11-13', perDay: 2 });
  assert.equal(sp[0].to, '2026-11-13'); assert.equal(sp[15].to, '2026-11-20');
  assert.equal(P(loma, 'spread', { start: '2026-11-28', perDay: 5 })[15].to, '2026-12-01');
  // 不合法
  [['same', {}], ['same', { date: 'abc' }], ['shift', { days: 0 }], ['shift', { days: 1.5 }], ['shift', { days: NaN }], ['spread', { start: '2026-11-13', perDay: 0 }], ['spread', { perDay: 2 }], ['oops', {}]]
    .forEach(([m, o]) => assert.equal(L.planReschedule(tasks, m, o), null, m + JSON.stringify(o)));
  assert.equal(L.addDaysYmd('2028-02-28', 1), '2028-02-29');
});

test('取貨任務名稱：拆開／組合「[取貨-地點]品名」；沒寫地點或格式不對的不算；地點清單照使用次數排', () => {
  const J = (x) => JSON.parse(JSON.stringify(x));
  assert.deepEqual(J(L.parsePickup('[取貨-711]焙茶拿鐵')), { loc: '711', item: '焙茶拿鐵' });
  assert.deepEqual(J(L.parsePickup('[取貨-蝦皮(巨蛋)]交換禮物-行動電源')), { loc: '蝦皮(巨蛋)', item: '交換禮物-行動電源' });
  assert.deepEqual(J(L.parsePickup('[取貨-Home] 衣服(CACO) ')), { loc: 'Home', item: '衣服(CACO)' });
  assert.deepEqual(J(L.parsePickup('[取貨-全家]')), { loc: '全家', item: '' });
  ['[取貨]繼光香香雞兌換卷', '[取貨- ]x', '喉糖', '[Readmoo]折價券-8折(aniqz-49NA9)', '去[取貨-711]拿', '', null].forEach((n) => assert.equal(L.parsePickup(n), null, String(n)));
  assert.equal(L.composePickup('711', '焙茶拿鐵'), '[取貨-711]焙茶拿鐵');
  assert.equal(L.composePickup(' Home ', ' 衣服 '), '[取貨-Home]衣服');
  const T = (n) => ({ '任務名稱': n });
  assert.deepEqual(J(L.pickupLocations([T('[取貨-Home]a'), T('[取貨-711]b'), T('[取貨-711]c'), T('[取貨]d'), T('喉糖'), T('[取貨-蝦皮(巨蛋)]e'), T('[取貨-711]f'), T('[取貨-Home]g')])), ['711', 'Home', '蝦皮(巨蛋)']);
  assert.deepEqual(J(L.pickupLocations([])), []);
});
