// QA for analytics-publish v47: one notification per report.
//   node tests/report-silent-followups.test.cjs   (TYPESCRIPT_PATH may point at a typescript install)
const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const ts = require(process.env.TYPESCRIPT_PATH || 'typescript');

const source = fs.readFileSync('supabase/functions/analytics-publish/index.ts', 'utf8');

// 1. Wiring: the cover follows body.silent, every later send of the report is silent.
const coverIdx = source.indexOf('// Send cover.');
assert.ok(coverIdx > 0, 'cover block found');
const handler = source.slice(coverIdx);
const coverEnd = handler.indexOf('if (!coverMsgId)');
const coverBlock = handler.slice(0, coverEnd);
const afterCover = handler.slice(coverEnd);
assert.match(source, /const silent = !!body\.silent;/);
assert.match(source, /const followSilent = true;/);
const coverSends = coverBlock.match(/await tgSend\w+\([^;]*\);/g) || [];
assert.equal(coverSends.length, 2, 'two cover variants (photo / text)');
for (const c of coverSends) assert.match(c, /, silent\);$/, 'cover uses body.silent: ' + c);
const laterSends = afterCover.match(/await (tgSend\w+|publishSection)\([^;]*\);/g) || [];
assert.ok(laterSends.length >= 3, 'link block, navigator and sections are sent after the cover');
for (const c of laterSends) {
  assert.doesNotMatch(c, /\bsilent\b(?!\w)/, 'no follow-up message may use body.silent: ' + c);
  assert.match(c, /followSilent/, 'follow-up message is silent: ' + c);
}

// 2. Behaviour: the silent flag really reaches Telegram as disable_notification.
const out = ts.transpileModule(source.replace(/^import .*;\s*$/gm, ''), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None }, reportDiagnostics: true,
});
assert.equal(out.diagnostics.length, 0, 'TypeScript syntax');
const bodies = [];
const ctx = vm.createContext({
  Deno: { env: { get: () => 'test' }, serve: () => {} },
  createClient: () => ({}), Response, Request, URL, URLSearchParams, TextEncoder, console, FormData, Blob,
  setTimeout: (f) => { f(); return 0; },
  fetch: async (_url, init) => {
    bodies.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), { status: 200 });
  },
});
vm.runInContext(out.outputText, ctx);
(async () => {
  await ctx.tgSendMessage(1, null, 'loud', null, null, false);
  await ctx.tgSendMessage(1, null, 'quiet', 1, null, true);
  assert.equal(bodies[0].disable_notification, undefined, 'cover with sound by default');
  assert.equal(bodies[1].disable_notification, true, 'follow-up is silent');
  console.log('report-silent-followups: all checks passed');
})().catch((e) => { console.error(e); process.exit(1); });
