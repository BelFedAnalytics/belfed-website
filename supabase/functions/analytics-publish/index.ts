// analytics-publish v49 (2026-12-14): PDF attachments for reports.
//   - New optional columns analytics_reports.pdf_url_ru / pdf_url_en (public storage URL,
//     separate file per language, same pattern as localized covers).
//   - After the section series, the language's PDF is sent as a document reply to the
//     cover message (silent). The message id is stored in results[lang].pdf_msg_id and
//     lands in tg_message_ids_ru/en together with the rest. A PDF failure does not fail
//     the publish. dry_run reports has_pdf / pdf_url instead.
// analytics-publish v48 (2026-12-10): test sends have no side effects.
//   - Incident: test_mode sent the series to the owner's private chat but then still wrote the
//     test message ids into tg_message_ids_*, set status=published/published_at and queued the
//     premium email (email_send_to_premium, email_send_at). A test of a draft published it.
//   - test_mode now touches nothing in the database: no publish lock, no message ids, no status,
//     no email flags. It only sends the series to the analytics_test chat and returns results.
// analytics-publish v47 (2026-12-10): one notification per report.
//   - Only the cover follows body.silent (default: with sound). Every later message of the same
//     report (link-block reply, navigator, sections, albums, tails, articles) is sent with
//     disable_notification, so a subscriber gets one alert instead of one per message.
//   - body.silent = true still makes the whole report silent, cover included.
// analytics-publish v46 (2026-11-17): linked Timeline posts publish the EN chart (analysis_posts.image_paths_en) in the EN report.
// analytics-publish v45
// v45 (2026-10-30): Automatic Telegram format per report section.
//   - Incident: the editor blocked any section body over 900 characters, and the publisher cut
//     text-only sections at 1024 and sent the rest as a reply, although a message without a
//     picture may hold 4096 characters.
//   - A section now goes out in the format that fits it: charts + text up to 1024 visible chars
//     = photo/album caption (as before); no charts + text up to 4096 = one plain message;
//     charts + longer text, or no charts + text over 4096 = ONE article (sendRichMessage, up to
//     32768 chars) with the charts inline. If the article cannot be sent (too large, Telegram
//     error) the previous behaviour (caption plus reply with the tail) is used as a fallback.
//   - Telegram counts length after entity parsing, so tags/entities no longer count.
//   - Section results now store format (photo | text | article) next to mode.
// v44 (2026-10-29): Telegram flood control.
//   - Incident: in the 12-section crypto report of 2026-10-29, section 011 was dropped in RU
//     and EN. Telegram answered 429 retry_after=34 s after ~20 messages in a minute; the
//     helper waited at most 10 s per retry and gave up after 3 tries with error "unknown".
//   - retry_after is now honoured (up to 45 s, 4 attempts), the stored error says
//     rate_limited, and RU/EN are published concurrently to keep the run short.
// analytics-publish v38
// v38 (2026-09-14): Idempotent publishing.
//   - Incident: the analytics channel received the series three times (one partial run
//     of 7 messages plus two complete runs of 16). The v37 lock is atomic and verified,
//     but it is released when a run ends or fails, so a later retry was free to resend
//     everything. Real publishing is now skipped for a language that already has a
//     stored cover message id; pass force=true to deliberately resend.
//   - test_mode and dry_run are unaffected: tests may be repeated freely.
// analytics-publish v37
// v37 (2026-09-14): Duplicate-publish guard.
//   - A real publish now claims `analytics_reports.tg_publish_lock` atomically before
//     sending anything. A second concurrent request gets 409 publish_in_progress
//     instead of sending the whole series again. Locks older than 5 minutes are
//     reclaimed, and the lock is cleared on success and on error paths.
//   - dry_run never takes the lock.
// analytics-publish v36
// v36 (2026-09-14): Navigator message.
//   - A "СОДЕРЖАНИЕ / CONTENTS" message is sent immediately after the cover, listing
//     every section by its label and headline. It is not counted as a part of the
//     series, so the cover stays 1/N and sections keep 2/N..N/N.
//   - Section links do not exist until the sections are sent, so the navigator goes
//     out as a plain list and is rewritten via editMessageText once all message ids
//     are known. A failed edit leaves the plain list in place and is logged.
// analytics-publish v35
// v35 (2026-09-14): Linked asset analyses are published IN FULL, matching the site.
//   - A section with linked_post_id is no longer collapsed into a cover link. It becomes
//     its own Telegram post: section label, "$TICKER · Company" headline, the analysis
//     body, hashtags, its charts, and a "→ В ЛЕНТЕ / → IN FEED" link to the original.
//   - The numbered link block is gone from the cover, so the report subtitle (the lead
//     paragraph) now fits inside the 1024-char caption instead of being dropped.
//   - Part counter covers every section again: cover is 1/N, sections follow in
//     position order, so labels 01..09 line up with "Часть 2/10".."Часть 10/10".
// analytics-publish v31
// v31 (2026-08-17): Adaptive cover text limit depending on cover image presence.
//   - Reports WITHOUT a cover image are sent via sendMessage (limit 4096 chars),
//     so subtitle + linked block fit in full for typical linked-only reports.
//   - Reports WITH a cover image are still sent via sendPhoto (caption limit 1024)
//     with the same degradation ladder as v30.
//   - pickCoverCaption() now takes hasCoverImage and returns the effective limit.
//   - Dry-run response adds cover_limit and has_cover_image for verification.
// v30 (2026-08-17): Linked sections + autopublish support.
//   - Sections with linked_post_id are NOT published as separate TG messages.
//     Instead they render as a numbered link block appended to the cover caption.
//   - Part counter (Часть N/M / Part N/M) uses ONLY standard (non-linked) sections
//     to stay truthful about "parts you'll actually receive in this feed".
//   - EN degradation: if a linked post has no message_id_en, that link is skipped
//     from the EN cover (with console.warn), other links continue.
//   - Cover caption guard: if the caption exceeds Telegram's 1024-char limit even
//     after trimming subtitle, the link block is posted as a reply message to the
//     cover instead of being embedded in the caption.
//   - Format of a link: <a href="https://t.me/c/<chat_id_no_-100>/<thread_id>/<msg_id>">headline</a>
//     Numbered "1. …" prefix (no introductory phrase per project style).
// v23-v29: chart multipart uploads, retries, delays (unchanged).
// v21: On first publish, auto-enable email_send_to_premium=true and email_send_at=now().
// v20: Telegram analytics output no longer includes chart captions.
// v19: EN test mode falls back to RU analytics_test DM.
import { createClient } from "jsr:@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const BOT_SECRET = Deno.env.get("BOT_SHARED_SECRET")!;
const TELEGRAM_BOT_TOKEN = Deno.env.get("TELEGRAM_BOT_TOKEN")!;
const BOT_USERNAME = Deno.env.get("BOT_USERNAME") ?? "BelfedBot";
const SITE_BASE_RU = Deno.env.get("SITE_BASE_RU") ?? "https://belfed.ru";
const SITE_BASE_EN = Deno.env.get("SITE_BASE_EN") ?? "https://belfed.com";

const ALLOWED_ORIGINS = new Set([
  "https://belfed.com", "https://www.belfed.com",
  "https://belfed.ru", "https://www.belfed.ru",
]);

function cors(origin: string | null) {
  const allow = origin && ALLOWED_ORIGINS.has(origin) ? origin : "https://belfed.com";
  return {
    "Access-Control-Allow-Origin": allow,
    "Access-Control-Allow-Credentials": "true",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "content-type, apikey, authorization, x-client-info, x-bot-secret",
    "Vary": "Origin",
  };
}

const supa = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

const LOCK_TTL_MS = 5 * 60 * 1000; // v37: stale publish lock is reclaimed after this
const TG_CAPTION_LIMIT = 1024;
const TG_TEXT_LIMIT = 4096;

const DELAY_BETWEEN_SECTIONS_MS = 1100;
const DELAY_BEFORE_MEDIA_GROUP_MS = 1100;
const MAX_RETRIES = 4;
// v44: Telegram's retry_after is honoured in full up to this cap. The old 10 s cap made all
// retries land inside the flood-control window (e.g. retry_after=34 s), so the photo was dropped.
const MAX_RETRY_WAIT_MS = 45_000;

function sleep(ms: number) { return new Promise(r => setTimeout(r, ms)); }


// Localized charts: an item may carry url_en; EN publishing uses it, RU and fallback use url.
function getCharts(section: any, lang = "ru") {
  const arr = Array.isArray(section?.chart_images) ? section.chart_images : [];
  const out: any[] = [];
  for (const it of arr) {
    if (it && typeof it === "object" && typeof it.url === "string" && it.url) {
      const url = lang === "en" && typeof it.url_en === "string" && it.url_en ? it.url_en : it.url;
      out.push({ url, caption_ru: it.caption_ru, caption_en: it.caption_en });
    }
  }
  if (out.length === 0 && typeof section?.chart_image_url === "string" && section.chart_image_url) {
    out.push({ url: section.chart_image_url, caption_ru: section.chart_caption_ru ?? "", caption_en: section.chart_caption_en ?? "" });
  }
  return out;
}

function trimCaption(s: string, limit = TG_CAPTION_LIMIT) {
  if (s.length <= limit) return { caption: s, tail: null as string | null };
  const cut = s.lastIndexOf("\n\n", limit - 20);
  if (cut > limit * 0.6) return { caption: s.slice(0, cut) + "\n\n…", tail: s.slice(cut + 2) };
  return { caption: s.slice(0, limit - 20) + "\n…", tail: s.slice(limit - 20) };
}

async function getTopic(lang: string, topicKey: string, testMode = false) {
  const key = testMode ? "analytics_test" : topicKey;
  let { data } = await supa
    .from("telegram_topics")
    .select("chat_id, thread_id, is_active")
    .eq("lang", lang)
    .eq("topic_key", key)
    .eq("is_active", true)
    .maybeSingle();
  if (!data && testMode && lang === "en") {
    const fallback = await supa
      .from("telegram_topics")
      .select("chat_id, thread_id, is_active")
      .eq("lang", "ru")
      .eq("topic_key", "analytics_test")
      .eq("is_active", true)
      .maybeSingle();
    data = fallback.data ?? null;
  }
  return data ?? null;
}

async function tgFetch(method: string, body: any): Promise<{ ok: boolean; result?: any; error?: string; raw?: any }> {
  let lastError = "unknown"; let lastRaw: any = null;
  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    try {
      const res = await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/${method}`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      const json = await res.json(); lastRaw = json;
      if (json.ok) return { ok: true, result: json.result };
      if (res.status === 429 || json.parameters?.retry_after) {
        const retryAfter = (json.parameters?.retry_after ?? 1) * 1000 + 200;
        lastError = `rate_limited: retry_after=${json.parameters?.retry_after ?? 1}s`;
        console.warn(`tg ${method} 429, retry_after=${retryAfter}ms (attempt ${attempt + 1}/${MAX_RETRIES})`);
        if (attempt < MAX_RETRIES - 1) await sleep(Math.min(retryAfter, MAX_RETRY_WAIT_MS));
        continue;
      }
      lastError = `tg_api_error: ${json.error_code} ${json.description}`;
      console.error(`tg ${method} failed (non-retryable):`, json);
      return { ok: false, error: lastError, raw: json };
    } catch (e) {
      lastError = `network: ${String(e)}`;
      console.warn(`tg ${method} network error (attempt ${attempt + 1}/${MAX_RETRIES}):`, e);
      await sleep(500 * (attempt + 1));
    }
  }
  return { ok: false, error: lastError, raw: lastRaw };
}

async function tgFetchMultipart(method: string, buildFd: () => FormData): Promise<{ ok: boolean; result?: any; error?: string; raw?: any }> {
  let lastError = "unknown"; let lastRaw: any = null;
  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    try {
      const fd = buildFd();
      const res = await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/${method}`, { method: "POST", body: fd });
      const json = await res.json(); lastRaw = json;
      if (json.ok) return { ok: true, result: json.result };
      if (res.status === 429 || json.parameters?.retry_after) {
        const retryAfter = (json.parameters?.retry_after ?? 1) * 1000 + 200;
        lastError = `rate_limited: retry_after=${json.parameters?.retry_after ?? 1}s`;
        console.warn(`tg ${method} (multipart) 429, retry_after=${retryAfter}ms (attempt ${attempt + 1}/${MAX_RETRIES})`);
        if (attempt < MAX_RETRIES - 1) await sleep(Math.min(retryAfter, MAX_RETRY_WAIT_MS));
        continue;
      }
      lastError = `tg_api_error: ${json.error_code} ${json.description}`;
      console.error(`tg ${method} (multipart) failed (non-retryable):`, json);
      return { ok: false, error: lastError, raw: json };
    } catch (e) {
      lastError = `network: ${String(e)}`;
      if (method === "sendDocument") return {ok:false, error:"delivery_unconfirmed"};
      console.warn(`tg ${method} (multipart) network error (attempt ${attempt + 1}/${MAX_RETRIES}):`, e);
      await sleep(500 * (attempt + 1));
    }
  }
  return { ok: false, error: lastError, raw: lastRaw };
}

async function tgSendMessage(chatId: number, threadId: number | null, text: string, replyTo: number | null, replyMarkup: any = null, silent = false) {
  const body: any = { chat_id: chatId, text, disable_web_page_preview: true, parse_mode: "HTML" };
  if (threadId != null) body.message_thread_id = threadId;
  if (replyTo != null) body.reply_to_message_id = replyTo;
  if (replyMarkup) body.reply_markup = replyMarkup;
  if (silent) body.disable_notification = true;
  const r = await tgFetch("sendMessage", body);
  if (!r.ok) return { msg_id: null as number | null, error: r.error };
  return { msg_id: (r.result?.message_id ?? null) as number | null, error: null as string | null };
}

// v36: used to fill the navigator with real section links once they exist.
async function tgEditMessageText(chatId: number, messageId: number, text: string) {
  const r = await tgFetch("editMessageText", {
    chat_id: chatId, message_id: messageId, text,
    parse_mode: "HTML", disable_web_page_preview: true,
  });
  return { ok: r.ok, error: r.error ?? null };
}

// v45: one rich message (article). Charts are embedded in the html, so nothing is attached.
async function tgSendRichMessage(chatId: number, threadId: number | null, html: string, replyTo: number | null, silent = false) {
  const body: any = { chat_id: chatId, rich_message: { html } };
  if (threadId != null) body.message_thread_id = threadId;
  if (replyTo != null) body.reply_parameters = { message_id: replyTo, allow_sending_without_reply: true };
  if (silent) body.disable_notification = true;
  const r = await tgFetch("sendRichMessage", body);
  if (!r.ok) return { msg_id: null as number | null, error: r.error };
  return { msg_id: (r.result?.message_id ?? null) as number | null, error: null as string | null };
}

async function tgSendPhotoUrl(chatId: number, threadId: number | null, photoUrl: string, caption: string, replyTo: number | null, replyMarkup: any = null, silent = false) {
  const body: any = { chat_id: chatId, photo: photoUrl, caption, parse_mode: "HTML" };
  if (threadId != null) body.message_thread_id = threadId;
  if (replyTo != null) body.reply_to_message_id = replyTo;
  if (replyMarkup) body.reply_markup = replyMarkup;
  if (silent) body.disable_notification = true;
  const r = await tgFetch("sendPhoto", body);
  if (!r.ok) return { msg_id: null as number | null, error: r.error };
  return { msg_id: (r.result?.message_id ?? null) as number | null, error: null as string | null };
}

// v49: PDF attachment. Uploaded directly (multipart) so we control the visible
// filename; sent as a silent reply to the cover message.
async function tgSendDocument(chatId: number, threadId: number | null, pdfUrl: string, fileName: string, replyTo: number | null, silent = true) {
  let buf: ArrayBuffer; let ct = "application/pdf";
  try {
    const dl = await fetch(pdfUrl);
    if (!dl.ok) return { msg_id: null as number | null, error: `download_failed:${dl.status}` };
    buf = await dl.arrayBuffer();
  } catch (e) {
    return { msg_id: null as number | null, error: `download_error:${String(e)}` };
  }
  const fd = new FormData();
  fd.append("chat_id", String(chatId));
  if (threadId != null) fd.append("message_thread_id", String(threadId));
  if (replyTo != null) fd.append("reply_to_message_id", String(replyTo));
  if (silent) fd.append("disable_notification", "true");
  fd.append("document", new Blob([buf], { type: ct }), fileName);
  const r = await tgFetchMultipart("sendDocument", () => fd);
  if (!r.ok) return { msg_id: null as number | null, error: r.error };
  if (!r.result?.message_id) return {msg_id:null, error:"missing_document_receipt"};
  return { msg_id: (r.result?.message_id ?? null) as number | null, error: null as string | null };
}

async function tgSendPhotoMultipart(chatId: number, threadId: number | null, photoUrl: string, caption: string, replyTo: number | null, silent = false) {
  let buf: ArrayBuffer; let ct = "image/png"; let filename = "photo.png";
  try {
    const dl = await fetch(photoUrl);
    if (!dl.ok) return { msg_id: null as number | null, error: `download_failed:${dl.status}` };
    buf = await dl.arrayBuffer();
    ct = dl.headers.get("content-type") ?? "image/png";
    filename = (photoUrl.split("/").pop() ?? "photo.png").split("?")[0];
  } catch (e) {
    return { msg_id: null as number | null, error: `download_error:${String(e)}` };
  }
  const buildFd = () => {
    const fd = new FormData();
    fd.append("chat_id", String(chatId));
    if (threadId != null) fd.append("message_thread_id", String(threadId));
    if (replyTo != null) fd.append("reply_to_message_id", String(replyTo));
    if (caption) { fd.append("caption", caption); fd.append("parse_mode", "HTML"); }
    if (silent) fd.append("disable_notification", "true");
    fd.append("photo", new Blob([buf], { type: ct }), filename);
    return fd;
  };
  const r = await tgFetchMultipart("sendPhoto", buildFd);
  if (!r.ok) return { msg_id: null as number | null, error: r.error };
  return { msg_id: (r.result?.message_id ?? null) as number | null, error: null as string | null };
}

async function tgSendMediaGroupMultipart(chatId: number, threadId: number | null, photoUrls: string[], firstCaption: string | null, replyTo: number | null, silent = false) {
  const urls = photoUrls.slice(0, 10);
  const downloads: { name: string; filename: string; buf: ArrayBuffer; ct: string }[] = [];
  for (let i = 0; i < urls.length; i++) {
    try {
      const dl = await fetch(urls[i]);
      if (!dl.ok) return { msg_id: null as number | null, error: `download_failed_${i}:${dl.status}` };
      const buf = await dl.arrayBuffer();
      const ct = dl.headers.get("content-type") ?? "image/png";
      const filename = (urls[i].split("/").pop() ?? `photo${i}.png`).split("?")[0];
      downloads.push({ name: `photo${i}`, filename, buf, ct });
    } catch (e) {
      return { msg_id: null as number | null, error: `download_error_${i}:${String(e)}` };
    }
  }
  const media = downloads.map((d, i) => {
    const m: any = { type: "photo", media: `attach://${d.name}` };
    if (i === 0 && firstCaption) { m.caption = firstCaption; m.parse_mode = "HTML"; }
    return m;
  });
  const buildFd = () => {
    const fd = new FormData();
    fd.append("chat_id", String(chatId));
    if (threadId != null) fd.append("message_thread_id", String(threadId));
    if (replyTo != null) fd.append("reply_to_message_id", String(replyTo));
    if (silent) fd.append("disable_notification", "true");
    fd.append("media", JSON.stringify(media));
    for (const d of downloads) fd.append(d.name, new Blob([d.buf], { type: d.ct }), d.filename);
    return fd;
  };
  const r = await tgFetchMultipart("sendMediaGroup", buildFd);
  if (!r.ok) return { msg_id: null as number | null, error: r.error };
  const arr = r.result;
  const msgId = Array.isArray(arr) && arr.length > 0 ? (arr[0].message_id ?? null) : null;
  return { msg_id: msgId as number | null, error: null as string | null };
}

function escapeHtml(s: string) {
  if (!s) return "";
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function fmtDate(d: string, lang: string) {
  const [y, m, day] = d.split("-");
  const monthsRu = ["янв","фев","мар","апр","май","июн","июл","авг","сен","окт","ноя","дек"];
  const monthsEn = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
  const months = lang === "ru" ? monthsRu : monthsEn;
  return `${parseInt(day,10)} ${months[parseInt(m,10)-1]} ${y}`;
}

// ===== TG_SECTION_FORMAT:BEGIN =====
// v45 (2026-10-30): automatic Telegram format per report section. This block is kept
// byte-identical in analytics-publish, analytics-republish-section and analytics-edit-tg
// (tests/report-section-format.test.cjs enforces it) and mirrored in admin-analytics.html.
//   - section has charts and its message text fits 1024 visible chars -> "photo" (caption)
//   - section has charts and the text is longer                      -> "article" (rich message)
//   - section has no charts and the text fits 4096 visible chars      -> "text" (plain message)
//   - section has no charts and the text is longer                   -> "article" (rich message)
// Telegram counts message/caption length AFTER entity parsing, so HTML tags and entities
// do not count: the decision is made on the visible text.
const TG_FMT_CAPTION_LIMIT = 1024;
const TG_FMT_TEXT_LIMIT = 4096;
const TG_FMT_RICH_LIMIT = 32768;
const TG_FMT_RICH_MAX_BLOCKS = 500;
const RICH_GAP = "<p>&nbsp;</p>";

function tgVisibleLength(html: string): number {
  const plain = String(html ?? "")
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"")
    .replace(/&amp;/g, "&");
  return plain.length;
}

function chooseSectionFormat(captionHtml: string, chartCount: number): { format: "photo" | "text" | "article"; len: number; limit: number } {
  const len = tgVisibleLength(captionHtml);
  if (chartCount > 0) {
    return len <= TG_FMT_CAPTION_LIMIT
      ? { format: "photo", len, limit: TG_FMT_CAPTION_LIMIT }
      : { format: "article", len, limit: TG_FMT_RICH_LIMIT };
  }
  return len <= TG_FMT_TEXT_LIMIT
    ? { format: "text", len, limit: TG_FMT_TEXT_LIMIT }
    : { format: "article", len, limit: TG_FMT_RICH_LIMIT };
}

// Plain text with blank-line separated paragraphs -> <p> blocks with an empty paragraph
// between them, so Telegram renders a visible gap (owner-approved layout "B2").
function richParas(text: string): string {
  return String(text ?? "")
    .split(/\n{2,}/)
    .map((b) => b.trim())
    .filter(Boolean)
    .map((b) => `<p>${escapeHtml(b).split("\n").join("<br>")}</p>`)
    .join(RICH_GAP);
}

// Article (rich message) for one section: label, heading, body, charts inline, footer.
// `parts` comes from buildSectionCaptions(...).parts so the article and the classic
// message are always derived from the same label / headline / footer logic.
function buildSectionArticleHtml(parts: any, charts: any[], lang: string, report: any): string {
  const out: string[] = [];
  if (parts.headline) {
    if (parts.label) out.push(`<p>// ${escapeHtml(parts.label)}</p>`);
    out.push(`<h3>${escapeHtml(parts.headline)}</h3>`);
  } else if (parts.label) {
    out.push(`<h3>// ${escapeHtml(parts.label)}</h3>`);
  }
  if (String(parts.body ?? "").trim()) out.push(richParas(parts.body));
  if (parts.extraHtml) out.push(RICH_GAP + `<p>${parts.extraHtml}</p>`);
  const figures = charts.map((c: any) => `<figure><img src="${escapeHtml(c.url)}"/></figure>`);
  if (figures.length) out.push(RICH_GAP + figures.join(RICH_GAP));
  const bot = `<a href="https://t.me/${BOT_USERNAME}">@${BOT_USERNAME}</a>`;
  const footer = parts.isConclusion
    ? `· ${parts.partsLabel}<br>· BELFED ANALYTICS · ${fmtDate(report.report_date, lang)} · ${bot} · ${lang === "ru" ? "belfed.ru" : "belfed.com"}`
    : `· ${parts.partsLabel}  ${bot}`;
  out.push(RICH_GAP + `<footer>${footer}</footer>`);
  return out.join("");
}

// Telegram limits for a rich message: 32768 characters of text and 500 blocks.
function richFits(html: string): { ok: boolean; reason: string | null; len: number; blocks: number } {
  const len = tgVisibleLength(html);
  const blocks = (html.match(/<(p|h[1-6]|figure|footer|blockquote)[\s>]/g) ?? []).length;
  if (len > TG_FMT_RICH_LIMIT) return { ok: false, reason: `too_long:${len}/${TG_FMT_RICH_LIMIT}`, len, blocks };
  if (blocks > TG_FMT_RICH_MAX_BLOCKS) return { ok: false, reason: `too_many_blocks:${blocks}/${TG_FMT_RICH_MAX_BLOCKS}`, len, blocks };
  return { ok: true, reason: null, len, blocks };
}
// ===== TG_SECTION_FORMAT:END =====

function buildFullFooter(report: any, lang: string) {
  const date = fmtDate(report.report_date, lang);
  const domain = lang === "ru" ? "belfed.ru" : "belfed.com";
  return `· BELFED ANALYTICS · ${date} · @${BOT_USERNAME} · ${domain}`;
}

function buildMiniFooter(partsLabel: string) { return `· ${partsLabel}  @${BOT_USERNAME}`; }

function articleUrlFor(report: any, lang: string) {
  const siteBase = lang === "ru" ? SITE_BASE_RU : SITE_BASE_EN;
  return `${siteBase}/analytics-view.html?slug=${report.slug}`;
}

function buildCoverReplyMarkup(report: any, lang: string) {
  return { inline_keyboard: [[{ text: lang === "ru" ? "📊 Открыть на сайте" : "📊 Open on site", url: articleUrlFor(report, lang) }]] };
}

function labelTail(label: string) {
  return label.replace(/^[\s·•\-—]*\d+[.)\s]*\s*/u, "").trim();
}

// v30: Build a t.me/c/<...> deep link to a specific message inside a supergroup topic.
// chat_id in Telegram supergroups is negative (-100XXXXXXXXXX). The public t.me/c/ URL
// uses the id WITHOUT the -100 prefix. For topics we insert the thread_id path segment.
function buildTgMessageUrl(chatId: number, threadId: number | null, messageId: number): string {
  const absId = String(chatId).replace(/^-100/, "").replace(/^-/, "");
  if (threadId != null) return `https://t.me/c/${absId}/${threadId}/${messageId}`;
  return `https://t.me/c/${absId}/${messageId}`;
}

// v30: split sections into "standard" (published as own TG post) and "linked" (rendered as
// numbered link inside the cover). Preserves original order for both lists.
function partitionSections(sections: any[]): { standard: any[]; linked: any[] } {
  const standard: any[] = []; const linked: any[] = [];
  for (const s of sections ?? []) {
    if (s && s.linked_post_id) linked.push(s); else standard.push(s);
  }
  return { standard, linked };
}

// v30: build the numbered link block for a cover caption. Returns "" when nothing to add.
// EN degradation: silently skips items whose message_id_<lang> is null (with console.warn).
// Format (no introductory phrase per project style):
//   1. <a href="…">Headline one</a>
//   2. <a href="…">Headline two</a>
function buildLinkedBlock(
  linkedSections: any[],
  postsById: Map<string, any>,
  analysisTopic: { chat_id: number; thread_id: number | null } | null,
  lang: string,
): string {
  if (!linkedSections.length || !analysisTopic) return "";
  const lines: string[] = [];
  let counter = 1;
  for (const s of linkedSections) {
    const post = postsById.get(s.linked_post_id);
    if (!post) {
      console.warn(`[analytics-publish v30] linked post ${s.linked_post_id} not found; skipping`);
      continue;
    }
    const msgId = lang === "ru" ? post.message_id_ru : post.message_id_en;
    if (msgId == null) {
      console.warn(`[analytics-publish v30 guard] linked post ${post.slug} has no message_id_${lang}; skipping link in ${lang} cover`);
      continue;
    }
    // v33: asset analyses are published without a headline (the feed labels them by
    // ticker badge + company name). Mirror the site: fall back to "$TICKER · Company".
    const explicit = ((lang === "ru" ? post.headline_ru : post.headline_en) ?? "").trim()
      || ((lang === "ru" ? post.headline_en : post.headline_ru) ?? "").trim();
    const tickerLabel = post.ticker
      ? `$${String(post.ticker).toUpperCase()}${post.company_name ? ` · ${post.company_name}` : ""}`
      : "";
    const headline = explicit || tickerLabel || post.slug;
    const url = buildTgMessageUrl(analysisTopic.chat_id, analysisTopic.thread_id, msgId);
    lines.push(`${counter}. <a href="${escapeHtml(url)}">${escapeHtml(headline)}</a>`);
    counter++;
  }
  return lines.join("\n");
}

// v35: turn a linked section into a full, self-contained Telegram post.
// The section keeps its own label (04, 05, …); everything else comes from the
// analysis post: headline, body, hashtags, charts, and a link back to the feed.
function linkedHeadline(post: any, lang: string): string {
  const explicit = ((lang === "ru" ? post.headline_ru : post.headline_en) ?? "").trim()
    || ((lang === "ru" ? post.headline_en : post.headline_ru) ?? "").trim();
  if (explicit) return explicit;
  if (post.ticker) {
    return `$${String(post.ticker).toUpperCase()}${post.company_name ? ` · ${post.company_name}` : ""}`;
  }
  return post.slug ?? "";
}

function linkedCharts(post: any, lang = "ru"): any[] {
  const raw = Array.isArray(post?.image_paths) ? post.image_paths : [];
  // v46: image_paths_en[i], when filled, replaces image_paths[i] for the EN publication.
  const rawEn = lang === "en" && Array.isArray(post?.image_paths_en) ? post.image_paths_en : [];
  const out: any[] = [];
  for (let i = 0; i < raw.length; i++) {
    const it = typeof rawEn[i] === "string" && rawEn[i].trim() ? rawEn[i].trim() : raw[i];
    let path: string | null = null;
    if (typeof it === "string" && it) path = it;
    else if (it && typeof it === "object" && typeof it.path === "string" && it.path) path = it.path;
    if (!path) continue;
    const url = /^https?:\/\//i.test(path)
      ? path
      : `${SUPABASE_URL}/storage/v1/object/public/analysis-images/${path}`;
    out.push({ url, caption_ru: "", caption_en: "" });
  }
  return out;
}

function materializeLinkedSection(
  section: any,
  post: any,
  analysisTopic: { chat_id: number; thread_id: number | null } | null,
  lang: string,
): any {
  const headline = linkedHeadline(post, lang);
  const bodyRaw = ((lang === "ru" ? post.body_ru : post.body_en) ?? "").trim()
    || ((lang === "ru" ? post.body_en : post.body_ru) ?? "").trim();
  const tags = (post.hashtags ?? "").trim();
  const body = tags ? `${bodyRaw}\n\n${tags}` : bodyRaw;

  let extraHtml = "";
  const msgId = lang === "ru" ? post.message_id_ru : post.message_id_en;
  if (analysisTopic && msgId != null) {
    const url = buildTgMessageUrl(analysisTopic.chat_id, analysisTopic.thread_id, msgId);
    const label = lang === "ru" ? "→ В ЛЕНТЕ" : "→ IN FEED";
    extraHtml = `<a href="${escapeHtml(url)}">${label}</a>`;
  }

  return {
    ...section,
    headline_ru: lang === "ru" ? headline : section.headline_ru,
    headline_en: lang === "en" ? headline : section.headline_en,
    body_ru: lang === "ru" ? body : section.body_ru,
    body_en: lang === "en" ? body : section.body_en,
    chart_images: linkedCharts(post, lang),
    chart_image_url: null,
    extra_html: extraHtml,
    is_conclusion: false,
  };
}

// v36: "содержание" message, sent right after the cover. Links are unknown at send
// time (the sections do not exist yet), so it goes out as a plain list and is edited
// once every section has a message id. Not counted as a part of the series.
function buildNavigator(
  orderedSections: any[],
  lang: string,
  report: any,
  chatId: number | null,
  threadId: number | null,
  msgIdByIndex: (number | null)[] | null,
): string {
  const head = lang === "ru" ? "// СОДЕРЖАНИЕ" : "// CONTENTS";
  const lines: string[] = [];
  for (let i = 0; i < orderedSections.length; i++) {
    const sec = orderedSections[i];
    const labelRaw = ((lang === "ru" ? sec.section_label_ru : sec.section_label_en) ?? "").trim();
    const headlineRaw = ((lang === "ru" ? sec.headline_ru : sec.headline_en) ?? "").trim();
    const name = headlineRaw || labelRaw;
    if (!name) continue;
    const label = labelRaw || String(i + 1);
    const msgId = msgIdByIndex ? msgIdByIndex[i] : null;
    if (msgId != null && chatId != null) {
      const url = buildTgMessageUrl(chatId, threadId, msgId);
      lines.push(`${escapeHtml(label)}. <a href="${escapeHtml(url)}">${escapeHtml(name)}</a>`);
    } else {
      lines.push(`${escapeHtml(label)}. ${escapeHtml(name)}`);
    }
  }
  if (!lines.length) return "";
  return [head, "", lines.join("\n"), "", buildFullFooter(report, lang)].join("\n");
}

// v30: cover text builder that accepts an optional linkedBlock.
// Structure:
//   // BELFED ANALYTICS · <date>
//
//   <b>title</b>
//
//   subtitle (optional)
//
//   <linkedBlock>   ← NEW: numbered link list, no intro phrase
//
//   · Часть 1/N
//   · BELFED ANALYTICS · date · @bot · domain
function buildCoverText(
  report: any,
  standardCount: number,
  lang: string,
  opts: { includeSubtitle?: boolean; linkedBlock?: string } = {},
) {
  const date = fmtDate(report.report_date, lang);
  const title = lang === "ru" ? report.title_ru : (report.title_en ?? report.title_ru);
  const subtitle = lang === "ru" ? report.subtitle_ru : (report.subtitle_en ?? report.subtitle_ru);
  // v35: every section becomes its own post again, so the counter covers all of them.
  const partsLabel = lang === "ru" ? `Часть 1/${standardCount + 1}` : `Part 1/${standardCount + 1}`;

  const lines: string[] = [`// BELFED ANALYTICS · ${date}`, "", `<b>${escapeHtml(title)}</b>`];
  if (opts.includeSubtitle !== false && subtitle) lines.push("", escapeHtml(subtitle));
  if (opts.linkedBlock) lines.push("", opts.linkedBlock);
  lines.push("", `· ${partsLabel}`, buildFullFooter(report, lang));
  return lines.join("\n");
}

// v31: pick the largest cover caption variant that fits Telegram's limit.
// Limit depends on whether the report has a cover image:
//   - hasCoverImage=true  → sendPhoto branch → caption limit 1024.
//   - hasCoverImage=false → sendMessage branch → text limit 4096.
// Degradation order: [with subtitle + linked] → [no subtitle + linked] → [with subtitle, no linked].
// If none fit, the caller will fall back to posting the link block as a reply message.
function pickCoverCaption(report: any, standardCount: number, lang: string, linkedBlock: string, hasCoverImage: boolean): { caption: string; usedLinkedInCaption: boolean; usedSubtitle: boolean; needsReplyLinkBlock: boolean; limit: number } {
  const limit = hasCoverImage ? TG_CAPTION_LIMIT : TG_TEXT_LIMIT;

  // Attempt 1: everything.
  let text = buildCoverText(report, standardCount, lang, { includeSubtitle: true, linkedBlock });
  if (text.length <= limit) return { caption: text, usedLinkedInCaption: !!linkedBlock, usedSubtitle: true, needsReplyLinkBlock: false, limit };

  // Attempt 2: drop subtitle.
  if (linkedBlock) {
    text = buildCoverText(report, standardCount, lang, { includeSubtitle: false, linkedBlock });
    if (text.length <= limit) return { caption: text, usedLinkedInCaption: true, usedSubtitle: false, needsReplyLinkBlock: false, limit };
  }

  // Attempt 3: keep subtitle, drop linked block (will send it as reply).
  text = buildCoverText(report, standardCount, lang, { includeSubtitle: true, linkedBlock: "" });
  if (text.length <= limit) return { caption: text, usedLinkedInCaption: false, usedSubtitle: true, needsReplyLinkBlock: !!linkedBlock, limit };

  // Attempt 4: drop everything optional.
  text = buildCoverText(report, standardCount, lang, { includeSubtitle: false, linkedBlock: "" });
  const { caption } = trimCaption(text, limit);
  return { caption, usedLinkedInCaption: false, usedSubtitle: false, needsReplyLinkBlock: !!linkedBlock, limit };
}

// v30: standard-section captions. Now uses standardIdx / standardTotal, not overall.
function buildSectionCaptions(section: any, standardIdx: number, standardTotal: number, lang: string, isConclusion: boolean, report: any) {
  const labelRaw = (lang === "ru" ? section.section_label_ru : section.section_label_en) ?? "";
  const label = labelRaw.trim();
  const headlineRaw = (lang === "ru" ? section.headline_ru : section.headline_en) ?? "";
  const body = (lang === "ru" ? section.body_ru : section.body_en) ?? "";
  const extraHtml = (section.extra_html ?? "") as string;
  const charts = getCharts(section, lang);
  const partsLabel = isConclusion
    ? (lang === "ru" ? "ГЛАВНЫЙ ВЫВОД" : "KEY TAKEAWAY")
    : (lang === "ru" ? `Часть ${standardIdx + 2}/${standardTotal + 1}` : `Part ${standardIdx + 2}/${standardTotal + 1}`);
  const labelClean = labelTail(label).toLocaleLowerCase();
  const headlineClean = headlineRaw.trim().toLocaleLowerCase();
  const headline = (headlineClean && headlineClean !== labelClean) ? headlineRaw : "";

  function compose(opts: { includeLabel: boolean; includeChartCap: boolean; includeFullFooter: boolean }) {
    const lines: string[] = [];
    if (opts.includeLabel && label) lines.push(`// ${escapeHtml(label)}`);
    if (headline) lines.push(`<b>${escapeHtml(headline)}</b>`);
    if (lines.length) lines.push("");
    if (body) lines.push(escapeHtml(body));
    if (extraHtml) lines.push("", extraHtml);
    lines.push("");
    if (opts.includeFullFooter) lines.push(`· ${partsLabel}`, buildFullFooter(report, lang));
    else lines.push(buildMiniFooter(partsLabel));
    return lines.join("\n");
  }
  const showFullFooter = !!isConclusion;
  return {
    full:          compose({ includeLabel: true,  includeChartCap: false, includeFullFooter: showFullFooter }),
    compact:       compose({ includeLabel: true,  includeChartCap: false, includeFullFooter: showFullFooter }),
    minimal:       compose({ includeLabel: true,  includeChartCap: false, includeFullFooter: false }),
    ultraMinimal:  compose({ includeLabel: false, includeChartCap: false, includeFullFooter: false }),
    // v45: raw pieces for the article (rich message) layout.
    parts: { label, headline, body, extraHtml, partsLabel, isConclusion: !!isConclusion },
  };
}

// v45: classic delivery (photo / album caption / plain message, with a reply for any tail).
// Used for every section that fits its format and as the fallback when an article fails.
function splitForLimit(text: string, limit: number): { caption: string; tail: string | null } {
  if (tgVisibleLength(text) <= limit) return { caption: text, tail: null };
  return trimCaption(text, limit);
}

async function publishSectionClassic(
  chatId: number, threadId: number | null, charts: any[], caps: any, coverMsgId: number, silent: boolean,
): Promise<{ photo_msg_id: number | null; body_msg_id: number | null; mode: string; format: string; error: string | null }> {
  let photoMsgId: number | null = null; let bodyMsgId: number | null = null;
  let mode = "unknown"; let lastError: string | null = null;
  const candidates: [string, string][] = [
    [caps.full, "full"], [caps.compact, "compact"], [caps.minimal, "minimal"], [caps.ultraMinimal, "ultra_minimal"],
  ];
  let chosen: string | null = null; let chosenVariant = "ultra_minimal";
  for (const [text, m] of candidates) {
    if (tgVisibleLength(text) <= TG_CAPTION_LIMIT) { chosen = text; chosenVariant = m; break; }
  }

  if (charts.length >= 2) {
    await sleep(DELAY_BEFORE_MEDIA_GROUP_MS);
    const urls = charts.map((c: any) => c.url);
    if (chosen) {
      const r = await tgSendMediaGroupMultipart(chatId, threadId, urls, chosen, coverMsgId, silent);
      photoMsgId = r.msg_id; lastError = r.error ?? null;
      mode = photoMsgId ? `album_caption_${chosenVariant}` : `album_caption_${chosenVariant}_failed`;
    }
    if (!photoMsgId) {
      const r2 = await tgSendMediaGroupMultipart(chatId, threadId, urls, null, coverMsgId, silent);
      photoMsgId = r2.msg_id;
      if (!photoMsgId) lastError = `${lastError ?? ""};fallback_album_failed:${r2.error}`;
      else {
        mode = "album_then_reply_text";
        const { caption: head, tail } = trimCaption(caps.ultraMinimal);
        const replyText = (tail ? head.replace(/\n\n…$/, "") + "\n\n" + tail : head).slice(0, TG_TEXT_LIMIT);
        await sleep(400);
        const rTxt = await tgSendMessage(chatId, threadId, replyText, photoMsgId, null, silent);
        bodyMsgId = rTxt.msg_id;
        if (!bodyMsgId) lastError = `${lastError ?? ""};reply_text_failed:${rTxt.error}`;
      }
    }
    return { photo_msg_id: photoMsgId, body_msg_id: bodyMsgId, mode, format: "photo", error: lastError };
  }

  if (charts.length === 1) {
    const { caption, tail } = splitForLimit(caps.full, TG_CAPTION_LIMIT);
    const r = await tgSendPhotoMultipart(chatId, threadId, charts[0].url, caption, coverMsgId, silent);
    photoMsgId = r.msg_id; lastError = r.error ?? null;
    mode = photoMsgId ? "single_photo_caption" : "single_photo_caption_failed";
    if (tail && photoMsgId) {
      await sleep(400);
      const rTxt = await tgSendMessage(chatId, threadId, tail.slice(0, TG_TEXT_LIMIT), photoMsgId, null, silent);
      bodyMsgId = rTxt.msg_id;
      if (!bodyMsgId) lastError = `${lastError ?? ""};reply_text_failed:${rTxt.error}`;
    }
    return { photo_msg_id: photoMsgId, body_msg_id: bodyMsgId, mode, format: "photo", error: lastError };
  }

  // v45: no charts -> a plain message holds 4096 characters, not 1024.
  const { caption, tail } = splitForLimit(caps.full, TG_TEXT_LIMIT);
  const r = await tgSendMessage(chatId, threadId, caption, coverMsgId, null, silent);
  photoMsgId = r.msg_id; lastError = r.error ?? null;
  mode = photoMsgId ? "no_photo_text_only" : "no_photo_text_only_failed";
  if (tail && photoMsgId) {
    await sleep(400);
    const rTxt = await tgSendMessage(chatId, threadId, tail.slice(0, TG_TEXT_LIMIT), photoMsgId, null, silent);
    bodyMsgId = rTxt.msg_id;
    if (!bodyMsgId) lastError = `${lastError ?? ""};reply_text_failed:${rTxt.error}`;
  }
  return { photo_msg_id: photoMsgId, body_msg_id: bodyMsgId, mode, format: "text", error: lastError };
}

// v45: picks the delivery for a section. `fmt` comes from chooseSectionFormat(caps.full, charts).
async function publishSection(
  chatId: number, threadId: number | null, charts: any[], caps: any, coverMsgId: number, silent: boolean,
  fmt: { format: string }, articleHtml: string | null,
): Promise<{ photo_msg_id: number | null; body_msg_id: number | null; mode: string; format: string; error: string | null; fallback_reason: string | null }> {
  let fallbackReason: string | null = null;
  if (fmt.format === "article" && articleHtml) {
    const fit = richFits(articleHtml);
    if (!fit.ok) {
      fallbackReason = `article_${fit.reason}`;
      console.warn(`[analytics-publish v45] article does not fit (${fit.reason}); using classic delivery`);
    } else {
      const r = await tgSendRichMessage(chatId, threadId, articleHtml, coverMsgId, silent);
      if (r.msg_id) return { photo_msg_id: r.msg_id, body_msg_id: null, mode: "article", format: "article", error: null, fallback_reason: null };
      fallbackReason = `article_send_failed:${r.error}`;
      console.warn(`[analytics-publish v45] article send failed (${r.error}); using classic delivery`);
    }
  }
  const out = await publishSectionClassic(chatId, threadId, charts, caps, coverMsgId, silent);
  return { ...out, fallback_reason: fallbackReason };
}

Deno.serve(async (req) => {
  const origin = req.headers.get("origin");
  const headers = cors(origin);
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (req.method !== "POST") return new Response(JSON.stringify({ ok: false, error: "method" }), { status: 405, headers: { ...headers, "content-type": "application/json" } });
  if (req.headers.get("x-bot-secret") !== BOT_SECRET) return new Response(JSON.stringify({ ok: false, error: "unauthorized" }), { status: 401, headers: { ...headers, "content-type": "application/json" } });

  let body: any;
  try { body = await req.json(); } catch { return new Response(JSON.stringify({ ok: false, error: "bad_json" }), { status: 400, headers: { ...headers, "content-type": "application/json" } }); }
  const pdfOnly = !!body.pdf_retry_id;
  const respond = (data: unknown, status = 200) => new Response(JSON.stringify(data),
    {status, headers:{...headers,"content-type":"application/json"}});
  if (body.pdf_only || (pdfOnly && (body.report_id || body.force || body.dry_run || body.test_mode ||
      !Array.isArray(body.langs) || !body.langs.length || body.langs.some((l:unknown) => l !== "ru" && l !== "en")))) {
    return respond({error:"invalid_pdf_retry"},400);
  }
  if (pdfOnly) body.report_id = body.pdf_retry_id;
  if (!body.report_id) return respond({ ok: false, error: "report_id_required" },400);

  let { data: report, error: rErr } = await supa.from("analytics_reports").select("*").eq("id", body.report_id).maybeSingle();
  if (rErr || !report) return new Response(JSON.stringify({ ok: false, error: "report_not_found" }), { status: 404, headers: { ...headers, "content-type": "application/json" } });

  // v37: atomic claim so a duplicate request cannot send the series twice.
  // Two concurrent invocations (double click, browser retry, overlapping cron) both
  // used to run to completion and the reader got the whole series twice. The update
  // below succeeds for exactly one caller; the loser exits with 409. A stale lock
  // older than LOCK_TTL_MS is reclaimed so a crashed run cannot block publishing.
  // v48: test sends never touch the database (no lock, ids, status or email flags).
  const noDbWrites = !!body.dry_run || !!body.test_mode;
  const claimAt = new Date().toISOString();
  const releaseLock = async () => {
    if (noDbWrites) return;
    const { error } = await supa.from("analytics_reports").update({ tg_publish_lock: null }).eq("id", body.report_id).eq("tg_publish_lock",claimAt);
    if (error) console.error("[analytics-publish v37] lock release failed:", error.message);
  };
  if (!noDbWrites) {
    const cutoff = new Date(Date.now() - LOCK_TTL_MS).toISOString();
    const { data: claimed, error: lockErr } = await supa
      .from("analytics_reports")
      .update({ tg_publish_lock: claimAt })
      .eq("id", body.report_id)
      .or(`tg_publish_lock.is.null,tg_publish_lock.lt.${cutoff}`)
      .select("*");
    if (lockErr) {
      return respond({ok:false,error:"publish_lock_failed"},503);
    } else if (!claimed || claimed.length === 0) {
      console.warn(`[analytics-publish v37] duplicate publish rejected for ${body.report_id}`);
      return new Response(JSON.stringify({ ok: false, error: "publish_in_progress" }), { status: 409, headers: { ...headers, "content-type": "application/json" } });
    }
    report = claimed[0];
  }

  if (pdfOnly) {
    if (noDbWrites) return respond({error:"invalid_pdf_retry"},400);
    if (report.status !== "published") {
      await releaseLock();
      return respond({error:"report_not_published"},409);
    }
    const results: Record<string,any> = {};
    for (const lang of new Set<string>(body.langs)) {
      const key = "tg_message_ids_" + lang;
      const previous = report[key];
      const url = report["pdf_url_" + lang];
      if (previous?.pdf_msg_id) {
        results[lang] = {skipped:"pdf_already_sent",pdf_msg_id:previous.pdf_msg_id};
        continue;
      }
      if (!previous?.cover || !previous.chat_id || !url) {
        results[lang] = {pdf_error:"missing_cover_or_pdf"};
        continue;
      }
      const filename = `belfed-${String(report.slug ?? "report").replace(/[^A-Za-z0-9._-]/g,"_")}-${lang}.pdf`;
      const sent = await tgSendDocument(previous.chat_id,previous.thread_id,url,filename,previous.cover,true);
      const receipt = {...previous, pdf_msg_id:sent.msg_id};
      if (sent.msg_id) delete receipt.pdf_error;
      else receipt.pdf_error = sent.error || "delivery_unconfirmed";
      results[lang] = receipt;
      const saved = await supa.from("analytics_reports").update({[key]:receipt})
        .eq("id",body.report_id).eq("tg_publish_lock",claimAt).select("id");
      // Do not unlock immediately if Telegram accepted a file but the DB write failed.
      if (saved.error || !saved.data?.length) return respond({ok:false,error:"receipt_save_failed",results},503);
    }
    await releaseLock();
    return respond({ok:true,pdf_only:true,results});
  }

  const { data: sections, error: sErr } = await supa.from("analytics_sections").select("*").eq("report_id", body.report_id).order("position", { ascending: true });
  if (sErr) {
    await releaseLock();
    return new Response(JSON.stringify({ ok: false, error: sErr.message }), { status: 500, headers: { ...headers, "content-type": "application/json" } });
  }

  const allSections = sections ?? [];
  // v30: split into linked (link cards in cover) and standard (own TG posts).
  const { standard: standardSections, linked: linkedSections } = partitionSections(allSections);

  // v30: fetch linked post metadata once (used across langs).
  const postsById = new Map<string, any>();
  if (linkedSections.length > 0) {
    const ids = linkedSections.map((s: any) => s.linked_post_id).filter(Boolean);
    if (ids.length > 0) {
      const { data: posts, error: pErr } = await supa
        .from("analysis_posts")
        .select("id, slug, ticker, company_name, destination, headline_ru, headline_en, body_ru, body_en, hashtags, image_paths, image_paths_en, status, message_id_ru, message_id_en, publish_to_ru, publish_to_en")
        .in("id", ids);
      if (pErr) {
        console.warn(`[analytics-publish v30] linked post fetch failed: ${pErr.message}`);
      } else {
        for (const p of posts ?? []) postsById.set(p.id, p);
      }
    }
  }

  const langs = body.langs ?? ["ru", "en"];
  const silent = !!body.silent;
  // v47: everything after the cover is always silent; only the cover may notify.
  const followSilent = true;
  const results: any = {};

  const publishLang = async (lang: string) => {
    // v38: idempotency. The 5-minute lock only protects against *concurrent* duplicates.
    // A run that failed partway, or a second attempt made minutes later, still resent the
    // whole series into a live channel. A report that already has a cover message id for
    // this language is never sent again unless the caller passes force=true.
    const alreadySent = lang === "ru" ? report.tg_message_ids_ru : report.tg_message_ids_en;
    if (!body.dry_run && !body.test_mode && !body.force && alreadySent && alreadySent.cover) {
      console.warn(`[analytics-publish v38] ${lang}: already published (cover ${alreadySent.cover}), skipping`);
      results[lang] = { skipped: "already_published", cover: alreadySent.cover, chat_id: alreadySent.chat_id ?? null };
      return;
    }

    const topic = await getTopic(lang, "analytics", !!body.test_mode);
    if (!topic) { results[lang] = { skipped: "no_active_topic" }; return; }

    // v30: resolve the analysis (timeline posts) topic for THIS lang — used to build
    // t.me/c/<...> links to the linked posts. If missing, link block is empty for this lang.
    const analysisTopic = linkedSections.length > 0
      ? await getTopic(lang, "analysis", !!body.test_mode)
      : null;

    if (linkedSections.length > 0 && !analysisTopic) {
      console.warn(`[analytics-publish v30] no analysis topic for lang=${lang}; linked block will be empty`);
    }

    // v35: linked sections are published in full below, so the cover carries no link
    // block. That frees the caption budget the subtitle needs. buildLinkedBlock is kept
    // for the dry-run preview only.
    const linkedBlock = buildLinkedBlock(linkedSections, postsById, analysisTopic, lang);

    // Publish order follows `position`, so labels 01..09 match Часть 2..10.
    const orderedSections: any[] = [];
    for (const section of allSections) {
      if (!section.linked_post_id) { orderedSections.push(section); continue; }
      const post = postsById.get(section.linked_post_id);
      if (!post) {
        console.warn(`[analytics-publish v35] linked post ${section.linked_post_id} not found; skipping section ${section.position}`);
        continue;
      }
      orderedSections.push(materializeLinkedSection(section, post, analysisTopic, lang));
    }
    const totalSections = orderedSections.length;

    const coverReplyMarkup = buildCoverReplyMarkup(report, lang);
    const coverUrl = report[`cover_image_url_${lang}`] || report.cover_image_url || null;
    const cover = pickCoverCaption(report, totalSections, lang, "", !!coverUrl);
    // v49: optional PDF attachment for this language (no cross-language fallback).
    const pdfUrl = report[`pdf_url_${lang}`] || null;
    const pdfFileName = `belfed-${String(report.slug ?? "report").replace(/[^A-Za-z0-9._-]/g, "_")}-${lang}.pdf`;

    if (body.dry_run) {
      results[lang] = {
        cover_preview: cover.caption,
        cover_len: cover.caption.length,
        cover_limit: cover.limit,
        has_cover_image: !!coverUrl,
        cover_image_url: coverUrl,
        has_pdf: !!pdfUrl,
        pdf_url: pdfUrl,
        used_linked_in_caption: cover.usedLinkedInCaption,
        used_subtitle: cover.usedSubtitle,
        needs_reply_link_block: cover.needsReplyLinkBlock,
        navigator_preview: buildNavigator(orderedSections, lang, report, null, null, null),
        linked_block_preview: linkedBlock,
        linked_sections_count: linkedSections.length,
        standard_sections_count: standardSections.length,
        total_sections_count: totalSections,
        section_previews: orderedSections.map((s: any, i: number) => {
          const caps = buildSectionCaptions(s, i, totalSections, lang, !!s.is_conclusion, report);
          const secCharts = getCharts(s, lang);
          const fmt = chooseSectionFormat(caps.full, secCharts.length);
          const art = fmt.format === "article" ? buildSectionArticleHtml(caps.parts, secCharts, lang, report) : null;
          return {
            position: s.position,
            linked: !!s.linked_post_id,
            preview: caps.full,
            full_len: caps.full.length, compact_len: caps.compact.length,
            minimal_len: caps.minimal.length, ultra_minimal_len: caps.ultraMinimal.length,
            chart_count: secCharts.length,
            format: fmt.format, visible_len: fmt.len, format_limit: fmt.limit,
            article_preview: art, article_fit: art ? richFits(art) : null,
          };
        }),
      };
      return;
    }

    // Send cover.
    let coverMsgId: number | null = null; let coverError: string | null = null;
    if (coverUrl) {
      const r = await tgSendPhotoUrl(topic.chat_id, topic.thread_id, coverUrl, cover.caption, null, coverReplyMarkup, silent);
      coverMsgId = r.msg_id; coverError = r.error ?? null;
    } else {
      const r = await tgSendMessage(topic.chat_id, topic.thread_id, cover.caption, null, coverReplyMarkup, silent);
      coverMsgId = r.msg_id; coverError = r.error ?? null;
    }
    if (!coverMsgId) { results[lang] = { error: "cover_send_failed", tg_error: coverError }; return; }

    // v30: If link block didn't fit in the caption, send it as a reply message.
    let linkReplyMsgId: number | null = null;
    if (cover.needsReplyLinkBlock && linkedBlock) {
      await sleep(400);
      const r = await tgSendMessage(topic.chat_id, topic.thread_id, linkedBlock, coverMsgId, null, followSilent);
      linkReplyMsgId = r.msg_id;
      if (!linkReplyMsgId) console.warn(`[analytics-publish v30] link block reply message failed: ${r.error}`);
    }

    // v36: navigator right after the cover, links filled in by an edit at the end.
    let navMsgId: number | null = null;
    const navPlain = buildNavigator(orderedSections, lang, report, null, null, null);
    if (navPlain) {
      await sleep(400);
      const rNav = await tgSendMessage(topic.chat_id, topic.thread_id, navPlain, coverMsgId, null, followSilent);
      navMsgId = rNav.msg_id;
      if (!navMsgId) console.warn(`[analytics-publish v36] navigator send failed: ${rNav.error}`);
    }

    const sectionResults: any[] = [];
    const sectionMsgIds: (number | null)[] = [];
    // v35: iterate EVERY section, linked ones included, in position order.
    for (let i = 0; i < orderedSections.length; i++) {
      const section = orderedSections[i];
      const charts = getCharts(section, lang);
      const caps = buildSectionCaptions(section, i, totalSections, lang, !!section.is_conclusion, report);
      // v45: format is chosen from the visible length of the message and the chart count.
      const fmt = chooseSectionFormat(caps.full, charts.length);
      const articleHtml = fmt.format === "article" ? buildSectionArticleHtml(caps.parts, charts, lang, report) : null;
      const out = await publishSection(topic.chat_id, topic.thread_id, charts, caps, coverMsgId, followSilent, fmt, articleHtml);
      const sectionResult: any = {
        section_id: section.id, position: section.position,
        linked: !!section.linked_post_id,
        photo_msg_id: out.photo_msg_id, body_msg_id: out.body_msg_id,
        charts: charts.length, mode: out.mode, format: out.format, visible_len: fmt.len,
      };
      if (out.fallback_reason) sectionResult.fallback_reason = out.fallback_reason;
      if (out.error) sectionResult.error = out.error;
      sectionResults.push(sectionResult);
      sectionMsgIds.push(out.photo_msg_id ?? out.body_msg_id ?? null);
      await sleep(DELAY_BETWEEN_SECTIONS_MS);
    }
    // v36: now that every section has a message id, turn the navigator into links.
    let navLinked = false; let navEditError: string | null = null;
    if (navMsgId && sectionMsgIds.some((id) => id != null)) {
      const navFull = buildNavigator(orderedSections, lang, report, topic.chat_id, topic.thread_id, sectionMsgIds);
      if (navFull && navFull !== navPlain) {
        await sleep(400);
        const rEdit = await tgEditMessageText(topic.chat_id, navMsgId, navFull);
        navLinked = rEdit.ok;
        navEditError = rEdit.error;
        if (!rEdit.ok) console.warn(`[analytics-publish v36] navigator edit failed: ${rEdit.error}`);
      }
    }

    // v49: after the whole series, send the report's PDF as a document reply to
    // the cover (silent, like every follow-up message). A failure is reported
    // but does not fail the publish: the series is already in the channel.
    let pdfMsgId: number | null = null; let pdfError: string | null = null;
    if (pdfUrl) {
      await sleep(DELAY_BETWEEN_SECTIONS_MS);
      const rPdf = await tgSendDocument(topic.chat_id, topic.thread_id, pdfUrl, pdfFileName, coverMsgId, followSilent);
      pdfMsgId = rPdf.msg_id;
      pdfError = rPdf.error ?? null;
      if (!pdfMsgId) console.warn(`[analytics-publish v49] ${lang}: PDF document send failed: ${pdfError}`);
    }

    results[lang] = {
      chat_id: topic.chat_id,
      thread_id: topic.thread_id,
      cover: coverMsgId,
      nav_msg_id: navMsgId,
      nav_linked: navLinked,
      nav_edit_error: navEditError,
      link_reply_msg_id: linkReplyMsgId,
      linked_count: linkedSections.length,
      pdf_msg_id: pdfMsgId,
      ...(pdfUrl && !pdfMsgId ? { pdf_error: pdfError } : {}),
      sections: sectionResults,
    };
  };

  // v44: RU and EN go to different chats, and Telegram's ~20 messages/minute group limit is
  // per chat, so both languages are published concurrently. That halves the run time and
  // leaves room to honour retry_after without hitting the 150 s response limit. Test mode
  // may route EN to the RU chat, so it stays sequential.
  if (body.test_mode) { for (const lang of langs) await publishLang(lang); }
  else await Promise.all(langs.map((lang: string) => publishLang(lang)));

  if (!noDbWrites) {
    const update: any = { tg_publish_lock: null };
    if (results.ru?.cover && !results.ru.skipped) update.tg_message_ids_ru = results.ru;
    if (results.en?.cover && !results.en.skipped) update.tg_message_ids_en = results.en;
    if (report.status !== "published") {
      update.status = "published";
      update.published_at = new Date().toISOString();
      if (report.email_send_to_premium !== false) update.email_send_to_premium = true;
      if (!report.email_send_at) update.email_send_at = new Date().toISOString();
    }
    const saved = await supa.from("analytics_reports").update(update).eq("id", body.report_id).eq("tg_publish_lock",claimAt).select("id");
    if (saved.error || !saved.data?.length) return respond({ok:false,error:"receipt_save_failed",results},503);
  }

  return new Response(JSON.stringify({ ok: true, results }), { status: 200, headers: { ...headers, "content-type": "application/json" } });
});
