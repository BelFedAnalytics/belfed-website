// Pure text helpers for drafts-bot-webhook. No network, no Deno APIs, so the
// same file is covered by tests/drafts-voice-text.test.mjs under Node.

const TG_LIMIT = 3900; // Telegram allows 4096; leave room for markup.

export function esc(s) {
  return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

// House style that must hold whatever the model returned: no long dashes, no
// exclamation marks, no emoji.
export function clean(s) {
  return String(s ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(/[\u2012\u2013\u2014\u2015\u2212]/g, "-")
    .replace(/--+/g, "-")
    .replace(/\?!+/g, "?")
    .replace(/!+/g, ".")
    .replace(/\.{4,}/g, "...")
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{200D}]/gu, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// The team says "сделки" and "работа команды". Returns true when the banned
// word survived in a draft, so the reply can warn about it.
export function hasBannedWord(s) {
  return /сигнал|\bsignals?\b/i.test(String(s ?? ""));
}

export function redact(s) {
  return String(s ?? "")
    .replace(/sk-[A-Za-z0-9_*\-]{6,}/g, "sk-***")
    .replace(/bot\d{6,}:[A-Za-z0-9_\-]{20,}/g, "bot***")
    .replace(/Bearer\s+[A-Za-z0-9._\-]{12,}/g, "Bearer ***");
}

export function minutesLabel(sec) {
  const s = Number(sec) || 0;
  if (!s) return "";
  if (s < 60) return `${s} сек`;
  return `${String(Math.round((s / 60) * 10) / 10).replace(".", ",")} мин`;
}

// Model output -> safe, normalised object. Anything unexpected becomes empty.
export function normalise(raw) {
  const o = raw && typeof raw === "object" ? raw : {};
  const arr = (v) => (Array.isArray(v) ? v : []);
  const post = clean(typeof o.post_text === "string" ? o.post_text : "");
  const plan = arr(o.plan).map((p) => clean(typeof p === "string" ? p : "")).filter(Boolean).slice(0, 8);
  const check = arr(o.check)
    .map((c) => ({
      item: clean(c?.item).slice(0, 80),
      heard: clean(c?.heard).slice(0, 200),
      note: clean(c?.note).slice(0, 200),
    }))
    .filter((c) => c.item || c.heard)
    .slice(0, 40);
  const flags = arr(o.flags).map((f) => clean(typeof f === "string" ? f : "").slice(0, 300)).filter(Boolean).slice(0, 8);
  if (hasBannedWord(post) || plan.some(hasBannedWord)) {
    flags.push("В черновике осталось слово, которое команда не использует. Замените его на «сделка» или «сценарий».");
  }
  return { post, plan, check, flags };
}

export function planText(plan) {
  if (!plan.length) return "";
  return ["План записи, 60-90 секунд одним дублем", "", ...plan.map((p, i) => `${i + 1}. ${p}`)].join("\n");
}

export function checkPlain(check, flags) {
  const lines = check.map((c) => `- ${c.item}${c.heard ? `: «${c.heard}»` : ""}${c.note ? ` (${c.note})` : ""}`);
  return [...lines, ...flags.map((f) => `! ${f}`)].join("\n");
}

// Third reply: what to verify, warnings, then the transcript in a collapsed
// quote. Returns an array of HTML messages, each within the Telegram limit.
export function checkMessages({ check, flags, transcript, meta }) {
  const parts = [];
  parts.push("<b>Сверка перед публикацией</b>");
  parts.push(
    check.length
      ? check
          .map((c) => `• <b>${esc(c.item)}</b>${c.heard ? `: «${esc(c.heard)}»` : ""}${c.note ? `\n   <i>${esc(c.note)}</i>` : ""}`)
          .join("\n")
      : "Тикеров и чисел в заметке не нашлось.",
  );
  if (flags.length) {
    parts.push("<b>Обратить внимание</b>\n" + flags.map((f) => `• ${esc(f)}`).join("\n"));
  }
  let head = parts.join("\n\n");
  if (head.length > TG_LIMIT) head = head.slice(0, TG_LIMIT - 1) + "…";
  const tail = meta ? `\n\n<i>${esc(meta)}</i>` : "";
  const quote = (t) => `<b>Расшифровка</b>\n<blockquote expandable>${esc(t)}</blockquote>`;
  const t = String(transcript ?? "").trim();
  if (!t) return [head + tail];
  const one = `${head}\n\n${quote(t)}${tail}`;
  if (one.length <= TG_LIMIT) return [one];
  const out = [head];
  // Escaping can lengthen a chunk, so shrink the window until every part fits.
  let max = 3300;
  let chunks = splitText(t, max);
  while (chunks.some((c) => esc(c).length > 3700) && max > 300) {
    max = Math.floor(max * 0.7);
    chunks = splitText(t, max);
  }
  chunks.forEach((c, i) => out.push(quote(c) + (i === chunks.length - 1 ? tail : "")));
  return out;
}

// Split long text on paragraph, sentence or word borders.
export function splitText(s, max = TG_LIMIT) {
  const out = [];
  let rest = String(s ?? "").trim();
  while (rest.length > max) {
    const win = rest.slice(0, max);
    let cut = win.lastIndexOf("\n\n");
    if (cut < max * 0.4) cut = Math.max(win.lastIndexOf(". "), win.lastIndexOf("\n")) + 1;
    if (cut < max * 0.4) cut = win.lastIndexOf(" ");
    if (cut < max * 0.4) cut = max;
    out.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out;
}

export function audioName(filePath, mime) {
  let ext = (String(filePath || "").split(".").pop() || "").toLowerCase();
  if (!/^[a-z0-9]{2,5}$/.test(ext)) ext = "";
  if (ext === "oga" || ext === "opus" || (!ext && /ogg|opus/.test(mime || ""))) ext = "ogg";
  if (!ext) ext = /mpeg|mp3/.test(mime || "") ? "mp3" : /mp4|m4a|aac/.test(mime || "") ? "m4a" : /wav/.test(mime || "") ? "wav" : "ogg";
  const type = { ogg: "audio/ogg", mp3: "audio/mpeg", m4a: "audio/mp4", mp4: "audio/mp4", wav: "audio/wav", webm: "audio/webm", flac: "audio/flac" }[ext] || mime || "application/octet-stream";
  return { name: `note.${ext}`, type };
}

const RU_DAYS = ["воскресенье", "понедельник", "вторник", "среда", "четверг", "пятница", "суббота"];
const RU_MONTHS = ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"];
export function mskDate(d = new Date()) {
  const m = new Date(d.getTime() + 3 * 3600 * 1000);
  return `${m.getUTCDate()} ${RU_MONTHS[m.getUTCMonth()]} ${m.getUTCFullYear()}, ${RU_DAYS[m.getUTCDay()]}`;
}
