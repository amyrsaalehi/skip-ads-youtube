/*
 * Behavioural harness for content.js.
 *
 * content.js is an IIFE with no exports, so this runs the real file inside a vm
 * sandbox with a hand-built DOM stub and drives its timer callback directly.
 * No third-party dependencies.
 *
 * Run: node tests/run.js
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'content.js'), 'utf8');

function classList(names) {
  const set = new Set(names);
  return {
    contains: (n) => set.has(n),
    add: (n) => set.add(n),
    remove: (n) => set.delete(n),
    toggle: (n, force) => {
      const on = force === undefined ? !set.has(n) : !!force;
      if (on) set.add(n);
      else set.delete(n);
      return on;
    },
  };
}

function el({ tag = 'div', cls = [], rects = true, disabled = false } = {}) {
  return {
    tagName: tag.toUpperCase(),
    disabled,
    clicks: 0,
    textContent: '',
    attrs: {},
    classList: classList(cls),
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null;
    },
    getClientRects: () => (rects ? [{ width: 1, height: 1 }] : []),
    click() {
      this.clicks += 1;
    },
    querySelector: () => null,
    querySelectorAll: () => [],
  };
}

function makeWorld(initial = {}) {
  const state = {
    enabled: true,
    skipSkippable: true,
    fastForward: true,
    muteAds: true,
    hideFeedAds: true,
    networkBlock: true,
    strictBlock: false,
    ...initial,
  };

  const player = el();
  const video = el({ tag: 'video' });
  video.muted = false;
  video.playbackRate = 1;
  video.currentTime = 0;
  video.duration = NaN;
  // Buffered ranges: empty by default, so seeking is only allowed once a test
  // says the tail is available.
  video.buffered = { length: 0, start: () => 0, end: () => 0 };

  // Ad-only container that may hold a static end-card panel, plus the panel's
  // unclassed skip button. Hidden until a test shows it: a real page does not
  // have a visible ad module while ordinary content plays.
  const adModule = el({ cls: ['ytp-ad-module'] });
  const staticSkip = el({ tag: 'button' });
  staticSkip.textContent = 'Skip';
  adModule.querySelectorAll = () => [staticSkip];
  let panelVisible = false;
  adModule.getClientRects = () => (panelVisible ? [{ width: 1, height: 1 }] : []);

  const skipButton = el({ tag: 'button' });
  const overlayClose = el({ tag: 'button' });

  const qsa = {
    '.ytp-skip-ad-button': [skipButton],
    '.ytp-ad-skip-button': [],
    '.ytp-ad-skip-button-modern': [],
    '.ytp-ad-skip-button-container button': [],
    '.ytp-skip-ad-button__container button': [],
    'button.ytp-ad-skip-button': [],
    '.ytp-ad-overlay-close-button': [overlayClose],
    '.ytp-ad-overlay-close-container': [],
    '.ytp-ad-overlay-close-button-icon': [],
    '.ytp-ad-overlay-slot button[aria-label]': [],
    // Ad scopes used by label matching.
    '.ytp-ad-module': [adModule],
    '.ytp-ad-player-overlay': [],
    '.ytp-ad-skip-button-slot': [],
    '.ytp-ad-skip-button-container': [],
    '.ytp-ad-overlay-container': [],
  };
  player.querySelector = (sel) => (sel === 'video.html5-main-video' ? video : null);

  const timers = [];
  const rafs = [];
  const listeners = {};
  const clock = { now: 1_700_000_000_000 };

  const document = {
    documentElement: el(),
    getElementById: (id) => (id === 'movie_player' ? player : null),
    querySelector: (sel) => {
      if (sel === '.html5-video-player') return player;
      if (sel === 'video.html5-main-video' || sel === 'video') return video;
      return null;
    },
    querySelectorAll: (sel) => qsa[sel] || [],
    addEventListener: (type, fn) => {
      (listeners[type] = listeners[type] || []).push(fn);
    },
  };

  const chrome = {
    runtime: { lastError: undefined },
    storage: {
      sync: { get: (defaults, cb) => cb({ ...defaults, ...state }), set: () => {} },
      onChanged: { addListener: () => {} },
    },
  };

  const sandbox = {
    window: {},
    document,
    chrome,
    console,
    queueMicrotask,
    setTimeout,
    clearInterval: () => {},
    // content.js only ever calls Date.now(); a controllable clock makes the
    // 2.5 s fallback testable without waiting.
    Date: { now: () => clock.now },
    getComputedStyle: (node) => ({
      visibility: node.visibility || 'visible',
      display: 'block',
      opacity: '1',
    }),
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    requestAnimationFrame: (cb) => rafs.push(cb),
    setInterval: (fn) => timers.push(fn),
  };
  sandbox.globalThis = sandbox;

  vm.createContext(sandbox);
  vm.runInContext(SRC, sandbox, { filename: 'content.js' });

  const fire = (type, target) => {
    for (const fn of listeners[type] || []) fn({ target });
  };

  return {
    player,
    video,
    skipButton,
    overlayClose,
    listeners,
    fire,
    tick: () => timers[0](),
    /** Advance the sandbox clock, for the 2.5 s fallback path. */
    advance: (ms) => {
      clock.now += ms;
    },
    /** Show or hide the static ad end-card panel. */
    showStaticPanel: (visible = true) => {
      panelVisible = visible;
    },
    staticSkip,
    startAd(duration = 10) {
      player.classList.add('ad-showing');
      video.duration = duration;
      video.currentTime = 2;
      video.muted = false;
      video.playbackRate = 1;
    },
    endAd() {
      player.classList.remove('ad-showing');
    },
  };
}

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

// ---------------------------------------------------------------- cases

test('clicks the skip button when a skippable ad is showing', () => {
  const w = makeWorld();
  w.startAd(15);
  w.tick();
  assert.strictEqual(w.skipButton.clicks, 1);
});

test('mutes, speeds up and seeks when the ad tail is buffered', () => {
  const w = makeWorld();
  w.skipButton.getClientRects = () => []; // nothing to click
  w.startAd(12);
  w.video.buffered = { length: 1, start: () => 0, end: () => 12 };
  w.tick();
  assert.strictEqual(w.video.muted, true, 'muted');
  assert.strictEqual(w.video.playbackRate, 16, 'rate 16');
  assert.strictEqual(w.video.currentTime, 12, 'seeked to duration');
});

test('speeds up but does not seek an unbuffered ad (no spinner stall)', () => {
  const w = makeWorld();
  w.skipButton.getClientRects = () => [];
  w.startAd(20);
  w.tick();
  assert.strictEqual(w.video.playbackRate, 16, 'rate 16');
  assert.strictEqual(w.video.currentTime, 2, 'no seek: tail not buffered');
});

test('forces a seek after 2.5 s if the rate change was refused', () => {
  const w = makeWorld();
  w.skipButton.getClientRects = () => [];
  w.startAd(20);
  // Simulate a player that pins playbackRate.
  Object.defineProperty(w.video, 'playbackRate', {
    get: () => 1,
    set: () => {},
    configurable: true,
  });
  w.tick(); // ad starts, clock starts
  w.advance(3000);
  w.tick();
  assert.strictEqual(w.video.currentTime, 20, 'desperate seek happens');
});

test('closes overlay ads', () => {
  const w = makeWorld();
  w.skipButton.getClientRects = () => [];
  w.startAd(8);
  w.tick();
  assert.strictEqual(w.overlayClose.clicks, 1);
});

test('restores mute and rate when the ad ends', () => {
  const w = makeWorld();
  w.skipButton.getClientRects = () => [];
  w.startAd(10);
  w.tick();
  w.endAd();
  w.tick();
  assert.strictEqual(w.video.muted, false, 'unmuted');
  assert.strictEqual(w.video.playbackRate, 1, 'rate restored');
});

test('does not fight a user who unmutes during the ad', async () => {
  const w = makeWorld();
  w.skipButton.getClientRects = () => [];
  w.startAd(10);
  w.tick();
  assert.strictEqual(w.video.muted, true);

  await Promise.resolve(); // let the applyingMute guard clear

  w.video.muted = false; // user hits the mute button
  w.fire('volumechange', w.video);

  w.tick(); // must not re-mute
  assert.strictEqual(w.video.muted, false, 'stayed unmuted after tick');
});

test('does nothing when disabled', () => {
  const w = makeWorld({ enabled: false });
  w.startAd(10);
  w.tick();
  assert.strictEqual(w.skipButton.clicks, 0, 'no click');
  assert.strictEqual(w.video.muted, false, 'no mute');
  assert.strictEqual(w.video.currentTime, 2, 'no seek');
});

test('ignores a normal (non-ad) video', () => {
  const w = makeWorld();
  w.video.duration = 600;
  w.video.currentTime = 30;
  w.tick();
  assert.strictEqual(w.skipButton.clicks, 0);
  assert.strictEqual(w.video.muted, false);
  assert.strictEqual(w.video.currentTime, 30);
});

test('leaves a pre-muted video muted after the ad', () => {
  const w = makeWorld();
  w.skipButton.getClientRects = () => [];
  w.video.muted = true; // user had sound off before the ad
  w.startAd(10);
  w.video.muted = true;
  w.tick();
  w.endAd();
  w.tick();
  assert.strictEqual(w.video.muted, true, 'stays muted');
});

test('does not seek a live stream (infinite duration)', () => {
  const w = makeWorld();
  w.skipButton.getClientRects = () => [];
  w.startAd(10);
  w.video.duration = Infinity;
  w.tick();
  assert.strictEqual(w.video.currentTime, 2, 'no seek');
});

test('clicks a skip button that is mounted but not yet painted', () => {
  const w = makeWorld();
  w.skipButton.getClientRects = () => []; // in DOM, zero layout box
  w.startAd(15);
  w.tick();
  assert.strictEqual(w.skipButton.clicks, 1, 'clicked while unpainted');
});

test('clicks the unclassed Skip button on a static ad end-card', () => {
  const w = makeWorld();
  w.skipButton.getClientRects = () => [];
  w.showStaticPanel(true);
  w.tick();
  assert.strictEqual(w.staticSkip.clicks, 1, 'label-matched skip clicked');
  assert.strictEqual(w.video.muted, true, 'treated as an ad, so muted');
});

test('ignores a skip control outside an ad container', () => {
  const w = makeWorld();
  w.skipButton.getClientRects = () => [];
  const stray = el({ tag: 'button' });
  stray.textContent = 'Skip';
  // Not registered in any ad scope, so the label matcher must never see it.
  w.tick();
  assert.strictEqual(stray.clicks, 0);
  assert.strictEqual(w.staticSkip.clicks, 0, 'hidden panel not clicked');
});

test('does not treat a disabled Skip control as an ad', () => {
  const w = makeWorld();
  w.skipButton.getClientRects = () => [];
  w.staticSkip.disabled = true; // present, visible, but unusable
  w.showStaticPanel(true);
  w.tick();
  assert.strictEqual(w.staticSkip.clicks, 0, 'disabled control not clicked');
  assert.strictEqual(w.video.muted, false, 'content must not be muted');
});

test('does not treat aria-disabled Skip control as an ad', () => {
  const w = makeWorld();
  w.skipButton.getClientRects = () => [];
  w.staticSkip.attrs['aria-disabled'] = 'true';
  w.showStaticPanel(true);
  w.tick();
  assert.strictEqual(w.staticSkip.clicks, 0, 'aria-disabled control not clicked');
  assert.strictEqual(w.video.muted, false, 'content must not be muted');
});

test('throttles repeat seeks to twice a second', () => {
  const w = makeWorld();
  w.skipButton.getClientRects = () => [];
  w.startAd(10);
  w.video.buffered = { length: 1, start: () => 0, end: () => 10 };
  w.tick();
  assert.strictEqual(w.video.currentTime, 10);
  w.video.currentTime = 3; // player rewound it
  w.tick();
  assert.strictEqual(w.video.currentTime, 3, 'second immediate seek skipped');
});

// ---------------------------------------------------------------- runner

(async () => {
  let failed = 0;
  console.log('content.js behaviour\n');
  for (const [name, fn] of tests) {
    try {
      await fn();
      console.log(`  ok    ${name}`);
    } catch (err) {
      failed += 1;
      console.error(`  FAIL  ${name}\n        ${err.message}`);
    }
  }
  console.log(`\n${tests.length - failed}/${tests.length} passed`);
  if (failed) process.exitCode = 1;
})();
