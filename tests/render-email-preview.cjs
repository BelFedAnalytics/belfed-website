// Renders the invented fixture through analytics-email-render and writes the HTML previews.
//   node tests/render-email-preview.cjs [outDir] [--shots]
// Files: preview-ru.html, preview-en.html (digest, FULL_SECTIONS default),
//        preview-ru-full.html, preview-en-full.html (all sections in full, with a key takeaway),
//        preview-ru-bare.html (no cover, no lead).
// --shots additionally takes PNG screenshots at 700 and 390 px with headless Chrome
// (window heights are generous, so PNGs may have an empty tail; path in CHROME_BIN, or the Playwright headless shell from ~/.cache/ms-playwright).
const fs = require('node:fs');
const vm = require('node:vm');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const ts = require(process.env.TYPESCRIPT_PATH || 'typescript');
const { rows, makeDb } = require('./fixtures/email-report.cjs');

const args = process.argv.slice(2);
const shots = args.includes('--shots');
const outDir = path.resolve(args.find(a => !a.startsWith('--')) || path.join(__dirname, 'email-preview'));
fs.mkdirSync(outDir, { recursive: true });

const source = fs.readFileSync('supabase/functions/analytics-email-render/index.ts', 'utf8').replace(/^import .*;\s*$/gm, '');
const js = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
const ctx = vm.createContext({
  Deno: { env: { get: k => k === 'SUPABASE_URL' ? 'https://obujqvqqmyfcfflhqvud.supabase.co' : 'test' }, serve: () => {} },
  createClient: () => ({}), Response, Request, URL, URLSearchParams, TextEncoder, console, fetch: () => { throw Error('no network'); },
});
vm.runInContext(js, ctx);

async function render(lang, options, fullSections) {
  ctx.db = makeDb(rows(options)); ctx.lang = lang; ctx.opts = fullSections ? { fullSections } : {};
  ctx.report = await vm.runInContext('fetchReport(db, "fixture-report", lang)', ctx);
  return JSON.parse(JSON.stringify(vm.runInContext('renderEmail(report, lang, "{{UNSUBSCRIBE_TOKEN}}", opts)', ctx)));
}

(async () => {
  const jobs = [
    ['preview-ru.html', 'ru', {}, undefined], ['preview-en.html', 'en', {}, undefined],
    ['preview-ru-full.html', 'ru', { conclusion: true }, 99], ['preview-en-full.html', 'en', { conclusion: true }, 99],
    ['preview-ru-bare.html', 'ru', { noCover: true, noLead: true, conclusion: true }, undefined],
  ];
  const written = [];
  for (const [file, lang, options, full] of jobs) {
    const out = await render(lang, options, full);
    // Preview only: put visible sample links instead of the placeholder.
    const html = out.html.replaceAll('{{UNSUBSCRIBE_TOKEN}}', 'preview-token');
    fs.writeFileSync(path.join(outDir, file), html);
    written.push(file);
    console.log(`${file}: ${Buffer.byteLength(html)} bytes, warnings: ${out.warnings.map(w => w.level + ':' + w.code).join(', ') || 'none'}`);
  }
  if (shots) {
    const chrome = process.env.CHROME_BIN || path.join(os.homedir(), '.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell');
    if (!fs.existsSync(chrome)) { console.error('Chrome not found, set CHROME_BIN'); process.exit(1); }
    for (const file of written) for (const [w, h] of (file.includes('-full') ? [[700, 9500], [390, 10000]] : [[700, 3000], [390, 3400]])) {
      // The window is taller than the email on purpose; trim the empty tail of the PNG if needed.
      const png = path.join(outDir, file.replace('.html', `-${w}.png`));
      execFileSync(chrome, ['--headless', '--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=2', `--window-size=${w},${h}`, '--virtual-time-budget=10000', `--screenshot=${png}`, 'file://' + path.join(outDir, file)], { stdio: 'ignore' });
      console.log('screenshot', path.basename(png));
    }
  }
})().catch(e => { console.error(e); process.exit(1); });
