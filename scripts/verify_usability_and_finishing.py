#!/usr/bin/env python3
"""Repeatable end-to-end verification for AbletonTracker usability & track-finishing improvements.

Uses an isolated temporary SQLite database and an ephemeral local dashboard HTTP server.
Never reads or modifies ~/.ableton_tracker/sessions.db.
"""
import json
import os
import re
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
from datetime import date, datetime, timedelta
from http.server import HTTPServer
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import dashboard
import planner
import songs
import tracker


def http_json(base_url: str, path: str, payload=None):
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    headers = {"Content-Type": "application/json"} if data is not None else {}
    req = Request(base_url + path, data=data, headers=headers, method="POST" if data is not None else "GET")
    try:
        with urlopen(req, timeout=5) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")
        try:
            parsed = json.loads(body)
        except json.JSONDecodeError:
            parsed = {"raw": body}
        return exc.code, parsed


def http_text(base_url: str, path: str):
    with urlopen(base_url + path, timeout=5) as resp:
        return resp.status, resp.read().decode("utf-8")


def seed_db(db_path: Path, now: float) -> dict:
    tracker.DB_PATH = db_path
    dashboard.DB_PATH = db_path
    tracker.setup_db()
    with sqlite3.connect(db_path) as conn:
        dashboard.run_schema_migrations(conn)
        songs.ensure_song_schema(conn)
        planner.ensure_planner_schema(conn)

        def add_session(name: str, days_ago: float, hours: float, open_live: bool = False):
            start = now - days_ago * 86400
            sec = hours * 3600
            end = None if open_live else start + sec
            last = now if open_live else start + sec
            conn.execute(
                "INSERT INTO sessions(project_name, start_time, last_seen_time, end_time, active_seconds) VALUES(?,?,?,?,?)",
                (name, start, last, end, sec),
            )

        # Active live track + version sprawl
        add_session("Neon Skyline", 2, 2.5, open_live=True)
        add_session("Neon Skyline_v2", 1, 1.0)
        add_session("Neon Skyline final", 0.5, 0.5)

        # Mix/Master title word trap check
        add_session("Master Key", 3, 2.0)
        add_session("Mix It Up", 4, 1.5)

        # Stage-split song for stage unlock + recent open_name check
        add_session("Velvet Echo - Mixing", 8, 2.0)
        add_session("Velvet Echo", 1, 1.5)

        # Merge candidate
        add_session("Sunset Rough Draft", 5, 1.0)
        add_session("Sunset Main", 2, 3.0)

        # Stalled (>45d) WIP -> should be Dormant, NOT Released/Settled
        add_session("Dusty Loop", 60, 2.0)

        # Released song
        add_session("Finished Single", 10, 4.0)

        # 45 extra songs to verify uncapped search
        for i in range(45):
            add_session(f"Catalog Sketch {i:02d}", 12 + i * 0.2, 0.5)

        conn.commit()

    all_songs = {songs.song_title(s): s["key"] for s in songs.load_songs(db_path, now=now)}
    neon = songs.song_key("Neon Skyline")
    velvet = songs.song_key("Velvet Echo")
    master_key = songs.song_key("Master Key")
    sunset_rough = songs.song_key("Sunset Rough Draft")
    sunset_main = songs.song_key("Sunset Main")
    dusty = songs.song_key("Dusty Loop")
    finished = songs.song_key("Finished Single")

    # Set up lanes, priority, overdue/today tasks, released song
    songs.set_stage(db_path, finished, "released", now=now)
    songs.assign_lane(db_path, neon, "produce", now=now)
    songs.assign_lane(db_path, master_key, "produce", now=now + 1)
    songs.set_lane_deck(db_path, neon, now=now + 2)
    planner.set_priority(db_path, velvet, 1, now=now + 3)

    today = datetime.fromtimestamp(now).date()
    songs.add_song_task(db_path, neon, "Fix chorus transition", due_date=(today - timedelta(days=2)).isoformat(), now=now + 4)
    songs.add_song_task(db_path, neon, "Print vocal stems", due_date=today.isoformat(), now=now + 5)

    return {
        "neon": neon,
        "velvet": velvet,
        "master_key": master_key,
        "sunset_rough": sunset_rough,
        "sunset_main": sunset_main,
        "dusty": dusty,
        "finished": finished,
        "count": len(all_songs),
    }


def run_browser_checks(base_url: str, keys: dict, results: list):
    chrome = None
    for candidate in (
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/Applications/Chromium.app/Contents/MacOS/Chromium",
        shutil.which("google-chrome"),
        shutil.which("chromium"),
    ):
        if candidate and Path(candidate).exists():
            chrome = str(candidate)
            break
    if not chrome:
        results.append(("browser_headless_chrome", "SKIP", "Chrome/Chromium not installed on this machine"))
        return

    node_script = r"""
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const url = process.argv[2];
const chromePath = process.argv[3];
const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'at-e2e-chrome-'));

(async () => {
  const proc = spawn(chromePath, [
    '--headless=new',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDir}`,
    'about:blank',
  ], { stdio: ['ignore', 'pipe', 'pipe'] });

  let wsUrl = null;
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Chrome DevTools timeout')), 15000);
    proc.stderr.on('data', (chunk) => {
      const m = chunk.toString().match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (m) {
        wsUrl = m[1];
        clearTimeout(timer);
        resolve();
      }
    });
    proc.on('exit', (code) => { clearTimeout(timer); reject(new Error('Chrome exited ' + code)); });
  });

  // Get page target
  const port = new URL(wsUrl).port;
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const pageTarget = targets.find(t => t.type === 'page') || targets[0];
  const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });

  let nextId = 1;
  const pending = new Map();
  const consoleErrors = [];
  const exceptions = [];
  const failedRequests = [];
  let appSettingsFetches = 0;

  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { res, rej } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) rej(new Error(msg.error.message));
      else res(msg.result);
    } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
      consoleErrors.push(msg.params.args.map(a => a.value || a.description || '').join(' '));
    } else if (msg.method === 'Runtime.exceptionThrown') {
      exceptions.push(msg.params.exceptionDetails.text + ' ' + (msg.params.exceptionDetails.exception?.description || ''));
    } else if (msg.method === 'Network.responseReceived') {
      const rUrl = msg.params.response.url;
      if (rUrl.includes('/api/app-settings')) appSettingsFetches++;
      if (rUrl.startsWith(url) && msg.params.response.status >= 400) {
        failedRequests.push(`${msg.params.response.status} ${rUrl}`);
      }
    }
  };

  const send = (method, params = {}) => new Promise((res, rej) => {
    const id = nextId++;
    pending.set(id, { res, rej });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const ev = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };
  const waitFor = async (expr, label, ms = 8000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await ev(expr)) return true;
      await new Promise(r => setTimeout(r, 80));
    }
    throw new Error('Timeout waiting for: ' + label);
  };

  try {
    await send('Page.enable');
    await send('Runtime.enable');
    await send('Network.enable');
    await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await send('Page.navigate', { url });

    await waitFor(`!!document.querySelector('#onDeck') && !!document.querySelector('#lanes') && !!document.querySelector('#headerNav')`, 'dashboard mounted');
    await waitFor(`!!document.querySelector('#lanes [data-lanes="open-live"]')`, 'lanes rendered');

    const dashChecks = await ev(`(() => {
      const nav = document.querySelector('#headerNav');
      const navStyle = nav ? getComputedStyle(nav) : null;
      const navLabels = [...document.querySelectorAll('#headerNav [data-nav-view]')].map(b => b.textContent.trim());
      const hasSongPlanner = !!document.querySelector('#songPlanner');
      const liveBadges = document.querySelectorAll('.live-song-badge').length;
      const agendaChip = document.querySelector('#dashboardAgendaChip');
      const agendaChipVisible = !!(agendaChip && !agendaChip.hidden && agendaChip.textContent.trim().length > 0);
      const lanesOpenLive = document.querySelectorAll('#lanes [data-lanes="open-live"]').length;
      const lanesPlanBtns = [...document.querySelectorAll('#lanes [data-lanes="open"]')].map(b => b.textContent.trim());
      const hasSetCategory = [...document.querySelectorAll('[data-category-trigger]')].some(b => /set category/i.test(b.textContent));
      const hasBulkClearInRecent = !!document.querySelector('#recentSessionsCard [data-clear-all], #clearAllSessionsBtn, #clearUnsavedBtn');
      const dueHintOnDeck = (document.querySelector('#onDeck')?.textContent || '').includes('h/week');
      return {
        navVisible: !!(navStyle && navStyle.display !== 'none'),
        navLabels,
        hasSongPlanner,
        liveBadges,
        agendaChipVisible,
        lanesOpenLive,
        lanesPlanBtns,
        hasSetCategory,
        hasBulkClearInRecent,
        dueHintOnDeck,
      };
    })()`);

    // Switch to Planner via header nav
    await ev(`document.querySelector('#headerNav [data-nav-view="planner"]').click()`);
    await waitFor(`!!document.querySelector('#plFoot [data-pl-group="dormant"]') && !!document.querySelector('#plFoot [data-pl-group="archive"]')`, 'planner footer groups');

    const plannerChecks = await ev(`(async () => {
      const dormantBtn = document.querySelector('#plFoot [data-pl-group="dormant"]');
      const releasedBtn = document.querySelector('#plFoot [data-pl-group="archive"]');
      const dormantText = dormantBtn?.textContent.trim() || '';
      const releasedText = releasedBtn?.textContent.trim() || '';
      // Click first active project
      const firstRow = document.querySelector('[data-pl-list="active"] .pl-row');
      if (firstRow) firstRow.click();
      await new Promise(r => setTimeout(r, 350));
      const stageBtns = [...document.querySelectorAll('[data-pl-pane="project"] [data-pl-stage]')];
      const anyStageDisabled = stageBtns.some(b => b.disabled);
      const paneText = document.querySelector('[data-pl-pane="project"]')?.textContent || '';
      const hasDueHint = paneText.includes('h/week');
      const hasFilesSection = /Live sets/i.test(paneText) || document.querySelectorAll('[data-pl-pane="project"] .pl-file-row, [data-pl-pane="project"] [data-pl="unalias"]').length > 0;
      const moreBtn = document.querySelector('[data-pl="more"]');
      if (moreBtn) moreBtn.click();
      await new Promise(r => setTimeout(r, 120));
      const menuText = document.querySelector('.pl-menu')?.textContent || '';
      const hasMergeOption = /Merge into another song/i.test(menuText);
      return { dormantText, releasedText, stageCount: stageBtns.length, anyStageDisabled, hasDueHint, hasFilesSection, hasMergeOption };
    })()`);

    // Switch to Settings via header nav and measure /api/app-settings fetches
    appSettingsFetches = 0;
    await ev(`document.querySelector('#headerNav [data-nav-view="settings"]').click()`);
    await waitFor(`!!document.querySelector('#appSettings [role="tablist"]')`, 'settings tablist');
    await new Promise(r => setTimeout(r, 350));

    const settingsChecks = await ev(`(() => {
      const tablist = document.querySelector('#appSettings [role="tablist"]');
      const tabs = [...document.querySelectorAll('#appSettings [role="tab"]')];
      const hasAriaSelected = tabs.some(t => t.getAttribute('aria-selected') === 'true');
      return { tablistFound: !!tablist, tabCount: tabs.length, hasAriaSelected };
    })()`);

    console.log(JSON.stringify({
      dashChecks,
      plannerChecks,
      settingsChecks,
      appSettingsFetches,
      consoleErrors,
      exceptions,
      failedRequests,
    }));
  } finally {
    try { ws.close(); } catch {}
    proc.kill('SIGTERM');
    fs.rmSync(userDir, { recursive: true, force: true });
  }
})().catch(err => {
  console.error(err);
  try { proc.kill('SIGTERM'); } catch {}
  try { fs.rmSync(userDir, { recursive: true, force: true }); } catch {}
  process.exit(1);
});
"""
    proc = subprocess.run(
        ["node", "-e", node_script, base_url, chrome],
        capture_output=True,
        text=True,
        timeout=30,
    )
    if proc.returncode != 0:
        results.append(("browser_e2e_run", False, proc.stderr.strip() or proc.stdout.strip()))
        return

    data = json.loads(proc.stdout.strip().splitlines()[-1])
    dc = data["dashChecks"]
    pc = data["plannerChecks"]
    sc = data["settingsChecks"]

    results.append(("browser_zero_console_errors", len(data["consoleErrors"]) == 0, data["consoleErrors"]))
    results.append(("browser_zero_exceptions", len(data["exceptions"]) == 0, data["exceptions"]))
    results.append(("browser_zero_failed_requests", len(data["failedRequests"]) == 0, data["failedRequests"]))
    results.append(("browser_header_nav_visible", dc["navVisible"] and dc["navLabels"] == ["Dashboard", "Planner", "Settings"], dc["navLabels"]))
    results.append(("browser_no_duplicate_song_planner", not dc["hasSongPlanner"], dc["hasSongPlanner"]))
    results.append(("browser_live_song_badges", dc["liveBadges"] >= 2, dc["liveBadges"]))
    results.append(("browser_agenda_alert_chip", dc["agendaChipVisible"], dc["agendaChipVisible"]))
    results.append(("browser_lanes_plan_and_open_live", dc["lanesOpenLive"] >= 1 and all(t == "Plan" for t in dc["lanesPlanBtns"]), (dc["lanesOpenLive"], dc["lanesPlanBtns"])))
    results.append(("browser_set_category_reachable", dc["hasSetCategory"], dc["hasSetCategory"]))
    results.append(("browser_on_deck_due_hint", dc["dueHintOnDeck"], dc["dueHintOnDeck"]))
    results.append(("browser_planner_dormant_vs_released", "Dormant" in pc["dormantText"] and "Released" in pc["releasedText"], (pc["dormantText"], pc["releasedText"])))
    results.append(("browser_planner_stages_unlocked", pc["stageCount"] >= 5 and not pc["anyStageDisabled"], (pc["stageCount"], pc["anyStageDisabled"])))
    results.append(("browser_planner_due_hint_and_files", pc["hasDueHint"] and pc["hasFilesSection"], (pc["hasDueHint"], pc["hasFilesSection"])))
    results.append(("browser_planner_merge_menu", pc["hasMergeOption"], pc["hasMergeOption"]))
    results.append(("browser_settings_aria_tabs", sc["tablistFound"] and sc["tabCount"] >= 3 and sc["hasAriaSelected"], sc))
    results.append(("browser_settings_single_fetch", data["appSettingsFetches"] <= 1, data["appSettingsFetches"]))


def main():
    tmp = tempfile.TemporaryDirectory()
    db_path = Path(tmp.name) / "sessions.db"
    now = time.time()
    keys = seed_db(db_path, now)
    results = []

    server = HTTPServer(("127.0.0.1", 0), dashboard.Handler)
    port = server.server_address[1]
    base_url = f"http://127.0.0.1:{port}"
    t = threading.Thread(target=server.serve_forever, daemon=True)
    t.start()

    try:
        # 1. HTML mtime cache-busting for ALL static assets
        status, html = http_text(base_url, "/")
        stale_v = re.findall(r'/static/[^"]+\?v=[a-zA-Z]+-\d+', html)
        unversioned = re.findall(r'"/static/[^"?]+"', html)
        results.append(("http_html_all_assets_mtime_versioned", status == 200 and not stale_v and not unversioned, {"stale": stale_v, "unversioned": unversioned}))

        # 2. /api/data includes live_song_key, overdue/today todos, and project song_key
        st, stats = http_json(base_url, "/api/data")
        results.append(("api_data_live_and_agenda_summary", st == 200 and stats["summary"]["live_song_key"] == keys["neon"] and stats["summary"]["planner_overdue_todos"] == 1 and stats["summary"]["planner_due_today_todos"] == 1, stats["summary"]))

        # 3. Version sprawl grouped automatically (_v2, final -> 1 song) + Master Key not locked in mastering
        st, pl = http_json(base_url, "/api/planner")
        by_key = {p["key"]: p for p in pl["projects"]}
        results.append(("version_sprawl_grouped", keys["neon"] in by_key and songs.song_key("Neon Skyline_v2") == keys["neon"] and songs.song_key("Neon Skyline final") == keys["neon"], by_key.get(keys["neon"], {}).get("title")))
        results.append(("title_word_not_trapped_in_mastering", by_key[keys["master_key"]]["stage"] == "production" and by_key[songs.song_key("Mix It Up")]["stage"] == "production", (by_key[keys["master_key"]]["stage"], by_key[songs.song_key("Mix It Up")]["stage"])))

        # 4. Dormant vs Released separation
        results.append(("dormant_separated_from_released", by_key[keys["dusty"]]["group"] == "dormant" and by_key[keys["finished"]]["group"] == "archive" and pl["counts"]["dormant"] == 1 and pl["counts"]["released"] == 1, pl["counts"]))

        # 5. Unified next_task <-> song_tasks & On Deck / Lanes sync
        st, deck = http_json(base_url, "/api/on-deck")
        st_l, lanes = http_json(base_url, "/api/lanes")
        produce_lane = next(l for l in lanes["lanes"] if l["key"] == "produce")
        results.append(("unified_next_task_from_song_tasks", deck["task"] == "Fix chorus transition" and produce_lane["deck"]["next_task"] == "Fix chorus transition" and "h/week" in deck.get("due_hint", ""), (deck["task"], deck.get("due_hint"))))
        results.append(("uncapped_search_over_40_songs", len(lanes["available"]) > 40 and len(deck["all"]) > 40, (len(lanes["available"]), len(deck["all"]))))

        # Completing next task rolls up the 2nd open song_task automatically
        st, done_resp = http_json(base_url, "/api/on-deck", {"action": "task_done", "key": keys["neon"]})
        results.append(("complete_next_task_rolls_up_second_task", st == 200 and done_resp["deck"]["task"] == "Print vocal stems", done_resp.get("deck", {}).get("task")))

        # 6. Unlocked stage downgrade & reopen released
        st, vel_stage = http_json(base_url, "/api/planner", {"action": "stage", "key": keys["velvet"], "stage": "idea"})
        st2, fin_reopen = http_json(base_url, "/api/planner", {"action": "stage", "key": keys["finished"], "stage": "mastering"})
        results.append(("stage_downgrade_and_reopen_unlocked", st == 200 and vel_stage["project"]["stage"] == "idea" and st2 == 200 and fin_reopen["project"]["stage"] == "mastering" and not fin_reopen["project"]["settled"], (vel_stage.get("project", {}).get("stage"), fin_reopen.get("project", {}).get("stage"))))

        # Restore finished back to released before browser checks
        http_json(base_url, "/api/planner", {"action": "stage", "key": keys["finished"], "stage": "released"})

        # 7. Reversible merge & unalias (without mutating sessions table)
        with sqlite3.connect(db_path) as conn:
            sessions_before = conn.execute("SELECT id, project_name, active_seconds FROM sessions ORDER BY id").fetchall()
        st, merged = http_json(base_url, "/api/planner", {"action": "merge", "key": keys["sunset_rough"], "target_key": keys["sunset_main"]})
        aliased_files = [f for f in merged.get("project", {}).get("files", []) if f.get("aliased")]
        st_u, unaliased = http_json(base_url, "/api/planner", {"action": "unalias", "key": keys["sunset_main"], "file_name": "Sunset Rough Draft"})
        with sqlite3.connect(db_path) as conn:
            sessions_after = conn.execute("SELECT id, project_name, active_seconds FROM sessions ORDER BY id").fetchall()
        results.append(("reversible_merge_unalias_preserves_sessions", st == 200 and len(aliased_files) == 1 and st_u == 200 and sessions_before == sessions_after, (len(aliased_files), sessions_before == sessions_after)))

        # 8. Tracker dialog filter (NOISE_NAMES synced)
        noise_filtered = all(tracker.parse_project_title(n) is None for n in ("Save", "menu", "Message Manager_Popup", "Input Config", "Save Synplant Patch", "Bounce..."))
        results.append(("tracker_filters_dialog_noise", noise_filtered, noise_filtered))

        # 8b. Served HTML & JS/CSS static contracts
        _, settings_html = http_text(base_url, "/partials/settings.html")
        _, js_lanes = http_text(base_url, "/static/js/lanes.js")
        _, js_deck = http_text(base_url, "/static/js/on_deck.js")
        _, js_planner = http_text(base_url, "/static/js/planner.js")
        _, js_dash = http_text(base_url, "/static/js/dashboard.js")
        _, js_settings = http_text(base_url, "/static/js/settings.js")
        _, css_lanes = http_text(base_url, "/static/css/lanes.css")
        frontend_ok = (
            'id="headerNav"' in html
            and 'id="dashboardAgendaChip"' in html
            and 'id="songPlanner"' not in html
            and "s.category_key ? categoryPill(s)" not in html
            and "window.confirm(" not in html
            and "/api/open-project" in js_lanes
            and "/api/open-project" in js_dash
            and "dormant" in js_planner and "Released" in js_planner
            and "next_up" in js_deck and "next_up" in js_planner
            and "due_hint" in js_deck and "due_hint" in js_planner
            and 'role="tablist"' in settings_html and 'role="tab"' in settings_html
            and "appSettingsPromise" in js_settings
            and ":focus-within" in css_lanes
        )
        results.append(("served_frontend_contracts_verified", frontend_ok, frontend_ok))

        # 9. Real headless browser UI checks (when Chrome/Chromium is available)
        run_browser_checks(base_url, keys, results)

        # 10. Release on-deck song returns next_up from queue and clears both On Deck & Lanes deck
        st, rel = http_json(base_url, "/api/on-deck", {"action": "stage", "key": keys["neon"], "stage": "released"})
        st_l2, lanes2 = http_json(base_url, "/api/lanes")
        prod2 = next(l for l in lanes2["lanes"] if l["key"] == "produce")
        results.append(("release_returns_next_up_and_syncs_lanes", st == 200 and rel["deck"].get("next_up", {}).get("key") == keys["master_key"] and prod2["deck"] is None, (rel.get("deck", {}).get("next_up"), prod2["deck"])))

    finally:
        server.shutdown()
        server.server_close()
        tmp.cleanup()

    passed = 0
    failed = 0
    skipped = 0
    for name, ok, detail in results:
        if ok == "SKIP":
            print(f"[SKIP] {name} -> {detail}")
            skipped += 1
        elif ok:
            print(f"[PASS] {name}")
            passed += 1
        else:
            print(f"[FAIL] {name} -> {detail}")
            failed += 1
    print(f"\nE2E Summary: {passed} passed, {failed} failed, {skipped} skipped.")
    sys.exit(0 if failed == 0 else 1)


if __name__ == "__main__":
    main()
