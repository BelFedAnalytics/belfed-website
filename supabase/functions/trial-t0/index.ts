// trial-t0 v1 — одноразовое сообщение последнего дня триала (T-0).
//
// Режимы (POST JSON):
//   { "preview_only": true, "force_lang": "ru" }        -> вернуть текст, ничего не отправлять
//   { "list_only": true }                                -> вернуть список получателей
//   { "force_telegram_id": 118296372, "force_lang": "ru" } -> отправить одному адресату
//   { "confirm": true }                                  -> отправить всей группе (только с явным флагом)
//
// SECRETS: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, TELEGRAM_BOT_TOKEN

import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const TG_TOKEN = Deno.env.get("TELEGRAM_BOT_TOKEN")!;

const FM_LINK_RU = "https://t.me/tribute/app?startapp=sXHG";
const FM_LINK_EN = "https://t.me/tribute/app?startapp=sXIq";
const FEEDBACK_LINK = "https://t.me/belfedbot?start=feedback";

const admin = createClient(SUPABASE_URL, SERVICE_ROLE, {
  auth: { autoRefreshToken: false, persistSession: false },
});

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" },
  });
}

function fmtDate(iso: string, lang: "ru" | "en"): string {
  return new Date(iso).toLocaleDateString(lang === "en" ? "en-US" : "ru-RU", {
    day: "numeric",
    month: "long",
  });
}

function bodyRu(ends: string): string {
  return (
    `Ваш пробный доступ к BelFed заканчивается <b>${ends}</b>. После этого доступ к аналитике и закрытому сообществу будет приостановлен.\n\n` +
    `Пока вы были с нами эти две недели, на рынке происходило много интересного, особенно в криптовалюте. Вот как мы сопровождали подписчиков всё это время.\n\n` +
    `<b>Заранее увидели и планировали разворот рынка.</b> В начале августа, когда многие ждали падения, мы заранее предупредили, что крупные монеты (BTC, ETH, SOL, HYPE) нащупывают дно и готовятся к росту.\n\n` +
    `<b>Зашли в длинные (лонг) позиции.</b> Мы открыли сделки на покупку по HYPE, Solana и Ethereum. Сейчас они уже дают отличную прибыль, а по двум из трёх открытых позиций риск полностью снят в ноль.\n\n` +
    `<b>Часть прибыли уже забрали.</b> 18 августа закрыли две позиции по HYPE: плюс 7.6% и плюс 6.5% к цене входа, это +2.32R и +2.49R.\n\n` +
    `<b>Три позиции продолжают работать.</b> Ethereum от 17 августа сейчас плюс 19.6% к цене входа, это +2.73R. Solana от 18 августа плюс 14.4%, это +1.51R. Ещё одна Solana с 8 августа тоже в плюсе.\n\n` +
    `<b>Придерживаемся полностью прозрачной и публичной статистики закрытых сделок.</b> По акциям за последние 90 дней закрыта 41 сделка: 59% прибыльных, общий результат +46.5R. Вся история открыта для проверки в журнале.\n\n` +
    `Что такое +46.5R на практике. Если торговать портфелем в 10 000 единиц и рисковать 1% на сделку, то есть 100 единиц, результат этих 90 дней дал бы плюс 4 650 единиц к портфелю.\n\n` +
    `Поскольку мы на самом старте нашего сервиса, мы рады предложить нашим первым 50 подписчикам особые условия на всё время подписки:\n\n` +
    `\u2022 постоянная скидка 30% от действующего прайс-листа, на сегодня это 1 050 ₽ в месяц вместо 1 500 ₽\n` +
    `\u2022 приоритетная обработка ваших запросов на анализ, 1 запрос\n\n` +
    `Осталось 47 мест из 50.\n\n` +
    `Небольшая просьба напоследок. Даже если решите не продлевать доступ, ответьте, пожалуйста, буквально парой слов: чего вам не хватило за эти две недели? Мы читаем каждое сообщение лично и очень хотим стать лучше.`
  );
}

function bodyEn(ends: string): string {
  return (
    `Your BelFed trial ends on <b>${ends}</b>. After that, access to the analytics and the closed community will be paused.\n\n` +
    `Over these two weeks the market gave us plenty to work with, crypto most of all. Here is how we walked our members through it.\n\n` +
    `<b>We saw the turn coming and planned for it.</b> In early August, while many were waiting for another leg down, we told members that the majors (BTC, ETH, SOL, HYPE) were building a bottom and preparing to move up.\n\n` +
    `<b>We took long positions.</b> We opened buys on HYPE, Solana and Ethereum. They are already showing solid profit, and on two of the three open positions the risk is fully removed.\n\n` +
    `<b>Part of the profit is already booked.</b> On 18 August we closed two HYPE positions: up 7.6% and up 6.5% from entry, or +2.32R and +2.49R.\n\n` +
    `<b>Three positions are still running.</b> Ethereum from 17 August is up 19.6% from entry, which is +2.73R. Solana from 18 August is up 14.4%, or +1.51R. A second Solana from 8 August is also in profit.\n\n` +
    `<b>We keep a fully transparent, public record of closed trades.</b> On equities over the last 90 days we closed 41 trades: 59% profitable, for a combined +46.5R. The full history is there for you to check in the journal.\n\n` +
    `What +46.5R means in practice. On a 10,000 unit portfolio risking 1% per trade, that is 100 units, these 90 days would have added 4,650 units.\n\n` +
    `Since we are right at the start of our service, we are glad to offer our first 50 members special terms for the whole life of the subscription:\n\n` +
    `\u2022 a permanent 30% discount off the current price list, which today means $10.50 per month instead of $15.00\n` +
    `\u2022 priority handling of your analysis requests, 1 request\n\n` +
    `46 of 50 seats left.\n\n` +
    `One small ask before you go. Even if you decide not to continue, reply with a couple of words: what was missing for you these two weeks? We read every message personally and we genuinely want to get better.`
  );
}

function buildMsg(lang: "ru" | "en", endsIso: string) {
  const ends = fmtDate(endsIso, lang);
  const text = lang === "en" ? bodyEn(ends) : bodyRu(ends);
  const keyboard = {
    inline_keyboard: [
      [{
        text: lang === "en" ? "\u2b50 Stay in the club (Founding Member)" : "\u2b50 Остаться в клубе (Founding Member)",
        url: lang === "en" ? FM_LINK_EN : FM_LINK_RU,
      }],
      [{
        text: lang === "en" ? "\ud83d\udcac Send feedback" : "\ud83d\udcac Написать отзыв или пожелание",
        url: FEEDBACK_LINK,
      }],
    ],
  };
  return { text, keyboard };
}

async function sendTg(chatId: number | string, text: string, keyboard: unknown) {
  const r = await fetch(`https://api.telegram.org/bot${TG_TOKEN}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chat_id: chatId,
      text,
      parse_mode: "HTML",
      disable_web_page_preview: true,
      reply_markup: keyboard,
    }),
  });
  const j = await r.json().catch(() => ({ ok: false, description: "bad json" }));
  if (!j.ok) return { ok: false, error: j.description || "tg error" };
  return { ok: true, message_id: j.result?.message_id };
}

// Окно по умолчанию: от 24 часов назад до 12 часов вперёд.
// ends_before позволяет задать точную верхнюю границу (ISO), чтобы не зацепить
// тех, у кого триал заканчивается только на следующий день.
async function recipients(endsBefore?: string) {
  const upper = endsBefore ?? new Date(Date.now() + 12 * 3600 * 1000).toISOString();
  const { data, error } = await admin
    .from("profiles")
    .select("id, telegram_id, lang, trial_end")
    .not("telegram_id", "is", null)
    .gte("trial_end", new Date(Date.now() - 24 * 3600 * 1000).toISOString())
    .lte("trial_end", upper)
    .order("trial_end", { ascending: true });
  if (error) throw new Error(error.message);
  return data ?? [];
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

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return json({ ok: true });
  const callerRejection = await rejectUntrustedCaller(req);
  if (callerRejection) return callerRejection;
  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch { /* empty body */ }

  const lang = (body.force_lang === "en" ? "en" : "ru") as "ru" | "en";

  if (body.preview_only) {
    const { text, keyboard } = buildMsg(lang, body.ends_at as string ?? new Date(Date.now() + 12 * 3600 * 1000).toISOString());
    return json({ preview: true, lang, chars: text.length, text, keyboard });
  }

  if (body.list_only) {
    try {
      const rows = await recipients(body.ends_before as string | undefined);
      return json({ list_only: true, count: rows.length, rows });
    } catch (e) {
      return json({ error: String(e) }, 500);
    }
  }

  if (body.force_telegram_id) {
    const endsIso = (body.ends_at as string) ?? new Date(Date.now() + 12 * 3600 * 1000).toISOString();
    const { text, keyboard } = buildMsg(lang, endsIso);
    const res = await sendTg(body.force_telegram_id as string, text, keyboard);
    return json({ mode: "force_send", lang, chars: text.length, ...res });
  }

  if (body.confirm !== true) {
    return json({ error: "refused: pass confirm=true to send to the whole cohort" }, 400);
  }

  const rows = await recipients(body.ends_before as string | undefined);
  const results: unknown[] = [];
  for (const r of rows) {
    const l = (r.lang === "en" ? "en" : "ru") as "ru" | "en";
    const { text, keyboard } = buildMsg(l, r.trial_end);
    const res = await sendTg(r.telegram_id, text, keyboard);
    results.push({ telegram_id: r.telegram_id, lang: l, ...res });
    await new Promise((s) => setTimeout(s, 400));
  }
  return json({ mode: "cohort", considered: rows.length, results });
});
