// onboarding-msg3 v2 — "weekly proof" message, day 2 of onboarding.
// Split by direction (equities / crypto and commodities), mirroring the two
// public results pages. 7-day activity comes from get_onboarding_weekly_content
// (same source as the weekly digest); the long-run track record comes from the
// trades-feed function (public mode) with the same counting rule as
// belfed.ru/ru/equities.html and belfed.ru/ru/trades.html.

import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const TG_TOKEN = Deno.env.get("TELEGRAM_BOT_TOKEN")!;

const DASHBOARD_URL = "https://belfed.com/auth";
const GROUP_INVITE_URL = "https://t.me/belfedbot?start=invite";

// Ledger is read through trades-feed in its public mode (closed trades only):
// no Authorization header is sent, so non-closed rows never reach this function.
const TRADES_FEED_URL = `${SUPABASE_URL}/functions/v1/trades-feed`;
const SHEET_TABS: Array<{ key: Dir; gid: string }> = [
  { key: "eq", gid: "0" },
  { key: "cc", gid: "1219794768" },
];

const GATE_MIN_WINRATE_90D = 40;
const GATE_MIN_CLOSED_90D = 20;
const GATE_MIN_CLOSED_90D_PER_DIR = 5;

const admin = createClient(SUPABASE_URL, SERVICE_ROLE, {
  auth: { autoRefreshToken: false, persistSession: false },
});

type Dir = "eq" | "cc";
type Leg = { closed_all: number; total_r_all: number; closed_90d: number; wins_90d: number; total_r_90d: number; winrate_90d: number };
type Track = { eq: Leg; cc: Leg; combined: Leg };

function emptyLeg(): Leg {
  return { closed_all: 0, total_r_all: 0, closed_90d: 0, wins_90d: 0, total_r_90d: 0, winrate_90d: 0 };
}

function parseCSV(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQ = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) {
      if (c === '"') {
        if (text[i + 1] === '"') { cell += '"'; i++; } else inQ = false;
      } else cell += c;
      continue;
    }
    if (c === '"') { inQ = true; continue; }
    if (c === ",") { row.push(cell); cell = ""; continue; }
    if (c === "\r") continue;
    if (c === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; continue; }
    cell += c;
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

function parseSheetDate(s: string): Date | null {
  const t = (s || "").trim();
  if (!t) return null;
  let m = t.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  m = t.match(/^(\d{1,2})[./](\d{1,2})[./](\d{4})$/);
  if (m) return new Date(Date.UTC(+m[3], +m[2] - 1, +m[1]));
  const d = new Date(t);
  return isNaN(d.getTime()) ? null : d;
}

function finalize(l: Leg): Leg {
  l.winrate_90d = l.closed_90d > 0 ? Math.round((100 * l.wins_90d) / l.closed_90d) : 0;
  return l;
}

async function fetchTrackRecord(): Promise<Track> {
  const now = Date.now();
  const legs: Record<Dir, Leg> = { eq: emptyLeg(), cc: emptyLeg() };
  for (const tab of SHEET_TABS) {
    const url = `${TRADES_FEED_URL}?gid=${tab.gid}`;
    const r = await fetch(url, { cache: "no-store" });
    if (!r.ok) throw new Error(`sheet ${tab.key} http ${r.status}`);
    const rows = parseCSV(await r.text());
    const leg = legs[tab.key];
    for (let i = 1; i < rows.length; i++) {
      const row = rows[i];
      if (!row || row.length < 10) continue;
      const ticker = (row[1] || "").trim();
      if (!ticker || ticker.toLowerCase() === "ticker") continue;
      if ((row[3] || "").trim().toLowerCase() !== "closed") continue;
      const rv = parseFloat((row[9] || "").trim().replace(",", "."));
      if (!isFinite(rv)) continue;
      leg.closed_all++;
      leg.total_r_all += rv;
      const d = parseSheetDate(row[5] || "");
      if (!d) continue;
      if ((now - d.getTime()) / 86400000 <= 90) {
        leg.closed_90d++;
        leg.total_r_90d += rv;
        if (rv > 0) leg.wins_90d++;
      }
    }
  }
  const combined = emptyLeg();
  for (const k of ["eq", "cc"] as Dir[]) {
    combined.closed_all += legs[k].closed_all;
    combined.total_r_all += legs[k].total_r_all;
    combined.closed_90d += legs[k].closed_90d;
    combined.wins_90d += legs[k].wins_90d;
    combined.total_r_90d += legs[k].total_r_90d;
  }
  return { eq: finalize(legs.eq), cc: finalize(legs.cc), combined: finalize(combined) };
}

type PosStats = { opened_new: number; closed: number; targets_hit: number; active: number };
type Weekly = {
  analysis: { total_posts: number; stocks: { count: number }; crypto_commodities: { count: number } };
  timeline: { count: number };
  reviews: unknown[];
  positions: { stocks: PosStats; crypto_commodities: PosStats };
};

type DirActivity = { analysis: number; opened: number; targets_hit: number; active: number };
type Activity = { timeline_7d: number; reports_7d: number; eq: DirActivity; cc: DirActivity };

async function fetchActivity(lang: "ru" | "en", weekStart: string, weekEnd: string): Promise<Activity> {
  const { data, error } = await admin.rpc("get_onboarding_weekly_content", {
    p_lang: lang, p_week_start: weekStart, p_week_end: weekEnd,
  });
  if (error) throw new Error(`rpc error: ${error.message}`);
  const d = data as Weekly;
  const mk = (a: number, p: PosStats): DirActivity => ({
    analysis: Number(a ?? 0),
    opened: Number(p?.opened_new ?? 0),
    targets_hit: Number(p?.targets_hit ?? 0),
    active: Number(p?.active ?? 0),
  });
  return {
    timeline_7d: Number(d.timeline?.count ?? 0),
    reports_7d: Array.isArray(d.reviews) ? d.reviews.length : 0,
    eq: mk(d.analysis?.stocks?.count ?? 0, d.positions.stocks),
    cc: mk(d.analysis?.crypto_commodities?.count ?? 0, d.positions.crypto_commodities),
  };
}

function plurRu(n: number, one: string, few: string, many: string): string {
  const m10 = n % 10, m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 10 || m100 >= 20)) return few;
  return many;
}

function fmtNum(n: number, lang: "ru" | "en"): string {
  return Math.round(n).toLocaleString(lang === "en" ? "en-US" : "ru-RU").replace(/\u00A0/g, " ");
}

function fmtR(v: number): string {
  return `${v >= 0 ? "+" : "−"}${Math.abs(v).toFixed(2)}R`;
}

function buildMessage(lang: "ru" | "en", a: Activity, tr: Track, inGroup: boolean, catchup = false) {
  const c = tr.combined;
  const showTrack = c.winrate_90d >= GATE_MIN_WINRATE_90D && c.closed_90d >= GATE_MIN_CLOSED_90D && c.total_r_all > 0;
  const lines: string[] = [];
  const en = lang === "en";

  const L = en
    ? {
        intro: "Two days in. A short summary so you can see the rhythm of the service.",
        introCatchup: "A short summary so you can see the rhythm of the service.",
        act: "📊 <b>Over the past 7 days</b>",
        feed: (n: number) => `• Entries in the Feed: ${n}`,
        reports: (n: number) => `• Market reports: ${n}`,
        eq: "🔹 <b>Equities</b>",
        cc: "🔹 <b>Crypto and commodities</b>",
        actRow: (d: DirActivity) =>
          `Asset analysis: ${d.analysis} · Positions opened: ${d.opened} · Targets hit: ${d.targets_hit} · Working now: ${d.active}`,
        track: "📈 <b>How we work on the long run</b>",
        wr: (l: Leg) => `Past 3 months: ${l.winrate_90d}% of trades closed in profit out of ${l.closed_90d}`,
        all: (l: Leg) => `Since the start: ${fmtR(l.total_r_all)} across ${l.closed_all} closed positions`,
        thin: (l: Leg) => `Past 3 months: ${l.closed_90d} closed, too few for a meaningful percentage`,
        rExpl:
          "We work in units of R rather than percentages, so results do not depend on the size of your account. One R = the unit of risk you define for a trade yourself.",
        example: (r: number, units: string, dir: string) =>
          `<i>For example, with a 10,000 portfolio and 1% risk per position: 1R = 100 units, and ${fmtR(r)} on ${dir} over the past 3 months = +${units} units.</i>`,
        dirEq: "equities",
        dirCc: "crypto and commodities",
        ctaInHdr: "🔍 <b>What to try today</b>",
        ctaIn:
          "You are already in the closed group, which carries the main flow of updates. Now try a personal breakdown: pick any ticker you hold or watch and request an analysis. It is the best way to understand how we look at a specific asset.",
        ctaOutHdr: "💬 <b>What to try today</b>",
        ctaOut:
          "All alerts on our trades and operational comments go into the closed BelFed Analytics group. If you have not been there yet, now is the moment, it is the easiest place to follow live updates on positions.",
      }
    : {
        intro: "Прошло два дня. Небольшая сводка, чтобы вы видели ритм сервиса.",
        introCatchup: "Короткая сводка, чтобы вы видели ритм сервиса.",
        act: "📊 <b>За последние 7 дней</b>",
        feed: (n: number) => `• Записей в Ленте: ${n}`,
        reports: (n: number) => `• Обзоров рынка: ${n}`,
        eq: "🔹 <b>Акции</b>",
        cc: "🔹 <b>Крипто и сырьё</b>",
        actRow: (d: DirActivity) =>
          `Разборов активов: ${d.analysis} · Открыто позиций: ${d.opened} · Целей достигнуто: ${d.targets_hit} · В работе: ${d.active}`,
        track: "📈 <b>Как мы работаем на дистанции</b>",
        wr: (l: Leg) => `За 3 месяца: ${l.winrate_90d}% сделок в плюс из ${l.closed_90d} закрытых`,
        all: (l: Leg) =>
          `С начала сервиса: ${fmtR(l.total_r_all)} на ${l.closed_all} закрытых ${plurRu(l.closed_all, "позиции", "позициях", "позициях")}`,
        thin: (l: Leg) => `За 3 месяца: закрыто ${l.closed_90d}, этого мало для показательного процента`,
        rExpl:
          "Мы работаем в единицах R, а не в процентах, чтобы результаты не зависели от размера вашего депозита. Один R = единица риска, которую вы сами определяете для сделки.",
        example: (r: number, units: string, dir: string) =>
          `<i>Например, при портфеле 10 000 и риске 1% на позицию: 1R = 100 единиц, а ${fmtR(r)} по ${dir} за последние 3 месяца = +${units} единиц.</i>`,
        dirEq: "акциям",
        dirCc: "крипто и сырью",
        ctaInHdr: "🔍 <b>Что попробовать сегодня</b>",
        ctaIn:
          "Вы уже в закрытой группе, там основной поток обновлений. Теперь попробуйте персональный разбор: выберите любой тикер, который держите или наблюдаете, и запросите анализ. Это лучший способ понять, как мы смотрим на конкретный актив.",
        ctaOutHdr: "💬 <b>Что попробовать сегодня</b>",
        ctaOut:
          "Все оповещения о наших торговых сделках и оперативные комментарии идут в закрытой группе BelFed Analytics. Если ещё не заходили, самое время, там проще всего следить за живыми обновлениями по позициям.",
      };

  lines.push(catchup ? L.introCatchup : L.intro, "");
  lines.push(L.act);
  lines.push(L.feed(a.timeline_7d));
  // A quiet week for reports is normal (they run a few times a month), so we omit
  // the line entirely rather than showing a zero next to a live direction.
  if (a.reports_7d > 0) lines.push(L.reports(a.reports_7d));
  lines.push("");
  lines.push(L.eq);
  lines.push(L.actRow(a.eq), "");
  lines.push(L.cc);
  lines.push(L.actRow(a.cc), "");

  if (showTrack) {
    lines.push(L.track, "");
    for (const [hdr, leg] of [[L.eq, tr.eq], [L.cc, tr.cc]] as Array<[string, Leg]>) {
      if (leg.closed_all === 0) continue;
      lines.push(hdr);
      lines.push(leg.closed_90d >= GATE_MIN_CLOSED_90D_PER_DIR ? L.wr(leg) : L.thin(leg));
      lines.push(L.all(leg), "");
    }
    lines.push(L.rExpl, "");
    // Directions are normally traded as separate portfolios, so the worked
    // example never sums them: it uses the stronger direction over 90 days.
    const lead = tr.eq.total_r_90d >= tr.cc.total_r_90d ? tr.eq : tr.cc;
    const leadName = lead === tr.eq ? L.dirEq : L.dirCc;
    lines.push(L.example(lead.total_r_90d, fmtNum(lead.total_r_90d * 100, lang), leadName), "");
  }

  lines.push(inGroup ? L.ctaInHdr : L.ctaOutHdr);
  lines.push(inGroup ? L.ctaIn : L.ctaOut);

  const buttons = inGroup
    ? [[{ text: en ? "🤖 Request ticker analysis" : "🤖 Запросить разбор тикера", callback_data: "request_asset" }],
       [{ text: en ? "🔐 Open in dashboard" : "🔐 Открыть в кабинете", url: DASHBOARD_URL }]]
    : [[{ text: en ? "🔒 Join the closed group" : "🔒 Вступить в закрытую группу", url: GROUP_INVITE_URL }],
       [{ text: en ? "📊 Online tracker" : "📊 Онлайн-трекер", url: DASHBOARD_URL }]];

  return { text: lines.join("\n"), reply_markup: JSON.stringify({ inline_keyboard: buttons }), show_track: showTrack };
}

async function sendTg(chatId: string | number, text: string, reply_markup: string) {
  const r = await fetch(`https://api.telegram.org/bot${TG_TOKEN}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chat_id: chatId, text, parse_mode: "HTML",
      disable_web_page_preview: true, reply_markup: JSON.parse(reply_markup),
    }),
  });
  const j = await r.json().catch(() => ({ ok: false }));
  if (!j.ok) return { ok: false, error: j.description || "tg error" };
  return { ok: true, message_id: j.result?.message_id as number | undefined };
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" },
  });
}

function windowFor(lang: "ru" | "en"): { start: string; end: string } {
  const tz = lang === "en" ? "Europe/London" : "Europe/Moscow";
  const nowLocal = new Date(new Date().toLocaleString("en-US", { timeZone: tz }));
  const end = new Date(nowLocal); end.setDate(end.getDate() - 1);
  const start = new Date(end); start.setDate(start.getDate() - 6);
  return { start: start.toISOString().slice(0, 10), end: end.toISOString().slice(0, 10) };
}

// --- Caller check (B-2, 2026-12-23) -----------------------------------------
// Only a trusted caller may run this function. Anyone else gets 401 before the
// function reads data or sends anything. A caller is trusted if one of these
// holds:
//   1. header x-bot-secret equals BOT_SHARED_SECRET;
//   2. the bearer token equals this project's secret key from the environment;
//   3. the bearer token is a service-role JWT that the project itself accepts.
//      This is what the pg_cron schedules send today. Its signature cannot be
//      verified inside the function (the environment holds no key for it), so
//      the function asks the project's Auth admin API, which answers 200 only
//      to a valid service-role credential.
const CALLER_PROJECT_URL = (Deno.env.get("SUPABASE_URL") || "").replace(/\/+$/, "");
const CALLER_SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const CALLER_BOT_SECRET = Deno.env.get("BOT_SHARED_SECRET") || "";
function sameSecret(given: string, expected: string): boolean {
  if (!given || !expected || given.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < given.length; i++) diff |= given.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}
// Cheap pre-filter so that outside callers never trigger a network request:
// the token must at least claim the service role and not be expired. The claim
// is NOT trusted on its own, see projectAcceptsServiceToken below.
function claimsServiceRole(token: string): boolean {
  const parts = token.split(".");
  if (parts.length !== 3) return false;
  try {
    const b64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const payload = JSON.parse(atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4)));
    if (!payload || payload.role !== "service_role") return false;
    return typeof payload.exp !== "number" || payload.exp * 1000 > Date.now();
  } catch (_e) {
    return false;
  }
}
// Answers: "allowed", "denied" (wrong credential) or "unavailable" (the project
// could not be asked right now; the caller is not let in either way).
async function projectAcceptsServiceToken(token: string): Promise<"allowed" | "denied" | "unavailable"> {
  if (!CALLER_PROJECT_URL || !claimsServiceRole(token)) return "denied";
  try {
    const res = await fetch(`${CALLER_PROJECT_URL}/auth/v1/admin/users?page=1&per_page=1`, {
      headers: { apikey: token, Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(10000),
    });
    await res.body?.cancel();
    if (res.status === 200) return "allowed";
    if (res.status === 429 || res.status >= 500) {
      console.error(`caller check: the project could not validate the service token (${res.status})`);
      return "unavailable";
    }
    console.warn(`caller check: service token rejected by the project (${res.status})`);
    return "denied";
  } catch (e) {
    console.error("caller check: could not validate the service token:", String(e));
    return "unavailable";
  }
}
// Returns null for a trusted caller, otherwise the response to send back.
async function rejectUntrustedCaller(req: Request): Promise<Response | null> {
  if (sameSecret(req.headers.get("x-bot-secret") || "", CALLER_BOT_SECRET)) return null;
  const bearer = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
  if (sameSecret(bearer, CALLER_SERVICE_KEY)) return null;
  const verdict = await projectAcceptsServiceToken(bearer);
  if (verdict === "allowed") return null;
  const unavailable = verdict === "unavailable";
  return new Response(
    JSON.stringify({ ok: false, error: unavailable ? "caller_check_unavailable" : "unauthorized" }),
    { status: unavailable ? 503 : 401, headers: { "Content-Type": "application/json" } },
  );
}
// -----------------------------------------------------------------------------

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: { "Access-Control-Allow-Origin": "*" } });
  const callerRejection = await rejectUntrustedCaller(req);
  if (callerRejection) return callerRejection;
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  const body = await req.json().catch(() => ({})) as Record<string, unknown>;
  const forceTgId = body.force_telegram_id != null ? String(body.force_telegram_id) : null;
  const forceLang = typeof body.force_lang === "string" && ["ru", "en"].includes(body.force_lang) ? body.force_lang as "ru" | "en" : null;
  const previewOnly = body.preview_only === true;
  const forceInGroup = typeof body.force_in_group === "boolean" ? body.force_in_group : false;
  const forceStamp = body.force_stamp === true;
  const catchup = body.catchup === true;
  const dryRun = body.dry_run === true;
  const batchLimit = typeof body.limit === "number" ? Math.max(1, Math.min(500, body.limit)) : 500;

  if (forceLang) {
    const w = windowFor(forceLang);
    const [a, tr] = await Promise.all([fetchActivity(forceLang, w.start, w.end), fetchTrackRecord()]);
    const msg = buildMessage(forceLang, a, tr, forceInGroup, catchup);
    if (previewOnly || !forceTgId) {
      return json({ ok: true, preview: true, lang: forceLang, window: w, activity: a, track: tr, show_track: msg.show_track, text: msg.text, reply_markup: msg.reply_markup });
    }
    const res = await sendTg(forceTgId, msg.text, msg.reply_markup);
    let stamped = false;
    if (forceStamp && res.ok) {
      const { data: prof } = await admin.from("profiles").select("id").eq("telegram_id", forceTgId).maybeSingle();
      if (prof?.id) {
        await admin.from("profiles").update({ onboarding_msg3_sent_at: new Date().toISOString() }).eq("id", prof.id);
        stamped = true;
      }
    }
    return json({ ok: res.ok, lang: forceLang, telegram_id: forceTgId, message_id: res.message_id, error: res.error, stamped, show_track: msg.show_track });
  }

  // One-off catch-up run for the existing trial backlog. Neutral opening line,
  // because for these users it is not day two of the trial.
  const sourceView = catchup ? "users_for_onboarding_msg3_catchup" : "users_for_onboarding_msg3";
  const { data: due, error } = await admin
    .from(sourceView)
    .select("user_id, telegram_id, lang, week_start_local, week_end_local, in_group")
    .limit(batchLimit);
  if (error) return json({ error: error.message }, 500);
  if (!due || due.length === 0) return json({ ok: true, catchup, considered: 0, sent: 0, results: [] });

  if (dryRun) {
    return json({
      ok: true, catchup, dry_run: true, considered: due.length,
      by_lang: due.reduce((acc: Record<string, number>, r) => { const k = r.lang === "en" ? "en" : "ru"; acc[k] = (acc[k] || 0) + 1; return acc; }, {}),
      in_group: due.filter((r) => r.in_group === true).length,
    });
  }

  let track: Track;
  try {
    track = await fetchTrackRecord();
  } catch (e) {
    return json({ error: `track_record_unavailable: ${String(e)}` }, 500);
  }

  const results: Array<Record<string, unknown>> = [];
  for (const row of due) {
    const lang = (row.lang === "en" ? "en" : "ru") as "ru" | "en";
    try {
      const w = windowFor(lang);
      const a = await fetchActivity(lang, w.start, w.end);
      const msg = buildMessage(lang, a, track, row.in_group === true, catchup);
      const res = await sendTg(row.telegram_id as string, msg.text, msg.reply_markup);
      const nowIso = new Date().toISOString();
      const blocked = !res.ok && /blocked|forbidden|chat not found|deactivated/i.test(res.error || "");
      await admin.from("onboarding_msg_snapshots").insert({
        user_id: row.user_id, telegram_id: row.telegram_id, msg_key: catchup ? "msg3_catchup" : "msg3", lang,
        payload: { activity: a, track, in_group: row.in_group === true, window: w },
        message_text: msg.text,
        send_status: res.ok ? "ok" : (blocked ? "blocked" : "error"),
        send_error: res.ok ? null : res.error,
      });
      if (res.ok || blocked) {
        await admin.from("profiles").update({ onboarding_msg3_sent_at: nowIso }).eq("id", row.user_id as string);
      }
      results.push({ user: row.user_id, lang, status: res.ok ? "sent" : (blocked ? "blocked" : "error"), error: res.error });
    } catch (e) {
      results.push({ user: row.user_id, lang, status: "exception", error: String(e) });
    }
  }
  return json({
    ok: true, catchup, considered: due.length,
    sent: results.filter((r) => r.status === "sent").length,
    blocked: results.filter((r) => r.status === "blocked").length,
    errors: results.filter((r) => r.status === "error" || r.status === "exception").length,
    results: catchup ? undefined : results,
  });
});
