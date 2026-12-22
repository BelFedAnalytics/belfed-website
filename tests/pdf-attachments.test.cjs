// PDF attachments for analytics notes (reports + analysis posts).
// Static checks: migration, admin editors, member/public surfaces, edge columns.
const fs = require('node:fs');
const assert = require('node:assert/strict');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');

(async () => {
// ---------- Migration ----------
const mig = read('supabase/migrations/20261214120000_pdf_attachments.sql');
for (const col of ['pdf_url_ru', 'pdf_url_en']) {
  assert.match(mig, new RegExp(`analytics_reports\\n[\\s\\S]*add column if not exists ${col}`));
  assert.match(mig, new RegExp(`analysis_posts\\n[\\s\\S]*add column if not exists ${col}`));
}
assert.match(mig, /add column if not exists pdf_message_id_ru bigint/);
assert.match(mig, /add column if not exists pdf_message_id_en bigint/);
// The bucket mime extension must never touch buckets with unrestricted (null) mime lists.
assert.match(mig, /where id = 'analysis-images'\s*\n\s*and allowed_mime_types is not null/);

// ---------- admin-analysis-posts.html ----------
{
  const html = read('admin-analysis-posts.html');
  for (const lang of ['ru', 'en']) {
    assert.match(html, new RegExp(`id="pdf-file-${lang}"`));
    assert.match(html, new RegExp(`id="pdf-pick-${lang}"`));
    assert.match(html, new RegExp(`accept="application/pdf,\\.pdf"`));
  }
  assert.match(html, /async function uploadPendingPdfs\(\)/);
  // Payload carries both fields on every save path so removing a PDF clears the row.
  for (const snippet of [
    'const pdfs = await uploadPendingPdfs();',
    'const payload = { ...data, ...pdfs, image_paths: paths, image_meta: collectImageMeta(paths), status: \'draft\' };',
    'const payload = { ...data, ...pdfs, image_paths: paths, image_meta: collectImageMeta(paths) };',
  ]) {
    assert.ok(html.includes(snippet), `missing: ${snippet}`);
  }
  // Only PDF files up to 20 MB.
  assert.match(html, /file\.type === 'application\/pdf' || \/\\\.pdf\$\/i\.test\(file\.name\)/);
  assert.match(html, /file\.size > MAX_PDF_MB \* 1024 \* 1024/);
  // Loading a saved post fills the slots; clearing resets them.
  assert.match(html, /ru: data\.pdf_url_ru \? \{ url: data\.pdf_url_ru, name: null \} : null/);
  assert.match(html, /state\.pdf = \{ru:null,en:null\}/);
}

// ---------- admin-analytics.html ----------
{
  const html = read('admin-analytics.html');
  // Report + Timeline destinations each expose the shared PDF slots.
  const attachCount = (html.match(/class="pdf-attach" data-pdf-lang=/g) || []).length;
  assert.equal(attachCount, 4, 'two slots per language (report + timeline)');
  assert.match(html, /async function uploadPendingPdfAttachments\(\)/);
  assert.match(html, /sb\.storage\.from\('analysis-images'\)\.upload\(path, item\.file/);
  // buildPayload (reports) and saveTimelinePost (timeline posts) both persist the fields.
  assert.match(html, /pdf_url_ru: \(state\.pdf\?\.ru\?\.url\) \|\| null/);
  assert.match(html, /payload\.pdf_url_ru = \(state\.pdf\?\.ru\?\.url\) \|\| null/);
  // Saved rows load back into the slots.
  assert.match(html, /ru: rep\.pdf_url_ru \? \{ url: rep\.pdf_url_ru, name: null \} : null/);
  assert.match(html, /ru: post\.pdf_url_ru \? \{ url: post\.pdf_url_ru, name: null \} : null/);
}

// ---------- analytics-save: omitted fields never clear a saved PDF ----------
{
  const ts = require(process.env.TYPESCRIPT_PATH || 'typescript');
  const vm = require('node:vm');
  let saved;
  const db = { from: () => ({
    update: p => { saved = p; return { eq: () => ({ select: () => ({ maybeSingle: async () => ({ data: { id: 'test' } }) }) }) }; },
  }) };
  const source = fs.readFileSync(path.join(root, 'supabase/functions/analytics-save/index.ts'), 'utf8')
    .replace(/^import .*;\s*$/gm, '');
  const result = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } });
  assert.equal(result.diagnostics.length, 0, 'analytics-save: TypeScript syntax');
  const ctx = vm.createContext({
    Deno: { env: { get: k => k === 'SUPABASE_URL' ? 'https://obujqvqqmyfcfflhqvud.supabase.co' : 'test' }, serve: h => ctx.handler = h },
    createClient: () => db, Response, Request, URL, URLSearchParams, TextEncoder,
    console, fetch: () => { throw Error('Unexpected external request'); },
  });
  vm.runInContext(result.outputText, ctx);
  {
    const call = async body => {
      const r = await ctx.handler(new Request('https://test/', {
        method: 'POST', headers: { 'x-bot-secret': 'test' },
        body: JSON.stringify({ id: 'test', slug: 'test', report_date: '2026-12-14', report_type: 'daily', title_ru: 'Тест', ...body }),
      }));
      assert.equal(r.status, 200);
      return saved;
    };
    await call({ pdf_url_ru: 'RU.pdf', pdf_url_en: 'EN.pdf' });
    assert.equal(saved.pdf_url_ru, 'RU.pdf');
    assert.equal(saved.pdf_url_en, 'EN.pdf');
    // Omitted (older clients) must stay out of the payload so the DB keeps the
    // saved value; explicit null removes only that language.
    await call({ cover_image_url_ru: null });
    assert.equal(saved.pdf_url_ru, undefined, 'omitted pdf field must not be sent (DB keeps it)');
    await call({ pdf_url_ru: null });
    assert.equal(saved.pdf_url_ru, null, 'explicit null clears the language');
    assert.equal(saved.pdf_url_en, undefined, 'EN pdf untouched (omitted)');
  }
}

// ---------- analysis-publish / analytics-publish compile ----------
{
  const ts = require(process.env.TYPESCRIPT_PATH || 'typescript');
  for (const name of ['analysis-publish', 'analytics-publish', 'analytics-email-render', 'research-render', 'timeline-list', 'analytics-list', 'analytics-get']) {
    const source = fs.readFileSync(path.join(root, `supabase/functions/${name}/index.ts`), 'utf8');
    const result = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None }, reportDiagnostics: true });
    assert.equal(result.diagnostics.length, 0, `${name}: TypeScript syntax`);
  }
}

// ---------- analysis-publish: PDF send + delete wiring ----------
{
  const src = fs.readFileSync(path.join(root, 'supabase/functions/analysis-publish/index.ts'), 'utf8');
  assert.match(src, /function pdfUrlFor\(p: AnalysisPost, lang: Lang\)/);
  // A PDF failure never fails the publish.
  assert.match(src, /pdf_error\?: string/);
  // The document is a silent reply to the main message.
  assert.match(src, /fd\.append\("disable_notification", "true"\)/);
  assert.match(src, /fd\.append\("document", blob, fileName\)/);
  // Delete removes the PDF messages together with the post.
  assert.match(src, /results\.pdf_ru = await tgDeleteMessage\(topic\.chat_id, p\.pdf_message_id_ru\)/);
  assert.match(src, /results\.pdf_en = await tgDeleteMessage\(topic\.chat_id, p\.pdf_message_id_en\)/);
  // Publish persists the sent document ids.
  assert.match(src, /pdf_message_id_ru: ruPdfMid, pdf_message_id_en: enPdfMid/);
}

// ---------- analytics-publish (reports): PDF after the series ----------
{
  const src = fs.readFileSync(path.join(root, 'supabase/functions/analytics-publish/index.ts'), 'utf8');
  assert.match(src, /const pdfUrl = report\[`pdf_url_\$\{lang\}`\] \|\| null;/);
  assert.match(src, /const rPdf = await tgSendDocument\(topic\.chat_id, topic\.thread_id, pdfUrl, pdfFileName, coverMsgId, followSilent\)/);
  assert.match(src, /pdf_msg_id: pdfMsgId/);
  assert.match(src, /has_pdf: !!pdfUrl/);
}

// ---------- research-render: public report page ----------
{
  const src = fs.readFileSync(path.join(root, 'supabase/functions/research-render/index.ts'), 'utf8');
  assert.match(src, /"pdf_url_ru","pdf_url_en"\]/);
  assert.match(src, /function safePdf\(/);
  // The public page only links PDFs from our storage, never arbitrary URLs or images.
  const re = /^https:\/\/obujqvqqmyfcfflhqvud\.supabase\.co\/storage\/v1\/object\/public\/[A-Za-z0-9._\/-]+\.pdf$/i;
  const good = 'https://obujqvqqmyfcfflhqvud.supabase.co/storage/v1/object/public/analysis-images/abc/pdf/file-ru.pdf';
  assert.ok(re.test(good));
  assert.ok(!re.test('https://evil.example.com/x.pdf'));
  assert.ok(!re.test('https://obujqvqqmyfcfflhqvud.supabase.co/storage/v1/object/public/analysis-images/file.png'));
  // The source itself keeps the storage-only pattern with the i flag.
  assert.match(src, /\\\.pdf\$\/i\.test\(u\) \? u : null;/);
  // The hero actions row renders a PDF button only when the language has a file.
  assert.match(src, /pdfHref \? `<a class="btn sm ghost" href="\$\{attr\(pdfHref\)\}"/);
}

// ---------- analytics-email-render: PDF button, never offered to leads of a closed report ----------
{
  const src = fs.readFileSync(path.join(root, 'supabase/functions/analytics-email-render/index.ts'), 'utf8');
  assert.match(src, /pdf_url_ru, pdf_url_en, status/);
  assert.match(src, /pdf_url: r\[`pdf_url_\$\{lang\}`\] \|\| null/);
  assert.match(src, /const pdfAttr = segment === "premium" \|\| !layout\.hasClosed \? /);
  assert.match(src, /\$\{pdfAttr \? `[\s\S]*?<a href="\$\{pdfAttr\}"/);
}

// ---------- Member + public surfaces ----------
{
  const view = read('analytics-view.html');
  assert.match(view, /const pdfUrl = r\['pdf_url_' \+ state\.lang\] \|\| null;/);
  assert.match(view, /class="pdf-link" href="\$\{escapeHtml\(pdfUrl\)\}"/);

  const asset = read('asset-analysis.html');
  assert.match(asset, /image_paths,related_links,pdf_url_ru,published_at/);
  assert.match(asset, /\[ PDF \]/);

  const feed = read('analytics.html');
  assert.match(feed, /const tlPdfUrl = p\['pdf_url_' \+ state\.lang\] \|\| null;/);
  assert.match(feed, /const pdfTag = r\['pdf_url_' \+ state\.lang\] \? `<span class="card-tag pdf-tag">PDF<\/span>` : '';/);

  const tl = fs.readFileSync(path.join(root, 'supabase/functions/timeline-list/index.ts'), 'utf8');
  assert.match(tl, /pdf_url_ru, pdf_url_en, status/);
  const al = fs.readFileSync(path.join(root, 'supabase/functions/analytics-list/index.ts'), 'utf8');
  assert.match(al, /is_public, published_public_at, pdf_url_ru, pdf_url_en/);
}

console.log('PDF attachments: migration, editors, edge functions, member and public surfaces pass');

})().catch(e => { console.error(e); process.exit(1); });
