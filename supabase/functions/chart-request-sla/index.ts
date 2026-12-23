// chart-request-sla
//
// Two jobs, owner-facing only. Nothing is ever sent to a subscriber from here.
//
// 1. Auto-expire requests that are stalled on our clarification. If we asked the
//    person what exactly they meant and got no reply for CLARIFY_TTL_H hours,
//    the request moves to expired. Before this, public.chart_requests_expire_old()
//    was a stub that returned 0 and no cron called it, so BTK sat at pending for
//    111 hours and looked like an SLA breach that was actually the user's turn.
//
// 2. Alert the owner about requests where the ball is genuinely ours: status
//    pending, no clarification sent, older than SLA_H hours. Requests awaiting a
//    user reply are listed separately and never counted as a breach.
//
// Modes: cron (empty body) -> expire + DM the owner if anything needs attention
//        { dry_run: true }  -> report only, no writes and no send
import { createClient } from "jsr:@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const TG_TOKEN = Deno.env.get("TELEGRAM_BOT_TOKEN")!;
const OWNER_ID = "118296372";

const SLA_H = 12;        // our own turnaround target for a fresh request
const CLARIFY_TTL_H = 72; // how long we keep a request open waiting for a reply

const admin = createClient(SUPABASE_URL, SERVICE_KEY);

type Req = {
  id: string;
  ticker: string | null;
  status: string;
  created_at: string;
  clarification_sent_at: string | null;
  clarification_replied_at: string | null;
};

const hoursSince = (iso: string) => (Date.now() - new Date(iso).getTime()) / 3600000;
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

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
  const dryRun = body.dry_run === true;

  const { data, error } = await admin
    .from("chart_requests")
    .select("id, ticker, status, created_at, clarification_sent_at, clarification_replied_at")
    .in("status", ["pending", "new", "in_progress"])
    .limit(500);
  if (error) {
    return new Response(JSON.stringify({ error: error.message }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }
  const open = (data ?? []) as Req[];

  const awaitingUser = open.filter((r) => r.clarification_sent_at && !r.clarification_replied_at);
  const toExpire = awaitingUser.filter((r) => hoursSince(r.clarification_sent_at!) > CLARIFY_TTL_H);
  const stillWaiting = awaitingUser.filter((r) => hoursSince(r.clarification_sent_at!) <= CLARIFY_TTL_H);
  // The clock only runs against us when we have not asked anything back.
  const oursBreached = open
    .filter((r) => !r.clarification_sent_at || r.clarification_replied_at)
    .filter((r) => hoursSince(r.created_at) > SLA_H)
    .sort((a, b) => hoursSince(b.created_at) - hoursSince(a.created_at));

  let expired = 0;
  if (!dryRun && toExpire.length) {
    const { error: upErr } = await admin
      .from("chart_requests")
      .update({ status: "expired" })
      .in("id", toExpire.map((r) => r.id));
    if (upErr) console.error("expire failed", upErr.message);
    else expired = toExpire.length;
  }

  const lines: string[] = [];
  if (oursBreached.length) {
    lines.push(`<b>Запросы на разбор: просрочка ${SLA_H} ч</b>`);
    for (const r of oursBreached) {
      lines.push(`\u2022 <code>${esc(r.ticker ?? "?")}</code>, ${hoursSince(r.created_at).toFixed(0)} ч, статус ${esc(r.status)}`);
    }
  }
  if (stillWaiting.length) {
    lines.push("");
    lines.push("<b>Ждём ответа пользователя на уточнение</b>");
    for (const r of stillWaiting) {
      lines.push(`\u2022 <code>${esc(r.ticker ?? "?")}</code>, уточнение ${hoursSince(r.clarification_sent_at!).toFixed(0)} ч назад`);
    }
  }
  if (toExpire.length) {
    lines.push("");
    lines.push(`<b>Закрыто по таймауту уточнения (${CLARIFY_TTL_H} ч)</b>`);
    for (const r of toExpire) lines.push(`\u2022 <code>${esc(r.ticker ?? "?")}</code>`);
  }

  const text = lines.join("\n").trim();

  if (dryRun) {
    return new Response(
      JSON.stringify({
        ok: true,
        dry_run: true,
        open: open.length,
        breached: oursBreached.length,
        awaiting_user: stillWaiting.length,
        would_expire: toExpire.length,
        text,
      }),
      { headers: { "Content-Type": "application/json" } },
    );
  }

  let sent = false;
  if (text) {
    const r = await fetch(`https://api.telegram.org/bot${TG_TOKEN}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: OWNER_ID, text, parse_mode: "HTML", disable_web_page_preview: true }),
    });
    sent = (await r.json()).ok === true;
  }

  return new Response(
    JSON.stringify({ ok: true, open: open.length, breached: oursBreached.length, awaiting_user: stillWaiting.length, expired, notified: sent }),
    { headers: { "Content-Type": "application/json" } },
  );
});
