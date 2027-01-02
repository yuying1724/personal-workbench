import { h, mount } from '../dom.js';
import { icon } from '../icons.js';
import { state } from '../store.js';
import { write, saveRow, deleteRow, systemName } from '../data.js';
import { openSheet, confirmDialog, toast } from '../ui.js';
import { safeUrl } from '../util.js';
import { pageHead, stats, empty, viewState, searchBox, mountList, filterSelect, textField, selectField, multiChips, segField, field, formFooter, errorBanner, progress, badge } from './common.js';

/**
 * 想看清單（電影／影集／動畫…）：想看 → 在看 → 看完。
 *  - 集數想記才記：有填「看到第幾集」的才會出現「+1 集」；沒填的只切換狀態
 *  - 有分季的可以填「第幾季」（也是想記才記）；集數與總集數指的是這一季，看完這一季可以直接「繼續看下一季」
 *  - 看完時順手評分，接著列出優先順序最高的幾部讓你挑下一部；「幫我挑一部」在目前的篩選條件下隨機抽
 *  - 不做推播提醒（休閒清單不催）
 */
export const WATCH_STATUSES = ['想看', '在看', '看完', '不看了'];
const PRI_RANK = { '高': 0, '中': 1, '低': 2 };
const GROUPS = [
  { key: '在看', label: '在看' },
  { key: '想看', label: '想看' },
  { key: '看完', label: '看完' },
  { key: '不看了', label: '不看了' },
];

const priRank = (w) => (w['優先順序'] in PRI_RANK ? PRI_RANK[w['優先順序']] : 3);
/** 想看的排序：優先順序高的在前，同一級先加進來的在前 */
function byPriority(a, b) { return priRank(a) - priRank(b) || String(a['片單ID']).localeCompare(String(b['片單ID'])); }
const hasEp = (w) => w['看到第幾集'] !== '' && w['看到第幾集'] !== null && w['看到第幾集'] !== undefined;
const hasTotal = (w) => Number(w['總集數']) > 0;
const hasSeason = (w) => Number(w['第幾季']) > 0;
const pending = (w) => String(w['片單ID']).startsWith('tmp-');
/** 平台可以複選：後端給陣列；萬一拿到的是字串（舊資料／舊版後端）就用「、」拆開 */
export function platformsOf(w) {
  const v = w ? w['平台'] : null;
  const list = Array.isArray(v) ? v : (v ? String(v).split('、') : []);
  return list.map((x) => String(x).trim()).filter(Boolean);
}

export function watchStats(list) {
  const by = { '想看': 0, '在看': 0, '看完': 0, '不看了': 0 };
  (list || []).forEach((w) => { if (by[w['狀態']] !== undefined) by[w['狀態']]++; });
  return { total: (list || []).length, want: by['想看'], watching: by['在看'], done: by['看完'], dropped: by['不看了'] };
}
function recalcWatchStats() {
  const prev = state.data.watchStats;
  state.data.watchStats = watchStats(state.data.watchlist);
  return () => { state.data.watchStats = prev; };
}

/** 只改幾個欄位（+1 集、改狀態、評分）：畫面先改，背景送出 */
function patchWatch(row, patch, toastText) {
  if (pending(row)) { toast('這一筆還在儲存中，請等幾秒再試'); return Promise.resolve(null); }
  // 視窗開著的時候背景可能重抓過資料（物件換新），所以用 ID 找現在清單裡的那一筆
  const w = (state.data.watchlist || []).find((x) => x['片單ID'] === row['片單ID']) || row;
  return write('set_watch_fields', Object.assign({ '片單ID': w['片單ID'] }, patch), {
    toast: toastText,
    optimistic: () => {
      const snap = Object.assign({}, w);
      Object.assign(w, patch);
      if (patch['狀態'] === '看完' && snap['狀態'] !== '看完' && hasTotal(w) && !('看到第幾集' in patch)) w['看到第幾集'] = Number(w['總集數']);
      const undoStats = recalcWatchStats();
      return () => { Object.keys(w).forEach((k) => delete w[k]); Object.assign(w, snap); undoStats(); };
    },
  });
}

function starsView(n) {
  const v = Number(n) || 0;
  return h('span', { class: 'stars', 'aria-label': v ? `${v} 顆星` : '還沒評分' }, [1, 2, 3, 4, 5].map((i) => icon(i <= v ? 'starFill' : 'star', i <= v ? 'star' : 'star-off')));
}
/** 可以點的五顆星；再點一次同一顆＝清掉 */
function starsInput(value, testid) {
  let cur = Number(value) || 0;
  const wrap = h('div', { class: 'stars-input', role: 'radiogroup', 'aria-label': '評分', 'data-testid': testid || 'watch-stars' });
  const paint = () => mount(wrap, [1, 2, 3, 4, 5].map((i) => h('button', { type: 'button', class: 'star-btn' + (i <= cur ? ' on' : ''), 'aria-label': `${i} 顆星`, 'aria-pressed': String(i <= cur), 'data-star': String(i), onclick: () => { cur = cur === i ? 0 : i; paint(); } }, icon(i <= cur ? 'starFill' : 'star'))));
  paint();
  return { el: wrap, get value() { return cur; } };
}

function metaLine(w) {
  // 總集數：正在看而且有記集數的已經畫成進度條（5 / 12），其他情況（想看、看完、沒記集數）寫成「共 12 集」
  const showTotal = hasTotal(w) && !(w['狀態'] === '在看' && hasEp(w));
  const parts = [w['類型'], hasSeason(w) ? `第 ${w['第幾季']} 季` : '', showTotal ? `共 ${w['總集數']} 集` : '', platformsOf(w).join('、')].filter(Boolean);
  const out = [];
  parts.forEach((p, i) => { if (i) out.push(' · '); out.push(p); });
  if (w['優先順序']) { if (out.length) out.push(' · '); out.push(badge('優先 ' + w['優先順序'], w['優先順序'] === '高' ? 'warn' : 'mute')); }
  return out;
}

/** 單一列（想看清單頁、總覽頁共用）。點列＝編輯；右邊依狀態有「開始看」／「+1 集」「看完」 */
export function watchRow(w) {
  const st = w['狀態'];
  let prog = null;
  if (st === '在看' && hasEp(w)) {
    prog = hasTotal(w) ? progress((Number(w['看到第幾集']) / Number(w['總集數'])) * 100, `${w['看到第幾集']} / ${w['總集數']}`)
      : h('div', { class: 's' }, `看到第 ${w['看到第幾集']} 集`);
  }
  const actions = [];
  if (st === '想看') {
    const url = safeUrl(w['連結']);
    if (url) actions.push(h('a', { class: 'icon-btn open-link', href: url, target: '_blank', rel: 'noopener noreferrer', title: '開啟連結', 'aria-label': `開啟「${w['名稱']}」的連結`, 'data-testid': 'watch-open' }, icon('external')));
    actions.push(h('button', { type: 'button', class: 'icon-btn accent', title: '開始看', 'aria-label': `開始看「${w['名稱']}」`, 'data-testid': 'watch-start', onclick: () => patchWatch(w, { '狀態': '在看' }, '開始看了') }, icon('play')));
  } else if (st === '在看') {
    if (hasEp(w)) actions.push(h('button', { type: 'button', class: 'btn btn-sm ep-btn', 'aria-label': `「${w['名稱']}」多看一集`, 'data-testid': 'watch-plus', onclick: () => plusOne(w) }, '+1 集'));
    actions.push(h('button', { type: 'button', class: 'icon-btn accent', title: '看完了', 'aria-label': `「${w['名稱']}」看完了`, 'data-testid': 'watch-done', onclick: () => openFinish(w) }, icon('checkCircle')));
  }
  return h('div', { class: 'item watch-row', 'data-id': w['片單ID'] },
    h('button', { type: 'button', class: 'grow item-main watch-main', onclick: () => openWatchForm(w['片單ID']) },
      h('div', { class: 't wraptext' }, w['名稱'] || '（未命名）'),
      metaLine(w).length || st === '看完' ? h('div', { class: 's wraptext' }, st === '看完' ? [starsView(w['評分']), metaLine(w).length ? ' · ' : null] : null, metaLine(w)) : null,
      st === '看完' && w['心得'] ? h('div', { class: 's wraptext review' }, w['心得']) : null,
      prog),
    actions);
}

function plusOne(w) {
  const next = (Number(w['看到第幾集']) || 0) + 1;
  if (hasTotal(w) && next > Number(w['總集數'])) { openFinish(w); return; }
  patchWatch(w, { '看到第幾集': next }, `看到第 ${next} 集`);
  if (hasTotal(w) && next === Number(w['總集數'])) setTimeout(() => openFinish(w, '最後一集看完了！'), 350);
}

/** 目前篩選條件下的清單（頁面與「幫我挑一部」共用） */
function filtered(list, f) {
  const q = (f.q || '').toLowerCase();
  return list.filter((w) => {
    if (q && !((w['名稱'] || '') + ' ' + (w['備註'] || '')).toLowerCase().includes(q)) return false;
    if (f.type && w['類型'] !== f.type) return false;
    if (f.platform && !platformsOf(w).includes(f.platform)) return false;
    return true;
  });
}

export function renderWatch(root) {
  const d = state.data;
  const list = d.watchlist || [];
  const vs = viewState('watch', { q: '', type: '', platform: '', collapsed: { '看完': true, '不看了': true } }, () => renderWatch(root));
  const f = vs.v;
  const s = d.watchStats || watchStats(list);
  const types = [...new Set((d.options['片單類型'] || []).concat(list.map((w) => w['類型']).filter(Boolean)))];
  const platforms = [...new Set((d.options['片單平台'] || []).concat(list.flatMap(platformsOf)))];
  if (f.type && !types.includes(f.type)) f.type = '';
  const rows = filtered(list, f);
  const groups = { '在看': [], '想看': [], '看完': [], '不看了': [] };
  rows.forEach((w) => { (groups[w['狀態']] || groups['想看']).push(w); });
  groups['想看'].sort(byPriority);
  groups['在看'].sort(byPriority);
  groups['看完'].sort((a, b) => String(b['看完日期'] || '').localeCompare(String(a['看完日期'] || '')) || String(b['片單ID']).localeCompare(String(a['片單ID'])));
  const collapsed = f.collapsed || {};
  const chips = h('div', { class: 'chips chip-filter' },
    h('button', { type: 'button', class: 'chip' + (f.type ? '' : ' on'), onclick: () => vs.set({ type: '' }) }, '全部類型'),
    types.map((t) => h('button', { type: 'button', class: 'chip' + (f.type === t ? ' on' : ''), 'data-type': t, onclick: () => vs.set({ type: f.type === t ? '' : t }) }, t)));
  const pickBtn = h('button', { type: 'button', class: 'btn btn-sm', 'data-testid': 'watch-pick', onclick: () => openPick(groups['想看']) }, icon('shuffle'), '幫我挑一部');

  mountList(root,
    pageHead(systemName('想看清單', '想看清單'), list.length ? pickBtn : null),
    stats([['想看', s.want ?? 0], ['在看', s.watching ?? 0], ['看完', s.done ?? 0]]),
    h('div', { class: 'toolbar' },
      searchBox(f.q, '搜尋名稱…', (q) => vs.set({ q })),
      types.length ? chips : null,
      h('div', { class: 'filters' }, filterSelect(f.platform, '全部平台', platforms, (v) => vs.set({ platform: v }))),
      h('div', { class: 'count muted small' }, `共 ${rows.length} / ${list.length} 筆`)),
    rows.length ? GROUPS.filter((g) => groups[g.key].length).map((g) => {
      const isCollapsed = !!collapsed[g.key];
      return h('div', { class: 'card group' + (isCollapsed ? ' collapsed' : ''), 'data-group': g.key },
        h('button', { class: 'group-head', type: 'button', 'aria-expanded': String(!isCollapsed), onclick: () => vs.set({ collapsed: Object.assign({}, collapsed, { [g.key]: !isCollapsed }) }) },
          icon('chevronDown', 'caret'), h('span', null, g.label), h('span', { class: 'muted' }, `（${groups[g.key].length}）`)),
        isCollapsed ? null : h('ul', { class: 'list' }, groups[g.key].map((w) => h('li', null, watchRow(w)))));
    }) : h('div', { class: 'card' }, empty(list.length ? '沒有符合條件的項目' : '還沒有東西，想到什麼想看的，按右下角 + 加進來', list.length ? null : '🎬')));
}

/** 看完了：評分＋一句心得（都可以不填），存完接著問「接下來看什麼？」 */
export function openFinish(w, headline) {
  const stars = starsInput(w['評分'], 'finish-stars');
  const review = textField('心得（可以不寫）', w['心得'] || '', { multiline: true, rows: 2 });
  const done = (withRating) => {
    const patch = { '狀態': '看完' };
    if (withRating) { patch['評分'] = stars.value; patch['心得'] = review.value.trim(); }
    // 還有想看的 → 接著跳「接下來看什麼？」，那個視窗本身就是回饋，不另外跳提示（免得蓋住清單）
    const hasNext = (state.data.watchlist || []).some((x) => x['狀態'] === '想看' && x['片單ID'] !== w['片單ID']);
    patchWatch(w, patch, hasNext ? null : '已標成看完');
    sheet.close();
    if (hasNext) setTimeout(() => openNext(w), 250);
  };
  // 有記第幾季、正在看的：可能只是這一季看完 → 給一顆「繼續看下一季」（季數＋1；有在記集數的歸零；總集數清掉，下一季不一定一樣）
  const nextSeason = hasSeason(w) && w['狀態'] === '在看' ? Number(w['第幾季']) + 1 : 0;
  const goNext = () => {
    const patch = { '第幾季': nextSeason };
    if (hasEp(w)) patch['看到第幾集'] = 0;
    if (hasTotal(w)) patch['總集數'] = '';
    patchWatch(w, patch, `接著看第 ${nextSeason} 季`);
    sheet.close();
  };
  const sheet = openSheet({ title: headline || '看完了！', body: h('div', { 'data-testid': 'finish-sheet' },
    nextSeason ? h('div', { class: 'next-season' }, h('span', { class: 'muted small grow' }, `只是第 ${w['第幾季']} 季看完，還有下一季？`),
      h('button', { class: 'btn btn-sm', type: 'button', 'data-testid': 'finish-next-season', onclick: goNext }, `繼續看第 ${nextSeason} 季`)) : null,
    h('p', { class: 'muted', style: { marginTop: 0 } }, `「${w['名稱']}」給幾顆星？`),
    stars.el, h('div', { style: { marginTop: '12px' } }, review.el)),
  footer: [h('button', { class: 'btn', type: 'button', 'data-testid': 'finish-skip', onclick: () => done(false) }, '不評分'),
    h('button', { class: 'btn btn-primary', type: 'button', 'data-testid': 'finish-save', onclick: () => done(true) }, '儲存')] });
}

/** 接下來看什麼？列出想看裡優先順序最高的幾部，點一下就變成「在看」 */
function openNext(justDone) {
  const want = (state.data.watchlist || []).filter((w) => w['狀態'] === '想看' && w['片單ID'] !== justDone['片單ID']).sort(byPriority);
  if (!want.length) return;
  const sheet = openSheet({ title: '接下來看什麼？', body: h('div', { 'data-testid': 'next-sheet' },
    h('p', { class: 'muted small', style: { marginTop: 0 } }, '想看清單裡優先順序最高的幾部，點一下就開始看。'),
    h('ul', { class: 'list' }, want.slice(0, 5).map((w) => h('li', null, h('button', { type: 'button', class: 'item next-item', 'data-testid': 'next-item', onclick: () => { patchWatch(w, { '狀態': '在看' }, `開始看「${w['名稱']}」`); sheet.close(); } },
      h('div', { class: 'grow' }, h('div', { class: 't wraptext' }, w['名稱']), metaLine(w).length ? h('div', { class: 's' }, metaLine(w)) : null),
      h('span', { class: 'accent-text' }, icon('play'))))))),
  footer: [h('button', { class: 'btn', type: 'button', onclick: () => sheet.close() }, '先不用'),
    want.length > 1 ? h('button', { class: 'btn', type: 'button', 'data-testid': 'next-random', onclick: () => { sheet.close(); openPick(want); } }, icon('shuffle'), '幫我挑一部') : null] });
}

/** 幫我挑一部：從（目前篩選後的）想看裡隨機抽，可以一直換 */
function openPick(candidates) {
  const pool = candidates.filter((w) => w['狀態'] === '想看');
  if (!pool.length) { toast('目前的篩選條件下沒有「想看」的項目'); return; }
  let cur = null;
  const box = h('div', { class: 'pick-box', 'data-testid': 'pick-sheet' });
  const roll = () => {
    const others = pool.filter((w) => w !== cur);
    const from = others.length ? others : pool;
    cur = from[Math.floor(Math.random() * from.length)];
    mount(box,
      h('div', { class: 'pick-name', 'data-testid': 'pick-name' }, cur['名稱']),
      metaLine(cur).length ? h('div', { class: 'muted' }, metaLine(cur)) : null,
      cur['備註'] ? h('div', { class: 'muted small wraptext', style: { marginTop: '6px' } }, cur['備註']) : null,
      safeUrl(cur['連結']) ? h('a', { class: 'link-btn', href: safeUrl(cur['連結']), target: '_blank', rel: 'noopener noreferrer' }, icon('external'), ' 看介紹') : null,
      h('div', { class: 'muted small', style: { marginTop: '10px' } }, pool.length > 1 ? `從 ${pool.length} 部想看的裡面抽的` : '想看的只有這一部'));
  };
  roll();
  const sheet = openSheet({ title: '幫我挑一部', body: box,
    footer: [pool.length > 1 ? h('button', { class: 'btn', type: 'button', 'data-testid': 'pick-again', onclick: roll }, icon('shuffle'), '換一部') : h('button', { class: 'btn', type: 'button', onclick: () => sheet.close() }, '關閉'),
      h('button', { class: 'btn btn-primary', type: 'button', 'data-testid': 'pick-go', onclick: () => { patchWatch(cur, { '狀態': '在看' }, `開始看「${cur['名稱']}」`); sheet.close(); } }, icon('play'), '就看這部')] });
}

export function openWatchForm(id, defaults = {}) {
  const d = state.data;
  const w = id ? (d.watchlist || []).find((x) => x['片單ID'] === id) : null;
  const ref = {};
  const err = errorBanner();
  const name = textField('名稱', w ? w['名稱'] : defaults['名稱'] || '');
  const type = selectField('類型', d.options['片單類型'] || [], w ? w['類型'] : defaults['類型'] || '');
  const platform = multiChips('在哪裡看（可複選）', d.options['片單平台'] || [], platformsOf(w));
  const pri = segField('優先順序', [['', '不設定'], ['高', '高'], ['中', '中'], ['低', '低']], w ? w['優先順序'] || '' : '');
  const season = textField('第幾季', w && hasSeason(w) ? w['第幾季'] : '', { type: 'number', min: 1, inputmode: 'numeric', placeholder: '不分季就空著' });
  const ep = textField('看到第幾集', w && hasEp(w) ? w['看到第幾集'] : '', { type: 'number', min: 0, inputmode: 'numeric', placeholder: '不記也可以' });
  const total = textField('總集數', w && hasTotal(w) ? w['總集數'] : '', { type: 'number', min: 0, inputmode: 'numeric', placeholder: '不知道可以空著' });
  const stars = starsInput(w ? w['評分'] : 0, 'form-stars');
  const review = textField('心得', w ? w['心得'] : '', { multiline: true, rows: 2 });
  const doneBox = h('div', null, field('評分', stars.el), review.el);
  const status = segField('狀態', WATCH_STATUSES.map((s) => [s, s]), w ? w['狀態'] || '想看' : defaults['狀態'] || '想看', () => syncStatus());
  const link = textField('連結', w ? w['連結'] : '', { type: 'url', placeholder: 'https://…（預告片、介紹頁）' });
  const openBtn = h('a', { class: 'btn', target: '_blank', rel: 'noopener noreferrer' }, icon('external'), '開啟');
  const syncOpen = () => { const u = safeUrl(link.value.trim()); if (u) openBtn.href = u; else openBtn.removeAttribute('href'); openBtn.style.display = u ? '' : 'none'; };
  link.input.addEventListener('input', syncOpen);
  syncOpen();
  const linkField = field('連結', h('div', { class: 'input-btn' }, link.input, openBtn));
  const notes = textField('備註', w ? w['備註'] : '', { multiline: true, rows: 2, placeholder: '誰推薦的、想看的原因…' });
  // 總集數隨時都能填（還沒開始看也可以先記，挑片時看得到有幾集）；「看到第幾集」開始看之後才出現
  const epHint = h('p', { class: 'muted small', style: { margin: '-6px 0 12px' } });
  const epRow = h('div', null, h('div', { class: 'grid-2' }, ep.el, total.el), epHint);
  function syncStatus() {
    const want = status.value === '想看';
    doneBox.style.display = status.value === '看完' ? '' : 'none';
    ep.el.style.display = want && String(ep.value).trim() === '' ? 'none' : ''; // 之前記過集數、又改回想看的，欄位留著看得到
    epHint.textContent = want ? '總集數想記才填。開始看之後可以記「看到第幾集」。有分季的，填這一季的集數。'
      : '集數想記才填；有填「看到第幾集」，清單上才會出現「+1 集」。有分季的，集數和總集數填這一季的。';
  }
  const body = h('div', null, err.el, name.el, h('div', { class: 'grid-2' }, type.el, season.el), platform.el, status.el, pri.el, epRow, doneBox, linkField, notes.el);
  syncStatus();

  async function save() {
    err.show('');
    const num = (f, label) => {
      const raw = String(f.value).trim();
      if (raw === '') return '';
      const n = Number(raw);
      if (isNaN(n) || n < 0 || Math.floor(n) !== n) { err.show(label + '請填 0 以上的整數', f.el); throw new Error('invalid'); }
      return n;
    };
    let epV, totalV, seasonV;
    try { seasonV = num(season, '第幾季'); epV = num(ep, '看到第幾集'); totalV = num(total, '總集數'); } catch (e) { return; }
    if (seasonV === 0) seasonV = '';
    const payload = {
      '名稱': name.value.trim(), '類型': type.value, '狀態': status.value, '優先順序': pri.value, '平台': platform.value,
      '第幾季': seasonV, '看到第幾集': epV, '總集數': totalV,
      '評分': status.value === '看完' ? stars.value || '' : (w ? w['評分'] : ''), '心得': status.value === '看完' ? review.value.trim() : (w ? w['心得'] || '' : ''),
      '連結': link.value.trim(), '備註': notes.value.trim(),
    };
    if (!payload['名稱']) return err.show('請填名稱', name.el);
    if (epV !== '' && totalV !== '' && totalV > 0 && epV > totalV) return err.show('看到第幾集不能超過總集數', ep.el);
    if (payload['狀態'] === '看完' && totalV !== '' && totalV > 0 && epV === '') payload['看到第幾集'] = totalV;
    const spec = { list: 'watchlist', idField: '片單ID', recalc: recalcWatchStats };
    if (w) saveRow('update_watch', Object.assign({ '片單ID': w['片單ID'] }, payload), Object.assign(spec, { id: w['片單ID'], fields: payload, toast: '已儲存' }));
    else saveRow('create_watch', payload, Object.assign(spec, { fields: Object.assign({ '看完日期': '' }, payload), toast: '已加進想看清單' }));
    ref.sheet.close();
  }
  const extra = w ? [h('button', { class: 'btn btn-danger', type: 'button', 'aria-label': '刪除', onclick: async () => {
    const ok = await confirmDialog({ title: '刪除', message: `確定要刪除「${w['名稱']}」嗎？此動作無法復原。`, confirmText: '刪除', danger: true });
    if (!ok) return;
    deleteRow('delete_watch', { '片單ID': w['片單ID'] }, { list: 'watchlist', idField: '片單ID', id: w['片單ID'], recalc: recalcWatchStats, toast: '已刪除' });
    ref.sheet.close();
  } }, icon('trash'))] : [];
  ref.sheet = openSheet({ title: w ? '編輯' : '加進想看清單', body, footer: formFooter(ref, save, { extra }), guard: true });
}
