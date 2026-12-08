'use strict';

const DEFAULTS = {
  enabled: true,
  skipSkippable: true,
  fastForward: true,
  muteAds: true,
  hideFeedAds: true,
  networkBlock: true,
  strictBlock: false,
};

const inputs = new Map(
  [...document.querySelectorAll('input[data-key]')].map((el) => [el.dataset.key, el])
);

function paint() {
  const master = inputs.get('enabled');
  const network = inputs.get('networkBlock');
  const strictRow = document.getElementById('strict-row');

  document.body.classList.toggle('is-off', master ? !master.checked : false);

  // Strict mode is a stronger version of network blocking; it is meaningless
  // without it, so it is disabled rather than silently ignored.
  if (network && strictRow) {
    strictRow.classList.toggle('is-disabled', !network.checked);
  }
}

function load() {
  chrome.storage.sync.get(DEFAULTS, (stored) => {
    if (chrome.runtime.lastError) return;
    for (const [key, el] of inputs) el.checked = Boolean(stored[key]);
    paint();
  });
}

for (const [key, el] of inputs) {
  el.addEventListener('change', () => {
    chrome.storage.sync.set({ [key]: el.checked });
    paint();
  });
}

load();
