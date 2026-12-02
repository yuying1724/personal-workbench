'use strict';
/** 想看清單：分頁／選項自動建立、新增／修改／只改幾個欄位／刪除、看完日期、統計、選項改名連動 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadBackend } = require('./helpers/backend.js');

const J = (x) => JSON.parse(JSON.stringify(x));
const tw = (offset) => { const d = new Date(Date.now() + 8 * 3600000); d.setUTCDate(d.getUTCDate() + offset); return d.toISOString().slice(0, 10); };

test('第一次登入載入資料時自動建立分頁、選項欄、系統索引（只做一次，不會重複加）；還沒建之前讀取回空清單', () => {
  const b = loadBackend();
  b.setup();
  assert.equal(b.ss.getSheetByName('想看清單'), null);
  // 還沒建：單獨讀不會壞
  assert.deepEqual(J(b.call('watch_bundle').data), { watchlist: [], watchStats: { total: 0, want: 0, watching: 0, done: 0, dropped: 0 } });
  assert.ok(b.call('all').ok, '分頁不存在時整包讀取照樣成功');
  const boot = b.call('bootstrap');
  assert.ok(boot.ok, JSON.stringify(boot));
  const sh = b.ss.getSheetByName('想看清單');
  assert.ok(sh);
  assert.deepEqual(sh.dump()[0], ['片單ID', '名稱', '類型', '狀態', '優先順序', '平台', '看到第幾集', '總集數', '評分', '心得', '連結', '備註', '建立時間', '更新時間', '看完日期']);
  assert.deepEqual(J(boot.data.options['片單類型']), ['電影', '影集', '動畫', '綜藝', '紀錄片']);
  assert.deepEqual(J(boot.data.options['片單平台']), ['Netflix', 'Disney+', '動畫瘋', 'YouTube', '電影院']);
  assert.deepEqual(J(boot.data.watchlist), []);
  assert.equal(boot.data.watchStats.total, 0);
  assert.ok(boot.data.systemIndex.some((x) => x['主表分頁名稱'] === '想看清單' && x['系統名稱'] === '想看清單'));
  assert.equal(b.state.props.WATCHLIST_READY, '1');
  assert.deepEqual(J(boot.data.options['任務分類']), ['工作', '生活', '學習'], '原本的選項不受影響');
  // 再載入一次：不重複加
  const writes = b.ss.writes;
  const boot2 = b.call('bootstrap').data;
  assert.equal(boot2.systemIndex.filter((x) => x['主表分頁名稱'] === '想看清單').length, 1);
  assert.equal(Object.keys(boot2.options).filter((k) => k === '片單類型').length, 1);
  assert.equal(b.ss.writes, writes, '第二次不寫試算表');
  // 使用者自己在分類管理加的選項、刪掉預設的，重新確認也不會被蓋回去
  b.call('add_option', { field: '片單類型', value: '日劇' });
  b.call('delete_option', { field: '片單平台', value: '電影院' });
  delete b.state.props.WATCHLIST_READY;
  const boot3 = b.call('bootstrap').data;
  assert.ok(boot3.options['片單類型'].includes('日劇')); assert.ok(!boot3.options['片單平台'].includes('電影院'));
});

test('新增（只填名稱也可以）、整筆修改、刪除；數字欄位與狀態有檢查；像數字的片名不會被當成數字', () => {
  const b = loadBackend();
  b.setup(); b.call('bootstrap');
  const r = b.call('create_watch', { '名稱': '沙丘：第二部' });
  assert.ok(r.ok, JSON.stringify(r)); assert.match(r.data.id, /^W\d{4}$/);
  assert.equal(r.reload.name, 'watch_bundle');
  let w = r.reload.data.watchlist[0];
  assert.deepEqual([w['名稱'], w['狀態'], w['類型'], w['優先順序'], w['看到第幾集'], w['總集數'], w['評分'], w['看完日期']], ['沙丘：第二部', '想看', '', '', '', '', '', '']);
  assert.equal(w['建立時間'], tw(0));
  const id2 = b.call('create_watch', { '名稱': '1917', '類型': '電影', '平台': 'Netflix', '優先順序': '高', '連結': 'https://example.com/1917', '備註': '同事推薦' }).data.id;
  const id3 = b.call('create_watch', { '名稱': '葬送的芙莉蓮 第二季', '類型': '動畫', '狀態': '在看', '看到第幾集': 3, '總集數': 12, '平台': '動畫瘋' }).data.id;
  let list = b.call('watchlist').data;
  assert.equal(list.length, 3);
  w = list.find((x) => x['片單ID'] === id2);
  assert.equal(w['名稱'], '1917'); assert.equal(typeof w['名稱'], 'string'); assert.equal(w['優先順序'], '高'); assert.equal(w['連結'], 'https://example.com/1917');
  w = list.find((x) => x['片單ID'] === id3);
  assert.deepEqual([w['看到第幾集'], w['總集數'], w['狀態']], [3, 12, '在看']);
  assert.deepEqual(J(b.call('watch_stats').data), { total: 3, want: 2, watching: 1, done: 0, dropped: 0 });
  // 整筆修改：建立時間保留
  const up = b.call('update_watch', { '片單ID': id2, '名稱': '1917', '類型': '電影', '狀態': '想看', '優先順序': '低', '平台': 'Disney+', '看到第幾集': '', '總集數': '', '評分': '', '心得': '', '連結': '', '備註': '改了' });
  assert.ok(up.ok, JSON.stringify(up));
  w = b.call('watchlist').data.find((x) => x['片單ID'] === id2);
  assert.deepEqual([w['優先順序'], w['平台'], w['備註'], w['連結'], w['建立時間']], ['低', 'Disney+', '改了', '', tw(0)]);
  // 檢查
  assert.match(b.call('create_watch', { '名稱': '  ' }).error.message, /請填名稱/);
  assert.match(b.call('create_watch', { '名稱': 'x', '狀態': '亂寫' }).error.message, /狀態不正確/);
  assert.match(b.call('create_watch', { '名稱': 'x', '優先順序': '超高' }).error.message, /優先順序不正確/);
  assert.match(b.call('create_watch', { '名稱': 'x', '看到第幾集': -1 }).error.message, /看到第幾集請填 0 以上的整數/);
  assert.match(b.call('create_watch', { '名稱': 'x', '總集數': 1.5 }).error.message, /總集數請填/);
  assert.match(b.call('create_watch', { '名稱': 'x', '評分': 6 }).error.message, /評分請填 1～5/);
  assert.match(b.call('update_watch', { '片單ID': 'W9999', '名稱': 'x' }).error.message, /找不到這一筆/);
  assert.equal(b.call('watchlist').data.length, 3, '檢查沒過的不會存');
  // 刪除；刪掉後 ID 不重用
  assert.ok(b.call('delete_watch', { '片單ID': id3 }).ok);
  assert.equal(b.call('watchlist').data.length, 2);
  assert.notEqual(b.call('create_watch', { '名稱': '新的' }).data.id, id3);
  assert.equal(b.post({ action: 'create_watch', params: { '名稱': 'x' } }).error.code, 'AUTH_REQUIRED');
});

test('set_watch_fields 只改有給的欄位：+1 集、改狀態、看完（記看完日期、有總集數就補滿、評分心得）、改回想看清掉看完日期', () => {
  const b = loadBackend();
  b.setup(); b.call('bootstrap');
  const id = b.call('create_watch', { '名稱': '影集 A', '類型': '影集', '狀態': '在看', '看到第幾集': 3, '總集數': 8, '平台': 'Netflix', '備註': '原本的備註', '優先順序': '高' }).data.id;
  const get = () => b.call('watchlist').data.find((x) => x['片單ID'] === id);
  // +1 集：其他欄位不動
  let r = b.call('set_watch_fields', { '片單ID': id, '看到第幾集': 4 });
  assert.ok(r.ok, JSON.stringify(r)); assert.equal(r.reload.name, 'watch_bundle');
  let w = get();
  assert.deepEqual([w['看到第幾集'], w['總集數'], w['狀態'], w['備註'], w['平台'], w['優先順序'], w['名稱']], [4, 8, '在看', '原本的備註', 'Netflix', '高', '影集 A']);
  // 看完＋評分＋心得：記看完日期、集數補滿
  assert.ok(b.call('set_watch_fields', { '片單ID': id, '狀態': '看完', '評分': 5, '心得': '結局很好' }).ok);
  w = get();
  assert.deepEqual([w['狀態'], w['評分'], w['心得'], w['看到第幾集'], w['看完日期']], ['看完', 5, '結局很好', 8, tw(0)]);
  assert.deepEqual(J(b.call('watch_stats').data), { total: 1, want: 0, watching: 0, done: 1, dropped: 0 });
  // 只改評分：看完日期不變
  b.call('set_watch_fields', { '片單ID': id, '評分': 4 });
  w = get(); assert.equal(w['評分'], 4); assert.equal(w['看完日期'], tw(0)); assert.equal(w['心得'], '結局很好');
  // 改回想看：看完日期清掉；評分 0 ＝清掉
  b.call('set_watch_fields', { '片單ID': id, '狀態': '想看', '評分': 0 });
  w = get(); assert.deepEqual([w['狀態'], w['看完日期'], w['評分']], ['想看', '', '']);
  // 沒有總集數的標成看完：集數不動
  const id2 = b.call('create_watch', { '名稱': '電影 B', '類型': '電影' }).data.id;
  b.call('set_watch_fields', { '片單ID': id2, '狀態': '看完' });
  w = b.call('watchlist').data.find((x) => x['片單ID'] === id2);
  assert.deepEqual([w['狀態'], w['看到第幾集'], w['看完日期']], ['看完', '', tw(0)]);
  // 檢查
  assert.match(b.call('set_watch_fields', { '片單ID': id, '狀態': '怪' }).error.message, /狀態不正確/);
  assert.match(b.call('set_watch_fields', { '片單ID': id, '看到第幾集': 'abc' }).error.message, /看到第幾集請填/);
  assert.match(b.call('set_watch_fields', { '片單ID': 'W9999', '狀態': '在看' }).error.message, /找不到這一筆/);
});

test('分類管理：片單類型／平台的使用筆數、改名會連動到清單', () => {
  const b = loadBackend();
  b.setup(); b.call('bootstrap');
  b.call('create_watch', { '名稱': 'a', '類型': '動畫', '平台': '動畫瘋' });
  b.call('create_watch', { '名稱': 'b', '類型': '動畫', '平台': 'Netflix' });
  b.call('create_watch', { '名稱': 'c', '類型': '電影', '平台': 'Netflix' });
  const admin = b.call('admin_bundle').data;
  assert.deepEqual(J(admin.optionUsage['片單類型']), { '動畫': 2, '電影': 1 });
  assert.deepEqual(J(admin.optionUsage['片單平台']), { '動畫瘋': 1, 'Netflix': 2 });
  assert.ok(b.call('rename_option', { field: '片單類型', oldValue: '動畫', newValue: '動漫' }).ok);
  const list = b.call('watchlist').data;
  assert.deepEqual(list.map((x) => x['類型']), ['動漫', '動漫', '電影']);
  assert.ok(b.call('options').data['片單類型'].includes('動漫'));
});

test('預載（Sheets API 一次讀完）和逐張讀的結果一樣；分頁建立後預載有包含想看清單', () => {
  const b = loadBackend();
  b.setup(); b.call('bootstrap');
  b.call('create_watch', { '名稱': '影集 A', '類型': '影集', '狀態': '看完', '看到第幾集': 8, '總集數': 8, '評分': 4, '心得': '好看' });
  b.call('create_watch', { '名稱': '300', '類型': '電影' });
  const fast = b.call('bootstrap').data, slow = b.call('bootstrap', { noPreload: true }).data;
  assert.deepEqual(J(fast.watchlist), J(slow.watchlist));
  assert.deepEqual(J(fast.watchStats), J(slow.watchStats));
  assert.equal(fast.watchlist[1]['名稱'], '300'); assert.equal(typeof fast.watchlist[1]['名稱'], 'string');
  assert.equal(fast.watchlist[0]['看完日期'], tw(0));
});
