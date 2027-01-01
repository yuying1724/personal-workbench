'use strict';
/** 過期的讀墨折價券自動刪除（WbCoupons，搭每小時排程 pushJob，一天一次） */
const test = require('node:test');
const assert = require('node:assert/strict');
const { build } = require('../tools/build-gas.js');
build();
const { loadBackend } = require('./helpers/backend.js');

const at = (s) => new Date(s + '+08:00').getTime();
function setup(now = '2027-01-01T00:20:00') {
  const b = loadBackend();
  b.state.clock.now = at(now);
  b.setup();
  const add = (name, due, extra) => {
    const r = b.call('create_task', Object.assign({ '任務名稱': name, '狀態': '待辦', '到期日': due }, extra));
    assert.equal(r.ok, true, JSON.stringify(r));
    return r.data.id;
  };
  const names = () => b.call('tasks').data.map((t) => t['任務名稱']);
  const goto = (s) => { b.state.clock.now = at(s); };
  const run = () => JSON.parse(JSON.stringify(b.ctx.WbCoupons.runHourly(b.state.clock.now)));
  const login = () => assert.equal(b.login().ok, true);
  return { b, add, names, goto, run, login };
}
const C = '[Readmoo]折價券-';

test('到期日當天整天都留著，台灣時間隔天凌晨才刪', () => {
  const { b, add, names, goto, login } = setup('2026-12-31T08:00:00');
  add(C + '8折', '2026-12-31');
  b.ctx.pushJob();
  goto('2026-12-31T23:59:00'); b.ctx.pushJob(); login();
  assert.deepEqual(names(), [C + '8折']);
  goto('2027-01-01T00:20:00'); b.ctx.pushJob(); login();
  assert.deepEqual(names(), []);
});

test('只刪過期、還沒處理的讀墨券；已完成、已取消、已跳過、沒到期日、沒到期、其他任務都不動', () => {
  const { add, names, run } = setup();
  add(C + '79折(abc)', '2026-12-31');
  add(C + '滿250折50', '2026-11-30', { '狀態': '進行中' });
  const keep = [
    add(C + '用掉了', '2026-12-31', { '狀態': '已完成' }),
    add(C + '取消', '2026-12-31', { '狀態': '已取消' }),
    add(C + '跳過', '2026-12-31', { '狀態': '已跳過' }),
    add(C + '沒日期', ''),
    add(C + '日期是文字', '月底前'),
    add(C + '今天到期', '2027-01-01'),
    add(C + '下週到期', '2027-01-08'),
    add('[Readmoo]買書', '2026-12-31'),
    add('用[Readmoo]折價券買書', '2026-12-31'),
    add('[Kobo]折價券-8折', '2026-12-31'),
    add('繳水費', '2026-12-31'),
  ];
  assert.deepEqual(run(), { ok: true, deleted: [C + '79折(abc)', C + '滿250折50'] });
  assert.equal(names().length, keep.length);
  assert.ok(!names().includes(C + '79折(abc)') && !names().includes(C + '滿250折50'));
});

test('跟網站上按刪除一樣：子任務、分類、日曆行程一起清掉，別的任務的不動', () => {
  const { b, add, run } = setup();
  const x = { '分類': ['生活'], '子任務': [{ '內容': '挑書', '完成': false }], '寫進日曆': true };
  const gone = add(C + '8折', '2026-12-31', x);
  const stay = add('繳水費', '2026-12-31', x);
  assert.equal(b.state.calendar.live().length, 2);
  run();
  assert.deepEqual(b.state.calendar.live().map((e) => e.title), ['繳水費']);
  for (const s of ['任務', '任務分類對照', '子任務']) {
    const ids = b.ss.sheet(s).dump().map((r) => r[0]);
    assert.ok(!ids.includes(gone), s);
    assert.ok(ids.includes(stay), s);
  }
});

test('一天只做一次：白天手滑改錯日期、把用過的券取消勾選，當天不會被刪，還來得及改回來', () => {
  const { b, add, names, goto, run, login } = setup();
  const id = add(C + '用掉了', '2026-12-31', { '狀態': '已完成' });
  assert.equal(run().ok, true);
  b.call('set_task_status', { '任務ID': id, '狀態': '待辦' });
  goto('2027-01-01T15:20:00');
  assert.equal(run().skipped, 'done'); login();
  assert.deepEqual(names(), [C + '用掉了']);
  goto('2027-01-02T00:20:00');
  assert.deepEqual(run().deleted, [C + '用掉了']);
});

test('剛好有裝置在存檔（鎖不到）：這次不刪、不丟錯，下一個小時補做', () => {
  const { b, add, names, goto, run, login } = setup();
  add(C + '8折', '2026-12-31');
  b.state.lockHeld = true;
  assert.equal(run().ok, false);
  assert.doesNotThrow(() => b.ctx.pushJob());
  b.state.lockHeld = false;
  assert.deepEqual(names(), [C + '8折']);
  goto('2027-01-01T01:20:00');
  assert.deepEqual(run().deleted, [C + '8折']);
  assert.equal(b.state.lockHeld, false, '做完有放開鎖');
  login();
  assert.deepEqual(names(), []);
});

test('排程先刪券再寫摘要：晨報摘要不會列出剛過期的券', () => {
  const { b, add } = setup();
  const digest = b.mock.newSheet(b.ctx.WbDigest.DEFAULT_ID).getSheets()[0];
  add(C + '8折', '2026-12-31');
  add('繳水費', '2026-12-31');
  b.ctx.pushJob();
  const text = JSON.stringify(digest.dump());
  assert.ok(text.includes('繳水費'));
  assert.ok(!text.includes('折價券'));
});

test('指令碼屬性 COUPON_PURGE=off 就停用', () => {
  const { b, add, names, run } = setup();
  add(C + '8折', '2026-12-31');
  b.state.props.COUPON_PURGE = 'off';
  assert.equal(run().skipped, 'off');
  assert.deepEqual(names(), [C + '8折']);
});
