// 搜尋框的輸入處理：邊打邊搜尋，但用注音等輸入法時，要等選好字才搜尋。
const DELAY = 250; // 停止打字多久才搜尋（毫秒）
const BOPOMOFO = /[\u02CA\u02C7\u02CB\u02D9\u3105-\u312F\u31A0-\u31BF]/; // 注音符號與聲調

/**
 * 輸入法組字中（compositionstart～compositionend）不搜尋，選好字才呼叫 onSearch(文字)。
 * 例外：Android 鍵盤打英文也算「組字中」，要按空白才結束，所以 Android 只在框裡還有注音符號時才等。
 * 內容跟上次搜尋時一樣就不再搜尋（例如打了注音又取消）。
 */
export function bindSearchInput(inp, onSearch, { android = /Android/i.test(navigator.userAgent) } = {}) {
  let timer = null;
  let composing = false;
  let last = inp.value;
  const schedule = () => { clearTimeout(timer); timer = setTimeout(run, DELAY); };
  const run = () => {
    if (composing && !(android && !BOPOMOFO.test(inp.value))) return; // 字還沒選好；compositionend 會再排一次
    if (!inp.isConnected || inp.value === last) return; // 已經換到別頁，或內容沒變
    last = inp.value;
    onSearch(last);
  };
  inp.addEventListener('compositionstart', () => { composing = true; });
  // 各瀏覽器最後一次 input 有的在 compositionend 之前、有的在之後，所以兩邊都排，由 DELAY 合併成一次
  inp.addEventListener('compositionend', () => { composing = false; schedule(); });
  inp.addEventListener('blur', () => { if (composing) { composing = false; schedule(); } }); // 有的鍵盤收起來時不會送 compositionend
  inp.addEventListener('input', (e) => { if (e.isComposing === false) composing = false; schedule(); });
}

/**
 * 把 root 的內容換成 next 的內容，但 keep（正在打字的輸入框）原地不動，只換它周圍的東西。
 * 輸入框只要離開畫面就會失去焦點、中斷輸入法、收起手機鍵盤，所以不能整個重建。
 * fresh 是 next 裡對應 keep 的那一個（會被丟掉）。
 */
export function replaceAround(root, next, keep, fresh) {
  while (keep !== root) {
    const a = keep.parentNode, b = fresh.parentNode;
    while (keep.previousSibling) a.removeChild(keep.previousSibling);
    while (keep.nextSibling) a.removeChild(keep.nextSibling);
    while (b.firstChild !== fresh) a.insertBefore(b.firstChild, keep);
    while (fresh.nextSibling) a.appendChild(fresh.nextSibling);
    keep = a; fresh = b;
  }
}
