"""E2E verification for day-split Activity history and non-disruptive refreshHistory().

Runs strictly against a temporary SQLite database and an ephemeral HTTP server.
Never touches ~/.ableton_tracker/sessions.db or restarts any installed runtime.
"""
from contextlib import closing
from datetime import datetime, timedelta
from http.server import ThreadingHTTPServer
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import threading
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

import dashboard
import tracker


JS_E2E = r"""
const { webkit } = require('playwright');
const assert = require('node:assert/strict');

const [url, day0, day1, dbPath, outDir] = process.argv.slice(1);

(async () => {
  const browser = await webkit.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1080, height: 860 } });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    page.setDefaultTimeout(5000);

    await page.goto(url + '/#dashboard');
    await page.evaluate(() => setActiveView('dashboard'));
    await page.waitForSelector('.activity-total');

    const countsText = () => page.innerText('.activity-counts').then(s => s.replace(/\s+/g, ' ').trim());

    // 1. All time: cross-midnight session (1m on day0 + 3m on day1) + interval session (10m on day0 + 15m on day1)
    //    + 0m session on day1 -> total 29m, 3 distinct sessions, 2 active days.
    assert.equal(await page.innerText('.activity-total'), '29m');
    assert.equal(await countsText(), '3 sessions 2 active days');

    // Check bars: day0 bar = 11m (1m + 10m), day1 bar = 18m (3m + 15m), today bar = 0m
    const barLabels = await page.locator('.time-bars > span').evaluateAll(
      els => els.map(el => el.getAttribute('aria-label') || '')
    );
    assert.equal(barLabels.length, 3);
    assert(barLabels[0].endsWith('11m'), `Expected day0 bar 11m, got ${barLabels[0]}`);
    assert(barLabels[1].endsWith('18m'), `Expected day1 bar 18m, got ${barLabels[1]}`);
    assert(barLabels[2].endsWith('0s'), `Expected today bar 0s, got ${barLabels[2]}`);

    // Check each split session appears only once inside its file <details> with full in-range duration
    const midnightRows = await page.locator('.time-project', { hasText: 'Midnight Mix' }).locator('.session').count();
    assert.equal(midnightRows, 1, 'Cross-midnight session should not duplicate inside file list');
    assert.match(await page.locator('.time-project', { hasText: 'Midnight Mix' }).innerText(), /4m/);

    const intervalRows = await page.locator('.time-project', { hasText: 'Interval Song' }).locator('.session').count();
    assert.equal(intervalRows, 1, 'Multi-day interval session should not duplicate inside file list');
    assert.match(await page.locator('.time-project', { hasText: 'Interval Song' }).innerText(), /25m/);

    // 2. Filter to day1 only via Custom date range -> should show 18m, 3 distinct sessions (both split + 0s), 1 active day
    await page.selectOption('#range', { label: 'Custom' });
    await page.fill('#fromDay', day1);
    await page.fill('#toDay', day1);
    assert.equal(await page.innerText('.activity-total'), '18m');
    assert.equal(await countsText(), '3 sessions 1 active day');

    // Filter to day0 only -> 11m, 2 distinct sessions, 1 active day
    await page.fill('#fromDay', day0);
    await page.fill('#toDay', day0);
    assert.equal(await page.innerText('.activity-total'), '11m');
    assert.equal(await countsText(), '2 sessions 1 active day');

    // 3. Test refreshHistory() preserves search, range, custom dates, open <details>, and focus!
    await page.selectOption('#range', { label: 'All time' });
    await page.fill('#historySearch', 'Midnight');
    assert.equal(await page.innerText('.activity-total'), '4m');
    await page.locator('.time-project', { hasText: 'Midnight Mix' }).locator(':scope > summary').click();
    await page.locator('.time-project', { hasText: 'Midnight Mix' }).locator(':scope > details > summary').click();

    // Focus the search input and verify refreshHistory preserves value & focus & open details while updating totals
    await page.focus('#historySearch');

    const { execFileSync } = require('node:child_process');
    const addMinutes = () => execFileSync('sqlite3', [dbPath,
      "UPDATE sessions SET active_seconds = active_seconds + 120 WHERE project_name = 'Midnight Mix'"]);
    addMinutes();

    assert.equal(await page.evaluate(() => typeof window.Studio?.refreshHistory), 'function', 'Studio.refreshHistory must be exposed');
    await page.evaluate(() => window.Studio.refreshHistory());

    // Search value, range, focus on #historySearch, open project & file details must all survive, and total updates 4m -> 6m!
    assert.equal(await page.inputValue('#historySearch'), 'Midnight');
    assert.equal(await page.inputValue('#range'), 'All time');
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'historySearch');
    assert.equal(await page.innerText('.activity-total'), '6m');
    assert.equal(await page.locator('.time-project[open]').count(), 1);
    assert.equal(await page.locator('.time-project details[open]').count(), 1);

    // 4. Test focus preservation when focus is inside #totals (on file <summary> and on a timeline bar)
    await page.fill('#historySearch', '');
    await page.selectOption('#range', { label: 'Custom' });
    await page.fill('#toDay', day1);
    await page.fill('#fromDay', day1);

    const fileSummary = page.locator('.time-project', { hasText: 'Midnight Mix' }).locator('details > summary');
    await fileSummary.evaluate(el => el.focus());
    const beforeTag = await page.evaluate(() => document.activeElement?.tagName + ':' + (document.activeElement?.parentElement?.dataset?.file || ''));
    addMinutes();
    await page.evaluate(() => window.Studio.refreshHistory());

    assert.equal(await page.inputValue('#range'), 'Custom');
    assert.equal(await page.inputValue('#fromDay'), day1);
    assert.equal(await page.inputValue('#toDay'), day1);
    assert.equal(await page.locator('#dates').evaluate(el => el.hidden), false);
    const afterInfo = await page.evaluate(() => ({
      tag: document.activeElement?.tagName,
      proj: document.activeElement?.closest('.time-project')?.querySelector('summary b')?.textContent || '',
    }));
    assert.equal(afterInfo.proj, 'Midnight Mix', `Focus on nested file summary must be preserved across refreshHistory (before=${beforeTag}, after=${JSON.stringify(afterInfo)})`);

    // Also verify timeline bar focus preservation across refreshHistory
    const bar = page.locator('.time-bars > span').first();
    await bar.focus();
    addMinutes();
    await page.evaluate(() => window.Studio.refreshHistory());
    const barFocused = await page.evaluate(() => document.activeElement?.matches('.time-bars > span'));
    assert.equal(barFocused, true, 'Focus on timeline bar must be preserved across refreshHistory');

    // 5. Verify hidden Activity view does not clobber or throw on refreshHistory()
    await page.evaluate(() => setActiveView('board'));
    await page.evaluate(() => window.Studio.refreshHistory());

    await page.screenshot({ path: outDir + '/activity-verified.png' });
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
})();
"""


def main():
    evidence = Path(tempfile.mkdtemp(prefix="tracker-studio-history-"))
    print("Verification folder:", evidence, flush=True)
    db = evidence / "sessions.db"
    dashboard.DB_PATH = tracker.DB_PATH = db
    tracker.setup_db()

    # Anchor on two fixed local calendar days in the past (yesterday and 2 days ago)
    today_midnight = datetime.now().replace(hour=0, minute=0, second=0, microsecond=0)
    day0_dt = today_midnight - timedelta(days=2)
    day1_dt = today_midnight - timedelta(days=1)
    day0 = day0_dt.date().isoformat()
    day1 = day1_dt.date().isoformat()

    # 1. Cross-midnight policy_version=0 session: 1m before midnight (day0), 3m after (day1) = 240s
    s1_start = day1_dt.timestamp() - 60.0
    s1_end = day1_dt.timestamp() + 180.0

    # 2. Multi-day policy_version=1 session with intervals: 10m on day0, pause overnight, 15m on day1 = 1500s
    s2_start = (day0_dt + timedelta(hours=22)).timestamp()
    s2_end = (day1_dt + timedelta(hours=10, minutes=15)).timestamp()
    i1_start = s2_start
    i1_end = i1_start + 600.0
    i2_start = (day1_dt + timedelta(hours=10)).timestamp()
    i2_end = i2_start + 900.0

    # 3. Zero-second session on day1
    s3_start = (day1_dt + timedelta(hours=14)).timestamp()

    with closing(sqlite3.connect(db)) as conn:
        dashboard.run_schema_migrations(conn)
        conn.execute(
            "INSERT INTO sessions(project_name, start_time, last_seen_time, end_time, active_seconds, policy_version) "
            "VALUES (?, ?, ?, ?, ?, 0)",
            ("Midnight Mix", s1_start, s1_end, s1_end, 240.0),
        )
        cur = conn.execute(
            "INSERT INTO sessions(project_name, start_time, last_seen_time, end_time, active_seconds, policy_version) "
            "VALUES (?, ?, ?, ?, ?, 1)",
            ("Interval Song", s2_start, s2_end, s2_end, 1500.0),
        )
        s2_id = cur.lastrowid
        conn.executemany(
            "INSERT INTO activity_intervals(id, session_id, start_time, end_time, credited_seconds, reason, evidence_source, policy_version) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, 1)",
            [
                ("iv-1", s2_id, i1_start, i1_end, 600.0, "working", "hid"),
                ("iv-pause", s2_id, i1_end, i2_start, 0.0, "idle", "hid"),
                ("iv-2", s2_id, i2_start, i2_end, 900.0, "working", "hid"),
            ],
        )
        conn.execute(
            "INSERT INTO sessions(project_name, start_time, last_seen_time, end_time, active_seconds, policy_version) "
            "VALUES (?, ?, ?, ?, ?, 0)",
            ("Zero Sketch", s3_start, s3_start, s3_start, 0.0),
        )
        conn.commit()

    # Backend API contract & parity check with get_stats()
    history = dashboard.session_history()
    assert len(history) == 3, f"Expected 3 preserved API rows, got {len(history)}"
    by_file = {row["file"]: row for row in history}
    for required_key in ("id", "file", "key", "title", "start", "end", "seconds", "days"):
        assert required_key in by_file["Midnight Mix"], f"Missing key {required_key}"

    assert by_file["Midnight Mix"]["seconds"] == 240.0
    assert by_file["Midnight Mix"]["days"] == {day0: 60.0, day1: 180.0}, by_file["Midnight Mix"]["days"]
    assert by_file["Interval Song"]["seconds"] == 1500.0
    assert by_file["Interval Song"]["days"] == {day0: 600.0, day1: 900.0}, by_file["Interval Song"]["days"]
    assert by_file["Zero Sketch"]["seconds"] == 0.0
    assert by_file["Zero Sketch"]["days"] == {}, by_file["Zero Sketch"]["days"]

    stats = dashboard.get_stats()
    stats_daily = {row["day"]: row["total_seconds"] for row in stats["year_daily"]}
    history_daily = {}
    for row in history:
        for d, sec in row["days"].items():
            history_daily[d] = history_daily.get(d, 0.0) + sec
    assert history_daily == {day0: stats_daily[day0], day1: stats_daily[day1]}, (
        f"Mismatch between session_history days {history_daily} and get_stats year_daily {stats_daily}"
    )

    # HTTP + Playwright E2E
    cache = list((Path.home() / ".npm/_npx").glob("*/node_modules/playwright/package.json"))
    if cache:
        os.environ.setdefault("NODE_PATH", str(cache[0].parents[1]))
    with ThreadingHTTPServer(("127.0.0.1", 0), dashboard.Handler) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{server.server_port}/api/history") as resp:
                http_rows = json.loads(resp.read().decode("utf-8"))
                assert len(http_rows) == 3
            subprocess.run(
                ["node", "-e", JS_E2E, f"http://127.0.0.1:{server.server_port}", day0, day1, str(db), str(evidence)],
                check=True,
            )
        finally:
            server.shutdown()

    print("All Activity split-by-day and refreshHistory checks passed!")


if __name__ == "__main__":
    main()
