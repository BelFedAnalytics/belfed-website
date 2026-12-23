// onboarding-weekly v1.1 — Weekly digest with force_stamp support
// Runs hourly via pg_cron. Reads users_for_onboarding_weekly view,
// fetches content via get_onboarding_weekly_content RPC, computes floating R
// via crypto-price + market-quotes edge functions, sends via Telegram,
// stamps profiles.onboarding_weekly_sent_at.

import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const TG_TOKEN = Deno.env.get("TELEGRAM_BOT_TOKEN")!;

const DASHBOARD_URL = "https://belfed.com/auth";
const GROUP_INVITE_URL = "https://t.me/belfedbot?start=invite";

const admin = createClient(SUPABASE_URL, SERVICE_ROLE, {
  auth: { autoRefreshToken: false, persistSession: false },
});

const CRYPTO_TICKERS = new Set(["BTC","ETH","SOL","XRP","HYPE","UNI","LTC","TAO","BNB","ICP","RENDER","ZEC","MNT","VVV","RNDR"]);
const COMMODITY_TICKERS = new Set(["CL","XAU","XAG"]);

function classify(ticker: string): "stocks" | "crypto" | "commodities" {
  const t = ticker.toUpperCase().replace(/^\$/, "");
  if (CRYPTO_TICKERS.has(t)) return "crypto";
  if (COMMODITY_TICKERS.has(t)) return "commodities";
  return "stocks";
}

type TickerRef = { ticker: string; msg_id: number; cls: string };
type PosStats = { opened_new: number; closed: number; closed_r: number; targets_hit: number; active: number };
type ActivePos = {
  id: number;
  ticker: string;
  asset_class: string;
  direction: string;
  entry_price: number;
  initial_stop_price: number;
  remaining_pct: number;
  realized_r: number;
};
type Review = { title: string; slug: string; msg_id: number | null };
type Content = {
  lang: "ru" | "en";
  tz: string;
  week_start: string;
  week_end: string;
  group_path: string;
  ticker_thread: number;
  analytics_thread: number;
  analysis: {
    total_posts: number;
    stocks: { count: number; tickers: TickerRef[] };
    crypto_commodities: { count: number; tickers: TickerRef[] };
  };
  timeline: { count: number; first_msg_id: number | null };
  reviews: Review[];
  positions: { stocks: PosStats; crypto_commodities: PosStats };
  active_positions: ActivePos[];
};

async function fetchPrices(tickers: string[]): Promise<Record<string, number>> {
  const cryptoT: string[] = [];
  const stockT: string[] = [];
  for (const t of tickers) {
    const c = classify(t);
    if (c === "crypto" || c === "commodities") cryptoT.push(t);
    else stockT.push(t);
  }
  const out: Record<string, number> = {};

  if (cryptoT.length > 0) {
    try {
      const url = `${SUPABASE_URL}/functions/v1/crypto-price?tickers=${encodeURIComponent(cryptoT.join(","))}`;
      const r = await fetch(url, { cache: "no-store" });
      if (r.ok) {
        const j = await r.json();
        for (const t of cryptoT) {
          if (j[t]?.price) out[t] = Number(j[t].price);
        }
      }
    } catch (_) { /* ignore */ }
  }
  if (stockT.length > 0) {
    try {
      const url = `${SUPABASE_URL}/functions/v1/market-quotes?tickers=${encodeURIComponent(stockT.join(","))}`;
      const r = await fetch(url, { cache: "no-store" });
      if (r.ok) {
        const j = await r.json();
        for (const t of stockT) {
          if (j[t]?.price) out[t] = Number(j[t].price);
        }
      }
    } catch (_) { /* ignore */ }
  }
  return out;
}

function computeOpenR(active: ActivePos[], prices: Record<string, number>): { stocks: number; cc: number } {
  let stocks = 0, cc = 0;
  for (const p of active) {
    const price = prices[p.ticker.toUpperCase().replace(/^\$/, "")];
    if (!price || !p.entry_price || !p.initial_stop_price) continue;
    const risk = Math.abs(Number(p.entry_price) - Number(p.initial_stop_price));
    if (risk === 0) continue;
    const sign = p.direction === "short" ? -1 : 1;
    const perUnit = (price - Number(p.entry_price)) / risk * sign;
    const floating = perUnit * (Number(p.remaining_pct) / 100);
    const cls = classify(p.ticker);
    if (cls === "stocks") stocks += floating;
    else cc += floating;
  }
  return { stocks, cc };
}

const MONTHS_RU = ["января","февраля","марта","апреля","мая","июня","июля","августа","сентября","октября","ноября","декабря"];

function fmtDateRange(startISO: string, endISO: string, lang: "ru"|"en"): string {
  const s = new Date(startISO + "T00:00:00Z");
  const e = new Date(endISO + "T00:00:00Z");
  if (lang === "en") {
    const sStr = s.toLocaleDateString("en-US", { day:"numeric", month:"short", timeZone:"UTC" });
    const eStr = e.toLocaleDateString("en-US", { day:"numeric", month:"short", year:"numeric", timeZone:"UTC" });
    return `${sStr} – ${eStr}`;
  }
  const sd = s.getUTCDate(), sm = s.getUTCMonth();
  const ed = e.getUTCDate(), em = e.getUTCMonth(), ey = e.getUTCFullYear();
  if (sm === em) return `${sd}–${ed} ${MONTHS_RU[sm]} ${ey}`;
  return `${sd} ${MONTHS_RU[sm]} – ${ed} ${MONTHS_RU[em]} ${ey}`;
}

function fmtR(v: number, showPositive = true): string {
  if (v === 0) return "0R";
  const abs = Math.abs(v).toFixed(2);
  if (v < 0) return `−${abs}R`;
  return showPositive ? `+${abs}R` : `${abs}R`;
}

function tickerLink(t: TickerRef, groupPath: string, thread: number): string {
  return `<a href="https://t.me/c/${groupPath}/${thread}/${t.msg_id}">${t.ticker}</a>`;
}

function buildMessage(d: Content, prices: Record<string, number>, inGroup: boolean): { text: string; reply_markup: string } {
  const lang = d.lang;
  const dateRange = fmtDateRange(d.week_start, d.week_end, lang);
  const openR = computeOpenR(d.active_positions, prices);

  const t = lang === "en"
    ? {
        header: `📊 <b>BelFed Analytics — Weekly Digest</b>\n${dateRange}`,
        materials: "📰 <b>Analytical materials</b>",
        asset_analysis: (n:number) => `Asset analysis (${n}):`,
        eq_label: (n:number) => `Equities (${n})`,
        cc_label: (n:number) => `Crypto and commodities (${n})`,
        timeline: (n:number, link: string|null) => link ? `Market observations (<a href=\"${link}\">${n}</a>)` : `Market observations (${n})`,
        reviews_prefix: "Market reviews",
        no_reviews: "",
        positions_hdr: "📈 <b>Trading positions this week</b>",
        eq_block: "🔹 <b>Equities</b>",
        cc_block: "🔹 <b>Crypto and commodities</b>",
        opened_closed: (o:number, c:number, r:number) => c > 0 ? `New opened: ${o} · Closed: ${c} · ${fmtR(r)}` : `New opened: ${o} · Closed: ${c}`,
        targets: (n:number, r:number) => n > 0 ? `Targets hit: ${n} · ${fmtR(r)}` : `Targets hit: ${n}`,
        active: (n:number, r:number) => `Active: ${n} · open ${fmtR(r)}`,
        btn_tracker: "📊 Online tracker",
        btn_group: "🔒 Join private group",
        via_tg: "Telegram",
        via_web: "web",
      }
    : {
        header: `📊 <b>Дайджест недели в BelFed Analytics</b>\n${dateRange}`,
        materials: "📰 <b>Аналитические материалы</b>",
        asset_analysis: (n:number) => `Анализ активов (${n}):`,
        eq_label: (n:number) => `Акции (${n})`,
        cc_label: (n:number) => `Крипто и сырьё (${n})`,
        timeline: (n:number, link: string|null) => link ? `Оперативные наблюдения по рынку (<a href=\"${link}\">${n}</a>)` : `Оперативные наблюдения по рынку (${n})`,
        reviews_prefix: "Обзоры рынков",
        no_reviews: "",
        positions_hdr: "📈 <b>Торговые позиции за неделю</b>",
        eq_block: "🔹 <b>Акции</b>",
        cc_block: "🔹 <b>Крипто и сырьё</b>",
        opened_closed: (o:number, c:number, r:number) => c > 0 ? `Открыто новых: ${o} · Закрыто: ${c} · ${fmtR(r)}` : `Открыто новых: ${o} · Закрыто: ${c}`,
        targets: (n:number, r:number) => n > 0 ? `Целей достигнуто: ${n} · ${fmtR(r)}` : `Целей достигнуто: ${n}`,
        active: (n:number, r:number) => `В работе: ${n} · открытый ${fmtR(r)}`,
        btn_tracker: "📊 Онлайн-трекер",
        btn_group: "🔒 Войти в закрытую группу",
        via_tg: "Telegram",
        via_web: "веб-версия",
      };

  const lines: string[] = [];
  lines.push(t.header, "");
  lines.push(t.materials, "");

  lines.push(t.asset_analysis(d.analysis.total_posts));
  const eqTickers = d.analysis.stocks.tickers.map(x => tickerLink(x, d.group_path, d.ticker_thread)).join(", ");
  const ccTickers = d.analysis.crypto_commodities.tickers.map(x => tickerLink(x, d.group_path, d.ticker_thread)).join(", ");
  if (d.analysis.stocks.count > 0) {
    lines.push(`• ${t.eq_label(d.analysis.stocks.count)}: ${eqTickers}`);
  }
  if (d.analysis.crypto_commodities.count > 0) {
    lines.push(`• ${t.cc_label(d.analysis.crypto_commodities.count)}: ${ccTickers}`);
  }
  lines.push("");

  if (d.timeline.count > 0) {
    const link = d.timeline.first_msg_id ? `https://t.me/c/${d.group_path}/${d.analytics_thread}/${d.timeline.first_msg_id}` : null;
    lines.push(t.timeline(d.timeline.count, link));
  }

  if (d.reviews && d.reviews.length > 0) {
    for (const r of d.reviews) {
      const parts: string[] = [];
      if (r.msg_id) parts.push(`<a href=\"https://t.me/c/${d.group_path}/${d.analytics_thread}/${r.msg_id}\">${t.via_tg}</a>`);
      if (r.slug) {
        const host = lang === "en" ? "belfed.com" : "belfed.ru";
        const webUrl = `https://${host}/analytics-view.html?slug=${encodeURIComponent(r.slug)}&lang=${lang}`;
        parts.push(`<a href=\"${webUrl}\">${t.via_web}</a>`);
      }
      const linksStr = parts.length ? ` (${parts.join(", ")})` : "";
      lines.push(`${t.reviews_prefix} (${d.reviews.length}): ${r.title}${linksStr}`);
    }
  }
  lines.push("");

  lines.push(t.positions_hdr, "");

  const eq = d.positions.stocks;
  lines.push(t.eq_block);
  lines.push(t.opened_closed(eq.opened_new, eq.closed, Number(eq.closed_r)));
  lines.push(t.targets(eq.targets_hit, 0));
  lines.push(t.active(eq.active, openR.stocks));
  lines.push("");

  const cc = d.positions.crypto_commodities;
  lines.push(t.cc_block);
  lines.push(t.opened_closed(cc.opened_new, cc.closed, Number(cc.closed_r)));
  lines.push(t.targets(cc.targets_hit, 0));
  lines.push(t.active(cc.active, openR.cc));

  const text = lines.join("\n");

  const buttons = inGroup
    ? [[{ text: t.btn_tracker, url: DASHBOARD_URL }]]
    : [[{ text: t.btn_tracker, url: DASHBOARD_URL }, { text: t.btn_group, url: GROUP_INVITE_URL }]];
  const reply_markup = JSON.stringify({ inline_keyboard: buttons });
  return { text, reply_markup };
}

async function sendTg(chatId: string | number, text: string, reply_markup: string): Promise<{ ok: boolean; error?: string; message_id?: number }> {
  const r = await fetch(`https://api.telegram.org/bot${TG_TOKEN}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chat_id: chatId,
      text,
      parse_mode: "HTML",
      disable_web_page_preview: true,
      reply_markup: JSON.parse(reply_markup),
    }),
  });
  const j = await r.json().catch(() => ({ ok: false }));
  if (!j.ok) return { ok: false, error: j.description || "tg error" };
  return { ok: true, message_id: j.result?.message_id };
}

async function fetchContent(lang: "ru" | "en", weekStart: string, weekEnd: string): Promise<Content> {
  const { data, error } = await admin.rpc("get_onboarding_weekly_content", {
    p_lang: lang,
    p_week_start: weekStart,
    p_week_end: weekEnd,
  });
  if (error) throw new Error(`rpc error: ${error.message}`);
  return data as Content;
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" },
  });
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
  const forceLang = typeof body.force_lang === "string" && ["ru","en"].includes(body.force_lang) ? body.force_lang as "ru"|"en" : null;
  const forceWeekStart = typeof body.force_week_start === "string" ? body.force_week_start : null;
  const forceWeekEnd = typeof body.force_week_end === "string" ? body.force_week_end : null;
  const previewOnly = body.preview_only === true;
  const forceInGroup = typeof body.force_in_group === "boolean" ? body.force_in_group : null;
  const forceStamp = body.force_stamp === true;

  if (forceTgId && forceLang) {
    const tz = forceLang === "en" ? "Europe/London" : "Europe/Moscow";
    const nowLocalStr = new Date().toLocaleString("en-US", { timeZone: tz });
    const nowLocal = new Date(nowLocalStr);
    const y = new Date(nowLocal);
    y.setDate(y.getDate() - 1);
    const defaultEnd = y.toISOString().slice(0,10);
    const s = new Date(y);
    s.setDate(s.getDate() - 6);
    const defaultStart = s.toISOString().slice(0,10);

    const weekEnd = forceWeekEnd ?? defaultEnd;
    const weekStart = forceWeekStart ?? defaultStart;

    const content = await fetchContent(forceLang, weekStart, weekEnd);
    const tickers = content.active_positions.map(p => p.ticker.toUpperCase().replace(/^\$/, ""));
    const uniq = [...new Set(tickers)];
    const prices = await fetchPrices(uniq);
    const inGroup = forceInGroup ?? false;
    const msg = buildMessage(content, prices, inGroup);
    if (previewOnly) {
      return json({ ok: true, preview: true, lang: forceLang, week_start: weekStart, week_end: weekEnd, text: msg.text, reply_markup: msg.reply_markup, prices, in_group: inGroup });
    }
    const res = await sendTg(forceTgId, msg.text, msg.reply_markup);
    let stamped = false;
    if (forceStamp) {
      const bot_blocked = !res.ok && /blocked|forbidden|chat not found/i.test(res.error || "");
      if (res.ok || bot_blocked) {
        const { data: prof } = await admin.from("profiles").select("id").eq("telegram_id", forceTgId).maybeSingle();
        if (prof?.id) {
          const nowIso = new Date().toISOString();
          await admin.from("profiles").update({ onboarding_weekly_sent_at: nowIso }).eq("id", prof.id);
          await admin.from("onboarding_weekly_snapshots").insert({
            user_id: prof.id, telegram_id: forceTgId, lang: forceLang, week_start: weekStart, week_end: weekEnd,
            payload: content, message_text: msg.text,
            send_status: res.ok ? "ok" : "blocked", send_error: res.ok ? null : res.error
          });
          stamped = true;
        }
      }
    }
    return json({ ok: res.ok, lang: forceLang, week_start: weekStart, week_end: weekEnd, telegram_id: forceTgId, message_id: res.message_id, error: res.error, stamped });
  }

  const { data: due, error } = await admin
    .from("users_for_onboarding_weekly")
    .select("user_id, telegram_id, lang, tz, week_start_local, week_end_local, in_group")
    .limit(500);
  if (error) return json({ error: error.message }, 500);

  const results: Array<Record<string, unknown>> = [];
  for (const row of due ?? []) {
    const lang = (row.lang === "en" ? "en" : "ru") as "ru" | "en";
    const weekStart = String(row.week_start_local);
    const weekEnd = String(row.week_end_local);
    const inGroup = row.in_group === true;
    try {
      const content = await fetchContent(lang, weekStart, weekEnd);
      const tickers = content.active_positions.map((p: ActivePos) => p.ticker.toUpperCase().replace(/^\$/, ""));
      const uniq = [...new Set(tickers)];
      const prices = await fetchPrices(uniq);
      const msg = buildMessage(content, prices, inGroup);
      const res = await sendTg(row.telegram_id as string, msg.text, msg.reply_markup);
      const nowIso = new Date().toISOString();
      if (res.ok) {
        await admin.from("profiles")
          .update({ onboarding_weekly_sent_at: nowIso })
          .eq("id", row.user_id as string);
        await admin.from("onboarding_weekly_snapshots").insert({
          user_id: row.user_id, telegram_id: row.telegram_id, lang, week_start: weekStart, week_end: weekEnd,
          payload: content, message_text: msg.text, send_status: "ok"
        });
        results.push({ user: row.user_id, lang, status: "sent", message_id: res.message_id });
      } else {
        const bot_blocked = /blocked|forbidden|chat not found/i.test(res.error || "");
        await admin.from("onboarding_weekly_snapshots").insert({
          user_id: row.user_id, telegram_id: row.telegram_id, lang, week_start: weekStart, week_end: weekEnd,
          payload: content, message_text: msg.text, send_status: bot_blocked ? "blocked" : "error", send_error: res.error
        });
        if (bot_blocked) {
          await admin.from("profiles")
            .update({ onboarding_weekly_sent_at: nowIso })
            .eq("id", row.user_id as string);
        }
        results.push({ user: row.user_id, lang, status: bot_blocked ? "blocked" : "error", error: res.error });
      }
    } catch (e) {
      results.push({ user: row.user_id, lang, status: "exception", error: String(e) });
    }
  }
  return json({ ok: true, considered: due?.length ?? 0, sent: results.filter(r => r.status === "sent").length, results });
});
