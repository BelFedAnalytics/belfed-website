// trades-feed HTTP contract, with Supabase and Google replaced by stubs.
// Synthetic rows only. Run:
//   deno test --no-config --allow-env --allow-net tests/trades-feed-http.test.ts
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";

const ANON = "anon.public.key";
Deno.env.set("SUPABASE_URL", "https://test.supabase.co");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "test-service-role");
Deno.env.set("SUPABASE_ANON_KEY", ANON);
Deno.env.set("TRADES_SHEET_ID", "TEST_SHEET");

// A throwaway key generated for this run: nothing secret lives in the repo.
const pair = await crypto.subtle.generateKey(
  { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
  true,
  ["sign", "verify"],
);
const pkcs8 = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey));
let b64 = "";
for (const b of pkcs8) b64 += String.fromCharCode(b);
const pem = "-----BEGIN PRIVATE KEY-----\n" + btoa(b64).replace(/(.{64})/g, "$1\n") + "\n-----END PRIVATE KEY-----\n";
Deno.env.set("GOOGLE_SERVICE_ACCOUNT_JSON", JSON.stringify({ client_email: "feed@test.invalid", private_key: pem }));

const GOOGLE_TOKEN = "ya29.TEST-GOOGLE-TOKEN";
const UID = "10000000-0000-0000-0000-000000000001";
const SESSION = "header.payload.signature";

const labels = ["Number", "Ticker", "Direction", "Status", "Entry Date", "Exit Date"];
const SHEET: Record<string, unknown[][]> = {
  Equties: [["Synthetic equities"], [], labels,
    ["1", "EQA", "Long", "Closed", "01.02.2026", "05.02.2026"],
    ["2", "EQOPEN", "Long", "Open", "03.02.2026"],
    ["3", "EQPART", "Short", "Partially closed", "04.02.2026"],
    [],
    ["4", "EQB", "Short", " closed ", "06.02.2026", "09.02.2026", "", "", "", "", "", 'note "x",\nline'],
  ],
  Crypto: [["Synthetic crypto", "", "", "", "", "", "", "", "", "", "Totals"], [], labels,
    ["1", "CRA", "Long", "Closed", "01.02.2026", "05.02.2026"],
    ["2", "CROPEN", "Long", "Open", "03.02.2026"],
    ["3", "CRMERGED", "Long", "Merged", "03.02.2026"],
  ],
};

type Call = { url: string; method: string; auth: string | null; body: unknown };
let calls: Call[] = [];
const state = {
  user: "ok" as "ok" | "401" | "throw",
  access: true as unknown,
  accessStatus: 200,
  sheets: "ok" as "ok" | "500" | "nolabel" | "throw",
  oauth: "ok" as "ok" | "400",
};
const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

globalThis.fetch = (async (input: any, init?: any) => {
  const req = input instanceof Request ? input : null;
  const url = req ? req.url : String(input);
  const method = (init?.method || req?.method || "GET").toUpperCase();
  const headers = new Headers(init?.headers || req?.headers || {});
  const raw = init?.body;
  let body: unknown = raw;
  if (typeof raw === "string") { try { body = JSON.parse(raw); } catch (_) { body = raw; } }
  calls.push({ url, method, auth: headers.get("authorization"), body });

  if (url.startsWith("https://test.supabase.co/auth/v1/user")) {
    if (state.user === "throw") throw new TypeError("network down");
    if (state.user === "401") return reply({ code: 401, msg: "invalid JWT" }, 401);
    assertEquals(headers.get("authorization"), "Bearer " + SESSION);
    return reply({ id: UID, aud: "authenticated", email: "member@example.test" });
  }
  if (url.startsWith("https://test.supabase.co/rest/v1/rpc/user_has_access")) {
    assertEquals((body as any).uid, UID);
    if (state.accessStatus !== 200) return reply({ message: "boom" }, state.accessStatus);
    return reply(state.access);
  }
  if (url === "https://oauth2.googleapis.com/token") {
    if (state.oauth === "400") return reply({ error: "invalid_grant", error_description: "UPSTREAM-OAUTH-DETAIL" }, 400);
    return reply({ access_token: GOOGLE_TOKEN, expires_in: 3600, token_type: "Bearer" });
  }
  if (url.startsWith("https://sheets.googleapis.com/v4/spreadsheets/TEST_SHEET/values/")) {
    assertEquals(headers.get("authorization"), "Bearer " + GOOGLE_TOKEN);
    if (state.sheets === "throw") throw new TypeError("network down");
    if (state.sheets === "500") return reply({ error: { message: "UPSTREAM-SHEETS-DETAIL" } }, 500);
    const u = new URL(url);
    const range = decodeURIComponent(u.pathname.split("/values/")[1]);
    assert(range.endsWith("!A:AA"), "reads A:AA");
    assertEquals(u.searchParams.get("valueRenderOption"), "FORMATTED_VALUE");
    const title = range.split("!")[0];
    const values = state.sheets === "nolabel" ? SHEET[title].filter((r) => r[1] !== "Ticker") : SHEET[title];
    return reply({ range, majorDimension: "ROWS", values });
  }
  throw new Error("Unexpected HTTP " + url);
}) as typeof fetch;

// Move the clock forward to expire the 60 s row cache between scenarios.
const realNow = Date.now;
let skew = 0;
Date.now = () => realNow() + skew;
const expireRows = () => { skew += 61_000; };

const logged: string[] = [];
const realError = console.error;
console.error = (...a: unknown[]) => { logged.push(a.map(String).join(" ")); };

let handler!: (req: Request) => Promise<Response>;
const originalServe = Deno.serve;
(Deno as any).serve = (h: any) => { handler = h; return {}; };
await import("../supabase/functions/trades-feed/index.ts");
(Deno as any).serve = originalServe;

const get = (qs: string, headers: Record<string, string> = {}, method = "GET") =>
  handler(new Request("https://test.supabase.co/functions/v1/trades-feed" + qs, { method, headers }));
const reset = () => {
  calls = [];
  logged.length = 0;
  Object.assign(state, { user: "ok", access: true, accessStatus: 200, sheets: "ok", oauth: "ok" });
};
const supabaseCalls = () => calls.filter((c) => c.url.startsWith("https://test.supabase.co/"));
const sheetCalls = () => calls.filter((c) => c.url.startsWith("https://sheets.googleapis.com/"));
const HIDDEN = ["EQOPEN", "EQPART", "CROPEN", "CRMERGED"];
const assertPublic = (text: string) => { for (const h of HIDDEN) assert(!text.includes(h), h + " must not be in a public answer"); };

Deno.test("preflight: CORS for any origin with the four request headers", async () => {
  reset();
  const r = await get("?gid=0", { origin: "https://belfed.com" }, "OPTIONS");
  assertEquals(r.status, 204);
  assertEquals(r.headers.get("access-control-allow-origin"), "*");
  const allow = (r.headers.get("access-control-allow-headers") || "").toLowerCase();
  for (const h of ["authorization", "apikey", "content-type", "x-client-info"]) assert(allow.includes(h), h);
  assertEquals(calls.length, 0);
});

Deno.test("unknown, missing or repeated tab -> 400 JSON, other methods -> 405, nothing is read", async () => {
  reset();
  for (const qs of ["", "?gid=5", "?tab=forex", "?gid=0&tab=crypto", "?gid=0&gid=1219794768", "?gid=0&gid=0", "?tab=crypto&tab=equities"]) {
    const r = await get(qs);
    assertEquals(r.status, 400, qs);
    assertEquals(await r.json(), { error: "unknown_tab" });
    assertEquals(r.headers.get("access-control-allow-origin"), "*");
  }
  const post = await get("?gid=0", {}, "POST");
  assertEquals(post.status, 405);
  await post.body?.cancel();
  assertEquals(calls.length, 0);
});

Deno.test("anonymous: public mode, header + closed rows, cacheable for 60 s", async () => {
  reset(); expireRows();
  const r = await get("?gid=0");
  assertEquals(r.status, 200);
  assertEquals(r.headers.get("content-type"), "text/csv; charset=utf-8");
  assertEquals(r.headers.get("cache-control"), "public, max-age=60");
  assertEquals(r.headers.get("vary"), "Authorization");
  assertEquals(r.headers.get("access-control-allow-origin"), "*");
  assertEquals(r.headers.get("x-trades-feed-mode"), "public");
  const text = await r.text();
  assertPublic(text);
  const lines = text.split('\n"');
  assert(text.includes('"EQA"') && text.includes('"EQB"'));
  assert(text.includes('"note ""x"",\nline"'), "quotes doubled, line break kept inside the cell");
  assertEquals(lines.length, 5, "3 header rows + 2 closed rows; the line break inside a cell adds no record");
  assertEquals(text.split("\n")[0].split('","').length, 27, "27 columns");
  assertEquals(supabaseCalls().length, 0, "no session -> no access lookup at all");
  const claims = JSON.parse(atob(String((calls.find((c) => c.url.includes("oauth2"))!.body as string)).split("assertion=")[1].split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
  assertEquals(claims.scope, "https://www.googleapis.com/auth/spreadsheets.readonly", "read-only scope");
});

Deno.test("tab can be chosen by name; crypto header and closed rows only", async () => {
  reset(); expireRows();
  const r = await get("?tab=crypto");
  assertEquals(r.status, 200);
  const text = await r.text();
  assertPublic(text);
  assert(text.includes('"CRA"') && text.includes('"Synthetic crypto"'));
  assert(decodeURIComponent(sheetCalls()[0].url).includes("/values/Crypto!A:AA"));
});

Deno.test("publishable key or a non-session token in Authorization is not a session", async () => {
  reset(); expireRows();
  for (const tok of [ANON, "sb_publishable_abcdef", "Bearer", "a.b", "a.b.c.d"]) {
    const r = await get("?gid=0", { authorization: "Bearer " + tok, apikey: ANON });
    assertEquals(r.headers.get("x-trades-feed-mode"), "public", tok);
    assertPublic(await r.text());
  }
  assertEquals(supabaseCalls().length, 0);
});

Deno.test("member session with access: full mode, every row, never cacheable", async () => {
  reset(); expireRows();
  const r = await get("?gid=0", { authorization: "Bearer " + SESSION, apikey: ANON });
  assertEquals(r.status, 200);
  assertEquals(r.headers.get("x-trades-feed-mode"), "full");
  assertEquals(r.headers.get("cache-control"), "private, no-store");
  assertEquals(r.headers.get("vary"), "Authorization");
  assert((r.headers.get("access-control-expose-headers") || "").toLowerCase().includes("x-trades-feed-mode"));
  const text = await r.text();
  for (const t of ["EQA", "EQOPEN", "EQPART", "EQB"]) assert(text.includes('"' + t + '"'), t);
  assertEquals(supabaseCalls().length, 2, "session lookup + access check");

  // The full answer is not remembered for the next anonymous visitor.
  const anon = await get("?gid=0");
  assertEquals(anon.headers.get("x-trades-feed-mode"), "public");
  assertPublic(await anon.text());
});

Deno.test("session without access: public mode, and that answer is not cacheable either", async () => {
  reset(); expireRows();
  state.access = false;
  const r = await get("?gid=0", { authorization: "Bearer " + SESSION });
  assertEquals(r.headers.get("x-trades-feed-mode"), "public");
  assertEquals(r.headers.get("cache-control"), "private, no-store");
  assertPublic(await r.text());
});

Deno.test("any failure of the access check lowers the mode, never raises it", async () => {
  const cases: Array<[string, () => void]> = [
    ["expired or foreign session", () => { state.user = "401"; }],
    ["auth service unreachable", () => { state.user = "throw"; }],
    ["access check http 500", () => { state.accessStatus = 500; }],
    ["access check http 404", () => { state.accessStatus = 404; }],
    ["access check returns null", () => { state.access = null; }],
    ["access check returns the string 'true'", () => { state.access = "true"; }],
    ["access check returns 1", () => { state.access = 1; }],
    ["access check returns an object", () => { state.access = { access: true }; }],
    ["access check returns [true]", () => { state.access = [true]; }],
  ];
  for (const [name, arrange] of cases) {
    reset(); expireRows(); arrange();
    const r = await get("?gid=1219794768", { authorization: "Bearer " + SESSION });
    assertEquals(r.status, 200, name);
    assertEquals(r.headers.get("x-trades-feed-mode"), "public", name);
    assertEquals(r.headers.get("cache-control"), "private, no-store", name);
    assertPublic(await r.text());
  }
});

Deno.test("rows are cached for 60 s and the Google token is reused", async () => {
  reset(); expireRows();
  await (await get("?gid=0")).text();
  await (await get("?gid=0")).text();
  await (await get("?tab=equities", { authorization: "Bearer " + SESSION })).text();
  assertEquals(sheetCalls().length, 1, "one sheet read inside the 60 s window");
  expireRows();
  await (await get("?gid=0")).text();
  assertEquals(sheetCalls().length, 2, "re-read after the window");
  assertEquals(calls.filter((c) => c.url.includes("oauth2")).length, 0, "token still valid, not requested again");
});

Deno.test("Google failure -> 502 short JSON, nothing upstream is echoed or logged", async () => {
  for (const mode of ["nolabel", "500", "throw"] as const) {
    reset(); expireRows();
    state.sheets = mode;
    // An unknown layout only matters to the public filter; a member gets the tab as is.
    const r = await get("?gid=0", mode === "nolabel" ? {} : { authorization: "Bearer " + SESSION });
    assertEquals(r.status, 502, mode);
    assertEquals(r.headers.get("access-control-allow-origin"), "*");
    assertEquals(r.headers.get("cache-control"), "no-store");
    const body = await r.text();
    assertEquals(JSON.parse(body), { error: "feed_unavailable" });
    const all = body + "\n" + logged.join("\n");
    for (const s of ["UPSTREAM", "EQA", "EQOPEN", GOOGLE_TOKEN, SESSION, "TEST_SHEET", "network down"]) assert(!all.includes(s), mode + ": " + s);
    assertEquals(logged.length, 1, "one short log line");
  }
  // A failed read is not cached: the next request recovers.
  reset();
  const ok = await get("?gid=0");
  assertEquals(ok.status, 200);
  await ok.text();
});

Deno.test("teardown", () => {
  console.error = realError;
  Date.now = realNow;
});
