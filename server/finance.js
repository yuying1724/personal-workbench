/**
 * 財務系統連結：總覽的「財務待辦」卡、早上推播的財務那一行（兩個都只在財務有「分類待確認」時才出現），
 * 以及訂閱清單（2.16.0 起訂閱的正本在財務的「定期」，工作台的訂閱頁、付款提醒都改讀財務；沒設定連結才用自己的訂閱表）。
 *  - 只讀不寫：向財務系統後端的 workbenchTodo 拿「現在要處理」的摘要（跟財務推播同一套判斷），財務那邊才是正本；
 *    在財務那邊處理完，下一次讀就不見了，工作台不存任何財務資料。
 *  - 連線設定存在 Script Properties（不進試算表、不進 GitHub）：FINANCE_URL＝財務後端網址（…/exec），
 *    FINANCE_KEY＝財務試算表選單「工作台連結：產生金鑰」給的金鑰。由試算表選單「財務系統連結：設定／測試」填寫。
 *  - 讀到的結果放快取 10 分鐘（讀失敗放 2 分鐘），總覽每次打開不用都跑一趟財務後端。
 */
var WbFinance = (function () {
  var URL_PROP = 'FINANCE_URL', KEY_PROP = 'FINANCE_KEY', SITE_PROP = 'FINANCE_SITE';
  var DEFAULT_SITE = 'https://yuying1724.github.io/finance-web/';
  var CACHE_KEY = 'FIN_TODO_V2';
  var OK_TTL_SEC = 600, ERR_TTL_SEC = 120;
  var MAX_LINES = 12;

  function props() { return PropertiesService.getScriptProperties(); }
  function cache() { try { return CacheService.getScriptCache(); } catch (e) { return null; } }

  function config() {
    var p = props();
    return { url: p.getProperty(URL_PROP) || '', key: p.getProperty(KEY_PROP) || '', site: p.getProperty(SITE_PROP) || DEFAULT_SITE };
  }
  function configured() { var c = config(); return !!(c.url && c.key); }

  function validUrl(u) { return /^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(String(u || '').trim()); }

  /** 存設定（選單用）；url 或 key 給空字串＝清掉連結 */
  function setConfig(url, key) {
    var p = props();
    url = String(url || '').trim(); key = String(key || '').trim();
    if (!url && !key) { p.deleteProperty(URL_PROP); p.deleteProperty(KEY_PROP); clearCache(); return { cleared: true }; }
    if (!validUrl(url)) throw new Error('財務後端網址格式不對：要像 https://script.google.com/macros/s/…/exec');
    if (!/^[A-Za-z0-9]{32,128}$/.test(key)) throw new Error('金鑰格式不對：請貼上財務試算表選單「工作台連結：產生金鑰」顯示的那一串');
    p.setProperty(URL_PROP, url);
    p.setProperty(KEY_PROP, key);
    clearCache();
    return { cleared: false };
  }
  function clearCache() { var c = cache(); if (c) { try { c.remove(CACHE_KEY); c.remove('FIN_SUBS_V1'); } catch (e) { /* ignore */ } } }

  function clean(s) { return String(s === null || s === undefined ? '' : s).replace(/[\u0000-\u001f]/g, ' ').slice(0, 200); }

  /** 分類待確認幾筆：財務後端（0.9.95 起）會直接給 categoryChecks；舊版沒有就從「分類待確認 N 筆」那一行讀 */
  function categoryChecksOf(d, lines) {
    var n = Number(d.categoryChecks);
    if (d.categoryChecks !== undefined && d.categoryChecks !== null && isFinite(n)) return Math.max(0, Math.floor(n));
    for (var i = 0; i < lines.length; i++) { var m = /分類待確認\s*(\d+)\s*筆/.exec(lines[i]); if (m) return Number(m[1]); }
    return 0;
  }

  /** 真的連一次財務後端（不看快取）；回傳 { ok, count, lines, today, categoryChecks } 或 { ok:false, error } */
  function fetchNow() {
    var c = config();
    var res;
    try {
      res = UrlFetchApp.fetch(c.url, {
        method: 'post', contentType: 'text/plain;charset=utf-8', followRedirects: true, muteHttpExceptions: true,
        payload: JSON.stringify({ action: 'workbenchTodo', params: { key: c.key } }),
      });
    } catch (e) {
      return { ok: false, error: '連不到財務系統：' + clean(e && e.message || e).slice(0, 120) };
    }
    var code = res.getResponseCode();
    var body;
    try { body = JSON.parse(res.getContentText()); } catch (e) { return { ok: false, error: '財務系統回應看不懂（' + code + '）' }; }
    if (!body || body.ok !== true || !body.data) {
      var err = body && body.error ? body.error : {};
      if (err.code === 'AUTH_FAILED') return { ok: false, error: '金鑰不對或已停用，請在財務試算表重新產生金鑰，再到這裡的選單更新' };
      if (err.code === 'BAD_ACTION') return { ok: false, error: '財務系統還沒有更新到支援工作台連結的版本' };
      if (body && body.via === 'GET') return { ok: false, error: '財務系統沒有收到請求（被轉成 GET），稍後再試' };
      return { ok: false, error: '財務系統回應錯誤：' + clean(err.message || code) };
    }
    var d = body.data;
    var lines = (Array.isArray(d.lines) ? d.lines : []).map(clean).filter(Boolean);
    return { ok: true, count: Math.max(0, Math.floor(Number(d.count) || 0)), categoryChecks: categoryChecksOf(d, lines), lines: lines.slice(0, MAX_LINES), more: Math.max(0, lines.length - MAX_LINES), today: clean(d.today).slice(0, 10) };
  }

  /**
   * 總覽／推播用：沒設定就回 { configured:false }；有設定就回快取或重新讀一次。
   * refresh=true：不看快取（總覽的「重新整理」）。fetchedAt 是讀到的時間（毫秒）。
   */
  function summary(nowMs, refresh) {
    var c = config();
    if (!c.url || !c.key) return { configured: false };
    var ch = cache();
    if (!refresh && ch) {
      var hit = null;
      try { hit = ch.get(CACHE_KEY); } catch (e) { hit = null; }
      if (hit) { try { var o = JSON.parse(hit); o.cached = true; return o; } catch (e) { /* 壞掉就重讀 */ } }
    }
    var r = fetchNow();
    r.configured = true;
    r.site = c.site;
    r.fetchedAt = nowMs;
    if (ch) { try { ch.put(CACHE_KEY, JSON.stringify(r), r.ok ? OK_TTL_SEC : ERR_TTL_SEC); } catch (e) { /* ignore */ } }
    return r;
  }

  // ---------------- 訂閱清單（訂閱的正本在財務的「定期」） ----------------
  var SUBS_CACHE_KEY = 'FIN_SUBS_V1';

  function num(v) { var n = Number(v); return isFinite(n) ? n : null; }
  function ymd(v) { v = clean(v).slice(0, 10); return /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : ''; }

  /** 真的連一次財務後端拿訂閱清單；回傳 { ok, items, untemplated, today, base } 或 { ok:false, error } */
  function fetchSubsNow() {
    var c = config();
    var res;
    try {
      res = UrlFetchApp.fetch(c.url, {
        method: 'post', contentType: 'text/plain;charset=utf-8', followRedirects: true, muteHttpExceptions: true,
        payload: JSON.stringify({ action: 'workbenchSubscriptions', params: { key: c.key } }),
      });
    } catch (e) {
      return { ok: false, error: '連不到財務系統：' + clean(e && e.message || e).slice(0, 120) };
    }
    var code = res.getResponseCode();
    var body;
    try { body = JSON.parse(res.getContentText()); } catch (e) { return { ok: false, error: '財務系統回應看不懂（' + code + '）' }; }
    if (!body || body.ok !== true || !body.data) {
      var err = body && body.error ? body.error : {};
      if (err.code === 'AUTH_FAILED') return { ok: false, error: '金鑰不對或已停用，請在財務試算表重新產生金鑰，再到這裡的選單更新' };
      if (err.code === 'BAD_ACTION') return { ok: false, error: '財務系統還沒有更新到支援訂閱清單的版本', oldFinance: true };
      return { ok: false, error: '財務系統回應錯誤：' + clean(err.message || code) };
    }
    var d = body.data;
    var items = (Array.isArray(d.items) ? d.items : []).slice(0, 300).map(function (x) {
      x = x || {};
      return {
        id: clean(x.id).slice(0, 20), name: clean(x.name).slice(0, 80), amount: num(x.amount), symbol: clean(x.symbol).slice(0, 10) || 'TWD',
        freq: clean(x.freq).slice(0, 20), mode: clean(x.mode).slice(0, 20), category: clean(x.category).slice(0, 60), account: clean(x.account).slice(0, 60),
        startDate: ymd(x.startDate), endDate: ymd(x.endDate), canceled: x.canceled === true,
        nextDate: ymd(x.nextDate), nextAmount: num(x.nextAmount), nextSymbol: clean(x.nextSymbol).slice(0, 10), pending: x.pending === true,
        monthlyBase: num(x.monthlyBase), paidBase: num(x.paidBase), paidCount: Math.max(0, Math.floor(num(x.paidCount) || 0)), lastPaid: ymd(x.lastPaid),
        note: clean(x.note),
      };
    }).filter(function (x) { return x.id && x.name; });
    var untemplated = (Array.isArray(d.untemplated) ? d.untemplated : []).slice(0, 50).map(function (x) {
      x = x || {};
      return { name: clean(x.name).slice(0, 60), category: clean(x.category).slice(0, 60), count: Math.max(0, Math.floor(num(x.count) || 0)), lastDate: ymd(x.lastDate), amount: num(x.amount), symbol: clean(x.symbol).slice(0, 10) || 'TWD' };
    }).filter(function (x) { return x.name; });
    return { ok: true, items: items, untemplated: untemplated, today: ymd(d.today), base: clean(d.base).slice(0, 10) || 'TWD' };
  }

  /**
   * 訂閱清單：沒設定財務連結就回 { configured:false }（工作台照舊用自己的訂閱表）；有設定就回快取或重讀一次。
   * 快取 10 分鐘（讀失敗 2 分鐘），跟待辦摘要一樣。
   */
  function subscriptions(nowMs, refresh) {
    var c = config();
    if (!c.url || !c.key) return { configured: false };
    var ch = cache();
    if (!refresh && ch) {
      var hit = null;
      try { hit = ch.get(SUBS_CACHE_KEY); } catch (e) { hit = null; }
      if (hit) { try { var o = JSON.parse(hit); o.cached = true; return o; } catch (e) { /* 壞掉就重讀 */ } }
    }
    var r = fetchSubsNow();
    r.configured = true;
    r.site = c.site;
    r.fetchedAt = nowMs;
    if (ch) { try { ch.put(SUBS_CACHE_KEY, JSON.stringify(r), r.ok ? OK_TTL_SEC : ERR_TTL_SEC); } catch (e) { /* 太大放不進快取就算了 */ } }
    return r;
  }
  function clearSubsCache() { var c = cache(); if (c) { try { c.remove(SUBS_CACHE_KEY); } catch (e) { /* ignore */ } } }

  return { summary: summary, fetchNow: fetchNow, subscriptions: subscriptions, fetchSubsNow: fetchSubsNow, clearSubsCache: clearSubsCache, setConfig: setConfig, config: config, configured: configured, clearCache: clearCache, validUrl: validUrl,
    URL_PROP: URL_PROP, KEY_PROP: KEY_PROP, DEFAULT_SITE: DEFAULT_SITE };
})();
