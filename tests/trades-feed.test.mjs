// trades-feed: access filter and CSV writer, on synthetic rows only.
//
// The function is the only reader of the trade ledger. Without a member session
// it must return the header and closed trades, nothing else. These tests pin the
// deny-by-default rule and the CSV dialect the page parsers rely on.
//
// Run: node --test tests/trades-feed.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  COLS, PUBLIC_HIDDEN_ROWS, TABS, FeedLayoutError,
  resolveTab, padRows, headerEnd, isPublicStatus, filterRows, toCsv,
} from '../supabase/functions/trades-feed/feed.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

// Synthetic tab in the shape the Sheets API returns: short rows, [] for blanks.
const banner = ['Synthetic ledger'];
const labels = ['Number', 'Ticker', 'Direction', 'Status', 'Entry Date', 'Exit Date', 'Entry', 'Risk', 'Exit', 'Result', 'TVlink'];
const row = (n, ticker, status, extra = {}) => {
  const r = [String(n), ticker, 'Long', status, '01.02.2026', status.trim().toLowerCase() === 'closed' ? '05.02.2026' : '', '100', '1', '110', '1,5', ''];
  for (const [i, v] of Object.entries(extra)) { while (r.length <= +i) r.push(''); r[+i] = v; }
  return r;
};
const sheet = () => padRows([
  banner, [], labels,
  row(1, 'AAA', 'Closed'),
  row(2, 'BBB', 'Open', { 14: 'Yes' }),
  row(3, 'CCC', 'Partially closed'),
  [],
  row(4, 'DDD', 'Merged'),
  row(5, 'EEE', '  cLoSeD  '),
  row(6, 'FFF', ''),
  row(7, 'GGG', 'Pending review'),
  row(8, 'HHH', 'CLOSED'),
  ['', '', '', '', '', '', '', '', '', 'Total', '12,5'],
]);
const tickers = (rows) => rows.map((r) => r[1]).filter((t) => t && t !== 'Ticker');

test('padRows: every row becomes exactly 27 string cells', () => {
  const rows = padRows([['a'], [], null, [1, null, undefined, 'x'], new Array(40).fill('z')]);
  assert.equal(rows.length, 5);
  for (const r of rows) { assert.equal(r.length, COLS); for (const c of r) assert.equal(typeof c, 'string'); }
  assert.deepEqual(rows[3].slice(0, 4), ['1', '', '', 'x']);
  assert.deepEqual(padRows(undefined), []);
  assert.deepEqual(padRows({ not: 'rows' }), []);
});

test('public mode: header kept, only closed trades after it', () => {
  const out = filterRows(sheet(), 'public');
  assert.deepEqual(out.slice(0, 3), sheet().slice(0, 3), 'header block is passed through unchanged');
  assert.deepEqual(tickers(out), ['AAA', 'EEE', 'HHH']);
  assert.equal(out.length, 6);
  for (const r of out.slice(3)) assert.equal(r[3].trim().toLowerCase(), 'closed');
});

test('public mode: status is compared after trim and lowercase', () => {
  for (const s of ['closed', 'Closed', 'CLOSED', ' closed', 'closed \t', '\nClosed\n']) assert.equal(isPublicStatus(s), true, JSON.stringify(s));
});

test('public mode denies by default: anything that is not exactly "closed" is hidden', () => {
  for (const s of ['', ' ', 'Open', 'open', 'Partially closed', 'partially_closed', 'Merged', 'Closed?', 'Closed (partial)',
    'not closed', 'closed early', 'Закрыта', 'Pending review', 'c l o s e d', null, undefined, 0, false]) {
    assert.equal(isPublicStatus(s), false, JSON.stringify(s));
  }
  const odd = padRows([labels, row(1, 'NEW', 'Some status nobody has seen before'), row(2, 'OK', 'Closed')]);
  assert.deepEqual(tickers(filterRows(odd, 'public')), ['OK']);
});

test('the mode itself is deny by default: only the exact string "full" lifts the filter', () => {
  const expected = filterRows(sheet(), 'public');
  for (const mode of [undefined, null, '', 'Full', 'FULL', 'member', 'admin', true, 1, {}]) {
    assert.deepEqual(filterRows(sheet(), mode), expected, 'mode ' + JSON.stringify(mode));
  }
});

test('full mode: every row, untouched and in order', () => {
  const rows = sheet();
  const out = filterRows(rows, 'full');
  assert.deepEqual(out, rows);
  assert.deepEqual(tickers(out), ['AAA', 'BBB', 'CCC', 'DDD', 'EEE', 'FFF', 'GGG', 'HHH']);
  assert.equal(out[4][14], 'Yes', 'member-only columns survive in full mode');
});

test('public mode: service rows, blanks and totals after the header are dropped', () => {
  const out = filterRows(sheet(), 'public');
  assert.equal(out.some((r) => r[9] === 'Total'), false);
  assert.equal(out.slice(3).some((r) => r.every((c) => c === '')), false);
});

test('public mode: a trade typed above the label row cannot leak as "header"', () => {
  const rows = padRows([banner, row(9, 'LEAK', 'Open'), labels, row(1, 'AAA', 'Closed')]);
  const out = filterRows(rows, 'public');
  assert.equal(JSON.stringify(out).includes('LEAK'), false);
  assert.equal(out.length, 4);
  assert.deepEqual(out[2], rows[2]);
});

test('public mode: a row above the label row passes only when ticker, direction and status are all empty', () => {
  const note = ['Updated daily', '', '', '', '', '', '', '', '', '', 'Totals', '12,5'];   // text in A and K+ only
  const cases = [
    ['ticker only', ['', 'LEAK', '', '']],
    ['direction only', ['', '', 'LEAKDIR', '']],
    ['status only', ['', '', '', 'Open']],
    ['status "closed"', ['7', 'LEAK', 'Long', 'Closed', '01.02.2026']],
    ['status spelled like the label', ['7', 'LEAK', 'Long', 'Status']],
    ['empty status, trade cells filled', ['7', 'LEAK', 'Long', '', '01.02.2026', '', '100']],
    ['whitespace status', ['7', 'LEAK', 'Short', '   ']],
  ];
  for (const [name, above] of cases) {
    const rows = padRows([banner, note, above, labels, row(1, 'AAA', 'Closed'), row(2, 'BBB', 'Open')]);
    const out = filterRows(rows, 'public');
    assert.equal(/LEAK/.test(JSON.stringify(out)), false, name);
    assert.equal(out.length, 5, name);
    assert.deepEqual(out[0], rows[0], name + ': banner row unchanged');
    assert.deepEqual(out[1], rows[1], name + ': row with text in A and K+ unchanged');
    assert.equal(out[2].every((c) => c === ''), true, name + ': replaced by an empty row');
    assert.deepEqual(out[3], rows[3], name + ': label row unchanged');
    assert.deepEqual(tickers(out), ['AAA'], name);
    assert.deepEqual(filterRows(rows, 'full'), rows, name + ': full mode untouched');
  }
});

test('public mode refuses to guess when the label row is missing', () => {
  assert.throws(() => filterRows(padRows([banner, row(1, 'AAA', 'Closed'), row(2, 'BBB', 'Open')]), 'public'), FeedLayoutError);
  assert.throws(() => filterRows([], 'public'), FeedLayoutError);
  const late = padRows([...new Array(12).fill([]), labels, row(1, 'AAA', 'Closed')]);
  assert.equal(headerEnd(late), -1);
  assert.throws(() => filterRows(late, 'public'), FeedLayoutError);
});

test('hidden-row switch: "drop" is the default, "blank" keeps sheet row positions', () => {
  assert.equal(PUBLIC_HIDDEN_ROWS, 'drop');
  const rows = sheet();
  const out = filterRows(rows, 'public', 'blank');
  assert.deepEqual(tickers(out), ['AAA', 'EEE', 'HHH']);
  assert.equal(out[3][1], 'AAA');
  assert.equal(out[8][1], 'EEE', 'row index is preserved');
  assert.equal(out[11][1], 'HHH');
  assert.equal(out.length, 12, 'trailing hidden rows are trimmed');
  for (const i of [4, 5, 6, 7, 9, 10]) assert.equal(out[i].every((c) => c === ''), true);
  const openAtEnd = padRows([labels, row(1, 'AAA', 'Closed'), row(2, 'BBB', 'Open')]);
  assert.equal(filterRows(openAtEnd, 'public', 'blank').length, 2, 'a new open trade at the bottom leaves no trace');
});

test('public output never contains a cell of a hidden row', () => {
  const rows = padRows([labels,
    row(1, 'SECRETOPEN', 'Open', { 6: '4242.42', 10: 'https://example.test/open-idea', 20: 'member note' }),
    row(2, 'PUB', 'Closed')]);
  for (const hidden of ['drop', 'blank']) {
    const csv = toCsv(filterRows(rows, 'public', hidden));
    for (const s of ['SECRETOPEN', '4242.42', 'open-idea', 'member note']) assert.equal(csv.includes(s), false, s);
    assert.equal(csv.includes('PUB'), true);
  }
});

// Minimal RFC 4180 reader, written independently of the page parsers.
function readCsv(text) {
  const rows = []; let r = [], cur = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true;
    else if (c === ',') { r.push(cur); cur = ''; }
    else if (c === '\n') { r.push(cur); rows.push(r); r = []; cur = ''; }
    else cur += c;
  }
  r.push(cur); rows.push(r);
  return rows;
}

test('CSV: every field quoted, quotes doubled, commas and line breaks stay inside the cell', () => {
  const rows = padRows([labels,
    row(1, 'AAA', 'Closed', { 11: 'He said "sell", then\nbought again', 12: 'a,b;c', 13: ' padded ', 15: 'line1\r\nline2' })]);
  const csv = toCsv(rows);
  assert.equal(csv.endsWith('\n'), false, 'no trailing newline (same as the old export)');
  assert.equal(csv.charCodeAt(0) === 0xFEFF, false, 'no BOM');
  assert.match(csv.split('\n')[0], /^"Number","Ticker","Direction","Status"/);
  assert.equal(csv.includes('"He said ""sell"", then\nbought again"'), true);
  const back = readCsv(csv);
  assert.equal(back.length, 2, 'a line break inside a cell does not split the record');
  assert.deepEqual(back, rows, 'round trip is lossless');
  for (const r of back) assert.equal(r.length, COLS);
});

test('CSV: empty cells are written as "" and an empty table is an empty string', () => {
  assert.equal(toCsv([['', 'x', '']]), '"","x",""');
  assert.equal(toCsv([]), '');
  assert.equal(toCsv([[null, undefined, 0]]), '"","","0"');
});

test('resolveTab: gid and tab select the two known tabs, everything else is rejected', () => {
  const q = (s) => resolveTab(new URLSearchParams(s));
  assert.equal(q('gid=0'), TABS.equities);
  assert.equal(q('gid=1219794768'), TABS.crypto);
  assert.equal(q('tab=equities'), TABS.equities);
  assert.equal(q('tab=crypto'), TABS.crypto);
  assert.equal(q('gid=0&tab=equities'), TABS.equities);
  for (const bad of ['', 'gid=', 'gid=1', 'gid=00', 'gid=0x0', 'gid=-0', 'gid=1219794768%20', 'tab=', 'tab=Crypto', 'tab=__proto__',
    'tab=constructor', 'tab=toString', 'gid=0&tab=crypto', 'gid=0&tab=nope', 'gid=9&tab=crypto', 'sheet=0',
    // a repeated parameter is rejected, even when both values agree
    'gid=0&gid=1219794768', 'gid=1219794768&gid=0', 'gid=0&gid=0', 'gid=0&gid=', 'tab=equities&tab=crypto', 'tab=crypto&tab=crypto',
    'gid=0&tab=equities&tab=equities', 'gid=0&gid=0&tab=equities']) {
    assert.equal(q(bad), null, bad);
  }
});

test('the page parsers still find their columns in the feed output', () => {
  // dashboard buildTrades() needs a row with the exact cells "Ticker" and
  // "Direction"; the results pages look for a "ticker" cell in column B.
  const out = filterRows(sheet(), 'public');
  const hdr = out.find((r) => r.includes('Ticker') && r.includes('Direction'));
  assert.ok(hdr);
  assert.equal(hdr[1], 'Ticker');
  assert.equal(hdr[3], 'Status');
});

test('no page, script or function reads the spreadsheet directly any more', () => {
  const skip = new Set(['.git', 'node_modules']);
  const exts = new Set(['.html', '.js', '.mjs', '.cjs', '.ts', '.py', '.json', '.yml', '.yaml', '.md', '.sql', '.toml']);
  const hits = [];
  (function walk(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (skip.has(e.name)) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { walk(p); continue; }
      if (!exts.has(path.extname(e.name))) continue;
      if (p === fileURLToPath(import.meta.url)) continue;
      const t = fs.readFileSync(p, 'utf8');
      if (/gviz|docs\.google\.com\/spreadsheets/i.test(t)) hits.push(path.relative(ROOT, p));
    }
  })(ROOT);
  assert.deepEqual(hits, []);
});

test('published fallback files hold the header and closed trades only', () => {
  const files = [];
  (function walk(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === '.git' || e.name === 'node_modules') continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/^trades-fallback-.*\.json$/.test(e.name)) files.push(p);
    }
  })(ROOT);
  assert.ok(files.length >= 1, 'at least one fallback file is checked');
  for (const f of files) {
    const rows = JSON.parse(fs.readFileSync(f, 'utf8'));
    assert.equal(String(rows[0][1]).trim().toLowerCase(), 'ticker', path.relative(ROOT, f) + ': header row first');
    const bad = rows.slice(1).filter((r) => String(r[3] == null ? '' : r[3]).trim().toLowerCase() !== 'closed');
    assert.equal(bad.length, 0, path.relative(ROOT, f) + ': ' + bad.length + ' non-closed row(s)');
    assert.ok(rows.length > 1, path.relative(ROOT, f) + ': not empty');
  }
});

test('every page and script that needs the ledger reads it through trades-feed', () => {
  const FEED = 'https://obujqvqqmyfcfflhqvud.supabase.co/functions/v1/trades-feed';
  const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
  const pages = ['index.html', 'dashboard.html', 'ru/equities.html', 'ru/results.html', 'ru/trades.html'];
  for (const f of [...pages, 'scripts/build_landing_chart.py', 'scripts/refresh_review_cards.py']) {
    assert.ok(read(f).includes(FEED), f + ' points at trades-feed');
  }
  for (const f of pages) {
    const csp = (read(f).match(/<meta[^>]+Content-Security-Policy[^>]*>/i) || [''])[0];
    assert.ok(!csp.includes('docs.google.com'), f + ': page policy no longer allows the sheet host');
  }
  // The scheduled sender reads the feed without credentials, i.e. in public mode.
  const msg3 = read('supabase/functions/onboarding-msg3/index.ts');
  assert.match(msg3, /TRADES_FEED_URL\s*=\s*`\$\{SUPABASE_URL\}\/functions\/v1\/trades-feed`/);
  assert.match(msg3, /fetch\(url, \{ cache: "no-store" \}\)/);
  assert.ok(read('ru/trades.html').includes('trades-fallback-crypto.json'), 'static fallback path is kept');
});

test('dashboard: session goes to the feed, visitors get the sign-in hint instead of open rows', () => {
  const dash = fs.readFileSync(path.join(ROOT, 'dashboard.html'), 'utf8');
  assert.match(dash, /auth\.getSession\(\)/);
  assert.match(dash, /Authorization/);
  assert.match(dash, /x-trades-feed-mode/i);
  const hint = (dash.match(/OPEN_SIGNIN_HINT\s*=\s*'[^']*'/) || [''])[0];
  assert.ok(hint.includes('Открытые сделки доступны участникам после входа.'));
  assert.match(hint, /href="\/members\.html">Войти<\/a>/);
  assert.ok(!/сигнал|[!\u2014]/i.test(hint), 'hint wording: no "сигналы", no exclamation mark, no long dash');
});

// Two server functions work with the sheet: trades-feed reads it for the sites,
// positions-sync-to-sheet writes the ledger into it. Nothing else may hold the id.
test('the spreadsheet id lives only in the feed and in the ledger sync function', () => {
  const HOME = path.join('supabase', 'functions', 'trades-feed', 'index.ts');
  const SYNC = path.join('supabase', 'functions', 'positions-sync-to-sheet', 'index.ts');
  const src = fs.readFileSync(path.join(ROOT, HOME), 'utf8');
  const m = src.match(/const DEFAULT_SHEET_ID = "([A-Za-z0-9_-]{30,})";/);
  assert.ok(m, 'index.ts declares the default id as one constant');
  const id = m[1];
  assert.equal(src.split(id).length - 1, 1, 'the id is written once in index.ts');
  assert.match(src, /Deno\.env\.get\("TRADES_SHEET_ID"\)/, 'optional override is read from the environment');
  // The service-account key never has a default: it comes from the secret only.
  assert.match(src, /Deno\.env\.get\("GOOGLE_SERVICE_ACCOUNT_JSON"\) \?\? ""/);
  assert.ok(!/BEGIN [A-Z ]*PRIVATE KEY-----[A-Za-z0-9+/=\s]{40,}/.test(src), 'no key material in the source');

  const skip = new Set(['.git', 'node_modules', '__pycache__']);
  const hits = [];
  (function walk(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (skip.has(e.name)) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { walk(p); continue; }
      if (fs.statSync(p).size > 20 * 1024 * 1024) continue;
      if (fs.readFileSync(p).includes(id)) hits.push(path.relative(ROOT, p));
    }
  })(ROOT);
  assert.deepEqual(hits.sort(), [SYNC, HOME].sort());
  const sync = fs.readFileSync(path.join(ROOT, SYNC), 'utf8');
  assert.equal(sync.split(id).length - 1, 1, 'the id is written once in the sync function');
});
