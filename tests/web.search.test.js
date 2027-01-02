'use strict';
/** 搜尋框：用注音等輸入法時，選好字才搜尋（畫面保留輸入框的部分需要真的 DOM，不在這裡測） */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const url = require('node:url');

const load = () => import(url.pathToFileURL(path.join(__dirname, '..', 'docs', 'js', 'search-input.js')).href);

async function box(t, { android = false, value = '' } = {}) {
  const { bindSearchInput } = await load();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const inp = Object.assign(new EventTarget(), { value, isConnected: true });
  const found = [];
  bindSearchInput(inp, (q) => found.push(q), { android });
  const fire = (type, props) => inp.dispatchEvent(Object.assign(new Event(type), props));
  return {
    inp, found, fire,
    wait: (ms = 300) => t.mock.timers.tick(ms),
    start: () => fire('compositionstart'),
    type: (v, isComposing = false) => { inp.value = v; fire('input', { isComposing }); },
    end: () => fire('compositionend'),
  };
}

test('注音：組字中不搜尋（停多久都一樣），選好字後只搜尋一次', async (t) => {
  const b = await box(t);
  b.start();
  for (const v of ['ㄓ', 'ㄓㄨ', 'ㄓㄨㄥ', '中']) { b.type(v, true); b.wait(1000); }
  assert.deepEqual(b.found, []);
  b.end(); b.wait();
  assert.deepEqual(b.found, ['中']);
});

test('注音：compositionend 之後才送最後一次 input 的瀏覽器，也只搜尋一次', async (t) => {
  const b = await box(t);
  b.start(); b.type('ㄓ', true); b.wait(); b.end(); b.type('中'); b.wait(1000);
  assert.deepEqual(b.found, ['中']);
});

test('注音：選好一個字馬上打下一個字，等第二個字選好才搜尋', async (t) => {
  const b = await box(t);
  b.start(); b.type('中', true); b.end(); b.wait(100);
  b.start(); b.type('中ㄨ', true); b.wait(1000);
  assert.deepEqual(b.found, []);
  b.type('中文', true); b.end(); b.wait();
  assert.deepEqual(b.found, ['中文']);
});

test('注音：打了又取消，內容沒變就不搜尋', async (t) => {
  const b = await box(t, { value: '中' });
  b.start(); b.type('中ㄨ', true); b.type('中', true); b.end(); b.wait(1000);
  assert.deepEqual(b.found, []);
});

test('鍵盤收起來沒送 compositionend：離開輸入框後照樣搜尋', async (t) => {
  const b = await box(t);
  b.start(); b.type('中文', true); b.wait(1000); b.fire('blur'); b.wait();
  assert.deepEqual(b.found, ['中文']);
});

test('英文：停止打字才搜尋；清空會回到全部', async (t) => {
  const b = await box(t);
  b.type('j'); b.wait(100); b.type('ja'); b.wait(100); b.type('java'); b.wait();
  b.type(''); b.wait();
  assert.deepEqual(b.found, ['java', '']);
});

test('Android：英文在組字中也會搜尋，注音仍然等選好字', async (t) => {
  const b = await box(t, { android: true });
  b.start(); b.type('jav', true); b.wait(); b.type('java', true); b.wait(); b.end(); b.wait();
  assert.deepEqual(b.found, ['jav', 'java']);
  b.start(); b.type('javaㄓ', true); b.wait(1000);
  assert.deepEqual(b.found, ['jav', 'java']);
  b.type('java中', true); b.end(); b.wait();
  assert.deepEqual(b.found, ['jav', 'java', 'java中']);
});

test('換到別頁後不再搜尋', async (t) => {
  const b = await box(t);
  b.type('java'); b.inp.isConnected = false; b.wait(1000);
  assert.deepEqual(b.found, []);
});
