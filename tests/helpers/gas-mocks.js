'use strict';
/**
 * Google Apps Script 服務的記憶體模擬（SpreadsheetApp、PropertiesService、CacheService、LockService、Utilities…）。
 * 刻意模擬幾個真實 Sheets 會踩到的行為，讓測試能抓到問題：
 *  - 寫入超出工作表列數會丟例外（必須先 insertRowsAfter）
 *  - 非「純文字」格式的儲存格：'2026-03-04' 會被轉成日期、'123' 會變數字、'=…' 會變公式
 *  - Utilities.computeDigest / computeHmacSha256Signature 回傳「有號」位元組
 */
const crypto = require('node:crypto');

function toSigned(buf) { return Array.from(buf).map((b) => (b > 127 ? b - 256 : b)); }
function asBuf(v) { return Array.isArray(v) ? Buffer.from(v.map((b) => b & 255)) : Buffer.from(String(v), 'utf8'); }
const TZ_MS = 8 * 3600 * 1000;

class MockRange {
  constructor(sheet, r, c, nr, nc) { Object.assign(this, { sheet, r, c, nr, nc }); sheet._check(r, c, nr, nc); }
  getValues() {
    const out = [];
    for (let i = 0; i < this.nr; i++) {
      const row = [];
      for (let j = 0; j < this.nc; j++) row.push(this.sheet._read(this.r + i, this.c + j));
      out.push(row);
    }
    return out;
  }
  getValue() { return this.sheet._read(this.r, this.c); }
  getFormulas() {
    const out = [];
    for (let i = 0; i < this.nr; i++) {
      const row = [];
      for (let j = 0; j < this.nc; j++) row.push(this.sheet._cell(this.r + i, this.c + j).f || '');
      out.push(row);
    }
    return out;
  }
  setValues(vals) {
    if (vals.length !== this.nr || vals.some((row) => row.length !== this.nc)) {
      throw new Error(`The number of rows/columns in the data does not match the range. Expected ${this.nr}x${this.nc}`);
    }
    for (let i = 0; i < this.nr; i++) for (let j = 0; j < this.nc; j++) this.sheet._write(this.r + i, this.c + j, vals[i][j]);
    this.sheet.ss.writes += 1;
    return this;
  }
  setValue(v) {
    for (let i = 0; i < this.nr; i++) for (let j = 0; j < this.nc; j++) this.sheet._write(this.r + i, this.c + j, v);
    this.sheet.ss.writes += 1;
    return this;
  }
  setNumberFormat(fmt) {
    for (let i = 0; i < this.nr; i++) for (let j = 0; j < this.nc; j++) this.sheet._cell(this.r + i, this.c + j).fmt = fmt;
    return this;
  }
  setFormula(f) { const c = this.sheet._cell(this.r, this.c); c.f = f; c.v = ''; return this; }
  createTextFinder(text) {
    const range = this; let entire = false;
    const finder = {
      matchEntireCell(b) { entire = !!b; return finder; },
      replaceAllWith(nv) {
        let n = 0;
        for (let i = 0; i < range.nr; i++) for (let j = 0; j < range.nc; j++) {
          const cell = range.sheet._cell(range.r + i, range.c + j);
          if (cell.f) continue;
          const v = cell.v === null || cell.v === undefined ? '' : String(cell.v);
          if (entire ? v === text : v.includes(text)) { cell.v = entire ? nv : v.split(text).join(nv); n++; }
        }
        return n;
      },
    };
    return finder;
  }
  setFontWeight() { return this; }
  setBackground() { return this; }
  clearContent() { for (let i = 0; i < this.nr; i++) for (let j = 0; j < this.nc; j++) this.sheet._write(this.r + i, this.c + j, ''); return this; }
}

class MockSheet {
  constructor(ss, name) {
    this.ss = ss; this.name = name; this.maxRows = 1000; this.maxCols = 26; this.rows = []; this.frozen = 0;
    this.formulaResults = {}; // 'r,c' -> 公式的計算結果（測試自行設定）
  }
  getName() { return this.name; }
  getMaxRows() { return this.maxRows; }
  getMaxColumns() { return this.maxCols; }
  _check(r, c, nr, nc) {
    if (r < 1 || c < 1 || nr < 1 || nc < 1 || r + nr - 1 > this.maxRows || c + nc - 1 > this.maxCols) {
      throw new Error('The coordinates or dimensions of the range are invalid / outside the dimensions of the sheet.');
    }
  }
  _cell(r, c) {
    this._check(r, c, 1, 1);
    if (!this.rows[r - 1]) this.rows[r - 1] = [];
    if (!this.rows[r - 1][c - 1]) this.rows[r - 1][c - 1] = { v: '', f: null, fmt: '' };
    return this.rows[r - 1][c - 1];
  }
  _read(r, c) {
    const cell = this._cell(r, c);
    if (cell.f) { const res = this.formulaResults[`${r},${c}`]; return res === undefined ? '' : res; }
    return cell.v;
  }
  _write(r, c, val) {
    const cell = this._cell(r, c);
    cell.f = null;
    if (val === null || val === undefined || val === '') { cell.v = ''; return; }
    if (typeof val === 'string' && cell.fmt !== '@') {
      if (val.startsWith("'")) { cell.v = val.slice(1); return; } // 單引號開頭＝強制文字（試算表不保留這個單引號）
      if (val.startsWith('=')) { cell.f = val; cell.v = ''; return; }
      let m;
      if ((m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(val))) { cell.v = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]) - TZ_MS); return; }
      if ((m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(val))) { cell.v = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) - TZ_MS); return; }
      if (/^-?\d+(\.\d+)?$/.test(val)) { cell.v = Number(val); return; }
    }
    cell.v = val;
  }
  getLastRow() {
    for (let r = this.rows.length; r >= 1; r--) {
      const row = this.rows[r - 1];
      if (row && row.some((c) => c && (c.v !== '' || c.f))) return r;
    }
    return 0;
  }
  getLastColumn() {
    let last = 0;
    this.rows.forEach((row) => { if (row) row.forEach((c, i) => { if (c && (c.v !== '' || c.f)) last = Math.max(last, i + 1); }); });
    return last;
  }
  getRange(r, c, nr = 1, nc = 1) {
    if (typeof r === 'string') { // 只支援 "B2:B" 這種整欄 A1 寫法（legacy renameOption_ 用到）
      const m = /^([A-Z])(\d+):([A-Z])$/.exec(r);
      if (!m) throw new Error('mock 不支援的 A1：' + r);
      const col = m[1].charCodeAt(0) - 64;
      return new MockRange(this, +m[2], col, this.maxRows - +m[2] + 1, 1);
    }
    return new MockRange(this, r, c, nr, nc);
  }
  getDataRange() { return new MockRange(this, 1, 1, Math.max(1, this.getLastRow()), Math.max(1, this.getLastColumn())); }
  appendRow(values) {
    const r = this.getLastRow() + 1;
    if (r > this.maxRows) this.maxRows = r; // 真實 appendRow 會自動加列
    if (values.length > this.maxCols) this.maxCols = values.length;
    values.forEach((v, j) => this._write(r, j + 1, v instanceof Date ? v : v));
    this.ss.writes += 1;
    return this;
  }
  deleteRow(r) { this.rows.splice(r - 1, 1); this.ss.writes += 1; }
  insertRowsAfter(after, n) {
    this.maxRows += n; // 新增的列沒有任何格式（比真實更嚴格：不繼承上一列）
    this.ss.insertedRows += n;
  }
  insertColumnsAfter(after, n) { this.maxCols += n; }
  setFrozenRows(n) { this.frozen = n; }
  // 測試輔助：直接改儲存格（繞過格式轉換），模擬使用者手動編輯
  poke(r, c, v) { this._cell(r, c).v = v; this._cell(r, c).f = null; }
  dump() { return this.getRange(1, 1, Math.max(1, this.getLastRow()), Math.max(1, this.getLastColumn())).getValues(); }
}

class MockSpreadsheet {
  constructor(id) { this.id = id; this.sheets = [new MockSheet(this, '工作表1')]; this.writes = 0; this.insertedRows = 0; }
  getId() { return this.id; }
  getName() { return '個人工作台'; }
  getUrl() { return `https://docs.google.com/spreadsheets/d/${this.id}/edit`; }
  getSheets() { return this.sheets.slice(); }
  getSheetByName(n) { return this.sheets.find((s) => s.name === n) || null; }
  insertSheet(n, index) {
    if (this.getSheetByName(n)) throw new Error('A sheet with the name "' + n + '" already exists.');
    const s = new MockSheet(this, n);
    if (index === undefined) this.sheets.unshift(s); else this.sheets.splice(index, 0, s); // 沒指定位置時（真實行為不確定）放最前面，逼我們明確指定
    return s;
  }
  deleteSheet(s) { this.sheets = this.sheets.filter((x) => x !== s); }
  sheet(n) { const s = this.getSheetByName(n); if (!s) throw new Error('沒有分頁 ' + n); return s; }
}

class MockUi {
  constructor() {
    this.Button = { OK: 'OK', CANCEL: 'CANCEL', CLOSE: 'CLOSE' };
    this.ButtonSet = { OK: 'OK', OK_CANCEL: 'OK_CANCEL' };
    this.log = []; this.answers = []; this.menus = [];
  }
  queue(...answers) { this.answers.push(...answers); return this; }
  alert(title, msg) { this.log.push({ kind: 'alert', title, msg }); const a = this.answers.length && this.answers[0] === 'CANCEL' ? this.answers.shift() : 'OK'; return a; }
  prompt(title, msg) {
    this.log.push({ kind: 'prompt', title, msg });
    const a = this.answers.shift();
    const cancelled = a === null || a === undefined;
    return { getSelectedButton: () => (cancelled ? 'CANCEL' : 'OK'), getResponseText: () => (cancelled ? '' : String(a)) };
  }
  createMenu(name) {
    const menu = { name, items: [] };
    const b = { addItem: (label, fn) => { menu.items.push([label, fn]); return b; }, addSeparator: () => b, addToUi: () => { this.menus.push(menu); } };
    return b;
  }
}

function createMocks() {
  const state = {
    clock: { now: Date.UTC(2026, 2, 10, 4, 0, 0) }, // 台灣時間 2026-03-10 12:00
    spreadsheets: {}, props: {}, cache: {}, triggers: [], sleptMs: 0, lockHeld: false, lockCalls: 0, logs: [], ui: new MockUi(), mail: [],
  };
  let active = null;
  const newSheet = (id) => { const ss = new MockSpreadsheet(id || 'sheet-' + Object.keys(state.spreadsheets).length); state.spreadsheets[ss.id] = ss; return ss; };
  active = newSheet('SS_MAIN');

  const SpreadsheetApp = {
    getActiveSpreadsheet: () => active,
    openById: (id) => { if (!state.spreadsheets[id]) throw new Error('No item with the given ID could be found'); return state.spreadsheets[id]; },
    getUi: () => state.ui,
  };
  const PropertiesService = {
    getScriptProperties: () => ({
      getProperty: (k) => (Object.prototype.hasOwnProperty.call(state.props, k) ? state.props[k] : null),
      setProperty(k, v) { state.props[k] = String(v); return this; },
      deleteProperty(k) { delete state.props[k]; return this; },
      getProperties: () => Object.assign({}, state.props),
    }),
  };
  const CacheService = {
    getScriptCache: () => ({
      get: (k) => { const e = state.cache[k]; if (!e) return null; if (e.exp <= state.clock.now) { delete state.cache[k]; return null; } return e.v; },
      put: (k, v, sec = 600) => { if (sec > 21600) throw new Error('TTL too long'); state.cache[k] = { v: String(v), exp: state.clock.now + sec * 1000 }; },
      remove: (k) => { delete state.cache[k]; },
    }),
  };
  const LockService = {
    getScriptLock: () => ({
      waitLock() { if (state.lockHeld) throw new Error('Lock timeout'); state.lockHeld = true; state.lockCalls += 1; },
      releaseLock() { state.lockHeld = false; },
    }),
  };
  const Utilities = {
    DigestAlgorithm: { SHA_256: 'SHA_256' },
    computeDigest: (alg, s) => toSigned(crypto.createHash('sha256').update(asBuf(s)).digest()),
    computeHmacSha256Signature: (msg, key) => toSigned(crypto.createHmac('sha256', asBuf(key)).update(asBuf(msg)).digest()),
    getUuid: () => crypto.randomUUID(),
    newBlob: (s) => ({ getBytes: () => toSigned(Buffer.from(String(s), 'utf8')) }),
    base64Encode: (bytes) => asBuf(bytes).toString('base64'),
    base64EncodeWebSafe: (bytes) => asBuf(bytes).toString('base64').replace(/\+/g, '-').replace(/\//g, '_'),
    base64Decode: (str) => toSigned(Buffer.from(String(str), 'base64')),
    base64DecodeWebSafe: (str) => toSigned(Buffer.from(String(str).replace(/-/g, '+').replace(/_/g, '/'), 'base64')),
    sleep: (ms) => { state.sleptMs += ms; },
    formatDate: (d, tz, fmt) => {
      const t = new Date(new Date(d.getTime()).getTime() + TZ_MS); // 只模擬 Asia/Taipei
      const p = (n) => String(n).padStart(2, '0');
      return fmt.replace('yyyy', t.getUTCFullYear()).replace('MM', p(t.getUTCMonth() + 1)).replace('dd', p(t.getUTCDate()))
        .replace('HH', p(t.getUTCHours())).replace('mm', p(t.getUTCMinutes())).replace('ss', p(t.getUTCSeconds()));
    },
  };
  const ContentService = {
    MimeType: { JSON: 'JSON' },
    createTextOutput: (s) => ({ content: s, setMimeType() { return this; }, getContent() { return this.content; } }),
  };
  const ScriptApp = {
    WeekDay: { SUNDAY: 'SUNDAY', MONDAY: 'MONDAY' },
    getProjectTriggers: () => state.triggers.slice(),
    deleteTrigger: (t) => { state.triggers = state.triggers.filter((x) => x !== t); },
    newTrigger: (fn) => {
      const spec = { fn };
      const b = { timeBased: () => b, everyDays: (n) => { spec.days = n; return b; }, everyHours: (n) => { spec.hours = n; return b; }, onWeekDay: (d) => { spec.weekDay = d; return b; }, atHour: (h) => { spec.hour = h; return b; },
        create: () => { const t = { getHandlerFunction: () => fn, spec }; state.triggers.push(t); return t; } };
      return b;
    },
  };
  // DriveApp（只模擬備份用到的：資料夾、複製檔案、列出檔案、丟垃圾桶）
  state.drive = { folders: [], files: [], seq: 0 };
  const mkIter = (arr) => { let i = 0; return { hasNext: () => i < arr.length, next: () => arr[i++] }; };
  const mkFile = (name, folder) => {
    const f = { id: 'file-' + (++state.drive.seq), name, folder, trashed: false, created: new Date(state.clock.now + state.drive.seq) };
    f.getId = () => f.id; f.getName = () => f.name; f.getUrl = () => 'https://drive.google.com/file/d/' + f.id;
    f.getDateCreated = () => f.created; f.isTrashed = () => f.trashed; f.setTrashed = (v) => { f.trashed = !!v; return f; };
    f.makeCopy = (n, dest) => { const c = mkFile(n, dest); state.drive.files.push(c); return c; };
    return f;
  };
  const mkFolder = (name) => {
    const d = { id: 'folder-' + (++state.drive.seq), name, trashed: false };
    d.getId = () => d.id; d.getName = () => d.name; d.isTrashed = () => d.trashed;
    d.getFiles = () => mkIter(state.drive.files.filter((f) => f.folder === d && !f.trashed));
    state.drive.folders.push(d);
    return d;
  };
  const DriveApp = {
    getFileById: (id) => { const ss = state.spreadsheets[id]; if (!ss) throw new Error('No item with the given ID could be found'); return mkFile('個人工作台', null); },
    getFolderById: (id) => { const d = state.drive.folders.find((x) => x.id === id); if (!d) throw new Error('No item with the given ID could be found'); return d; },
    getFoldersByName: (n) => mkIter(state.drive.folders.filter((d) => d.name === n && !d.trashed)),
    createFolder: (n) => mkFolder(n),
  };
  const Logger = { log: (m) => state.logs.push(String(m)) };
  const MailApp = { sendEmail: (to, subject, body) => { state.mail.push({ to, subject, body }); } };
  // UrlFetchApp（推播用）：沒設 handler 時模擬「尚未授權 external_request」直接丟例外
  state.urlFetch = { calls: [], handler: null };
  const UrlFetchApp = {
    fetch: (url, opts) => {
      state.urlFetch.calls.push({ url, opts });
      if (!state.urlFetch.handler) throw new Error('You do not have permission to call UrlFetchApp.fetch. Required permissions: https://www.googleapis.com/auth/script.external_request');
      const r = state.urlFetch.handler(url, opts);
      return { getResponseCode: () => (r.code === undefined ? 200 : r.code), getContentText: () => (typeof r.body === 'string' ? r.body : JSON.stringify(r.body)) };
    },
  };
  // Sheets 進階服務（只模擬 Spreadsheets.Values.batchGet：後端 wbPreloadAll_ 用它一次讀完所有分頁）
  // UNFORMATTED_VALUE：數字／布林原樣；FORMATTED_STRING：日期依試算表地區設定（zh_TW）輸出成 "2026/9/24 上午 10:43:00" 這種字串
  const isDate = (v) => v instanceof Date || Object.prototype.toString.call(v) === '[object Date]'; // vm 另一個 realm 的 Date，instanceof 抓不到
  const fmtDate = (v) => {
    const t = new Date(v.getTime() + 8 * 3600000); // 牆上時間用 Asia/Taipei
    const h = t.getUTCHours();
    return `${t.getUTCFullYear()}/${t.getUTCMonth() + 1}/${t.getUTCDate()} ${h < 12 ? '上午' : '下午'} ${h % 12 || 12}:${String(t.getUTCMinutes()).padStart(2, '0')}:${String(t.getUTCSeconds()).padStart(2, '0')}`;
  };
  const cellOf = (v) => (v === '' || v === null || v === undefined ? null : isDate(v) ? fmtDate(v) : v);
  state.sheetsApiCalls = 0;
  const Sheets = {
    Spreadsheets: {
      Values: {
        batchGet: (id, params) => {
          state.sheetsApiCalls += 1;
          const ss = state.spreadsheets[id];
          if (!ss) throw new Error('Requested entity was not found.');
          const valueRanges = (params.ranges || []).map((r) => {
            const name = r.replace(/^'|'$/g, '');
            const sh = ss.getSheetByName(name);
            if (!sh) throw new Error('Unable to parse range: ' + r);
            const values = sh.dump().map((row) => {
              const vals = row.map(cellOf);
              while (vals.length && vals[vals.length - 1] === null) vals.pop(); // API 會省略列尾空格
              return vals;
            });
            while (values.length && !values[values.length - 1].length) values.pop(); // 也省略尾端空列
            return { range: r, values: values.length ? values : undefined };
          });
          return { valueRanges };
        },
      },
    },
  };
  // CalendarApp（任務寫進日曆用）：模擬幾個自己的日曆和裡面的全天行程。state.calendar.denied = true 模擬「還沒授權」
  // 預設日曆的 ID 是 owner@example.com；另外有「Personal」「家庭」兩個自己建的日曆（state.calendar.cals 可以增刪）
  state.calendar = { events: [], seq: 0, denied: false, calls: 0 };
  const ymdOf = (d) => Utilities.formatDate(d, 'Asia/Taipei', 'yyyy-MM-dd');
  const calGuard = () => { state.calendar.calls += 1; if (state.calendar.denied) throw new Error('You do not have permission to call CalendarApp.getDefaultCalendar. Required permissions: https://www.googleapis.com/auth/calendar'); };
  const mkEvent = (calId, title, date, opts) => {
    const ev = { id: 'evt' + (++state.calendar.seq) + '@google.com', calId, title, date: ymdOf(date), description: (opts && opts.description) || '', deleted: false };
    ev.getId = () => ev.id; ev.getTitle = () => ev.title; ev.setTitle = (t) => { ev.title = t; return ev; };
    ev.isAllDayEvent = () => true;
    ev.getAllDayStartDate = () => { const [y, m, d] = ev.date.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d) - TZ_MS); };
    ev.setAllDayDate = (d) => { ev.date = ymdOf(d); return ev; };
    ev.deleteEvent = () => { ev.deleted = true; };
    return ev;
  };
  const mkCal = (id, name) => ({
    getId: () => id,
    getName: () => (calGuard(), name),
    createAllDayEvent: (title, date, opts) => { calGuard(); const ev = mkEvent(id, title, date, opts); state.calendar.events.push(ev); return ev; },
    getEventById: (eid) => { calGuard(); return state.calendar.events.find((e) => e.id === eid && e.calId === id && !e.deleted) || null; },
  });
  const DEFAULT_CAL_ID = 'owner@example.com';
  state.calendar.cals = [mkCal(DEFAULT_CAL_ID, 'owner@example.com'), mkCal('personal@group.calendar.google.com', 'Personal'), mkCal('family@group.calendar.google.com', '家庭')];
  const CalendarApp = {
    getDefaultCalendar: () => { calGuard(); return state.calendar.cals.find((c) => c.getId() === DEFAULT_CAL_ID); },
    getCalendarById: (id) => { calGuard(); return state.calendar.cals.find((c) => c.getId() === id) || null; },
    getAllOwnedCalendars: () => { calGuard(); return state.calendar.cals.slice(); },
  };
  state.calendar.live = () => state.calendar.events.filter((e) => !e.deleted);
  const Session = { getScriptTimeZone: () => 'Asia/Taipei', getEffectiveUser: () => ({ getEmail: () => 'owner@example.com' }), getActiveUser: () => ({ getEmail: () => 'owner@example.com' }) };
  return { state, newSheet, setActive: (ss) => { active = ss; }, globals: { SpreadsheetApp, CalendarApp, DriveApp, PropertiesService, CacheService, LockService, Utilities, ContentService, ScriptApp, Logger, MailApp, Session, Sheets, UrlFetchApp } };
}

module.exports = { createMocks, MockSheet, MockSpreadsheet };
