'use strict';
/** 晨報摘要：每小時把今天要處理的事（工作台＋財務）整份覆寫到「每日待辦摘要」試算表，給 Claude 的晨報唯讀查看 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadBackend } = require('./helpers/backend.js');

const FIN_URL = 'https://script.google.com/macros/s/AKfycbFAKEfinance123/exec';
const KEY = 'a'.repeat(48);
const tw = (offset) => { const d = new Date(Date.now() + 8 * 3600000); d.setUTCDate(d.getUTCDate() + offset); return d.toISOString().slice(0, 10); };
const TODAY = tw(0);

function fresh() {
  const b = loadBackend().setup();
  b.state.clock.now = new Date(TODAY + 'T09:00:00+08:00').getTime();
  b.login();
  const digest = b.mock.newSheet(b.ctx.WbDigest.DEFAULT_ID);
  return { b, digest: digest.getSheets()[0] };
}
function link(b, data) {
  b.ctx.WbFinance.setConfig(FIN_URL, KEY);
  b.state.urlFetch.handler = (url) => (url === FIN_URL ? { code: 200, body: { ok: true, data } } : { code: 201, body: '' });
}
const rowsOf = (sh) => JSON.parse(JSON.stringify(sh.dump()));

test('寫入：表頭四列＋第 5 列欄名；任務（今天、逾期）、習慣、財務各一列；財務不管有沒有分類待確認都列', () => {
  const { b, digest } = fresh();
  link(b, { count: 2, today: TODAY, categoryChecks: 0, lines: ['⚠ 12/15 乙銀活存 不夠扣，差 NT$1,200', '• 12/18 丁銀信用卡 卡費 NT$5,000'] });
  b.call('create_task', { '任務名稱': '繳水費', '狀態': '待辦', '到期日': TODAY });
  b.call('create_task', { '任務名稱': '=HYPERLINK("x")', '狀態': '待辦', '到期日': TODAY, '星標': true });
  b.call('create_task', { '任務名稱': '過期的', '狀態': '待辦', '到期日': tw(-3) });
  b.call('create_task', { '任務名稱': '做完的', '狀態': '已完成', '到期日': TODAY });
  b.call('create_habit', { '習慣名稱': '喝水', '類型': '打勾', '頻率類型': 'daily', '時段': '早上' });

  const r = b.ctx.WbDigest.write(b.state.clock.now);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.finance, 'ok');
  const rows = rowsOf(digest);
  assert.deepEqual(rows[0].slice(0, 2), ['更新時間', TODAY + ' 09:00']);
  assert.equal(rows[1][1], TODAY, '日期寫成文字，不被轉成日期格式');
  assert.equal(rows[2][1], '成功（2 項）');
  assert.deepEqual(rows[4], ['來源', '類別', '內容', '日期']);
  const body = rows.slice(5);
  assert.deepEqual(body[0], ['工作台', '任務：今天到期', '★ =HYPERLINK("x")', TODAY], '星標優先；= 開頭當文字不當公式');
  assert.deepEqual(body[1], ['工作台', '任務：今天到期', '繳水費', TODAY]);
  assert.deepEqual(body[2], ['工作台', '任務：逾期', '過期的', tw(-3)]);
  assert.deepEqual(body[3], ['工作台', '習慣：今天還沒打卡（早上）', '1 個：喝水', TODAY]);
  assert.deepEqual(body[4], ['財務', '財務：注意', '12/15 乙銀活存 不夠扣，差 NT$1,200', '']);
  assert.deepEqual(body[5], ['財務', '財務', '12/18 丁銀信用卡 卡費 NT$5,000', '']);
  assert.equal(body.length, 6, '做完的任務不列');
  assert.ok(!digest.getRange(1, 1, digest.getLastRow(), 4).getFormulas().flat().some(Boolean), '沒有任何公式');
});

test('整份覆寫：事情變少時，多出來的舊列清空；沒事寫「今天沒有要處理的事」', () => {
  const { b, digest } = fresh();
  for (let i = 1; i <= 5; i++) b.call('create_task', { '任務名稱': '雜事 ' + i, '狀態': '待辦', '到期日': TODAY });
  b.ctx.WbDigest.write(b.state.clock.now);
  assert.equal(digest.getLastRow(), 10);
  b.call('tasks').data.forEach((t) => b.call('set_task_status', { '任務ID': t['任務ID'], '狀態': '已完成' }));
  b.ctx.WbDigest.write(b.state.clock.now);
  const rows = rowsOf(digest);
  assert.equal(digest.getLastRow(), 6);
  assert.deepEqual(rows[5], ['工作台', '說明', '今天沒有要處理的事', '']);
  assert.equal(rows[2][1], '沒有設定財務連結');
});

test('財務讀不到：照常寫工作台的部分，財務讀取那格寫原因', () => {
  const { b, digest } = fresh();
  b.ctx.WbFinance.setConfig(FIN_URL, KEY);
  b.state.urlFetch.handler = () => ({ code: 200, body: { ok: false, error: { code: 'AUTH_FAILED', message: 'x' } } });
  b.call('create_task', { '任務名稱': '繳水費', '狀態': '待辦', '到期日': TODAY });
  const r = b.ctx.WbDigest.write(b.state.clock.now);
  assert.equal(r.ok, true);
  assert.equal(r.finance, 'error');
  const rows = rowsOf(digest);
  assert.match(rows[2][1], /^讀不到：金鑰不對/);
  assert.deepEqual(rows[5], ['工作台', '任務：今天到期', '繳水費', TODAY]);
});

test('每小時排程 pushJob 會順便寫摘要；摘要試算表打不開不丟錯、不影響推播；DIGEST_SHEET_ID=off 停用', () => {
  const { b, digest } = fresh();
  b.call('create_task', { '任務名稱': '繳水費', '狀態': '待辦', '到期日': TODAY });
  b.ctx.pushJob();
  assert.equal(rowsOf(digest)[5][2], '繳水費');

  b.state.props.DIGEST_SHEET_ID = 'missing-id';
  const r = b.ctx.WbDigest.runHourly(b.state.clock.now);
  assert.equal(r.ok, false);
  assert.match(r.error, /打不開/);
  assert.doesNotThrow(() => b.ctx.pushJob());

  b.state.props.DIGEST_SHEET_ID = 'off';
  assert.equal(b.ctx.WbDigest.write(b.state.clock.now).skipped, true);
  assert.match(b.ctx.digestNow(), /已停用/);
});
