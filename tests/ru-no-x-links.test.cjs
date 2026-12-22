// belfed.ru has no links to X; belfed.com (rendered by the same code) keeps them.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const ts = require(process.env.TYPESCRIPT_PATH || 'typescript');
const X = /https?:\/\/(www\.)?(x|twitter)\.com\//;

// Hand-written RU pages. Trade history cards keep links to the original posts, so the JSON is not checked.
const pages = ['index.html', ...['learn', 'ru'].flatMap(d => fs.readdirSync(d).filter(f => f.endsWith('.html')).map(f => path.join(d, f)))];
for (const page of pages) assert.ok(!X.test(fs.readFileSync(page, 'utf8')), `${page}: no links to X`);

// Shared footer: RU without X, EN with X.
const footer = fs.readFileSync('belfed-site-footer.js', 'utf8');
assert.ok(/if \(!ru\) community\.push\(\['https:\/\/x\.com\//.test(footer) && footer.match(/x\.com/g).length === 1, 'footer: X only for EN');

// Research archive and report pages.
const strip = f => fs.readFileSync(`supabase/functions/research-render/${f}`, 'utf8').replace(/^import .*;\s*$/gm, '').replace(/^export /gm, '');
const js = ts.transpileModule(strip('styles.ts') + '\n' + strip('index.ts'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
const ctx = vm.createContext({
  Deno: { env: { get: () => 'https://obujqvqqmyfcfflhqvud.supabase.co' }, serve() {} },
  createClient() {}, Response, Request, URL, URLSearchParams, TextEncoder, console,
});
vm.runInContext(js, ctx);
ctx.report = { id: 't', slug: 't', title_ru: 'Тест', title_en: 'Test', report_date: '2026-12-01' };
ctx.sections = [{ position: 0, is_public: true, headline_ru: 'А', headline_en: 'A', body_ru: 'текст', body_en: 'text' }];
for (const lang of ['ru', 'en']) for (const call of [`renderIndex('${lang}', [])`, `renderReport('${lang}', report, sections, [])`]) {
  const html = vm.runInContext(call, ctx);
  assert.equal(X.test(html), lang === 'en', call);
  assert.ok(html.includes('https://t.me/'), `${call}: Telegram stays`);
}
console.log(`RU pages without X links (${pages.length}), footer, research archive and report, EN unchanged: PASS`);
