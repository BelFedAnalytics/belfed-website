// onboarding-ask-asset
//
// A single short message on day 1 of the trial whose only job is to get the
// person to name a ticker. Measured on the 19-25 Aug cohort: 4 of 82 trials
// ever requested a breakdown, even though the personal request is the one thing
// the free channels cannot give and the median turnaround is about 3 hours.
//
// Fires at trial_start + 1 day, in the afternoon local time, several hours
// after the msg2 video tour so the two do not collide. Requires msg2 to have
// gone out already, and skips anyone who has already requested anything.
//
// Modes:
//   cron (empty body)                 -> view users_for_ask_asset, hourly
//   { dry_run: true }                 -> counts only
//   { preview_only, force_lang }      -> renders the text
//   { force_telegram_id, force_lang } -> single test send, no stamp
import { createClient } from "jsr:@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const TG_TOKEN = Deno.env.get("TELEGRAM_BOT_TOKEN")!;

const admin = createClient(SUPABASE_URL, SERVICE_KEY);

type Lang = "ru" | "en";

const REQUEST_URL = "https://t.me/belfedbot?start=request";

const TEXT: Record<Lang, string> = {
  ru: `<b>Назовите актив, и мы его разберём</b>

Это то, чего нет ни в одном бесплатном канале: разбор конкретно того инструмента, который интересует вас. Мы смотрим тренд, отмечаем ключевые уровни и вероятные реакции цены, чтобы вам было проще построить свой торговый план.

Работает просто: пришлите тикер, например AAPL, BTC, GOLD или SBER. Среднее время ответа около 3 часов.

Пока идёт пробный доступ, запросы не ограничены. Пользуйтесь.`,
  en: `<b>Name an asset and we will break it down</b>

This is the one thing no free channel gives you: a breakdown of the exact instrument you care about. We assess the trend, mark the key levels and the likely price reactions, so it is easier for you to build your own trading plan.

It works simply: send a ticker, for example AAPL, BTC, GOLD or TSLA. Median turnaround is about 3 hours.

While your trial is running, requests are not capped. Use them.`,
};

const BTN: Record<Lang, string> = {
  ru: "📊 Запросить разбор актива",
  en: "📊 Request an asset breakdown",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

async function tg(method: string, payload: unknown) {
  const r = await fetch(`https://api.telegram.org/bot${TG_TOKEN}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const j = await r.json();
  return { ok: j.ok === true, result: j.result, error: j.description as string | undefined };
}

function isBlocked(err?: string) {
  return !!err && /blocked|forbidden|chat not found|deactivated|user is deactivated/i.test(err);
}

async function send(chatId: string, lang: Lang) {
  return await tg("sendMessage", {
    chat_id: chatId,
    text: TEXT[lang],
    parse_mode: "HTML",
    disable_web_page_preview: true,
    reply_markup: { inline_keyboard: [[{ text: BTN[lang], url: REQUEST_URL }]] },
  });
}

type Row = { user_id: string; telegram_id: string; lang: string };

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
  const callerRejection = await rejectUntrustedCaller(req);
  if (callerRejection) return callerRejection;
  let body: Record<string, unknown> = {};
  try {
    body = await req.json();
  } catch { /* empty body is a normal cron call */ }

  const forceLang = typeof body.force_lang === "string" && ["ru", "en"].includes(body.force_lang)
    ? body.force_lang as Lang
    : null;
  const forceTgId = typeof body.force_telegram_id === "string" ? body.force_telegram_id : null;
  const dryRun = body.dry_run === true;
  const batchLimit = typeof body.limit === "number" ? Math.max(1, Math.min(300, body.limit)) : 100;

  if (body.preview_only === true) {
    const lang = forceLang ?? "ru";
    return json({ ok: true, preview: true, lang, text: TEXT[lang], button: BTN[lang], url: REQUEST_URL });
  }

  if (forceTgId && forceLang) {
    const res = await send(forceTgId, forceLang);
    return json({ ok: res.ok, lang: forceLang, telegram_id: forceTgId, error: res.error });
  }

  const { data, error } = await admin
    .from("users_for_ask_asset")
    .select("user_id, telegram_id, lang")
    .limit(batchLimit);
  if (error) return json({ error: error.message }, 500);
  const due = (data ?? []) as Row[];

  if (dryRun) {
    return json({
      ok: true,
      dry_run: true,
      considered: due.length,
      by_lang: due.reduce((acc: Record<string, number>, r) => {
        const k = r.lang === "en" ? "en" : "ru";
        acc[k] = (acc[k] || 0) + 1;
        return acc;
      }, {}),
    });
  }

  if (due.length === 0) return json({ ok: true, considered: 0, sent: 0 });

  const results: Record<string, unknown>[] = [];
  for (const row of due) {
    const lang = (row.lang === "en" ? "en" : "ru") as Lang;
    try {
      const res = await send(row.telegram_id, lang);
      const nowIso = new Date().toISOString();
      const { error: snapErr } = await admin.from("onboarding_msg_snapshots").insert({
        user_id: row.user_id,
        telegram_id: row.telegram_id,
        msg_key: "ask_asset",
        lang,
        payload: {},
        message_text: TEXT[lang],
        send_status: res.ok ? "ok" : (isBlocked(res.error) ? "blocked" : "error"),
        send_error: res.ok ? null : res.error,
      });
      if (snapErr) console.error("snapshot insert failed", row.user_id, snapErr.message);
      if (res.ok || isBlocked(res.error)) {
        await admin.from("profiles")
          .update({ onboarding_ask_asset_sent_at: nowIso })
          .eq("id", row.user_id);
      }
      results.push({ user: row.user_id, lang, status: res.ok ? "sent" : (isBlocked(res.error) ? "blocked" : "error") });
    } catch (e) {
      results.push({ user: row.user_id, lang, status: "exception", error: String(e) });
    }
  }

  return json({
    ok: true,
    considered: due.length,
    sent: results.filter((r) => r.status === "sent").length,
    blocked: results.filter((r) => r.status === "blocked").length,
    errors: results.filter((r) => r.status === "error" || r.status === "exception").length,
  });
});
