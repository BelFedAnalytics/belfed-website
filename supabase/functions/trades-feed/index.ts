// trades-feed v1 - the only reader of the trade ledger for the sites and build
// scripts. Replaces direct browser reads of the Google Sheet.
//
//   GET /functions/v1/trades-feed?gid=0|1219794768   (or ?tab=equities|crypto)
//
// Access modes
//   full   - Authorization carries a valid user session AND the member-access
//            check passes: every row of the tab.
//   public - everything else (no header, publishable key, expired or foreign
//            session, any error while checking): header rows and rows whose
//            status is exactly "closed". Deny by default; a failed check can
//            only ever lower the mode.
//
// Output is CSV in the dialect of the old sheet export (every field quoted), so
// page parsers only had to change the URL.
//
// Deploy with verify_jwt = false: public pages and CI scripts call it with no
// key at all. The full mode is granted only by the session check in here.
import { createClient } from "jsr:@supabase/supabase-js@2";
import { FeedLayoutError, filterRows, padRows, resolveTab, toCsv } from "./feed.mjs";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE_ROLE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
const GOOGLE_SA_JSON = Deno.env.get("GOOGLE_SERVICE_ACCOUNT_JSON") ?? "";
// The ledger spreadsheet. The id is not a credential: without a grant on the
// sheet it opens nothing. It lives in this one place; TRADES_SHEET_ID, when set,
// overrides it. A set but malformed override is refused (502), never ignored.
const DEFAULT_SHEET_ID = "1bBpKZP74HEVrLZJlazz7gY7jbuBj9R5rPBcV2KklwDo";
const SHEET_ID_RE = /^[A-Za-z0-9_-]{10,}$/;
const SHEET_ID = (Deno.env.get("TRADES_SHEET_ID") ?? "").trim() || DEFAULT_SHEET_ID;

const ROWS_TTL_MS = 60_000;
const FETCH_TIMEOUT_MS = 10_000;

const CORS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Expose-Headers": "x-trades-feed-mode",
  "Access-Control-Max-Age": "86400",
};

const supa = createClient(SUPABASE_URL, SERVICE_ROLE, {
  auth: { persistSession: false, autoRefreshToken: false },
});

function json(body: unknown, status: number, extra: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, "Content-Type": "application/json", "Cache-Control": "no-store", "Vary": "Authorization", ...extra },
  });
}

// ---------------------------------------------------------------- access ---

function bearer(req: Request): string | null {
  const m = /^Bearer\s+(.+)$/i.exec(req.headers.get("authorization") || "");
  if (!m) return null;
  const tok = m[1].trim();
  if (!tok || (ANON_KEY && tok === ANON_KEY)) return null;
  // A user session is a JWT. Publishable/secret API keys are not, and must
  // never be treated as one.
  if (tok.split(".").length !== 3) return null;
  return tok;
}

// SINGLE POINT that decides who may see non-closed rows. Today: the project's
// member-access rule (active subscription, running trial, or admin). To narrow
// it (for example "paid only"), change the RPC called here and nothing else.
async function memberMaySeeOpenTrades(uid: string): Promise<boolean> {
  const { data, error } = await supa.rpc("user_has_access", { uid });
  return !error && data === true;
}

// Returns true only when the caller is proven to be a member with access.
// Every failure path returns false.
async function isFullAccess(token: string | null): Promise<boolean> {
  if (!token) return false;
  try {
    const { data, error } = await supa.auth.getUser(token);
    const uid = data?.user?.id;
    if (error || !uid) return false;
    return await memberMaySeeOpenTrades(uid);
  } catch (_) {
    return false;
  }
}

// ---------------------------------------------------------------- google ---

function b64url(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

let googleToken: { value: string; expiresAt: number } | null = null;

async function getGoogleToken(): Promise<string> {
  const nowMs = Date.now();
  if (googleToken && googleToken.expiresAt - 60_000 > nowMs) return googleToken.value;
  let sa: { client_email: string; private_key: string };
  try {
    sa = JSON.parse(GOOGLE_SA_JSON);
  } catch (_) {
    // A parser message can quote the input; never let a piece of the key out.
    throw new Error("google credentials unreadable");
  }
  if (typeof sa?.client_email !== "string" || typeof sa?.private_key !== "string") {
    throw new Error("google credentials incomplete");
  }
  const now = Math.floor(nowMs / 1000);
  const enc = new TextEncoder();
  const head = b64url(enc.encode(JSON.stringify({ alg: "RS256", typ: "JWT" })));
  const claims = b64url(enc.encode(JSON.stringify({
    iss: sa.client_email,
    scope: "https://www.googleapis.com/auth/spreadsheets.readonly",
    aud: "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600,
  })));
  const pem = sa.private_key
    .replace(/-----BEGIN PRIVATE KEY-----/, "")
    .replace(/-----END PRIVATE KEY-----/, "")
    .replace(/\s+/g, "");
  const key = await crypto.subtle.importKey(
    "pkcs8",
    Uint8Array.from(atob(pem), (c) => c.charCodeAt(0)).buffer,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, enc.encode(`${head}.${claims}`));
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: `${head}.${claims}.${b64url(sig)}`,
    }),
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) {
    await res.body?.cancel();
    throw new Error(`google oauth http ${res.status}`);
  }
  const data = await res.json();
  if (typeof data?.access_token !== "string" || !data.access_token) throw new Error("google oauth: no token");
  const ttl = Number(data.expires_in) > 0 ? Number(data.expires_in) : 3600;
  googleToken = { value: data.access_token, expiresAt: nowMs + ttl * 1000 };
  return googleToken.value;
}

// Raw (padded, unfiltered) rows per tab. The access filter is applied per
// request, never cached.
const rowsCache = new Map<string, { at: number; rows: string[][] }>();
const inflight = new Map<string, Promise<string[][]>>();

async function readTab(title: string): Promise<string[][]> {
  if (!SHEET_ID_RE.test(SHEET_ID)) throw new Error("sheet id malformed");
  const token = await getGoogleToken();
  const range = encodeURIComponent(`${title}!A:AA`);
  const url = `https://sheets.googleapis.com/v4/spreadsheets/${SHEET_ID}/values/${range}` +
    `?valueRenderOption=FORMATTED_VALUE&majorDimension=ROWS`;
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) {
    await res.body?.cancel();
    if (res.status === 401) googleToken = null;
    throw new Error(`sheets http ${res.status}`);
  }
  const data = await res.json();
  return padRows(data?.values ?? []);
}

async function getRows(tab: { key: string; title: string }): Promise<string[][]> {
  const hit = rowsCache.get(tab.key);
  if (hit && Date.now() - hit.at < ROWS_TTL_MS) return hit.rows;
  let p = inflight.get(tab.key);
  if (!p) {
    p = readTab(tab.title)
      .then((rows) => {
        rowsCache.set(tab.key, { at: Date.now(), rows });
        return rows;
      })
      .finally(() => inflight.delete(tab.key));
    inflight.set(tab.key, p);
  }
  return p;
}

// --------------------------------------------------------------- handler ---

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "GET") return json({ error: "method_not_allowed" }, 405, { "Allow": "GET, OPTIONS" });

  const tab = resolveTab(new URL(req.url).searchParams);
  if (!tab) return json({ error: "unknown_tab" }, 400);

  // A wrong sheet setting is refused before anything is asked outside: no
  // session check, no Google token, no sheet request.
  if (!SHEET_ID_RE.test(SHEET_ID)) {
    console.error(`trades-feed: ${tab.key} unavailable (sheet id malformed)`);
    return json({ error: "feed_unavailable" }, 502);
  }

  const token = bearer(req);
  const mode = (await isFullAccess(token)) ? "full" : "public";

  let csv: string;
  try {
    csv = toCsv(filterRows(await getRows(tab), mode));
  } catch (e) {
    // Never echo upstream bodies, ledger rows or tokens.
    // Only our own fixed messages are logged; anything else is reduced to its
    // class name so a library message can never carry a secret or a row.
    const own = /^(sheets http \d+|google oauth http \d+|google oauth: no token|google credentials (unreadable|incomplete)|sheet id malformed)$/;
    const kind = e instanceof FeedLayoutError
      ? "layout"
      : (e instanceof Error ? (own.test(e.message) ? e.message : e.name) : "error");
    console.error(`trades-feed: ${tab.key} unavailable (${kind})`);
    return json({ error: "feed_unavailable" }, 502);
  }

  // Only a truly anonymous request may be cached by browsers. A request that
  // carried a session but was not granted the full mode must not be reused.
  const cache = mode === "public" && !token ? "public, max-age=60" : "private, no-store";
  return new Response(csv, {
    status: 200,
    headers: {
      ...CORS,
      "Content-Type": "text/csv; charset=utf-8",
      "Cache-Control": cache,
      "Vary": "Authorization",
      "X-Content-Type-Options": "nosniff",
      "X-Trades-Feed-Mode": mode,
    },
  });
});
