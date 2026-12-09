// analytics-email-send v14
// v14: content lint gate. A real send is refused with 422 { ok:false, error:"content_lint", warnings }
//      when the rendered email (RU or EN) has any lint issue of level "error"; override with
//      ignore_lint:true. A test send (test_email) always goes out and returns the warnings.
// v13: previous deployed version.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const BREVO_API_KEY = Deno.env.get("BREVO_API_KEY") || "";
const BOT_SHARED_SECRET = Deno.env.get("BOT_SHARED_SECRET") || "";

const FROM_EMAIL = "noreply@belfed.com";
const FROM_NAME = "BelFed Analytics";
const REPLY_TO = "contact@belfed.com";

const RENDER_URL = `${SUPABASE_URL}/functions/v1/analytics-email-render`;

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-bot-secret",
};

interface LintIssue { level: "error" | "warn"; code: string; section: string | null; message: string; language?: "ru" | "en" }
interface RenderResult { html: string; subject: string; preheader: string; text: string; warnings: LintIssue[]; }

async function renderForLanguage(reportId: string, language: "ru" | "en", unsubToken: string): Promise<RenderResult> {
  const r = await fetch(RENDER_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${SERVICE_ROLE}`,
    },
    body: JSON.stringify({ report_id: reportId, language, unsubscribe_token: unsubToken }),
  });
  if (!r.ok) throw new Error(`render failed: ${r.status} ${await r.text()}`);
  const j = await r.json();
  if (!j.ok) throw new Error(`render error: ${j.error}`);
  return {
    html: j.html, subject: j.subject, preheader: j.preheader,
    text: typeof j.text === "string" ? j.text : "",
    warnings: Array.isArray(j.warnings) ? j.warnings : [],
  };
}

// ─── Shared opt-out contour (BelFed, 2026-09-01) ──────────────────
// Единый контур отписки: email_subscribers.unsubscribe_token + страница
// {site}/unsubscribe.html?token=... + заголовки List-Unsubscribe.
const SITE_RU_UNSUB = "https://belfed.ru";
const SITE_EN_UNSUB = "https://belfed.com";

function unsubUrlFor(lang: "ru" | "en", token: string | null): string | null {
  if (!token) return null;
  const site = lang === "en" ? SITE_EN_UNSUB : SITE_RU_UNSUB;
  return `${site}/unsubscribe.html?token=${encodeURIComponent(token)}`;
}

// Строка футера с явной ссылкой отписки в один клик.
function unsubFooterHtml(lang: "ru" | "en", token: string | null): string {
  const url = unsubUrlFor(lang, token);
  if (!url) {
    return lang === "en"
      ? `You're receiving this because you signed up for BelFed.`
      : `Вы получили это письмо, потому что зарегистрировались в BelFed.`;
  }
  const label = lang === "en" ? "Unsubscribe" : "Отписаться";
  const intro = lang === "en"
    ? `You're receiving this because you signed up for BelFed.`
    : `Вы получили это письмо, потому что зарегистрировались в BelFed.`;
  return `${intro}<br><a href="${url}" style="color:#888;text-decoration:underline;">${label}</a>`;
}

// RFC 8058: заголовок должен указывать на endpoint, принимающий POST.
// Статическая unsubscribe.html POST обработать не может, поэтому в заголовке
// стоит edge-функция, а видимая ссылка в футере ведёт на страницу.
function unsubApiUrl(token: string | null): string | null {
  if (!token) return null;
  const base = Deno.env.get("SUPABASE_URL") || "";
  if (!base) return null;
  return `${base}/functions/v1/email-unsubscribe?token=${encodeURIComponent(token)}`;
}

function listUnsubHeaders(lang: "ru" | "en", token: string | null): Record<string, string> {
  const apiUrl = unsubApiUrl(token);
  const pageUrl = unsubUrlFor(lang, token);
  if (!apiUrl && !pageUrl) return {};
  const target = apiUrl ?? (pageUrl as string);
  const headers: Record<string, string> = {
    "List-Unsubscribe": `<${target}>`,
  };
  if (apiUrl) headers["List-Unsubscribe-Post"] = "List-Unsubscribe=One-Click";
  return headers;
}


// Telegram-профили без реальной почты получают синтетический адрес
// tg_<id>@belfed.local. Отправка на него — гарантированный hard bounce,
// поэтому такие адреса отсекаются до обращения к Brevo.
const UNDELIVERABLE_DOMAINS = ["belfed.local", "localhost", "example.com", "test"];
function isSendableEmail(email: string | null | undefined): boolean {
  const e = String(email || "").trim().toLowerCase();
  if (!e || !e.includes("@")) return false;
  const domain = e.split("@")[1] || "";
  if (!domain.includes(".")) return false;
  return !UNDELIVERABLE_DOMAINS.some((d) => domain === d || domain.endsWith(`.${d}`));
}

// email_subscribers.source ограничен CHECK-констрейнтом; произвольная метка
// ломала бы вставку молча, поэтому реальный источник уходит в notes.
const ALLOWED_SUBSCRIBER_SOURCES = ["account_signup", "site_form", "admin_import", "manual", "auto_premium"];

interface SubscriberRow {
  id: string;
  unsubscribe_token: string;
  unsubscribed_at: string | null;
  notes: string | null;
}

// Находит или создаёт строку email_subscribers, чтобы у каждого получателя
// был токен отписки. segment ограничен констрейнтом ('premium','leads').
async function resolveSubscriber(
  db: any,
  email: string,
  lang: "ru" | "en",
  profileId: string | null,
  source: string,
): Promise<SubscriberRow | null> {
  const { data } = await db.from("email_subscribers")
    .select("id, unsubscribe_token, unsubscribed_at, notes")
    .eq("email", email)
    .order("created_at", { ascending: true })
    .limit(1);
  if (data && data.length) return data[0] as SubscriberRow;

  const safeSource = ALLOWED_SUBSCRIBER_SOURCES.includes(source) ? source : "account_signup";
  const { data: created, error: insErr } = await db.from("email_subscribers")
    .insert({
      email,
      language: lang,
      segment: "leads",
      source: safeSource,
      notes: safeSource === source ? null : source,
      profile_id: profileId,
      confirmed_at: new Date().toISOString(),
    })
    .select("id, unsubscribe_token, unsubscribed_at, notes")
    .maybeSingle();
  if (insErr) console.error("resolveSubscriber insert failed", email, insErr.message);
  return (created as SubscriberRow) ?? null;
}

// Имя только из явного display_name. Никогда не выводим имя из адреса:
// именно эта эвристика дала «Здравствуйте, www!» 30.08.2026.
const NAME_BLOCKLIST = new Set([
  "www", "mail", "email", "info", "admin", "no-reply", "noreply",
  "support", "contact", "hello", "test", "user",
]);

function safeDisplayName(displayName: unknown): string {
  const raw = typeof displayName === "string" ? displayName.trim() : "";
  if (!raw) return "";
  if (raw.includes("@") || raw.includes("://")) return "";
  if (NAME_BLOCKLIST.has(raw.toLowerCase())) return "";
  if (raw.length > 40) return "";
  return raw;
}

async function sendViaBrevo(opts: {
  toEmail: string;
  toName?: string;
  subject: string;
  html: string;
  text?: string;
  tag?: string;
  lang?: "ru" | "en";
  unsubToken?: string | null;
}): Promise<{ ok: true; messageId: string } | { ok: false; error: string }> {
  if (!BREVO_API_KEY) {
    return { ok: false, error: "BREVO_API_KEY is not configured" };
  }

  const payload: any = {
    sender: { email: FROM_EMAIL, name: FROM_NAME },
    replyTo: { email: REPLY_TO, name: FROM_NAME },
    to: [{ email: opts.toEmail, ...(opts.toName ? { name: opts.toName } : {}) }],
    subject: opts.subject,
    htmlContent: opts.html,
  };
  // Plain-text alternative (better deliverability).
  if (opts.text) payload.textContent = opts.text;
  if (opts.tag) payload.tags = [opts.tag];
  const unsubHeaders = listUnsubHeaders(opts.lang ?? "ru", opts.unsubToken ?? null);
  if (Object.keys(unsubHeaders).length) payload.headers = unsubHeaders;

  const r = await fetch("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: {
      "accept": "application/json",
      "api-key": BREVO_API_KEY,
      "content-type": "application/json",
    },
    body: JSON.stringify(payload),
  });

  if (!r.ok) {
    const text = await r.text().catch(() => "");
    return { ok: false, error: `brevo ${r.status}: ${text.slice(0, 500)}` };
  }
  const j = await r.json().catch(() => ({} as any));
  return { ok: true, messageId: j.messageId || j.message_id || "" };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
    const body = await req.json().catch(() => ({}));
    const reportId: string = body.report_id;
    const audiencesIn: string[] = Array.isArray(body.audiences) ? body.audiences : [];
    const testEmail: string | undefined = body.test_email;
    const force: boolean = !!body.force;

    if (!reportId) {
      return new Response(JSON.stringify({ ok: false, error: "report_id required" }), {
        status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const authHeader = req.headers.get("authorization") || "";
    const botSecret = req.headers.get("x-bot-secret") || "";
    const auth =
      authHeader === `Bearer ${SERVICE_ROLE}` ||
      (BOT_SHARED_SECRET && botSecret === BOT_SHARED_SECRET);
    if (!auth) {
      return new Response(JSON.stringify({ ok: false, error: "unauthorized" }), {
        status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const supabase = createClient(SUPABASE_URL, SERVICE_ROLE);

    const { data: report, error: reportErr } = await supabase
      .from("analytics_reports")
      .select("id, slug, status, email_send_to_premium, email_send_to_leads, email_sent_at, created_by")
      .eq("id", reportId)
      .single();
    if (reportErr || !report) {
      return new Response(JSON.stringify({ ok: false, error: "report not found" }), {
        status: 404, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (!testEmail && !force && report.email_sent_at) {
      return new Response(JSON.stringify({
        ok: true, total: 0, sent: 0, skipped: 0, failed: 0,
        note: "already sent (use force=true to resend)",
      }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    const audiences = new Set<"premium" | "leads">();
    if (audiencesIn.length > 0) {
      for (const a of audiencesIn) if (a === "premium" || a === "leads") audiences.add(a);
    } else {
      if (report.email_send_to_premium) audiences.add("premium");
      if (report.email_send_to_leads) audiences.add("leads");
    }

    if (testEmail) {
      const lang: "ru" | "en" = body.language === "en" ? "en" : "ru";
      const rendered = await renderForLanguage(reportId, lang, "test-preview");
      const send = await sendViaBrevo({
        toEmail: testEmail,
        subject: `[TEST] ${rendered.subject}`,
        html: rendered.html,
        text: rendered.text,
        tag: `test-${reportId.slice(0, 8)}`,
      });
      if (!send.ok) {
        return new Response(JSON.stringify({ ok: false, error: send.error }), {
          status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({
        ok: true, total: 1, sent: 1, skipped: 0, failed: 0,
        test: true, message_id: send.messageId,
        warnings: rendered.warnings,
      }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    if (audiences.size === 0) {
      return new Response(JSON.stringify({
        ok: true, total: 0, sent: 0, skipped: 0, failed: 0,
        note: "no audiences enabled",
      }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    // Content lint gate: render both languages before touching subscribers or Brevo.
    // Any "error" blocks the whole send unless ignore_lint:true is passed explicitly.
    const ignoreLint: boolean = body.ignore_lint === true;
    const renderCache: Record<string, RenderResult> = {};
    async function getRenderedFor(lang: "ru" | "en"): Promise<RenderResult> {
      if (!renderCache[lang]) {
        renderCache[lang] = await renderForLanguage(reportId, lang, "{{UNSUBSCRIBE_TOKEN}}");
      }
      return renderCache[lang];
    }

    const lintWarnings: LintIssue[] = [];
    for (const l of ["ru", "en"] as const) {
      const r = await getRenderedFor(l);
      for (const w of r.warnings) lintWarnings.push({ ...w, language: l });
    }
    const lintHasErrors = lintWarnings.some((w) => w.level === "error");
    if (lintHasErrors && !ignoreLint) {
      return new Response(JSON.stringify({ ok: false, error: "content_lint", warnings: lintWarnings }), {
        status: 422, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const { data: subscribers, error: subErr } = await supabase
      .from("email_subscribers")
      .select("id, email, language, segment, unsubscribe_token, profile_id, bounce_count")
      .in("segment", Array.from(audiences))
      .is("unsubscribed_at", null);
    if (subErr) {
      return new Response(JSON.stringify({ ok: false, error: subErr.message }), {
        status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const { data: already } = await supabase
      .from("email_sends")
      .select("subscriber_id")
      .eq("report_id", reportId)
      .eq("status", "sent");
    const alreadySet = new Set((already || []).map((r: any) => r.subscriber_id));

    // Профили с email_opt_out исключаются, даже если строка подписчика активна.
    const optedOutEmails = new Set<string>();
    {
      const emails = (subscribers || []).map((s: any) => s.email).filter(Boolean);
      for (let i = 0; i < emails.length; i += 200) {
        const chunk = emails.slice(i, i + 200);
        const { data: optedOut } = await supabase
          .from("profiles")
          .select("email")
          .in("email", chunk)
          .eq("email_opt_out", true);
        for (const row of optedOut || []) optedOutEmails.add(String((row as any).email));
      }
    }

    const targets = (subscribers || []).filter((s: any) =>
      !alreadySet.has(s.id) && (s.bounce_count || 0) < 3 && !optedOutEmails.has(s.email) &&
      isSendableEmail(s.email)
    );

    let sent = 0, failed = 0, skipped = 0;
    const results: any[] = [];

    const POOL = 5;
    let cursor = 0;

    async function worker() {
      while (cursor < targets.length) {
        const i = cursor++;
        const sub = targets[i];
        try {
          const lang: "ru" | "en" = sub.language === "en" ? "en" : "ru";
          const base = await getRenderedFor(lang);
          const personalizedHtml = base.html.replaceAll("{{UNSUBSCRIBE_TOKEN}}", encodeURIComponent(sub.unsubscribe_token));

          const res = await sendViaBrevo({
            toEmail: sub.email,
            subject: base.subject,
            html: personalizedHtml,
            text: base.text.replaceAll("{{UNSUBSCRIBE_TOKEN}}", encodeURIComponent(sub.unsubscribe_token)),
            tag: `report-${reportId.slice(0, 8)}-${sub.segment}`,
            lang,
            unsubToken: sub.unsubscribe_token,
          });

          if (res.ok) {
            sent++;
            await supabase.from("email_sends").insert({
              report_id: reportId,
              subscriber_id: sub.id,
              email: sub.email,
              language: lang,
              segment: sub.segment,
              status: "sent",
              brevo_message_id: res.messageId || null,
              sent_at: new Date().toISOString(),
            });
          } else {
            failed++;
            await supabase.from("email_sends").insert({
              report_id: reportId,
              subscriber_id: sub.id,
              email: sub.email,
              language: lang,
              segment: sub.segment,
              status: "failed",
              error: res.error.slice(0, 1000),
            });
            results.push({ email: sub.email, error: res.error });
          }
        } catch (e) {
          failed++;
          results.push({ email: sub.email, error: String(e) });
        }
      }
    }

    await Promise.all(Array.from({ length: Math.min(POOL, targets.length) }, () => worker()));

    skipped = (subscribers?.length || 0) - targets.length;

    await supabase
      .from("analytics_reports")
      .update({ email_sent_at: new Date().toISOString() })
      .eq("id", reportId);

    return new Response(JSON.stringify({
      ok: true,
      total: subscribers?.length || 0,
      targets: targets.length,
      sent, failed, skipped,
      audiences: Array.from(audiences),
      errors: results.slice(0, 10),
      warnings: lintWarnings,
      ...(lintHasErrors ? { lint_ignored: true } : {}),
    }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });

  } catch (err) {
    return new Response(JSON.stringify({ ok: false, error: String(err) }), {
      status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
