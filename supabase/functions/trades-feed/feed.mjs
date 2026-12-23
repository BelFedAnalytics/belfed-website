// trades-feed: pure helpers (no network, no Deno APIs) so the access filter and
// the CSV writer can be tested offline. Used by ./index.ts.
//
// The trade ledger has 27 columns (A..AA). Column D (index 3) is the status.
// The tab starts with a few header rows; the last of them is the label row
// ("Number | Ticker | Direction | Status | ..."). Everything after it is either
// a trade row or a service row (totals, test rows, blanks).

export const COLS = 27;
export const STATUS_COL = 3;
export const TICKER_COL = 1;
export const DIRECTION_COL = 2;
// The label row is expected within the first rows of the tab. If it is not
// found there, the layout is unknown and the public filter refuses to guess.
export const HEADER_SCAN_ROWS = 10;
// What the public mode does with a row it must not show:
//   "drop"  - the row is removed (nothing about hidden rows is observable);
//   "blank" - the row is replaced by an empty row, so row i of the feed stays
//             sheet row i+1 (reveals only how many rows are hidden and where).
// Single switch: change this constant to move between the two behaviours.
export const PUBLIC_HIDDEN_ROWS = "drop";

export const TABS = Object.freeze({
  equities: Object.freeze({ key: "equities", gid: "0", title: "Equties" }),
  crypto: Object.freeze({ key: "crypto", gid: "1219794768", title: "Crypto" }),
});

export class FeedLayoutError extends Error {
  constructor(message) {
    super(message);
    this.name = "FeedLayoutError";
  }
}

/**
 * Resolve the requested tab from ?gid= and/or ?tab=.
 * Returns null for a missing, unknown, repeated or contradictory selection
 * (-> HTTP 400).
 * @param {URLSearchParams} params
 */
export function resolveTab(params) {
  // A repeated parameter is ambiguous (?gid=0&gid=1219794768): reject it
  // instead of silently taking the first value.
  if (params.getAll("gid").length > 1 || params.getAll("tab").length > 1) return null;
  const gid = params.get("gid");
  const tab = params.get("tab");
  if (gid === null && tab === null) return null;
  let byGid = null;
  let byTab = null;
  if (gid !== null) {
    byGid = Object.values(TABS).find((t) => t.gid === gid) || null;
    if (!byGid) return null;
  }
  if (tab !== null) {
    byTab = Object.prototype.hasOwnProperty.call(TABS, tab) ? TABS[tab] : null;
    if (!byTab) return null;
  }
  if (byGid && byTab && byGid !== byTab) return null;
  return byGid || byTab;
}

/**
 * Sheets API omits trailing empty cells and returns [] for empty rows.
 * Normalise every row to exactly COLS string cells.
 * @param {unknown} values
 * @returns {string[][]}
 */
export function padRows(values) {
  if (!Array.isArray(values)) return [];
  return values.map((row) => {
    const src = Array.isArray(row) ? row : [];
    const out = new Array(COLS);
    for (let i = 0; i < COLS; i++) {
      const v = src[i];
      out[i] = v === null || v === undefined ? "" : String(v);
    }
    return out;
  });
}

function norm(v) {
  return String(v === null || v === undefined ? "" : v).trim().toLowerCase();
}

/**
 * Index of the first row after the header block (label row index + 1),
 * or -1 when the label row is not found near the top of the tab.
 * @param {string[][]} rows
 */
export function headerEnd(rows) {
  const limit = Math.min(rows.length, HEADER_SCAN_ROWS);
  for (let i = 0; i < limit; i++) {
    const r = rows[i] || [];
    if (norm(r[TICKER_COL]) === "ticker" && norm(r[STATUS_COL]) === "status") return i + 1;
  }
  return -1;
}

/** The only status that may leave the function without member access. */
export function isPublicStatus(status) {
  return norm(status) === "closed";
}

/**
 * Apply the access mode to padded rows.
 *
 * mode "full": every row, untouched.
 * anything else (deny by default): header rows + rows whose status is exactly
 * "closed" (after trim/lowercase). Open, partially closed, merged, unknown and
 * empty statuses, and service rows after the header, are dropped.
 *
 * Rows above the label row are passed through only when their ticker,
 * direction and status cells (columns B, C, D) are all empty; otherwise the
 * row is replaced by an empty one, so a trade row typed above the label row
 * can never leak as "header", whatever its status cell says.
 *
 * @param {string[][]} rows padded rows (see padRows)
 * @param {string} mode
 * @param {"drop"|"blank"} [hidden] see PUBLIC_HIDDEN_ROWS
 * @returns {string[][]}
 */
export function filterRows(rows, mode, hidden = PUBLIC_HIDDEN_ROWS) {
  if (mode === "full") return rows;
  const end = headerEnd(rows);
  if (end < 0) throw new FeedLayoutError("label row not found");
  const blank = () => new Array(COLS).fill("");
  const out = [];
  const labelRow = end - 1;
  for (let i = 0; i < labelRow; i++) {
    const r = rows[i];
    const empty = norm(r[TICKER_COL]) === "" && norm(r[DIRECTION_COL]) === "" && norm(r[STATUS_COL]) === "";
    out.push(empty ? r : blank());
  }
  out.push(rows[labelRow]);
  for (let i = end; i < rows.length; i++) {
    if (isPublicStatus(rows[i][STATUS_COL])) out.push(rows[i]);
    else if (hidden === "blank") out.push(blank());
  }
  if (hidden === "blank") {
    // Trailing blanks would reveal a freshly opened position at the bottom.
    while (out.length > end && out[out.length - 1].every((c) => c === "")) out.pop();
  }
  return out;
}

/**
 * CSV in the same dialect as the sheet export the pages used to read:
 * every field quoted, embedded quotes doubled, rows joined by "\n", no
 * trailing newline. Newlines inside a cell stay inside the quotes.
 * @param {string[][]} rows
 */
export function toCsv(rows) {
  return rows
    .map((r) => r.map((c) => '"' + String(c === null || c === undefined ? "" : c).replace(/"/g, '""') + '"').join(","))
    .join("\n");
}
