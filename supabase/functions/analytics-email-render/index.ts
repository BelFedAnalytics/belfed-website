// analytics-email-render v18
// POST { report_id, language: 'ru'|'en', segment?: 'premium'|'leads', unsubscribe_token?: string }
// → { ok, html, subject, preheader, text, warnings }
//
// v18: short email: lead, one section in full, one list of other headlines, one button.
//      Premium and leads versions; the premium one is only given to calls with the service key.
// v16: new design of the report email (digest layout, sans-serif body, no chart captions),
//      content lint (warnings), plain-text version, working settings/unsubscribe links.
// v3:  language switcher in footer (calls email-set-language).
//
// Everything lives in this single file on purpose: the repository tests load it
// through typescript + vm with the import lines stripped.

import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

// ─── Design tokens ────────────────────────────────────────────────
const INK = "#0a0a0a";
const PAPER = "#f5f2eb";
const CARD = "#ffffff";
const TEXT = "#1f1f1f";
const MUTED = "#7a756a";
const DISCLAIMER_COLOR = "#8a8578";
const LINE = "#e4dfd3";
const GREEN = "#3f6b4f";
const ON_DARK = "#f5f2eb";
const ON_DARK_MUTED = "#b9b3a4";
const ON_DARK_LINK = "#d8d2c4";
const BTN2_BORDER = "#d9d3c5";
const SANS = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const MONO = "'Courier New',Courier,monospace";

// How many other headlines the email lists; one extra is shown instead of "and 1 more".
const INSIDE_MAX = 5;

const SITE_HOST = {
  ru: "https://belfed.ru",
  en: "https://belfed.com",
} as const;

const SWITCH_HOST = "https://obujqvqqmyfcfflhqvud.supabase.co/functions/v1/email-set-language";
const TOKEN_PLACEHOLDER = "{{UNSUBSCRIBE_TOKEN}}";

const I18N = {
  ru: {
    rubric:            { weekly: "Еженедельная аналитика", daily: "Дневная аналитика", flash: "Срочный обзор" },
    read_time:         (n: number) => `${n} мин чтения`,
    read_on_site:      "Читать на сайте",
    story_label:       "Разбор из выпуска",
    inside:            (n: number, hasStory: boolean) => `В выпуске ${n} ${pluralRu(n, "разбор", "разбора", "разборов")}. ${hasStory ? "Ещё внутри" : "Среди них"}:`,
    inside_more:       (n: number) => `и ещё ${n}`,
    conclusion:        "Главный вывод",
    btn_read:          "Читать отчёт целиком",
    btn_pdf:           "Скачать PDF",
    access_note:       "Полный отчёт открыт подписчикам. Новым читателям 14 дней бесплатно.",
    disclaimer_text:   "Материалы носят информационно-аналитический характер и не являются индивидуальной инвестиционной рекомендацией. BelFed не несёт ответственности за решения, принятые на основании этих данных. Прошлые результаты не гарантируют будущих.",
    footer_subscribed: "Вы получили это письмо, потому что подписаны на аналитику BelFed.",
    footer_settings:   "Настройки писем",
    footer_unsub:      "Отписаться",
    lang_switch_label: "Получать на английском",
    lang_switch_to:    "en",
    tg_channel:        "https://t.me/BelFedFreeRU",
    site_label:        "belfed.ru",
    subject_prefix:    "[BelFed]",
  },
  en: {
    rubric:            { weekly: "Weekly Analytics", daily: "Daily Analytics", flash: "Flash Note" },
    read_time:         (n: number) => `${n} min read`,
    read_on_site:      "Read on the site",
    story_label:       "From this issue",
    inside:            (n: number, hasStory: boolean) => `This issue has ${n} ${n === 1 ? "analysis" : "analyses"}. ${hasStory ? "Also inside" : "Among them"}:`,
    inside_more:       (n: number) => `and ${n} more`,
    conclusion:        "Key takeaway",
    btn_read:          "Read the full report",
    btn_pdf:           "Download PDF",
    access_note:       "The full report is available to subscribers. New readers get the first 14 days free.",
    disclaimer_text:   "This material is informational and analytical in nature and does not constitute individual investment advice. BelFed is not liable for decisions made based on this data. Past results do not guarantee future performance.",
    footer_subscribed: "You received this email because you are subscribed to BelFed Analytics.",
    footer_settings:   "Email settings",
    footer_unsub:      "Unsubscribe",
    lang_switch_label: "Receive in Russian",
    lang_switch_to:    "ru",
    tg_channel:        "https://t.me/BelFedFreeEN",
    site_label:        "belfed.com",
    subject_prefix:    "[BelFed Analytics]",
  },
} as const;

function pluralRu(n: number, one: string, few: string, many: string): string {
  const d = n % 10, h = n % 100;
  if (d === 1 && h !== 11) return one;
  return d >= 2 && d <= 4 && (h < 12 || h > 14) ? few : many;
}

function escapeHtml(s: string): string {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// Only http(s) URLs are allowed in href/src; anything else becomes "".
function safeUrl(u: unknown): string {
  const t = String(u ?? "").trim();
  return /^https?:\/\//i.test(t) ? t : "";
}

// ─── Pure helpers (no network, no database) ───────────────────────

// Words that keep their capitals when displayTitle() lowercases an ALL CAPS title.
const KEEP_UPPER = [
  "S&P", "NVIDIA", "SMH", "BTC", "ETH", "ИИ", "США", "ВВП", "ФРС", "EPS", "ETF", "AI", "US", "GDP", "MSTR", "UNH", "NVDA",
];

// Strings that must never reach a subscriber (drafts, prompts, service labels).
const GARBAGE_MARKERS = [
  "Show me", "Give me the summary", "Translate the chart", "Headline ·", "Body ·",
  "Заголовок ·", "Текст ·", "Хэштеги", "Лента / Timeline", "// CHART", "image.jpg",
];

const MONTHS_FULL = {
  ru: ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"],
  en: ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"],
} as const;

const CAPTION_MAX_ALT = 160;       // alt text limit
const CAPTION_MAX_LINT = 200;      // caption_too_long threshold
const BODY_MAX_LINT = 2500;        // body_too_long threshold
const WORDS_PER_MINUTE = 180;

// Trims the string and collapses runs of spaces (newlines are kept).
function cleanText(s: unknown): string {
  return String(s ?? "").replace(/[ \t\u00a0]+/g, " ").replace(/ ?\n ?/g, "\n").trim();
}

// Alt text for a chart: cleaned caption; if too long, cut after the closing
// bracket that follows "Источник:" / "Source:", otherwise to the first 160 chars.
function cleanCaption(s: unknown): string {
  let t = cleanText(s).replace(/\s*\n\s*/g, " ");
  if (t.length > CAPTION_MAX_ALT) {
    const m = /(Источник|Source):/i.exec(t);
    let cut = -1;
    if (m) {
      const close = t.indexOf(")", m.index);
      if (close >= 0) cut = close + 1;
    }
    t = cut > 0 ? t.slice(0, cut) : t.slice(0, CAPTION_MAX_ALT);
    if (t.length > CAPTION_MAX_ALT) t = t.slice(0, CAPTION_MAX_ALT);
    t = t.trim();
  }
  return t;
}

function hasGarbageMarker(s: unknown): boolean {
  const t = String(s ?? "").toLowerCase();
  return GARBAGE_MARKERS.some(m => t.includes(m.toLowerCase()));
}

// ALL CAPS titles (longer than 12 chars) become "Sentence case", keeping KEEP_UPPER words.
function displayTitle(s: unknown): string {
  const t = cleanText(s);
  if (t.length <= 12 || /\p{Ll}/u.test(t)) return t;
  const out = t.split(/(\s+)/).map(tok => {
    if (/^\s*$/.test(tok)) return tok;
    const core = tok.replace(/^[^\p{L}\p{N}&]+|[^\p{L}\p{N}&]+$/gu, "");
    return KEEP_UPPER.includes(core) ? tok : tok.toLowerCase();
  }).join("");
  return out.replace(/\p{L}/u, c => c.toUpperCase());
}

function countWords(s: string): number {
  const m = String(s || "").match(/[\p{L}\p{N}]+/gu);
  return m ? m.length : 0;
}

// Words in the lead and in the whole report (closed sections included) divided by 180, rounded, minimum 1.
function readingMinutes(report: Report): number {
  let words = countWords(report.subtitle);
  for (const sec of report.sections) {
    words += countWords(sec.headline) + countWords(sec.body);
  }
  return Math.max(1, Math.round(words / WORDS_PER_MINUTE));
}

// RU "8 декабря 2026", EN "December 8, 2026".
function formatDate(dateStr: string, lang: "ru" | "en"): string {
  const d = new Date(dateStr + (String(dateStr).includes("T") ? "" : "T00:00:00Z"));
  if (isNaN(d.getTime())) return String(dateStr || "");
  const day = d.getUTCDate();
  const month = MONTHS_FULL[lang][d.getUTCMonth()];
  const year = d.getUTCFullYear();
  return lang === "ru" ? `${day} ${month} ${year}` : `${month} ${day}, ${year}`;
}

// Two-digit ordinal among open sections; leftover text of the DB label (digits and
// spaces removed) is appended: "03 · BTC".
function sectionNumber(index: number, label?: string | null): string {
  const num = String(index + 1).padStart(2, "0");
  const rest = cleanText(String(label ?? "").replace(/[0-9]/g, ""))
    .replace(/^[\s·.:;,\-–—\/|#_]+|[\s·.:;,\-–—\/|#_]+$/g, "");
  return rest ? `${num} · ${rest}` : num;
}

// A section is empty when it has no headline, no text and no charts.
function isEmptySection(sec: Section): boolean {
  return !cleanText(sec.headline) && !cleanText(sec.body) && !(sec.charts && sec.charts.length > 0);
}

interface Layout {
  story: Section | null;        // the only section printed in full
  conclusion: Section | null;
  others: string[];             // headlines of the remaining sections
  total: number;                // number of sections in the report, conclusion excluded
  hasClosed: boolean;
}

// Headline, or a DB label that is real words (not just a number), or the start of a readable text.
function sectionTitle(sec: Section, readable: boolean): string {
  const label = cleanText(sec.section_label);
  return cleanText(sec.headline) || (/\p{L}/u.test(label) ? label : "") || (readable ? fallbackHeadline(sec) : "");
}

// Single place deciding what is shown, shared by the template, the text version and the lint.
// Leads only ever get the text of open sections; premium readers have access to everything.
function layoutSections(report: Report, segment: Segment): Layout {
  const sorted = [...(report.sections || [])].sort((a, b) => a.position - b.position);
  const readable = (s: Section) => (s.is_public || segment === "premium") && !isEmptySection(s);
  const conclusion = sorted.find(s => s.is_conclusion && readable(s)) ?? null;
  // An empty section stays in the list only as a named closed one (its text lives in a linked post).
  const items = sorted.filter(s => !s.is_conclusion && (!isEmptySection(s) || !s.is_public) && sectionTitle(s, readable(s)));
  const story = items.find(s => s.is_public && readable(s)) ?? items.find(readable) ?? null;
  return {
    story, conclusion,
    others: items.filter(s => s !== story).map(s => sectionTitle(s, readable(s))),
    total: items.length,
    hasClosed: sorted.some(s => !s.is_public),
  };
}

interface LintIssue { level: "error" | "warn"; code: string; section: string | null; message: string }

function lintReport(report: Report, lang: "ru" | "en", segment: Segment = "leads"): LintIssue[] {
  const issues: LintIssue[] = [];
  const add = (level: "error" | "warn", code: string, section: string | null, message: string) =>
    issues.push({ level, code, section, message });
  const layout = layoutSections(report, segment);

  if (!cleanText(report.title_own)) add("error", "empty_title", null, `Пустой заголовок отчёта (${lang})`);
  const title = cleanText(report.title_own || report.title);
  if (/\p{L}/u.test(title) && !/\p{Ll}/u.test(title)) add("warn", "title_all_caps", null, "Заголовок отчёта набран заглавными буквами");
  if (hasGarbageMarker(title) || hasGarbageMarker(report.subtitle)) add("error", "caption_markers", null, "В заголовке или лиде отчёта есть служебный текст");
  if (layout.total === 0 && !layout.conclusion) add("error", "no_sections", null, "Нет ни одной непустой секции");

  const checkSection = (sec: Section, id: string) => {
    if (hasGarbageMarker(sec.headline) || hasGarbageMarker(sec.body)) {
      add("error", "caption_markers", id, "В заголовке или тексте секции есть служебный текст");
    }
    if (cleanText(sec.body) && !cleanText(sec.headline)) add("warn", "missing_headline", id, "У секции есть текст, но нет заголовка");
    if (cleanText(sec.body).length > BODY_MAX_LINT) add("warn", "body_too_long", id, `Текст секции длиннее ${BODY_MAX_LINT} символов`);
    for (const ch of sec.charts || []) {
      const cap = cleanText(ch.caption);
      if (cap.length > CAPTION_MAX_LINT) add("error", "caption_too_long", id, `Подпись к графику длиннее ${CAPTION_MAX_LINT} символов (${cap.length})`);
      if (hasGarbageMarker(ch.caption)) add("error", "caption_markers", id, "В подписи к графику есть служебный текст");
      if (cap) {
        const cyr = (cap.match(/[А-Яа-яЁё]/g) || []).length;
        const letters = (cap.match(/\p{L}/gu) || []).length;
        if (lang === "ru" && cyr === 0) add("error", "caption_wrong_lang", id, "В русской подписи нет кириллицы");
        if (lang === "en" && letters > 0 && cyr / letters > 0.3) add("error", "caption_wrong_lang", id, "В английской подписи много кириллицы");
      }
      if (lang === "en" && !ch.url_en) add("warn", "chart_no_url_en", id, "У графика нет английской версии (url_en)");
    }
  };
  let openIdx = 0;
  for (const sec of [...(report.sections || [])].sort((a, b) => a.position - b.position)) {
    const printed = sec === layout.story || sec === layout.conclusion;
    if (sec.is_public && isEmptySection(sec)) continue;
    if (sec.is_public || printed) {
      checkSection(sec, sec === layout.conclusion ? "conclusion" : sec.is_public ? sectionNumber(openIdx++, sec.section_label) : String(sec.position + 1).padStart(2, "0"));
    } else if (hasGarbageMarker(sec.headline) || hasGarbageMarker(sec.section_label)) {
      // Only the title of this closed section reaches the reader.
      add("error", "caption_markers", "closed", "В названии закрытой секции есть служебный текст");
    }
  }
  return issues;
}

interface Section {
  position: number;
  is_conclusion: boolean;
  section_label: string;
  headline: string;
  body: string;
  is_public: boolean;   // false: closed (members only) section, never rendered in full
  is_linked: boolean;   // closed section has a linked_post_id
  charts: { url: string; url_en: string; caption: string }[];
}

interface Report {
  id: string;
  slug: string;
  report_date: string;
  report_type: "daily" | "weekly" | "flash";
  title: string;
  title_own: string;   // title in the requested language only (no fallback to the other language)
  subtitle: string;
  tags: string[];
  cover_image_url: string | null;
  pdf_url: string | null;
  sections: Section[];
}

type Segment = "premium" | "leads";
interface RenderOptions { segment?: Segment }
interface RenderResult {
  html: string;
  subject: string;
  preheader: string;
  text: string;
  warnings: LintIssue[];
}

// ─── Template building blocks ─────────────────────────────────────
const rubricStyle = (color: string, size = 12) =>
  `font-family:${MONO};font-size:${size}px;font-weight:bold;letter-spacing:2px;text-transform:uppercase;color:${color};`;

function paragraphsHtml(body: string, size: number, lineHeight: number, color: string): string {
  return cleanText(body)
    .split(/\n\s*\n+/)
    .map(x => x.trim())
    .filter(Boolean)
    .map(par =>
      `<p style="margin:0 0 16px 0;font-family:${SANS};font-size:${size}px;line-height:${lineHeight};color:${color};">${escapeHtml(par).replace(/\n/g, "<br>")}</p>`)
    .join("");
}

// Key takeaway: callout with a colored bar on the left.
function calloutHtml(barColor: string, rubric: string, rubricColor: string, title: string, bodyHtml: string, padTop: number): string {
  return `<tr><td class="bf-pad" style="padding:${padTop}px 40px 0 40px;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${PAPER};"><tr>
    <td width="4" bgcolor="${barColor}" style="background:${barColor};font-size:0;line-height:0;">&nbsp;</td>
    <td style="padding:18px 20px 4px 20px;">
      <div style="${rubricStyle(rubricColor, 11)}margin-bottom:6px;">${escapeHtml(rubric)}</div>
      ${title ? `<div style="font-family:${SANS};font-size:16px;line-height:1.4;font-weight:700;color:${INK};margin-bottom:10px;">${escapeHtml(title)}</div>` : ""}
      ${bodyHtml}
    </td>
  </tr></table>
</td></tr>`;
}

function imgHtml(url: string, width: number, alt: string, border: boolean): string {
  return `<img src="${escapeHtml(url)}" width="${width}" alt="${escapeHtml(alt)}" style="width:100%;max-width:${width}px;height:auto;display:block;box-sizing:border-box;${border ? `border:1px solid ${LINE};` : ""}">`;
}

// First sentence / first 100 chars of the body, used when a section has no headline.
function fallbackHeadline(sec: Section): string {
  const t = cleanText(sec.body).replace(/\s+/g, " ");
  if (!t) return "";
  const m = /^(.{20,100}?[.!?])(\s|$)/.exec(t);
  if (m) return m[1];
  return t.length > 100 ? t.slice(0, 100).trim() + "…" : t;
}

function insideList(layout: Layout): { shown: string[]; more: number } {
  const shown = layout.others.length <= INSIDE_MAX + 1 ? layout.others : layout.others.slice(0, INSIDE_MAX);
  return { shown, more: layout.others.length - shown.length };
}

function renderText(report: Report, lang: "ru" | "en", segment: Segment, layout: Layout, ctaUrl: string, unsubUrl: string): string {
  const t = I18N[lang];
  const rubric = t.rubric[report.report_type];
  const lines: string[] = [];
  lines.push(displayTitle(report.title));
  lines.push(`${rubric}, ${formatDate(report.report_date, lang)}`);
  lines.push("");
  const lead = cleanText(report.subtitle);
  if (lead) { lines.push(lead); lines.push(""); }
  if (layout.story) {
    lines.push(sectionTitle(layout.story, true)); lines.push("");
    const body = cleanText(layout.story.body);
    if (body) { lines.push(body); lines.push(""); }
  }
  const inside = insideList(layout);
  if (inside.shown.length) {
    lines.push(t.inside(layout.total, !!layout.story));
    for (const h of inside.shown) lines.push(`- ${h}`);
    if (inside.more) lines.push(`- ${t.inside_more(inside.more)}`);
    lines.push("");
  }
  if (layout.conclusion) {
    lines.push(`${t.conclusion}: ${sectionTitle(layout.conclusion, true)}`); lines.push("");
  }
  lines.push(`${t.btn_read}: ${ctaUrl}`);
  if (segment === "leads" && layout.hasClosed) lines.push(t.access_note);
  lines.push("");
  lines.push(t.disclaimer_text);
  lines.push("");
  lines.push("--");
  lines.push(t.footer_subscribed);
  lines.push(`${t.footer_unsub}: ${unsubUrl}`);
  return lines.join("\n");
}

function renderEmail(report: Report, lang: "ru" | "en", unsubToken: string, opts: RenderOptions = {}): RenderResult {
  const t = I18N[lang];
  const segment: Segment = opts.segment === "premium" ? "premium" : "leads";
  const layout = layoutSections(report, segment);

  const title = displayTitle(report.title);
  const rubric = t.rubric[report.report_type];
  const dateLine = formatDate(report.report_date, lang);
  const ctaUrl = `${SITE_HOST[lang]}/analytics-view.html?slug=${encodeURIComponent(report.slug)}`;
  const ctaAttr = escapeHtml(ctaUrl);
  // The PDF holds the whole report, so readers without access get no link to it.
  const pdfAttr = segment === "premium" || !layout.hasClosed ? escapeHtml(safeUrl(report.pdf_url)) : "";
  const coverUrl = safeUrl(report.cover_image_url);

  // Links in the footer. The placeholder is substituted per recipient by analytics-email-send.
  const tokenPart = (!unsubToken || unsubToken === TOKEN_PLACEHOLDER) ? TOKEN_PLACEHOLDER : encodeURIComponent(unsubToken);
  const unsubUrl = `${SITE_HOST[lang]}/unsubscribe.html?token=${tokenPart}`;
  const switchUrl = `${SWITCH_HOST}?token=${tokenPart}&lang=${t.lang_switch_to}`;
  const settingsUrl = `${SITE_HOST[lang]}/members.html#email`;

  const subject = `${t.subject_prefix} ${title}`;
  const preheader = (report.subtitle || "").replace(/\s+/g, " ").trim().slice(0, 150);

  // 1. Header strip
  const headerHtml = coverUrl
    ? `<tr><td class="bf-pad" bgcolor="${INK}" style="background:${INK};padding:14px 40px;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
    <td valign="middle" style="${rubricStyle(ON_DARK)}">${escapeHtml(rubric)}</td>
    <td valign="middle" align="right" style="font-family:${SANS};font-size:13px;line-height:1.4;color:${ON_DARK_MUTED};">${escapeHtml(dateLine)}</td>
  </tr></table>
</td></tr>`
    : `<tr><td class="bf-pad" bgcolor="${INK}" style="background:${INK};padding:14px 40px;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
    <td valign="middle" style="font-family:${MONO};font-size:15px;font-weight:bold;color:${ON_DARK};">BELFED_<span style="font-size:10px;font-weight:normal;letter-spacing:3px;color:${ON_DARK_MUTED};">&nbsp;&nbsp;ANALYTICS</span></td>
    <td valign="middle" align="right" style="font-family:${SANS};font-size:13px;line-height:1.5;color:${ON_DARK_MUTED};"><span style="${rubricStyle(ON_DARK, 11)}">${escapeHtml(rubric)}</span><br>${escapeHtml(dateLine)}</td>
  </tr></table>
</td></tr>`;

  // 2. Cover
  const coverHtml = coverUrl
    ? `<tr><td bgcolor="${INK}" style="background:${INK};"><a href="${ctaAttr}">${imgHtml(coverUrl, 600, title, false)}</a></td></tr>`
    : "";

  // 3. Title + meta
  const titleHtml = `<tr><td class="bf-pad" align="center" style="padding:36px 40px 0 40px;">
  ${title ? `<h1 class="bf-h1" style="margin:0 0 12px 0;font-family:${SANS};font-size:28px;line-height:1.25;font-weight:700;color:${INK};">${escapeHtml(title)}</h1>` : ""}
  <div style="font-family:${SANS};font-size:13px;line-height:1.5;color:${MUTED};">${escapeHtml(t.read_time(readingMinutes(report)))} &nbsp;·&nbsp; <a href="${ctaAttr}" style="color:${MUTED};text-decoration:underline;">${escapeHtml(t.read_on_site)}</a></div>
</td></tr>`;

  // 4. Lead
  const leadParas = paragraphsHtml(report.subtitle || "", 16, 1.65, TEXT);
  const leadHtml = leadParas
    ? `<tr><td class="bf-pad" style="padding:28px 40px 0 40px;">${leadParas}</td></tr>
<tr><td class="bf-pad" style="padding:12px 40px 0 40px;"><div style="border-top:1px solid ${LINE};font-size:0;line-height:0;">&nbsp;</div></td></tr>`
    : "";

  // 5. One section in full
  const altFor = (caption: string, sec: Section): string => {
    for (const cand of [cleanCaption(caption), cleanCaption(sec.headline), title]) {
      if (cand && !hasGarbageMarker(cand)) return cand.slice(0, CAPTION_MAX_ALT);
    }
    return "";
  };
  const storyHtml = layout.story ? ((sec: Section) => {
    const headline = cleanText(sec.headline);
    const textRow = `<tr><td class="bf-pad" style="padding:28px 40px 0 40px;">
  <div style="${rubricStyle(GREEN, 11)}margin-bottom:8px;">${escapeHtml(t.story_label)}</div>
  ${headline ? `<h2 style="margin:0 0 14px 0;font-family:${SANS};font-size:21px;line-height:1.35;font-weight:700;color:${INK};">${escapeHtml(headline)}</h2>` : ""}
  ${paragraphsHtml(sec.body || "", 15, 1.7, TEXT)}
</td></tr>`;
    const chartRows = (sec.charts || []).filter(ch => safeUrl(ch.url)).map((ch, i) =>
      `<tr><td class="bf-pad" style="padding:${i === 0 ? 4 : 12}px 40px 0 40px;"><a href="${ctaAttr}">${imgHtml(safeUrl(ch.url), 518, altFor(ch.caption, sec), true)}</a></td></tr>`
    );
    return [textRow, ...chartRows].join("\n");
  })(layout.story) : "";

  // 5a. Key takeaway
  const conclusionHtml = layout.conclusion
    ? calloutHtml(GREEN, t.conclusion, GREEN, cleanText(layout.conclusion.headline), paragraphsHtml(layout.conclusion.body || "", 15, 1.7, TEXT), 36)
    : "";

  // 6. What else is inside: headlines only, no links
  const inside = insideList(layout);
  const bullet = (h: string, color: string) => `<tr>
<td width="18" valign="top" style="padding:5px 0;font-family:${SANS};font-size:15px;line-height:1.5;color:${color};">•</td>
<td valign="top" style="padding:5px 0;font-family:${SANS};font-size:15px;line-height:1.5;color:${color};">${escapeHtml(h)}</td>
</tr>`;
  const insideHtml = inside.shown.length === 0 ? "" : `<tr><td class="bf-pad" style="padding:28px 40px 0 40px;">
  <div style="font-family:${SANS};font-size:16px;line-height:1.5;font-weight:700;color:${INK};margin-bottom:8px;">${escapeHtml(t.inside(layout.total, !!layout.story))}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
${inside.shown.map(h => bullet(h, TEXT)).join("\n")}${inside.more ? "\n" + bullet(t.inside_more(inside.more), MUTED) : ""}
  </table>
</td></tr>`;

  // 7. Buttons
  const btnFont = `font-family:${SANS};font-size:15px;font-weight:700;text-decoration:none;display:block;padding:13px 28px;`;
  const buttonsHtml = `<tr><td class="bf-pad" align="center" style="padding:32px 40px 0 40px;">
  <table role="presentation" class="bf-btns" cellpadding="0" cellspacing="0" border="0" align="center" style="border-collapse:separate;"><tr>
    <td class="bf-btn-cell" align="center" bgcolor="${INK}" style="background:${INK};border:1px solid ${INK};border-radius:4px;"><a href="${ctaAttr}" style="${btnFont}color:#ffffff;">${escapeHtml(t.btn_read)}</a></td>
${pdfAttr ? `    <td class="bf-btn-gap" width="12" style="font-size:0;line-height:0;">&nbsp;</td>
    <td class="bf-btn-cell" align="center" bgcolor="${PAPER}" style="background:${PAPER};border:1px solid ${BTN2_BORDER};border-radius:4px;"><a href="${pdfAttr}" style="${btnFont}color:${INK};">${escapeHtml(t.btn_pdf)}</a></td>
` : ""}  </tr></table>
  ${segment === "leads" && layout.hasClosed ? `<div style="font-family:${SANS};font-size:13px;line-height:1.6;color:${MUTED};margin-top:14px;">${escapeHtml(t.access_note)}</div>` : ""}
</td></tr>`;

  // 8. Disclaimer
  const disclaimerHtml = `<tr><td class="bf-pad" style="padding:28px 40px 32px 40px;">
  <div style="font-family:${SANS};font-size:12px;line-height:1.6;color:${DISCLAIMER_COLOR};">${escapeHtml(t.disclaimer_text)}</div>
</td></tr>`;

  // 9. Footer
  const dot = ` &nbsp;·&nbsp; `;
  const fl = (href: string, label: string, color: string, underline: boolean) =>
    `<a href="${escapeHtml(href)}" style="color:${color};text-decoration:${underline ? "underline" : "none"};">${escapeHtml(label)}</a>`;
  const footerHtml = `<tr><td class="bf-pad" align="center" bgcolor="${INK}" style="background:${INK};padding:30px 40px;">
  <div style="font-family:${MONO};font-size:15px;font-weight:bold;color:${ON_DARK};margin-bottom:14px;">BELFED_<span style="font-size:10px;font-weight:normal;letter-spacing:3px;color:${ON_DARK_MUTED};">&nbsp;&nbsp;ANALYTICS</span></div>
  <div style="font-family:${SANS};font-size:13px;line-height:1.6;color:${ON_DARK};margin-bottom:16px;">
    ${fl(t.tg_channel, "Telegram", ON_DARK, false)}${dot}${fl("https://www.youtube.com/@belfed", "YouTube", ON_DARK, false)}${dot}${fl("https://www.tradingview.com/u/BelFed_Analytics/", "TradingView", ON_DARK, false)}${dot}${fl(SITE_HOST[lang], t.site_label, ON_DARK, false)}
  </div>
  <div style="font-family:${SANS};font-size:12px;line-height:1.7;color:${ON_DARK_MUTED};">
    ${escapeHtml(t.footer_subscribed)}<br>
    ${fl(switchUrl, t.lang_switch_label, ON_DARK_LINK, true)}${dot}${fl(settingsUrl, t.footer_settings, ON_DARK_LINK, true)}${dot}${fl(unsubUrl, t.footer_unsub, ON_DARK_LINK, true)}<br>
    © ${new Date().getUTCFullYear()} BelFed Analytics
  </div>
</td></tr>`;

  const html = `<!DOCTYPE html>
<html lang="${lang}">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light only">
<meta name="supported-color-schemes" content="light only">
<title>${escapeHtml(subject)}</title>
<style>
  body { margin:0; padding:0; background:${PAPER}; }
  table { border-collapse:collapse; }
  img { border:0; outline:none; display:block; max-width:100%; height:auto; }
  @media only screen and (max-width:620px) {
    .bf-outer { padding:0 !important; }
    .bf-card { width:100% !important; border-left:0 !important; border-right:0 !important; }
    .bf-pad { padding-left:20px !important; padding-right:20px !important; }
    .bf-h1 { font-size:24px !important; }
    .bf-btns { width:100% !important; }
    .bf-btn-cell { display:block !important; width:auto !important; margin-bottom:10px !important; }
    .bf-btn-gap { display:none !important; }
  }
</style>
</head>
<body style="margin:0;padding:0;background:${PAPER};">
<div style="display:none;max-height:0;overflow:hidden;mso-hide:all;font-size:1px;line-height:1px;color:${PAPER};">${escapeHtml(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${PAPER};">
<tr><td align="center" class="bf-outer" style="padding:24px 12px;">
<table role="presentation" width="600" class="bf-card" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;background:${CARD};border:1px solid ${LINE};">

<!-- 1. header -->
${headerHtml}
<!-- 2. cover -->
${coverHtml}
<!-- 3. title and meta -->
${titleHtml}
<!-- 4. lead -->
${leadHtml}
<!-- 5. story -->
${storyHtml}
<!-- 5a. key takeaway -->
${conclusionHtml}
<!-- 6. inside -->
${insideHtml}
<!-- 7. buttons -->
${buttonsHtml}
<!-- 8. disclaimer -->
${disclaimerHtml}
<!-- 9. footer -->
${footerHtml}

</table>
</td></tr>
</table>
</body>
</html>`;

  const text = renderText(report, lang, segment, layout, ctaUrl, unsubUrl);
  return { html, subject, preheader, text, warnings: lintReport(report, lang, segment) };
}

async function fetchReport(supabase: ReturnType<typeof createClient<any>>, reportId: string, lang: "ru" | "en"): Promise<Report | null> {
  const { data: r, error: e1 } = await supabase
    .from("analytics_reports")
    .select("id, slug, report_date, report_type, title_ru, title_en, subtitle_ru, subtitle_en, tags, cover_image_url, cover_image_url_ru, cover_image_url_en, pdf_url_ru, pdf_url_en, status")
    .eq("id", reportId)
    .single();
  if (e1 || !r) return null;

  const { data: secs, error: e2 } = await supabase
    .from("analytics_sections")
    .select("position, is_conclusion, section_label_ru, section_label_en, headline_ru, headline_en, body_ru, body_en, chart_image_url, chart_caption_ru, chart_caption_en, chart_images, is_public, linked_post_id")
    .eq("report_id", reportId)
    .order("position", { ascending: true });
  if (e2) return null;

  const sections: Section[] = (secs || []).map((s: any) => {
    const charts: { url: string; url_en: string; caption: string }[] = [];
    if (Array.isArray(s.chart_images) && s.chart_images.length > 0) {
      for (const c of s.chart_images) {
        if (c && c.url) {
          charts.push({
            url: lang === "en" && c.url_en ? c.url_en : c.url,
            url_en: c.url_en || "",
            caption: lang === "ru" ? (c.caption_ru || c.caption_en || "") : (c.caption_en || c.caption_ru || ""),
          });
        }
      }
    } else if (s.chart_image_url) {
      charts.push({
        url: s.chart_image_url,
        url_en: "",
        caption: lang === "ru" ? (s.chart_caption_ru || "") : (s.chart_caption_en || ""),
      });
    }
    return {
      position: s.position,
      is_conclusion: !!s.is_conclusion,
      section_label: lang === "ru" ? (s.section_label_ru || "") : (s.section_label_en || ""),
      headline:      lang === "ru" ? (s.headline_ru || "")      : (s.headline_en || ""),
      body:          lang === "ru" ? (s.body_ru || "")          : (s.body_en || ""),
      is_public: s.is_public !== false,
      is_linked: !!s.linked_post_id,
      charts,
    };
  });

  return {
    id: r.id,
    slug: r.slug,
    report_date: r.report_date,
    report_type: (r.report_type === "weekly" ? "weekly" : r.report_type === "flash" ? "flash" : "daily"),
    title:    lang === "ru" ? (r.title_ru || r.title_en || "") : (r.title_en || r.title_ru || ""),
    title_own: lang === "ru" ? (r.title_ru || "") : (r.title_en || ""),
    subtitle: lang === "ru" ? (r.subtitle_ru || "") : (r.subtitle_en || ""),
    tags: r.tags || [],
    cover_image_url: r[`cover_image_url_${lang}`] || r.cover_image_url || null,
    pdf_url: r[`pdf_url_${lang}`] || null,
    sections,
  };
}

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
    const body = await req.json().catch(() => ({}));
    const reportId: string = body.report_id;
    const language: "ru" | "en" = body.language === "en" ? "en" : "ru";
    const unsubToken: string = body.unsubscribe_token || "{{UNSUBSCRIBE_TOKEN}}";
    // The function is reachable without a login. The premium version contains text of closed
    // sections, so only a server call with the service key gets it.
    const trusted = req.headers.get("authorization") === `Bearer ${SERVICE_ROLE}`;
    const segment: Segment = body.segment === "premium" && trusted ? "premium" : "leads";

    if (!reportId) {
      return new Response(JSON.stringify({ ok: false, error: "report_id required" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const supabase = createClient(SUPABASE_URL, SERVICE_ROLE);
    const report = await fetchReport(supabase, reportId, language);
    if (!report) {
      return new Response(JSON.stringify({ ok: false, error: "report not found" }), {
        status: 404,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const { html, subject, preheader, text, warnings } = renderEmail(report, language, unsubToken, { segment });

    return new Response(JSON.stringify({ ok: true, html, subject, preheader, text, warnings }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (err) {
    return new Response(JSON.stringify({ ok: false, error: String(err) }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
