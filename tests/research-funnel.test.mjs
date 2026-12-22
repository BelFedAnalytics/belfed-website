// research-funnel request handling against an in-memory database.
// Run: node --test tests/research-funnel.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHandler, CONSENT_TEXT, CONSENT_VERSION } from "../supabase/functions/research-funnel/handler.mjs";

function fakeDb(seed = {}, user = null) {
  const tables = { research_funnel_events: [], research_email_optins: [], email_subscribers: [], ...seed };
  let id = 0;
  return {
    tables,
    auth: { getUser: async (t) => (t === "good" && user ? { data: { user } } : { data: {}, error: new Error("bad") }) },
    from(name) {
      const rows = tables[name];
      const filters = [];
      let op = "select", payload, head = false;
      const run = () => {
        if (op === "insert") {
          const row = { id: ++id, created_at: new Date().toISOString(), ...payload };
          rows.push(row);
          return { data: row, error: null };
        }
        const hit = rows.filter((r) => filters.every((f) => f(r)));
        if (op === "update") hit.forEach((r) => Object.assign(r, payload));
        return { data: head ? null : hit, count: hit.length, error: null };
      };
      const q = {
        select(_c, o) { if (o?.head) head = true; return q; },
        insert(p) { op = "insert"; payload = p; return q; },
        update(p) { op = "update"; payload = p; return q; },
        eq(k, v) { filters.push((r) => r[k] === v); return q; },
        gte(k, v) { filters.push((r) => r[k] >= v); return q; },
        order() { return q; },
        limit() { return q; },
        single() { return Promise.resolve(run()); },
        then(ok, fail) { return Promise.resolve(run()).then(ok, fail); },
      };
      return q;
    },
  };
}

const event = { action: "event", event: "card_view", slug: "qa-report", lang: "ru", tab_id: "11111111-1111-4111-8111-111111111111", utm_source: "threads" };
const call = (handle, body, headers = {}) =>
  handle(new Request("https://x.test/research-funnel", { method: "POST", headers: { origin: "https://belfed.ru", ...headers }, body: JSON.stringify(body) }));
const user = { id: "u1", email: "Reader@QA.test", email_confirmed_at: "2026-12-22T00:00:00Z" };

test("events keep only the listed fields and drop anything that looks personal", async () => {
  const db = fakeDb();
  const handle = createHandler(db);
  assert.equal((await call(handle, { ...event, email: "a@b.cd", user_id: "u1", utm_campaign: "a@b.cd" })).status, 200);
  const row = db.tables.research_funnel_events[0];
  assert.equal(row.utm_campaign, null);
  assert.equal(row.utm_source, "threads");
  assert.doesNotMatch(JSON.stringify(row), /@|u1"/);
  for (const bad of [{ event: "purchase" }, { slug: "../x" }, { tab_id: "nope" }, { lang: "de" }]) {
    assert.equal((await call(handle, { ...event, ...bad })).status, 400);
  }
});

test("rate limit, size limit and foreign origin", async () => {
  const handle = createHandler(fakeDb());
  let last;
  for (let i = 0; i < 61; i++) last = await call(handle, event);
  assert.equal(last.status, 429);
  assert.equal((await call(handle, { ...event, pad: "x".repeat(3000) })).status, 413);
  assert.equal((await call(handle, event, { origin: "https://evil.test" })).status, 403);
});

test("consent needs a valid session", async () => {
  const db = fakeDb({}, user);
  const handle = createHandler(db);
  assert.equal((await call(handle, { action: "consent", lang: "ru" })).status, 401);
  assert.equal((await call(handle, { action: "consent", lang: "ru" }, { authorization: "Bearer nope" })).status, 401);
  assert.equal(db.tables.email_subscribers.length, 0);
});

test("consent creates a lead once, with proof, and sends no email", async () => {
  const db = fakeDb({}, user);
  const handle = createHandler(db);
  const auth = { authorization: "Bearer good" };
  const body = { action: "consent", lang: "ru", slug: "qa-report", email: "someone@else.test" };
  assert.equal((await call(handle, body, auth)).status, 200);
  assert.equal((await call(handle, body, auth)).status, 200);
  const [sub] = db.tables.email_subscribers;
  assert.equal(db.tables.email_subscribers.length, 1);
  assert.deepEqual([sub.email, sub.segment, sub.source], ["reader@qa.test", "leads", "site_form"]);
  const [opt] = db.tables.research_email_optins;
  assert.deepEqual([opt.consent_text, opt.consent_version, opt.page], [CONSENT_TEXT.ru, CONSENT_VERSION, "/research/qa-report/"]);
  assert.ok(opt.confirmed_at);
  assert.doesNotMatch(readFileSync(new URL("../supabase/functions/research-funnel/handler.mjs", import.meta.url), "utf8"), /brevo|smtp/i);
});

test("a ticked box lifts an earlier unsubscribe and keeps the segment", async () => {
  const db = fakeDb({ email_subscribers: [{ id: 9, email: "reader@qa.test", segment: "premium", unsubscribed_at: "2026-01-01", notes: "old" }] }, user);
  await call(createHandler(db), { action: "consent", lang: "en" }, { authorization: "Bearer good" });
  const [sub] = db.tables.email_subscribers;
  assert.equal(sub.unsubscribed_at, null);
  assert.equal(sub.segment, "premium");
  assert.match(sub.notes, /^old \| research_signup/);
});

test("stored consent text is the checkbox label", () => {
  const client = readFileSync(new URL("../research-signup.js", import.meta.url), "utf8");
  for (const lang of ["ru", "en"]) assert.ok(client.includes(`marketing: '${CONSENT_TEXT[lang]}'`), lang);
});
