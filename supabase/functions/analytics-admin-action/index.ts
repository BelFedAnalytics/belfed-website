// analytics-admin-action v21 (2026-11-30): edit_tg passes replace_charts / chart_positions.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";

const SUPABASE_URL              = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const BOT_SHARED_SECRET         = Deno.env.get("BOT_SHARED_SECRET")!;

const UPLOAD_URL        = `${SUPABASE_URL}/functions/v1/analytics-upload`;
const LIST_URL          = `${SUPABASE_URL}/functions/v1/analytics-list`;
const GET_URL           = `${SUPABASE_URL}/functions/v1/analytics-get`;
const SAVE_URL          = `${SUPABASE_URL}/functions/v1/analytics-save`;
const PUBLISH_URL       = `${SUPABASE_URL}/functions/v1/analytics-publish`;
const EDIT_TG_URL       = `${SUPABASE_URL}/functions/v1/analytics-edit-tg`;
const EMAIL_RENDER_URL  = `${SUPABASE_URL}/functions/v1/analytics-email-render`;
const EMAIL_SEND_URL    = `${SUPABASE_URL}/functions/v1/analytics-email-send`;
const LEADS_SYNC_URL    = `${SUPABASE_URL}/functions/v1/leads-sync`;

const admin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
  auth: { autoRefreshToken: false, persistSession: false },
});

const CORS_HEADERS = {
  "Access-Control-Allow-Origin":  "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const PREVIEW_TTL_SEC = 30 * 60;

async function hmacSha256Hex(key: string, msg: string): Promise<string> {
  const enc = new TextEncoder();
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    enc.encode(key),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", cryptoKey, enc.encode(msg));
  return Array.from(new Uint8Array(sig)).map(b => b.toString(16).padStart(2, "0")).join("");
}

function b64urlEncode(s: string): string {
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function makePreviewToken(reportId: string): Promise<string> {
  const exp = Math.floor(Date.now() / 1000) + PREVIEW_TTL_SEC;
  const payload = JSON.stringify({ rid: reportId, exp });
  const payloadB64 = b64urlEncode(payload);
  const sig = await hmacSha256Hex(BOT_SHARED_SECRET, payloadB64);
  return `${payloadB64}.${sig}`;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS_HEADERS });
  if (req.method !== "POST")    return json({ error: "method_not_allowed" }, 405);

  const authHeader = req.headers.get("Authorization") || "";
  const jwt = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";
  if (!jwt) return json({ error: "unauthorized", reason: "missing_jwt" }, 401);

  const { data: userData, error: userErr } = await admin.auth.getUser(jwt);
  if (userErr || !userData?.user) {
    return json({ error: "unauthorized", reason: "invalid_jwt" }, 401);
  }
  const userId = userData.user.id;

  const { data: profile, error: pErr } = await admin
    .from("profiles")
    .select("subscription_status, email")
    .eq("id", userId)
    .maybeSingle();
  if (pErr || !profile) return json({ error: "forbidden", reason: "no_profile" }, 403);
  if (profile.subscription_status !== "admin") return json({ error: "forbidden", reason: "not_admin" }, 403);

  let body: Record<string, any>;
  try { body = await req.json(); }
  catch { return json({ error: "invalid_json" }, 400); }

  const action = String(body.action ?? "");

  if (action === "upload") {
    return await proxyPost(UPLOAD_URL, { filename: body.filename, content_type: body.content_type });
  }

  if (action === "list") {
    const q = body.query || {};
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(q)) {
      if (v === undefined || v === null) continue;
      const s = String(v);
      if (s === "") continue;
      if (k === "status" && s === "all") continue;
      params.set(k, s);
    }
    return await proxyGet(`${LIST_URL}?${params.toString()}`);
  }

  if (action === "get") {
    const params = new URLSearchParams();
    if (body.slug) params.set("slug", String(body.slug));
    if (body.id)   params.set("id",   String(body.id));
    return await proxyGet(`${GET_URL}?${params.toString()}`);
  }

  if (action === "save") {
    const payload = { ...body };
    delete payload.action;
    if (typeof payload.created_by !== "number") delete payload.created_by;
    return await proxyPost(SAVE_URL, payload);
  }

  if (action === "retry_pdf") {
    if (!body.report_id || !Array.isArray(body.langs) || !body.langs.length ||
        body.langs.some((l: unknown) => l !== "ru" && l !== "en") ||
        body.force || body.dry_run || body.test_mode) return json({error:"invalid_pdf_retry"},400);
    // A legacy publisher must reject this rather than publish a whole report.
    const r = await proxyPost(PUBLISH_URL, {pdf_retry_id:body.report_id, langs:body.langs});
    if (r.ok && (await r.clone().json())?.pdf_only !== true) return json({error:"pdf_retry_unsupported"},502);
    return r;
  }
  if (action === "publish") {
    if (body.pdf_only) return json({error:"use_retry_pdf"},400);
    return await proxyPost(PUBLISH_URL, {
      report_id: body.report_id,
      dry_run:   body.dry_run === true,
      langs:     body.langs,
      test_mode: body.test_mode === true,
      // v16: deliberate resend of an already-published report (see analytics-publish v38).
      force:     body.force === true,
    });
  }

  if (action === "edit_tg") {
    // v21: silent in-place chart replacement (analytics-edit-tg v7).
    const editBody: Record<string, unknown> = { report_id: body.report_id, langs: body.langs };
    if (body.replace_charts === true) editBody.replace_charts = true;
    if (Array.isArray(body.chart_positions)) {
      const pos = body.chart_positions.map(Number).filter((n: number) => Number.isInteger(n) && n >= 0);
      if (pos.length) editBody.chart_positions = pos;
    }
    return await proxyPost(EDIT_TG_URL, editBody);
  }

  if (action === "preview_token") {
    const reportId = body.report_id;
    if (!reportId) return json({ error: "report_id_required" }, 400);
    const { data: rep, error: repErr } = await admin
      .from("analytics_reports")
      .select("id, slug")
      .eq("id", reportId)
      .maybeSingle();
    if (repErr) return json({ error: "load_failed", details: String(repErr.message ?? "") }, 500);
    if (!rep)   return json({ error: "not_found" }, 404);
    const token = await makePreviewToken(reportId);
    return json({ ok: true, token, slug: rep.slug, expires_in: PREVIEW_TTL_SEC });
  }

  if (action === "email_preview") {
    const reportId = body.report_id;
    const language = body.language === "en" ? "en" : "ru";
    if (!reportId) return json({ error: "report_id_required" }, 400);
    return await proxyPost(EMAIL_RENDER_URL, {
      report_id: reportId,
      language,
      unsubscribe_token: "preview",
    });
  }

  if (action === "email_test") {
    const reportId = body.report_id;
    const language = body.language === "en" ? "en" : "ru";
    if (!reportId) return json({ error: "report_id_required" }, 400);
    if (!profile.email) return json({ error: "no_admin_email" }, 400);
    return await proxyPost(EMAIL_SEND_URL, {
      report_id: reportId,
      test_email: profile.email,
      language,
    });
  }

  // ─── NEW v8 actions ───

  if (action === "email_send_now") {
    const reportId = body.report_id;
    if (!reportId) return json({ error: "report_id_required" }, 400);
    const audiencesRaw = Array.isArray(body.audiences) ? body.audiences : [];
    const audiences = audiencesRaw
      .map((a: any) => String(a).toLowerCase().trim())
      .filter((a: string) => a === "premium" || a === "leads");
    if (audiences.length === 0) return json({ error: "no_audiences" }, 400);
    return await proxyPost(EMAIL_SEND_URL, {
      report_id: reportId,
      audiences,
      force: body.force === true,
    });
  }

  if (action === "email_stats") {
    const reportId = body.report_id;
    if (!reportId) return json({ error: "report_id_required" }, 400);

    const { data: subs, error: subsErr } = await admin
      .from("email_subscribers")
      .select("segment, language")
      .is("unsubscribed_at", null);
    if (subsErr) return json({ error: "subs_failed", details: String(subsErr.message ?? "") }, 500);
    const counts: Record<string, number> = {
      premium_ru: 0, premium_en: 0, leads_ru: 0, leads_en: 0, total: 0,
    };
    for (const s of subs || []) {
      const key = `${s.segment}_${s.language}`;
      if (key in counts) counts[key]++;
      counts.total++;
    }

    const { data: sends, error: sendsErr } = await admin
      .from("email_sends")
      .select("segment, language, status, sent_at")
      .eq("report_id", reportId);
    if (sendsErr) return json({ error: "sends_failed", details: String(sendsErr.message ?? "") }, 500);

    const buckets = new Map<string, { segment: string; language: string; status: string; count: number; last_sent_at: string | null }>();
    let totalSent = 0, totalFailed = 0, totalSkipped = 0;
    let overallLast: string | null = null;
    for (const r of sends || []) {
      const key = `${r.segment}|${r.language}|${r.status}`;
      const cur = buckets.get(key) || { segment: r.segment, language: r.language, status: r.status, count: 0, last_sent_at: null };
      cur.count++;
      if (r.sent_at && (!cur.last_sent_at || r.sent_at > cur.last_sent_at)) cur.last_sent_at = r.sent_at;
      if (r.sent_at && (!overallLast || r.sent_at > overallLast)) overallLast = r.sent_at;
      buckets.set(key, cur);
      if (r.status === "sent") totalSent++;
      else if (r.status === "failed") totalFailed++;
      else totalSkipped++;
    }

    const segmentSummary: Record<string, { sent: number; failed: number; skipped: number; last_sent_at: string | null }> = {
      premium: { sent: 0, failed: 0, skipped: 0, last_sent_at: null },
      leads:   { sent: 0, failed: 0, skipped: 0, last_sent_at: null },
    };
    for (const b of buckets.values()) {
      const seg = segmentSummary[b.segment];
      if (!seg) continue;
      if (b.status === "sent")    seg.sent += b.count;
      else if (b.status === "failed") seg.failed += b.count;
      else seg.skipped += b.count;
      if (b.last_sent_at && (!seg.last_sent_at || b.last_sent_at > seg.last_sent_at)) seg.last_sent_at = b.last_sent_at;
    }

    return json({
      ok: true,
      audience_counts: counts,
      history: Array.from(buckets.values()),
      segment_summary: segmentSummary,
      last_sent_at: overallLast,
      totals: { sent: totalSent, failed: totalFailed, skipped: totalSkipped },
    });
  }

  if (action === "leads_sync") {
    return await proxyPost(LEADS_SYNC_URL, { dry_run: body.dry_run === true });
  }

  // v17 (2026-09-15): quick public toggle from the admin list page.
  // Report-level only: section-level visibility is edited in the report editor.
  if (action === "set_public") {
    const report_id = body.report_id;
    if (!report_id) return json({ error: "report_id_required" }, 400);
    const isPublic = body.is_public === true;
    const { data: rep, error: repErr } = await admin
      .from("analytics_reports")
      .select("id, status, slug")
      .eq("id", report_id)
      .maybeSingle();
    if (repErr) return json({ error: "load_failed", details: String(repErr.message ?? "") }, 500);
    if (!rep)   return json({ error: "not_found" }, 404);
    if (isPublic && rep.status !== "published") {
      return json({ error: "publish_report_first" }, 400);
    }
    const { data: upd, error: updErr } = await admin
      .from("analytics_reports")
      .update({ is_public: isPublic })
      .eq("id", report_id)
      .select("id, is_public, published_public_at")
      .maybeSingle();
    if (updErr) return json({ error: "update_failed", details: String(updErr.message ?? "") }, 500);
    return json({
      ok: true,
      report_id,
      slug: rep.slug,
      is_public: !!upd?.is_public,
      published_public_at: upd?.published_public_at ?? null,
    });
  }

  if (action === "delete") {
    const report_id = body.report_id;
    if (!report_id) return json({ error: "report_id_required" }, 400);
    const { data: rep, error: repErr } = await admin
      .from("analytics_reports")
      .select("id, status, slug")
      .eq("id", report_id)
      .maybeSingle();
    if (repErr) return json({ error: "load_failed", details: String(repErr.message ?? "") }, 500);
    if (!rep)   return json({ error: "not_found" }, 404);
    if (rep.status === "published") return json({ error: "cannot_delete_published" }, 400);
    await admin.from("analytics_sections").delete().eq("report_id", report_id);
    const { error: delErr } = await admin.from("analytics_reports").delete().eq("id", report_id);
    if (delErr) return json({ error: "delete_failed", details: String(delErr.message ?? "") }, 500);
    return json({ ok: true, report_id, slug: rep.slug });
  }

  return json({ error: "unknown_action", action }, 400);
});

async function proxyPost(url: string, body: unknown): Promise<Response> {
  try {
    const r = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-bot-secret": BOT_SHARED_SECRET },
      body: JSON.stringify(body ?? {}),
    });
    const text = await r.text();
    let payload: unknown;
    try { payload = JSON.parse(text); } catch { payload = { raw: text }; }
    return new Response(JSON.stringify(payload), {
      status: r.status,
      headers: { "Content-Type": "application/json", ...CORS_HEADERS },
    });
  } catch (e) {
    return json({ error: "proxy_failed", message: String(e) }, 502);
  }
}

async function proxyGet(url: string): Promise<Response> {
  try {
    const r = await fetch(url, {
      method: "GET",
      headers: { "x-bot-secret": BOT_SHARED_SECRET },
    });
    const text = await r.text();
    let payload: unknown;
    try { payload = JSON.parse(text); } catch { payload = { raw: text }; }
    return new Response(JSON.stringify(payload), {
      status: r.status,
      headers: { "Content-Type": "application/json", ...CORS_HEADERS },
    });
  } catch (e) {
    return json({ error: "proxy_failed", message: String(e) }, 502);
  }
}

function json(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json", ...CORS_HEADERS },
  });
}
