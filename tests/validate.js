/*
 * Static validation for the v2 network layer.
 *
 * Catches the mistakes that make Chrome refuse to load an extension:
 * bad JSON, duplicate or non-positive rule ids, an unknown action or resource
 * type, and a manifest that points at a ruleset file that is not there.
 *
 * Run: node tests/validate.js
 */
'use strict';

const fs = require('fs');
const path = require('path');
const assert = require('assert');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const json = (f) => JSON.parse(read(f));

const ACTION_TYPES = new Set([
  'block',
  'redirect',
  'allow',
  'upgradeScheme',
  'modifyHeaders',
  'allowAllRequests',
]);

const RESOURCE_TYPES = new Set([
  'main_frame',
  'sub_frame',
  'stylesheet',
  'script',
  'image',
  'font',
  'object',
  'xmlhttprequest',
  'ping',
  'csp_report',
  'media',
  'websocket',
  'webtransport',
  'webbundle',
  'other',
]);

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

// ---------------------------------------------------------------- manifest

test('manifest is valid JSON with the v2 keys', () => {
  const m = json('manifest.json');
  assert.strictEqual(m.manifest_version, 3);
  assert.match(m.version, /^2\./);
  assert.ok(Array.isArray(m.permissions));
  assert.ok(m.permissions.includes('declarativeNetRequest'), 'DNR permission');
  assert.ok(m.permissions.includes('storage'), 'storage permission');
  assert.strictEqual(m.background.service_worker, 'background.js');
});

test('every referenced file exists', () => {
  const m = json('manifest.json');
  const files = [
    m.background.service_worker,
    m.action.default_popup,
    ...m.content_scripts.flatMap((cs) => [...cs.js, ...cs.css]),
    ...Object.values(m.icons),
    ...m.declarative_net_request.rule_resources.map((r) => r.path),
  ];
  const missing = files.filter((f) => !fs.existsSync(path.join(ROOT, f)));
  assert.deepStrictEqual(missing, [], `missing: ${missing.join(', ')}`);
});

test('ruleset ids in the manifest are unique and enabled flags are booleans', () => {
  const m = json('manifest.json');
  const ids = m.declarative_net_request.rule_resources.map((r) => r.id);
  assert.strictEqual(new Set(ids).size, ids.length, 'unique ids');
  for (const r of m.declarative_net_request.rule_resources) {
    assert.strictEqual(typeof r.enabled, 'boolean', `${r.id} enabled is boolean`);
  }
});

// ---------------------------------------------------------------- rulesets

for (const file of ['rules_core.json', 'rules_strict.json']) {
  test(`${file} is a valid DNR ruleset`, () => {
    const rules = json(file);
    assert.ok(Array.isArray(rules), 'array');
    assert.ok(rules.length > 0, 'not empty');

    const seen = new Set();
    for (const rule of rules) {
      assert.ok(Number.isInteger(rule.id) && rule.id >= 1, `id ${rule.id} is a positive int`);
      assert.ok(!seen.has(rule.id), `id ${rule.id} is duplicated`);
      seen.add(rule.id);

      assert.ok(rule.action, `rule ${rule.id} has an action`);
      assert.ok(ACTION_TYPES.has(rule.action.type), `rule ${rule.id} action type`);

      const cond = rule.condition;
      assert.ok(cond && typeof cond === 'object', `rule ${rule.id} has a condition`);
      assert.ok(
        cond.urlFilter || cond.regexFilter || cond.requestDomains,
        `rule ${rule.id} has a matcher`
      );

      for (const rt of cond.resourceTypes || []) {
        assert.ok(RESOURCE_TYPES.has(rt), `rule ${rule.id} resource type ${rt}`);
      }

      // A rule that can match a top-level navigation would break the page
      // itself rather than an ad.
      assert.ok(
        !(cond.resourceTypes || []).includes('main_frame'),
        `rule ${rule.id} must not touch main_frame`
      );
    }
  });
}

test('core rules never match videoplayback (would break playback)', () => {
  const rules = json('rules_core.json');
  for (const rule of rules) {
    const filter = rule.condition.urlFilter || '';
    assert.ok(
      !/videoplayback|googlevideo|ad_type|oad/.test(filter),
      `rule ${rule.id} matches playback: ${filter}`
    );
  }
});

test('strict rules are the only ones touching playback markers', () => {
  const strict = json('rules_strict.json');
  const filters = strict.map((r) => r.condition.urlFilter).join(' ');
  assert.match(filters, /ad_type/);
  assert.match(filters, /oad/);
});

test('background.js parses', () => {
  const { execFileSync } = require('child_process');
  execFileSync(process.execPath, ['--check', path.join(ROOT, 'background.js')]);
});

// Regression: popup.js and popup.css are linked from popup.html and never named
// in the manifest, so a manifest-only file list silently shipped a broken popup.
test('build_zip packages assets linked from HTML, not just manifest entries', () => {
  const { execFileSync } = require('child_process');
  const os = require('os');
  const tmp = path.join(os.tmpdir(), `yt-ad-skipper-test-${process.pid}.zip`);
  try {
    execFileSync('python3', [path.join(ROOT, 'tools', 'build_zip.py'), '--out', tmp]);
    const names = execFileSync('python3', [
      '-c',
      `import zipfile,sys,json;z=zipfile.ZipFile(${JSON.stringify(tmp)});print(json.dumps(z.namelist()))`,
    ])
      .toString()
      .trim();
    const entries = JSON.parse(names);

    for (const required of [
      'manifest.json',
      'popup.html',
      'popup.js',
      'popup.css',
      'content.js',
      'content.css',
      'background.js',
      'rules_core.json',
      'rules_strict.json',
    ]) {
      assert.ok(entries.includes(required), `${required} packaged`);
    }
    assert.ok(
      !entries.some((n) => n.startsWith('tests/') || n.startsWith('tools/') || n === 'README.md'),
      'dev files excluded'
    );
  } finally {
    if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
  }
});

// ---------------------------------------------------------------- runner

let failed = 0;
console.log('v2 network layer\n');
for (const [name, fn] of tests) {
  try {
    fn();
    console.log(`  ok    ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  FAIL  ${name}\n        ${err.message}`);
  }
}
console.log(`\n${tests.length - failed}/${tests.length} passed`);
if (failed) process.exitCode = 1;
