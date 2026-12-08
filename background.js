/*
 * YouTube Ad Skipper — background service worker
 *
 * Owns the declarativeNetRequest rulesets. Only the background context may
 * enable or disable them, and it keeps them in sync with the popup settings.
 *
 * ads_core   — block the ad-serving hosts and endpoints. Safe: no playback
 *              request is touched.
 * ads_strict — additionally block midroll negotiation and the ad markers on
 *              videoplayback. This is the layer that can break playback, so it
 *              only ever runs when the user turns it on explicitly.
 */
'use strict';

const DEFAULTS = {
  networkBlock: true,
  strictBlock: false,
};

async function syncRulesets() {
  let settings;
  try {
    settings = await chrome.storage.sync.get(DEFAULTS);
  } catch {
    settings = { ...DEFAULTS };
  }

  const core = settings.networkBlock !== false;
  const strict = core && settings.strictBlock === true;

  const enableRulesetIds = [];
  const disableRulesetIds = [];

  (core ? enableRulesetIds : disableRulesetIds).push('ads_core');
  (strict ? enableRulesetIds : disableRulesetIds).push('ads_strict');

  try {
    await chrome.declarativeNetRequest.updateEnabledRulesets({
      enableRulesetIds,
      disableRulesetIds,
    });
  } catch (err) {
    // Never let a ruleset failure take the worker down: the DOM skipper in
    // content.js is the fallback layer and works regardless.
    console.warn('[ad-skipper] ruleset sync failed', err);
  }
}

chrome.runtime.onInstalled.addListener(syncRulesets);
chrome.runtime.onStartup.addListener(syncRulesets);

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'sync') return;
  if ('networkBlock' in changes || 'strictBlock' in changes) syncRulesets();
});

syncRulesets();
