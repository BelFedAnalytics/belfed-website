// source-funnel-digest
//
// Daily owner-only report of the whole acquisition funnel per traffic source:
// trials -> reachable in Telegram -> ever entered the closed group -> requested
// a breakdown -> paid. Reads the public.source_funnel view, so the SQL lives in
// one place and can be queried by hand too.
//
// This does not duplicate ads-digest-2x-daily, which reports spend and clicks on
// the buying side. This one starts where the click lands and ends at the payment.
//
// Modes: cron (empty body) -> DM to the owner
//        { dry_run: true } -> returns the rendered text without sending
import { createClient } from "jsr:@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const TG_TOKEN = Deno.env.get("TELEGRAM_BOT_TOKEN")!;
const OWNER_ID = "118296372";

const admin = createClient(SUPABASE_URL, SERVICE_KEY);

type Row = {
  src: string;
  trials: number;
  first_trial: string;
  last_trial: string;
  with_telegram: number;
  blocked: number;
  ever_joined: number;
  in_group_now: number;
  requested: number;
  paid: number;
  join_pct: string;
  pay_pct: string;
};

function esc(s: string) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function pct(a: number, b: number) {
  if (!b) return "0%";
  return Math.round((100 * a) / b) + "%";
}

function isAd(src: string) {
  return /^t\d+_k\d+_/.test(src);
}

function render(rows: Row[]) {
  const total = (f: (r: Row) => number) => rows.reduce((s, r) => s + Number(f(r)), 0);
  const ads = rows.filter((r) => isAd(r.src));
  const org = rows.filter((r) => !isAd(r.src));

  const block = (label: string, rs: Row[]) => {
    const t = rs.reduce((s, r) => s + Number(r.trials), 0);
    const j = rs.reduce((s, r) => s + Number(r.ever_joined), 0);
    const q = rs.reduce((s, r) => s + Number(r.requested), 0);
    const pd = rs.reduce((s, r) => s + Number(r.paid), 0);
    const bl = rs.reduce((s, r) => s + Number(r.blocked), 0);
    return `<b>${label}</b>\nтриалов ${t} · в группу ${j} (${pct(j, t)}) · запросов ${q} (${pct(q, t)}) · оплат ${pd} (${pct(pd, t)}) · заблокировали бота ${bl} (${pct(bl, t)})`;
  };

  const lines: string[] = [];
  lines.push("<b>Воронка по источникам</b>");
  lines.push(`За всё время: ${total((r) => r.trials)} триалов, ${total((r) => r.paid)} оплат.`);
  lines.push("");
  lines.push(block("Реклама", ads));
  lines.push("");
  lines.push(block("Органика и прямые", org));
  lines.push("");
  lines.push("<b>Топ источников</b>");
  for (const r of rows.slice(0, 10)) {
    lines.push(
      `<code>${esc(r.src)}</code>\n  ${r.trials} → группа ${r.ever_joined} (${r.join_pct}%) → запрос ${r.requested} → оплата <b>${r.paid}</b>`,
    );
  }

  const deadAds = ads.filter((r) => Number(r.trials) >= 10 && Number(r.paid) === 0);
  if (deadAds.length) {
    lines.push("");
    lines.push("<b>Внимание: реклама без оплат (от 10 триалов)</b>");
    for (const r of deadAds) {
      lines.push(`\u2022 <code>${esc(r.src)}</code>: ${r.trials} триалов, 0 оплат, последний ${r.last_trial}`);
    }
  }

  return lines.join("\n");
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
  const callerRejection = await rejectUntrustedCaller(req);
  if (callerRejection) return callerRejection;
  let body: Record<string, unknown> = {};
  try {
    body = await req.json();
  } catch { /* empty body is a normal cron call */ }

  const { data, error } = await admin
    .from("source_funnel")
    .select("*")
    .gte("trials", 1);
  if (error) {
    return new Response(JSON.stringify({ error: error.message }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }

  const rows = ((data ?? []) as Row[]).sort((a, b) => Number(b.trials) - Number(a.trials));
  const text = render(rows);

  if (body.dry_run === true) {
    return new Response(JSON.stringify({ ok: true, dry_run: true, sources: rows.length, text }), {
      headers: { "Content-Type": "application/json" },
    });
  }

  const r = await fetch(`https://api.telegram.org/bot${TG_TOKEN}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chat_id: OWNER_ID,
      text,
      parse_mode: "HTML",
      disable_web_page_preview: true,
    }),
  });
  const j = await r.json();
  return new Response(JSON.stringify({ ok: j.ok === true, sources: rows.length, error: j.description }), {
    headers: { "Content-Type": "application/json" },
  });
});
