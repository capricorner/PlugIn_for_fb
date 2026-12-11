const DEFAULTS = { enabled: true, mode: 'hide', hideRightRail: true };

const $enabled = document.getElementById('enabled');
const $modes = document.getElementById('modes');
const $rail = document.getElementById('rail');
const $stats = document.getElementById('stats');

function render(s) {
  $enabled.checked = s.enabled;
  $modes.disabled = !s.enabled;
  $rail.checked = s.hideRightRail !== false;
  for (const r of document.querySelectorAll('input[name="mode"]')) r.checked = r.value === s.mode;
}

$rail.addEventListener('change', () => chrome.storage.sync.set({ hideRightRail: $rail.checked }));

chrome.storage.sync.get(DEFAULTS, render);

$enabled.addEventListener('change', () => {
  chrome.storage.sync.set({ enabled: $enabled.checked });
  $modes.disabled = !$enabled.checked;
});

for (const r of document.querySelectorAll('input[name="mode"]')) {
  r.addEventListener('change', () => { if (r.checked) chrome.storage.sync.set({ mode: r.value }); });
}

function showStats(text, list) {
  $stats.textContent = '';
  const p = document.createElement('div');
  p.append(...text);
  $stats.append(p);
  if (list && list.length) {
    const ul = document.createElement('ul');
    ul.id = 'ads';
    for (const name of list) {
      const li = document.createElement('li');
      li.textContent = name;
      ul.append(li);
    }
    $stats.append(ul);
  }
}

chrome.tabs.query({ active: true, currentWindow: true }, ([tab]) => {
  if (!tab) return showStats(['找不到目前的分頁']);
  chrome.tabs.sendMessage(tab.id, { type: 'fbhs:stats' }, (res) => {
    if (chrome.runtime.lastError || !res) {
      showStats(['這個分頁不是 Facebook，或需要重新整理後才會生效。']);
      return;
    }
    const n = document.createElement('strong');
    n.textContent = String(res.hiddenTotal);
    showStats(['這個分頁已隱藏 ', n, ' 則贊助貼文'], res.advertisers);
  });
});
