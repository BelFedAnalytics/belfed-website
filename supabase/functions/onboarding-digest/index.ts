// onboarding-digest v1 — Day-3 yesterday-digest as onboarding message 4
// Runs hourly via pg_cron. Reads users_for_onboarding_digest view,
// fetches content via get_onboarding_digest_content RPC, sends via Telegram,
// stamps profiles.onboarding_digest_d3_sent_at.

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

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" },
  });
}

const CLASS_LABELS: Record<string, { ru: string; en: string }> = {
  stocks: { ru: "Акции", en: "Equities" },
  stock: { ru: "Акции", en: "Equities" },
  equity: { ru: "Акции", en: "Equities" },
  equities: { ru: "Акции", en: "Equities" },
  crypto: { ru: "Крипто", en: "Crypto" },
  commodities: { ru: "Сырьё", en: "Commodities" },
  commodity: { ru: "Сырьё", en: "Commodities" },
  forex: { ru: "Валюты", en: "Forex" },
  fx: { ru: "Валюты", en: "Forex" },
  indices: { ru: "Индексы", en: "Indices" },
  bonds: { ru: "Облигации", en: "Bonds" },
};

const CLASS_ORDER = ["stocks", "stock", "equity", "equities", "crypto", "commodities", "commodity", "forex", "fx", "indices", "bonds"];

function labelForClass(cls: string, lang: "ru" | "en"): string {
  return CLASS_LABELS[cls]?.[lang] ?? cls;
}

const MONTHS_RU = ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"];

function fmtDate(iso: string, lang: "ru" | "en"): string {
  const d = new Date(iso + "T00:00:00Z");
  const day = d.getUTCDate();
  const monthIdx = d.getUTCMonth();
  if (lang === "en") {
    return d.toLocaleDateString("en-US", { day: "numeric", month: "long", timeZone: "UTC" });
  }
  return `${day} ${MONTHS_RU[monthIdx]}`;
}

type TickerRef = { ticker: string; msg_id: number };
type DigestData = {
  lang: "ru" | "en";
  yesterday_local: string;
  group_path: string;
  analysis_thread: number;
  analytics_thread: number;
  posts_by_class: Record<string, TickerRef[]>;
  analytics: { count: number; first_msg_id: number | null };
  total_posts: number;
  opened_yesterday: number;
  closed_yesterday: number;
  currently_active: number;
};

function tickerLink(t: TickerRef, groupPath: string, thread: number): string {
  return `<a href="https://t.me/c/${groupPath}/${thread}/${t.msg_id}">${t.ticker}</a>`;
}

function orderedClasses(byClass: Record<string, TickerRef[]>): string[] {
  const keys = Object.keys(byClass);
  const known = CLASS_ORDER.filter((k) => keys.includes(k));
  const seen = new Set(known);
  const rest = keys.filter((k) => !seen.has(k)).sort();
  const merged: string[] = [];
  const usedLabels = new Set<string>();
  for (const k of [...known, ...rest]) {
    const label = k.toLowerCase();
    if (!usedLabels.has(label)) { merged.push(k); usedLabels.add(label); }
  }
  return merged;
}

function buildMessage(d: DigestData): { text: string; reply_markup: string } {
  const lang = d.lang;
  const dateStr = fmtDate(d.yesterday_local, lang);
  const t = lang === "en"
    ? {
        header: `📊 <b>Yesterday's Digest — ${dateStr}</b>`,
        materials: "📰 <b>Analytical materials</b>",
        published: "Published",
        reviews: "Market reviews and observations",
        positions_hdr: "📈 <b>Trade positions</b>",
        positions_body: (opened: number, closed: number, active: number) => {
          const parts: string[] = [];
          if (opened > 0) parts.push(`${opened} new opened`);
          if (closed > 0) parts.push(`${closed} closed`);
          const eventLine = parts.length > 0 ? `Yesterday: ${parts.join(", ")}.` : "Yesterday: no changes.";
          return `${eventLine} Currently active: ${active} positions.`;
        },
        cta: `For status, prices and results — check the online tracker in your dashboard or in the private group, in the <i>"Trading Opportunities & Results"</i> section.`,
        btn_tracker: "📊 Online tracker",
        btn_group: "🔒 Join private group",
        no_posts: "No new posts yesterday.",
      }
    : {
        header: `📊 <b>Сводка за вчера, ${dateStr}</b>`,
        materials: "📰 <b>Аналитические материалы</b>",
        published: "Опубликовано",
        reviews: "Обзоры рынков и наблюдения",
        positions_hdr: "📈 <b>Торговые позиции</b>",
        positions_body: (opened: number, closed: number, active: number) => {
          const parts: string[] = [];
          if (opened > 0) parts.push(`открыто ${opened}`);
          if (closed > 0) parts.push(`закрыто ${closed}`);
          const eventLine = parts.length > 0 ? `Вчера: ${parts.join(", ")}.` : "Вчера: без изменений.";
          return `${eventLine} Сейчас в работе: ${active} позиций.`;
        },
        cta: `Подробнее по статусу, ценам и результатам — в онлайн-трекере в личном кабинете или в закрытой группе в разделе <i>«Торговые возможности и результаты»</i>.`,
        btn_tracker: "📊 Онлайн-трекер",
        btn_group: "🔒 Войти в закрытую группу",
        no_posts: "Вчера новых публикаций не было.",
      };

  const lines: string[] = [t.header, ""];
  const hasClasses = Object.values(d.posts_by_class || {}).some((arr) => arr.length > 0);
  const hasAnalytics = d.analytics.count > 0;

  if (d.total_posts === 0) {
    lines.push(t.materials);
    lines.push(t.no_posts);
    lines.push("");
  } else {
    lines.push(t.materials);
    lines.push(`${t.published}: ${d.total_posts}`);
    if (hasClasses) {
      for (const cls of orderedClasses(d.posts_by_class)) {
        const arr = d.posts_by_class[cls];
        if (!arr || arr.length === 0) continue;
        const label = labelForClass(cls, lang);
        const tickers = arr.map((r) => tickerLink(r, d.group_path, d.analysis_thread)).join(", ");
        lines.push(`• ${label} (${arr.length}): ${tickers}`);
      }
    }
    if (hasAnalytics && d.analytics.first_msg_id) {
      const link = `<a href="https://t.me/c/${d.group_path}/${d.analytics_thread}/${d.analytics.first_msg_id}">(${d.analytics.count})</a>`;
      lines.push(`• ${t.reviews}: ${link}`);
    } else if (hasAnalytics) {
      lines.push(`• ${t.reviews}: ${d.analytics.count}`);
    }
    lines.push("");
  }

  lines.push(t.positions_hdr);
  lines.push(t.positions_body(d.opened_yesterday, d.closed_yesterday, d.currently_active));
  lines.push("");
  lines.push(t.cta);

  const text = lines.join("\n");
  const reply_markup = JSON.stringify({
    inline_keyboard: [[
      { text: t.btn_tracker, url: DASHBOARD_URL },
      { text: t.btn_group, url: GROUP_INVITE_URL },
    ]],
  });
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

async function fetchContent(lang: "ru" | "en", yesterdayLocal: string): Promise<DigestData> {
  const { data, error } = await admin.rpc("get_onboarding_digest_content", {
    p_lang: lang,
    p_yesterday_local: yesterdayLocal,
  });
  if (error) throw new Error(`rpc error: ${error.message}`);
  return data as DigestData;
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
  const forceYesterday = typeof body.force_yesterday === "string" ? body.force_yesterday : null;
  const previewOnly = body.preview_only === true;

  if (forceTgId && forceLang) {
    const tz = forceLang === "en" ? "Europe/London" : "Europe/Moscow";
    const nowLocalStr = new Date().toLocaleString("en-US", { timeZone: tz });
    const nowLocal = new Date(nowLocalStr);
    const y = new Date(nowLocal);
    y.setDate(y.getDate() - 1);
    const yesterdayLocal = forceYesterday ?? y.toISOString().slice(0, 10);

    const content = await fetchContent(forceLang, yesterdayLocal);
    const msg = buildMessage(content);
    if (previewOnly) {
      return json({ ok: true, preview: true, lang: forceLang, yesterday_local: yesterdayLocal, text: msg.text, reply_markup: msg.reply_markup });
    }
    const res = await sendTg(forceTgId, msg.text, msg.reply_markup);
    return json({ ok: res.ok, lang: forceLang, yesterday_local: yesterdayLocal, telegram_id: forceTgId, message_id: res.message_id, error: res.error });
  }

  const { data: due, error } = await admin
    .from("users_for_onboarding_digest")
    .select("user_id, telegram_id, lang, yesterday_local")
    .limit(500);
  if (error) return json({ error: error.message }, 500);

  const results: Array<Record<string, unknown>> = [];
  for (const row of due ?? []) {
    const lang = (row.lang === "en" ? "en" : "ru") as "ru" | "en";
    const yesterdayLocal = String(row.yesterday_local);
    try {
      const content = await fetchContent(lang, yesterdayLocal);
      const msg = buildMessage(content);
      const res = await sendTg(row.telegram_id as string, msg.text, msg.reply_markup);
      if (res.ok) {
        await admin.from("profiles")
          .update({ onboarding_digest_d3_sent_at: new Date().toISOString() })
          .eq("id", row.user_id as string);
        results.push({ user: row.user_id, lang, status: "sent", message_id: res.message_id });
      } else {
        results.push({ user: row.user_id, lang, status: "error", error: res.error });
      }
    } catch (e) {
      results.push({ user: row.user_id, lang, status: "exception", error: String(e) });
    }
  }

  return json({ ok: true, considered: due?.length ?? 0, sent: results.filter((r) => r.status === "sent").length, results });
});
