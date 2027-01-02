import { h, mount } from '../dom.js';
import { icon } from '../icons.js';
import { state, notify } from '../store.js';
import WbLogic from '../shared-logic.js';
import { write, saveRow, deleteRow, systemName } from '../data.js';
import { call } from '../api.js';
import { openSheet, confirmDialog, withBusy, errorText, toast } from '../ui.js';
import {
  todayStr, thisSundayStr, dateLabel, decodeRepeatRule, encodeRepeatRule, repeatRuleLabel, canSkipTask, uniqueValues, TASK_CLOSED,
} from '../util.js';
import {
  pageHead, stats, empty, viewState, searchBox, mountList, filterSelect, textField, dateField, selectField, checkField, multiChips, field, weekdayPicker, formFooter, errorBanner, badge,
} from './common.js';

const DEFAULT_TASK_CAT = '代辦清單'; // 新增任務時預設選起來的分類
const SHOPPING_CAT = '購物';
// 「寫進哪個日曆」選單的清單：第一次用到才跟後端要，之後這次開著 App 都用同一份（失敗就下次再試）
let calListPromise = null;
function loadCalendars() {
  if (!calListPromise) calListPromise = call('task_calendars').catch((e) => { calListPromise = null; throw e; });
  return calListPromise;
}
          // 選了這個分類，表單多一排「取貨地點」，名稱自動組成「[取貨-地點]品名」

const GROUPS = [
  { key: 'overdue', label: '以前的' },
  { key: 'today', label: '今天' },
  { key: 'future', label: '未來' },
  { key: 'noDue', label: '沒有到期日' },
  { key: 'done', label: '已完成／已取消／已跳過' },
];

// ---------- 多選模式（一次改多筆的到期日）：只存在記憶體，離開任務頁就結束 ----------
let selecting = false;
const selected = new Set();
function exitSelect() { selecting = false; selected.clear(); }
// 列表上展開子任務的任務（只記在記憶體，重新整理畫面時保持展開）
const expandedSubs = new Set();
window.addEventListener('hashchange', exitSelect);

export function projectNameById(id) {
  const p = (state.data.projects || []).find((x) => x['專案ID'] === id);
  return p ? p['專案名稱'] || '' : '';
}

export function renderTasks(root) {
  const d = state.data;
  const tasks = d.tasks || [];
  const vs = viewState('tasks', { q: '', status: '', priority: '', project: '', cats: [], collapsed: { done: true } }, () => renderTasks(root));
  const f = vs.v;
  const s = d.taskStats || {};

  const cats = uniqueValues(tasks, '分類', true);
  const catSet = new Set((f.cats || []).filter((c) => cats.includes(c)));
  const rows = tasks.filter((t) => {
    if (f.q && !(t['任務名稱'] || '').toLowerCase().includes(f.q.toLowerCase())) return false;
    if (f.status && t['狀態'] !== f.status) return false;
    if (f.priority && t['優先順序'] !== f.priority) return false;
    if (f.project && t['所屬專案'] !== f.project) return false;
    if (catSet.size && !(t['分類'] || []).some((c) => catSet.has(c))) return false;
    return true;
  });

  const today = todayStr(0);
  const groups = { overdue: [], today: [], future: [], noDue: [], done: [] };
  rows.forEach((t) => {
    if (TASK_CLOSED.includes(t['狀態'] || '')) { groups.done.push(t); return; }
    const due = t['到期日'] || '';
    if (!due) groups.noDue.push(t);
    else if (due < today) groups.overdue.push(t);
    else if (due === today) groups.today.push(t);
    else groups.future.push(t);
  });
  ['overdue', 'today', 'future'].forEach((k) => groups[k].sort((a, b) => (a['到期日'] || '').localeCompare(b['到期日'] || '') || (b['星標'] === true) - (a['星標'] === true)));
  groups.noDue.sort((a, b) => (b['星標'] === true) - (a['星標'] === true) || (a['任務名稱'] || '').localeCompare(b['任務名稱'] || '', 'zh-Hant'));
  groups.done.sort((a, b) => (b['到期日'] || '').localeCompare(a['到期日'] || ''));

  const collapsed = f.collapsed || {};
  const rerender = () => renderTasks(root);
  // 已經不存在的（別台刪掉了）就從選取裡拿掉
  const alive = new Set(tasks.map((t) => t['任務ID']));
  [...selected].forEach((id) => { if (!alive.has(id)) selected.delete(id); });
  const selectable = (t) => !String(t['任務ID']).startsWith('tmp-');
  const toggleOne = (t) => {
    if (!selectable(t)) { toast('這筆任務還在儲存中，請等幾秒再選'); return; }
    if (selected.has(t['任務ID'])) selected.delete(t['任務ID']); else selected.add(t['任務ID']);
    rerender();
  };
  const selectBtn = h('button', { type: 'button', class: 'btn btn-sm' + (selecting ? ' btn-primary' : ''), 'data-testid': 'task-select-toggle', onclick: () => { if (selecting) exitSelect(); else selecting = true; rerender(); } }, selecting ? '完成' : '選取');
  const groupSelectAll = (key) => {
    const list = groups[key].filter(selectable);
    const all = list.length > 0 && list.every((t) => selected.has(t['任務ID']));
    return h('button', { type: 'button', class: 'link-btn nowrap', 'data-testid': 'task-select-all-' + key, onclick: () => {
      list.forEach((t) => { if (all) selected.delete(t['任務ID']); else selected.add(t['任務ID']); });
      rerender();
    } }, all ? '取消全選' : '全選');
  };
  const chips = h('div', { class: 'chips chip-filter' },
    h('button', { type: 'button', class: 'chip' + (catSet.size ? '' : ' on'), onclick: () => vs.set({ cats: [] }) }, '全部分類'),
    cats.map((c) => h('button', { type: 'button', class: 'chip' + (catSet.has(c) ? ' on' : ''), onclick: () => {
      const next = new Set(catSet); if (next.has(c)) next.delete(c); else next.add(c); vs.set({ cats: [...next] });
    } }, c)));

  mountList(root,
    pageHead(systemName('任務', '任務'), tasks.length ? selectBtn : null),
    stats([['總任務數', s.total ?? 0], ['已完成', s.completed ?? 0, ` / ${s.total ?? 0}`], ['逾期', s.overdue ?? 0], ['3 天內到期', s.dueSoon ?? 0], ['星標未完成', s.starredOpen ?? 0]]),
    h('div', { class: 'toolbar' },
      searchBox(f.q, '搜尋任務名稱…', (q) => vs.set({ q })),
      h('div', { class: 'filters' },
        filterSelect(f.status, '全部狀態', uniqueValues(tasks, '狀態'), (v) => vs.set({ status: v })),
        filterSelect(f.priority, '全部優先順序', uniqueValues(tasks, '優先順序'), (v) => vs.set({ priority: v })),
        filterSelect(f.project, '全部專案', (d.projects || []).map((p) => [p['專案ID'], p['專案名稱'] || p['專案ID']]), (v) => vs.set({ project: v }))),
      cats.length ? chips : null,
      h('div', { class: 'count muted small' }, `共 ${rows.length} / ${tasks.length} 筆`)),
    rows.length ? GROUPS.filter((g) => groups[g.key].length).map((g) => {
      const isCollapsed = !!collapsed[g.key];
      const head = h('button', { class: 'group-head', type: 'button', 'aria-expanded': String(!isCollapsed), onclick: () => vs.set({ collapsed: Object.assign({}, collapsed, { [g.key]: !isCollapsed }) }) },
        icon('chevronDown', 'caret'), h('span', { class: g.key === 'overdue' ? 'bad-text' : '' }, g.label), h('span', { class: 'muted' }, `（${groups[g.key].length}）`));
      const sel = selecting ? { has: (t) => selected.has(t['任務ID']), toggle: toggleOne } : null;
      return h('div', { class: 'card group' + (isCollapsed ? ' collapsed' : ''), 'data-group': g.key },
        selecting && !isCollapsed ? h('div', { class: 'group-top' }, head, groupSelectAll(g.key)) : head,
        isCollapsed ? null : h('ul', { class: 'list' }, groups[g.key].map((t) => h('li', null, taskRow(t, g.key, sel)))));
    }) : h('div', { class: 'card' }, empty(tasks.length ? '沒有符合條件的任務' : '還沒有任務，按右下角 + 新增', tasks.length ? null : '✅')),
    selecting ? h('div', { class: 'select-bar', 'data-testid': 'task-select-bar', role: 'toolbar', 'aria-label': '已選取的任務' },
      h('span', { class: 'grow' }, selected.size ? `已選 ${selected.size} 筆` : '點任務來選取'),
      h('button', { type: 'button', class: 'btn btn-sm', onclick: () => { exitSelect(); rerender(); } }, '取消'),
      h('button', { type: 'button', class: 'btn btn-sm btn-primary', disabled: !selected.size, 'data-testid': 'task-reschedule', onclick: () => {
        openReschedule(tasks.filter((t) => selected.has(t['任務ID'])), () => { exitSelect(); rerender(); });
      } }, icon('calendar'), '改日期')) : null);
}

/** 一次改多筆的到期日：三種改法（同一天／整批順延／從某天起每天排 N 筆），先預覽「哪一筆從幾號改到幾號」再確定 */
function openReschedule(list, onDone) {
  const today = todayStr(0);
  const dues = list.map((t) => t['到期日']).filter(Boolean).sort();
  const daysBetween = (a, b) => Math.round((WbLogic.parseYmd(b) - WbLogic.parseYmd(a)) / 86400000);
  // 順延的預設天數：讓最早那一筆剛好落在今天（都沒過期就 1 天）
  const catchUp = dues.length && dues[0] < today ? daysBetween(dues[0], today) : 1;
  const st = { mode: list.length > 1 ? 'spread' : 'same', date: today, days: catchUp, start: today, perDay: Math.min(2, list.length) };
  const body = h('div', { 'data-testid': 'reschedule-sheet' });
  const okBtn = h('button', { class: 'btn btn-primary', type: 'button', 'data-testid': 'reschedule-ok' });
  const plan = () => WbLogic.planReschedule(list, st.mode, st);
  const num = (label, value, min, max, onInput, testid) => {
    const inp = h('input', { type: 'number', inputmode: 'numeric', min, max, value: String(value), 'aria-label': label, 'data-testid': testid, oninput: (e) => { onInput(e.target.value === '' ? NaN : Number(e.target.value)); paintPreview(); } });
    return field(label, inp);
  };
  const previewBox = h('div', { class: 'resched-preview', 'data-testid': 'reschedule-preview' });
  function paintPreview() {
    const p = plan();
    const changes = p ? p.filter((x) => !x.skip && x.to !== x.from) : [];
    okBtn.disabled = !changes.length;
    mount(okBtn, changes.length ? `確定改 ${changes.length} 筆` : '沒有要改的');
    if (!p) { mount(previewBox, h('div', { class: 'muted small' }, '請先把上面的日期或數字填好')); return; }
    const last = p.filter((x) => x.to).map((x) => x.to).sort().pop();
    const skipped = p.filter((x) => x.skip).length, same = p.filter((x) => !x.skip && x.to === x.from).length;
    mount(previewBox,
      h('div', { class: 'muted small', style: { marginBottom: '6px' } },
        (st.mode === 'spread' && last ? `會排到 ${dateLabel(last)}。` : '') + (skipped ? `${skipped} 筆原本沒有到期日，沒辦法順延。` : '') + (same ? `${same} 筆日期沒變。` : '') || '改完會變成這樣：'),
      h('ul', { class: 'list' }, p.map((x) => h('li', { class: 'resched-row' + (x.skip || x.to === x.from ? ' muted' : '') },
        h('div', { class: 'grow wraptext' }, x.name || '（未命名）'),
        h('div', { class: 'nowrap small' }, x.from ? dateLabel(x.from) : '無日期', ' → ', h('b', null, x.skip ? '不變' : dateLabel(x.to)))))));
  }
  function paint() {
    const seg = h('div', { class: 'seg', role: 'tablist' }, [['same', '同一天'], ['shift', '整批順延'], ['spread', '每天排幾筆']].map(([v, t]) =>
      h('button', { type: 'button', class: st.mode === v ? 'on' : '', 'data-mode': v, onclick: () => { st.mode = v; paint(); } }, t)));
    let controls;
    if (st.mode === 'same') {
      const df = dateField('全部改到這一天', st.date, { quick: [['今天', () => todayStr(0)], ['明天', () => todayStr(1)], ['3 天後', () => todayStr(3)], ['這週日', () => thisSundayStr()]] });
      df.input.setAttribute('data-testid', 'reschedule-date');
      df.input.addEventListener('change', () => { st.date = df.value; paintPreview(); });
      df.input.addEventListener('input', () => { st.date = df.value; paintPreview(); });
      controls = df.el;
    } else if (st.mode === 'shift') {
      controls = h('div', null,
        num('每一筆各自往後幾天', st.days, -3650, 3650, (v) => { st.days = v; }, 'reschedule-days'),
        h('div', { class: 'chips quick' }, [[1, '1 天'], [3, '3 天'], [7, '7 天']].concat(catchUp > 1 ? [[catchUp, `${catchUp} 天（最早那筆到今天）`]] : []).map(([v, t]) =>
          h('button', { type: 'button', class: 'chip' + (st.days === v ? ' on' : ''), onclick: () => { st.days = v; paint(); } }, t))),
        h('p', { class: 'muted small' }, '原本隔幾天，改完還是隔幾天。'));
    } else {
      const df = dateField('從哪一天開始', st.start, { quick: [['今天', () => todayStr(0)], ['明天', () => todayStr(1)]] });
      df.input.setAttribute('data-testid', 'reschedule-start');
      df.input.addEventListener('change', () => { st.start = df.value; paintPreview(); });
      df.input.addEventListener('input', () => { st.start = df.value; paintPreview(); });
      controls = h('div', null, h('div', { class: 'grid-2' }, df.el, num('每天排幾筆', st.perDay, 1, 100, (v) => { st.perDay = v; }, 'reschedule-perday')),
        h('p', { class: 'muted small' }, '照原本的先後順序重新排，每天固定幾筆。'));
    }
    mount(body, h('p', { class: 'muted small', style: { marginTop: 0 } }, `要改 ${list.length} 筆任務的到期日。只改日期，其他內容和重複規則都不動。`), seg, h('div', { style: { marginTop: '12px' } }, controls), previewBox);
    paintPreview();
  }
  okBtn.onclick = () => {
    const p = plan();
    const changes = p ? p.filter((x) => !x.skip && x.to !== x.from) : [];
    if (!changes.length) return;
    const byId = new Map(list.map((t) => [t['任務ID'], t]));
    write('set_task_dues', { items: changes.map((x) => ({ '任務ID': x.id, '到期日': x.to })) }, {
      toast: `已更新 ${changes.length} 筆任務的到期日`,
      optimistic: () => {
        const prev = changes.map((x) => [byId.get(x.id), x.from]);
        changes.forEach((x) => { byId.get(x.id)['到期日'] = x.to; });
        const undoStats = recalcTaskStats();
        return () => { prev.forEach(([t, d]) => { t['到期日'] = d; }); undoStats(); };
      },
    });
    sheet.close();
    onDone();
  };
  const sheet = openSheet({ title: '改到期日', body, footer: [h('button', { class: 'btn', type: 'button', onclick: () => sheet.close() }, '取消'), okBtn] });
  paint();
}

/** 單一任務列（任務頁、首頁、專案頁共用） */
export function taskRow(t, groupKey, select) {
  const status = t['狀態'] || '';
  const isDone = TASK_CLOSED.includes(status);
  const subs = t['子任務'] || [];
  const meta = [];
  if (t['到期日']) meta.push(h('span', { class: groupKey === 'overdue' ? 'bad-text' : '' }, dateLabel(t['到期日'])));
  if (t['優先順序']) meta.push(t['優先順序']);
  if ((t['分類'] || []).length) meta.push(t['分類'].join('、'));
  if (t['所屬專案']) { const n = projectNameById(t['所屬專案']); if (n) meta.push(h('span', { class: 'nowrap' }, icon('folder'), ' ', n)); }
  if (status && status !== '已完成' && status !== '待辦') meta.push(badge(status));
  const withDots = [];
  meta.forEach((m, i) => { if (i) withDots.push(' · '); withDots.push(m); });

  // 多選模式：前面的框變成「選取」（圓的，跟打勾完成區分），點整列也是選取，不開表單
  const picked = !!select && select.has(t);
  const check = select
    ? h('input', { type: 'checkbox', class: 'big-check pick-check', checked: picked, 'aria-label': '選取', 'data-testid': 'task-pick', onchange: () => select.toggle(t) })
    : h('input', { type: 'checkbox', class: 'big-check', checked: isDone, 'aria-label': '完成', onchange: (e) => toggleTaskDone(t, e.target.checked) });
  // 子任務：右邊顯示進度（例如 1/3），點一下在列表上展開，直接勾，不用進編輯頁（多選模式時只顯示進度）
  const subDone = subs.filter((x) => x['完成']).length;
  const open = !select && subs.length > 0 && expandedSubs.has(t['任務ID']);
  let subToggle = null, subBox = null;
  if (subs.length) {
    const label = `${subDone}/${subs.length}`;
    subToggle = select
      ? h('span', { class: 'sub-count muted small nowrap', 'data-testid': 'task-sub-count' }, label)
      : h('button', { type: 'button', class: 'sub-toggle nowrap' + (subDone === subs.length ? ' all' : ''), 'data-testid': 'task-sub-toggle',
        'aria-expanded': String(open), 'aria-label': `子任務 ${label}，${open ? '收起' : '展開'}`, onclick: (e) => {
          const row = e.currentTarget.closest('.task-row');
          const nowOpen = !expandedSubs.has(t['任務ID']);
          if (nowOpen) expandedSubs.add(t['任務ID']); else expandedSubs.delete(t['任務ID']);
          e.currentTarget.setAttribute('aria-expanded', String(nowOpen));
          e.currentTarget.classList.toggle('open', nowOpen);
          const box = row && row.nextElementSibling && row.nextElementSibling.classList.contains('sub-inline') ? row.nextElementSibling : null;
          if (box) box.hidden = !nowOpen;
        } }, icon('chevronRight', 'caret'), label);
    if (open) subToggle.classList.add('open');
    if (!select) {
      subBox = h('div', { class: 'sub-inline', 'data-testid': 'task-sub-list', hidden: !open },
        subs.map((st, i) => h('label', { class: 'sub-line' + (st['完成'] ? ' done' : '') },
          h('input', { type: 'checkbox', class: 'big-check', checked: !!st['完成'], 'aria-label': '子任務完成：' + (st['內容'] || ''), onchange: (e) => toggleSubtaskDone(t, i, e.target.checked) }),
          h('span', { class: 'wraptext' }, st['內容'] || ''))));
    }
  }
  const row = h('div', { class: 'item task-row' + (isDone ? ' done' : '') + (picked ? ' picked' : ''), 'data-id': t['任務ID'] },
    check,
    h('button', { type: 'button', class: 'grow item-main', onclick: () => (select ? select.toggle(t) : openTaskForm(t['任務ID'])) },
      h('div', { class: 't wraptext' }, t['星標'] ? icon('starFill', 'star') : null, t['星標'] ? ' ' : null, t['任務名稱'] || '（未命名）',
        t['重複規則'] ? h('span', { class: 'muted', title: '重複：' + repeatRuleLabel(t['重複規則']) }, ' ', icon('repeat')) : null,
        t['寫進日曆'] === true && t['到期日'] ? h('span', { class: 'muted', title: '已寫進 Google 日曆', 'data-testid': 'task-cal-icon' }, ' ', icon('calendar')) : null),
      withDots.length ? h('div', { class: 's wraptext' }, withDots) : null),
    subToggle,
    canSkipTask(t) && !select ? h('button', { type: 'button', class: 'icon-btn', title: '跳過本次', 'aria-label': '跳過本次', onclick: () => skipTask(t) }, icon('skip')) : null);
  return subBox ? [row, subBox] : row;
}

/** 列表上直接勾／取消一個子任務：先改畫面、背景送出；後端只改這一個子任務的完成（不會蓋掉別台改過的其他內容） */
export async function toggleSubtaskDone(t, index, checked) {
  if (String(t['任務ID']).startsWith('tmp-')) { toast('這筆任務還在儲存中，請等幾秒再勾'); notify(); return; }
  const st = (t['子任務'] || [])[index];
  if (!st) { notify(); return; }
  await write('set_subtask', { '任務ID': t['任務ID'], '序號': index, '內容': st['內容'], '完成': checked }, {
    optimistic: () => {
      const prev = st['完成'];
      st['完成'] = checked;
      return () => { st['完成'] = prev; };
    },
  });
}

/** 任務統計（跟後端 getTaskStats_ 是同一份程式：shared/logic.js），樂觀更新時在本機重算 */
export function computeTaskStats(tasks) {
  return WbLogic.taskStats(tasks, todayStr(0), todayStr(3));
}

/** 用本機資料重算任務統計，回傳還原函式 */
export function recalcTaskStats() {
  const prev = state.data.taskStats;
  state.data.taskStats = computeTaskStats(state.data.tasks);
  return () => { state.data.taskStats = prev; };
}

/** 打勾／取消：先改畫面、背景送出；後端只改狀態（不會用這台裝置的舊資料蓋掉別台改過的內容）。有重複規則的話後端會自動產生下一筆 */
export async function toggleTaskDone(t, checked, opts = {}) {
  if (String(t['任務ID']).startsWith('tmp-')) { toast('這筆任務還在儲存中，請等幾秒再打勾'); notify(); return; }
  // 還有子任務沒完成：先問要不要一起完成；按取消就什麼都不改（框框跳回沒勾）
  const openSubs = checked ? (t['子任務'] || []).filter((x) => !x['完成']) : [];
  if (openSubs.length) {
    const ok = await confirmDialog({ title: '還有子任務沒完成', message: `還有 ${openSubs.length} 個子任務沒完成，要一起完成嗎？`, confirmText: '一起完成' });
    if (!ok) { notify(); return; } // 重畫一次讓框框跳回沒勾
  }
  const payload = { '任務ID': t['任務ID'], '狀態': checked ? '已完成' : '待辦' };
  if (openSubs.length) payload['完成子任務'] = true;
  const r = await write('set_task_status', payload, {
    toast: opts.toast || (checked ? '已完成' : '已改回待辦'),
    optimistic: () => {
      const prev = t['狀態'], prevStats = state.data.taskStats;
      t['狀態'] = checked ? '已完成' : '待辦';
      openSubs.forEach((x) => { x['完成'] = true; });
      state.data.taskStats = computeTaskStats(state.data.tasks);
      return () => { t['狀態'] = prev; openSubs.forEach((x) => { x['完成'] = false; }); state.data.taskStats = prevStats; };
    },
  });
  if (r && r.nextTaskCreated) setTimeout(() => toast('已自動產生下一次的任務'), 400);
}

export function taskPayload(t, patch) {
  return Object.assign({
    '任務ID': t['任務ID'], '任務名稱': t['任務名稱'], '優先順序': t['優先順序'], '狀態': t['狀態'], '到期日': t['到期日'], '星標': t['星標'],
    '重複規則': t['重複規則'], '備註': t['備註'], '分類': t['分類'], '所屬專案': t['所屬專案'], '子任務': t['子任務'],
    '寫進日曆': t['寫進日曆'] === true, '日曆': t['日曆'] || '',
  }, patch || {});
}

async function skipTask(t, sheet) {
  const ok = await confirmDialog({ title: '跳過本次', message: '這一次先不做，但下一輪的待辦任務還是會照重複規則自動產生。確定要跳過嗎？', confirmText: '跳過本次' });
  if (!ok) return;
  const r = await write('skip_task', { '任務ID': t['任務ID'] }, { toast: '已跳過本次' });
  if (r && sheet) sheet.close();
}

export function openTaskForm(id, defaults = {}) {
  const d = state.data;
  const t = id ? (d.tasks || []).find((x) => x['任務ID'] === id) : null;
  const rep = decodeRepeatRule(t ? t['重複規則'] : '');
  const ref = {};
  const err = errorBanner();

  // 取貨任務（名稱是「[取貨-地點]品名」）：名稱欄只放品名，地點在下面那排選
  const pickup0 = WbLogic.parsePickup(t ? t['任務名稱'] : defaults['任務名稱'] || '');
  const name = textField('任務名稱', pickup0 ? pickup0.item : (t ? t['任務名稱'] : defaults['任務名稱'] || ''));
  // 新增時預設分類「代辦清單」（選項裡有才帶；不要就點掉或改選別的）；呼叫端有指定就照它的
  const taskCats = d.options['任務分類'] || [];
  const usesDefaultCat = !t && !('分類' in defaults) && taskCats.includes(DEFAULT_TASK_CAT);
  let defaultCatTouched = false; // 使用者自己點過「代辦清單」就不再自動幫他加減
  const cats = multiChips('分類', taskCats, t ? t['分類'] : ('分類' in defaults ? defaults['分類'] : (usesDefaultCat ? [DEFAULT_TASK_CAT] : [])), (now, clicked) => {
    if (clicked === DEFAULT_TASK_CAT) defaultCatTouched = true;
    if (usesDefaultCat && !defaultCatTouched && clicked === SHOPPING_CAT) {
      // 選了「購物」→ 預設的「代辦清單」自動拿掉；又把「購物」點掉、而且沒選別的 → 放回預設
      if (now.includes(SHOPPING_CAT)) cats.setValue(now.filter((c) => c !== DEFAULT_TASK_CAT));
      else if (!now.length) cats.setValue([DEFAULT_TASK_CAT]);
    }
    syncPickup();
  });

  // ---- 取貨地點（分類有「購物」，或這筆本來就是取貨任務時才出現）----
  // loc：null＝還沒選（新增時一定要選）、''＝不用取貨、其他＝地點；OTHER＝要自己打一個新地點
  const OTHER = '\u0000other';
  const knownLocs = WbLogic.pickupLocations(d.tasks);
  let loc = pickup0 ? pickup0.loc : (t ? '' : null);
  const otherInput = h('input', { type: 'text', maxlength: 20, placeholder: '新的取貨地點，例如：全家', 'aria-label': '新的取貨地點', 'data-testid': 'pickup-other', style: { display: 'none', marginTop: '8px' }, oninput: () => paintPickupHint() });
  const pickupHint = h('div', { class: 'hint', 'data-testid': 'pickup-hint' });
  const locChip = (value, label) => h('button', { type: 'button', class: 'chip', 'data-loc': value === OTHER ? 'other' : value === '' ? 'none' : value, onclick: () => { loc = value; paintPickup(); if (value === OTHER) otherInput.focus(); } }, label);
  const locChips = knownLocs.map((l) => locChip(l, l)).concat([locChip(OTHER, '其他…'), locChip('', '不用取貨')]);
  const pickupEl = h('div', { class: 'field', 'data-testid': 'pickup-field' }, h('span', { class: 'lbl' }, '取貨地點'), h('div', { class: 'chips' }, locChips), otherInput, pickupHint);
  const pickedLoc = () => (loc === OTHER ? otherInput.value.trim() : loc);
  const pickupShown = () => cats.value.includes(SHOPPING_CAT) || (!!pickup0 && loc !== '');
  function paintPickupHint() {
    const l = pickedLoc();
    pickupHint.textContent = loc === null ? '選一個地點；單純要買的東西選「不用取貨」。上面的任務名稱只要打品名。'
      : l ? '名稱會存成：' + WbLogic.composePickup(l, name.value.trim() || '品名') : (loc === OTHER ? '打上新的地點，下次就會出現在選項裡。' : '不加「取貨」前綴，名稱照上面打的存。');
  }
  function paintPickup() {
    const sel = loc === OTHER ? 'other' : loc === '' ? 'none' : loc;
    locChips.forEach((b) => b.classList.toggle('on', loc !== null && b.dataset.loc === sel));
    otherInput.style.display = loc === OTHER ? '' : 'none';
    paintPickupHint();
  }
  function syncPickup() { pickupEl.style.display = pickupShown() ? '' : 'none'; paintPickup(); }
  name.input.addEventListener('input', paintPickupHint);
  const project = selectField('所屬專案', (d.projects || []).map((p) => [p['專案ID'], p['專案名稱'] || p['專案ID']]), t ? t['所屬專案'] : defaults['所屬專案'] || '', { emptyLabel: '（無）' });
  // 新增時預設今天（要沒有到期日就按「無日期」）；呼叫端有指定（包含指定成空的）就照它的
  const due = dateField('到期日', t ? t['到期日'] || '' : ('到期日' in defaults ? defaults['到期日'] || '' : todayStr(0)), { quick: [['今天', () => todayStr(0)], ['明天', () => todayStr(1)], ['3 天後', () => todayStr(3)], ['這週日', thisSundayStr], ['無日期', '']], emptyHint: '沒有到期日' });
  const star = checkField('星標（重要）', t ? t['星標'] === true : !!defaults['星標']);
  // 寫進 Google 日曆：只有勾了的任務才會在到期日那天建全天行程（改日期、完成、刪除會跟著更新）
  const calHint = h('div', { class: 'hint', 'data-testid': 'cal-hint' });
  const calendar = checkField('寫進 Google 日曆', t ? t['寫進日曆'] === true : !!defaults['寫進日曆'], () => paintCalHint());
  calendar.input.setAttribute('data-testid', 'task-calendar');
  // 寫進哪個日曆：勾了才出現；清單跟後端要（Google 日曆裡自己的日曆）。新增時預設選上次用的，編輯時選這筆任務原本的
  const calPick = h('select', { 'aria-label': '寫進哪個日曆', 'data-testid': 'task-cal-pick' });
  const calPickNote = h('div', { class: 'hint', 'data-testid': 'cal-pick-note' });
  const calPickEl = h('div', { class: 'field', 'data-testid': 'cal-pick-field', style: { display: 'none' } }, h('span', { class: 'lbl' }, '寫進哪個日曆'), calPick, calPickNote);
  let calLoaded = false;
  function paintCalPick() {
    calPickEl.style.display = calendar.checked ? '' : 'none';
    if (!calendar.checked || calLoaded) return;
    calPick.style.display = 'none';
    calPickNote.textContent = '讀取你的日曆中…';
    loadCalendars().then((r) => {
      const list = (r && r.calendars) || [];
      const want = t && t['日曆'] ? t['日曆'] : (t ? r.defaultId : (r.lastId || r.defaultId));
      calPick.replaceChildren(...list.map((c) => h('option', { value: c.id, selected: c.id === want }, c.name + (c.primary ? '（預設）' : ''))));
      if (!list.some((c) => c.id === want) && list.length) calPick.value = r.defaultId;
      calLoaded = true;
      calPick.style.display = '';
      calPickNote.textContent = t && t['日曆'] && !list.some((c) => c.id === t['日曆']) ? '原本選的日曆已經不在了，會改寫進預設日曆。' : '';
    }).catch(() => {
      calPickNote.textContent = '讀不到你的日曆清單，這次會寫進原本的日曆（沒選過就是預設日曆）。';
    });
  }
  function paintCalHint() {
    calHint.textContent = !calendar.checked ? '' : due.value ? '會在到期日當天建一個全天行程，改日期或完成時跟著更新。' : '要有到期日才會寫進日曆。';
    paintCalPick();
  }
  const calEl = h('div', null, calendar.el, calHint, calPickEl);
  const notes = textField('備註', t ? t['備註'] : '', { multiline: true, rows: 2 });

  // ---- 重複 ----
  const freq = h('select', null, [['none', '不重複'], ['day', '每天'], ['week', '每週'], ['month', '每月'], ['year', '每年'], ['custom', '自訂文字（只記錄，不自動產生）']]
    .map(([v, l]) => h('option', { value: v, selected: rep.freq === v }, l)));
  const interval = h('input', { type: 'number', min: 1, value: rep.interval || 1, class: 'narrow', inputmode: 'numeric' });
  const unit = h('span');
  const intervalRow = h('div', { class: 'row-flex sub-row' }, '每', interval, unit);
  const wd = weekdayPicker(rep.weekdays);
  const lastDay = checkField('每月最後一天（大月小月都算到月底）', rep.lastDayOfMonth);
  const custom = h('input', { type: 'text', placeholder: '例如：牌照稅', value: rep.freq === 'custom' ? rep.label || '' : '' });
  let endType = rep.end.type || 'never';
  const endDate = h('input', { type: 'date', value: rep.end.type === 'date' ? rep.end.date : '' });
  const endCount = h('input', { type: 'number', min: 1, class: 'narrow', value: rep.end.type === 'count' ? rep.end.count : 5, inputmode: 'numeric' });
  const endRadio = (v, label, extra) => h('label', { class: 'check' },
    h('input', { type: 'radio', name: 'repeatEnd', value: v, checked: endType === v, onchange: () => { endType = v; syncRepeat(); } }), label, extra || null);
  const endBox = h('div', { class: 'sub-box' }, h('div', { class: 'lbl' }, '重複截止'),
    endRadio('never', '一直重複'), endRadio('date', '到日期', endDate), endRadio('count', '重複次數', h('span', { class: 'row-flex' }, endCount, '次')));
  function syncRepeat() {
    const v = freq.value;
    const structured = ['day', 'week', 'month', 'year'].includes(v);
    unit.textContent = { day: '天', week: '週', month: '個月', year: '年' }[v] || '';
    intervalRow.style.display = structured ? '' : 'none';
    wd.el.style.display = v === 'week' ? '' : 'none';
    lastDay.el.style.display = v === 'month' ? '' : 'none';
    custom.style.display = v === 'custom' ? '' : 'none';
    endBox.style.display = structured ? '' : 'none';
    endDate.disabled = endType !== 'date';
    endCount.disabled = endType !== 'count';
  }
  freq.addEventListener('change', syncRepeat);

  // ---- 子任務 ----
  const subList = h('div', { class: 'sub-editor' });
  const addSubRow = (content, done) => {
    const row = h('div', { class: 'row-flex sub-item' },
      h('input', { type: 'checkbox', class: 'big-check', checked: !!done, 'aria-label': '子任務完成' }),
      h('input', { type: 'text', value: content || '', placeholder: '子任務內容' }),
      h('button', { type: 'button', class: 'icon-btn', 'aria-label': '刪除子任務', onclick: () => row.remove() }, icon('trash')));
    subList.appendChild(row);
    return row;
  };
  (t ? t['子任務'] : []).forEach((st) => addSubRow(st['內容'], st['完成']));

  const body = h('div', null, err.el,
    name.el, cats.el, pickupEl, project.el,
    due.el,
    star.el,
    calEl,
    field('重複（完成時自動產生下一筆）', h('div', { class: 'stack-sm' }, freq, intervalRow, wd.el, lastDay.el, custom, endBox)),
    notes.el,
    field('子任務', h('div', null, subList, h('button', { type: 'button', class: 'btn btn-sm', onclick: () => { const r = addSubRow('', false); r.querySelector('input[type=text]').focus(); } }, icon('plus'), '新增子任務'))));
  syncRepeat();
  syncPickup();
  paintCalHint();
  due.input.addEventListener('input', paintCalHint);
  due.input.addEventListener('change', paintCalHint); // 「今天／明天／無日期」快選也會觸發 change

  async function save(btn) {
    err.show('');
    // 取貨任務：名稱＝「[取貨-地點]品名」（使用者自己在名稱打了完整前綴也不會變成兩層）
    let finalName = name.value.trim();
    if (pickupShown()) {
      if (loc === null) { err.show('請選取貨地點；單純要買的東西選「不用取貨」', pickupEl); return; }
      const l = pickedLoc();
      if (loc === OTHER && !l) { err.show('請輸入新的取貨地點', otherInput); return; }
      if (/[\[\]]/.test(l)) { err.show('取貨地點不能有 [ ] 這兩個符號', otherInput); return; }
      const typed = WbLogic.parsePickup(finalName);
      const item = typed ? typed.item : finalName;
      if (l && !item) { err.show('請填任務名稱（要取的東西）', name.el); return; }
      finalName = l ? WbLogic.composePickup(l, item) : item;
    }
    const payload = {
      '任務名稱': finalName,
      '優先順序': t ? t['優先順序'] || '' : '', // 表單沒有這兩欄，但要原封不動送回去，不然會被清空
      '狀態': t ? t['狀態'] || '' : '待辦',
      '到期日': due.value,
      '星標': star.checked,
      '重複規則': encodeRepeatRule({
        freq: freq.value, interval: interval.value, weekdays: wd.value, customLabel: custom.value, lastDayOfMonth: lastDay.checked,
        end: { type: endType, date: endDate.value, count: endCount.value }, occurrence: rep.occurrence,
      }),
      '備註': notes.value,
      '分類': cats.value,
      '所屬專案': project.value,
      '寫進日曆': calendar.checked,
      ...(calLoaded ? { '日曆': calPick.value } : {}), // 清單沒讀到就不送，後端保留原本選的
      '子任務': [...subList.children].map((row) => ({ '內容': row.querySelector('input[type=text]').value.trim(), '完成': row.querySelector('input[type=checkbox]').checked })).filter((x) => x['內容']),
    };
    if (!payload['任務名稱']) { err.show('請填任務名稱', name.el); return; }
    if (freq.value === 'week' && !wd.value.length) { err.show('每週重複請至少選一個星期幾，或改選「不重複」', wd.el); return; }
    if (!['none', 'custom'].includes(freq.value) && !payload['到期日']) { err.show('設定重複時請填到期日（下一次的日期是從到期日往後推算的）', due.el); return; }
    const spec = { list: 'tasks', idField: '任務ID', recalc: recalcTaskStats };
    if (t) saveRow('update_task', Object.assign(payload, { '任務ID': t['任務ID'] }), Object.assign(spec, { id: t['任務ID'], toast: '已儲存' }));
    else saveRow('create_task', payload, Object.assign(spec, { toast: '已新增任務' }));
    ref.sheet.close();
  }

  const extra = [];
  if (t) extra.push(h('button', { class: 'btn btn-danger', type: 'button', 'aria-label': '刪除', onclick: async () => {
    const ok = await confirmDialog({ title: '刪除任務', message: `確定要刪除「${t['任務名稱']}」嗎？此動作無法復原。`, confirmText: '刪除', danger: true });
    if (!ok) return;
    deleteRow('delete_task', { '任務ID': t['任務ID'] }, { list: 'tasks', idField: '任務ID', id: t['任務ID'], recalc: recalcTaskStats, toast: '已刪除' });
    ref.sheet.close();
  } }, icon('trash')));
  if (canSkipTask(t)) extra.push(h('button', { class: 'btn', type: 'button', title: '跳過本次', onclick: () => skipTask(t, ref.sheet) }, icon('skip')));
  ref.sheet = openSheet({ title: t ? '編輯任務' : '新增任務', body, footer: formFooter(ref, save, { extra }), guard: true });
}
