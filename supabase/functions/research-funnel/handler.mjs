// Request handling for research-funnel, kept free of Deno APIs so it can be
// tested with node. `db` is a supabase-js service-role client.

const EVENTS = ["card_view", "email_submitted", "code_sent", "code_verified", "report_opened", "error"];
const SLUG_RE = /^[a-z0-9][a-z0-9-]{2,140}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UTM_RE = /^[A-Za-z0-9_.\-]{1,64}$/;
const CODE_RE = /^[a-z0-9_]{1,40}$/;

export const CONSENT_VERSION = "research_signup_v1_2026-12-22";
// Must match the checkbox label in research-signup.js (stored as proof of consent).
export const CONSENT_TEXT = {
  ru: "Даю согласие получать на email бесплатные исследования BelFed Analytics. Отписаться можно в один клик в любом письме.",
  en: "I agree to receive free BelFed Analytics research by email. You can unsubscribe in one click from any email.",
};

const ORIGINS = ["https://belfed.ru", "https://www.belfed.ru", "https://belfed.com", "https://www.belfed.com"];
const MAX_BODY = 2000;
const PER_IP_PER_MINUTE = 60; // held in memory, never stored
const PER_TAB_PER_HOUR = 60;
const TOTAL_PER_HOUR = 5000;

function cors(origin) {
  return {
    "Access-Control-Allow-Origin": ORIGINS.includes(origin) ? origin : ORIGINS[0],
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
}

async function sha256(s) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function eventRow(body) {
  if (!EVENTS.includes(body.event) || !SLUG_RE.test(String(body.slug)) || !UUID_RE.test(String(body.tab_id))) return null;
  if (body.lang !== "ru" && body.lang !== "en") return null;
  const utm = (v) => (typeof v === "string" && UTM_RE.test(v) ? v : null);
  return {
    event: body.event,
    page_slug: body.slug,
    locale: body.lang,
    tab_id: body.tab_id,
    utm_source: utm(body.utm_source),
    utm_medium: utm(body.utm_medium),
    utm_campaign: utm(body.utm_campaign),
    error_code: body.event === "error" && CODE_RE.test(String(body.error_code)) ? body.error_code : null,
  };
}

export function createHandler(db, now = () => Date.now()) {
  const hits = new Map();

  function overIpLimit(ip) {
    if (!ip) return false;
    const t = now();
    if (hits.size > 5000) hits.clear();
    const h = hits.get(ip);
    if (!h || t - h.start > 60_000) {
      hits.set(ip, { start: t, n: 1 });
      return false;
    }
    return ++h.n > PER_IP_PER_MINUTE;
  }

  async function countSince(column, value) {
    let q = db.from("research_funnel_events").select("id", { count: "exact", head: true })
      .gte("created_at", new Date(now() - 3600_000).toISOString());
    if (column) q = q.eq(column, value);
    const { count } = await q;
    return count ?? 0;
  }

  async function saveEvent(body, reply) {
    const row = eventRow(body);
    if (!row) return reply({ ok: false, error: "invalid_event" }, 400);
    if (await countSince("tab_id", row.tab_id) >= PER_TAB_PER_HOUR || await countSince() >= TOTAL_PER_HOUR) {
      return reply({ ok: false, error: "rate_limited" }, 429);
    }
    const { error } = await db.from("research_funnel_events").insert(row);
    if (error) {
      console.error("funnel insert", error.message);
      return reply({ ok: false, error: "server_error" }, 500);
    }
    return reply({ ok: true });
  }

  async function saveConsent(req, body, reply) {
    const token = (/^Bearer\s+(.+)$/i.exec(req.headers.get("authorization") || "") || [])[1];
    if (!token) return reply({ ok: false, error: "unauthorized" }, 401);
    const { data, error: authError } = await db.auth.getUser(token.trim());
    const user = data?.user;
    if (authError || !user?.email || !user.email_confirmed_at) return reply({ ok: false, error: "unauthorized" }, 401);
    if (body.lang !== "ru" && body.lang !== "en") return reply({ ok: false, error: "invalid_lang" }, 400);

    const lang = body.lang;
    const email = user.email.trim().toLowerCase();
    const stamp = new Date(now()).toISOString();
    const page = SLUG_RE.test(String(body.slug)) ? `/research/${body.slug}/` : "/research/";

    const { data: done } = await db.from("research_email_optins").select("id")
      .eq("email", email).eq("consent_version", CONSENT_VERSION)
      .gte("created_at", new Date(now() - 86400_000).toISOString()).limit(1);
    if (done?.length) return reply({ ok: true, status: "recorded" });

    // Proof of consent first: without it the address is not subscribed.
    const { data: opt, error: optError } = await db.from("research_email_optins").insert({
      email,
      lang,
      token_hash: await sha256(crypto.randomUUID() + crypto.randomUUID()),
      consent_text: CONSENT_TEXT[lang],
      consent_version: CONSENT_VERSION,
      page,
      user_agent: String(req.headers.get("user-agent") ?? "").slice(0, 300),
      confirmed_at: stamp,
    }).select("id").single();
    if (optError || !opt) {
      console.error("optin insert", optError?.message);
      return reply({ ok: false, error: "server_error" }, 500);
    }

    const note = `research_signup ${CONSENT_VERSION} optin=${opt.id}`;
    const { data: existing } = await db.from("email_subscribers")
      .select("id, unsubscribed_at, confirmed_at, notes").eq("email", email)
      .order("created_at", { ascending: true }).limit(1);
    let subscriberId = null;
    let failure = null;
    if (existing?.length) {
      const s = existing[0];
      subscriberId = s.id;
      // The box was ticked just now, so an earlier unsubscribe is lifted.
      const patch = { notify_analytics: true, updated_at: stamp, notes: [s.notes, note].filter(Boolean).join(" | ").slice(0, 1000) };
      if (s.unsubscribed_at) patch.unsubscribed_at = null;
      if (s.unsubscribed_at || !s.confirmed_at) patch.confirmed_at = stamp;
      ({ error: failure } = await db.from("email_subscribers").update(patch).eq("id", s.id));
    } else {
      const { data: created, error } = await db.from("email_subscribers").insert({
        email, language: lang, segment: "leads", source: "site_form", profile_id: user.id,
        subscribed_at: stamp, confirmed_at: stamp, notify_analytics: true, notes: note,
      }).select("id").single();
      failure = error;
      subscriberId = created?.id ?? null;
    }
    if (failure) {
      console.error("subscriber write", failure.message);
      return reply({ ok: false, error: "server_error" }, 500);
    }
    await db.from("research_email_optins").update({ subscriber_id: subscriberId }).eq("id", opt.id);
    return reply({ ok: true, status: "recorded" });
  }

  return async function handle(req) {
    const headers = cors(req.headers.get("origin"));
    const reply = (payload, status = 200) =>
      new Response(JSON.stringify(payload), { status, headers: { "Content-Type": "application/json", ...headers } });
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers });
    if (req.method !== "POST") return reply({ ok: false, error: "method_not_allowed" }, 405);
    const origin = req.headers.get("origin");
    if (origin && !ORIGINS.includes(origin)) return reply({ ok: false, error: "forbidden_origin" }, 403);
    try {
      const ip = (req.headers.get("x-forwarded-for") || "").split(",")[0].trim();
      if (overIpLimit(ip)) return reply({ ok: false, error: "rate_limited" }, 429);
      const raw = await req.text();
      if (raw.length > MAX_BODY) return reply({ ok: false, error: "too_large" }, 413);
      let body;
      try { body = JSON.parse(raw); } catch { return reply({ ok: false, error: "invalid_json" }, 400); }
      if (body?.action === "event") return await saveEvent(body, reply);
      if (body?.action === "consent") return await saveConsent(req, body, reply);
      return reply({ ok: false, error: "unknown_action" }, 400);
    } catch (e) {
      console.error("research-funnel", e instanceof Error ? e.message : String(e));
      return reply({ ok: false, error: "server_error" }, 500);
    }
  };
}
