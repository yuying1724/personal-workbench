'use strict';
/** 財務系統連結（唯讀）：沒設定就不顯示、讀財務後端的 workbenchTodo、快取、錯誤訊息；財務有分類待確認時早上推播才多一行財務 */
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
  return b;
}
function link(b) { b.ctx.WbFinance.setConfig(FIN_URL, KEY); }
function finReplies(b, data, extra) {
  b.state.urlFetch.handler = (url, opts) => {
    if (url === FIN_URL) return { code: 200, body: Object.assign({ ok: true, action: 'workbenchTodo', data }, extra || {}) };
    return { code: 201, body: '' };
  };
}
const SAMPLE = { count: 3, today: TODAY, lines: ['⚠ 12/15 乙銀活存 不夠扣，差 NT$1,200', '• 12/18 丁銀信用卡 卡費 NT$5,000', '• 分類待確認 4 筆'], title: '待辦提醒：3 件' };

test('沒設定財務連結：finance_todo 回 configured:false，而且完全不連外', () => {
  const b = fresh();
  const r = b.call('finance_todo');
  assert.equal(r.ok, true);
  assert.deepEqual(r.data, { configured: false });
  assert.equal(b.state.urlFetch.calls.length, 0);
});

test('有設定：用 text/plain POST {action:workbenchTodo, params:{key}} 讀財務後端，回件數與各行', () => {
  const b = fresh(); link(b); finReplies(b, SAMPLE);
  const r = b.call('finance_todo');
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.data.configured, true);
  assert.equal(r.data.ok, true);
  assert.equal(r.data.count, 3);
  assert.deepEqual(r.data.lines, SAMPLE.lines);
  assert.equal(r.data.site, 'https://yuying1724.github.io/finance-web/');
  const call = b.state.urlFetch.calls[0];
  assert.equal(call.url, FIN_URL);
  assert.equal(call.opts.method, 'post');
  assert.match(call.opts.contentType, /^text\/plain/);
  assert.deepEqual(JSON.parse(call.opts.payload), { action: 'workbenchTodo', params: { key: KEY } });
});

test('快取 10 分鐘：再讀不連外；refresh:true 才重讀；過了 10 分鐘自動重讀', () => {
  const b = fresh(); link(b); finReplies(b, SAMPLE);
  b.call('finance_todo');
  const second = b.call('finance_todo');
  assert.equal(b.state.urlFetch.calls.length, 1);
  assert.equal(second.data.cached, true);
  b.call('finance_todo', { refresh: true });
  assert.equal(b.state.urlFetch.calls.length, 2);
  b.advance(11 * 60000);
  b.call('finance_todo');
  assert.equal(b.state.urlFetch.calls.length, 3);
});

test('錯誤：金鑰錯、財務還沒更新、連不到、回應不是 JSON，都回 ok:false 和看得懂的訊息（finance_todo 本身不失敗）', () => {
  const b = fresh(); link(b);
  const cases = [
    [{ code: 200, body: { ok: false, error: { code: 'AUTH_FAILED', message: 'x' } } }, /金鑰不對/],
    [{ code: 200, body: { ok: false, error: { code: 'BAD_ACTION', message: '不支援的操作' } } }, /還沒有更新/],
    [{ code: 500, body: '<html>oops</html>' }, /看不懂/],
  ];
  cases.forEach(([reply, re]) => {
    b.ctx.WbFinance.clearCache();
    b.state.urlFetch.handler = () => reply;
    const r = b.call('finance_todo');
    assert.equal(r.ok, true);
    assert.equal(r.data.ok, false);
    assert.match(r.data.error, re);
  });
  b.ctx.WbFinance.clearCache();
  b.state.urlFetch.handler = () => { throw new Error('DNS error'); };
  const r = b.call('finance_todo');
  assert.equal(r.data.ok, false);
  assert.match(r.data.error, /連不到財務系統/);
});

test('設定檢查：網址要是 Apps Script 的 /exec、金鑰格式要對；兩個都空＝取消連結', () => {
  const b = fresh();
  const F = b.ctx.WbFinance;
  assert.throws(() => F.setConfig('https://evil.example.com/exec', KEY), /網址格式不對/);
  assert.throws(() => F.setConfig(FIN_URL, 'short'), /金鑰格式不對/);
  F.setConfig(FIN_URL, KEY);
  assert.equal(F.configured(), true);
  assert.equal(b.state.props.FINANCE_KEY, KEY);
  F.setConfig('', '');
  assert.equal(F.configured(), false);
  assert.equal(b.state.props.FINANCE_KEY, undefined);
});

test('財務回傳的文字會清掉控制字元、最多 12 行，多的算「還有幾項」', () => {
  const b = fresh(); link(b);
  const lines = Array.from({ length: 15 }, (_, i) => '• 第' + i + '項\u0007');
  finReplies(b, { count: 15, today: TODAY, lines });
  const r = b.call('finance_todo').data;
  assert.equal(r.lines.length, 12);
  assert.equal(r.more, 3);
  assert.ok(r.lines.every((l) => !/[\u0000-\u001f]/.test(l)));
});

test('早上推播：財務有分類待確認就多一個「💰 財務 N」和最多 3 行；中午／晚上不加；財務讀不到也照常推', () => {
  const b = fresh(); link(b); finReplies(b, SAMPLE);
  const am = b.ctx.WbApi.pushSummary('morning', b.state.clock.now);
  assert.equal(am.count, 3);
  assert.match(am.lines[0], /💰 財務 3/);
  assert.ok(am.lines.includes('💰 12/15 乙銀活存 不夠扣，差 NT$1,200'));
  assert.ok(am.lines.includes('💰 分類待確認 4 筆'));
  const noon = b.ctx.WbApi.pushSummary('noon', b.state.clock.now);
  assert.ok(!noon.lines.some((l) => /財務/.test(l)));

  b.ctx.WbFinance.clearCache();
  b.state.urlFetch.handler = () => { throw new Error('boom'); };
  const am2 = b.ctx.WbApi.pushSummary('morning', b.state.clock.now);
  assert.equal(am2.count, 0);
});

test('財務那邊處理完（count 0）：早上推播不會因為財務多算', () => {
  const b = fresh(); link(b); finReplies(b, { count: 0, today: TODAY, lines: [] });
  const am = b.ctx.WbApi.pushSummary('morning', b.state.clock.now);
  assert.equal(am.count, 0);
  const r = b.call('finance_todo').data;
  assert.equal(r.ok, true);
  assert.equal(r.count, 0);
});

test('分類待確認筆數：財務後端有給 categoryChecks 就用它；舊版沒給就從「分類待確認 N 筆」那一行讀；都沒有是 0', () => {
  const b = fresh(); link(b);
  finReplies(b, { count: 2, today: TODAY, categoryChecks: 7, lines: ['• 12/18 丁銀信用卡 卡費 NT$5,000', '• 分類待確認 7 筆'] });
  assert.equal(b.call('finance_todo').data.categoryChecks, 7);
  finReplies(b, SAMPLE);
  assert.equal(b.call('finance_todo', { refresh: true }).data.categoryChecks, 4, '舊版財務：從文字讀');
  finReplies(b, { count: 1, today: TODAY, lines: ['• 12/18 丁銀信用卡 卡費 NT$5,000'] });
  assert.equal(b.call('finance_todo', { refresh: true }).data.categoryChecks, 0);
  finReplies(b, { count: 1, today: TODAY, categoryChecks: 0, lines: ['• 分類待確認 3 筆'] });
  assert.equal(b.call('finance_todo', { refresh: true }).data.categoryChecks, 0, '有給數字就以數字為準');
});

test('早上推播：財務沒有分類待確認（就算有別的待辦）就不加財務那一段', () => {
  const b = fresh(); link(b);
  finReplies(b, { count: 2, today: TODAY, categoryChecks: 0, lines: ['⚠ 12/15 乙銀活存 不夠扣，差 NT$1,200', '• 12/18 丁銀信用卡 卡費 NT$5,000'] });
  const am = b.ctx.WbApi.pushSummary('morning', b.state.clock.now);
  assert.equal(am.count, 0);
  assert.ok(!am.lines.some((l) => /財務|💰/.test(l)), JSON.stringify(am.lines));
  const r = b.call('finance_todo').data;
  assert.equal(r.ok, true);
  assert.equal(r.count, 2);
  assert.equal(r.categoryChecks, 0);
});
