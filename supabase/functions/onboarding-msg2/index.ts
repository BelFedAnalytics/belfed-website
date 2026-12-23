// onboarding-msg2 — video tour of the 4 main parts of the service.
// Trigger: trial_start + 1 day, 10:00 local (view users_for_onboarding_msg2).
// Format: one intro text message, then 4 separate "video + caption + buttons".
// Videos are uploaded to Telegram once; the returned file_id is cached in
// telegram_media_cache so later sends never re-upload the bytes.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

const TG_TOKEN = Deno.env.get("TELEGRAM_BOT_TOKEN")!;
const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

const DASHBOARD_URL = "https://belfed.com/auth";
const GROUP_INVITE_URL = "https://t.me/belfedbot?start=invite";
const MEDIA_VERSION = "v2";
const MEDIA_BASE =
  "https://raw.githubusercontent.com/BelFedAnalytics/belfed-bot/onboarding-media/media/onboarding";

const admin = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } });

type Lang = "ru" | "en";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const INTRO: Record<Lang, string> = {
  ru: "Показываем 4 основные части сервиса: что вам доступно в кабинете и в группе. Меньше минуты.",
  en: "Here are the 4 main parts of the service: what is available to you in the dashboard and in the group. Under a minute.",
};

const BTN: Record<Lang, Record<string, string>> = {
  ru: { dash: "🔐 Открыть в кабинете", tg: "💬 Смотреть в Telegram", ask: "🤖 Запросить через бота" },
  en: { dash: "🔐 Open in dashboard", tg: "💬 View in Telegram", ask: "🤖 Request via bot" },
};

type Slide = { key: string; caption: Record<Lang, string>; buttons: "dash" | "dash_tg" | "dash_ask" };

const SLIDES: Slide[] = [
  {
    key: "01-dashboard",
    buttons: "dash",
    caption: {
      ru: `<b>1/4 · Онлайн-трекер открытых позиций</b>

Все наши текущие позиции на одном экране: точка входа, стоп, цели и результат в R. Экран обновляется сам, как только по позиции что-то меняется: подтянули стоп, взяли часть, закрыли.

Начните отсюда, чтобы увидеть, что у нас в работе прямо сейчас.`,
      en: `<b>1/4 · Live tracker of open positions</b>

All our current positions on one screen: entry, stop, targets and result in R. The screen updates itself as soon as something changes on a position: stop moved up, partial taken, position closed.

Start here to see what we have working right now.`,
    },
  },
  {
    key: "02-feed",
    buttons: "dash_tg",
    caption: {
      ru: `<b>2/4 · Аналитика: Лента</b>

Оперативный пульс рынка: отслеживаем развитие трендов, потоки капитала, а также мнения и аналитика от ведущих инвестдомов и управляющих.

Прикладная макроаналитика, которая дает широкий контекст происходящего и помогает принимать взвешенные инвестиционные решения.`,
      en: `<b>2/4 · Analytics: Feed</b>

The operational pulse of the market: we track how trends develop, where capital flows, and what leading investment houses and fund managers are saying.

Applied macro analysis that gives you the broad context of what is happening and helps you make considered investment decisions.`,
    },
  },
  {
    key: "03-reports",
    buttons: "dash_tg",
    caption: {
      ru: `<b>3/4 · Аналитика: Обзоры</b>

Более глубокая аналитика и исследования по секторам экономики, которые мы публикуем несколько раз в месяц.

Там мы детально разбираем фундаментальную и техническую картину тех секторов, которые считаем важными, и оцениваем их перспективы на несколько месяцев вперед.`,
      en: `<b>3/4 · Analytics: Reports</b>

Deeper analysis and research on sectors of the economy, which we publish several times a month.

There we break down in detail the fundamental and technical picture of the sectors we consider important, and assess their prospects several months ahead.`,
    },
  },
  {
    key: "04-asset",
    buttons: "dash_ask",
    caption: {
      ru: `<b>4/4 · Анализ активов</b>

В этом разделе мы публикуем технические заметки по наиболее перспективным активам, за которыми следим сами и которые интересны вам.

Это самая прикладная часть нашей аналитики: оцениваем тренд выбранного инструмента, отмечаем ключевые уровни и возможные реакции цены, чтобы вам было проще составить торговый план под свою стратегию.

В этом же разделе есть возможность отправить нам запрос на индивидуальный разбор нужного актива.`,
      en: `<b>4/4 · Asset analysis</b>

In this section we publish technical notes on the most promising assets, the ones we follow ourselves and the ones you are interested in.

This is the most applied part of our analytics: we assess the trend of the chosen instrument, mark key levels and possible price reactions, so that it is easier for you to build a trading plan that fits your own strategy.

In the same section you can send us a request for an individual breakdown of an asset you need.`,
    },
  },
];

// Shown first to anyone who activated a trial but never entered the closed
// group. Measured on the 19-25 Aug cohort: only 12 of 75 were inside, so the
// invite has to come before the tour, not after it.
const GROUP_FIRST: Record<Lang, string> = {
  ru: `<b>Вы ещё не заходили в закрытую группу</b>

Там выходят технические разборы активов, оповещения о наших торговых сделках и Лента с оперативным пульсом рынка. Это основная часть сервиса, и без неё триал показывает вам меньше половины.

Ссылка одноразовая и живёт 24 часа. Если та, что была раньше, уже не открывается, нажмите кнопку ниже, и я пришлю новую.`,
  en: `<b>You have not entered the private group yet</b>

That is where we publish technical asset breakdowns, alerts on our trades and the Feed with the operational pulse of the market. It is the core of the service, and without it your trial shows you less than half of what you have.

The link is single-use and lives 24 hours. If the earlier one no longer opens, tap the button below and I will send a fresh one.`,
};

const GROUP_FIRST_BTN: Record<Lang, string> = {
  ru: "🔓 Получить ссылку в группу",
  en: "🔓 Get my group link",
};

function markupFor(slide: Slide, lang: Lang) {
  const b = BTN[lang];
  const rows: unknown[][] = [[{ text: b.dash, url: DASHBOARD_URL }]];
  if (slide.buttons === "dash_tg") rows.push([{ text: b.tg, url: GROUP_INVITE_URL }]);
  if (slide.buttons === "dash_ask") rows.push([{ text: b.ask, callback_data: "request_asset" }]);
  return { inline_keyboard: rows };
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

// Resolve the Telegram file_id for a slide, uploading the file once if needed.
const cache = new Map<string, string>();

async function fileIdFor(slideKey: string, lang: Lang, chatId: string, captionPayload: Record<string, unknown>) {
  const mediaKey = `${slideKey}-${lang}`;
  if (cache.has(mediaKey)) return { file_id: cache.get(mediaKey)!, sent: null as unknown };

  const { data: row } = await admin
    .from("telegram_media_cache")
    .select("file_id")
    .eq("media_key", mediaKey)
    .maybeSingle();
  if (row?.file_id) {
    cache.set(mediaKey, row.file_id);
    return { file_id: row.file_id, sent: null as unknown };
  }

  // First ever send for this media: let Telegram fetch the file from the public
  // URL. The response carries the file_id we reuse from then on.
  const url = `${MEDIA_BASE}/${mediaKey}-${MEDIA_VERSION}.mp4`;
  const res = await tg("sendVideo", { ...captionPayload, chat_id: chatId, video: url, supports_streaming: true });
  if (!res.ok) return { file_id: null, sent: res };
  const fid = (res.result?.video?.file_id ?? res.result?.document?.file_id ?? res.result?.animation?.file_id) as string | undefined;
  if (fid) {
    cache.set(mediaKey, fid);
    const { error: cacheErr } = await admin
      .from("telegram_media_cache")
      .upsert({ media_key: mediaKey, file_id: fid, source_url: url }, { onConflict: "media_key" });
    if (cacheErr) console.error("media cache upsert failed", mediaKey, cacheErr.message);
  } else {
    console.error("no file_id in sendVideo result", mediaKey, Object.keys(res.result ?? {}).join(","));
  }
  return { file_id: fid ?? null, sent: res, debug: { keys: Object.keys(res.result ?? {}), cached: !!fid } };
}

async function sendTour(chatId: string, lang: Lang, inGroup = true) {
  const sentIds: number[] = [];

  if (!inGroup) {
    const nudge = await tg("sendMessage", {
      chat_id: chatId,
      text: GROUP_FIRST[lang],
      parse_mode: "HTML",
      disable_web_page_preview: true,
      reply_markup: { inline_keyboard: [[{ text: GROUP_FIRST_BTN[lang], url: GROUP_INVITE_URL }]] },
    });
    if (!nudge.ok) return { ok: false, error: nudge.error, blocked: isBlocked(nudge.error), sentIds };
    sentIds.push(nudge.result?.message_id);
  }

  const intro = await tg("sendMessage", {
    chat_id: chatId,
    text: INTRO[lang],
    parse_mode: "HTML",
    disable_web_page_preview: true,
  });
  if (!intro.ok) return { ok: false, error: intro.error, blocked: isBlocked(intro.error), sentIds };
  sentIds.push(intro.result?.message_id);

  for (const slide of SLIDES) {
    const captionPayload = {
      caption: slide.caption[lang],
      parse_mode: "HTML",
      reply_markup: markupFor(slide, lang),
    };
    const resolved = await fileIdFor(slide.key, lang, chatId, captionPayload);
    if (resolved.sent) {
      const s = resolved.sent as { ok: boolean; error?: string; result?: { message_id?: number } };
      if (!s.ok) return { ok: false, error: s.error, blocked: isBlocked(s.error), sentIds, failed_at: slide.key };
      sentIds.push(s.result?.message_id as number);
      continue;
    }
    const res = await tg("sendVideo", { ...captionPayload, chat_id: chatId, video: resolved.file_id, supports_streaming: true });
    if (!res.ok) return { ok: false, error: res.error, blocked: isBlocked(res.error), sentIds, failed_at: slide.key };
    sentIds.push(res.result?.message_id as number);
  }
  return { ok: true, sentIds };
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

  const forceLang = typeof body.force_lang === "string" && ["ru", "en"].includes(body.force_lang)
    ? body.force_lang as Lang
    : null;
  const forceTgId = typeof body.force_telegram_id === "string" ? body.force_telegram_id : null;
  const previewOnly = body.preview_only === true;
  const dryRun = body.dry_run === true;
  const batchLimit = typeof body.limit === "number" ? Math.max(1, Math.min(500, body.limit)) : 200;

  // Bootstrap mode: uploads each video once into the given chat purely to
  // populate telegram_media_cache, and reports what Telegram returned.
  if (body.warm_cache === true && forceTgId) {
    const lang = forceLang ?? "ru";
    const out: unknown[] = [];
    for (const slide of SLIDES) {
      const r = await fileIdFor(slide.key, lang, forceTgId, { caption: `${slide.key}-${lang}` });
      out.push({ slide: slide.key, debug: (r as { debug?: unknown }).debug ?? "from_cache", has_id: !!r.file_id });
    }
    return json({ ok: true, lang, warmed: out });
  }

  if (previewOnly) {
    const lang = forceLang ?? "ru";
    return json({
      ok: true,
      preview: true,
      lang,
      group_first: GROUP_FIRST[lang],
      intro: INTRO[lang],
      slides: SLIDES.map((s) => ({
        key: s.key,
        media: `${MEDIA_BASE}/${s.key}-${lang}-${MEDIA_VERSION}.mp4`,
        caption: s.caption[lang],
        caption_len: s.caption[lang].length,
        reply_markup: markupFor(s, lang),
      })),
    });
  }

  // Manual test send: does not touch stamps or the snapshot log.
  if (forceTgId && forceLang) {
    const res = await sendTour(forceTgId, forceLang, body.force_in_group !== false);
    return json({ ok: res.ok, lang: forceLang, telegram_id: forceTgId, message_ids: res.sentIds, error: res.error });
  }

  const { data: due, error } = await admin
    .from("users_for_onboarding_msg2")
    .select("user_id, telegram_id, lang, in_group")
    .limit(batchLimit);
  if (error) return json({ error: error.message }, 500);
  if (!due || due.length === 0) return json({ ok: true, considered: 0, sent: 0 });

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

  const results: Record<string, unknown>[] = [];
  for (const row of due) {
    const lang = (row.lang === "en" ? "en" : "ru") as Lang;
    try {
      const res = await sendTour(row.telegram_id as string, lang, row.in_group === true);
      const nowIso = new Date().toISOString();
      const { error: snapErr } = await admin.from("onboarding_msg_snapshots").insert({
        user_id: row.user_id,
        telegram_id: row.telegram_id,
        msg_key: "msg2",
        lang,
        payload: {
          message_ids: res.sentIds,
          failed_at: (res as { failed_at?: string }).failed_at ?? null,
          in_group: row.in_group === true,
        },
        message_text: INTRO[lang],
        send_status: res.ok ? "ok" : (res.blocked ? "blocked" : "error"),
        send_error: res.ok ? null : res.error,
      });
      if (snapErr) console.error("snapshot insert failed", row.user_id, snapErr.message);
      // Stamp on success and on a hard block: a blocked user must not be retried
      // every hour. Transient errors stay unstamped so the next run picks them up.
      if (res.ok || res.blocked) {
        await admin.from("profiles").update({ onboarding_msg2_sent_at: nowIso }).eq("id", row.user_id);
      }
      results.push({ user: row.user_id, lang, status: res.ok ? "sent" : (res.blocked ? "blocked" : "error") });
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
