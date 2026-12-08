/*
 * YouTube Ad Skipper — content script
 *
 * Strategy, in priority order, on every animation frame (coalesced) and every
 * 400 ms as a safety net:
 *   1. Click the "Skip Ad" button the moment it is rendered and visible.
 *   2. Close image/banner overlay ads.
 *   3. If the ad cannot be skipped, mute it, raise playbackRate and seek to the
 *      end. Original mute/rate state is restored when the ad ends.
 *
 * Runs in the ISOLATED world on purpose: it only needs the DOM, and a page
 * script cannot tamper with it.
 */
(() => {
  'use strict';

  if (window.__ytAdSkipperLoaded) return;
  window.__ytAdSkipperLoaded = true;

  // ---------------------------------------------------------------- settings

  const DEFAULTS = {
    enabled: true,
    skipSkippable: true,
    fastForward: true,
    muteAds: true,
    hideFeedAds: true,
  };

  const cfg = { ...DEFAULTS };

  // ---------------------------------------------------------------- selectors

  // The player is rebuilt between videos, and YouTube rotates class names, so
  // every known variant is kept. Order matters: most specific first.
  const SKIP_SELECTORS = [
    '.ytp-skip-ad-button',
    '.ytp-ad-skip-button',
    '.ytp-ad-skip-button-modern',
    '.ytp-ad-skip-button-container button',
    '.ytp-skip-ad-button__container button',
    'button.ytp-ad-skip-button',
  ];

  const CLOSE_SELECTORS = [
    '.ytp-ad-overlay-close-button',
    '.ytp-ad-overlay-close-container',
    '.ytp-ad-overlay-close-button-icon',
    '.ytp-ad-overlay-slot button[aria-label]',
  ];

  const MAX_RATE = 16;

  // Containers that only ever exist during an ad. A "Skip" control is only
  // trusted inside one of these, so a future content button can never be
  // clicked by mistake.
  const AD_SCOPES = [
    '.ytp-ad-module',
    '.ytp-ad-player-overlay',
    '.ytp-ad-skip-button-slot',
    '.ytp-ad-skip-button-container',
    '.ytp-ad-overlay-container',
  ];

  const SKIP_LABEL = /^\s*skip(?:\s+(?:ad|ads|advertisement|the\s+ad))?\s*$/i;

  // ---------------------------------------------------------------- state

  let adActive = false;
  let savedRate = 1;
  let savedMuted = false;
  let muteApplied = false;
  let rateApplied = false;
  let lastActionAt = 0;
  let adStartedAt = 0;

  // Set when the user unmutes an ad by hand: from then on we stop re-muting it,
  // otherwise we would fight the user every tick.
  let userUnmuted = false;
  let applyingMute = false;

  // ---------------------------------------------------------------- helpers

  const player = () =>
    document.getElementById('movie_player') ||
    document.querySelector('.html5-video-player');

  const video = () => {
    const p = player();
    return (
      (p && p.querySelector('video.html5-main-video')) ||
      document.querySelector('video.html5-main-video') ||
      document.querySelector('video')
    );
  };

  const isVisible = (el) => {
    if (!el) return false;
    if (el.disabled) return false;
    if (el.getClientRects().length === 0) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== 'hidden' && cs.display !== 'none' && cs.opacity !== '0';
  };

  // Static ad panels (logo + countdown + Skip) do not always use the known
  // class names, and sometimes keep rendering after the player has dropped
  // ad-showing. Match the accessible label instead, but only inside an ad-only
  // container.
  const clickByLabel = () => {
    for (const scopeSel of AD_SCOPES) {
      for (const scope of document.querySelectorAll(scopeSel)) {
        // A hidden container means no ad panel is on screen; its buttons are
        // leftovers from a previous ad.
        if (!isVisible(scope)) continue;
        const candidates = scope.querySelectorAll('button, [role="button"], [role="link"]');
        for (const el of candidates) {
          const label = `${el.getAttribute('aria-label') || ''} ${el.textContent || ''}`.trim();
          if (!SKIP_LABEL.test(label)) continue;
          if (!isVisible(el) || !isEnabledControl(el)) continue;
          try {
            el.click();
            return true;
          } catch {
            /* detached node */
          }
        }
      }
    }
    return false;
  };

  // Clicking a skip control that exists but has not painted yet is safe: an ad
  // skip button is inert until it is enabled, and only an ad renders one. This
  // removes the race between "button mounted" and "button has a layout box".
  const clickFirst = (selectors, { allowHidden = false } = {}) => {
    let unpainted = null;
    for (const sel of selectors) {
      const nodes = document.querySelectorAll(sel);
      for (const el of nodes) {
        if (el.disabled) continue;
        if (isVisible(el)) {
          try {
            el.click();
            return true;
          } catch {
            /* detached node — try the next candidate */
          }
        } else if (allowHidden && !unpainted) {
          unpainted = el;
        }
      }
    }
    if (unpainted) {
      try {
        unpainted.click();
        return true;
      } catch {
        /* ignore */
      }
    }
    return false;
  };

  // ---------------------------------------------------------------- detection

  function adPlaying() {
    const p = player();
    if (!p) return false;

    // Authoritative: the player toggles these while an ad is in the stream.
    if (p.classList.contains('ad-showing') || p.classList.contains('ad-interrupting')) {
      return true;
    }

    // Fallback for builds where the class lags behind the overlay.
    if (
      isVisible(p.querySelector('.ytp-ad-player-overlay .ytp-ad-badge')) ||
      isVisible(p.querySelector('.ytp-ad-preview-container')) ||
      isVisible(p.querySelector('.ytp-ad-skip-button-slot'))
    ) {
      return true;
    }

    // Last resort: a rendered "Skip" control inside an ad-only container means
    // an ad is waiting on a click, even if no class says so. Without this the
    // static end-card panel is never touched, because with no ad class the
    // driver would otherwise consider the ad over and stop.
    return skipControlPresent();
  }

  // A control that is present but disabled cannot be used, and must not be
  // mistaken for an ad that is waiting on a click: YouTube keeps a disabled
  // skip button around outside ads, and treating that as "ad playing" would
  // mute ordinary content.
  const isEnabledControl = (el) =>
    !!el && !el.disabled && el.getAttribute('aria-disabled') !== 'true';

  function skipControlPresent() {
    for (const scopeSel of AD_SCOPES) {
      for (const scope of document.querySelectorAll(scopeSel)) {
        if (!isVisible(scope)) continue;
        const candidates = scope.querySelectorAll('button, [role="button"], [role="link"]');
        for (const el of candidates) {
          const label = `${el.getAttribute('aria-label') || ''} ${el.textContent || ''}`.trim();
          if (SKIP_LABEL.test(label) && isVisible(el) && isEnabledControl(el)) return true;
        }
      }
    }
    return false;
  }

  // ---------------------------------------------------------------- actions

  function applyMute() {
    if (!cfg.muteAds || userUnmuted) return;
    const v = video();
    if (!v || v.muted) return;
    try {
      applyingMute = true;
      v.muted = true;
      muteApplied = true;
      // The volumechange event fires synchronously in Chrome; clear the guard
      // right after so a later user unmute is still recognised.
      queueMicrotask(() => {
        applyingMute = false;
      });
    } catch {
      applyingMute = false;
    }
  }

  // A volumechange that we did not cause, while an ad is playing, means the
  // user took over the audio. Respect it.
  function watchUserAudio() {
    document.addEventListener(
      'volumechange',
      (e) => {
        const t = e.target;
        if (!t || t.tagName !== 'VIDEO') return;
        if (applyingMute) return;
        if (adActive && t.muted === false) userUnmuted = true;
      },
      true
    );
  }

  function tailBuffered(v, d) {
    try {
      const b = v.buffered;
      for (let i = 0; i < b.length; i += 1) {
        if (b.end(i) >= d - 0.5) return true;
      }
    } catch {
      /* ignore */
    }
    return false;
  }

  function fastForward() {
    const v = video();
    if (!v) return;

    const d = v.duration;
    if (!Number.isFinite(d) || d <= 0) return; // live / still loading

    // Speed first. Changing playbackRate costs no network round trip: a 20 s ad
    // is over in ~1.2 s and the player never fetches the tail of the file.
    if (v.playbackRate < MAX_RATE) {
      try {
        v.playbackRate = MAX_RATE;
        rateApplied = true;
      } catch {
        /* ignore */
      }
    }

    const now = Date.now();
    if (now - lastActionAt < 500) return; // throttled
    if (v.currentTime >= d - 0.5) return; // already at the end

    // Seek only when the tail is already buffered. Seeking a byte range the
    // player does not have is what makes it stall for seconds on a spinner.
    // If the player refuses the rate change, fall back to seeking after 2.5 s
    // so an ad can still never outlive its own duration.
    const desperate = now - adStartedAt > 2500;
    if (!tailBuffered(v, d) && !desperate) return;

    lastActionAt = now;
    try {
      v.currentTime = d;
    } catch {
      /* ignore */
    }
  }

  function act() {
    // Re-assert mute every tick: ads force their own audio back on.
    applyMute();

    if (cfg.skipSkippable) {
      // Only a painted button here: the unpainted fallback is reserved for a
      // confirmed ad, so an inert button cannot be clicked on a content page.
      if (!clickFirst(SKIP_SELECTORS) && !clickByLabel()) clickFirst(SKIP_SELECTORS, { allowHidden: true });
    }

    clickFirst(CLOSE_SELECTORS); // overlay ads

    if (cfg.fastForward) fastForward();
  }

  function beginAd() {
    adActive = true;
    lastActionAt = 0;
    adStartedAt = Date.now();
    userUnmuted = false;

    const v = video();
    savedRate = v ? v.playbackRate : 1;
    savedMuted = v ? v.muted : false;
    muteApplied = false;
    rateApplied = false;

    applyMute();
  }

  function endAd() {
    adActive = false;

    const v = video();
    if (v) {
      // Only undo what we did, and only if the user has not changed it since.
      if (muteApplied && v.muted) {
        try {
          v.muted = savedMuted;
        } catch {
          /* ignore */
        }
      }
      if (rateApplied && v.playbackRate > 2) {
        try {
          v.playbackRate = savedRate;
        } catch {
          /* ignore */
        }
      }
    }

    muteApplied = false;
    rateApplied = false;
    userUnmuted = false;
  }

  // ---------------------------------------------------------------- driver

  function tick() {
    let playing;
    try {
      playing = adPlaying();
    } catch {
      return;
    }

    if (!cfg.enabled) {
      if (adActive) endAd();
      return;
    }

    if (playing) {
      // Begin and act in the same pass: waiting one tick for the next pass
      // would add up to 400 ms of ad time on every video.
      if (!adActive) beginAd();
      act();
    } else if (adActive) {
      endAd();
    }
  }

  let queued = false;
  function schedule() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      tick();
    });
  }

  function applyFeedFilter() {
    try {
      document.documentElement.classList.toggle(
        'ytad-hide-feed',
        cfg.enabled && cfg.hideFeedAds
      );
    } catch {
      /* documentElement not ready yet */
    }
  }

  // ---------------------------------------------------------------- storage

  function readSettings() {
    try {
      chrome.storage.sync.get(DEFAULTS, (stored) => {
        if (chrome.runtime.lastError) return;
        Object.assign(cfg, stored);
        applyFeedFilter();
        schedule();
      });
    } catch {
      /* extension context invalidated (reload/update) — keep defaults */
    }
  }

  function watchSettings() {
    try {
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== 'sync') return;
        for (const key of Object.keys(changes)) {
          if (key in cfg) cfg[key] = changes[key].newValue;
        }
        applyFeedFilter();
        schedule();
      });
    } catch {
      /* ignore */
    }
  }

  // ---------------------------------------------------------------- wiring

  const observer = new MutationObserver(schedule);

  function startObserver() {
    const root = document.documentElement;
    if (!root) return;
    observer.observe(root, {
      subtree: true,
      childList: true,
      attributes: true,
      // 'style' deliberately omitted: the player rewrites style on every frame
      // for the progress bar, and the 400 ms tick below already covers style-only
      // visibility changes.
      attributeFilter: ['class', 'hidden'],
    });
  }

  // The video element fires these several times a second, far more promptly
  // than polling and without cost when nothing is playing.
  function watchMediaEvents() {
    for (const type of ['timeupdate', 'durationchange', 'loadedmetadata', 'play']) {
      document.addEventListener(type, schedule, true);
    }
  }

  function boot() {
    applyFeedFilter();
    readSettings();
    watchSettings();
    watchUserAudio();
    watchMediaEvents();
    startObserver();

    // Safety net only: covers missed mutations and ads in a background tab,
    // where neither rAF nor media events are delivered.
    setInterval(tick, 150);
    schedule();

    // SPA navigation recreates the player; reset state instead of carrying
    // stale mute/rate bookkeeping into the next video.
    document.addEventListener(
      'yt-navigate-finish',
      () => {
        if (adActive) endAd();
        schedule();
      },
      true
    );
    document.addEventListener('yt-page-data-updated', schedule, true);
  }

  if (document.documentElement) boot();
  else document.addEventListener('DOMContentLoaded', boot, { once: true });
})();
