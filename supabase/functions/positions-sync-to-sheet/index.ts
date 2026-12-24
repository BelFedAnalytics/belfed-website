// =========================================================================
// positions-sync-to-sheet  v15
// Reverse sync: Supabase active_positions → Google Sheet
//
// (1) Appends rows for admin-created positions that have no sheet_row_id yet.
// (2) Sets "Members Signal" = "yes" in col T (Equties) / col O (Crypto)
//     for any admin position that has at least one TG message_id
//     in position_events (RU or EN) AND whose Members Signal cell is empty.
// (3) writes partial_stop_1/2/3 (price + %) into columns U..Z when
//     appending admin positions that have PS configured. Without this the
//     next sync-from-sheet poll would NULL-out the PS data in the DB.
// (4) v15 (2026-08-04): ARCHIVE CATCH-NET. Retries Sheet archival for
//     positions that are status='closed' but still have
//     archived_to_sheet_at IS NULL.
//
//     Why: positions-archive is only ever invoked by positions-publish as a
//     fire-and-forget call on event='closed'. If that single HTTP call is
//     lost (network blip, cold-start timeout, non-2xx), nothing retries and
//     the trade stays "Open" in the Sheet forever — even though the DB is
//     closed and the Telegram/email notifications already went out. The
//     public trades table and the member dashboard both read the Sheet CSV,
//     not the DB, so the stale row is user-visible.
//
//     Incident: ETH #343 (short, opened 31.07.2026, stop hit 02.08.2026
//     21:45 UTC, result_rr = -0.31). Bot posted the close message, DB was
//     correct, archived_to_sheet_at stayed NULL for ~2 days and the position
//     still showed as open on the dashboard. Fixed by hand. See WORKLOG.
//
//     Design decisions:
//       - Delegate to positions-archive rather than re-implementing the R
//         math / column layout here. positions-archive v12 owns the
//         "trust DB result_rr" + "column H = initial_stop_price" invariants
//         and is already idempotent (it no-ops when archived_to_sheet_at is
//         set), so a duplicate call is harmless.
//       - Only auto-retry positions whose sheet_row_id resolves to a real
//         row (Equties:N / Crypto:N) — that is positions-archive's UPDATE
//         path, which rewrites the same 5 cells and is safe to repeat. The
//         APPEND path is deliberately excluded: two overlapping cron runs
//         could each append and duplicate the trade row. Closed positions
//         with no usable sheet_row_id are reported in the response as
//         archive_append_candidates for manual handling instead.
//       - Grace period ARCHIVE_GRACE_MIN before retrying, so the normal
//         fire-and-forget path from positions-publish gets first attempt
//         and we don't race it.
//       - Batch capped at ARCHIVE_MAX_PER_RUN to keep runtime bounded
//         (this function already takes ~20-25s per run).
//
// POST /positions-sync-to-sheet
//   ?dry=1           → dry-run, no Sheet writes / DB writes
//   ?skip_archive=1  → skip part 4 (archive catch-net) only
// Headers: x-bot-secret
// =========================================================================
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

const BOT_SHARED_SECRET = Deno.env.get("BOT_SHARED_SECRET")!;
const GOOGLE_SA_JSON    = Deno.env.get("GOOGLE_SERVICE_ACCOUNT_JSON")!;
const SUPABASE_URL      = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const SHEET_ID = "1bBpKZP74HEVrLZJlazz7gY7jbuBj9R5rPBcV2KklwDo";

// v15: archive catch-net tuning.
// Wait this long after closed_at before retrying, so the fire-and-forget
// call from positions-publish gets the first attempt uncontested.
const ARCHIVE_GRACE_MIN = 10;
// Only consider positions closed on/after this instant. Rationale: at v15
// deploy time there were 164 closed positions with archived_to_sheet_at IS
// NULL, and that flag turned out NOT to be a reliable staleness signal:
//   - 149 of them are legacy source='sheet' imports with result_rr IS NULL.
//     Their Sheet rows are already correct and hand-curated; letting
//     positions-archive take its fallback branch would recompute R from
//     scratch and overwrite them (e.g. PLTR #9 has entry=stop=exit, so the
//     fallback yields risk=0 → J would be clobbered with 0).
//   - 15 have result_rr set but were closed May-Jul 2026 and had their Sheet
//     rows written by other paths (positions-admin-action writes D/F/H/I/J
//     directly, manual edits) which never stamped archived_to_sheet_at.
// So the catch-net deliberately only owns misses from its own deploy day
// forward. Draining the historical backlog is an explicit, reviewed action:
// call with ?since=YYYY-MM-DD (preferably together with ?dry=1 first).
const ARCHIVE_MIN_CLOSED_AT = "2026-08-04T00:00:00Z";
// Hard cap per invocation to keep total runtime bounded. This function
// already runs ~20-25s (part 2 does one Sheet read per admin position), and
// each archive invocation costs another OAuth + batchUpdate round-trip.
// 5 per run at a 5-minute cron is still 60/hour — far more than a catch-net
// ever needs.
const ARCHIVE_MAX_PER_RUN = 5;

// Column letter for Members Signal per tab
const MEMBERS_SIGNAL_COL: Record<string, string> = {
  "Equties": "T", // Equties header row 3; data 4+
  "Crypto":  "O", // Crypto header row 1; data 2+
};

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, x-bot-secret",
};

function json(p: unknown, s = 200) {
  return new Response(JSON.stringify(p), {
    status: s,
    headers: { ...CORS, "Content-Type": "application/json" },
  });
}

// ── Google Auth ───────────────────────────────────────────────────

function b64url(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function getAccessToken(sa: { client_email: string; private_key: string }) {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: "RS256", typ: "JWT" };
  const claims = {
    iss: sa.client_email,
    scope: "https://www.googleapis.com/auth/spreadsheets",
    aud: "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600,
  };
  const headerB64 = b64url(new TextEncoder().encode(JSON.stringify(header)));
  const claimsB64 = b64url(new TextEncoder().encode(JSON.stringify(claims)));
  const signingInput = `${headerB64}.${claimsB64}`;
  const pemBody = sa.private_key
    .replace(/-----BEGIN PRIVATE KEY-----/, "")
    .replace(/-----END PRIVATE KEY-----/, "")
    .replace(/\s+/g, "");
  const keyBytes = Uint8Array.from(atob(pemBody), (c) => c.charCodeAt(0));
  const cryptoKey = await crypto.subtle.importKey(
    "pkcs8",
    keyBytes.buffer,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    cryptoKey,
    new TextEncoder().encode(signingInput),
  );
  const jwt = `${signingInput}.${b64url(sig)}`;
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: jwt,
    }),
  });
  if (!res.ok) throw new Error(`oauth ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data = await res.json();
  return data.access_token as string;
}

// ── Helpers ──────────────────────────────────────────────────────────────────

function fmtNum(n: number | string | null): number | string {
  if (n === null || n === undefined) return "";
  const num = typeof n === "number" ? n : parseFloat(n);
  if (!Number.isFinite(num)) return "";
  return Math.round(num * 1_000_000) / 1_000_000;
}

function fmtDate(d: string | null): string {
  if (!d) return "";
  const datePart = d.slice(0, 10);
  const m = datePart.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return "";
  return `${m[3]}.${m[2]}.${m[1]}`;
}

function statusText(s: string): string {
  if (s === "open") return "Open";
  if (s === "closed") return "Closed";
  if (s === "partially_closed") return "Partially closed";
  return s;
}

function dirText(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// ── Find next free row in main data table ────────────────────────────────────

async function findInsertRow(token: string, tab: string): Promise<number> {
  const range = encodeURIComponent(`${tab}!B1:B2000`);
  const res = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${SHEET_ID}/values/${range}`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  if (!res.ok) throw new Error(`findInsertRow ${tab} ${res.status}`);
  const data = await res.json();
  const values = (data.values ?? []) as string[][];
  let lastTickerRow = 0;
  for (let i = 3; i < values.length; i++) {
    const v = values[i] && values[i][0] ? values[i][0].trim() : "";
    if (v && v !== "Ticker" && /^[A-Z0-9.\-]{1,10}$/.test(v)) {
      lastTickerRow = i + 1;
    }
  }
  if (lastTickerRow === 0) return 4;
  return lastTickerRow + 1;
}

async function insertRowAndWrite(
  token: string,
  sheetId: number,
  tab: string,
  rowNum: number,
  row: (string | number)[],
  partialStopsRow: (string | number)[] | null,
): Promise<void> {
  const batchUrl = `https://sheets.googleapis.com/v4/spreadsheets/${SHEET_ID}:batchUpdate`;
  const insertReq = {
    requests: [
      {
        insertDimension: {
          range: {
            sheetId: sheetId,
            dimension: "ROWS",
            startIndex: rowNum - 1,
            endIndex: rowNum,
          },
          inheritFromBefore: false,
        },
      },
    ],
  };
  const insertRes = await fetch(batchUrl, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(insertReq),
  });
  if (!insertRes.ok) {
    throw new Error(`insertDimension ${tab} ${insertRes.status}: ${(await insertRes.text()).slice(0, 300)}`);
  }

  const writeRange = encodeURIComponent(`${tab}!A${rowNum}:N${rowNum}`);
  const writeUrl =
    `https://sheets.googleapis.com/v4/spreadsheets/${SHEET_ID}/values/${writeRange}` +
    `?valueInputOption=USER_ENTERED`;
  const writeRes = await fetch(writeUrl, {
    method: "PUT",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ values: [row] }),
  });
  if (!writeRes.ok) {
    throw new Error(`update ${tab} ${writeRes.status}: ${(await writeRes.text()).slice(0, 300)}`);
  }

  // v7: partial stops in columns U..Z (length 6). Only write when any value
  // is non-empty, otherwise leave the cells untouched.
  if (partialStopsRow && partialStopsRow.some(v => v !== "" && v !== null && v !== undefined)) {
    const psRange = encodeURIComponent(`${tab}!U${rowNum}:Z${rowNum}`);
    const psUrl =
      `https://sheets.googleapis.com/v4/spreadsheets/${SHEET_ID}/values/${psRange}` +
      `?valueInputOption=USER_ENTERED`;
    const psRes = await fetch(psUrl, {
      method: "PUT",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ values: [partialStopsRow] }),
    });
    if (!psRes.ok) {
      throw new Error(`update PS ${tab} ${psRes.status}: ${(await psRes.text()).slice(0, 300)}`);
    }
  }
}

// ── Members Signal helpers ──────────────────────────────────────────────────

// Reads the whole Members Signal column in one request. Reading it cell by
// cell cost one Google request per admin position on every run (127 on
// 2026-12-23) and used up the per-minute read quota that this service account
// shares with trades-feed and the other sheet functions (HTTP 429).
// Index i of the result is sheet row i + 1; rows past the end are empty.
async function readColumn(token: string, tab: string, col: string): Promise<string[]> {
  const range = encodeURIComponent(`${tab}!${col}1:${col}`);
  const res = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${SHEET_ID}/values/${range}`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  if (!res.ok) {
    await res.body?.cancel();
    throw new Error(`readColumn ${tab}!${col} ${res.status}`);
  }
  const data = await res.json();
  const values = (data.values ?? []) as unknown[][];
  return values.map((r) => ((r && r[0]) ?? "").toString().trim());
}

async function readCell(token: string, tab: string, col: string, rowNum: number): Promise<string> {
  const range = encodeURIComponent(`${tab}!${col}${rowNum}`);
  const res = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${SHEET_ID}/values/${range}`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  if (!res.ok) throw new Error(`readCell ${tab}!${col}${rowNum} ${res.status}`);
  const data = await res.json();
  const v = data.values && data.values[0] && data.values[0][0];
  return (v ?? "").toString().trim();
}

async function writeCell(token: string, tab: string, col: string, rowNum: number, value: string): Promise<void> {
  const range = encodeURIComponent(`${tab}!${col}${rowNum}`);
  const url =
    `https://sheets.googleapis.com/v4/spreadsheets/${SHEET_ID}/values/${range}` +
    `?valueInputOption=USER_ENTERED`;
  const res = await fetch(url, {
    method: "PUT",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ values: [[value]] }),
  });
  if (!res.ok) {
    throw new Error(`writeCell ${tab}!${col}${rowNum} ${res.status}: ${(await res.text()).slice(0, 300)}`);
  }
}

function parseSheetRowId(s: string | null): { tab: string; rowNum: number } | null {
  if (!s) return null;
  const m = s.match(/^(Equties|Crypto):(\d+)$/);
  if (!m) return null;
  return { tab: m[1], rowNum: parseInt(m[2], 10) };
}

// Tab → numeric sheetId mapping
const SHEET_ID_MAP: Record<string, number> = {
  "Equties": 0,
  "Crypto": 1219794768,
};

// ── v15: archive catch-net ─────────────────────────────────────────

/** Invoke positions-archive for one position id. Returns the parsed JSON
 *  body plus HTTP status so the caller can log precisely what happened.
 *  positions-archive is idempotent: if archived_to_sheet_at is already set
 *  it answers 200 { already_archived: true } without touching the Sheet. */
async function invokeArchive(positionId: number): Promise<{
  status: number;
  body: Record<string, unknown> | string;
}> {
  const res = await fetch(`${SUPABASE_URL}/functions/v1/positions-archive`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-bot-secret": BOT_SHARED_SECRET,
      // Edge functions sit behind the API gateway, which wants an apikey too.
      "Authorization": `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
      "apikey": SUPABASE_SERVICE_ROLE_KEY,
    },
    body: JSON.stringify({ position_id: positionId }),
  });

  const text = await res.text();
  let body: Record<string, unknown> | string;
  try {
    body = JSON.parse(text);
  } catch {
    body = text.slice(0, 300);
  }
  return { status: res.status, body };
}

// ── Main handler ────────────────────────────────────────────────────

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });

  const secret = req.headers.get("x-bot-secret");
  if (!BOT_SHARED_SECRET || secret !== BOT_SHARED_SECRET) {
    return json({ error: "unauthorized" }, 401);
  }

  const url = new URL(req.url);
  const dryRun = url.searchParams.get("dry") === "1";
  const skipArchive = url.searchParams.get("skip_archive") === "1";

  let sa: { client_email: string; private_key: string };
  try {
    sa = JSON.parse(GOOGLE_SA_JSON);
  } catch {
    return json({ error: "invalid_sa_json" }, 500);
  }

  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

  // ── Part 1: Append admin positions with no sheet_row_id ─────────────────
  const { data: positions, error } = await supabase
    .from("active_positions")
    .select("id, asset_class, ticker, direction, entry_price, stop_price, exit_price, opened_at, closed_at, status, comment_ru, sheet_row_id, source, tradingview_url, partial_stop_1_price, partial_stop_1_pct, partial_stop_2_price, partial_stop_2_pct, partial_stop_3_price, partial_stop_3_pct")
    .eq("source", "admin")
    .is("sheet_row_id", null)
    .order("opened_at", { ascending: true });

  if (error) {
    return json({ error: "db_query_failed", details: error.message }, 500);
  }

  let token: string;
  try {
    token = await getAccessToken(sa);
  } catch (e) {
    return json({ error: "google_auth_failed", details: String(e) }, 502);
  }

  const appendResults: object[] = [];
  const errors: string[] = [];
  let appended = 0;

  for (const p of (positions ?? [])) {
    try {
      const tab = p.asset_class === "crypto" ? "Crypto" : "Equties";

      const row: (string | number)[] = [
        "",
        p.ticker as string,
        dirText(p.direction as string),
        statusText(p.status as string),
        fmtDate(p.opened_at as string),
        fmtDate(p.closed_at as string | null),
        fmtNum(p.entry_price as number | null),
        fmtNum(p.stop_price as number | null),
        fmtNum(p.exit_price as number | null),
        "",
        (p.tradingview_url as string | null) ?? "",
        "",
        "",
        (p.comment_ru as string | null) ?? "",
      ];

      // v7: partial-stops row (U..Z) — Price1, Pct1, Price2, Pct2, Price3, Pct3.
      // Only written when there is at least one PS pair set on the DB record.
      const psRow: (string | number)[] = [
        fmtNum(p.partial_stop_1_price as number | null),
        fmtNum(p.partial_stop_1_pct   as number | null),
        fmtNum(p.partial_stop_2_price as number | null),
        fmtNum(p.partial_stop_2_pct   as number | null),
        fmtNum(p.partial_stop_3_price as number | null),
        fmtNum(p.partial_stop_3_pct   as number | null),
      ];
      const hasAnyPS = psRow.some(v => v !== "" && v !== null && v !== undefined);
      const partialStopsRow = hasAnyPS ? psRow : null;

      appendResults.push({ id: p.id, ticker: p.ticker, tab, row, partial_stops: partialStopsRow });

      if (!dryRun) {
        const sheetId = SHEET_ID_MAP[tab];
        if (sheetId === undefined) throw new Error(`unknown tab ${tab}`);

        const claimToken = `pending:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`;
        const { data: claimed, error: claimErr } = await supabase
          .from("active_positions")
          .update({ sheet_row_id: claimToken })
          .eq("id", p.id as string)
          .is("sheet_row_id", null)
          .select("id");
        if (claimErr) { errors.push(`${p.ticker}: claim failed: ${claimErr.message}`); continue; }
        if (!claimed || claimed.length === 0) {
          appendResults[appendResults.length - 1] = { ...appendResults[appendResults.length - 1], skipped: "already_claimed" };
          continue;
        }

        let insertRow: number;
        try {
          insertRow = await findInsertRow(token, tab);
          await insertRowAndWrite(token, sheetId, tab, insertRow, row, partialStopsRow);
        } catch (writeErr) {
          await supabase
            .from("active_positions")
            .update({ sheet_row_id: null })
            .eq("id", p.id as string)
            .eq("sheet_row_id", claimToken);
          throw writeErr;
        }

        const sheetRowId = `${tab}:${insertRow}`;
        const { error: updateErr } = await supabase
          .from("active_positions")
          .update({ sheet_row_id: sheetRowId })
          .eq("id", p.id as string);
        if (updateErr) {
          errors.push(`${p.ticker}: inserted at ${sheetRowId} but DB update failed: ${updateErr.message}`);
          continue;
        }
      }
      appended++;
    } catch (e) {
      errors.push(`${p.ticker} (id=${p.id}): ${String(e)}`);
    }
  }

  // ── Part 2: Backfill Members Signal = "yes" for admin positions with TG msgs ─
  // For every admin position with a real sheet_row_id, check if it has any
  // position_events with message_id_ru or message_id_en. If yes, and the
  // Members Signal cell is empty, set it to "yes".
  const memberResults: object[] = [];
  let memberCellsSet = 0;
  let memberCellsSkipped = 0;

  // Query: admin positions with sheet_row_id + their TG msg count
  const { data: adminPositions, error: adminErr } = await supabase
    .from("active_positions")
    .select("id, ticker, asset_class, sheet_row_id")
    .eq("source", "admin")
    .not("sheet_row_id", "is", null);

  if (adminErr) {
    return json({ error: "admin_positions_query_failed", details: adminErr.message }, 500);
  }

  // One read per tab and run, made on first use. A failed read is remembered
  // too: its tab is skipped for this run and nothing is written blindly.
  const signalColumns = new Map<string, Promise<string[]>>();
  const signalColumn = (tab: string, col: string): Promise<string[]> => {
    let p = signalColumns.get(tab);
    if (!p) {
      p = readColumn(token, tab, col);
      signalColumns.set(tab, p);
    }
    return p;
  };

  for (const ap of (adminPositions ?? [])) {
    const parsed = parseSheetRowId(ap.sheet_row_id as string);
    if (!parsed) continue; // skip "pending:..." claim tokens etc.

    // Check if this position has any TG message in position_events
    const { count, error: evErr } = await supabase
      .from("position_events")
      .select("id", { count: "exact", head: true })
      .eq("position_id", ap.id as string)
      .or("message_id_ru.not.is.null,message_id_en.not.is.null");

    if (evErr) {
      errors.push(`${ap.ticker} (id=${ap.id}): events query failed: ${evErr.message}`);
      continue;
    }

    if (!count || count === 0) continue; // no TG msgs → leave as is

    const col = MEMBERS_SIGNAL_COL[parsed.tab];
    if (!col) continue;

    try {
      // The snapshot only spares reads of cells that are already filled. A cell
      // that looked empty is read again right before the write, because someone
      // may have filled it since. If that read fails, nothing is written.
      const current = (await signalColumn(parsed.tab, col))[parsed.rowNum - 1] ||
        await readCell(token, parsed.tab, col, parsed.rowNum);
      if (current && current.length > 0) {
        memberCellsSkipped++;
        memberResults.push({ id: ap.id, ticker: ap.ticker, cell: `${parsed.tab}!${col}${parsed.rowNum}`, skipped: "already_set", current });
        continue;
      }

      if (!dryRun) {
        await writeCell(token, parsed.tab, col, parsed.rowNum, "yes");
      }
      memberCellsSet++;
      memberResults.push({ id: ap.id, ticker: ap.ticker, cell: `${parsed.tab}!${col}${parsed.rowNum}`, set: "yes" });
    } catch (e) {
      errors.push(`${ap.ticker} (id=${ap.id}) ${parsed.tab}!${col}${parsed.rowNum}: ${String(e)}`);
    }
  }

  // ── Part 4 (v15): archive catch-net ─────────────────────────────────
  // Find positions closed in the DB whose Sheet row was never updated, and
  // re-drive them through positions-archive. See header comment for the
  // reasoning behind the update-path-only restriction and grace period.
  const archiveResults: object[] = [];
  const archiveAppendCandidates: object[] = [];
  let archiveRetried = 0;
  let archiveSucceeded = 0;
  let archiveStale = 0;
  let archiveMinClosedAt = ARCHIVE_MIN_CLOSED_AT;

  if (!skipArchive) {
    const graceCutoff = new Date(Date.now() - ARCHIVE_GRACE_MIN * 60_000).toISOString();

    // ?since=YYYY-MM-DD (or full ISO) deliberately widens the window to drain
    // the pre-v15 backlog after a reviewed dry run. Defaults to the deploy-day
    // floor so a normal cron run never touches historical rows.
    const sinceParam = url.searchParams.get("since");
    let minClosedAt = ARCHIVE_MIN_CLOSED_AT;
    if (sinceParam) {
      const parsed = new Date(sinceParam);
      if (Number.isNaN(parsed.getTime())) {
        return json({ error: "invalid_since", details: `could not parse "${sinceParam}"` }, 400);
      }
      minClosedAt = parsed.toISOString();
    }
    archiveMinClosedAt = minClosedAt;

    const { data: staleClosed, error: staleErr } = await supabase
      .from("active_positions")
      .select("id, ticker, asset_class, status, sheet_row_id, closed_at, result_rr, archived_to_sheet_at")
      .eq("status", "closed")
      .is("archived_to_sheet_at", null)
      .not("closed_at", "is", null)
      .lt("closed_at", graceCutoff)
      // Hard guard: only propagate an R the pipeline actually computed.
      // result_rr IS NULL means positions-archive would hit its fallback and
      // invent a value — never acceptable on top of a curated Sheet row.
      .not("result_rr", "is", null)
      .gte("closed_at", minClosedAt)
      .order("closed_at", { ascending: true })
      .limit(ARCHIVE_MAX_PER_RUN * 4); // headroom: some rows filter out below

    if (staleErr) {
      errors.push(`archive catch-net query failed: ${staleErr.message}`);
    } else {
      archiveStale = staleClosed?.length ?? 0;

      for (const sp of (staleClosed ?? [])) {
        if (archiveRetried >= ARCHIVE_MAX_PER_RUN) break;

        const tab = sp.asset_class === "crypto" ? "Crypto" : "Equties";
        const parsed = parseSheetRowId(sp.sheet_row_id as string | null);

        // Guard: only the UPDATE path is safe to retry automatically.
        // No sheet_row_id, a "pending:..." claim token, or a tab mismatch all
        // mean positions-archive would take the APPEND branch — which two
        // overlapping cron runs could double-append. Surface instead of act.
        if (!parsed || parsed.tab !== tab) {
          archiveAppendCandidates.push({
            id: sp.id,
            ticker: sp.ticker,
            closed_at: sp.closed_at,
            sheet_row_id: sp.sheet_row_id,
            expected_tab: tab,
            reason: !parsed ? "no_resolvable_sheet_row_id" : "tab_mismatch",
            note: "would use append path; needs manual review",
          });
          continue;
        }

        const target = `${parsed.tab}!${parsed.rowNum}`;

        if (dryRun) {
          archiveResults.push({
            id: sp.id,
            ticker: sp.ticker,
            closed_at: sp.closed_at,
            result_rr: sp.result_rr,
            target,
            would_invoke: "positions-archive",
          });
          archiveRetried++;
          continue;
        }

        try {
          const { status, body } = await invokeArchive(Number(sp.id));
          archiveRetried++;

          const bodyObj = typeof body === "object" && body !== null ? body as Record<string, unknown> : {};
          const ok = status === 200 && bodyObj.ok === true;
          if (ok) {
            archiveSucceeded++;
          } else {
            errors.push(`archive retry ${sp.ticker} (id=${sp.id}) → HTTP ${status}: ${JSON.stringify(body).slice(0, 200)}`);
          }

          archiveResults.push({
            id: sp.id,
            ticker: sp.ticker,
            closed_at: sp.closed_at,
            result_rr: sp.result_rr,
            target,
            http_status: status,
            archived: ok,
            already_archived: bodyObj.already_archived === true,
            response: body,
          });
        } catch (e) {
          archiveRetried++;
          errors.push(`archive retry ${sp.ticker} (id=${sp.id}): ${String(e)}`);
          archiveResults.push({
            id: sp.id,
            ticker: sp.ticker,
            target,
            archived: false,
            error: String(e),
          });
        }
      }
    }
  }

  return json({
    ok: true,
    dry_run: dryRun,
    appended_candidates: positions?.length ?? 0,
    appended,
    members_signal: {
      checked: adminPositions?.length ?? 0,
      set: memberCellsSet,
      already_set_skipped: memberCellsSkipped,
    },
    archive_catch_net: skipArchive ? { skipped: true } : {
      grace_minutes: ARCHIVE_GRACE_MIN,
      max_per_run: ARCHIVE_MAX_PER_RUN,
      min_closed_at: archiveMinClosedAt,
      requires_result_rr: true,
      stale_closed_found: archiveStale,
      retried: archiveRetried,
      archived_ok: archiveSucceeded,
      append_candidates_skipped: archiveAppendCandidates.length,
    },
    errors: errors.length > 0 ? errors : undefined,
    append_results: appendResults,
    member_results: memberResults,
    archive_results: archiveResults,
    archive_append_candidates: archiveAppendCandidates.length > 0 ? archiveAppendCandidates : undefined,
  });
});
