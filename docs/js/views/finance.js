import { h, mount } from '../dom.js';
import { icon } from '../icons.js';
import { call } from '../api.js';
import { safeUrl } from '../util.js';

/**
 * 總覽的「財務待辦」卡（唯讀）：向後端 finance_todo 拿財務系統「現在要處理」的摘要。
 * 財務系統才是正本：在財務那邊處理完，下次讀到就不見了；這裡不能改任何財務資料，點按鈕會打開財務網站的待辦頁。
 * 只在財務那邊有「分類待確認」（categoryChecks > 0）時才顯示；沒有、沒設定財務連結（configured:false）或讀不到，整張卡都不顯示。讀過的結果在這次開啟期間留著，5 分鐘內切回總覽不重抓。
 */
const STALE_MS = 5 * 60000;
let cache = null; // { data, at }
let inflight = null;

function load(refresh) {
  if (inflight && !refresh) return inflight;
  inflight = call('finance_todo', refresh ? { refresh: true } : {}, { timeoutMs: 30000 })
    .then((data) => { cache = { data: data || { configured: false }, at: Date.now() }; return cache.data; })
    .finally(() => { inflight = null; });
  return inflight;
}

function todoUrl(site) {
  const base = safeUrl(site || '') || 'https://yuying1724.github.io/finance-web/';
  return base.replace(/#.*$/, '').replace(/\/?$/, '/') + '#/todo';
}

function timeLabel(ms) {
  if (!ms) return '';
  return new Date(ms).toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit' });
}

/** 要不要顯示這張卡：讀得到、而且財務有分類待確認 */
function visible(d) { return !!(d && d.configured !== false && d.ok && d.categoryChecks > 0); }

function body(box, d, opts = {}) {
  if (!visible(d)) { mount(box); box.hidden = true; return; }
  box.hidden = false;
  const reloadBtn = h('button', { class: 'btn btn-sm', type: 'button', 'data-testid': 'finance-refresh', 'aria-label': '重新讀取財務待辦', onclick: () => refreshInto(box, opts.after) }, icon('refresh'));
  const head = h('div', { class: 'row-flex between', style: { alignItems: 'center' } },
    h('h3', { style: { margin: 0 } }, d.ok ? (d.count ? `現在要處理 ${d.count} 件` : '目前沒有要處理的事 🎉') : '讀不到財務待辦'),
    reloadBtn);
  const rows = d.ok && d.count ? h('ul', { class: 'list', 'data-testid': 'finance-lines' },
    (d.lines || []).map((l) => h('li', null, h('div', { class: 'item compact' }, h('span', { class: 'wraptext' }, l)))),
    d.more ? h('li', null, h('div', { class: 'item compact muted small' }, `…還有 ${d.more} 項`)) : null) : null;
  mount(box, h('div', { class: 'card', 'data-testid': 'finance-card' },
    head,
    opts.loading ? h('div', { class: 'muted small' }, '讀取中…') : null,
    !d.ok ? h('div', { class: 'muted small wraptext', style: { marginTop: '6px' } }, d.error || '請稍後再試') : null,
    rows,
    h('div', { class: 'row-flex between', style: { alignItems: 'center', marginTop: '6px' } },
      h('span', { class: 'muted small' }, d.fetchedAt ? '讀取於 ' + timeLabel(d.fetchedAt) : ''),
      h('a', { class: 'link-btn', href: todoUrl(d.site), target: '_blank', rel: 'noopener', 'data-testid': 'finance-open' }, '打開財務待辦 ', icon('external')))));
}

function refreshInto(box, after) {
  if (cache) body(box, cache.data, { loading: true, after });
  const done = (d) => { if (after) after(d); else body(box, d); };
  load(true).then(done).catch((e) => done({ configured: true, ok: false, error: e.message || '讀取失敗' }));
}

/** 總覽用：先放一個區塊，資料回來再填；財務沒有分類待確認（或沒設定、讀不到）就保持隱藏 */
export function financeSection() {
  const box = h('div', { 'data-testid': 'home-finance-body' });
  const sec = h('section', { class: 'section', 'data-testid': 'home-finance' },
    h('div', { class: 'section-link' }, icon('cash'), h('span', { class: 'grow' }, '財務待辦')), box);
  const show = (d) => { body(box, d, { after: show }); sec.hidden = !visible(d); };
  if (cache) show(cache.data);
  else sec.hidden = true;
  if (!cache || Date.now() - cache.at > STALE_MS) {
    load(false).then(show).catch((e) => {
      if (e.code === 'BAD_ACTION') { show({ configured: false }); return; } // 後端還是舊版：先不顯示
      if (cache) return;
      show({ configured: true, ok: false, error: e.message || '讀取失敗' });
    });
  }
  return sec;
}
