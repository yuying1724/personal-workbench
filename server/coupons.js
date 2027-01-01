/**
 * 過期的讀墨折價券自動刪除：每天一次（搭每小時排程 pushJob，台灣時間過了午夜的第一次執行），
 * 把「昨天以前到期、還沒處理」的讀墨券任務永久刪除，刪法跟網站上按刪除一樣（子任務、分類、Google 日曆行程一起清掉）。
 *  - 只認任務名稱開頭是「[Readmoo]折價券」的任務；到期日當天還能用，所以隔天才刪。
 *  - 不會刪：已完成／已取消／已跳過的、沒有到期日或到期日不是日期的、還沒到期的，以及其他所有任務。
 *  - 一天只做一次，不是每小時：白天手滑把到期日改錯、把用過的券取消勾選，還有時間改回來。
 *    中途失敗（例如剛好有裝置在存檔）就不記「今天做過了」，下一個小時再試。
 *  - 不想用了：指令碼屬性 COUPON_PURGE 設成 off。
 */
var WbCoupons = (function () {
  var PREFIX = '[Readmoo]折價券';
  var SWITCH_PROP = 'COUPON_PURGE';
  var LAST_PROP = 'COUPON_PURGE_LAST'; // 最近一次做完的日期 yyyy-MM-dd
  var KEEP_STATUS = ['已完成', '已取消', '已跳過'];

  function isExpired(task, today) {
    var due = task['到期日'];
    return String(task['任務名稱'] || '').trim().indexOf(PREFIX) === 0 &&
      KEEP_STATUS.indexOf(task['狀態'] || '') < 0 &&
      typeof due === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(due) && due < today;
  }

  /** 排程用：不丟錯。回傳 { ok, deleted:[名稱] } 或 { ok:false, skipped|error } */
  function runHourly(nowMs) {
    try {
      var props = PropertiesService.getScriptProperties();
      if (String(props.getProperty(SWITCH_PROP) || '').trim().toLowerCase() === 'off') return { ok: false, skipped: 'off' };
      var today = Utilities.formatDate(new Date(nowMs), 'Asia/Taipei', 'yyyy-MM-dd');
      if (props.getProperty(LAST_PROP) === today) return { ok: false, skipped: 'done' };
      var deleted = [];
      var lock = LockService.getScriptLock();
      lock.waitLock(20000);
      try {
        // 在鎖裡面才讀，確保判斷用的是最新狀態（別台裝置剛勾完成的不會被刪）
        sheetToObjects_('任務').filter(function (t) { return isExpired(t, today); }).forEach(function (t) {
          var r = deleteTask_({ '任務ID': t['任務ID'] });
          deleted.push(t['任務名稱']);
          Logger.log('過期讀墨券已刪除：' + t['任務ID'] + ' ' + t['任務名稱'] + '（' + t['到期日'] + ' 到期）' + (r.calendarError ? '；日曆行程沒刪到' : ''));
        });
        props.setProperty(LAST_PROP, today);
      } finally { lock.releaseLock(); }
      return { ok: true, deleted: deleted };
    } catch (e) {
      try { Logger.log('刪除過期讀墨券失敗，下一個小時再試：' + (e && e.stack ? e.stack : e)); } catch (x) { /* ignore */ }
      return { ok: false, error: String(e && e.message || e) };
    }
  }

  return { runHourly: runHourly, isExpired: isExpired, PREFIX: PREFIX, SWITCH_PROP: SWITCH_PROP, LAST_PROP: LAST_PROP };
})();
