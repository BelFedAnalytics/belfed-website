// Exercise the real admin gateway and report publisher together, without network or credentials.
// TYPESCRIPT_PATH may point to an existing TypeScript installation.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const ts = require(process.env.TYPESCRIPT_PATH || 'typescript');

function compile(name) {
  const src = fs.readFileSync(path.join(__dirname, '../supabase/functions', name, 'index.ts'), 'utf8');
  const out = ts.transpileModule(src.replace(/^import .*;\s*$/gm, ''), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
    reportDiagnostics: true,
  });
  assert.equal(out.diagnostics.length, 0, name);
  return new vm.Script(out.outputText, { filename: name });
}
const gateway = compile('analytics-admin-action');
const publisher = compile('analytics-publish');
const base = 'https://project.invalid';
function load(script, db, fetch) {
  let handler;
  script.runInNewContext({
    Deno: { env: { get: k => k === 'SUPABASE_URL' ? base : 'mock' }, serve: h => { handler = h; } },
    createClient: () => db, fetch, Response, Request, URL, URLSearchParams, TextEncoder,
    FormData, Blob, console: { warn() {}, error() {} }, setTimeout: f => f(),
  });
  return handler;
}

function fixture(options = {}) {
  const row = {
    id: 'report', status: 'published', slug: 'daily', tg_publish_lock: null,
    published_at: '2026-12-10', email_send_at: null, email_send_to_premium: false,
    pdf_url_ru: base + '/ru.pdf', pdf_url_en: base + '/en.pdf',
    tg_message_ids_ru: { chat_id: -1001, thread_id: 5, cover: 42, nav_msg_id: 45,
      sections: [{ body_msg_id: 55 }], pdf_error: 'previous failure', pdf_msg_id: null },
    tg_message_ids_en: { chat_id: -1002, thread_id: null, cover: 72, sections: [] },
  };
  const writes = [], sends = [], downloads = [], tables = [];
  const db = {
    auth: { getUser: async () => ({ data: { user: { id: 'admin' } } }) },
    from(table) {
      tables.push(table);
      const filters = {};
      let patch, claim = false;
      const q = {
        select: () => q,
        update(p) { patch = structuredClone(p); return q; },
        eq(k, v) { filters[k] = v; return q; },
        or(expr) { assert.match(expr, /tg_publish_lock\.is\.null,tg_publish_lock\.lt\./); claim = true; return q; },
        order: async () => ({ data: [] }),
        maybeSingle: async () => ({ data: table === 'profiles' ? { subscription_status: 'admin' } : structuredClone(row) }),
        then(resolve, reject) {
          try {
            assert.equal(table, 'analytics_reports');
            assert.equal(filters.id, row.id);
            if (claim) {
              options.beforeClaim?.(row);
              if (options.lockError) return resolve({ error: { message: 'lock unavailable' } });
              if (row.tg_publish_lock) return resolve({ data: [] });
            }
            if (Object.keys(filters).some(k => row[k] !== filters[k])) return resolve({ data: [] });
            if (options.saveError && patch.tg_message_ids_ru) return resolve({ error: { message: 'save unavailable' } });
            writes.push(patch);
            Object.assign(row, patch);
            resolve({ data: [structuredClone(row)] });
          } catch (e) { reject(e); }
        },
      };
      return q;
    },
  };
  const publish = load(publisher, db, async (url, init) => {
    if (url.startsWith(base)) {
      downloads.push(url);
      return new Response('%PDF');
    }
    sends.push({ url, form: init.body });
    if (options.networkError) throw new Error('lost response');
    if (options.fail) return Response.json({ ok: false, error_code: 400, description: 'bad document' }, { status: 400 });
    return Response.json({ ok: true, result: { message_id: 100 + sends.length } });
  });
  const admin = load(gateway, db, async (url, init) => {
    assert.equal(url, base + '/functions/v1/analytics-publish');
    const payload = JSON.parse(init.body);
    if (options.legacy) {
      assert.equal(payload.report_id, undefined, 'legacy publisher must not get a usable report_id');
      return Response.json({ ok: true, results: { ru: { cover: 1 } } });
    }
    return publish(new Request(url, init));
  });
  async function call(extra = {}) {
    const r = await admin(new Request(base, {
      method: 'POST', headers: { Authorization: 'Bearer mock' },
      body: JSON.stringify({ action: 'retry_pdf', report_id: row.id, langs: ['ru'], ...extra }),
    }));
    return { status: r.status, data: await r.json() };
  }
  return { row, writes, sends, downloads, tables, call };
}

(async () => {
  const f = fixture();
  const expected = structuredClone(f.row);
  const r = await f.call({ langs: ['ru', 'ru'] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.ok, true);
  assert.equal(r.data.pdf_only, true);
  assert.equal(r.data.results.ru.pdf_msg_id, 101);
  expected.tg_message_ids_ru.pdf_msg_id = 101;
  delete expected.tg_message_ids_ru.pdf_error;
  assert.deepEqual(f.row, expected);
  assert.deepEqual(f.downloads, [base + '/ru.pdf']);
  assert.equal(f.sends.length, 1);
  assert.match(f.sends[0].url, /\/sendDocument$/);
  const form = f.sends[0].form;
  assert.equal(form.get('chat_id'), '-1001');
  assert.equal(form.get('message_thread_id'), '5');
  assert.equal(form.get('reply_to_message_id'), '42');
  assert.equal(form.get('disable_notification'), 'true');
  assert.equal(form.get('document').name, 'belfed-daily-ru.pdf');
  assert.ok(f.tables.every(t => ['profiles', 'analytics_reports'].includes(t)));
  assert.ok(f.writes.every(p => Object.keys(p).every(k => ['tg_publish_lock', 'tg_message_ids_ru'].includes(k))));
  // A normal idempotent publish must not drop the PDF ID, thread, navigator or section IDs.
  assert.equal((await f.call({ action: 'publish' })).data.results.ru.skipped, 'already_published');
  assert.deepEqual(f.row, expected);
  assert.equal((await f.call()).data.results.ru.pdf_msg_id, 101);
  assert.equal(f.sends.length, 1);

  const failed = fixture({ fail: true });
  assert.match((await failed.call()).data.results.ru.pdf_error, /bad document/);
  assert.equal(failed.row.tg_publish_lock, null);
  assert.equal(failed.row.tg_message_ids_ru.cover, 42);
  assert.equal(failed.row.tg_message_ids_ru.pdf_msg_id, null);
  const lost = fixture({ networkError: true });
  assert.ok((await lost.call()).data.results.ru.pdf_error);
  assert.equal(lost.sends.length, 1, 'ambiguous Telegram response must not cause automatic resend');

  const en = fixture();
  en.row.pdf_url_ru = null;
  const mixed = (await en.call({ langs: ['ru', 'en'] })).data.results;
  assert.ok(mixed.ru.pdf_error);
  assert.equal(mixed.en.pdf_msg_id, 101);
  assert.deepEqual(en.downloads, [base + '/en.pdf']);
  assert.equal(en.sends[0].form.get('reply_to_message_id'), '72');
  assert.equal(en.sends[0].form.get('message_thread_id'), null);
  const noCover = fixture();
  noCover.row.tg_message_ids_ru = null;
  assert.ok((await noCover.call()).data.results.ru.pdf_error);
  assert.equal(noCover.sends.length, 0);
  const draft = fixture();
  draft.row.status = 'draft';
  assert.ok((await draft.call()).status >= 400);
  assert.equal(draft.sends.length, 0);
  assert.equal(draft.row.tg_publish_lock, null);
  for (const extra of [{ langs: [] }, { langs: ['de'] }, { langs: undefined }, { force: true },
    { test_mode: true }, { dry_run: true }, { action: 'publish', pdf_only: true }]) {
    const bad = fixture();
    assert.ok((await bad.call(extra)).status >= 400, JSON.stringify(extra));
    assert.equal(bad.sends.length + bad.writes.length, 0);
  }
  const race = fixture();
  const pair = await Promise.all([race.call(), race.call()]);
  assert.deepEqual(pair.map(x => x.status).sort(), [200, 409]);
  assert.equal(race.sends.length, 1);
  const stale = fixture({ beforeClaim: row => { row.tg_message_ids_ru.pdf_msg_id = 999; } });
  assert.equal((await stale.call()).data.results.ru.pdf_msg_id, 999);
  assert.equal(stale.sends.length, 0);
  for (const opts of [{ lockError: true }, { legacy: true }]) {
    const bad = fixture(opts);
    assert.ok((await bad.call()).status >= 400);
    assert.equal(bad.sends.length, 0);
  }
  const save = fixture({ saveError: true });
  const fail = await save.call();
  assert.ok(fail.status >= 400);
  assert.equal(fail.data.results.ru.pdf_msg_id, 101, 'surface delivered ID if persistence failed');
  assert.equal((await save.call()).status, 409, 'leave lock in place on uncertain persistence');
  assert.equal(save.sends.length, 1);
  console.log('report-pdf-retry: gateway, delivery, idempotency, locking, metadata and failure paths passed');
})().catch(e => { console.error(e); process.exitCode = 1; });
