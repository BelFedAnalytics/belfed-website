#!/usr/bin/env python3
"""Build scripts read the ledger through trades-feed and publish closed trades only.

Offline and synthetic: no request leaves the machine, no real ledger row is used.
"""
import csv
import io
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
sys.path.insert(0, os.path.join(REPO, "scripts"))

import build_landing_chart as L     # noqa: E402
import refresh_review_cards as R    # noqa: E402

FEED = "https://obujqvqqmyfcfflhqvud.supabase.co/functions/v1/trades-feed"

LABELS = ["Number", "Ticker", "Direction", "Status", "Entry Date", "Exit Date",
          "Entry", "Risk", "Exit", "Result", "TVlink"]


def _row(n, ticker, status, result="1,5", exit_date="05.02.2026"):
    return [str(n), ticker, "Long", status, "01.02.2026", exit_date, "100", "95", "110", result, ""]


def _feed_csv(rows):
    """Rows -> CSV in the feed dialect (every field quoted, 27 columns)."""
    out = io.StringIO()
    w = csv.writer(out, quoting=csv.QUOTE_ALL, lineterminator="\n")
    for r in rows:
        w.writerow(list(r) + [""] * (27 - len(r)))
    return out.getvalue().rstrip("\n")


def test_landing_builder_reads_the_feed(monkeypatch):
    seen = []
    monkeypatch.setattr(L, "_http_get", lambda url, timeout=30: seen.append(url) or _feed_csv(
        [["Synthetic"], [], LABELS, _row(1, "AAA", "Closed")]))
    rows = L.fetch_sheet(L.GID_CRYPTO)
    assert seen == [FEED + "?gid=1219794768"]
    assert L.find_header_row(rows) == 2
    assert len(L.sheet_trades(rows)) == 1
    assert L.FEED_URL.format(gid=L.GID_EQUITIES) == FEED + "?gid=0"


def test_review_refresh_reads_the_feed_without_credentials():
    seen = []

    def opener(url, headers):
        seen.append((url, dict(headers)))
        return ""

    R.fetch_csv("0", opener=opener)
    R.fetch_csv("1219794768", opener=opener)
    assert seen == [(FEED + "?gid=0", {}), (FEED + "?gid=1219794768", {})]


def test_fallback_table_writes_closed_trades_only():
    rows = [["Synthetic"], [], LABELS,
            _row(1, "AAA", "Closed"),
            _row(2, "OPENED", "Open", result="", exit_date=""),
            _row(3, "PART", "Partially closed"),
            _row(4, "MERGED", "Merged"),
            _row(5, "BBB", "  cLoSeD "),
            _row(6, "ODD", "Some new status"),
            _row(7, "NOSTATUS", "")]
    table = L.sheet_public_table(rows)
    assert table[0] == L.FALLBACK_HEADER
    assert [r[1] for r in table[1:]] == ["AAA", "BBB"]
    assert all(r[3].strip().lower() == "closed" for r in table[1:])


def test_scripts_hold_no_direct_sheet_address():
    for name in ("build_landing_chart.py", "refresh_review_cards.py"):
        with open(os.path.join(REPO, "scripts", name), encoding="utf-8") as fh:
            src = fh.read()
        # Needles are split so this guard does not match itself in repo scans.
        assert "docs.google" + ".com" not in src, name
        assert "gv" + "iz" not in src, name
        assert "SHEET_ID" not in src, name
