// Tests for the redesigned report email (analytics-email-render v18, analytics-email-send v16).
// Style follows tests/report-covers-edge.cjs: the edge function source is transpiled with
// typescript and executed in a vm with the import lines stripped. No network, no database.
// Run from the repo root: node tests/analytics-email-template.test.cjs
const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const ts = require(process.env.TYPESCRIPT_PATH || 'typescript');
const { rows, makeDb } = require('./fixtures/email-report.cjs');

function load(name, extra = {}) {
  const source = fs.readFileSync(`supabase/functions/${name}/index.ts`, 'utf8').replace(/^import .*;\s*$/gm, '');
  const result = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
    reportDiagnostics: true,
  });
  assert.equal(result.diagnostics.length, 0, `${name}: TypeScript syntax`);
  const ctx = vm.createContext({
    Deno: { env: { get: k => k === 'SUPABASE_URL' ? 'https://obujqvqqmyfcfflhqvud.supabase.co' : 'test' }, serve: h => ctx.handler = h },
    createClient: () => ({}), Response, AbortSignal, Request, URL, URLSearchParams, TextEncoder,
    console, fetch: () => { throw Error('Unexpected external request'); },
    ...extra,
  });
  vm.runInContext(result.outputText, ctx);
  return ctx;
}
const run = (ctx, code) => vm.runInContext(code, ctx);
const plain = v => JSON.parse(JSON.stringify(v));

const email = load('analytics-email-render');
async function build(lang, options = {}, segment = 'leads', change) {
  const data = rows(options); if (change) change(data);
  email.db = makeDb(data);
  email.lang = lang;
  email.report = await run(email, 'fetchReport(db, "fixture-report", lang)');
  email.opts = { segment };
  return plain(run(email, 'renderEmail(report, lang, "{{UNSUBSCRIBE_TOKEN}}", opts)'));
}
const visibleText = html => html.replace(/<style[\s\S]*?<\/style>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
const unesc = s => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const count = (s, re) => (s.match(re) || []).length;
const MARKERS = ['Show me', 'Give me the summary', 'Translate the chart', 'Headline ·', 'Body ·', 'Заголовок ·', 'Текст ·', 'Хэштеги', 'Лента / Timeline', '// CHART', 'image.jpg'];

(async () => {
  // ── Helpers (З2) ──────────────────────────────────────────────
  assert.equal(run(email, 'cleanText("  a   b \\t c  ")'), 'a b c');
  assert.equal(run(email, 'cleanText(null)'), '');
  const longCap = 'Рентабельность (%): «Великолепная семёрка» против S&P 493 (Источник: Apollo)   ' + 'мусор '.repeat(300);
  assert.equal(run(email, `cleanCaption(${JSON.stringify(longCap)})`), 'Рентабельность (%): «Великолепная семёрка» против S&P 493 (Источник: Apollo)');
  assert.equal(run(email, `cleanCaption(${JSON.stringify('x'.repeat(500))})`).length, 160, 'no source: first 160 chars');
  assert.equal(run(email, 'cleanCaption("  Короткая   подпись ")'), 'Короткая подпись');
  assert.equal(run(email, 'cleanCaption("Source: x " + "y".repeat(300))').length <= 160, true, 'unclosed source bracket still limited');

  // displayTitle (acceptance 4)
  assert.equal(run(email, 'displayTitle("ОЦЕНКА БЕЗ ПРАВА НА ОШИБКУ: ОПОРА НА ДЕСЯТЕРЫХ")'), 'Оценка без права на ошибку: опора на десятерых');
  assert.equal(run(email, 'displayTitle("РОСТ S&P 500 И NVIDIA: ЧТО ДАЛЬШЕ ДЛЯ ИИ В США")'), 'Рост S&P 500 и NVIDIA: что дальше для ИИ в США');
  assert.equal(run(email, 'displayTitle("BTC, ETH AND S&P 500 WEEKLY OUTLOOK")'), 'BTC, ETH and S&P 500 weekly outlook');
  assert.equal(run(email, 'displayTitle("Priced for Perfection, Anchored by Ten")'), 'Priced for Perfection, Anchored by Ten', 'mixed case is untouched');
  assert.equal(run(email, 'displayTitle("ИТОГИ НЕДЕЛИ")'), 'ИТОГИ НЕДЕЛИ', 'short titles (<= 12 chars) are untouched');

  assert.deepEqual(plain(run(email, '[sectionNumber(0,"01  "), sectionNumber(9,"010  "), sectionNumber(2,"03 · BTC"), sectionNumber(10,"11")]')), ['01', '10', '03 · BTC', '11']);
  assert.equal(run(email, 'formatDate("2026-12-08","ru")'), '8 декабря 2026');
  assert.equal(run(email, 'formatDate("2026-12-08","en")'), 'December 8, 2026');
  assert.equal(run(email, 'formatDate("2026-03-01T10:00:00Z","en")'), 'March 1, 2026');
  assert.equal(run(email, 'isEmptySection({headline:" ",body:"",charts:[]})'), true);
  assert.equal(run(email, 'isEmptySection({headline:"",body:"",charts:[{url:"u",url_en:"",caption:""}]})'), false);
  assert.equal(run(email, 'readingMinutes({subtitle:"",sections:[]})'), 1, 'minimum 1 minute');
  const words = n => Array.from({ length: n }, () => 'слово').join(' ');
  assert.equal(run(email, `readingMinutes({subtitle:${JSON.stringify(words(360))},sections:[{is_public:true,headline:"",body:${JSON.stringify(words(540))}},{is_public:false,headline:"",body:${JSON.stringify(words(9000))}}]})`), 55, 'the whole report, closed sections included');

  // ── Fixture, RU and EN, leads version ───────────────────────────
  const ru = await build('ru', { noCover: false });
  const en = await build('en', { noCover: false });
  for (const [lang, out] of [['ru', ru], ['en', en]]) {
    const { html } = out;
    // 1. Block order
    const order = ['<!-- 1. header', '<!-- 2. cover', '<!-- 3. title', '<!-- 4. lead', '<!-- 5. story', '<!-- 6. inside', '<!-- 7. buttons', '<!-- 8. disclaimer', '<!-- 9. footer'].map(m => html.indexOf(m));
    assert.ok(order.every((v, i) => v >= 0 && (i === 0 || v > order[i - 1])), `${lang}: blocks in order`);
    // 2. Courier only in rubrics and the wordmark
    const monoRe = /<(div|td|span)\b[^>]*Courier[^>]*>([\s\S]*?)<\/\1>/g;
    let m, monoCount = 0;
    const allowed = new Set(['Еженедельная аналитика', 'Weekly Analytics', 'Разбор из выпуска', 'From this issue', 'Главный вывод', 'Key takeaway', 'BELFED_ ANALYTICS', 'BELFED_']);
    while ((m = monoRe.exec(html))) {
      monoCount++;
      const text = unesc(visibleText(m[2])).trim();
      assert.ok(allowed.has(text), `${lang}: Courier used for "${text}"`);
    }
    assert.ok(monoCount >= 3, `${lang}: mono elements found (${monoCount})`);
    assert.ok(!/<body[^>]*Courier|<p [^>]*Courier|<h[12][^>]*Courier|<a [^>]*Courier/.test(html), `${lang}: no Courier on body text, headings and links`);
    // 3. Legacy decoration is gone
    assert.ok(!/dashed|dotted/.test(html), `${lang}: no dashed borders`);
    assert.ok(!/— BELFED|—/.test(html), `${lang}: no long dashes or "— BELFED"`);
    assert.ok(!/\/\/ [A-ZА-Я]/.test(visibleText(html)), `${lang}: no "//" rubrics`);
    assert.ok(!/>\s*(earnings|sp500|ai)\s*</i.test(html), `${lang}: no tag chips`);
    assert.ok(!/font-style:italic/.test(html), `${lang}: no italic captions`);
    // 6. One section in full, five headlines, the rest as a number. No numbering, no links in the list
    assert.equal(count(html, /<h2\b/g), 1, `${lang}: one full section`);
    const inside = html.split('<!-- 6. inside -->')[1].split('<!-- 7.')[0];
    assert.equal(count(inside, />•</g), 6, `${lang}: five headlines and "more"`);
    assert.ok(inside.includes(lang === 'ru' ? 'В выпуске 11 разборов. Ещё внутри:' : 'This issue has 11 analyses. Also inside:'), `${lang}: honest total`);
    assert.ok(inside.includes(lang === 'ru' ? '>и ещё 5<' : '>and 5 more<'));
    assert.ok(!/<a\b/.test(inside), `${lang}: no links in the list`);
    // 7. The whole email links to the report four times: cover, "read on the site", chart, button
    assert.equal(count(html, /analytics-view\.html\?slug=/g), 4, `${lang}: report links`);
    assert.ok(!/Для подписчиков|For members|Открыть разбор|Open the analysis/.test(html), `${lang}: no per-section labels`);
    assert.equal(count(html, /class="bf-btn-cell"/g), 1, `${lang}: one button`);
    assert.ok(html.includes(lang === 'ru' ? 'Новым читателям 14 дней бесплатно.' : 'New readers get the first 14 days free.'), `${lang}: access note for leads`);
    // 12. No marker in the HTML, alt <= 160
    for (const marker of MARKERS) assert.ok(!html.toLowerCase().includes(marker.toLowerCase()), `${lang}: marker "${marker}" in html`);
    const alts = [...html.matchAll(/ alt="([^"]*)"/g)].map(x => unesc(x[1]));
    assert.ok(alts.length >= 2 && alts.every(a => a.length > 0 && a.length <= 160), `${lang}: alt present and <= 160`);
    assert.ok(!/ alt=""/.test(html), `${lang}: no empty alt`);
    // 15. Links
    assert.ok(html.includes(`${lang === 'ru' ? 'https://belfed.ru' : 'https://belfed.com'}/members.html#email`), `${lang}: settings link`);
    assert.ok(html.includes(`${lang === 'ru' ? 'https://belfed.ru' : 'https://belfed.com'}/unsubscribe.html?token=`), `${lang}: unsubscribe link`);
    assert.ok(!html.includes('account.html') && !html.includes('supabase.co/functions/v1/email-unsubscribe'), `${lang}: old links`);
    assert.ok(!html.includes('t.me/BelfedBot'), `${lang}: no bot button`);
    assert.ok(html.includes(lang === 'ru' ? 'https://t.me/BelFedFreeRU' : 'https://t.me/BelFedFreeEN'), `${lang}: channel link`);
    assert.ok(html.includes('https://www.youtube.com/@belfed'), `${lang}: YouTube link`);
    assert.ok(!/x\.com|threads\.(net|com)|instagram\.com/.test(html), `${lang}: no links to X or Meta networks`);
    // 16. Token placeholder is substituted everywhere (subscribe link + language switch)
    assert.equal(count(html, /\{\{UNSUBSCRIBE_TOKEN\}\}/g), 2, `${lang}: placeholder in unsubscribe and language links`);
    assert.ok(!html.replaceAll('{{UNSUBSCRIBE_TOKEN}}', encodeURIComponent('abc/123+')).includes('{{UNSUBSCRIBE_TOKEN}}'));
    assert.ok(!html.includes('%7B%7B'), `${lang}: placeholder is not URL-encoded`);
    assert.ok(out.text.includes('{{UNSUBSCRIBE_TOKEN}}') && !out.text.includes('%7B%7B'), `${lang}: placeholder in text version`);
    // 17. Size
    assert.ok(Buffer.byteLength(html) < 16 * 1024, `${lang}: < 16 KB (${Buffer.byteLength(html)})`);
    // 4. HTML requirements (З4)
    assert.ok(html.includes('<meta name="color-scheme" content="light only">') && html.includes('<meta name="supported-color-schemes" content="light only">'));
    assert.ok(!/<script|position\s*:|display\s*:\s*(flex|grid)|background-image|@font-face|@import|<link/i.test(html), `${lang}: forbidden constructs`);
    assert.ok(/@media only screen and \(max-width:620px\)/.test(html) && /\.bf-h1 \{ font-size:24px/.test(html) && /\.bf-btn-cell \{ display:block/.test(html));
    assert.ok(count(html, /<img\b/g) >= 2);
    for (const img of html.match(/<img\b[^>]*>/g)) assert.ok(/ width="\d+"/.test(img) && /style="width:100%;max-width:\d+px;height:auto;display:block/.test(img) && / alt="[^"]+"/.test(img), `${lang}: img attributes: ${img.slice(0, 80)}`);
    assert.equal(count(html, /bgcolor="#0a0a0a"/g) >= 3, true, 'bgcolor on header, footer and primary button');
    assert.ok(/border-collapse:separate/.test(html) && /border-radius:4px/.test(html), 'buttons table');
    assert.ok(!/https?:\/\/[^"']*\.(woff2?|ttf)/i.test(html));
  }

  // Subject, title, date, rubric, reading time
  assert.equal(ru.subject, '[BelFed] Оценка без права на ошибку: опора на десятерых');
  assert.equal(en.subject, '[BelFed Analytics] Priced for Perfection, Anchored by Ten');
  assert.ok(ru.html.includes('<h1 class="bf-h1"') && ru.html.includes('>Оценка без права на ошибку: опора на десятерых</h1>'));
  assert.ok(!/ОЦЕНКА БЕЗ ПРАВА/.test(ru.html), 'title is not shown in caps');
  assert.ok(ru.html.includes('8 декабря 2026') && en.html.includes('December 8, 2026'));
  assert.ok(ru.html.includes('Еженедельная аналитика') && en.html.includes('Weekly Analytics'));
  assert.ok(/\d+ мин чтения/.test(ru.html) && /\d+ min read/.test(en.html));
  assert.ok(ru.html.includes('Читать на сайте') && en.html.includes('Read on the site'));
  assert.ok(ru.html.includes('Читать отчёт целиком') && !ru.html.includes('Открыть в Telegram'));
  assert.ok(en.html.includes('Read the full report') && !en.html.includes('Open in Telegram'));
  assert.ok(ru.html.includes('Материалы носят информационно-аналитический характер и не являются индивидуальной инвестиционной рекомендацией. BelFed не несёт ответственности за решения, принятые на основании этих данных. Прошлые результаты не гарантируют будущих.'), 'disclaimer text is unchanged');
  assert.ok(ru.preheader.length <= 150 && ru.preheader.startsWith('Десять компаний'));

  // 11. RU and EN differ only in texts and addresses: same structure
  const skeleton = html => html.replace(/>[^<]+</g, '><').replace(/(src|href|alt|lang|content)="[^"]*"/g, '$1=""').replace(/\s+/g, ' ');
  assert.equal(count(ru.html, /<tr[ >]/g), count(en.html, /<tr[ >]/g), 'same number of rows');
  assert.equal(count(ru.html, /<!-- \d/g), count(en.html, /<!-- \d/g), 'same number of blocks');
  assert.equal(skeleton(ru.html), skeleton(en.html), 'RU and EN skeletons are identical');

  // 3 (cover). Cover is a full-width linked image with the title as alt
  assert.ok(ru.html.includes('width="600"') && /<a href="https:\/\/belfed\.ru\/analytics-view\.html\?slug=2026-12-08-fixture"><img src="[^"]*1796750865591[^"]*" width="600" alt="Оценка без права на ошибку: опора на десятерых"/.test(ru.html));
  // alt of the chart with the 2 401 chars caption is cut after the source

  // ── Lint (13) ─────────────────────────────────────────────────
  const codes = w => w.map(x => `${x.level}:${x.code}`);
  for (const code of ['error:caption_too_long', 'error:caption_markers', 'error:caption_wrong_lang', 'warn:title_all_caps']) assert.ok(codes(ru.warnings).includes(code), `ru lint ${code}`);
  assert.ok(ru.warnings.find(w => w.code === 'caption_too_long').section === '04');
  assert.ok(ru.warnings.find(w => w.code === 'caption_wrong_lang').section === '07');
  assert.ok(codes(en.warnings).includes('error:caption_wrong_lang') && codes(en.warnings).includes('warn:chart_no_url_en'));
  assert.ok(!codes(en.warnings).includes('warn:title_all_caps'));
  assert.ok(ru.warnings.every(w => ['error', 'warn'].includes(w.level) && w.code && 'section' in w && w.message));
  const clean = await build('ru', { clean: true });
  assert.deepEqual(clean.warnings.filter(w => w.level === 'error'), [], 'clean fixture has no errors');
  assert.ok(!codes(clean.warnings).includes('warn:title_all_caps'));
  const cleanEn = await build('en', { clean: true });
  assert.deepEqual(plain(cleanEn.warnings), [], 'clean EN fixture has no warnings');
  // other lint codes
  const lint = (patch, lang = 'ru') => { email.l = { ...plain(email.report), ...patch }; email.lg = lang; return plain(run(email, 'lintReport(l, lg)')).map(w => w.code); };
  email.db = makeDb(rows({ clean: true })); email.lang = 'ru'; email.report = await run(email, 'fetchReport(db, "x", lang)');
  assert.ok(lint({ title_own: '' }).includes('empty_title'));
  assert.ok(lint({ sections: [] }).includes('no_sections'));
  assert.ok(!lint({ sections: plain(email.report).sections.map(s => ({ ...s, is_public: false })) }).includes('no_sections'), 'a fully closed report can be sent');
  const secs = plain(email.report).sections;
  assert.ok(lint({ sections: [{ ...secs[0], headline: '' }] }).includes('missing_headline'));
  assert.ok(lint({ sections: [{ ...secs[0], body: 'я'.repeat(2501) }] }).includes('body_too_long'));
  assert.ok(lint({ sections: [{ ...secs[0], body: 'Show me the rest' }] }).includes('caption_markers'));
  assert.ok(lint({ sections: [{ ...secs[0], headline: 'Заголовок · RU' }] }).includes('caption_markers'));
  assert.ok(lint({ sections: [{ ...secs[0], charts: [{ ...secs[0].charts[0], caption: 'x'.repeat(201) + ' я' }] }] }).includes('caption_too_long'));
  assert.ok(!lint({ sections: [{ ...secs[0], charts: [{ ...secs[0].charts[0], caption: 'я'.repeat(200) }] }] }).includes('caption_too_long'), '200 chars are allowed');
  assert.ok(lint({ sections: [{ ...secs[0], charts: [{ ...secs[0].charts[0], caption: 'Обычная подпись на русском языке' }] }] }, 'en').includes('caption_wrong_lang'));

  // ── Versions for premium and leads ────────────────────────────
  const SECRET = /SECRET-CLOSED/;
  const closeAll = data => { for (const sec of data.sections) { sec.is_public = false; sec.body_ru = 'SECRET-CLOSED-RU ' + sec.body_ru; sec.body_en = 'SECRET-CLOSED-EN ' + sec.body_en; } };
  const withPdf = data => { data.report.pdf_url_ru = data.report.pdf_url_en = 'https://files.invalid/report.pdf?a=1&b=2'; };
  for (const lang of ['ru', 'en']) {
    // Text and charts of closed sections never reach leads, in html or text
    const mixed = await build(lang, { closedBody: true, conclusion: true });
    assert.ok(!SECRET.test(mixed.html + mixed.text), `${lang}: closed text leaked`);
    const lead = await build(lang, { clean: true, conclusion: true }, 'leads', closeAll);
    assert.ok(!SECRET.test(lead.html + lead.text), `${lang}: fully closed report leaked`);
    assert.equal(count(lead.html, /<h2\b/g), 0, `${lang}: no story`);
    assert.equal(count(lead.html, /<img\b/g), 1, `${lang}: cover only, no closed charts`);
    assert.ok(lead.html.includes(lang === 'ru' ? 'Среди них:' : 'Among them:'));
    assert.deepEqual(lead.warnings.filter(w => w.level === 'error'), [], `${lang}: fully closed report is not blocked`);
    // Premium readers get a story even from a closed report and no line about access
    const prem = await build(lang, { clean: true, conclusion: true }, 'premium', closeAll);
    assert.equal(count(prem.html, /<h2\b/g), 1); assert.equal(count(prem.html, /SECRET-CLOSED/g), 2, `${lang}: story and takeaway`);
    assert.ok(!/14 дней|14 days|подписчикам|to subscribers/.test(prem.html + prem.text), `${lang}: no access note for premium`);
    // The PDF holds everything: premium button, no trace for leads of a report with closed sections
    const pdfPrem = await build(lang, {}, 'premium', withPdf);
    assert.equal(count(pdfPrem.html, /class="bf-btn-cell"/g), 2); assert.ok(pdfPrem.html.includes('report.pdf?a=1&amp;b=2'));
    const pdfLead = await build(lang, {}, 'leads', withPdf);
    assert.ok(!(pdfLead.html + pdfLead.text).includes('report.pdf'), `${lang}: PDF leaked to leads`);
    const pdfOpen = await build(lang, {}, 'leads', data => { withPdf(data); data.sections = data.sections.filter(x => x.is_public); });
    assert.ok(pdfOpen.html.includes('report.pdf') && !/14 дней|14 days/.test(pdfOpen.html), `${lang}: a fully open report keeps the PDF`);
  }
  // The open section is the story even when it is not the first one
  const picked = await build('ru', {}, 'premium', data => data.sections.forEach((x, i) => { x.is_public = i === 4; }));
  assert.ok(/<h2[^>]*>Одна только NVIDIA/.test(picked.html) && picked.html.includes('Рост S&amp;P 500 держится'));
  // List length and Russian plurals
  const cut = n => data => { data.sections = data.sections.slice(0, n); };
  assert.ok(!(await build('ru', {}, 'leads', cut(1))).html.includes('В выпуске'), 'single section: no list');
  const seven = await build('ru', {}, 'leads', cut(7));
  assert.equal(count(seven.html, />•</g), 6); assert.ok(!seven.html.includes('и ещё'), 'six others are listed in full');
  assert.deepEqual(plain(run(email, '[1,2,4,5,11,12,14,16,21,22,111].map(n => pluralRu(n,"1","2","5"))')), ['1', '2', '2', '5', '5', '5', '5', '5', '1', '2', '5']);
  // The named closed section without text (linked post) stays in the list
  const named = await build('ru', {}, 'leads', data => { data.sections = data.sections.filter((x, i) => i < 2 || !x.is_public); });
  assert.ok(named.html.includes('Структура тренда и наши ожидания по SMH'));
  // Junk caption becomes a short alt, markers never reach the reader
  const junk = await build('ru', {}, 'leads', data => { data.sections = data.sections.slice(3); });
  assert.ok(junk.html.includes('alt="Рентабельность (%): «Великолепная семёрка» против S&amp;P 493 (Источник: Apollo)"'));
  for (const marker of MARKERS) assert.ok(!junk.html.toLowerCase().includes(marker.toLowerCase()), `junk: marker "${marker}" in html`);
  const withEmpty = await build('ru', { emptyOpen: true });
  assert.ok(withEmpty.html.includes('В выпуске 11 разборов'), 'empty open section is not counted');
  // 5a. key takeaway
  const withConc = await build('ru', { conclusion: true });
  assert.ok(withConc.html.includes('Главный вывод') && withConc.html.includes('Рынок оплачивает идеальный сценарий'));
  assert.ok(/bgcolor="#3f6b4f"/.test(withConc.html));
  assert.equal(count(withConc.html, /<h2\b/g), 1);
  assert.ok(withConc.html.includes('В выпуске 11 разборов'), 'takeaway is not counted');

  // 10. No cover and no lead: no gaps, wordmark in the header
  const bare = await build('ru', { noCover: true, noLead: true });
  assert.ok(/BELFED_<span[^>]*>&nbsp;&nbsp;ANALYTICS<\/span>/.test(bare.html.split('<!-- 2. cover')[0]), 'wordmark in the header');
  assert.ok(!bare.html.split('<!-- 5. story')[0].includes('<img'), 'no cover image');
  assert.ok(!/<p [^>]*><\/p>/.test(bare.html) && !/<td[^>]*>\s*<\/td>/.test(bare.html), 'no empty cells or paragraphs');
  assert.equal(bare.html.split('<!-- 4. lead -->')[1].split('<!-- 5. story')[0].trim(), '', 'no lead block');
  assert.equal(bare.preheader, '');
  assert.ok(bare.html.includes('Еженедельная аналитика') && bare.html.includes('8 декабря 2026'));
  assert.ok(/<h1 class="bf-h1"/.test(bare.html) && count(bare.html, /<h2\b/g) === 1);
  assert.equal(count(bare.html, /<tr[ >]/g) > 10, true);

  // Report types
  for (const [type, ruLabel, enLabel] of [['daily', 'Дневная аналитика', 'Daily Analytics'], ['flash', 'Срочный обзор', 'Flash Note'], ['weekly', 'Еженедельная аналитика', 'Weekly Analytics']]) {
    for (const [lang, label] of [['ru', ruLabel], ['en', enLabel]]) {
      const data = rows({}); data.report.report_type = type; email.db = makeDb(data); email.lang = lang;
      email.report = await run(email, 'fetchReport(db, "x", lang)');
      assert.equal(email.report.report_type, type);
      assert.ok(plain(run(email, 'renderEmail(report, lang, "{{UNSUBSCRIBE_TOKEN}}")')).html.includes(label), `${type}/${lang}`);
    }
  }
  { const data = rows({}); data.report.report_type = 'other'; email.db = makeDb(data); email.lang = 'ru'; email.report = await run(email, 'fetchReport(db, "x", lang)'); assert.equal(email.report.report_type, 'daily'); }

  // Several charts in one section: all, 12 px apart; escaping; unsafe URLs
  { const data = rows({}); const ch = data.sections[0].chart_images[0];
    data.sections[0].chart_images = [ch, { ...ch, url: ch.url + '?b=1&c=2' }, { ...ch, url: 'javascript:alert(1)' }];
    data.report.title_ru = 'Тест <script>alert(1)</script> & "кавычки"'; data.sections[0].headline_ru = 'Заголовок <b>x</b>';
    email.db = makeDb(data); email.lang = 'ru'; email.report = await run(email, 'fetchReport(db, "x", lang)');
    const o = plain(run(email, 'renderEmail(report, lang, "tok/en+1")'));
    assert.ok(!o.html.includes('<script') && !o.html.includes('<b>x</b>') && !o.html.includes('javascript:'));
    assert.ok(o.html.includes('&lt;script&gt;') && o.html.includes('?b=1&amp;c=2'));
    assert.equal(count(o.html, /padding:12px 40px 0 40px;"><a href="[^"]*"><img/g), 1, 'second chart 12 px below the first');
    assert.equal(count(o.html, /padding:4px 40px 0 40px;"><a href="[^"]*"><img/g), 1);
    assert.ok(o.html.includes('unsubscribe.html?token=tok%2Fen%2B1') && !o.html.includes('{{UNSUBSCRIBE_TOKEN}}'), 'explicit token is URL-encoded'); }

  // Text version (З6)
  assert.ok(ru.text.startsWith('Оценка без права на ошибку: опора на десятерых\n'));
  assert.ok(ru.text.includes('Десять компаний обеспечивают') && ru.text.includes('Рост S&P 500 держится') && ru.text.includes('- До 70% ожидаемого роста') && ru.text.includes('- и ещё 5') && !ru.text.includes('\n\n\n'));
  assert.ok(ru.text.includes('https://belfed.ru/analytics-view.html?slug=2026-12-08-fixture') && ru.text.includes('Отписаться: https://belfed.ru/unsubscribe.html?token='));
  assert.ok(en.text.includes('Unsubscribe: https://belfed.com/unsubscribe.html?token=') && !/<[a-z]/.test(en.text));
  assert.ok(!MARKERS.some(m => ru.text.includes(m)));

  // fetchReport selects what the template needs
  { const cols = []; const spy = { from: t => ({ select: c => { cols.push(c); return { eq: () => t === 'analytics_reports' ? { single: async () => ({ data: rows().report }) } : { order: async () => ({ data: rows().sections }) } }; } }) };
    email.db = spy; await run(email, 'fetchReport(db, "x", "ru")');
    assert.ok(cols[1].includes('is_public') && cols[1].includes('linked_post_id'));
    email.db = makeDb(rows({ noCover: true })); const rep = plain(await run(email, 'fetchReport(db, "x", "ru")'));
    assert.equal(rep.sections.find(s => !s.is_public).is_linked, true); assert.equal(rep.sections[0].is_public, true); assert.equal(rep.sections[0].is_linked, false); }

  // Handler: response format
  { const handlerCtx = load('analytics-email-render', { createClient: () => makeDb(rows({ clean: true })) });
    const res = await handlerCtx.handler(new Request('https://t/', { method: 'POST', body: JSON.stringify({ report_id: 'fixture-report', language: 'en' }) }));
    const j = await res.json();
    assert.equal(j.ok, true);
    for (const k of ['html', 'subject', 'preheader', 'text', 'warnings']) assert.ok(k in j, `response has ${k}`);
    assert.ok(Array.isArray(j.warnings));
    assert.ok(!j.html.includes('%7B%7B'));
    // Premium text only for calls with the service key
    const closed = rows({ clean: true }); closeAll(closed);
    const gated = load('analytics-email-render', { createClient: () => makeDb(closed) });
    const ask = async auth => (await (await gated.handler(new Request('https://t/', { method: 'POST', headers: auth ? { authorization: auth } : {}, body: JSON.stringify({ report_id: 'x', segment: 'premium' }) }))).json()).html;
    assert.ok(!SECRET.test(await ask()) && !SECRET.test(await ask('Bearer someone')), 'public call never gets closed text');
    assert.ok(SECRET.test(await ask('Bearer test')), 'server call gets the premium version');
    const bad = await handlerCtx.handler(new Request('https://t/', { method: 'POST', body: '{}' }));
    assert.equal(bad.status, 400); }

  // ── analytics-email-send (14, З5, З6) ─────────────────────────
  // The report row and the sent log live between calls, so retries can be checked end to end.
  async function sendScenario(fixtureOptions, body, opt = {}) {
    const data = rows(fixtureOptions);
    const renderCtx = load('analytics-email-render', { createClient: () => makeDb(data) });
    const brevo = []; const writes = []; const notices = []; let renderCalls = 0;
    const report = opt.report || { id: 'fixture-report', slug: 's', title_ru: 'Отчёт <A&B>', status: 'published', email_send_to_premium: false, email_send_to_leads: true, email_sent_at: null, email_dispatch_claimed_at: null, email_dispatch_attempts: 0, email_dispatch_error: null };
    const log = opt.log || [];
    const subs = opt.subs || [
      { id: 's1', email: 'reader-ru@mail.invalid', language: 'ru', segment: 'leads', unsubscribe_token: 'fake-token-ru/1', profile_id: null, bounce_count: 0 },
      { id: 's2', email: 'reader-en@mail.invalid', language: 'en', segment: 'leads', unsubscribe_token: 'fake-token-en+2', profile_id: null, bounce_count: 0 },
    ];
    const chain = res => { const o = { then: (f, r) => Promise.resolve(res).then(f, r) }; for (const m of ['eq', 'in', 'is', 'not', 'order', 'limit', 'select', 'maybeSingle', 'single']) o[m] = () => o; return o; };
    const db = { from: table => ({
      select: cols => {
        if (table === 'analytics_reports') return chain({ data: { ...report } });
        if (table === 'email_subscribers') return chain({ data: subs });
        if (table === 'email_sends') return chain(opt.logUnavailable ? { data: null, error: { message: 'x' } } : { data: log.filter(r => r.status === 'sent') });
        if (table === 'profiles' && cols === 'telegram_id') return chain({ data: { telegram_id: 777 } });
        return chain({ data: [] });
      },
      insert: async r => { writes.push([table, 'insert']); if (opt.insertFails) return { error: { message: 'insert failed' } }; log.push(r); return {}; },
      update: patch => {
        writes.push([table, 'update', patch]);
        let claim = false;
        const o = { eq: () => o, or: () => { claim = true; return o; }, select: () => o, maybeSingle: () => o,
          then: (f, r) => {
            const busy = claim && report.email_dispatch_claimed_at && Date.now() - Date.parse(report.email_dispatch_claimed_at) < 15 * 60000;
            if (!busy) Object.assign(report, patch);
            return Promise.resolve({ data: busy ? null : { id: report.id } }).then(f, r);
          } };
        return o;
      },
    }) };
    const send = load('analytics-email-send', {
      createClient: () => db,
      fetch: async (url, init) => {
        if (String(url).includes('/functions/v1/analytics-email-render')) { renderCalls++; return renderCtx.handler(new Request(url, init)); }
        if (String(url).includes('api.telegram.org')) { notices.push(JSON.parse(init.body)); return new Response(JSON.stringify({ ok: true }), { status: 200 }); }
        if (String(url).includes('api.brevo.com')) {
          const mail = JSON.parse(init.body);
          if ((opt.brevoFailsFor || []).includes(mail.to[0].email)) return new Response('bad key for ' + mail.to[0].email, { status: 401 });
          brevo.push(mail); return new Response(JSON.stringify({ messageId: 'msg-' + brevo.length }), { status: 201 });
        }
        throw new Error('Unexpected external request: ' + url);
      },
    });
    const res = await send.handler(new Request('https://t/', { method: 'POST', headers: { authorization: 'Bearer test', 'content-type': 'application/json' }, body: JSON.stringify({ report_id: 'fixture-report', ...body }) }));
    return { status: res.status, json: await res.json(), brevo, writes, renderCalls, notices, report, log };
  }

  // Live send, data with defects: 422, nothing sent, nothing written
  const blocked = await sendScenario({}, {});
  assert.equal(blocked.status, 422);
  assert.equal(blocked.json.ok, false);
  assert.equal(blocked.json.error, 'content_lint');
  assert.ok(blocked.json.warnings.some(w => w.level === 'error' && w.code === 'caption_too_long' && w.language === 'ru'));
  assert.ok(blocked.json.warnings.some(w => w.code === 'caption_wrong_lang' && w.language === 'en'));
  assert.equal(blocked.brevo.length, 0, 'no Brevo request when lint fails');
  assert.ok(blocked.writes.every(w => w[0] === 'analytics_reports'), 'nothing is logged as sent when lint fails');
  assert.equal(blocked.report.email_sent_at, null, 'a blocked report is not marked as sent');
  assert.equal(blocked.report.email_dispatch_claimed_at, null, 'manual claim is released');
  assert.equal(blocked.notices.length, 0, 'the editor shows the error, no Telegram for a manual send');
  assert.equal(blocked.renderCalls, 2, 'both languages are rendered for the check');
  // ignore_lint:true lets it through, with text and personalised token
  const forced = await sendScenario({}, { ignore_lint: true });
  assert.equal(forced.status, 200);
  assert.equal(forced.json.ok, true);
  assert.equal(forced.json.sent, 2);
  assert.equal(forced.brevo.length, 2);
  assert.equal(forced.json.lint_ignored, true);
  const ruMail = forced.brevo.find(b => b.to[0].email === 'reader-ru@mail.invalid');
  assert.ok(!ruMail.htmlContent.includes('{{UNSUBSCRIBE_TOKEN}}') && !ruMail.textContent.includes('{{UNSUBSCRIBE_TOKEN}}'), 'token is substituted in html and text');
  assert.ok(ruMail.htmlContent.includes('https://belfed.ru/unsubscribe.html?token=fake-token-ru%2F1') && ruMail.textContent.includes('https://belfed.ru/unsubscribe.html?token=fake-token-ru%2F1'));
  assert.ok(ruMail.htmlContent.includes('email-set-language?token=fake-token-ru%2F1&amp;lang=en'));
  assert.ok(ruMail.textContent.length > 200 && !/<[a-z]/.test(ruMail.textContent));
  assert.equal(ruMail.sender.email, 'noreply@belfed.com'); assert.equal(ruMail.replyTo.email, 'contact@belfed.com');
  assert.ok(ruMail.headers['List-Unsubscribe'].includes('/functions/v1/email-unsubscribe?token=fake-token-ru%2F1'), 'List-Unsubscribe header unchanged');
  assert.ok(forced.writes.some(w => w[0] === 'email_sends'));
  // Clean data goes out without the override
  const ok = await sendScenario({ clean: true }, {});
  assert.equal(ok.status, 200);
  assert.equal(ok.json.sent, 2);
  assert.ok(!('lint_ignored' in ok.json));
  assert.deepEqual(ok.json.warnings.filter(w => w.level === 'error'), []);
  // ignore_lint must be a real boolean true
  assert.equal((await sendScenario({}, { ignore_lint: 'true' })).status, 422);
  // Test send always goes out and returns warnings
  const test = await sendScenario({}, { test_email: 'preview@mail.invalid', language: 'ru' });
  assert.equal(test.status, 200);
  assert.equal(test.json.test, true);
  assert.equal(test.brevo.length, 1);
  assert.ok(test.json.warnings.some(w => w.code === 'caption_too_long'));
  assert.ok(test.brevo[0].subject.startsWith('[TEST] [BelFed] '));
  assert.ok(test.brevo[0].textContent && test.brevo[0].htmlContent.includes('unsubscribe.html?token=test-preview'));
  assert.deepEqual(test.writes, []);
  const testEn = await sendScenario({}, { test_email: 'preview@mail.invalid', language: 'en' });
  assert.equal(testEn.status, 200); assert.equal(testEn.brevo.length, 1);
  // ── Automatic dispatch (v15) ──
  const claimed = (attempt) => ({ id: 'fixture-report', slug: 's', title_ru: 'Отчёт <A&B>', status: 'published', email_send_to_premium: false, email_send_to_leads: true, email_sent_at: null, email_dispatch_claimed_at: new Date().toISOString(), email_dispatch_attempts: attempt, email_dispatch_error: null });
  { // Success: sends, then marks
    const r = await sendScenario({ clean: true }, { source: 'cron', attempt: 1 }, { report: claimed(1) });
    assert.equal(r.json.sent, 2); assert.equal(r.brevo.length, 2);
    assert.ok(r.report.email_sent_at); assert.equal(r.report.email_dispatch_error, null); assert.equal(r.notices.length, 0);
    const again = await sendScenario({ clean: true }, { source: 'cron', attempt: 1 }, { report: r.report, log: r.log });
    assert.equal(again.brevo.length, 0, 'no duplicates after a complete send'); }
  { // Lint block: not marked, attempts stopped, owner told what to fix
    const r = await sendScenario({}, { source: 'cron', attempt: 1 }, { report: claimed(1) });
    assert.equal(r.status, 422); assert.equal(r.brevo.length, 0); assert.equal(r.report.email_sent_at, null);
    assert.equal(r.report.email_dispatch_attempts, 4); assert.equal(r.report.email_dispatch_claimed_at, null);
    assert.match(r.report.email_dispatch_error, /^content_lint: /);
    assert.equal(r.notices.length, 1); assert.equal(r.notices[0].chat_id, 777);
    assert.ok(r.notices[0].text.includes('Отчёт &lt;A&amp;B&gt;')); }
  { // Partial failure: not marked; the retry reaches only the missing reader
    const r = await sendScenario({ clean: true }, { source: 'cron', attempt: 1 }, { report: claimed(1), brevoFailsFor: ['reader-en@mail.invalid'] });
    assert.equal(r.json.sent, 1); assert.equal(r.json.failed, 1); assert.equal(r.report.email_sent_at, null);
    assert.equal(r.report.email_dispatch_error, 'brevo 401: 1 failed, 1 sent', 'no address in the stored error');
    const retry = await sendScenario({ clean: true }, { source: 'cron', attempt: 2 }, { report: r.report, log: r.log });
    assert.deepEqual(retry.brevo.map(m => m.to[0].email), ['reader-en@mail.invalid']); assert.ok(retry.report.email_sent_at); }
  { // Attempt 4: only a notice
    const r = await sendScenario({ clean: true }, { source: 'cron', attempt: 4 }, { report: { ...claimed(4), email_dispatch_error: 'brevo 401: 2 failed, 0 sent' } });
    assert.equal(r.brevo.length, 0); assert.equal(r.json.error, 'attempts_exhausted'); assert.equal(r.notices.length, 1);
    assert.ok(r.notices[0].text.includes('brevo 401')); assert.equal(r.report.email_sent_at, null); assert.equal(r.report.email_dispatch_claimed_at, null); }
  { // A manual send during a running one is refused
    const r = await sendScenario({ clean: true }, {}, { report: claimed(1) });
    assert.equal(r.status, 409); assert.equal(r.json.error, 'send_in_progress'); assert.equal(r.brevo.length, 0); }
  { // Sent log unavailable: nothing goes out blindly
    const r = await sendScenario({ clean: true }, { source: 'cron', attempt: 1 }, { report: claimed(1), logUnavailable: true });
    assert.equal(r.status, 500); assert.equal(r.brevo.length, 0); assert.equal(r.report.email_sent_at, null); assert.equal(r.report.email_dispatch_error, 'sent log unavailable'); }
  { // Accepted by Brevo but not logged, plus one failure: closed, no blind retry
    const r = await sendScenario({ clean: true }, { source: 'cron', attempt: 1 }, { report: claimed(1), insertFails: true, brevoFailsFor: ['reader-en@mail.invalid'] });
    assert.ok(r.report.email_sent_at); assert.equal(r.notices.length, 1); }
  { // Each reader gets the version of their audience; test follows the audiences of the report
    const subs = [['p', 'premium'], ['l', 'leads']].map(([id, segment]) => ({ id, email: `${id}@mail.invalid`, language: 'ru', segment, unsubscribe_token: id, profile_id: null, bounce_count: 0 }));
    const both = { ...claimed(1), email_send_to_premium: true };
    const r = await sendScenario({ clean: true }, { source: 'cron', attempt: 1 }, { report: both, subs });
    const html = id => r.brevo.find(m => m.to[0].email === `${id}@mail.invalid`).htmlContent;
    assert.equal(r.renderCalls, 4); assert.ok(!html('p').includes('14 дней') && html('l').includes('14 дней'));
    const t1 = await sendScenario({ clean: true }, { test_email: 'x@mail.invalid' }, { report: { ...both } });
    const t2 = await sendScenario({ clean: true }, { test_email: 'x@mail.invalid' });
    assert.ok(!t1.brevo[0].htmlContent.includes('14 дней') && t2.brevo[0].htmlContent.includes('14 дней'));
    const dup = await sendScenario({}, {}, { report: { ...claimed(1), email_send_to_premium: true, email_dispatch_claimed_at: null }, subs });
    const keys = dup.json.warnings.map(w => [w.language, w.code, w.section, w.message].join('|'));
    assert.equal(new Set(keys).size, keys.length, 'warnings are not repeated per audience'); }
  // Unauthorized call is still refused
  { const send = load('analytics-email-send', { createClient: () => ({}) });
    const r = await send.handler(new Request('https://t/', { method: 'POST', body: JSON.stringify({ report_id: 'x' }) }));
    assert.equal(r.status, 401); }

  console.log('Email template: helpers, lint, premium/leads versions, closed and empty sections, RU/EN structure, links, token, size, send gate (422 / ignore_lint / test), textContent: PASS');
})().catch(e => { console.error(e); process.exit(1); });
