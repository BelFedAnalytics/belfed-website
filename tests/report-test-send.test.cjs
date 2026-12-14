// QA for analytics-publish v48 and admin «Тест себе»: a test send has no side effects.
//   node tests/report-test-send.test.cjs
const fs = require('node:fs');
const assert = require('node:assert/strict');

const fn = fs.readFileSync('supabase/functions/analytics-publish/index.ts', 'utf8');
assert.match(fn, /const noDbWrites = !!body\.dry_run \|\| !!body\.test_mode;/);
// Every database write of the publisher sits behind noDbWrites.
const writes = [...fn.matchAll(/supa(?:\s*\n\s*)?\.from\("analytics_reports"\)\s*\n?\s*\.update\(/g)].map(m => m.index);
assert.equal(writes.length, 4, 'lock claim, lock release, PDF receipt and the final report update');
for (const idx of writes) {
  if (idx === writes[2]) {
    assert.match(fn.slice(fn.indexOf('if (pdfOnly) {'), idx), /^if \(pdfOnly\) \{\s*if \(noDbWrites\) return respond/);
    continue;
  }
  const before = fn.slice(Math.max(0, idx - 900), idx);
  assert.ok(/if \(noDbWrites\) return;|if \(!noDbWrites\) \{/.test(before), 'write at ' + idx + ' is guarded by noDbWrites');
}
assert.doesNotMatch(fn, /if \(!body\.dry_run\) \{/, 'no write guarded by dry_run alone');
// Test sends go to the analytics_test chat.
assert.match(fn, /getTopic\(lang, "analytics", !!body\.test_mode\)/);

const html = fs.readFileSync('admin-analytics.html', 'utf8');
assert.ok(!html.includes('cb-test-mode'), 'the TEST MODE checkbox is gone');
assert.match(html, /id="btn-test-send" onclick="onTestSend\(\)"/);
const fnStart = html.indexOf('async function onTestSend()');
const body = html.slice(fnStart, html.indexOf('\n}\n', fnStart));
assert.match(body, /test_mode: true/);
assert.match(body, /buildPayload\(state\.status === 'published' \? 'published' : 'draft'\)/, 'test keeps the current status');
assert.doesNotMatch(body, /buildPayload\('published'\)/);
assert.doesNotMatch(body, /force/);
// The publish button never sends to the private test chat any more.
const pub = html.slice(html.indexOf('async function onPublishRun()'));
assert.match(pub.slice(0, pub.indexOf('\n}\n')), /const test = false;/);
console.log('report-test-send: all checks passed');
