// trades-feed and the spreadsheet id.
//   - TRADES_SHEET_ID not set (or empty): the built-in id is used;
//   - TRADES_SHEET_ID set but malformed: 502, and no outbound request at all,
//     with or without a session token in the request.
// (A well-formed override is exercised by tests/trades-feed-http.test.ts.)
// Stubs and synthetic rows only. Run:
//   deno test --no-config --allow-env --allow-net --allow-read tests/trades-feed-config.test.ts
// (--allow-read: the function is loaded once per scenario, and the built-in id
// is read from its source so that it is not repeated here.)
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";

Deno.env.set("SUPABASE_URL", "https://test.supabase.co");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "test-service-role");
Deno.env.set("SUPABASE_ANON_KEY", "anon.public.key");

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

const SOURCE = await Deno.readTextFile(new URL("../supabase/functions/trades-feed/index.ts", import.meta.url));
const BUILT_IN = (SOURCE.match(/const DEFAULT_SHEET_ID = "([A-Za-z0-9_-]{30,})";/) || [])[1];
assert(BUILT_IN, "index.ts declares DEFAULT_SHEET_ID");

const labels = ["Number", "Ticker", "Direction", "Status", "Entry Date", "Exit Date"];
const VALUES = [["Synthetic"], [], labels, ["1", "CFGA", "Long", "Closed", "01.02.2026", "05.02.2026"], ["2", "CFGOPEN", "Long", "Open", "02.02.2026", ""]];

const realFetch = globalThis.fetch;
const realError = console.error;
let urls: string[] = [];
const logged: string[] = [];
const reply = (body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } }));
globalThis.fetch = ((input: Request | URL | string) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  urls.push(url);
  if (url === "https://oauth2.googleapis.com/token") return reply({ access_token: "ya29.TEST", expires_in: 3600 });
  if (url.startsWith("https://sheets.googleapis.com/v4/spreadsheets/")) return reply({ values: VALUES });
  return Promise.reject(new Error("Unexpected HTTP " + url));
}) as typeof fetch;
console.error = (...a: unknown[]) => { logged.push(a.map(String).join(" ")); };

// The id is fixed when the module loads, so each scenario loads its own copy.
const originalServe = Deno.serve;
async function load(tag: string, sheetId: string | null): Promise<(req: Request) => Promise<Response>> {
  if (sheetId === null) Deno.env.delete("TRADES_SHEET_ID"); else Deno.env.set("TRADES_SHEET_ID", sheetId);
  let handler!: (req: Request) => Promise<Response>;
  (Deno as any).serve = (h: any) => { handler = h; return {}; };
  await import("../supabase/functions/trades-feed/index.ts?case=" + tag);
  (Deno as any).serve = originalServe;
  return handler;
}
const get = (h: (req: Request) => Promise<Response>, qs: string) => h(new Request("https://test.supabase.co/functions/v1/trades-feed" + qs));
const sheetIds = () => urls.filter((u) => u.startsWith("https://sheets.googleapis.com/")).map((u) => new URL(u).pathname.split("/")[3]);

for (const [tag, value] of [["unset", null], ["empty", ""], ["blank", "   "]] as Array<[string, string | null]>) {
  Deno.test(`TRADES_SHEET_ID ${tag}: the built-in id is used`, async () => {
    urls = []; logged.length = 0;
    const h = await load(tag, value);
    const res = await get(h, "?gid=0");
    assertEquals(res.status, 200);
    assertEquals(res.headers.get("x-trades-feed-mode"), "public");
    const text = await res.text();
    assert(text.includes("CFGA") && !text.includes("CFGOPEN"));
    const ids = sheetIds();
    assertEquals(ids.length, 1);
    assertEquals(ids[0], BUILT_IN, "the request names the built-in spreadsheet id");
    assertEquals(logged.length, 0);
  });
}

for (const [tag, value] of [["space", "bad id"], ["slash", "abcdefghij/../../other"], ["short", "abc"], ["query", "abcdefghijkl?x=1"]]) {
  Deno.test(`TRADES_SHEET_ID malformed (${tag}): 502 short JSON, nothing is requested`, async () => {
    urls = []; logged.length = 0;
    const h = await load("bad-" + tag, value);
    for (const qs of ["?gid=0", "?tab=crypto"]) {
      const res = await get(h, qs);
      assertEquals(res.status, 502);
      assertEquals(await res.json(), { error: "feed_unavailable" });
      assertEquals(res.headers.get("access-control-allow-origin"), "*");
    }
    // The same with a session token: the setting is checked before the session,
    // so neither the session lookup nor the access check is made.
    for (const qs of ["?gid=0", "?tab=crypto"]) {
      const res = await h(new Request("https://test.supabase.co/functions/v1/trades-feed" + qs, {
        headers: { Authorization: "Bearer member.session.token", apikey: "anon.public.key" },
      }));
      assertEquals(res.status, 502);
      assertEquals(await res.json(), { error: "feed_unavailable" });
    }
    assertEquals(urls.length, 0);
    assertEquals(logged.length, 4);
    for (const l of logged) {
      assert(/unavailable \(sheet id malformed\)$/.test(l));
      assert(!l.includes(value), "the rejected value is not logged");
    }
  });
}

Deno.test("teardown", () => {
  globalThis.fetch = realFetch;
  console.error = realError;
  Deno.env.delete("TRADES_SHEET_ID");
});
