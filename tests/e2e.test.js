'use strict';
/**
 * 端到端測試：真的開瀏覽器操作網頁，後端是「打包後的 dist/Api.gs + 記憶體版 Google 服務」。
 * 需要 Playwright；沒有安裝時整份測試會自動略過。
 */
const test = require('node:test');
const assert = require('node:assert/strict');

let playwright = null;
try { playwright = require('playwright'); } catch (e) {
  try { playwright = require(require('node:child_process').execSync('npm root -g').toString().trim() + '/playwright'); } catch (e2) { /* 沒有 Playwright */ }
}
const skip = playwright ? false : '未安裝 Playwright，略過瀏覽器測試';
const { startDevServer } = require('../tools/dev-server.js');

let browser;
test.before(async () => { if (playwright) browser = await playwright.chromium.launch(); });
test.after(async () => { if (browser) await browser.close(); });

async function open(opts = {}) {
  const s = await startDevServer({ demo: opts.demo !== false });
  const ctx = await browser.newContext({ viewport: opts.viewport || { width: 390, height: 844 }, locale: 'zh-TW', hasTouch: !opts.desktop, isMobile: !opts.desktop, serviceWorkers: 'block' });
  if (opts.initScript) await ctx.addInitScript(opts.initScript);
  const page = await ctx.newPage();
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  await page.goto(s.url);
  const a = {
    s, page, ctx, errors,
    async login(pin = s.pin) {
      // 登入畫面 50ms 後會自動把游標移到第一個輸入框；等它移完再填，免得打字打到別的欄位
      await page.waitForFunction(() => document.activeElement && document.activeElement.tagName === 'INPUT');
      await page.fill('input[placeholder^="XXXXX"]', s.token);
      await page.fill('input[aria-label="PIN"]', pin);
      await page.click('button[type=submit]');
      if (pin === s.pin) await page.waitForSelector('.page-head');
    },
    async go(tab) { await page.evaluate((t) => { location.hash = '#/' + t; }, tab); await page.waitForTimeout(150); },
    data() { return s.backend.call('bootstrap').data; },
    toast() { return page.locator('.toast').last(); },
    async close() { await ctx.close(); await s.close(); },
  };
  return a;
}
async function withApp(opts, fn) {
  const a = await open(opts);
  try { await fn(a); assert.deepEqual(a.errors, [], '瀏覽器主控台不該有錯誤'); } finally { await a.close(); }
}

test('登入：錯誤 PIN 顯示訊息；正確後進入總覽；重新整理仍保持登入；鎖定後回到登入畫面', { skip }, async () => {
  await withApp({}, async (a) => {
    const { page } = a;
    await a.login('000000');
    await page.waitForSelector('.notice.bad[role=alert]:not([style*="none"])');
    assert.match(await page.locator('.notice.bad').innerText(), /授權碼或 PIN 錯誤/);
    await page.fill('input[aria-label="PIN"]', a.s.pin);
    await page.click('button[type=submit]');
    await page.waitForSelector('.page-head h1:has-text("總覽")');
    await page.reload();
    await page.waitForSelector('.page-head h1:has-text("總覽")');
    await a.go('more');
    await page.click('.main button:has-text("鎖定")');
    await page.waitForSelector('input[aria-label="PIN"]');
    assert.equal(await page.locator('input[placeholder^="XXXXX"]').isVisible(), false, '授權碼已記住，只要輸入 PIN');
    a.errors.length = 0; // 錯誤 PIN 的 401 以外不應有錯誤
  });
});

test('任務：新增（含子任務、每週重複）、打勾完成會產生下一筆、刪除', { skip }, async () => {
  await withApp({ demo: false }, async (a) => {
    const { page } = a;
    await a.login();
    await a.go('tasks');
    await page.click('.fab');
    await page.waitForSelector('.sheet');
    await page.fill('.sheet .field:has-text("任務名稱") input', '週會準備');
    // 新增任務的到期日預設是今天（「今天」那顆是亮的）；按「無日期」可以清掉
    const localYmd = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
    assert.equal(await page.inputValue('.sheet input[type=date] >> nth=0'), localYmd(0));
    assert.equal(await page.locator('.sheet .chips.quick .chip.on').first().innerText(), '今天');
    await page.click('.sheet .chips.quick >> text=無日期');
    assert.equal(await page.inputValue('.sheet input[type=date] >> nth=0'), '');
    await page.click('.sheet .chips.quick >> text=明天');
    await page.selectOption('.sheet select:has(option[value=week])', 'week'); // 用選項找「重複」選單，不靠位置
    await page.click('.sheet [data-testid=form-save]');
    await page.waitForSelector('.sheet .notice.bad:has-text("星期幾")');
    await page.click('.sheet .wd-row .wd >> nth=1');
    await page.click('.sheet >> text=新增子任務');
    await page.fill('.sheet .sub-item input[type=text]', '整理議程');
    await page.click('.sheet [data-testid=form-save]');
    await page.waitForSelector('.sheet', { state: 'detached' });
    let tasks = a.data().tasks;
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0]['子任務'][0]['內容'], '整理議程');
    assert.deepEqual(JSON.parse(tasks[0]['重複規則']), { freq: 'week', interval: 1, weekdays: [1] });

    await page.click('.task-row input.big-check');
    // 還有子任務沒完成 → 先問要不要一起完成（2.17.0）
    await page.click('.sheet .btn-primary:has-text("一起完成")');
    await page.waitForFunction(() => document.querySelectorAll('.task-row').length === 1 && document.querySelector('.group.collapsed'));
    tasks = a.data().tasks;
    assert.equal(tasks.length, 2, '完成重複任務會產生下一筆');
    assert.equal(tasks.filter((t) => t['狀態'] === '已完成').length, 1);
    assert.equal(tasks.find((t) => t['狀態'] === '已完成')['子任務'][0]['完成'], true, '一起完成會把子任務勾掉');
    assert.equal(tasks.find((t) => t['狀態'] === '待辦')['子任務'][0]['完成'], false, '下一筆的子任務重設成沒完成');

    await page.click('.task-row .item-main');
    await page.click('.sheet button[aria-label=刪除]');
    await page.click('.sheet .btn-danger:has-text("刪除")');
    await page.waitForFunction(() => !document.querySelector('.task-row'));
    assert.equal(a.data().tasks.length, 1);
  });
});

test('子任務（2.17.0）：列表右邊顯示進度、點了在列表上展開直接勾；勾主任務時還有沒完成的子任務會先問，取消就不改、一起完成全部勾掉', { skip }, async () => {
  await withApp({ demo: false }, async (a) => {
    const { page, s } = a;
    const id = s.backend.call('create_task', { '任務名稱': '搬家打包', '狀態': '待辦', '子任務': [{ '內容': '買紙箱', '完成': false }, { '內容': '打包書', '完成': false }, { '內容': '貼標籤', '完成': false }] }).data.id;
    await a.login();
    await a.go('tasks');
    const row = page.locator('.task-row:has-text("搬家打包")');
    const toggle = row.locator('[data-testid=task-sub-toggle]');
    assert.equal((await toggle.innerText()).trim(), '0/3');
    assert.equal(await page.locator('[data-testid=task-sub-list]').isVisible(), false, '一開始收起來');
    await toggle.click();
    await page.waitForSelector('[data-testid=task-sub-list] >> text=打包書');
    assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
    // 在列表上直接勾子任務：不開編輯頁，只改那一個
    await page.click('[data-testid=task-sub-list] .sub-line:has-text("買紙箱") input');
    await page.waitForFunction(() => (document.querySelector('[data-testid=task-sub-toggle]') || {}).textContent.trim() === '1/3');
    assert.equal(await page.locator('.sheet').count(), 0, '不會打開編輯頁');
    const until = async (fn) => { for (let i = 0; i < 50 && !fn(); i++) await page.waitForTimeout(100); }; // 等背景送出寫進後端
    const sub = () => a.data().tasks.find((x) => x['任務ID'] === id)['子任務'].map((x) => x['完成']);
    await until(() => sub()[0] === true);
    let t = a.data().tasks.find((x) => x['任務ID'] === id);
    assert.deepEqual(t['子任務'].map((x) => x['完成']), [true, false, false]);
    assert.equal(await page.locator('[data-testid=task-sub-list]').isVisible(), true, '重畫後還是展開的');
    // 再點一次收起來
    await toggle.click();
    assert.equal(await page.locator('[data-testid=task-sub-list]').isVisible(), false);

    // 勾主任務 → 問「還有 2 個子任務沒完成」；取消就什麼都不改
    await row.locator('input.big-check').first().click();
    await page.waitForSelector('.sheet:has-text("還有 2 個子任務沒完成，要一起完成嗎？")');
    await page.click('.sheet .btn:has-text("取消")');
    await page.waitForSelector('.sheet', { state: 'detached' });
    assert.equal(await row.locator('input.big-check').first().isChecked(), false, '取消後框框跳回沒勾');
    t = a.data().tasks.find((x) => x['任務ID'] === id);
    assert.equal(t['狀態'], '待辦');
    // 一起完成 → 主任務完成、子任務全部勾掉
    await row.locator('input.big-check').first().click();
    await page.click('.sheet .btn-primary:has-text("一起完成")');
    await page.waitForFunction(() => document.querySelector('.group.collapsed[data-group=done]'));
    await until(() => a.data().tasks.find((x) => x['任務ID'] === id)['狀態'] === '已完成');
    t = a.data().tasks.find((x) => x['任務ID'] === id);
    assert.equal(t['狀態'], '已完成');
    assert.deepEqual(t['子任務'].map((x) => x['完成']), [true, true, true]);
    // 子任務都完成了 → 直接勾不會問
    const id2 = s.backend.call('create_task', { '任務名稱': '寄信', '狀態': '待辦', '子任務': [{ '內容': '寫好', '完成': true }] }).data.id;
    await page.reload();
    await page.waitForSelector('.task-row:has-text("寄信")');
    await page.locator('.task-row:has-text("寄信") input.big-check').first().click();
    await page.waitForTimeout(400);
    assert.equal(await page.locator('.sheet').count(), 0, '沒有沒完成的子任務就不問');
    await until(() => a.data().tasks.find((x) => x['任務ID'] === id2)['狀態'] === '已完成');
    assert.equal(a.data().tasks.find((x) => x['任務ID'] === id2)['狀態'], '已完成');
  });
});

test('習慣打卡、日記撰寫（心情＋發現清單）、分類管理新增選項', { skip }, async () => {
  await withApp({}, async (a) => {
    const { page } = a;
    await a.login();
    await a.go('habits');
    await page.click('.habit-row:has-text("晨間伸展") input.big-check');
    await page.waitForFunction(() => document.querySelector('.habit-row.done'));
    assert.equal(a.data().habits.find((x) => x['習慣名稱'] === '晨間伸展')['今日已完成'], true);

    await page.click('.habit-row:has-text("喝水") button[aria-label=加一]');
    await page.waitForFunction(() => [...document.querySelectorAll('.habit-row')].some((r) => r.textContent.includes('今日 4/8')), null, { timeout: 5000 });
    assert.equal(a.data().habits.find((x) => x['習慣名稱'] === '喝水')['今日等級'], '基礎');

    await a.go('diary');
    await page.click('text=寫今天的日記');
    await page.click('.sheet .mood-btn >> nth=0');
    await page.fill('.sheet .field:has-text("感恩") textarea', '測試順利');
    await page.click('.sheet >> text=新增項目');
    await page.fill('.sheet .find-row input[type=text]', 'Podcast 一集');
    await page.click('.sheet [data-testid=form-save]');
    await page.waitForSelector('.sheet', { state: 'detached' });
    const today = a.data().diaries[0];
    assert.equal(today['心情'], '😄');
    assert.equal(today['感恩'], '測試順利');
    assert.equal(today['發現清單'][0]['內容'], 'Podcast 一集');

    await page.waitForTimeout(300); // 視窗關閉時會 history.back()，等它做完再換頁（不然會被拉回日記頁）
    await a.go('admin');
    const card = page.locator('.option-card:has(h3:text-is("任務分類"))');
    await card.locator('input').fill('家庭');
    await card.locator('button:has-text("新增")').click();
    await page.waitForSelector('.option-card:has(h3:text-is("任務分類")) .item:has-text("家庭")');
    assert.ok(a.data().options['任務分類'].includes('家庭'));
  });
});

test('電腦寬度：側邊欄顯示全部模組，底部分頁列隱藏', { skip }, async () => {
  await withApp({ desktop: true, viewport: { width: 1280, height: 800 } }, async (a) => {
    const { page } = a;
    await a.login();
    await page.waitForSelector('.sidebar a[data-tab=courses]');
    assert.equal(await page.locator('.tabbar').isVisible(), false);
    await page.click('.sidebar a[data-tab=projects]');
    await page.waitForSelector('.page-head h1:has-text("專案")');
    await page.click('.item:has-text("搬家計畫")');
    await page.waitForSelector('.sheet:has-text("打包書櫃")');
  });
});

test('指紋／臉部登入：設定裡啟用（先驗 PIN 再跳指紋）、重開自動用指紋登入、鎖定後按按鈕登入、變更 PIN 後仍可用、停用後回到 PIN', { skip }, async () => {
  await withApp({}, async (a) => {
    const { page, ctx, s } = a;
    // WebAuthn 要有合法網域（127.0.0.1 不行），改走 localhost；用 Chrome 的虛擬驗證器模擬「有指紋、驗證都通過、支援 PRF」的手機
    await page.goto(s.url.replace('127.0.0.1', 'localhost'));
    const cdp = await ctx.newCDPSession(page);
    await cdp.send('WebAuthn.enable', { enableUI: false });
    await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', ctap2Version: 'ctap2_1', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, hasPrf: true, automaticPresenceSimulation: true } });
    await a.login(); await page.waitForSelector('.page-head h1:has-text("總覽")');
    assert.equal(await page.locator('[data-testid=bio-login]').count(), 0);
    await a.go('settings');
    await page.waitForSelector('[data-testid=bio-enable]');
    await page.click('[data-testid=bio-enable]');
    await page.fill('.sheet input[aria-label="目前的 PIN"]', '000000');
    await page.click('[data-testid=bio-enroll]');
    await page.waitForFunction(() => /PIN 不正確/.test(document.querySelector('.sheet .notice.bad')?.innerText || ''));
    await page.fill('.sheet input[aria-label="目前的 PIN"]', s.pin);
    await page.click('[data-testid=bio-enroll]');
    await page.waitForFunction(() => /已啟用，下次登入可以用指紋/.test(document.body.innerText));
    await page.waitForFunction(() => /已啟用/.test(document.querySelector('[data-testid=bio-status]')?.innerText || ''));
    const rec = await page.evaluate(() => localStorage.getItem('wb.bio'));
    assert.ok(rec && JSON.parse(rec).ct && !rec.includes(s.pin), '加密後的 PIN 存在裝置裡，不能是明文');
    // session 失效後重開：登入頁有指紋按鈕，而且自動跳驗證、不用輸入 PIN 就進去
    await page.evaluate(() => localStorage.removeItem('wb.session'));
    await page.reload();
    await page.waitForSelector('[data-testid=bio-login]');
    await page.waitForSelector('.tabbar'); // 不用輸入 PIN 就登入了
    // 切換分頁不會再問
    await a.go('diary'); await page.waitForSelector('.page-head h1:has-text("日記")');
    await a.go('habits'); await page.waitForSelector('.page-head h1:has-text("習慣")');
    assert.equal(await page.locator('.login').count(), 0);
    // 從設定「鎖定並登出」：不自動跳，按按鈕才驗
    await a.go('settings');
    await page.click('text=鎖定並登出');
    await page.waitForSelector('[data-testid=bio-login]');
    await page.waitForTimeout(400);
    assert.equal(await page.locator('.tabbar').count(), 0, '主動登出後不該自動用指紋登入');
    await page.click('[data-testid=bio-login]');
    await page.waitForSelector('.tabbar');
    // 變更 PIN：指紋登入跟著更新（用新 PIN 重新加密），登出再用指紋登入成功
    await a.go('settings');
    await page.click('text=變更 PIN');
    const inputs = page.locator('.sheet input[type=password]');
    await inputs.nth(0).fill(s.pin); await inputs.nth(1).fill('975310'); await inputs.nth(2).fill('975310');
    await page.click('.sheet-foot .btn-primary');
    await page.waitForFunction(() => /指紋登入已更新/.test(document.body.innerText));
    await page.evaluate(() => localStorage.removeItem('wb.session'));
    await page.reload();
    await page.waitForSelector('.tabbar');
    // 存起來的密文被動過：顯示錯誤，還是可以輸入 PIN 登入
    await page.evaluate(() => { const r = JSON.parse(localStorage.getItem('wb.bio')); r.ct = r.ct.slice(0, -3) + (r.ct.endsWith('AAA') ? 'BBB' : 'AAA'); localStorage.setItem('wb.bio', JSON.stringify(r)); });
    await a.go('settings');
    await page.click('text=鎖定並登出');
    await page.waitForSelector('[data-testid=bio-login]');
    await page.click('[data-testid=bio-login]');
    await page.waitForFunction(() => /解不開存起來的 PIN/.test(document.querySelector('.login .notice.bad')?.innerText || ''));
    await page.fill('input[aria-label="PIN"]', '975310');
    await page.click('button[type=submit]');
    await page.waitForSelector('.tabbar');
    // 停用：登入頁沒有指紋按鈕
    await a.go('settings');
    await page.click('[data-testid=bio-disable]');
    await page.click('.sheet-foot .btn-danger');
    await page.waitForFunction(() => /未啟用/.test(document.body.innerText));
    await page.click('text=鎖定並登出');
    await page.waitForSelector('input[aria-label="PIN"]');
    assert.equal(await page.locator('[data-testid=bio-login]').count(), 0);
  });
});

test('日記進入前驗證：設定裡開啟（預設 5 分鐘）、進日記先驗指紋、幾分鐘內不再問、每次進入都驗、離開 App 就重驗、沒過可改 PIN、鎖著時＋不開表單、關掉後照常', { skip }, async () => {
  await withApp({}, async (a) => {
    const { page, ctx, s } = a;
    await page.goto(s.url.replace('127.0.0.1', 'localhost'));
    const cdp = await ctx.newCDPSession(page);
    await cdp.send('WebAuthn.enable', { enableUI: false });
    const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', ctap2Version: 'ctap2_1', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, hasPrf: true, automaticPresenceSimulation: true } });
    const lockShown = () => page.locator('[data-testid=diary-lock]').count();
    const goDiary = () => page.evaluate(() => { location.hash = '#/diary'; }); // 不等待：要抓到鎖定畫面出現的那一刻（150ms 後才自動跳指紋）
    const expectLockThenAutoUnlock = async (why) => {
      await page.waitForSelector('[data-testid=diary-lock]', { timeout: 3000 }).catch(() => assert.fail(why + '：應該出現鎖定畫面'));
      await page.waitForFunction(() => !document.querySelector('[data-testid=diary-lock]')); // 虛擬指紋驗證通過 → 自動解鎖
    };
    const goHidden = () => page.evaluate(() => { // 模擬切到背景再切回來
      Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true }); document.dispatchEvent(new Event('visibilitychange'));
      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true }); document.dispatchEvent(new Event('visibilitychange'));
    });
    await a.login(); await page.waitForSelector('.page-head h1:has-text("總覽")');
    // 先啟用指紋
    await a.go('settings');
    await page.click('[data-testid=bio-enable]');
    await page.fill('.sheet input[aria-label="目前的 PIN"]', s.pin);
    await page.click('[data-testid=bio-enroll]');
    await page.waitForFunction(() => /已啟用/.test(document.querySelector('[data-testid=bio-status]')?.innerText || ''));
    // 還沒開：進日記不會問
    await a.go('diary'); await page.waitForSelector('.page-head h1:has-text("日記")');
    assert.equal(await lockShown(), 0);
    // 開啟：預設「5 分鐘內不再問」
    await a.go('settings');
    await page.click('[data-testid=diary-lock-toggle]');
    await page.waitForSelector('[data-testid=diary-lock-mode]');
    assert.equal(await page.inputValue('[data-testid=diary-lock-mode]'), '5');
    assert.equal(await page.evaluate(() => localStorage.getItem('wb.diaryLock')), '5');
    await goDiary(); await expectLockThenAutoUnlock('開啟後第一次進日記');
    // 5 分鐘內：切出去再回來不問；其他頁面從頭到尾都不會問
    await a.go('habits'); await page.waitForSelector('.page-head h1:has-text("習慣")');
    assert.equal(await lockShown(), 0);
    await a.go('diary'); await page.waitForTimeout(300);
    assert.equal(await lockShown(), 0, '5 分鐘內再進日記不該再問');
    // 重新整理後要再驗（驗證狀態只在記憶體）
    await page.reload(); await page.waitForSelector('.tabbar');
    await goDiary(); await expectLockThenAutoUnlock('重新整理後');
    // 「每次進入都驗」：改設定當下不用重驗；離開日記再回來就問
    await a.go('settings');
    await page.selectOption('[data-testid=diary-lock-mode]', '0');
    await a.go('diary'); await page.waitForTimeout(300);
    assert.equal(await lockShown(), 0, '剛驗過、還沒離開過日記：不問');
    await a.go('habits');
    await goDiary(); await expectLockThenAutoUnlock('每次進入都驗：離開再回來');
    // 「到離開 App 為止」：切分頁不問，切到背景再回來就問
    await a.go('settings');
    await page.selectOption('[data-testid=diary-lock-mode]', 'app');
    await a.go('habits'); await a.go('diary'); await page.waitForTimeout(300);
    assert.equal(await lockShown(), 0, '到離開 App 為止：切分頁不問');
    await goHidden(); await expectLockThenAutoUnlock('到離開 App 為止：切到背景再回來');
    // 指紋沒過（Chrome 的虛擬驗證器一旦設成沒過就改不回來，所以放最後）：鎖定畫面留著；鎖著時按右下角＋不開表單；改用 PIN（錯的會提示）
    await cdp.send('WebAuthn.setUserVerified', { authenticatorId, isUserVerified: false });
    await goHidden();
    await page.waitForSelector('[data-testid=diary-lock]');
    await page.waitForTimeout(500);
    assert.equal(await lockShown(), 1, '自動驗證沒過，鎖定畫面要留著');
    assert.equal(await page.locator('.sheet').count(), 0);
    await page.click('.fab');
    await page.waitForTimeout(200);
    assert.equal(await page.locator('.sheet').count(), 0, '鎖著時不能直接開日記表單');
    await page.click('[data-testid=diary-bio]');
    await page.waitForFunction(() => /沒有通過/.test(document.querySelector('[data-testid=diary-lock] .notice.bad')?.innerText || ''));
    await page.click('text=改用 PIN');
    await page.fill('[data-testid=diary-lock] input[aria-label="PIN"]', '000000');
    await page.click('[data-testid=diary-pin-submit]');
    await page.waitForFunction(() => /PIN 不正確/.test(document.querySelector('[data-testid=diary-lock] .notice.bad')?.innerText || ''));
    await page.fill('[data-testid=diary-lock] input[aria-label="PIN"]', s.pin);
    await page.click('[data-testid=diary-pin-submit]');
    await page.waitForFunction(() => !document.querySelector('[data-testid=diary-lock]'));
    await page.click('.fab'); await page.waitForSelector('.sheet'); await page.click('.sheet [aria-label="關閉"]'); await page.waitForFunction(() => !document.querySelector('.sheet'));
    // 關掉：不再問（指紋還是「沒過」的狀態，所以沒問就代表真的關了）
    await a.go('settings');
    await page.click('[data-testid=diary-lock-toggle]');
    await page.waitForFunction(() => !document.querySelector('[data-testid=diary-lock-mode]'));
    assert.equal(await page.evaluate(() => localStorage.getItem('wb.diaryLock')), null);
    await a.go('diary'); await page.waitForTimeout(300);
    assert.equal(await lockShown(), 0);
  });
});

test('課程列表：右邊的外連按鈕直接在新分頁開課程、點列本身才編輯；沒連結的顯示箭頭；表單裡連結旁有「開啟」並跟著輸入更新', { skip }, async () => {
  await withApp({}, async (a) => {
    const { page, ctx } = a;
    await ctx.route('https://www.udemy.com/**', (r) => r.fulfill({ contentType: 'text/html', body: '<title>udemy</title>ok' }));
    await a.login();
    await a.go('courses');
    await page.waitForSelector('[data-testid=course-row]');
    const withLink = page.locator('[data-testid=course-row]:has-text("Spring Boot 實戰")');
    const noLink = page.locator('[data-testid=course-row]:has-text("系統分析與設計")');
    const open = withLink.locator('[data-testid=course-open]');
    assert.equal(await open.getAttribute('href'), 'https://www.udemy.com/course/spring-boot-demo/');
    assert.equal(await open.getAttribute('target'), '_blank');
    assert.equal(await withLink.locator('.chev').count(), 0);
    assert.equal(await noLink.locator('[data-testid=course-open]').count(), 0);
    assert.equal(await noLink.locator('.chev').count(), 1);
    // 按鈕要夠大好點（44px），而且點它不會打開編輯表單
    const box = await open.boundingBox();
    assert.ok(box.width >= 44 && box.height >= 44, '外連按鈕至少 44px');
    const [popup] = await Promise.all([ctx.waitForEvent('page'), open.click()]);
    await popup.waitForLoadState();
    assert.equal(popup.url(), 'https://www.udemy.com/course/spring-boot-demo/');
    await popup.close();
    await page.waitForTimeout(200);
    assert.equal(await page.locator('.sheet').count(), 0, '點外連按鈕不該開編輯表單');
    // 點列本身：開編輯表單，連結欄位就在名稱下面、旁邊有「開啟」
    await withLink.locator('.course-main').click();
    await page.waitForSelector('.sheet [data-testid=course-form-open]');
    const formOpen = page.locator('.sheet [data-testid=course-form-open]');
    assert.equal(await formOpen.getAttribute('href'), 'https://www.udemy.com/course/spring-boot-demo/');
    const linkInput = page.locator('.sheet input[type=url]');
    await linkInput.fill('');
    assert.equal(await formOpen.isVisible(), false, '沒有連結就不顯示「開啟」');
    await linkInput.fill('https://www.udemy.com/course/other/');
    assert.equal(await formOpen.isVisible(), true);
    assert.equal(await formOpen.getAttribute('href'), 'https://www.udemy.com/course/other/');
    await linkInput.fill('javascript:alert(1)');
    assert.equal(await formOpen.isVisible(), false, '不是 http(s) 的連結不給開');
  });
});

/** 模擬手機上的推播環境：假的 service worker 登錄、PushManager、Notification（測試用 context 擋掉了真的 service worker） */
const PUSH_INIT = () => {
  const sub = { endpoint: 'https://fcm.googleapis.com/fcm/send/e2e-sub-1', toJSON() { return { endpoint: this.endpoint, keys: { p256dh: 'BKxE2E', auth: 'auE2E' } }; }, unsubscribe: async () => { reg.__sub = null; window.__pushUnsub = true; return true; } };
  const reg = { __sub: null, scope: location.origin + '/', update: async () => {}, pushManager: { getSubscription: async () => reg.__sub, subscribe: async (o) => { window.__pushOpts = { userVisibleOnly: o.userVisibleOnly, keyLen: o.applicationServerKey.length, firstByte: o.applicationServerKey[0] }; reg.__sub = sub; return sub; } } };
  Object.defineProperty(navigator, 'serviceWorker', { value: { getRegistration: async () => reg, ready: Promise.resolve(reg), register: async () => reg, addEventListener() {}, controller: null }, configurable: true });
  window.PushManager = function PushManager() {};
  window.__notifPerm = 'granted';
  window.Notification = { get permission() { return window.__notifPerm; }, requestPermission: async () => window.__notifPerm };
};

test('推播通知：設定頁先選好時段再開啟（要求權限、向瀏覽器登記、交給後端）、改時間與開關、同時間擋下、測試推播、關閉；權限被拒時不能開', { skip }, async () => {
  await withApp({ initScript: PUSH_INIT }, async (a) => {
    const { page, s } = a;
    const be = s.backend;
    await a.login();
    await a.go('settings');
    await page.waitForFunction(() => /未開啟/.test(document.querySelector('[data-testid=push-status]')?.innerText || ''));
    assert.equal(await page.locator('[data-testid=push-slots] .push-slot').count(), 4);
    // 開啟前先把中午關掉、晚上改 19 點
    await page.uncheck('[data-testid=push-on-noon]');
    await page.selectOption('[data-testid=push-hour-evening]', '19');
    await page.click('[data-testid=push-enable]');
    await page.waitForFunction(() => /已開啟/.test(document.querySelector('[data-testid=push-status]')?.innerText || ''));
    const opts = await page.evaluate(() => window.__pushOpts);
    assert.deepEqual(opts, { userVisibleOnly: true, keyLen: 65, firstByte: 4 }, '向瀏覽器登記時用了後端的 VAPID 公鑰');
    const subs = be.call('push_info').data.subscriptions;
    assert.equal(subs.length, 1); assert.equal(subs[0].label, '開發用瀏覽器');
    assert.deepEqual(subs[0].slots, { morning: { on: true, hour: 8 }, noon: { on: false, hour: 12 }, evening: { on: true, hour: 19 }, night: { on: true, hour: 22 } });
    assert.ok(be.state.triggers.some((t) => t.getHandlerFunction() === 'pushJob'));
    const meta = await page.evaluate(async () => { const c = await caches.open('wb-push'); const t = await c.match('./push-token'); const u = await c.match('./push-api'); return { token: t ? (await t.text()).length : 0, api: u ? await u.text() : '' }; });
    assert.equal(meta.token, 48); assert.ok(meta.api.startsWith('http'));
    // 開啟後畫面顯示剛才的設定
    assert.equal(await page.locator('[data-testid=push-on-noon]').isChecked(), false);
    assert.equal(await page.locator('[data-testid=push-hour-evening]').inputValue(), '19');
    // 改時間／開關會立刻送後端
    await page.selectOption('[data-testid=push-hour-morning]', '7');
    await page.waitForFunction(() => [...document.querySelectorAll('.toast')].some((t) => /早上改成 7 點/.test(t.innerText)));
    await page.check('[data-testid=push-on-noon]');
    await page.waitForFunction(() => [...document.querySelectorAll('.toast')].some((t) => /已開啟中午/.test(t.innerText)));
    const s2 = be.call('push_info').data.subscriptions[0].slots;
    assert.equal(s2.morning.hour, 7); assert.equal(s2.noon.on, true);
    // 睡前改成跟晚上同一個時間：後端擋下、畫面退回
    await page.selectOption('[data-testid=push-hour-night]', '19');
    await page.waitForFunction(() => [...document.querySelectorAll('.toast')].some((t) => /不能選同一個時間/.test(t.innerText)));
    assert.equal(await page.locator('[data-testid=push-hour-night]').inputValue(), '22');
    assert.equal(be.call('push_info').data.subscriptions[0].slots.night.hour, 22);
    // 測試推播：後端真的對推播網址送出（模擬推播服務回 201）
    const sent = [];
    be.state.urlFetch.handler = (url, o) => { sent.push({ url, o }); return { code: 201, body: '' }; };
    await page.click('[data-testid=push-test]');
    await page.waitForFunction(() => [...document.querySelectorAll('.toast')].some((t) => /已送出測試通知/.test(t.innerText)));
    assert.equal(sent.length, 1); assert.equal(sent[0].url, 'https://fcm.googleapis.com/fcm/send/e2e-sub-1');
    assert.match(sent[0].o.headers.Authorization, /^vapid t=/);
    // 裝置摘要碼被清掉（例如按過「清除快取並重新載入」）：再進設定頁會自動重新登記、換新的摘要碼，不用關掉再開
    const tokenBefore = await page.evaluate(async () => (await (await caches.open('wb-push')).match('./push-token')).text());
    await page.evaluate(() => caches.delete('wb-push'));
    await a.go('home'); await a.go('settings');
    await page.waitForFunction(async () => { const c = await caches.open('wb-push'); return !!(await c.match('./push-token')); });
    const tokenAfter = await page.evaluate(async () => (await (await caches.open('wb-push')).match('./push-token')).text());
    assert.notEqual(tokenAfter, tokenBefore); assert.equal(tokenAfter.length, 48);
    assert.equal(be.call('push_info').data.subscriptions.length, 1, '同一支手機還是一筆');
    assert.equal(be.post({ action: 'push_summary', params: { token: tokenAfter } }).ok, true, '新摘要碼可以拿摘要');
    assert.equal(be.post({ action: 'push_summary', params: { token: tokenBefore } }).error.code, 'AUTH_FAILED', '舊的作廢');
    // 關閉：瀏覽器取消登記、後端移除、快取清掉
    await page.click('[data-testid=push-disable]');
    await page.waitForFunction(() => /未開啟/.test(document.querySelector('[data-testid=push-status]')?.innerText || ''));
    assert.equal(be.call('push_info').data.subscriptions.length, 0);
    assert.equal(await page.evaluate(() => window.__pushUnsub), true);
    assert.equal(await page.evaluate(() => caches.has('wb-push')), false);
    // 權限被拒：按鈕停用、說明怎麼解
    await page.evaluate(() => { window.__notifPerm = 'denied'; });
    await a.go('home'); await a.go('settings');
    await page.waitForFunction(() => /被封鎖/.test(document.querySelector('[data-testid=push-status]')?.innerText || ''));
    assert.equal(await page.locator('[data-testid=push-enable]').isDisabled(), true);
  });
});

test('service worker 收到推播：用裝置摘要碼向後端拿內容顯示完整通知；拿不到（碼被換掉）就顯示一般提醒並記下原因、設定頁看得到', { skip }, async () => {
  const s = await startDevServer({ demo: true });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'zh-TW' });
  try {
    const origin = s.url.replace('127.0.0.1', 'localhost');
    await ctx.grantPermissions(['notifications'], { origin });
    const page = await ctx.newPage();
    page.setDefaultTimeout(15000);
    await page.goto(origin);
    await page.waitForFunction(() => document.activeElement && document.activeElement.tagName === 'INPUT');
    await page.fill('input[placeholder^="XXXXX"]', s.token); await page.fill('input[aria-label="PIN"]', s.pin); await page.click('button[type=submit]');
    await page.waitForSelector('.page-head');
    await page.evaluate(() => navigator.serviceWorker.ready);
    const be = s.backend;
    // 這個測試瀏覽器沒有真的推播服務：直接向後端登記一筆訂閱，把摘要碼放進 service worker 用的小倉庫
    const sub = be.call('push_subscribe', { endpoint: 'https://fcm.googleapis.com/fcm/send/sw-test', keys: { p256dh: 'x', auth: 'y' } }).data;
    be.state.urlFetch.handler = () => ({ code: 201, body: '' });
    assert.ok(be.call('push_test', { id: sub.id, slot: 'morning' }).ok);
    await page.evaluate(async ({ token }) => {
      const c = await caches.open('wb-push');
      await c.put('./push-token', new Response(token)); await c.put('./push-api', new Response(new URL('/api', location.href).href));
      localStorage.setItem('wb.push', JSON.stringify({ id: 'x', slots: null }));
    }, { token: sub.token });
    const reg = await page.evaluate(async () => { const r = await navigator.serviceWorker.ready; return r.scope; });
    const cdp = await ctx.newCDPSession(page);
    let regId = null;
    const seen = [];
    cdp.on('ServiceWorker.workerRegistrationUpdated', (e) => { for (const r of e.registrations) { seen.push(r.scopeURL); if (r.scopeURL === reg) regId = r.registrationId; } });
    cdp.on('ServiceWorker.workerVersionUpdated', (e) => { for (const v of e.versions) if (!regId && v.scriptURL.startsWith(reg)) regId = v.registrationId; });
    await cdp.send('ServiceWorker.enable');
    for (let i = 0; i < 30 && !regId; i++) await page.waitForTimeout(100);
    if (!regId) console.log('scopes seen', seen, reg);
    assert.ok(regId, '找得到 service worker');
    // 無頭瀏覽器不會保留通知，所以看 service worker 記下的結果（顯示的標題、內文、有沒有拿到）
    const lastOf = () => page.evaluate(async () => { const r = await (await caches.open('wb-push')).match('./push-last'); return r ? r.json() : null; });
    const push = async () => {
      await page.evaluate(async () => (await caches.open('wb-push')).delete('./push-last'));
      await cdp.send('ServiceWorker.deliverPushMessage', { origin: new URL(origin).origin, registrationId: regId, data: '' });
      for (let i = 0; i < 150; i++) { const v = await lastOf(); if (v) return v; await page.waitForTimeout(200); }
      return null;
    };
    let last = await push();
    assert.equal(last.ok, true, JSON.stringify(last));
    assert.equal(last.title, '早上提醒'); assert.match(last.body, /^📌|^✅|^⏰/);
    assert.ok(be.call('push_info').data.subscriptions[0].fetchedAt, '後端記下手機來拿的時間');
    // 摘要碼被換掉（例如另一個地方重新登記）：顯示一般提醒，記下原因；設定頁看得到
    be.call('push_subscribe', { endpoint: 'https://fcm.googleapis.com/fcm/send/sw-test', keys: { p256dh: 'x', auth: 'y' } });
    last = await push();
    assert.equal(last.ok, false); assert.equal(last.title, '個人工作台'); assert.equal(last.body, '有事要處理，點開查看');
    assert.match(last.error, /裝置碼無效/);
    assert.ok(be.call('push_info').data.badTokenAt);
  } finally { await ctx.close(); await s.close(); }
});

test('任務多選改到期日：選取模式（點列＝選取、全選逾期、＋收起來）、三種改法都有預覽（每天排幾筆／整批順延／同一天）、確定後一次改完並離開選取；沒日期的不能順延', { skip }, async () => {
  await withApp({ demo: false }, async (a) => {
    const { page, s } = a;
    const be = s.backend;
    const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
    const mk = (n, due) => be.call('create_task', { '任務名稱': n, '狀態': '待辦', '到期日': due, '分類': ['工作'] }).data.id;
    mk('第 3 章', day(-9)); mk('第 4 章', day(-8)); mk('第 5 章', day(-8)); mk('第 6 章', day(-7)); mk('雜事', ''); mk('未來的事', day(5));
    const dueOf = () => Object.fromEntries(a.data().tasks.map((t) => [t['任務名稱'], t['到期日']]));
    const bar = () => page.locator('[data-testid=task-select-bar]');
    const okText = () => page.locator('[data-testid=reschedule-ok]').innerText();
    const previewRows = async () => (await page.locator('[data-testid=reschedule-preview] .resched-row').allInnerTexts()).map((x) => x.replace(/\s+/g, ' '));
    const md = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getMonth() + 1}/${d.getDate()}`; };
    await a.login();
    await a.go('tasks');
    await page.waitForSelector('.task-row');
    assert.equal(await bar().count(), 0);
    assert.equal(await page.locator('.fab').isVisible(), true);
    // 進入選取模式：＋收起來、還沒選不能按改日期、點列是選取不是開表單
    await page.click('[data-testid=task-select-toggle]');
    await bar().waitFor();
    assert.equal(await page.locator('.fab').isVisible(), false);
    assert.equal(await page.locator('[data-testid=task-reschedule]').isDisabled(), true);
    await page.click('.task-row:has-text("未來的事") .item-main');
    assert.equal(await page.locator('.sheet').count(), 0);
    assert.match(await bar().innerText(), /已選 1 筆/);
    assert.equal(await page.locator('.task-row.picked').count(), 1);
    await page.click('.task-row:has-text("未來的事") [data-testid=task-pick]'); // 再點一次取消
    assert.match(await bar().innerText(), /點任務來選取/);
    // 全選逾期
    await page.click('[data-testid=task-select-all-overdue]');
    assert.match(await bar().innerText(), /已選 4 筆/);
    assert.equal(await page.locator('[data-testid=task-select-all-overdue]').innerText(), '取消全選');
    // 改日期：預設「每天排幾筆」＝從今天起每天 2 筆
    await page.click('[data-testid=task-reschedule]');
    await page.waitForSelector('[data-testid=reschedule-sheet]');
    assert.equal(await page.locator('.sheet .seg button.on').innerText(), '每天排幾筆');
    assert.equal(await okText(), '確定改 4 筆');
    let rows = await previewRows();
    assert.equal(rows.length, 4);
    assert.ok(rows[0].startsWith('第 3 章') && rows[0].includes('→ ' + md(0)), rows[0]);
    assert.ok(rows[1].startsWith('第 4 章') && rows[1].includes('→ ' + md(0)), rows[1]);
    assert.ok(rows[2].startsWith('第 5 章') && rows[2].includes('→ ' + md(1)), rows[2]);
    assert.ok(rows[3].startsWith('第 6 章') && rows[3].includes('→ ' + md(1)), rows[3]);
    assert.match(await page.locator('[data-testid=reschedule-preview]').innerText(), new RegExp('會排到 ' + md(1).replace('/', '\\/')));
    await page.fill('[data-testid=reschedule-perday]', '1');
    assert.ok((await previewRows())[3].includes('→ ' + md(3)));
    // 整批順延：預設天數＝讓最早那筆落在今天（9 天），間隔不變；清空天數就不能按
    await page.click('.sheet .seg button[data-mode=shift]');
    assert.equal(await page.inputValue('[data-testid=reschedule-days]'), '9');
    rows = await previewRows();
    assert.ok(rows[0].includes('→ ' + md(0)) && rows[1].includes('→ ' + md(1)) && rows[2].includes('→ ' + md(1)) && rows[3].includes('→ ' + md(2)), rows.join('|'));
    await page.fill('[data-testid=reschedule-days]', '');
    assert.equal(await page.locator('[data-testid=reschedule-ok]').isDisabled(), true);
    // 同一天：選「明天」
    await page.click('.sheet .seg button[data-mode=same]');
    await page.click('.sheet .chips.quick >> text=明天');
    rows = await previewRows();
    assert.ok(rows.every((r) => r.includes('→ ' + md(1))), rows.join('|'));
    // 回到每天 2 筆，確定
    await page.click('.sheet .seg button[data-mode=spread]');
    await page.fill('[data-testid=reschedule-perday]', '2');
    assert.equal(await okText(), '確定改 4 筆');
    await page.click('[data-testid=reschedule-ok]');
    await page.waitForSelector('.sheet', { state: 'detached' });
    await page.waitForFunction(() => !document.querySelector('[data-testid=task-select-bar]'));
    assert.equal(await page.locator('.fab').isVisible(), true, '改完離開選取模式');
    await page.waitForFunction(() => [...document.querySelectorAll('.toast')].some((t) => /已更新 4 筆任務的到期日/.test(t.innerText)));
    assert.equal(await page.locator('[data-group=overdue]').count(), 0, '畫面上沒有逾期的了');
    await page.waitForFunction(() => !document.querySelector('.sync-pill') || !document.querySelector('.sync-pill').offsetParent);
    let due = dueOf();
    assert.deepEqual([due['第 3 章'], due['第 4 章'], due['第 5 章'], due['第 6 章'], due['雜事'], due['未來的事']], [day(0), day(0), day(1), day(1), '', day(5)]);
    // 沒日期的不能順延：選「雜事」＋「未來的事」順延 3 天 → 只改 1 筆
    await page.click('[data-testid=task-select-toggle]');
    await page.click('.task-row:has-text("雜事") .item-main');
    await page.click('.task-row:has-text("未來的事") .item-main');
    await page.click('[data-testid=task-reschedule]');
    await page.click('.sheet .seg button[data-mode=shift]');
    await page.fill('[data-testid=reschedule-days]', '3');
    assert.equal(await okText(), '確定改 1 筆');
    assert.match(await page.locator('[data-testid=reschedule-preview]').innerText(), /1 筆原本沒有到期日，沒辦法順延/);
    await page.click('[data-testid=reschedule-ok]');
    await page.waitForSelector('.sheet', { state: 'detached' });
    await page.waitForFunction(() => [...document.querySelectorAll('.toast')].some((t) => /已更新 1 筆/.test(t.innerText)));
    await page.waitForTimeout(400);
    due = dueOf();
    assert.equal(due['未來的事'], day(8)); assert.equal(due['雜事'], '');
    // 選取到一半切到別頁再回來：不會還停在選取模式
    await page.click('[data-testid=task-select-toggle]');
    await bar().waitFor();
    await a.go('habits'); await a.go('tasks');
    await page.waitForSelector('.task-row');
    assert.equal(await bar().count(), 0);
  });
});

test('新增任務：分類預設「代辦清單」（選項裡有才帶）、可以點掉改選別的；編輯既有任務不會被加上', { skip }, async () => {
  await withApp({ demo: false }, async (a) => {
    const { page, s } = a;
    const be = s.backend;
    const old = be.call('create_task', { '任務名稱': '舊任務', '狀態': '待辦', '分類': ['工作'] }).data.id;
    const onChips = () => page.locator('.sheet .field:has(.lbl:text-is("分類")) .chip.on').allInnerTexts();
    await a.login();
    await a.go('tasks');
    // 選項裡還沒有「代辦清單」：不預設任何分類
    await page.click('.fab'); await page.waitForSelector('.sheet');
    assert.deepEqual(await onChips(), []);
    // 關表單時 App 會自己 history.back() 收掉上一頁標記；等它做完再重新整理，不然重新整理會被那次返回打斷（net::ERR_ABORTED）
    await page.evaluate(() => { window.__popped = new Promise((r) => { window.addEventListener('popstate', r, { once: true }); setTimeout(r, 1500); }); });
    await page.click('.sheet [aria-label="關閉"]'); await page.waitForSelector('.sheet', { state: 'detached' });
    await page.evaluate(() => window.__popped);
    // 加了「代辦清單」選項之後：新增時預設選起來
    assert.ok(be.call('add_option', { field: '任務分類', value: '代辦清單' }).ok);
    await page.reload(); await page.waitForSelector('.task-row');
    await page.click('.fab'); await page.waitForSelector('.sheet');
    assert.deepEqual(await onChips(), ['代辦清單']);
    await page.fill('.sheet .field:has-text("任務名稱") input', '用預設分類');
    await page.click('.sheet [data-testid=form-save]');
    await page.waitForSelector('.sheet', { state: 'detached' });
    // 另外改：點掉預設、改選「生活」
    await page.click('.fab'); await page.waitForSelector('.sheet');
    await page.fill('.sheet .field:has-text("任務名稱") input', '改選別的');
    await page.click('.sheet .field:has(.lbl:text-is("分類")) .chip:text-is("代辦清單")');
    await page.click('.sheet .field:has(.lbl:text-is("分類")) .chip:text-is("生活")');
    await page.click('.sheet [data-testid=form-save]');
    await page.waitForSelector('.sheet', { state: 'detached' });
    await page.waitForFunction(() => document.querySelectorAll('.task-row').length === 3);
    await page.waitForTimeout(600);
    const by = Object.fromEntries(a.data().tasks.map((t) => [t['任務名稱'], t['分類']]));
    assert.deepEqual(by['用預設分類'], ['代辦清單']); assert.deepEqual(by['改選別的'], ['生活']);
    // 編輯既有任務：維持原本的分類
    await page.click(`.task-row[data-id="${old}"] .item-main`); await page.waitForSelector('.sheet');
    assert.deepEqual(await onChips(), ['工作']);
  });
});

test('購物任務的取貨地點：選「購物」才出現（預設的代辦清單自動拿掉）、地點從舊任務學來、只打品名存成「[取貨-地點]品名」、其他…可打新地點、不用取貨不加前綴、沒選地點不能存、編輯時拆回品名＋地點', { skip }, async () => {
  await withApp({ demo: false }, async (a) => {
    const { page, s } = a;
    const be = s.backend;
    assert.ok(be.call('add_option', { field: '任務分類', value: '代辦清單' }).ok);
    assert.ok(be.call('add_option', { field: '任務分類', value: '購物' }).ok);
    const mk = (n, cats) => be.call('create_task', { '任務名稱': n, '狀態': '待辦', '分類': cats }).data.id;
    mk('[取貨-711]焙茶拿鐵', ['購物']); mk('[取貨-711]抹茶拿鐵', ['購物']); mk('[取貨-Home]衣服', ['購物']); mk('[取貨]沒寫地點的', ['購物']);
    const catChip = (c) => page.locator(`.sheet .field:has(.lbl:text-is("分類")) .chip:text-is("${c}")`);
    const onCats = () => page.locator('.sheet .field:has(.lbl:text-is("分類")) .chip.on').allInnerTexts();
    const pf = () => page.locator('.sheet [data-testid=pickup-field]');
    const nameInput = () => page.locator('.sheet .field:has-text("任務名稱") input').first();
    const names = () => a.data().tasks.map((t) => t['任務名稱']);
    const saved = async (n) => { await page.waitForSelector('.sheet', { state: 'detached' }); for (let i = 0; i < 40 && !names().includes(n); i++) await page.waitForTimeout(100); assert.ok(names().includes(n), n + ' / ' + names().join('|')); };
    await a.login();
    await a.go('tasks');
    await page.waitForSelector('.task-row');
    // 一般任務：沒有取貨地點那一排
    await page.click('.fab'); await page.waitForSelector('.sheet');
    assert.equal(await pf().isVisible(), false);
    assert.deepEqual(await onCats(), ['代辦清單']);
    // 點「購物」：代辦清單自動拿掉、出現取貨地點（照使用次數：711、Home，再來 其他…、不用取貨）
    await catChip('購物').click();
    assert.deepEqual(await onCats(), ['購物']);
    assert.equal(await pf().isVisible(), true);
    assert.deepEqual(await pf().locator('.chip').allInnerTexts(), ['711', 'Home', '其他…', '不用取貨']);
    assert.equal(await pf().locator('.chip.on').count(), 0, '新增時不預選地點');
    // 又把購物點掉：取貨地點收起來、預設的代辦清單放回來
    await catChip('購物').click();
    assert.equal(await pf().isVisible(), false);
    assert.deepEqual(await onCats(), ['代辦清單']);
    await catChip('購物').click();
    // 沒選地點不能存
    await nameInput().fill('螢幕支架');
    await page.click('.sheet [data-testid=form-save]');
    await page.waitForSelector('.sheet .notice.bad:has-text("請選取貨地點")');
    // 選 711：提示會存成什麼，存檔後名稱自動組好
    await pf().locator('.chip[data-loc="711"]').click();
    assert.equal(await page.locator('[data-testid=pickup-hint]').innerText(), '名稱會存成：[取貨-711]螢幕支架');
    await page.click('.sheet [data-testid=form-save]');
    await saved('[取貨-711]螢幕支架');
    let t = a.data().tasks.find((x) => x['任務名稱'] === '[取貨-711]螢幕支架');
    assert.deepEqual(t['分類'], ['購物']); assert.equal(t['星標'], false, '不預設加星');
    // 其他…：打新地點；沒打不能存；存過之後下次就在選項裡
    await page.click('.fab'); await page.waitForSelector('.sheet');
    await catChip('購物').click();
    await nameInput().fill('行動電源');
    await pf().locator('.chip[data-loc=other]').click();
    await page.click('.sheet [data-testid=form-save]');
    await page.waitForSelector('.sheet .notice.bad:has-text("請輸入新的取貨地點")');
    await page.fill('[data-testid=pickup-other]', '蝦皮(巨蛋)');
    assert.equal(await page.locator('[data-testid=pickup-hint]').innerText(), '名稱會存成：[取貨-蝦皮(巨蛋)]行動電源');
    await page.click('.sheet [data-testid=form-save]');
    await saved('[取貨-蝦皮(巨蛋)]行動電源');
    await page.click('.fab'); await page.waitForSelector('.sheet');
    await catChip('購物').click();
    assert.deepEqual(await pf().locator('.chip').allInnerTexts(), ['711', 'Home', '蝦皮(巨蛋)', '其他…', '不用取貨']);
    // 不用取貨：名稱照打的；自己打了完整前綴＋選地點也不會變兩層
    await nameInput().fill('喉糖');
    await pf().locator('.chip[data-loc=none]').click();
    await page.click('.sheet [data-testid=form-save]');
    await saved('喉糖');
    await page.click('.fab'); await page.waitForSelector('.sheet');
    await catChip('購物').click();
    await nameInput().fill('[取貨-711]自己打前綴');
    await pf().locator('.chip[data-loc=Home]').click();
    await page.click('.sheet [data-testid=form-save]');
    await saved('[取貨-Home]自己打前綴');
    // 編輯取貨任務：名稱欄只有品名、地點已選；改地點後名稱跟著改，其他不變
    await page.click('.task-row:has-text("[取貨-711]焙茶拿鐵") .item-main'); await page.waitForSelector('.sheet');
    assert.equal(await nameInput().inputValue(), '焙茶拿鐵');
    assert.equal(await pf().locator('.chip.on').innerText(), '711');
    await pf().locator('.chip[data-loc=Home]').click();
    await page.click('.sheet [data-testid=form-save]');
    await saved('[取貨-Home]焙茶拿鐵');
    assert.ok(!names().includes('[取貨-711]焙茶拿鐵'));
    // 沒改任何東西直接存：名稱不變；沒寫地點的舊格式照原樣顯示（選到「不用取貨」）
    await page.click('.task-row:has-text("[取貨-711]抹茶拿鐵") .item-main'); await page.waitForSelector('.sheet');
    await page.click('.sheet [data-testid=form-save]');
    await page.waitForSelector('.sheet', { state: 'detached' }); await page.waitForTimeout(500);
    assert.ok(names().includes('[取貨-711]抹茶拿鐵'));
    await page.click('.task-row:has-text("[取貨]沒寫地點的") .item-main'); await page.waitForSelector('.sheet');
    assert.equal(await nameInput().inputValue(), '[取貨]沒寫地點的');
    assert.equal(await pf().locator('.chip.on').innerText(), '不用取貨');
    // 「喉糖」（購物、沒前綴）改成要取貨
    await page.click('.sheet [aria-label="關閉"]'); await page.waitForSelector('.sheet', { state: 'detached' });
    await page.click('.task-row:has-text("喉糖") .item-main'); await page.waitForSelector('.sheet');
    assert.equal(await pf().locator('.chip.on').innerText(), '不用取貨');
    await pf().locator('.chip[data-loc="711"]').click();
    await page.click('.sheet [data-testid=form-save]');
    await saved('[取貨-711]喉糖');
  });
});

test('想看清單：新增（只有名稱必填、集數想記才記）、依優先順序排、+1 集、看完評分後接著挑下一部、幫我挑一部、類型篩選、總覽的「正在看」', { skip }, async () => {
  await withApp({ demo: false }, async (a) => {
    const { page } = a;
    const until = async (fn, msg) => { for (let i = 0; i < 60; i++) { if (fn()) return; await page.waitForTimeout(100); } assert.fail(msg || '等不到後端資料更新'); };
    const item = (name) => a.data().watchlist.find((w) => w['名稱'] === name);
    const row = (name) => page.locator(`.watch-row:has-text("${name}")`);
    const add = async (name, o = {}) => {
      await page.click('.fab');
      await page.waitForSelector('.sheet');
      await page.fill('.sheet .field:has-text("名稱") input', name);
      if (o.type) await page.selectOption('.sheet .field:has-text("類型") select', o.type);
      for (const pf of o.platform || []) await page.click(`.sheet .field:has-text("在哪裡看") .chip:text-is("${pf}")`);
      if (o.status) await page.click(`.sheet .field:has-text("狀態") .seg button:has-text("${o.status}")`);
      if (o.pri) await page.click(`.sheet .field:has-text("優先順序") .seg button:text-is("${o.pri}")`);
      if (o.ep !== undefined) await page.fill('.sheet .field:has-text("看到第幾集") input', String(o.ep));
      if (o.total !== undefined) await page.fill('.sheet .field:has-text("總集數") input', String(o.total));
      if (o.link) await page.fill('.sheet input[type=url]', o.link);
      await page.click('.sheet [data-testid=form-save]');
      await page.waitForSelector('.sheet', { state: 'detached' });
      await until(() => item(name), `「${name}」沒有存進後端`);
    };
    await a.login();
    // 手機：想看清單在底部分頁列，直接開
    await a.go('watch');
    await page.waitForSelector('.page-head h1:has-text("想看清單")');
    await page.waitForSelector('.empty:has-text("還沒有東西")');
    assert.equal(await page.locator('[data-testid=watch-pick]').count(), 0, '清單是空的時候不顯示「幫我挑一部」');

    // 名稱必填；狀態是「想看」時只有總集數，「看到第幾集」切到「在看」才出現
    await page.click('.fab');
    await page.waitForSelector('.sheet');
    await page.click('.sheet [data-testid=form-save]');
    await page.waitForSelector('.sheet .notice.bad:has-text("請填名稱")');
    assert.equal(await page.locator('.sheet .field:has-text("看到第幾集")').isVisible(), false);
    assert.equal(await page.locator('.sheet .field:has-text("總集數")').isVisible(), true, '還沒開始看也能先填總集數');
    await page.click('.sheet .field:has-text("狀態") .seg button:has-text("在看")');
    assert.equal(await page.locator('.sheet .field:has-text("看到第幾集")').isVisible(), true);
    assert.equal(await page.locator('.sheet .field:has-text("評分")').isVisible(), false);
    await page.fill('.sheet .field:has-text("名稱") input', '黑暗榮耀');
    await page.fill('.sheet .field:has-text("看到第幾集") input', '9');
    await page.fill('.sheet .field:has-text("總集數") input', '8');
    await page.click('.sheet [data-testid=form-save]');
    await page.waitForSelector('.sheet .notice.bad:has-text("不能超過總集數")');
    await page.fill('.sheet .field:has-text("看到第幾集") input', '6');
    await page.selectOption('.sheet .field:has-text("類型") select', '影集');
    await page.click('.sheet [data-testid=form-save]');
    await page.waitForSelector('.sheet', { state: 'detached' });
    await until(() => item('黑暗榮耀'));
    assert.equal(item('黑暗榮耀')['看到第幾集'], 6);
    assert.equal(item('黑暗榮耀')['狀態'], '在看');

    await add('奧本海默', { type: '電影', pri: '低' });
    await add('葬送的芙莉蓮', { type: '動畫', pri: '高', link: 'https://example.com/frieren', total: 28 }); // 想看的也能先記總集數
    assert.equal(item('葬送的芙莉蓮')['總集數'], 28);
    assert.equal(item('葬送的芙莉蓮')['看到第幾集'], '');
    assert.match(await row('葬送的芙莉蓮').locator('.s').first().innerText(), /動畫 · 共 28 集/);
    await add('沙丘', { type: '電影' });
    await add('怪奇物語', { type: '影集', pri: '中', platform: ['Netflix', 'Disney+'] }); // 平台可以複選
    assert.deepEqual([...item('怪奇物語')['平台']], ['Netflix', 'Disney+']);
    assert.match(await row('怪奇物語').locator('.s').first().innerText(), /影集 · Netflix、Disney\+/);
    // 平台篩選：只要其中一個平台符合就列出來
    await page.selectOption('.toolbar .filters select', 'Disney+');
    await page.waitForFunction(() => /共 1 \/ 5/.test(document.querySelector('.count').textContent));
    assert.deepEqual(await page.locator('.watch-row .t').allInnerTexts(), ['怪奇物語']);
    await page.selectOption('.toolbar .filters select', '');
    await page.waitForFunction(() => /共 5 \/ 5/.test(document.querySelector('.count').textContent));
    // 想看：高 → 中 → 低 → 沒設定
    assert.deepEqual(await page.locator('[data-group="想看"] .watch-row .t').allInnerTexts(), ['葬送的芙莉蓮', '怪奇物語', '奧本海默', '沙丘']);
    assert.equal(await row('葬送的芙莉蓮').locator('[data-testid=watch-open]').getAttribute('href'), 'https://example.com/frieren');
    assert.equal(await row('沙丘').locator('[data-testid=watch-open]').count(), 0);

    // +1 集：有記集數的才有按鈕；進度條跟著動
    assert.match(await row('黑暗榮耀').locator('.progress .num').innerText(), /6 \/ 8/);
    await row('黑暗榮耀').locator('[data-testid=watch-plus]').click();
    await page.waitForSelector('.watch-row:has-text("黑暗榮耀") .progress .num:has-text("7 / 8")');
    await until(() => item('黑暗榮耀')['看到第幾集'] === 7);
    // 沒記集數的：按「開始看」只換狀態，沒有 +1 集
    await row('沙丘').locator('[data-testid=watch-start]').click();
    await page.waitForSelector('[data-group="在看"] .watch-row:has-text("沙丘")');
    assert.equal(await row('沙丘').locator('[data-testid=watch-plus]').count(), 0);
    assert.equal(await row('沙丘').locator('[data-testid=watch-done]').count(), 1);
    await until(() => item('沙丘')['狀態'] === '在看');

    // 看到最後一集：自動跳出評分；存了之後問「接下來看什麼？」
    await row('黑暗榮耀').locator('[data-testid=watch-plus]').click();
    await page.waitForSelector('[data-testid=finish-sheet]');
    assert.match(await page.locator('.sheet').innerText(), /最後一集看完了/);
    await page.click('[data-testid=finish-stars] [data-star="4"]');
    await page.fill('.sheet textarea', '復仇爽片');
    await page.click('[data-testid=finish-save]');
    await page.waitForSelector('[data-testid=next-sheet]');
    assert.deepEqual(await page.locator('[data-testid=next-item] .t').allInnerTexts(), ['葬送的芙莉蓮', '怪奇物語', '奧本海默']);
    await page.click('[data-testid=next-item]:has-text("怪奇物語")');
    await page.waitForSelector('.sheet', { state: 'detached' });
    await page.waitForSelector('[data-group="在看"] .watch-row:has-text("怪奇物語")');
    await until(() => item('黑暗榮耀')['狀態'] === '看完' && item('怪奇物語')['狀態'] === '在看');
    const done = item('黑暗榮耀');
    assert.equal(done['評分'], 4);
    assert.equal(done['心得'], '復仇爽片');
    assert.equal(done['看到第幾集'], 8);
    assert.match(done['看完日期'], /^\d{4}-\d{2}-\d{2}$/);
    // 看完的預設收合，點開看得到星星與心得
    assert.equal(await page.locator('[data-group="看完"] .watch-row').count(), 0);
    assert.match(await page.locator('[data-group="看完"] .group-head').innerText(), /看完\s*（1）/);
    await page.click('[data-group="看完"] .group-head');
    await page.waitForSelector('[data-group="看完"] .watch-row:has-text("復仇爽片")');
    assert.equal(await page.locator('[data-group="看完"] .watch-row .stars svg.star').count(), 4);
    assert.deepEqual(await page.locator('.stat .v').allInnerTexts(), ['2', '2', '1']);

    // 「看完」按鈕 → 不評分也可以；沒有集數的就只換狀態
    await row('沙丘').locator('[data-testid=watch-done]').click();
    await page.waitForSelector('[data-testid=finish-sheet]');
    await page.click('[data-testid=finish-skip]');
    await page.waitForSelector('[data-testid=next-sheet]');
    await page.click('.sheet button:has-text("先不用")');
    await page.waitForSelector('.sheet', { state: 'detached' });
    await until(() => item('沙丘')['狀態'] === '看完');
    assert.equal(item('沙丘')['評分'], '');
    assert.equal(item('沙丘')['看到第幾集'], '');

    // 幫我挑一部：從想看的抽；換一部不會抽到同一部；就看這部 → 在看
    await page.click('[data-testid=watch-pick]');
    await page.waitForSelector('[data-testid=pick-sheet]');
    const first = await page.locator('[data-testid=pick-name]').innerText();
    assert.ok(['葬送的芙莉蓮', '奧本海默'].includes(first), first);
    await page.click('[data-testid=pick-again]');
    const second = await page.locator('[data-testid=pick-name]').innerText();
    assert.notEqual(second, first);
    await page.click('[data-testid=pick-go]');
    await page.waitForSelector(`[data-group="在看"] .watch-row:has-text("${second}")`);
    await until(() => item(second)['狀態'] === '在看');

    // 類型篩選：幫我挑一部只在篩選後的範圍裡抽
    await page.click('.chip-filter .chip[data-type="電影"]');
    await page.waitForFunction(() => !document.querySelector('.watch-row') || [...document.querySelectorAll('.count')].some((e) => /共 2 \/ 5/.test(e.textContent)));
    assert.match(await page.locator('.count').innerText(), /共 2 \/ 5 筆/);
    await page.click('.chip-filter .chip[data-type="電影"]');

    // 編輯：把在看的改回想看、刪除
    await row('怪奇物語').locator('.watch-main').click();
    await page.waitForSelector('.sheet');
    assert.equal(await page.inputValue('.sheet .field:has-text("名稱") input'), '怪奇物語');
    assert.deepEqual(await page.locator('.sheet .field:has-text("在哪裡看") .chip.on').allInnerTexts(), ['Netflix', 'Disney+']);
    // 點掉一個、多選一個再存：存成新的組合
    await page.click('.sheet .field:has-text("在哪裡看") .chip:text-is("Netflix")');
    await page.click('.sheet .field:has-text("在哪裡看") .chip:text-is("YouTube")');
    await page.click('.sheet [data-testid=form-save]');
    await page.waitForSelector('.sheet', { state: 'detached' });
    await until(() => item('怪奇物語')['平台'].join('|') === 'Disney+|YouTube');
    await page.waitForTimeout(300);
    await row('怪奇物語').locator('.watch-main').click();
    await page.waitForSelector('.sheet');
    await page.click('.sheet button[aria-label="刪除"]');
    await page.click('.sheet button:has-text("刪除") >> nth=-1');
    await until(() => !item('怪奇物語'));
    assert.equal(a.data().watchStats.total, 4);
    await page.waitForSelector('.sheet', { state: 'detached' });
    await page.waitForTimeout(300); // 視窗關閉時會 history.back()，等它做完再換頁

    // 總覽：有「想看清單」區塊與正在看的
    await a.go('home');
    await page.waitForSelector('[data-testid=home-watch]');
    assert.match(await page.locator('[data-testid=home-watch]').innerText(), /正在看/);
    assert.equal(await page.locator('[data-testid=home-watch] .watch-row').count(), 1);
    await page.locator('[data-testid=home-watch]').scrollIntoViewIfNeeded();
    // 分類管理：有片單類型／平台兩張卡
    await a.go('admin');
    await page.waitForSelector('.option-card:has-text("片單類型")');
    await page.waitForSelector('.option-card:has-text("片單平台")');
  });
});

test('想看清單的第幾季：想記才記、列表顯示「第 N 季」；看完這一季的最後一集可以直接「繼續看下一季」（季數＋1、集數歸零）；沒記季數的不會出現', { skip }, async () => {
  await withApp({ demo: false }, async (a) => {
    const { page } = a;
    const until = async (fn, msg) => { for (let i = 0; i < 60; i++) { if (fn()) return; await page.waitForTimeout(100); } assert.fail(msg || '等不到後端資料更新'); };
    const item = (name) => a.data().watchlist.find((w) => w['名稱'] === name);
    const row = (name) => page.locator(`.watch-row:has-text("${name}")`);
    a.data(); // 先載入一次，讓後端把「想看清單」分頁建好
    a.s.backend.call('create_watch', { '名稱': '怪奇物語', '類型': '影集', '狀態': '在看', '第幾季': 2, '看到第幾集': 8, '總集數': 9, '平台': ['Netflix'] });
    a.s.backend.call('create_watch', { '名稱': '沙丘', '類型': '電影', '狀態': '在看' });
    await a.login();
    await a.go('watch');
    await page.waitForSelector('.watch-row');
    assert.match(await row('怪奇物語').locator('.s').first().innerText(), /影集 · 第 2 季 · Netflix/);
    assert.doesNotMatch(await row('沙丘').innerText(), /季/);

    // 這一季最後一集 → 評分視窗上面多一排「繼續看第 3 季」
    await row('怪奇物語').locator('[data-testid=watch-plus]').click();
    await page.waitForSelector('[data-testid=finish-sheet]');
    assert.match(await page.locator('.next-season').innerText(), /第 2 季看完/);
    await page.click('[data-testid=finish-next-season]');
    await page.waitForSelector('.sheet', { state: 'detached' });
    await until(() => item('怪奇物語')['第幾季'] === 3 && item('怪奇物語')['看到第幾集'] === 0);
    assert.deepEqual([item('怪奇物語')['狀態'], item('怪奇物語')['總集數'], item('怪奇物語')['評分']], ['在看', '', '']);
    assert.match(await row('怪奇物語').locator('.s').first().innerText(), /第 3 季/);
    assert.match(await row('怪奇物語').innerText(), /看到第 0 集/);
    assert.equal(await row('怪奇物語').locator('.progress').count(), 0, '下一季的總集數還不知道，不顯示進度條');
    assert.equal(await row('怪奇物語').locator('[data-testid=watch-plus]').count(), 1);
    await page.waitForTimeout(300);

    // 表單：第幾季在類型旁邊（想看的也能填）；改成別季、清空
    await row('怪奇物語').locator('.watch-main').click();
    await page.waitForSelector('.sheet');
    const seasonInput = page.locator('.sheet .field:has-text("第幾季") input');
    assert.equal(await seasonInput.inputValue(), '3');
    await seasonInput.fill('1.5');
    await page.click('.sheet [data-testid=form-save]');
    await page.waitForSelector('.sheet .notice.bad:has-text("第幾季")');
    await seasonInput.fill('');
    await page.click('.sheet [data-testid=form-save]');
    await page.waitForSelector('.sheet', { state: 'detached' });
    await until(() => item('怪奇物語')['第幾季'] === '');
    assert.doesNotMatch(await row('怪奇物語').locator('.s').first().innerText(), /季/);
    await page.waitForTimeout(300);
    await page.click('.fab');
    await page.waitForSelector('.sheet');
    await page.fill('.sheet .field:has-text("名稱") input', '魷魚遊戲');
    assert.equal(await page.locator('.sheet .field:has-text("第幾季")').isVisible(), true, '狀態是想看也能填第幾季');
    assert.equal(await page.locator('.sheet .field:has-text("看到第幾集")').isVisible(), false);
    await page.fill('.sheet .field:has-text("第幾季") input', '2');
    await page.click('.sheet [data-testid=form-save]');
    await page.waitForSelector('.sheet', { state: 'detached' });
    await until(() => item('魷魚遊戲') && item('魷魚遊戲')['第幾季'] === 2);
    assert.match(await row('魷魚遊戲').locator('.s').first().innerText(), /第 2 季/);

    // 沒記季數的：看完視窗沒有「下一季」
    await row('沙丘').locator('[data-testid=watch-done]').click();
    await page.waitForSelector('[data-testid=finish-sheet]');
    assert.equal(await page.locator('[data-testid=finish-next-season]').count(), 0);
  });
});

test('任務寫進 Google 日曆：表單勾選才寫、沒到期日會提示、清單顯示日曆圖示、取消勾選就移除行程', { skip }, async () => {
  await withApp({ demo: false }, async (a) => {
    const { page, s } = a;
    const cal = s.backend.state.calendar;
    await a.login();
    await a.go('tasks');
    await page.click('.fab'); await page.waitForSelector('.sheet');
    await page.fill('.sheet .field:has-text("任務名稱") input', '繳牌照稅');
    assert.equal(await page.isChecked('.sheet [data-testid=task-calendar]'), false, '預設不勾');
    assert.equal(await page.isVisible('.sheet [data-testid=cal-pick-field]'), false, '沒勾就不顯示選日曆');
    await page.check('.sheet [data-testid=task-calendar]');
    assert.match(await page.locator('.sheet [data-testid=cal-hint]').innerText(), /全天行程/);
    // 勾了才出現「寫進哪個日曆」：列出自己的日曆，預設選預設日曆；改選「家庭」
    await page.waitForFunction(() => document.querySelectorAll('.sheet [data-testid=task-cal-pick] option').length === 3);
    assert.equal(await page.inputValue('.sheet [data-testid=task-cal-pick]'), 'owner@example.com');
    await page.selectOption('.sheet [data-testid=task-cal-pick]', { label: '家庭' });
    await page.click('.sheet .chip:text-is("無日期")');
    assert.match(await page.locator('.sheet [data-testid=cal-hint]').innerText(), /要有到期日/);
    await page.click('.sheet .chip:text-is("明天")');
    await page.click('.sheet [data-testid=form-save]');
    await page.waitForSelector('.sheet', { state: 'detached' });
    await page.waitForFunction(() => document.querySelectorAll('[data-testid=task-cal-icon]').length === 1);
    await page.waitForTimeout(600);
    const t = a.data().tasks.find((x) => x['任務名稱'] === '繳牌照稅');
    assert.equal(t['寫進日曆'], true);
    assert.equal(cal.live().length, 1);
    assert.equal(cal.live()[0].date, t['到期日']);
    assert.equal(cal.live()[0].calId, 'family@group.calendar.google.com', '寫進選的「家庭」日曆');
    assert.equal(t['日曆'], 'family@group.calendar.google.com');
    // 沒勾的任務不會進日曆
    await page.click('.fab'); await page.waitForSelector('.sheet');
    await page.fill('.sheet .field:has-text("任務名稱") input', '不用進日曆');
    await page.click('.sheet [data-testid=form-save]');
    await page.waitForSelector('.sheet', { state: 'detached' });
    await page.waitForTimeout(600);
    assert.equal(cal.live().length, 1);
    // 編輯：取消勾選就移除行程
    await page.click(`.task-row[data-id="${t['任務ID']}"] .item-main`); await page.waitForSelector('.sheet');
    assert.equal(await page.isChecked('.sheet [data-testid=task-calendar]'), true);
    await page.waitForFunction(() => document.querySelectorAll('.sheet [data-testid=task-cal-pick] option').length === 3);
    assert.equal(await page.inputValue('.sheet [data-testid=task-cal-pick]'), 'family@group.calendar.google.com', '編輯時選的是原本的日曆');
    await page.uncheck('.sheet [data-testid=task-calendar]');
    await page.click('.sheet [data-testid=form-save]');
    await page.waitForSelector('.sheet', { state: 'detached' });
    await page.waitForTimeout(600);
    assert.equal(cal.live().length, 0);
    assert.equal(await page.locator('[data-testid=task-cal-icon]').count(), 0);
  });
});

test('總覽的財務待辦卡：沒設定財務連結就不顯示；財務有分類待確認才顯示（列出現在要處理的事、重新讀取、連到財務網站待辦頁）；沒有分類待確認或讀不到就整張不顯示', { skip }, async () => {
  await withApp({}, async (a) => {
    await a.login();
    await a.page.waitForSelector('[data-testid=home-finance]', { state: 'attached' });
    await a.page.waitForTimeout(300);
    assert.equal(await a.page.locator('[data-testid=finance-card]').count(), 0, '沒設定就不顯示');
  });
  const lines = ['⚠ 12/15 乙銀活存 不夠扣，差 NT$1,200', '• 分類待確認 4 筆'];
  await withApp({}, async (a) => {
    const FIN_URL = 'https://script.google.com/macros/s/AKfycbFAKEfinance123/exec';
    a.s.backend.ctx.WbFinance.setConfig(FIN_URL, 'b'.repeat(48));
    let n = 0;
    a.s.backend.state.urlFetch.handler = (url, opts) => { if (JSON.parse(opts.payload).action === 'workbenchTodo') n++; return { code: 200, body: { ok: true, data: { count: n === 1 ? 2 : 1, today: '2026-12-13', lines: n === 1 ? lines : lines.slice(1) } } }; };
    await a.login();
    const card = a.page.locator('[data-testid=finance-card]');
    await card.waitFor();
    assert.match(await card.innerText(), /現在要處理 2 件/);
    assert.equal(await a.page.locator('[data-testid=finance-lines] li').count(), 2);
    assert.match(await a.page.locator('[data-testid=finance-open]').getAttribute('href'), /finance-web\/#\/todo$/);
    await a.page.click('[data-testid=finance-refresh]');
    await a.page.waitForFunction(() => /現在要處理 1 件/.test(document.querySelector('[data-testid=finance-card]').innerText));
    a.s.backend.state.urlFetch.handler = () => ({ code: 200, body: { ok: false, error: { code: 'AUTH_FAILED', message: 'x' } } });
    await a.page.click('[data-testid=finance-refresh]');
    await card.waitFor({ state: 'detached' });
    assert.equal(await a.page.locator('[data-testid=home-finance]').isVisible(), false, '讀不到：整個區塊不顯示');
  });
  // 財務有別的待辦、但沒有分類待確認：不顯示
  await withApp({}, async (a) => {
    const FIN_URL = 'https://script.google.com/macros/s/AKfycbFAKEfinance123/exec';
    a.s.backend.ctx.WbFinance.setConfig(FIN_URL, 'b'.repeat(48));
    let asked = 0;
    a.s.backend.state.urlFetch.handler = () => { asked++; return { code: 200, body: { ok: true, data: { count: 1, today: '2026-12-13', categoryChecks: 0, lines: [lines[0]] } } }; };
    await a.login();
    await a.page.waitForSelector('[data-testid=home-finance]', { state: 'attached' });
    for (let i = 0; i < 50 && !asked; i++) await a.page.waitForTimeout(100);
    assert.ok(asked > 0, '有去問財務系統');
    await a.page.waitForTimeout(300);
    assert.equal(await a.page.locator('[data-testid=finance-card]').count(), 0, '沒有分類待確認就不顯示');
    assert.equal(await a.page.locator('[data-testid=home-finance]').isVisible(), false);
  });
});

test('訂閱頁改讀財務（2.16.0）：有財務連結時唯讀顯示財務的訂閱、點開是明細、+ 打開財務定期頁；兩邊比對列出還沒搬的；讀不到退回舊清單並說明原因', { skip }, async () => {
  const FIN_URL = 'https://script.google.com/macros/s/AKfycbFAKEfinance123/exec';
  const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
  const subsData = {
    today, base: 'TWD',
    items: [{ id: 'R010', name: 'Netflix 標準方案', amount: 390, symbol: 'TWD', freq: '每月', mode: '自動入帳', category: '訂閱服務>影音', account: '丙銀信用卡', startDate: '2026-01-01', endDate: '', canceled: false,
      nextDate: today, nextAmount: 390, nextSymbol: 'TWD', pending: false, monthlyBase: 390, paidBase: 4290, paidCount: 11, lastPaid: '2026-11-01', note: '' }],
    untemplated: [{ name: '雲端相簿', category: '訂閱服務', count: 2, lastDate: today, amount: 65, symbol: 'TWD' }],
  };
  await withApp({}, async (a) => {
    a.s.backend.ctx.WbFinance.setConfig(FIN_URL, 'b'.repeat(48));
    a.s.backend.state.urlFetch.handler = (url, opts) => {
      const req = JSON.parse(opts.payload);
      if (req.action === 'workbenchSubscriptions') return { code: 200, body: { ok: true, data: subsData } };
      return { code: 200, body: { ok: true, data: { count: 0, today, lines: [] } } };
    };
    await a.page.addInitScript(() => { window.open = (u) => { window.__opened = u; return null; }; });
    await a.login();
    await a.page.evaluate(() => { window.open = (u) => { window.__opened = u; return null; }; });
    await a.go('subs');
    await a.page.waitForSelector('[data-testid=subs-fin-note]');
    const items = a.page.locator('.list .item');
    assert.equal(await a.page.locator('button.item', { hasText: 'Netflix 標準方案' }).count(), 1);
    assert.equal(await a.page.locator('button.item', { hasText: 'Claude Pro' }).count(), 0, '舊表的訂閱不再列在清單');
    // 兩邊比對：demo 的 Claude Pro 還沒搬（Netflix 對上了）；雲端相簿有記帳沒定期
    const cmp = a.page.locator('[data-testid=subs-compare]');
    assert.match(await a.page.locator('[data-testid=subs-not-in-finance]').innerText(), /Claude Pro/);
    assert.doesNotMatch(await a.page.locator('[data-testid=subs-not-in-finance]').innerText(), /Netflix/);
    assert.match(await a.page.locator('[data-testid=subs-untemplated]').innerText(), /雲端相簿/);
    assert.ok(await cmp.isVisible());
    // 點開是唯讀明細
    await a.page.locator('button.item', { hasText: 'Netflix 標準方案' }).click();
    await a.page.waitForSelector('[data-testid=subs-fin-detail]');
    assert.match(await a.page.locator('[data-testid=subs-fin-detail]').innerText(), /丙銀信用卡/);
    assert.equal(await a.page.locator('[data-testid=subs-fin-detail] input').count(), 0, '沒有可以改的欄位');
    await a.page.click('.sheet [aria-label="關閉"]'); await a.page.waitForSelector('.sheet', { state: 'detached' });
    // + 打開財務的定期頁
    await a.page.click('.fab');
    assert.match(await a.page.evaluate(() => window.__opened), /finance-web\/#\/recurring$/);
    assert.ok(await items.count() >= 1);
  });
  await withApp({}, async (a) => {
    a.s.backend.ctx.WbFinance.setConfig(FIN_URL, 'b'.repeat(48));
    a.s.backend.state.urlFetch.handler = () => ({ code: 200, body: { ok: false, error: { code: 'BAD_ACTION', message: '不支援的操作' } } });
    await a.login();
    await a.go('subs');
    await a.page.waitForSelector('[data-testid=subs-fin-error]');
    assert.match(await a.page.locator('[data-testid=subs-fin-error]').innerText(), /還沒有更新/);
    assert.ok(await a.page.locator('button.item', { hasText: 'Claude Pro' }).count() > 0, '退回舊清單');
  });
});

test('訂閱頁拿掉選單（2.16.1）：側邊選單和「更多」都沒有訂閱；有財務連結時總覽的訂閱標題開財務定期頁（新分頁）；#/subs 還打得開', { skip }, async () => {
  const FIN_URL = 'https://script.google.com/macros/s/AKfycbFAKEfinance123/exec';
  const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
  await withApp({}, async (a) => {
    a.s.backend.ctx.WbFinance.setConfig(FIN_URL, 'b'.repeat(48));
    a.s.backend.state.urlFetch.handler = (url, opts) => {
      const req = JSON.parse(opts.payload);
      if (req.action === 'workbenchSubscriptions') return { code: 200, body: { ok: true, data: { today, base: 'TWD', items: [], untemplated: [] } } };
      return { code: 200, body: { ok: true, data: { count: 0, today, lines: [] } } };
    };
    await a.login();
    assert.equal(await a.page.locator('[data-tab=subs]').count(), 0, '側邊選單和底部分頁列都沒有訂閱');
    // 總覽的訂閱標題：連到財務的定期頁、開新分頁
    const head = a.page.locator('a.section-link[href*="recurring"]');
    assert.equal(await head.count(), 1);
    assert.match(await head.getAttribute('href'), /finance-web\/#\/recurring$/);
    assert.equal(await head.getAttribute('target'), '_blank');
    assert.equal(await head.getAttribute('rel'), 'noopener');
    assert.equal(await a.page.locator('a.section-link[href="#/subs"]').count(), 0);
    // 更多頁沒有訂閱
    await a.go('more');
    await a.page.waitForSelector('.page-head h1:has-text("更多")');
    assert.ok(await a.page.locator('a.item[href="#/projects"]').count() > 0, '更多頁有畫出來');
    assert.equal(await a.page.locator('[href="#/subs"]').count(), 0, '更多頁沒有訂閱');
    // 網址直接打還是開得了
    await a.go('subs');
    await a.page.waitForSelector('[data-testid=subs-fin-note]');
  });
});
