/*
 * FB 隱藏贊助貼文 — content script
 *
 * 偵測方式（2026-12 觀察到的 Facebook DOM）：
 *   貼文標題下那行「贊助 · 🌐」不是一般文字，而是
 *     <span aria-labelledby="_r_xxx_"><svg><use href="#SvgWmlNNNN"></svg></span>
 *   - aria-labelledby 指向的 <span> 文字是「贊助」
 *   - <use> 經過一串巢狀 <svg><use> 後，最後指到 <text>贊助</text>
 *   一般貼文的時間（「3分鐘」）也是同一套結構，所以只能比對「文字內容」，不能只看結構。
 *
 * 隱藏方式：只在 DOM 上加屬性，再用 CSS 隱藏；不插入、不刪除 React 管理的節點。
 *
 * 這個檔案沒有在頂層呼叫 chrome.*，可以直接貼到 DevTools Console 做測試（dry run）。
 */
(() => {
  'use strict';

  // 重複注入時（例如貼到 Console 測試）先停掉舊的那份
  if (window.__fbhs && typeof window.__fbhs.stop === 'function') window.__fbhs.stop();

  const VERSION = '0.2.0';

  // ---- 字串表：只放實際在頁面上觀察過的字串（zh-TW）。其他語系未測試。 ----
  const SPONSORED_WORDS = new Set(['贊助']);
  // 每則貼文右上角「⋯」按鈕的 aria-label，例如「對台灣西卡的這則貼文採取的動作」
  const POST_MENU_RE = /^對(.+)的這則貼文採取的動作$/;

  const ATTR_HIT = 'data-fbhs-hit';     // 偵測到的「贊助」標籤
  const ATTR_ROOT = 'data-fbhs-root';   // 被隱藏的整則貼文容器
  const ATTR_MODE = 'data-fbhs-mode';   // 放在 <html> 上：hide | collapse；沒有 = 關閉
  const ATTR_RAIL = 'data-fbhs-rail';   // 被隱藏的右欄「贊助」區
  const ATTR_RAIL_ON = 'data-fbhs-rail-on'; // 放在 <html> 上：有 = 隱藏右欄贊助
  const STYLE_ID = 'fbhs-style';

  // 遇到這些 role 就停止往上找，避免誤藏整欄
  const STOP_ROLES = new Set(['main', 'complementary', 'banner', 'navigation', 'dialog', 'contentinfo']);
  // 這些區域裡的「贊助」不處理（右欄廣告、彈出視窗等）
  const SKIP_AREA_SEL = '[role="complementary"], [role="banner"], [role="navigation"], [role="dialog"]';
  // 「贊助」標籤跟自己那則貼文的「⋯」按鈕應該在同一列（垂直距離上限，px）
  const HEADER_ROW_TOLERANCE = 80;

  const ZERO_WIDTH = /[\s\u00ad\u200b-\u200f\u2060-\u2064\ufeff]/g;
  const norm = (s) => (s || '').replace(ZERO_WIDTH, '');
  const isSponsoredText = (s) => SPONSORED_WORDS.has(norm(s));

  const CSS = `
html[${ATTR_MODE}="hide"] [${ATTR_ROOT}] { display: none !important; }
html[${ATTR_MODE}="collapse"] [${ATTR_ROOT}] {
  max-height: 36px !important; overflow: hidden !important; position: relative !important;
}
html[${ATTR_MODE}="collapse"] [${ATTR_ROOT}]::after {
  content: "已隱藏一則贊助貼文";
  position: absolute; inset: 0; z-index: 5;
  display: flex; align-items: center; padding: 0 16px;
  background: var(--surface-background, #fff);
  color: var(--secondary-text, #65676b);
  font-size: 13px; border-radius: 8px;
}
html[${ATTR_MODE}][${ATTR_RAIL_ON}] [${ATTR_RAIL}] { display: none !important; }`;

  // ---------------------------------------------------------------------------
  // <use> 連鎖解析：#SvgWml1046 → #SvgWml1047 → … → <text>贊助</text>
  // ---------------------------------------------------------------------------
  const useCache = new Map();
  const useRef = (u) => (u.getAttribute('href') || u.getAttribute('xlink:href') || '').replace(/^#/, '');

  function resolveUseText(use) {
    const start = useRef(use);
    if (!start) return '';
    if (useCache.has(start)) return useCache.get(start);
    let id = start;
    for (let i = 0; i < 40 && id; i++) {
      const el = document.getElementById(id);
      if (!el) return ''; // 目標還沒出現，下次再試，不快取
      if (el.tagName.toLowerCase() === 'text') return cacheUse(start, el.textContent);
      const t = el.querySelector('text');
      if (t) return cacheUse(start, t.textContent);
      const u = el.querySelector('use');
      if (!u) return cacheUse(start, ''); // 一般圖示（只有 path），快取成空字串
      id = useRef(u);
    }
    return '';
  }

  function cacheUse(id, text) {
    if (useCache.size > 5000) useCache.clear();
    // 文字還是空的 <text> 可能之後才會填入，不快取
    if (text) useCache.set(id, text);
    return text;
  }

  // ---------------------------------------------------------------------------
  // 找出所有「贊助」標籤
  // ---------------------------------------------------------------------------
  function findHits() {
    const hits = new Set();

    for (const el of document.querySelectorAll('[aria-labelledby]')) {
      const text = el.getAttribute('aria-labelledby').split(/\s+/)
        .map((id) => { const t = id && document.getElementById(id); return t ? t.textContent : ''; })
        .join('');
      if (isSponsoredText(text)) hits.add(el);
    }

    // 備援：aria-labelledby 指向的標籤還沒出現時（Facebook 有時晚一點才補上），
    // 改看 SVG <use> 最後畫出來的字。
    // 注意：不能用 closest('[aria-labelledby]')，那會往上抓到整則貼文的外層 div。
    for (const use of document.querySelectorAll('a[role="link"] svg use')) {
      if (isSponsoredText(resolveUseText(use))) {
        hits.add(use.closest('a[role="link"]') || use.closest('svg'));
      }
    }

    return [...hits].filter((h) => h && !h.closest(SKIP_AREA_SEL));
  }

  // ---------------------------------------------------------------------------
  // 從標籤往上找「整則貼文」的容器。失敗就不隱藏（fail closed），下次 DOM 變動再試。
  //   1. 首選：動態裡每則貼文都有 [aria-posinset]（不分語系）。
  //      從它往上找，取「只包含這一個 aria-posinset」的最大祖先，也就是清單裡的那一項。
  //   2. 備援：只包含一個「⋯」按鈕（就是自己的）的最大祖先，
  //      並確認「⋯」跟「贊助」在同一列。
  // ---------------------------------------------------------------------------
  function getPostMenus() {
    return [...document.querySelectorAll('[aria-label]')]
      .filter((el) => POST_MENU_RE.test(el.getAttribute('aria-label')));
  }

  function findRoot(hit, menus) {
    const existing = hit.closest(`[${ATTR_ROOT}]`);
    if (existing) return { root: existing };

    const item = hit.closest('[aria-posinset]');
    if (item) {
      const r = rootFromFeedItem(item);
      if (r) return { root: r, menu: menus.find((m) => r.contains(m)) };
    }
    return rootFromMenu(hit, menus);
  }

  function rootFromFeedItem(item) {
    let node = item;
    while (node.parentElement && node.parentElement !== document.body && node.parentElement !== document.documentElement) {
      const p = node.parentElement;
      if (STOP_ROLES.has(p.getAttribute('role'))) return null;
      // p 裡有「不屬於這則貼文」的 aria-posinset → p 是整個清單，node 就是這一項
      for (const other of p.querySelectorAll('[aria-posinset]')) if (!node.contains(other)) return node;
      node = p;
    }
    return null; // 往上沒碰到其他貼文，範圍不確定
  }

  function rootFromMenu(hit, menus) {
    let node = hit;
    let candidate = null;
    let ownMenu = null;
    let bounded = false;

    while (node.parentElement && node.parentElement !== document.body && node.parentElement !== document.documentElement) {
      const p = node.parentElement;
      const role = p.getAttribute('role');
      if (role === 'feed') { bounded = true; break; } // 舊版版面：feed 的子元素就是貼文
      if (STOP_ROLES.has(role)) break;

      const inside = menus.filter((m) => p.contains(m));
      if (inside.length >= 2) { bounded = true; break; }
      if (inside.length === 1) { candidate = p; ownMenu = inside[0]; }
      node = p;
    }

    if (!candidate) return { fail: 'no-menu' };       // 找不到自己的「⋯」按鈕
    if (!bounded) return { fail: 'no-boundary' };     // 往上沒碰到其他貼文，範圍不確定

    // 確認這個「⋯」是自己的（跟「贊助」在同一列），不是隔壁貼文的
    const hr = hit.getBoundingClientRect();
    const mr = ownMenu.getBoundingClientRect();
    if (!hr.height || !mr.height) return { fail: 'not-rendered' };
    const dy = Math.abs((hr.top + hr.bottom) / 2 - (mr.top + mr.bottom) / 2);
    if (dy > HEADER_ROW_TOLERANCE) return { fail: 'menu-too-far' };

    return { root: candidate, menu: ownMenu };
  }

  // ---------------------------------------------------------------------------
  // 掃描
  // ---------------------------------------------------------------------------
  const stats = { version: VERSION, scans: 0, hiddenTotal: 0, advertisers: [], lastFail: {} };
  const seenRoots = new WeakSet();

  // ---------------------------------------------------------------------------
  // 右欄「贊助」區
  //   結構：[role="complementary"] … <section> … <h3>贊助​</h3>（一般文字，不是 SVG）
  //   只藏標題所在的那個 <section>，而且那個 section 裡只能有這一個標題；
  //   右欄可能還有「聯絡人」「生日」等區塊，不能往上藏整欄。
  // ---------------------------------------------------------------------------
  const HEADING_SEL = 'h2, h3, [role="heading"]';

  function findRailSections() {
    const out = new Set();
    for (const comp of document.querySelectorAll('[role="complementary"]')) {
      for (const h of comp.querySelectorAll(HEADING_SEL)) {
        if (!isSponsoredText(h.textContent)) continue;
        const sec = h.closest('section');
        if (!sec || !comp.contains(sec)) continue;
        if (sec.querySelectorAll(HEADING_SEL).length !== 1) continue; // 包到別的區塊，不動
        out.add(sec);
      }
    }
    return out;
  }

  function scanRail() {
    const secs = findRailSections();
    for (const el of document.querySelectorAll(`[${ATTR_RAIL}]`)) if (!secs.has(el)) el.removeAttribute(ATTR_RAIL);
    for (const el of secs) if (!el.hasAttribute(ATTR_RAIL)) el.setAttribute(ATTR_RAIL, '');
    stats.railSections = secs.size;
  }

  function scan() {
    scanRail();
    stats.scans++;
    const hits = findHits();
    const menus = getPostMenus();
    const roots = new Set();
    const fails = {};

    for (const hit of hits) {
      const r = findRoot(hit, menus);
      if (r.root) {
        roots.add(r.root);
        if (!r.root.hasAttribute(ATTR_ROOT)) r.root.setAttribute(ATTR_ROOT, '');
        if (!seenRoots.has(r.root)) {
          seenRoots.add(r.root);
          stats.hiddenTotal++;
          const m = r.menu && r.menu.getAttribute('aria-label').match(POST_MENU_RE);
          if (m) {
            stats.advertisers.unshift(m[1]);
            stats.advertisers.length = Math.min(stats.advertisers.length, 20);
          }
        }
      } else {
        fails[r.fail] = (fails[r.fail] || 0) + 1;
      }
    }

    // 清掉已經不成立的標記（動態會回收、替換節點）
    const hitSet = new Set(hits);
    for (const el of document.querySelectorAll(`[${ATTR_HIT}]`)) if (!hitSet.has(el)) el.removeAttribute(ATTR_HIT);
    for (const el of hits) if (!el.hasAttribute(ATTR_HIT)) el.setAttribute(ATTR_HIT, '');
    for (const el of document.querySelectorAll(`[${ATTR_ROOT}]`)) if (!roots.has(el)) el.removeAttribute(ATTR_ROOT);

    stats.lastFail = fails;
    stats.currentHits = hits.length;
    stats.currentRoots = roots.size;
    return stats;
  }

  // ---------------------------------------------------------------------------
  // 設定（啟用 / 模式）
  // ---------------------------------------------------------------------------
  const DEFAULTS = { enabled: true, mode: 'hide', hideRightRail: true };

  function applySettings(s) {
    const html = document.documentElement;
    const mode = s.enabled ? (s.mode === 'collapse' ? 'collapse' : 'hide') : null;
    if (mode) html.setAttribute(ATTR_MODE, mode);
    else html.removeAttribute(ATTR_MODE);
    if (s.hideRightRail !== false) html.setAttribute(ATTR_RAIL_ON, '');
    else html.removeAttribute(ATTR_RAIL_ON);
  }

  function ensureStyle() {
    if (document.getElementById(STYLE_ID)) return;
    const st = document.createElement('style');
    st.id = STYLE_ID;
    st.textContent = CSS;
    (document.head || document.documentElement).appendChild(st);
  }

  // ---------------------------------------------------------------------------
  // 啟動
  // ---------------------------------------------------------------------------
  ensureStyle();

  let timer = null;
  const schedule = () => {
    if (timer) return;
    timer = setTimeout(() => { timer = null; scan(); }, 250);
  };
  const observer = new MutationObserver(schedule);
  observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  const interval = setInterval(scan, 3000);

  const ext = typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id && chrome.storage;
  let onStorage = null;
  let onMessage = null;

  if (ext) {
    chrome.storage.sync.get(DEFAULTS, applySettings);
    onStorage = (changes, area) => {
      if (area !== 'sync') return;
      chrome.storage.sync.get(DEFAULTS, applySettings);
    };
    chrome.storage.onChanged.addListener(onStorage);
    onMessage = (msg, _sender, sendResponse) => {
      if (msg && msg.type === 'fbhs:stats') sendResponse(scan());
    };
    chrome.runtime.onMessage.addListener(onMessage);
  } else {
    applySettings(DEFAULTS); // Console dry run：用預設值
  }

  scan();

  window.__fbhs = {
    version: VERSION,
    stats,
    scan,
    findHits,
    findRailSections,
    // 例：__fbhs.setMode('collapse')、__fbhs.setMode(null)、__fbhs.setMode('hide', false)
    setMode: (mode, hideRightRail = true) => applySettings({ enabled: !!mode, mode, hideRightRail }),
    stop() {
      observer.disconnect();
      clearInterval(interval);
      if (timer) clearTimeout(timer);
      if (ext) {
        chrome.storage.onChanged.removeListener(onStorage);
        chrome.runtime.onMessage.removeListener(onMessage);
      }
      document.documentElement.removeAttribute(ATTR_MODE);
      document.documentElement.removeAttribute(ATTR_RAIL_ON);
      for (const el of document.querySelectorAll(`[${ATTR_ROOT}],[${ATTR_HIT}],[${ATTR_RAIL}]`)) {
        el.removeAttribute(ATTR_ROOT);
        el.removeAttribute(ATTR_HIT);
        el.removeAttribute(ATTR_RAIL);
      }
      const st = document.getElementById(STYLE_ID);
      if (st) st.remove();
      delete window.__fbhs;
    },
  };
})();
