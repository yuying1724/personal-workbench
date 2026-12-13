/**
 * 晨報摘要（唯讀給 Claude 看）：每小時把「今天要處理的事」寫進一份獨立的「每日待辦摘要」試算表。
 *  - 那份試算表是 Claude 透過 Google 雲端硬碟連接器建在你雲端硬碟裡的（只有你的帳號看得到），
 *    Claude 的晨報只讀那份，讀不到工作台和財務的正本，也不需要財務金鑰。
 *  - 內容：工作台今天到期／逾期的任務、3 天內要付款的訂閱、今天還沒打卡的習慣，加上財務系統「現在要處理」的各行。
 *  - 每次整份覆寫第一個分頁：第 1～4 列是更新時間、今天、財務讀取狀態、說明；第 5 列表頭；第 6 列起每列一件事。
 *  - 試算表 ID 可用指令碼屬性 DIGEST_SHEET_ID 換掉；設成 off＝停用（不寫）。
 *  - 寫入失敗只記在執行記錄，不影響推播。
 */
var WbDigest = (function () {
  var ID_PROP = 'DIGEST_SHEET_ID';
  var DEFAULT_ID = '11-09Zd_7NHUhPjyeqGynKGX0muhz37ylMdViIW5_kSw';
  var COLS = 4;
  var MAX_ROWS = 300;

  function sheetId() {
    var v = PropertiesService.getScriptProperties().getProperty(ID_PROP);
    v = v === null || v === undefined ? DEFAULT_ID : String(v).trim();
    if (!v || v.toLowerCase() === 'off') return '';
    return v;
  }

  /** 一律當文字寫（開頭加單引號）：避免任務名稱以 = 開頭被當成公式、日期被轉成日期格式 */
  function text(v) {
    var s = String(v === null || v === undefined ? '' : v).replace(/[\u0000-\u001f]/g, ' ').slice(0, 300);
    return s ? "'" + s : '';
  }

  function stamp(nowMs) { return Utilities.formatDate(new Date(nowMs), 'Asia/Taipei', 'yyyy-MM-dd HH:mm'); }

  /** 寫一次；回傳 { ok, rows } 或 { ok:false, skipped|error } */
  function write(nowMs) {
    var id = sheetId();
    if (!id) return { ok: false, skipped: true };
    var d = WbApi.digestRows(nowMs);
    var head = [
      ['更新時間', stamp(nowMs), '', ''],
      ['今天', d.today, '', ''],
      ['財務讀取', d.finance.text, '', ''],
      ['說明', '這份由個人工作台每小時自動覆寫，只放待辦摘要，請不要手動編輯。', '', ''],
      ['來源', '類別', '內容', '日期'],
    ];
    var body = d.rows.slice(0, MAX_ROWS);
    if (d.rows.length > MAX_ROWS) body.push(['工作台', '說明', '…還有 ' + (d.rows.length - MAX_ROWS) + ' 項沒列出', '']);
    if (!body.length) body.push(['工作台', '說明', '今天沒有要處理的事', '']);
    var all = head.concat(body).map(function (r) { var out = []; for (var j = 0; j < COLS; j++) out.push(text(r[j])); return out; });
    var sh;
    try { sh = SpreadsheetApp.openById(id).getSheets()[0]; }
    catch (e) { return { ok: false, error: '打不開晨報摘要試算表：' + String(e && e.message || e).slice(0, 120) }; }
    var old = sh.getLastRow();
    if (sh.getMaxRows && sh.getMaxRows() < all.length) sh.insertRowsAfter(sh.getMaxRows(), all.length - sh.getMaxRows());
    sh.getRange(1, 1, all.length, COLS).setValues(all);
    if (old > all.length) {
      var blank = [];
      for (var i = 0; i < old - all.length; i++) blank.push(['', '', '', '']);
      sh.getRange(all.length + 1, 1, blank.length, COLS).setValues(blank);
    }
    return { ok: true, rows: body.length, finance: d.finance.state };
  }

  /** 排程用：不丟錯，失敗記在執行記錄 */
  function runHourly(nowMs) {
    try {
      var r = write(nowMs);
      if (r && r.error) { try { Logger.log('晨報摘要寫入失敗：' + r.error); } catch (x) { /* ignore */ } }
      return r;
    } catch (e) {
      try { Logger.log('晨報摘要寫入失敗：' + (e && e.stack ? e.stack : e)); } catch (x) { /* ignore */ }
      return { ok: false, error: String(e && e.message || e) };
    }
  }

  return { write: write, runHourly: runHourly, sheetId: sheetId, ID_PROP: ID_PROP, DEFAULT_ID: DEFAULT_ID };
})();
