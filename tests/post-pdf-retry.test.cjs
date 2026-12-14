// Exercise the actual analysis-publish HTTP entrypoint with a shared DB and no network.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require(process.env.TYPESCRIPT_PATH || 'typescript');

const source = fs.readFileSync(path.join(__dirname, '../supabase/functions/analysis-publish/index.ts'), 'utf8')
  .replace(/^import .*;\s*$/gm, '');
const compiled = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None }, reportDiagnostics: true,
});
assert.equal(compiled.diagnostics.length, 0);

function fixture(fields = {}) {
  const post = {
    id: 'post1', slug: 'note', status: 'draft', destination: 'timeline', tg_format: 'post',
    publish_to_ru: true, publish_to_en: true, image_paths: [], body_ru: 'Текст', body_en: 'Text',
    message_id_ru: null, message_id_en: null, pdf_message_id_ru: null, pdf_message_id_en: null,
    pdf_url_ru: 'https://storage.test/ru.pdf', pdf_url_en: 'https://storage.test/en.pdf',
    tg_delivery_claimed_at: null, ...fields,
  };
  const calls = [], downloads = [], updates = [], failures = new Set();
  const db = { from(table) {
    const filters = {};
    let patch, leaseFilter;
    const run = async () => {
      if (table === 'config') return { data: [] };
      if (table === 'telegram_topics') {
        if (failures.has('topic:' + filters.lang)) return { data: null };
        return { data: { chat_id: filters.lang === 'ru' ? -101 : -102, thread_id: filters.topic_key === 'analysis' ? 7 : 8 } };
      }
      assert.equal(table, 'analysis_posts');
      if (Object.entries(filters).some(([k, v]) => post[k] !== v)) return { data: null };
      if (leaseFilter) {
        const m = leaseFilter.match(/^tg_delivery_claimed_at\.is\.null,tg_delivery_claimed_at\.lt\.(.+)$/);
        assert.ok(m && Date.parse(m[1]) < Date.now());
        if (post.tg_delivery_claimed_at && post.tg_delivery_claimed_at >= m[1]) return { data: null };
      }
      if (patch) {
        updates.push({ ...patch });
        Object.assign(post, patch);
      }
      return { data: { ...post }, error: null };
    };
    const q = {
      select: () => q, in: () => q,
      eq(k, v) { filters[k] = v; return q; },
      or(expr) { leaseFilter = expr; return q; },
      update(p) { patch = p; return q; },
      single: run, maybeSingle: run, then: (ok, fail) => run().then(ok, fail),
    };
    return q;
  }};

  let nextId = 100;
  const fetch = async (url, init) => {
    if (url.startsWith('https://storage.test/')) {
      downloads.push(url);
      return failures.has(url) ? new Response(null, { status: 404 }) : new Response('%PDF');
    }
    const method = url.split('/').pop();
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : Object.fromEntries(init.body);
    const lang = Number(body.chat_id) === -101 ? 'ru' : 'en';
    calls.push({ method, lang, body });
    if (failures.has(method + ':' + lang)) return Response.json({ ok: false, error_code: 400, description: 'bad ' + lang });
    return Response.json({ ok: true, result: { message_id: ++nextId } });
  };

  // Independent JS contexts model two Edge isolates, sharing only external state.
  function client() {
    let handler;
    const ctx = vm.createContext({
      Deno: { env: { get: () => 'test' }, serve: fn => { handler = fn; } },
      createClient: () => db, fetch, Request, Response, URL, FormData, Blob, console: { error() {}, warn() {} },
    });
    vm.runInContext(compiled.outputText, ctx);
    return async (action, extra = {}) => {
      const res = await handler(new Request('https://edge.test/analysis-publish', {
        method: 'POST', headers: { 'x-bot-secret': 'test' },
        body: JSON.stringify({ action, post_id: post.id, ...extra }),
      }));
      return { status: res.status, ...await res.json() };
    };
  }
  return { post, calls, downloads, updates, failures, client, request: client() };
}

test('both failed documents are visible without failing publication; ordinary retry sends only the missing PDFs', async () => {
  const { post, calls, failures, request } = fixture();
  failures.add('sendDocument:ru').add('sendDocument:en');
  const first = await request('publish');
  assert.equal(first.status, 200);
  assert.equal(post.status, 'published');
  assert.deepEqual(first.pdf_errors, { ru: 'sendDocument: 400 bad ru', en: 'sendDocument: 400 bad en' });
  assert.equal(post.pdf_message_id_ru, null);
  const publishedAt = post.published_at;
  calls.length = 0;
  failures.clear();
  const retry = await request('republish_missing');
  assert.equal(retry.ok, true);
  assert.deepEqual(retry.sent, []);
  assert.deepEqual(retry.pdf_sent, ['ru', 'en']);
  assert.deepEqual(retry.pdf_errors, {});
  assert.equal(post.published_at, publishedAt);
  assert.deepEqual(calls.map(c => c.method), ['sendDocument', 'sendDocument']);
  for (const { lang, body } of calls) {
    assert.equal(body.disable_notification, 'true');
    assert.equal(body.message_thread_id, '8');
    assert.equal(body.document.name, 'belfed-note-' + lang + '.pdf');
    assert.equal(JSON.parse(body.reply_parameters).message_id, first['message_id_' + lang]);
    assert.ok(post['pdf_message_id_' + lang]);
    assert.equal(retry['pdf_message_id_' + lang], post['pdf_message_id_' + lang]);
  }
  assert.equal((await request('retry_pdf')).error, 'nothing_missing');
  assert.equal(calls.length, 2);
});

test('partial publish and mixed retry expose PDF and main failures independently', async () => {
  const { post, calls, failures, request } = fixture();
  failures.add('sendDocument:ru').add('sendMessage:en');
  for (const action of ['publish', 'republish_missing']) {
    const res = await request(action);
    assert.equal(res.error, 'partial_failure');
    assert.deepEqual(res.pdf_errors, { ru: 'sendDocument: 400 bad ru' });
    assert.equal(res.failures[0].lang, 'en');
    assert.equal(post.status, 'draft');
  }
  assert.equal(calls.filter(c => c.method === 'sendMessage' && c.lang === 'ru').length, 1);
  failures.clear();
  calls.length = 0;
  const final = await request('republish_missing');
  assert.equal(final.ok, true);
  assert.deepEqual(final.sent, ['en']);
  assert.deepEqual(final.pdf_sent, ['ru', 'en']);
  assert.equal(post.status, 'published');
  assert.deepEqual(calls.filter(c => c.method === 'sendMessage').map(c => c.lang), ['en']);
  assert.ok(post.pdf_message_id_ru && post.pdf_message_id_en);
});

for (const action of ['retry_pdf', 'republish_missing']) {
  test(action + ': PDF-only bypasses post validation and never publishes missing EN', async () => {
    const { post, calls, downloads, failures, request } = fixture({
      destination: 'asset', ticker: 'TEST', message_id_ru: 44, image_paths: Array(51).fill('chart'),
    });
    const extra = action === 'retry_pdf' ? {} : { pdf_only: true, tg_text_only: true };
    failures.add(post.pdf_url_ru);
    const bad = await request(action, extra);
    assert.equal(bad.ok, true);
    assert.match(bad.pdf_errors.ru, /404/);
    assert.deepEqual(bad.pdf_sent, []);
    failures.clear();
    const res = await request(action, extra);
    assert.equal(res.ok, true);
    assert.deepEqual(res.pdf_sent, ['ru']);
    assert.deepEqual(downloads, [post.pdf_url_ru, post.pdf_url_ru]);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].method, 'sendDocument');
    assert.equal(calls[0].body.message_thread_id, '7');
    assert.equal(JSON.parse(calls[0].body.reply_parameters).message_id, 44);
    assert.equal(post.status, 'draft');
    assert.equal(post.tg_text_only, undefined);
    assert.equal(post.message_id_en, null);
    assert.equal(post.tg_delivery_claimed_at, null);
  });
}

test('existing PDFs and disabled, empty or undelivered language slots are skipped', async () => {
  const { post, calls, request } = fixture({ message_id_ru: 10, message_id_en: 20, pdf_message_id_ru: 11, publish_to_en: false });
  assert.equal((await request('retry_pdf')).error, 'nothing_missing');
  post.publish_to_en = true;
  post.pdf_url_en = ' ';
  assert.equal((await request('retry_pdf')).error, 'nothing_missing');
  post.pdf_url_en = 'https://storage.test/en.pdf';
  post.message_id_en = null;
  assert.equal((await request('retry_pdf')).error, 'nothing_missing');
  assert.equal(calls.length, 0);
  assert.equal(post.pdf_message_id_ru, 11);
});

test('only EN is retried; an unavailable topic is reported as a PDF error', async () => {
  const { post, calls, failures, request } = fixture({ message_id_ru: 10, message_id_en: 20, pdf_message_id_ru: 11, status: 'published' });
  failures.add('topic:en');
  assert.deepEqual((await request('retry_pdf')).pdf_errors, { en: 'topic_en_not_configured' });
  failures.clear();
  const retry = await request('retry_pdf');
  assert.deepEqual(retry.pdf_sent, ['en']);
  assert.equal(post.pdf_message_id_ru, 11);
  assert.equal(calls.length, 1);
  assert.equal(JSON.parse(calls[0].body.reply_parameters).message_id, 20);
});

test('explicit retry respects the selected locale and rejects invalid lists', async () => {
  const {calls,request} = fixture({status:'published',message_id_ru:10,message_id_en:20});
  for (const langs of [[],['de'],'en']) assert.equal((await request('retry_pdf',{langs})).error,'invalid_langs');
  assert.deepEqual((await request('retry_pdf',{langs:['en','en']})).pdf_sent,['en']);
  assert.deepEqual(calls.map(c => c.lang),['en']);
});

test('competing isolates cannot double-send; expired claims can be reclaimed', async () => {
  const { post, calls, request, client } = fixture({
    status: 'published', message_id_ru: 10, publish_to_en: false, tg_delivery_claimed_at: '2020-01-01T00:00:00.000Z',
  });
  const results = await Promise.all([request('retry_pdf'), client()('republish_missing')]);
  assert.equal(results.filter(r => r.ok).length, 1);
  assert.equal(results.filter(r => r.error === 'delivery_in_progress').length, 1);
  assert.equal(calls.length, 1);
  assert.equal(post.tg_delivery_claimed_at, null);
  assert.ok(post.pdf_message_id_ru);
});
