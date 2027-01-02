import { h } from '../dom.js';
import { icon } from '../icons.js';
import { state } from '../store.js';
import { saveRow, deleteRow, systemName, reload } from '../data.js';
import { openSheet, confirmDialog, withBusy, errorText, toast } from '../ui.js';
import { uniqueValues, sortRows, daysUntilLabel, dateLabel, todayStr, money, safeUrl } from '../util.js';
import { pageHead, stats, empty, viewState, searchBox, mountList, filterSelect, textField, dateField, selectField, checkField, multiChips, formFooter, errorBanner, badge } from './common.js';

const SORTS = [['下次付款日', '下次付款日'], ['每月金額', '每月金額（高→低）'], ['總計花費', '總計花費（高→低）'], ['產品', '名稱']];

// 2.16.0：訂閱的正本在財務系統的「定期」。有財務連結時這頁唯讀（source === 'finance'），新增／修改／取消都到財務做。
const FIN_DEFAULT_SITE = 'https://yuying1724.github.io/finance-web/';
const fromFinance = () => (state.data.subscriptionStats || {}).source === 'finance';
export function financeUrl(hash) {
  const base = safeUrl((state.data.subscriptionStats || {}).financeSite || '') || FIN_DEFAULT_SITE;
  return base.replace(/#.*$/, '').replace(/\/?$/, '/') + (hash || '#/recurring');
}
function openFinance(hash) { window.open(financeUrl(hash), '_blank', 'noopener'); }
/** 金額加幣別：台幣用原本的 $ 格式，外幣前面加幣別 */
function amt(n, sym) {
  if (n === '' || n === null || n === undefined) return '—';
  return sym && sym !== 'TWD' ? sym + ' ' + Number(n).toLocaleString('zh-TW', { maximumFractionDigits: 2 }) : money(n);
}

function financeBar(s) {
  const reloadBtn = h('button', { class: 'btn btn-sm', type: 'button', 'data-testid': 'subs-fin-refresh', onclick: (e) => withBusy(e.currentTarget, async () => {
    try { await reload('sub_bundle_refresh'); toast('已重新讀取財務的訂閱'); } catch (err) { toast(errorText(err), { kind: 'bad' }); }
  }) }, icon('refresh'), '重新讀取');
  if (s.source === 'finance') {
    return h('div', { class: 'card', 'data-testid': 'subs-fin-note' },
      h('div', { class: 'muted small' }, '訂閱記在財務系統的「定期」，這裡只顯示。要新增、修改或取消，請到財務改。'),
      h('div', { class: 'row-flex', style: { marginTop: '8px', gap: '8px', flexWrap: 'wrap' } },
        h('button', { class: 'btn btn-sm btn-primary', type: 'button', onclick: () => openFinance('#/recurring') }, icon('external'), '到財務的定期'), reloadBtn));
  }
  if (s.financeConfigured && s.financeError) {
    return h('div', { class: 'notice', role: 'status', 'data-testid': 'subs-fin-error' },
      h('div', { class: 'grow' }, '讀不到財務的訂閱，先顯示工作台這邊的舊清單。', h('div', { class: 'small muted' }, s.financeError)), reloadBtn);
  }
  return null;
}

function compareCard(c) {
  if (!c) return null;
  const notIn = c.notInFinance || [], loose = c.untemplated || [];
  const head = h('h2', null, '兩邊比對');
  if (!notIn.length && !loose.length) {
    return h('div', { class: 'card', 'data-testid': 'subs-compare' }, head,
      h('div', { class: 'muted small' }, c.sheetActive ? `工作台舊清單 ${c.sheetActive} 筆使用中的訂閱，在財務都找得到同名的。` : '工作台舊清單沒有使用中的訂閱。'));
  }
  return h('div', { class: 'card', 'data-testid': 'subs-compare' }, head,
    h('div', { class: 'muted small' }, `工作台舊清單 ${c.sheetActive} 筆使用中，${c.matched} 筆在財務找到同名的。`),
    notIn.length ? h('div', null, h('h3', null, `還沒搬到財務（${notIn.length}）`),
      h('div', { class: 'muted small' }, '在財務新增一筆「定期」、分類選有「訂閱」的那一類，這裡就會對上。'),
      h('ul', { class: 'list', 'data-testid': 'subs-not-in-finance' }, notIn.map((x) => h('li', null, h('div', { class: 'item' },
        h('div', { class: 'grow' }, h('div', { class: 't' }, x.name || ''),
          h('div', { class: 's wraptext' }, [x.cycle, x.next ? '下次 ' + dateLabel(x.next) : '', (x.tags || []).join('、'), x.memo].filter(Boolean).join(' · '))),
        h('div', { class: 'amt' }, x.fee === '' || x.fee == null ? '' : money(x.fee))))))) : null,
    loose.length ? h('div', null, h('h3', null, `財務有記帳、但沒設定期（${loose.length}）`),
      h('div', { class: 'muted small' }, '最近一年在財務記過訂閱類的支出，但不是定期產生的。還在用的話，可以在財務幫它設一筆定期。'),
      h('ul', { class: 'list', 'data-testid': 'subs-untemplated' }, loose.map((x) => h('li', null, h('div', { class: 'item' },
        h('div', { class: 'grow' }, h('div', { class: 't' }, x.name || ''),
          h('div', { class: 's' }, [x.category, x.lastDate ? '上次 ' + dateLabel(x.lastDate) : '', x.count > 1 ? `共 ${x.count} 筆` : ''].filter(Boolean).join(' · '))),
        h('div', { class: 'amt' }, amt(x.amount, x.symbol))))))) : null);
}

export function renderSubs(root) {
  const d = state.data;
  const list = d.subscriptions || [];
  const s = d.subscriptionStats || {};
  const vs = viewState('subs', { q: '', tag: '', st: '', sort: '' }, () => renderSubs(root));
  const f = vs.v;
  let rows = list.filter((x) => {
    if (f.q && !(x['產品'] || '').toLowerCase().includes(f.q.toLowerCase())) return false;
    if (f.tag && !(x['分類標籤'] || []).includes(f.tag)) return false;
    if (f.st === 'active' && x['取消訂閱'] === true) return false;
    if (f.st === 'canceled' && x['取消訂閱'] !== true) return false;
    return true;
  });
  rows = sortRows(rows, f.sort, ['每月金額', '總計花費'].includes(f.sort) ? -1 : 1);
  const upcoming = s.upcomingPayments || [];

  mountList(root,
    pageHead(systemName('訂閱服務', '訂閱')),
    financeBar(s),
    stats([['每月總支出', money(s.totalMonthlySpend)], ['使用中', s.activeCount ?? 0], ['已取消', s.canceledCount ?? 0], ['即將付款', upcoming.length], ['費用偏高提醒', (s.costWarnings || []).length]]),
    h('div', { class: 'card' }, h('h2', null, '14 天內即將付款'),
      upcoming.length ? h('ul', { class: 'list' }, upcoming.map((u) => h('li', null, h('div', { class: 'item' },
        h('div', { class: 'grow' }, h('div', { class: 't' }, u['產品'] || ''), h('div', { class: 's' }, '下次付款：' + dateLabel(u['下次付款日']))),
        badge(daysUntilLabel(u['下次付款日'])), h('div', { class: 'amt' }, money(u['每月金額']))))))
        : h('div', { class: 'muted small' }, '近期沒有即將到期的付款')),
    h('div', { class: 'toolbar' },
      searchBox(f.q, '搜尋產品名稱…', (q) => vs.set({ q })),
      h('div', { class: 'filters three' },
        filterSelect(f.tag, '全部標籤', uniqueValues(list, '分類標籤', true), (v) => vs.set({ tag: v })),
        filterSelect(f.st, '全部（含已取消）', [['active', '僅使用中'], ['canceled', '僅已取消']], (v) => vs.set({ st: v })),
        filterSelect(f.sort, '排序', SORTS, (v) => vs.set({ sort: v }))),
      h('div', { class: 'count muted small' }, `共 ${rows.length} / ${list.length} 筆`)),
    rows.length ? h('div', { class: 'card' }, h('ul', { class: 'list' }, rows.map((x) => h('li', null, subItem(x)))))
      : h('div', { class: 'card' }, empty(list.length ? '沒有符合條件的訂閱' : s.source === 'finance' ? '財務還沒有訂閱類的定期，按右下角 + 到財務新增' : '還沒有訂閱，按右下角 + 新增', list.length ? null : '💳')),
    compareCard(s.compare));
}

function subItem(x) {
  const meta = [];
  if (x['訂閱週期']) meta.push(x['訂閱週期']);
  if (x['來源'] === '財務' && x['訂閱費'] !== '' && x['訂閱費'] != null) meta.push(amt(x['訂閱費'], x['幣別']));
  if (x['扣款帳戶']) meta.push(x['扣款帳戶']);
  if (x['下次付款日'] && x['取消訂閱'] !== true) meta.push('下次 ' + dateLabel(x['下次付款日']));
  if (x['累積訂閱日'] !== '' && x['累積訂閱日'] != null) meta.push(`已訂 ${x['累積訂閱日']} 天`);
  meta.push('累計 ' + money(x['總計花費']));
  if ((x['分類標籤'] || []).length) meta.push(x['分類標籤'].join('、'));
  return h('button', { type: 'button', class: 'item' + (x['取消訂閱'] === true ? ' voided-soft' : ''), onclick: () => openSubForm(x['訂閱ID']) },
    h('div', { class: 'grow' },
      h('div', { class: 'row-flex' }, h('div', { class: 't' }, x['產品'] || ''),
        x['取消訂閱'] === true ? badge('已取消', 'mute') : null,
        x['即將付款'] === true && x['取消訂閱'] !== true ? badge(daysUntilLabel(x['下次付款日'])) : null,
        x['待確認'] === true ? badge('財務待確認', 'warn') : null,
        x['訂閱費負擔提示'] ? badge('費用偏高', 'warn') : null),
      h('div', { class: 's wraptext' }, meta.join(' · '))),
    h('div', { class: 'amt' }, money(x['每月金額']), h('div', { class: 's' }, '/ 月')),
    h('span', { class: 'chev' }, icon('chevronRight')));
}

/** 財務來的訂閱：唯讀明細，修改到財務 */
function openFinanceSub(x) {
  const ref = {};
  const row = (k, v) => (v === '' || v === null || v === undefined ? null : h('div', { class: 'row-flex between', style: { padding: '6px 0', borderBottom: '1px solid var(--line)' } }, h('span', { class: 'muted' }, k), h('span', null, String(v))));
  const body = h('div', { 'data-testid': 'subs-fin-detail' },
    h('div', { class: 'muted small', style: { marginBottom: '8px' } }, '這筆記在財務系統的「定期」，要修改或取消請到財務。'),
    row('金額', amt(x['訂閱費'], x['幣別'])), row('週期', x['訂閱週期']), row('扣款帳戶', x['扣款帳戶']), row('分類', x['財務分類']),
    row('下次付款', x['下次付款日'] ? dateLabel(x['下次付款日']) + (x['待確認'] ? '（待確認）' : '') : ''),
    row('每月約', x['每月金額'] === '' ? '' : money(x['每月金額'])), row('上次付款', x['上次付款日'] ? dateLabel(x['上次付款日']) : ''),
    row('已付', x['總計花費'] === '' ? '' : money(x['總計花費']) + (x['已付次數'] ? `（${x['已付次數']} 次）` : '')),
    row('開始', x['訂閱開始日'] ? dateLabel(x['訂閱開始日']) : ''), row('結束', x['取消訂閱日'] ? dateLabel(x['取消訂閱日']) : ''), row('備註', x['備註']));
  const footer = h('div', { class: 'row-flex', style: { gap: '8px', justifyContent: 'flex-end' } },
    h('button', { class: 'btn', type: 'button', onclick: () => ref.sheet.close() }, '關閉'),
    h('button', { class: 'btn btn-primary', type: 'button', onclick: () => { openFinance('#/recurring'); ref.sheet.close(); } }, icon('external'), '到財務修改'));
  ref.sheet = openSheet({ title: x['產品'] || '訂閱', body, footer });
}

export function openSubForm(id) {
  const d = state.data;
  if (fromFinance()) {
    const fx = id ? (d.subscriptions || []).find((r) => r['訂閱ID'] === id) : null;
    if (fx) return openFinanceSub(fx);
    return openFinance('#/recurring');
  }
  const x = id ? (d.subscriptions || []).find((r) => r['訂閱ID'] === id) : null;
  const ref = {};
  const err = errorBanner();
  const product = textField('產品', x ? x['產品'] : '');
  const fee = textField('訂閱費', x && x['訂閱費'] !== '' && x['訂閱費'] != null ? x['訂閱費'] : '', { type: 'number', min: 0, inputmode: 'decimal' });
  const cycle = selectField('訂閱週期', d.options['訂閱週期'], x ? x['訂閱週期'] : '');
  const start = dateField('訂閱開始日', x ? x['訂閱開始日'] : '', { quick: [['今天', () => todayStr(0)]] });
  const cancelDate = dateField('取消訂閱日', x ? x['取消訂閱日'] : '', { quick: [['今天', () => todayStr(0)], ['清除', '']], emptyHint: '還在使用中' });
  const canceled = checkField('已取消訂閱', x && x['取消訂閱'] === true, () => { cancelDate.el.style.display = canceled.checked ? '' : 'none'; });
  cancelDate.el.style.display = x && x['取消訂閱'] === true ? '' : 'none';
  const importance = selectField('重要性', d.options['重要性'], x ? x['重要性'] : '');
  const memo = textField('備註', x ? x['備註'] : '', { multiline: true, rows: 2 });
  const url = textField('付款網址', x ? x['付款URL'] : '', { type: 'url', placeholder: 'https://…' });
  const tags = multiChips('分類標籤', d.options['分類標籤'], x ? x['分類標籤'] : []);
  const body = h('div', null, err.el, product.el, h('div', { class: 'grid-2' }, fee.el, cycle.el), start.el, canceled.el, cancelDate.el, importance.el, tags.el, memo.el, url.el,
    x && safeUrl(x['付款URL']) ? h('a', { class: 'btn btn-sm', href: safeUrl(x['付款URL']), target: '_blank', rel: 'noopener noreferrer' }, icon('external'), '開啟付款頁面') : null);

  async function save(btn) {
    err.show('');
    const payload = {
      '產品': product.value.trim(), '訂閱費': fee.value, '訂閱週期': cycle.value, '訂閱開始日': start.value,
      '取消訂閱': canceled.checked, '取消訂閱日': cancelDate.value, '重要性': importance.value,
      '備註': memo.value, '付款URL': url.value.trim(), '分類標籤': tags.value,
    };
    if (!payload['產品']) return err.show('請填產品名稱', product.el);
    // 每月金額／下次付款日等是試算表公式算的，新增的那筆要等背景重抓才會有，先留空
    const fields = Object.assign({}, payload, { '訂閱費': payload['訂閱費'] === '' ? '' : Number(payload['訂閱費']) },
      x ? {} : { '每月金額': '', '上次付款日': '', '下次付款日': '', '即將付款': false, '累積訂閱日': '', '總計花費': '', '訂閱費負擔提示': '' });
    if (x) saveRow('update_subscription', Object.assign(payload, { '訂閱ID': x['訂閱ID'] }), { list: 'subscriptions', idField: '訂閱ID', id: x['訂閱ID'], fields, toast: '已儲存' });
    else saveRow('create_subscription', payload, { list: 'subscriptions', idField: '訂閱ID', fields, toast: '已新增訂閱' });
    ref.sheet.close();
  }
  const extra = x ? [h('button', { class: 'btn btn-danger', type: 'button', 'aria-label': '刪除', onclick: async () => {
    const ok = await confirmDialog({ title: '刪除訂閱', message: `確定要刪除「${x['產品']}」嗎？此動作無法復原。（只是不再使用的話，可以勾「已取消訂閱」保留紀錄）`, confirmText: '刪除', danger: true });
    if (!ok) return;
    deleteRow('delete_subscription', { '訂閱ID': x['訂閱ID'] }, { list: 'subscriptions', idField: '訂閱ID', id: x['訂閱ID'], toast: '已刪除' });
    ref.sheet.close();
  } }, icon('trash'))] : [];
  ref.sheet = openSheet({ title: x ? '編輯訂閱' : '新增訂閱', body, footer: formFooter(ref, save, { extra }), guard: true });
}
