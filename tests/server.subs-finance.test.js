'use strict';
/** 訂閱改讀財務（2.16.0）：有財務連結時訂閱頁、總覽、推播都用財務「定期」的訂閱（唯讀）；讀不到才用這邊的舊表；舊表和財務兩邊比對 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadBackend } = require('./helpers/backend.js');

const FIN_URL = 'https://script.google.com/macros/s/AKfycbFAKEfinance123/exec';
const KEY = 'a'.repeat(48);
const tw = (offset) => { const d = new Date(Date.now() + 8 * 3600000); d.setUTCDate(d.getUTCDate() + offset); return d.toISOString().slice(0, 10); };
const TODAY = tw(0);
const plain = (x) => JSON.parse(JSON.stringify(x));

function fresh() {
  const b = loadBackend().setup();
  b.state.clock.now = new Date(TODAY + 'T09:00:00+08:00').getTime();
  b.login();
  return b;
}
const FIN_SUBS = {
  today: TODAY, base: 'TWD',
  items: [
    { id: 'R010', name: 'NETFLIX 標準方案', amount: 390, symbol: 'TWD', freq: '每月', mode: '自動入帳', category: '訂閱服務>影音', account: '丙銀信用卡', startDate: tw(-100), endDate: '', canceled: false,
      nextDate: tw(2), nextAmount: 390, nextSymbol: 'TWD', pending: false, monthlyBase: 390, paidBase: 1170, paidCount: 3, lastPaid: tw(-28), note: '' },
    { id: 'R011', name: 'AI 助理', amount: 20, symbol: 'USD', freq: '每月', mode: '提醒確認', category: '訂閱服務>AI工具', account: '美元帳戶', startDate: tw(-60), endDate: '', canceled: false,
      nextDate: tw(20), nextAmount: 20, nextSymbol: 'USD', pending: false, monthlyBase: 640, paidBase: 1280, paidCount: 2, lastPaid: tw(-10), note: '' },
    { id: 'R062', name: '舊影音', amount: 270, symbol: 'TWD', freq: '每月', mode: '自動入帳', category: '訂閱服務>影音', account: '電信帳單', startDate: tw(-300), endDate: tw(-30), canceled: true,
      nextDate: '', nextAmount: null, nextSymbol: '', pending: false, monthlyBase: 0, paidBase: 2430, paidCount: 9, lastPaid: tw(-40), note: '' },
  ],
  untemplated: [{ name: '雲端相簿', category: '訂閱服務', count: 2, lastDate: tw(-5), amount: 65, symbol: 'TWD' }],
};
function finReplies(b, subsReply) {
  b.state.urlFetch.handler = (url, opts) => {
    if (url !== FIN_URL) return { code: 201, body: '' };
    const req = JSON.parse(opts.payload);
    if (req.action === 'workbenchSubscriptions') return typeof subsReply === 'function' ? subsReply() : { code: 200, body: { ok: true, data: subsReply } };
    return { code: 200, body: { ok: true, data: { count: 0, today: TODAY, lines: [] } } };
  };
}
function seedSheet(b) {
  b.call('create_subscription', { '產品': 'Netflix', '訂閱費': 390, '訂閱週期': '每月', '訂閱開始日': tw(-29) });
  b.call('create_subscription', { '產品': '健身房', '訂閱費': 999, '訂閱週期': '每月', '訂閱開始日': tw(-10), '分類標籤': ['生活'] });
  b.call('create_subscription', { '產品': '早就停的', '訂閱費': 100, '訂閱週期': '每月', '訂閱開始日': tw(-300), '取消訂閱': true, '取消訂閱日': tw(-200) });
}

test('沒設定財務連結：照舊用這邊的訂閱表，不連外，source＝sheet', () => {
  const b = fresh(); seedSheet(b);
  const d = b.call('sub_bundle').data;
  assert.equal(d.subscriptions.length, 3);
  assert.equal(d.subscriptionStats.source, 'sheet');
  assert.equal(d.subscriptionStats.financeConfigured, false);
  assert.equal(d.subscriptionStats.compare, null);
  assert.equal(b.state.urlFetch.calls.length, 0);
});

test('有財務連結：訂閱改用財務定期（欄位換成工作台的名稱）、統計用財務的每月金額，舊表只拿來比對', () => {
  const b = fresh(); seedSheet(b);
  b.ctx.WbFinance.setConfig(FIN_URL, KEY); finReplies(b, FIN_SUBS);
  const d = plain(b.call('sub_bundle').data);
  const req = JSON.parse(b.state.urlFetch.calls.find((c) => JSON.parse(c.opts.payload).action === 'workbenchSubscriptions').opts.payload);
  assert.deepEqual(req, { action: 'workbenchSubscriptions', params: { key: KEY } });
  assert.equal(d.subscriptionStats.source, 'finance');
  assert.deepEqual(d.subscriptions.map((x) => x['產品']), ['NETFLIX 標準方案', 'AI 助理', '舊影音']);
  const nf = d.subscriptions[0];
  assert.equal(nf['訂閱ID'], 'FIN-R010');
  assert.equal(nf['來源'], '財務');
  assert.equal(nf['扣款帳戶'], '丙銀信用卡');
  assert.equal(nf['下次付款日'], tw(2));
  assert.equal(nf['即將付款'], true);
  assert.equal(nf['總計花費'], 1170);
  assert.deepEqual(nf['分類標籤'], ['影音']);
  assert.equal(nf['累積訂閱日'], 100);
  const ai = d.subscriptions[1];
  assert.equal(ai['幣別'], 'USD');
  assert.equal(ai['每月金額'], 640);
  assert.equal(ai['訂閱費負擔提示'], '⚠️ 較高');
  const old = d.subscriptions[2];
  assert.equal(old['取消訂閱'], true);
  assert.equal(old['下次付款日'], '');
  const s = d.subscriptionStats;
  assert.equal(s.activeCount, 2);
  assert.equal(s.canceledCount, 1);
  assert.equal(s.totalMonthlySpend, 1030);
  assert.deepEqual(s.upcomingPayments.map((x) => x['產品']), ['NETFLIX 標準方案']);
  // 比對：Netflix 對上 NETFLIX 標準方案；健身房還沒搬；已取消的舊列不算；財務有記帳沒定期的雲端相簿
  assert.equal(s.compare.sheetActive, 2);
  assert.equal(s.compare.matched, 1);
  assert.deepEqual(s.compare.notInFinance.map((x) => x.name), ['健身房']);
  assert.deepEqual(s.compare.notInFinance[0].tags, ['生活']);
  assert.deepEqual(s.compare.untemplated.map((x) => x.name), ['雲端相簿']);
});

test('早上推播的「3 天內要付」改看財務的訂閱；舊表的不再算', () => {
  const b = fresh(); seedSheet(b);
  b.ctx.WbFinance.setConfig(FIN_URL, KEY); finReplies(b, FIN_SUBS);
  const am = plain(b.ctx.WbApi.pushSummary('morning', b.state.clock.now));
  const subLines = am.lines.filter((l) => /^💳 \d/.test(l));
  assert.deepEqual(subLines, ['💳 ' + Number(tw(2).slice(5, 7)) + '/' + Number(tw(2).slice(8, 10)) + ' NETFLIX 標準方案']);
  assert.ok(am.lines[0].includes('💳 訂閱 1'), am.lines[0]);
});

test('財務還是舊版或讀不到：退回這邊的訂閱表，並告訴前端原因；不影響其他功能', () => {
  const b = fresh(); seedSheet(b);
  b.ctx.WbFinance.setConfig(FIN_URL, KEY);
  finReplies(b, () => ({ code: 200, body: { ok: false, error: { code: 'BAD_ACTION', message: '不支援的操作' } } }));
  const d = b.call('sub_bundle').data;
  assert.equal(d.subscriptionStats.source, 'sheet');
  assert.equal(d.subscriptions.length, 3);
  assert.match(d.subscriptionStats.financeError, /還沒有更新/);
  b.ctx.WbFinance.clearCache();
  finReplies(b, () => { throw new Error('DNS error'); });
  const d2 = b.call('sub_bundle').data;
  assert.equal(d2.subscriptionStats.source, 'sheet');
  assert.match(d2.subscriptionStats.financeError, /連不到財務系統/);
});

test('快取 10 分鐘；sub_bundle_refresh 不看快取重讀', () => {
  const b = fresh();
  b.ctx.WbFinance.setConfig(FIN_URL, KEY); finReplies(b, FIN_SUBS);
  const n = () => b.state.urlFetch.calls.filter((c) => JSON.parse(c.opts.payload).action === 'workbenchSubscriptions').length;
  b.call('sub_bundle'); b.call('sub_bundle');
  assert.equal(n(), 1);
  const r = b.call('sub_bundle_refresh');
  assert.equal(r.ok, true);
  assert.equal(r.data.subscriptionStats.source, 'finance');
  assert.equal(n(), 2);
});

test('財務回來的文字清掉控制字元、欄位格式不對的丟掉', () => {
  const b = fresh();
  b.ctx.WbFinance.setConfig(FIN_URL, KEY);
  finReplies(b, { today: TODAY, items: [{ id: 'R1', name: '壞\u0007名字', amount: 'abc', nextDate: 'not-a-date' }, { id: '', name: '沒 ID' }], untemplated: [] });
  const subs = plain(b.call('subscriptions').data);
  assert.equal(subs.length, 1);
  assert.equal(subs[0]['產品'], '壞 名字');
  assert.equal(subs[0]['訂閱費'], null);
  assert.equal(subs[0]['下次付款日'], '');
});

test('分類管理的選項使用次數看的是這邊訂閱表（不是財務來的）', () => {
  const b = fresh(); seedSheet(b);
  b.ctx.WbFinance.setConfig(FIN_URL, KEY); finReplies(b, FIN_SUBS);
  const u = b.call('option_usage').data;
  assert.equal(u['訂閱週期']['每月'], 3);
});
