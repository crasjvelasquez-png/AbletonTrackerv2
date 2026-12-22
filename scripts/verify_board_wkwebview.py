#!/usr/bin/env python3
"""End-to-end Projects UI verification in real macOS WKWebView (the exact engine Tracker.app uses).

Covers all 11 Wave 1 + Wave 2 verification checks:
  1. Nav labels ["Projects", "Activity", "Settings"]; / and /#board (plus /#planner alias) open #appBoard;
     held songs isolated to Paused > On hold, archived-in-lane songs isolated to Paused > Set aside.
  2. 4 data-col-lane columns (idea, produce, mix, master) render cleanly.
  3. #newFromLive tray renders with Add as project (adopt), Not a project (dismiss), and suggested_link.
  4. + New project creates a planned card in Idea (Planned badge, disabled Open in Live on ProjectPage).
  5. Forward progression Idea -> Produce -> Mix -> Master via [data-board="forward"], plus HTML5 drag-and-drop.
  6. Full-width #appProject (ProjectPage): <- Projects / <- Activity origin return, Project Notes autosave
     survives reload, Master forward / Mark released... opens Release dialog (Cancel no-op; Confirm writes
     release & renders Release Recap matching /api/planner).
  7. Suggested due date (due_kind === 'suggested') renders faint ("Suggested: ...") with no .is-overdue,
     and "Keep it" on ProjectPage promotes it to "set".
  8. Planned project links via merge ("Link a Live set"), and single-file song with no stage events shows
     "before stages were tracked" honestly.
  9. Settings toggles (new_live_sets_mode tray/auto, menubar_time_format plain/quarter) persist across reload
     (GET /api/app-settings), and auto mode adopts a recent undecided set automatically.
 10. Guide (? How it works) opens #guideDialog with 6 steps, and intro card shows "Welcome to Tracker".
 12. Release folders: covers on Produce/Mix/Master only, release details save independently and survive reload,
     bad values are refused, cover art uploads / removes / undoes, and linking songs carries both across.
 11. Responsive & polish: zero horizontal overflow at 760, 824, 1028, 1280px; dark & light screenshots;
     prefers-reduced-motion CSS rules verified; XSS title escaped; sessions SHA-256 unchanged; 0 errors.

Usage: python3 scripts/verify_board_wkwebview.py [--output DIR]
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import shutil
import sqlite3
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

import AppKit as AK
import Foundation as FN
import objc
import WebKit as WK

APP_DIR = Path(__file__).resolve().parent.parent


def sessions_digest(db_path: Path) -> str:
    conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
    rows = conn.execute(
        "SELECT id, project_name, start_time, last_seen_time, end_time, active_seconds "
        "FROM sessions ORDER BY id"
    ).fetchall()
    conn.close()
    return hashlib.sha256(json.dumps(rows, sort_keys=True).encode("utf-8")).hexdigest()


def http_json(base_url: str, path: str) -> dict:
    with urllib.request.urlopen(base_url + path, timeout=10) as resp:
        return json.loads(resp.read().decode("utf-8"))


def check_sync_oracle(base_url: str, label: str, oracle_runs: list) -> tuple[bool, str]:
    board = http_json(base_url, "/api/board")
    deck = http_json(base_url, "/api/on-deck")
    lanes = http_json(base_url, "/api/lanes")
    b_key = board["today"]["key"] if board.get("today") else None
    d_key = deck.get("key") if deck.get("mode") == "set" else None
    now_lane = lanes.get("now_lane")
    lane_obj = next((l for l in lanes.get("lanes", []) if l.get("key") == now_lane), None)
    l_key = lane_obj["deck"]["key"] if lane_obj and lane_obj.get("deck") else None
    ok = (b_key == d_key == l_key)
    entry = {
        "step": label,
        "ok": ok,
        "board_today": b_key,
        "on_deck": d_key,
        "lanes_now_deck": l_key,
        "now_lane": now_lane,
    }
    oracle_runs.append(entry)
    return ok, "" if ok else json.dumps(entry)


class _ErrorHandler(AK.NSObject):
    def initWithList_(self, sink):
        self = objc.super(_ErrorHandler, self).init()
        if self is None:
            return None
        self.sink = sink
        return self

    def userContentController_didReceiveScriptMessage_(self, controller, message):
        self.sink.append(str(message.body()))


class _NavDelegate(AK.NSObject):
    def init(self):
        self = objc.super(_NavDelegate, self).init()
        if self is None:
            return None
        self.finished = False
        return self

    def webView_didFinishNavigation_(self, webview, nav):
        self.finished = True


class WebHarness:
    def __init__(self, width=1280, height=860):
        self.app = AK.NSApplication.sharedApplication()
        self.app.setActivationPolicy_(AK.NSApplicationActivationPolicyRegular)
        self.errors: list[str] = []

        cfg = WK.WKWebViewConfiguration.alloc().init()
        ucc = cfg.userContentController()
        self._handler = _ErrorHandler.alloc().initWithList_(self.errors)
        ucc.addScriptMessageHandler_name_(self._handler, "testError")
        hook_js = """
        (function() {
          const send = (kind, msg) => {
            try { window.webkit?.messageHandlers?.testError?.postMessage(kind + ': ' + msg); } catch {}
          };
          window.addEventListener('error', e => send('error', e.message || String(e.error || e)));
          window.addEventListener('unhandledrejection', e => send('rejection', String(e.reason || e)));
          const origErr = console.error.bind(console);
          console.error = (...args) => { send('console.error', args.map(String).join(' ')); origErr(...args); };
          const origFetch = window.fetch.bind(window);
          window.fetch = async (...args) => {
            const res = await origFetch(...args);
            if (res.status >= 500) {
              send('http.' + res.status, String(args[0]?.url || args[0] || ''));
            }
            return res;
          };
        })();
        """
        script = WK.WKUserScript.alloc().initWithSource_injectionTime_forMainFrameOnly_(
            hook_js, WK.WKUserScriptInjectionTimeAtDocumentStart, True
        )
        ucc.addUserScript_(script)

        mask = AK.NSWindowStyleMaskTitled | AK.NSWindowStyleMaskClosable | AK.NSWindowStyleMaskResizable
        self.win = AK.NSWindow.alloc().initWithContentRect_styleMask_backing_defer_(
            FN.NSMakeRect(60, 60, width, height), mask, AK.NSBackingStoreBuffered, False
        )
        self.wv = WK.WKWebView.alloc().initWithFrame_configuration_(
            FN.NSMakeRect(0, 0, width, height), cfg
        )
        self._nav = _NavDelegate.alloc().init()
        self.wv.setNavigationDelegate_(self._nav)
        self.win.setContentView_(self.wv)
        self.win.orderFront_(None)

    def pump(self, seconds=0.05):
        end = time.time() + seconds
        while time.time() < end:
            AK.NSRunLoop.currentRunLoop().runUntilDate_(FN.NSDate.dateWithTimeIntervalSinceNow_(0.02))

    def resize(self, width, height):
        self.win.setContentSize_(FN.NSMakeSize(width, height))
        self.wv.setFrame_(FN.NSMakeRect(0, 0, width, height))
        self.pump(0.15)

    def load(self, url: str, timeout=15.0):
        cur = str(self.wv.URL().absoluteString() or "") if self.wv.URL() else ""
        if cur and cur.split("#")[0] == url.split("#")[0]:
            self._nav.finished = False
            self.wv.loadRequest_(FN.NSURLRequest.requestWithURL_(FN.NSURL.URLWithString_("about:blank")))
            deadline = time.time() + 5.0
            while not self._nav.finished and time.time() < deadline:
                self.pump(0.03)
        self._nav.finished = False
        req = FN.NSURLRequest.requestWithURL_(FN.NSURL.URLWithString_(url))
        self.wv.loadRequest_(req)
        deadline = time.time() + timeout
        while not self._nav.finished and time.time() < deadline:
            self.pump(0.05)
        if not self._nav.finished:
            raise TimeoutError(f"Page load timed out: {url}")
        self.pump(0.25)

    def eval_js(self, expr: str, timeout=10.0):
        box = {"done": False, "val": None, "err": None}

        def _cb(result, error):
            box["val"] = result
            box["err"] = error
            box["done"] = True

        wrapped = f"JSON.stringify((() => {{ {expr} }})())"
        self.wv.evaluateJavaScript_completionHandler_(wrapped, _cb)
        deadline = time.time() + timeout
        while not box["done"] and time.time() < deadline:
            self.pump(0.02)
        if not box["done"]:
            raise TimeoutError(f"JS timed out: {expr[:80]}")
        if box["err"] is not None:
            raise RuntimeError(f"JS error: {box['err']}")
        if box["val"] is None:
            return None
        return json.loads(str(box["val"]))

    def wait_for(self, js_cond: str, timeout=8.0, label="condition"):
        deadline = time.time() + timeout
        while time.time() < deadline:
            val = self.eval_js(f"return Boolean({js_cond});")
            if val:
                return True
            self.pump(0.08)
        raise TimeoutError(f"Timed out waiting for {label}")

    def flush_animations(self):
        self.pump(0.12)
        self.eval_js("document.getAnimations({ subtree: true }).forEach(a => { try { a.finish(); } catch {} }); document.body.offsetHeight; return true;")
        self.pump(0.08)

    def snapshot(self, path: Path, timeout=10.0):
        self.flush_animations()
        box = {"done": False, "img": None, "err": None}

        def _cb(img, error):
            box["img"] = img
            box["err"] = error
            box["done"] = True

        cfg = WK.WKSnapshotConfiguration.alloc().init()
        self.wv.takeSnapshotWithConfiguration_completionHandler_(cfg, _cb)
        deadline = time.time() + timeout
        while not box["done"] and time.time() < deadline:
            self.pump(0.03)
        if box["img"] is None:
            raise RuntimeError(f"Snapshot failed for {path.name}: {box['err']}")
        tiff = box["img"].TIFFRepresentation()
        rep = AK.NSBitmapImageRep.imageRepWithData_(tiff)
        png = rep.representationUsingType_properties_(AK.NSBitmapImageFileTypePNG, {})
        path.write_bytes(bytes(png))


def run_e2e(out_dir: Path) -> int:
    if out_dir == Path.home() or ".ableton_tracker" in str(out_dir):
        raise SystemExit(f"Refusing unsafe output dir: {out_dir}")
    if out_dir.exists():
        shutil.rmtree(out_dir)
    out_dir.mkdir(parents=True)

    srv_dir = out_dir / "server"
    srv_dir.mkdir(parents=True)
    proc = subprocess.Popen(
        [
            sys.executable,
            str(APP_DIR / "scripts" / "verify_planner_dashboard.py"),
            "--serve", "0",
            "--synthetic",
            "--board-seed",
            "--output", str(srv_dir),
        ],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        cwd=APP_DIR,
    )

    checks = []
    oracle_runs = []
    screenshots = []

    def check(name: str, ok: bool, detail=""):
        checks.append({"name": name, "ok": bool(ok), "detail": "" if ok else str(detail)})
        print(f"{'PASS' if ok else 'FAIL'}  {name}" + ("" if ok else f"  ({detail})"))

    try:
        base_url = None
        deadline = time.time() + 15
        while time.time() < deadline:
            line = proc.stdout.readline()
            if not line:
                if proc.poll() is not None:
                    raise RuntimeError(f"Server exited early: {proc.stderr.read()}")
                time.sleep(0.05)
                continue
            m = re.search(r"(http://127\.0\.0\.1:\d+)", line)
            if m:
                base_url = m.group(1)
                break
        if not base_url:
            raise RuntimeError("Could not read server URL")

        seed_info = json.loads((srv_dir / "seed.json").read_text())
        keys = seed_info["keys"]
        db_path = srv_dir / "sessions-copy.db"
        digest_before = sessions_digest(db_path)

        h = WebHarness(1280, 860)

        # ── 1. Nav labels, landing on / and /#board (+ /#planner alias), isolation ──
        h.load(base_url + "/")
        h.wait_for("document.querySelector('#boardColumns .bd-card')", label="board cards")
        h.eval_js("localStorage.setItem('ableton_tracker_theme', 'light'); document.documentElement.setAttribute('data-theme', 'light');")

        intro_title = h.eval_js("return document.getElementById('guideIntroTitle')?.textContent?.trim() || '';")
        check("1a. first-run guide intro shows 'Welcome to Tracker'", intro_title == "Welcome to Tracker", intro_title)
        h.eval_js("document.getElementById('guideIntroDismissBtn')?.click();")
        h.pump(0.15)

        nav_labels = h.eval_js("return [...document.querySelectorAll('#headerNav [data-view-target]')].map(b => b.textContent.trim());")
        check("1b. nav labels are ['Projects', 'Activity', 'Settings']", nav_labels == ["Projects", "Activity", "Settings"], nav_labels)

        state1 = h.eval_js("""
          const boardHidden = document.getElementById('appBoard').hidden;
          const actHidden = document.getElementById('appDashboard').hidden;
          const projHidden = document.getElementById('appProject').hidden;
          const mixKeys = [...document.querySelectorAll('[data-col-lane="mix"] article.bd-card')].map(el => el.dataset.key);
          const prodKeys = [...document.querySelectorAll('[data-col-lane="produce"] article.bd-card')].map(el => el.dataset.key);
          const allColKeys = [...document.querySelectorAll('#boardColumns article.bd-card')].map(el => el.dataset.key);
          return { boardHidden, actHidden, projHidden, mixKeys, prodKeys, allColKeys };
        """)
        check(
            "1c. / opens #appBoard with archived-in-lane & held excluded from columns",
            (not state1["boardHidden"]) and state1["actHidden"] and state1["projHidden"]
            and keys["alpha"] in state1["prodKeys"]
            and keys["archived_lane"] not in state1["mixKeys"]
            and keys["held"] not in state1["allColKeys"],
            state1,
        )
        ok, d = check_sync_oracle(base_url, "initial_empty_today", oracle_runs)
        check("1d. initial empty Today agrees across /api/board, /api/on-deck, /api/lanes", ok, d)

        # Verify Paused > On hold and Paused > Set aside
        h.eval_js("document.querySelector('[data-board=\"tab\"][data-tab=\"paused\"]').click();")
        h.wait_for("document.querySelector('[data-board-list=\"on_hold\"] article.bd-card')", label="paused tab")
        paused_state = h.eval_js("""
          return {
            onHold: [...document.querySelectorAll('[data-board-list="on_hold"] article.bd-card')].map(e => e.dataset.key),
            setAside: [...document.querySelectorAll('[data-board-list="set_aside"] article.bd-card')].map(e => e.dataset.key),
          };
        """)
        check(
            "1e. held song in Paused > On hold & archived-in-lane in Paused > Set aside",
            keys["held"] in paused_state["onHold"] and keys["archived_lane"] in paused_state["setAside"],
            paused_state,
        )
        h.eval_js("document.querySelector('[data-board=\"tab\"][data-tab=\"board\"]').click();")
        h.wait_for("document.querySelector('#boardColumns .bd-card')", label="board tab back")

        h.load(base_url + "/#board")
        h.wait_for("document.querySelector('#boardColumns .bd-card')", label="/#board")
        board_hash_ok = h.eval_js("return !document.getElementById('appBoard').hidden && document.getElementById('appDashboard').hidden;")
        h.load(base_url + "/#planner")
        h.wait_for("document.querySelector('#boardColumns .bd-card')", label="/#planner")
        planner_hash_ok = h.eval_js("return !document.getElementById('appBoard').hidden && document.getElementById('appDashboard').hidden;")
        check("1f. /#board and /#planner both open #appBoard", board_hash_ok and planner_hash_ok, {"board": board_hash_ok, "planner": planner_hash_ok})

        # ── 2. 4 data-col-lane columns (idea, produce, mix, master) ──
        cols_info = h.eval_js("""
          return [...document.querySelectorAll('#boardColumns [data-col-lane]')].map(el => ({
            lane: el.dataset.colLane,
            title: el.querySelector('.bd-col-title')?.textContent?.trim() || '',
          }));
        """)
        check(
            "2. release stages (produce, mix, master) render first, Onboarding (idea) below",
            cols_info == [
                {"lane": "produce", "title": "Produce"},
                {"lane": "mix", "title": "Mix"},
                {"lane": "master", "title": "Master"},
                {"lane": "idea", "title": "Onboarding"},
            ],
            cols_info,
        )

        # ── 3. #newFromLive tray: Add as project, Not a project, suggested_link ──
        h.wait_for("document.querySelector('#newFromLive .bd-tray-item')", label="newFromLive tray")
        if h.eval_js("return Boolean(document.querySelector('[data-board=\"tray-show-all\"]'));"):
            h.eval_js("document.querySelector('[data-board=\"tray-show-all\"]').click();")
            h.pump(0.15)
        tray_link_text = h.eval_js(f"""
          const btn = document.querySelector('#newFromLive [data-board="tray-merge"][data-key="{keys["sketch_demo"]}"][data-target-key="{keys["planned"]}"]');
          return btn ? btn.textContent.trim() : '';
        """)
        check(
            "3a. #newFromLive tray renders suggested_link for matching planned project",
            "Midnight Sketch" in tray_link_text,
            tray_link_text,
        )
        h.eval_js(f"document.querySelector('#newFromLive [data-board=\"tray-adopt\"][data-key=\"{keys['fresh_tray']}\"]').click();")
        h.wait_for(f"document.querySelector('[data-col-lane=\"idea\"] article.bd-card[data-key=\"{keys['fresh_tray']}\"]')", label="adopted card in idea")
        adopted_gone = h.eval_js(f"return !document.querySelector('#newFromLive [data-key=\"{keys['fresh_tray']}\"]');")
        check("3b. tray Add as project adopts card into Idea", adopted_gone)

        h.eval_js(f"document.querySelector('#newFromLive [data-board=\"tray-dismiss\"][data-key=\"{keys['merge_extra']}\"]').click();")
        h.wait_for(f"!document.querySelector('#newFromLive [data-key=\"{keys['merge_extra']}\"]')", label="dismissed from tray")
        board_after_dismiss = http_json(base_url, "/api/board")
        dismissed_in_aside = any(c["key"] == keys["merge_extra"] for c in board_after_dismiss.get("paused", {}).get("set_aside", []))
        check("3c. tray Not a project moves set to Paused > Set aside", dismissed_in_aside)

        # ── 4. + New project creates a planned card in Idea ──
        h.eval_js("document.querySelector('[data-board=\"new-project\"]').click();")
        h.wait_for("document.getElementById('boardNewProjectTitle')", label="new project popover")
        h.eval_js("""
          const inp = document.getElementById('boardNewProjectTitle');
          inp.value = 'Orbiting Ideas';
          inp.dispatchEvent(new Event('input', { bubbles: true }));
          inp.form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        """)
        h.wait_for("document.querySelector('[data-col-lane=\"idea\"] article.bd-card[data-key=\"orbiting ideas\"]')", label="planned card in idea")
        has_planned_badge = h.eval_js("""
          const card = document.querySelector('[data-col-lane="idea"] article.bd-card[data-key="orbiting ideas"]');
          return Boolean(card && card.querySelector('.bd-planned-pill'));
        """)
        h.eval_js("document.querySelector('article.bd-card[data-key=\"orbiting ideas\"] [data-board=\"open-card\"]').click();")
        h.wait_for("!document.getElementById('appProject').hidden && document.querySelector('#appProject [data-cs=\"open-live\"]')", label="planned project page")
        planned_pp = h.eval_js("""
          return {
            openDisabled: Boolean(document.querySelector('#appProject [data-cs="open-live"]')?.disabled),
            plannedPill: Boolean(document.querySelector('#appProject .pp-status-pill.is-planned')),
          };
        """)
        h.eval_js("document.querySelector('#appProject [data-pp=\"back\"]').click();")
        h.wait_for("!document.getElementById('appBoard').hidden", label="back from planned project")
        check(
            "4. + New project creates Idea card with Planned badge & disabled Open in Live",
            has_planned_badge and planned_pp["openDisabled"] and planned_pp["plannedPill"],
            {"badge": has_planned_badge, **planned_pp},
        )

        # ── 5. Forward progression Idea -> Produce -> Mix -> Master + HTML5 drag-and-drop ──
        fwd_labels = []
        for expected_next in ("produce", "mix", "master"):
            lbl = h.eval_js("return document.querySelector('article.bd-card[data-key=\"orbiting ideas\"] [data-board=\"forward\"]')?.textContent?.trim() || '';")
            fwd_labels.append(lbl)
            h.eval_js("document.querySelector('article.bd-card[data-key=\"orbiting ideas\"] [data-board=\"forward\"]').click();")
            h.wait_for(f"document.querySelector('[data-col-lane=\"{expected_next}\"] article.bd-card[data-key=\"orbiting ideas\"]')", label=f"orbiting ideas in {expected_next}")
        master_fwd_label = h.eval_js("return document.querySelector('[data-col-lane=\"master\"] article.bd-card[data-key=\"orbiting ideas\"] [data-board=\"forward\"]')?.textContent?.trim() || '';")
        check(
            "5a. forward arrow moves card Idea -> Produce -> Mix -> Master",
            fwd_labels == ["Move to Produce \u2192", "Move to Mix \u2192", "Move to Master \u2192"]
            and master_fwd_label == "Mark released\u2026",
            {"fwd": fwd_labels, "master": master_fwd_label},
        )

        # HTML5 drag-and-drop (same-column no-op, then idea -> produce on fresh_tray)
        dnd_noop = h.eval_js(f"""
          const card = document.querySelector('[data-col-lane="idea"] article.bd-card[data-key="{keys["fresh_tray"]}"]');
          const sameCol = document.querySelector('[data-col-lane="idea"]');
          const dt = new DataTransfer();
          card.dispatchEvent(new DragEvent('dragstart', {{ bubbles: true, cancelable: true, dataTransfer: dt }}));
          sameCol.dispatchEvent(new DragEvent('dragover', {{ bubbles: true, cancelable: true, dataTransfer: dt }}));
          const hadDragOverSame = sameCol.classList.contains('is-drag-over');
          sameCol.dispatchEvent(new DragEvent('drop', {{ bubbles: true, cancelable: true, dataTransfer: dt }}));
          card.dispatchEvent(new DragEvent('dragend', {{ bubbles: true, cancelable: true, dataTransfer: dt }}));
          return {{ hadDragOverSame }};
        """)
        dnd_move = h.eval_js(f"""
          const card = document.querySelector('[data-col-lane="idea"] article.bd-card[data-key="{keys["fresh_tray"]}"]');
          const destCol = document.querySelector('[data-col-lane="produce"]');
          const dt = new DataTransfer();
          card.dispatchEvent(new DragEvent('dragstart', {{ bubbles: true, cancelable: true, dataTransfer: dt }}));
          const overEvt = new DragEvent('dragover', {{ bubbles: true, cancelable: true, dataTransfer: dt }});
          destCol.dispatchEvent(overEvt);
          const hadDragOverDest = destCol.classList.contains('is-drag-over');
          destCol.dispatchEvent(new DragEvent('drop', {{ bubbles: true, cancelable: true, dataTransfer: dt }}));
          card.dispatchEvent(new DragEvent('dragend', {{ bubbles: true, cancelable: true, dataTransfer: dt }}));
          return {{ overPrevented: overEvt.defaultPrevented, hadDragOverDest }};
        """)
        h.wait_for(f"document.querySelector('[data-col-lane=\"produce\"] article.bd-card[data-key=\"{keys['fresh_tray']}\"]')", label="dnd card in produce")
        board_after_dnd = http_json(base_url, "/api/board")
        dnd_in_prod = any(c["key"] == keys["fresh_tray"] for c in next(col["cards"] for col in board_after_dnd["columns"] if col["key"] == "produce"))
        check(
            "5b. HTML5 drag-and-drop moves card Idea -> Produce (and same-col drop is no-op)",
            (not dnd_noop["hadDragOverSame"]) and dnd_move["overPrevented"] and dnd_move["hadDragOverDest"] and dnd_in_prod,
            {"noop": dnd_noop, "move": dnd_move, "server_in_produce": dnd_in_prod},
        )

        # Today sync + alpha forward Produce -> Mix -> Master
        h.eval_js(f"document.querySelector('[data-col-lane=\"produce\"] article.bd-card[data-key=\"{keys['alpha']}\"] [data-board=\"make-today\"]').click();")
        h.wait_for("document.querySelector('.bd-today.is-set')", label="today set for alpha")
        ok_t, d_t = check_sync_oracle(base_url, "pick_today_alpha", oracle_runs)
        h.eval_js(f"document.querySelector('[data-col-lane=\"produce\"] article.bd-card[data-key=\"{keys['alpha']}\"] [data-board=\"forward\"]').click();")
        h.wait_for(f"document.querySelector('[data-col-lane=\"mix\"] article.bd-card[data-key=\"{keys['alpha']}\"]')", label="alpha forwarded to mix")
        ok_fm, d_fm = check_sync_oracle(base_url, "forward_today_produce_to_mix", oracle_runs)
        h.eval_js(f"document.querySelector('[data-col-lane=\"mix\"] article.bd-card[data-key=\"{keys['alpha']}\"] [data-board=\"forward\"]').click();")
        h.wait_for(f"document.querySelector('[data-col-lane=\"master\"] article.bd-card[data-key=\"{keys['alpha']}\"]')", label="alpha forwarded to master")
        ok_fma, d_fma = check_sync_oracle(base_url, "forward_today_mix_to_master", oracle_runs)
        check(
            "5c. Today stays synced across forward progression (Produce -> Mix -> Master)",
            ok_t and ok_fm and ok_fma and oracle_runs[-1]["now_lane"] == "master",
            {"t": d_t, "mix": d_fm, "master": d_fma},
        )

        # ── 6. ProjectPage: <- Activity / <- Projects, Notes autosave, Release dialog & Recap ──
        # 6a. Open from Activity -> <- Activity returns to Activity
        h.eval_js("document.querySelector('#headerNav [data-view-target=\"dashboard\"]').click();")
        h.wait_for("!document.getElementById('appDashboard').hidden && document.querySelector('#appDashboard [data-open-project]')", label="activity loaded")
        h.eval_js("document.querySelector('#appDashboard [data-open-project]').click();")
        h.wait_for("!document.getElementById('appProject').hidden && document.querySelector('#appProject [data-pp=\"back\"]')", label="project page from activity")
        back_from_act = h.eval_js("return document.querySelector('#appProject [data-pp=\"back\"]').textContent.trim();")
        h.eval_js("document.querySelector('#appProject [data-pp=\"back\"]').click();")
        h.wait_for("!document.getElementById('appDashboard').hidden && document.getElementById('appProject').hidden", label="returned to activity")
        h.snapshot(out_dir / "activity_light_1280.png")
        screenshots.append("activity_light_1280.png")
        check("6a. opening from Activity shows 'Activity' back button and returns to #appDashboard", back_from_act == "Activity", back_from_act)

        # 6b. Open alpha from Projects -> <- Projects + Notes autosave across reload
        h.eval_js("document.querySelector('#headerNav [data-view-target=\"board\"]').click();")
        h.wait_for(f"document.querySelector('[data-col-lane=\"master\"] article.bd-card[data-key=\"{keys['alpha']}\"]')", label="back to projects board")
        h.eval_js(f"document.querySelector('[data-col-lane=\"master\"] article.bd-card[data-key=\"{keys['alpha']}\"] [data-board=\"open-card\"]').click();")
        h.wait_for("!document.getElementById('appProject').hidden && document.getElementById('ppNotesInput')", label="alpha project page")
        back_from_proj = h.eval_js("return document.querySelector('#appProject [data-pp=\"back\"]').textContent.trim();")
        h.eval_js("""
          const ta = document.getElementById('ppNotesInput');
          ta.value = 'Verify stereo image\\nCheck sub balance';
          ta.dispatchEvent(new Event('input', { bubbles: true }));
        """)
        h.wait_for("document.getElementById('ppNotesStatus')?.dataset.status === 'saved'", timeout=6.0, label="notes autosaved")
        h.load(base_url + "/#board")
        h.wait_for(f"document.querySelector('[data-col-lane=\"master\"] article.bd-card[data-key=\"{keys['alpha']}\"]')", label="board after reload")
        h.eval_js(f"document.querySelector('[data-col-lane=\"master\"] article.bd-card[data-key=\"{keys['alpha']}\"] [data-board=\"open-card\"]').click();")
        h.wait_for("document.getElementById('ppNotesInput')", label="reopened project page")
        notes_after_reload = h.eval_js("return document.getElementById('ppNotesInput').value;")
        h.eval_js("document.querySelector('#appProject [data-pp=\"back\"]').click();")
        h.wait_for("!document.getElementById('appBoard').hidden && document.getElementById('appProject').hidden", label="back to board")
        check(
            "6b. <- Projects returns to Board & Project Notes autosave survives full reload",
            back_from_proj == "Projects" and notes_after_reload == "Verify stereo image\nCheck sub balance",
            {"back": back_from_proj, "notes": notes_after_reload},
        )

        # 6c. Master forward -> Release dialog (Cancel no-op -> Confirm -> Release Recap matching /api/planner)
        h.eval_js(f"document.querySelector('[data-col-lane=\"master\"] article.bd-card[data-key=\"{keys['alpha']}\"] [data-board=\"forward\"]').click();")
        h.wait_for("document.getElementById('ppReleaseDialog')", label="release dialog from master forward")
        h.eval_js("document.querySelector('#ppReleaseDialog [data-pp=\"release-cancel\"]').click();")
        h.wait_for("!document.getElementById('ppReleaseDialog')", label="release dialog cancelled")
        alpha_after_cancel = http_json(base_url, "/api/planner?key=" + urllib.parse.quote(keys["alpha"]))["project"]
        cancel_noop = (
            alpha_after_cancel["stage"] != "released"
            and alpha_after_cancel["recap"] is None
            and not h.eval_js("return Boolean(document.querySelector('[data-pp-section=\"recap\"]'));")
        )
        check("6c. Release dialog Cancel mutates nothing", cancel_noop, {"stage": alpha_after_cancel["stage"], "recap": alpha_after_cancel["recap"]})

        h.eval_js("document.querySelector('#appProject [data-pp=\"forward\"]').click();")
        h.wait_for("document.getElementById('ppReleaseDialog')", label="release dialog reopened")
        h.eval_js("""
          const note = document.getElementById('ppReleaseNote');
          const link = document.getElementById('ppReleaseLink');
          note.value = 'Mastered at 48kHz';
          note.dispatchEvent(new Event('input', { bubbles: true }));
          link.value = 'https://example.com/alpha';
          link.dispatchEvent(new Event('input', { bubbles: true }));
          document.querySelector('[data-cs-form="release"]').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        """)
        h.wait_for("document.querySelector('[data-pp-section=\"recap\"]')", label="release recap rendered")
        alpha_released = http_json(base_url, "/api/planner?key=" + urllib.parse.quote(keys["alpha"]))["project"]
        recap_api = alpha_released.get("recap") or {}
        recap_dom = h.eval_js("""
          const card = document.querySelector('[data-pp-section="recap"]');
          const metrics = {};
          card.querySelectorAll('.pp-recap-metrics > div').forEach(div => {
            metrics[div.querySelector('dt')?.textContent?.trim()] = div.querySelector('dd')?.textContent?.trim();
          });
          return {
            note: card.querySelector('.pp-recap-note')?.textContent?.trim() || '',
            link: card.querySelector('.pp-recap-link')?.getAttribute('href') || '',
            metrics,
          };
        """)
        h.snapshot(out_dir / "project_recap_light_1280.png")
        screenshots.append("project_recap_light_1280.png")
        total_secs = int(recap_api.get("total_seconds") or 0)
        h_part, m_part = total_secs // 3600, (total_secs % 3600) // 60
        expected_total_dur = f"{h_part}h {m_part}m" if h_part > 0 else (f"{m_part}m" if total_secs >= 60 else ("<1m" if total_secs > 0 else "0m"))
        recap_matches = (
            alpha_released.get("stage") == "released"
            and bool(recap_api)
            and recap_dom["note"] == recap_api.get("note") == "Mastered at 48kHz"
            and recap_dom["link"] == recap_api.get("link") == "https://example.com/alpha"
            and recap_dom["metrics"].get("Sessions") == str(recap_api.get("session_count"))
            and recap_dom["metrics"].get("Live sets") == str(recap_api.get("live_set_count"))
            and recap_dom["metrics"].get("Total hours") == expected_total_dur
            and str(recap_api.get("days_to_release")) in (recap_dom["metrics"].get("Idea to release") or "")
        )
        check("6d. Confirm release writes release & Release Recap matches /api/planner", recap_matches, {"api": recap_api, "dom": recap_dom})
        h.eval_js("document.querySelector('#appProject [data-pp=\"back\"]').click();")
        h.wait_for("!document.getElementById('appBoard').hidden", label="back after release")

        # ── 7. Suggested due date (due_kind === 'suggested') & Keep it ──
        sug_card = h.eval_js(f"""
          const dueEl = document.querySelector('article.bd-card[data-key="{keys["suggested_due"]}"] .bd-card-due');
          return {{
            exists: Boolean(dueEl),
            isSuggested: Boolean(dueEl?.classList.contains('is-suggested')),
            isOverdue: Boolean(dueEl?.classList.contains('is-overdue')),
            text: dueEl?.textContent?.trim() || '',
          }};
        """)
        h.eval_js(f"document.querySelector('article.bd-card[data-key=\"{keys['suggested_due']}\"] [data-board=\"open-card\"]').click();")
        h.wait_for("document.querySelector('#appProject [data-cs-due-display]')", label="suggested due project page")
        sug_pp = h.eval_js("""
          const el = document.querySelector('#appProject [data-cs-due-display]');
          return {
            isSuggested: Boolean(el?.classList.contains('is-suggested')),
            isOverdue: Boolean(el?.classList.contains('is-overdue')),
            text: el?.textContent?.trim() || '',
            hasKeepBtn: Boolean(document.querySelector('#appProject [data-pp="due-keep"]')),
          };
        """)
        h.eval_js("document.querySelector('#appProject [data-pp=\"due-keep\"]').click();")
        h.wait_for("!document.querySelector('#appProject [data-pp=\"due-keep\"]')", label="keep it promoted")
        kept_api = http_json(base_url, "/api/planner?key=" + urllib.parse.quote(keys["suggested_due"]))["project"]
        h.eval_js("document.querySelector('#appProject [data-pp=\"back\"]').click();")
        h.wait_for("!document.getElementById('appBoard').hidden", label="back after keep it")
        check(
            "7. Suggested due renders faint with no .is-overdue and 'Keep it' promotes to 'set'",
            sug_card["isSuggested"] and (not sug_card["isOverdue"]) and sug_card["text"].startswith("Suggested finish:")
            and sug_pp["isSuggested"] and (not sug_pp["isOverdue"]) and sug_pp["hasKeepBtn"]
            and kept_api.get("due_kind") == "set",
            {"card": sug_card, "pp": sug_pp, "after": kept_api.get("due_kind")},
        )

        # ── 8. Single-file song untracked stage hours & Planned project link via merge ──
        h.eval_js(f"document.querySelector('article.bd-card[data-key=\"{keys['untracked']}\"] [data-board=\"open-card\"]').click();")
        h.wait_for("document.querySelector('#appProject [data-pp-untracked]')", label="untracked hours text")
        untracked_text = h.eval_js("return document.querySelector('#appProject [data-pp-untracked]').textContent.trim();")
        untracked_api = http_json(base_url, "/api/planner?key=" + urllib.parse.quote(keys["untracked"]))["project"]
        h.eval_js("document.querySelector('#appProject [data-pp=\"back\"]').click();")
        h.wait_for("!document.getElementById('appBoard').hidden", label="back from untracked")
        sh = untracked_api.get("stage_hours") or {}
        check(
            "8a. Single-file song with no stage events shows 'before stages were tracked' honestly",
            "before stages were tracked" in untracked_text and sh.get("total", 0) > 0 and sh.get("untracked") == sh.get("total"),
            {"text": untracked_text, "stage_hours": sh},
        )

        # Planned project link via merge ("Link a Live set")
        h.eval_js(f"document.querySelector('article.bd-card[data-key=\"{keys['planned']}\"] [data-board=\"open-card\"]').click();")
        h.wait_for("document.querySelector('#appProject [data-cs-files] summary')", label="planned project disclosures")
        h.eval_js("document.querySelector('#appProject [data-cs-files] summary').click();")
        h.wait_for("document.querySelector('#appProject [data-cs=\"merge-open\"]')", label="link a live set button")
        h.eval_js("document.querySelector('#appProject [data-cs=\"merge-open\"]').click();")
        h.wait_for(f"document.querySelector('#appProject [data-cs=\"merge-pick\"][data-source-key=\"{keys['sketch_demo']}\"]')", label="merge pick candidate")
        h.eval_js(f"document.querySelector('#appProject [data-cs=\"merge-pick\"][data-source-key=\"{keys['sketch_demo']}\"]').click();")
        h.wait_for("!document.querySelector('#appProject .pp-status-pill.is-planned') && !document.querySelector('#appProject [data-cs=\"open-live\"]').disabled", label="planned linked")
        linked_api = http_json(base_url, "/api/planner?key=" + urllib.parse.quote(keys["planned"]))["project"]
        h.eval_js("document.querySelector('#appProject [data-pp=\"back\"]').click();")
        h.wait_for("!document.getElementById('appBoard').hidden", label="back from linked project")
        check(
            "8b. Planned project links via merge ('Link a Live set') and enables Open in Live",
            (linked_api.get("planned") is False) and len(linked_api.get("files") or []) == 1,
            {"planned": linked_api.get("planned"), "files": linked_api.get("files")},
        )

        # ── 9. Settings toggles persist across reload & auto mode adopts recent undecided set ──
        pre_auto_board = http_json(base_url, "/api/board")
        unassigned_in_tray = any(i["key"] == keys["unassigned"] for i in pre_auto_board.get("new_from_live", []))
        h.eval_js("document.querySelector('#headerNav [data-view-target=\"settings\"]').click();")
        h.wait_for("!document.getElementById('appSettings').hidden && document.querySelector('[data-settings-root]')", label="settings loaded")
        h.eval_js("document.getElementById('settingsTabAppearance').click();")
        h.wait_for("document.querySelector('[data-menubar-time-option=\"quarter\"]')", label="appearance tab")
        h.eval_js("document.querySelector('[data-menubar-time-option=\"quarter\"]').click();")
        h.wait_for("document.querySelector('[data-menubar-time-feedback]:not([hidden])')", label="menubar format saved")

        h.eval_js("document.getElementById('settingsTabProjects').click();")
        h.wait_for("document.querySelector('[data-new-live-sets-option=\"auto\"]')", label="projects settings tab")
        h.eval_js("document.querySelector('[data-new-live-sets-option=\"auto\"]').click();")
        h.wait_for("document.querySelector('[data-new-live-sets-feedback]:not([hidden])')", label="new live sets mode saved")
        h.snapshot(out_dir / "settings_light_1280.png")
        screenshots.append("settings_light_1280.png")

        h.load(base_url + "/#settings")
        h.wait_for("document.querySelector('[data-settings-root] [data-new-live-sets-option=\"auto\"]')", label="settings after reload")
        settings_api = http_json(base_url, "/api/app-settings")
        settings_ui_ok = h.eval_js("""
          const quarterChecked = document.querySelector('[data-menubar-time-option="quarter"]')?.getAttribute('aria-checked') === 'true';
          const autoChecked = document.querySelector('[data-new-live-sets-option="auto"]')?.getAttribute('aria-checked') === 'true';
          return { quarterChecked, autoChecked };
        """)
        h.eval_js("document.querySelector('#headerNav [data-view-target=\"board\"]').click();")
        h.wait_for(f"document.querySelector('[data-col-lane=\"idea\"] article.bd-card[data-key=\"{keys['unassigned']}\"]')", label="auto adopted card in idea")
        tray_gone = h.eval_js("return !document.getElementById('newFromLive');")
        check(
            "9. Settings toggles persist across reload & auto mode adopts recent undecided set",
            unassigned_in_tray
            and settings_api.get("new_live_sets_mode") == "auto"
            and settings_api.get("menubar_time_format") == "quarter"
            and settings_ui_ok["quarterChecked"] and settings_ui_ok["autoChecked"]
            and tray_gone,
            {"in_tray_before": unassigned_in_tray, "api": settings_api, "ui": settings_ui_ok, "tray_gone": tray_gone},
        )

        # ── 10. Guide (? How it works) opens #guideDialog with 6 steps ──
        h.eval_js("document.querySelector('[data-board=\"guide\"]').click();")
        h.wait_for("document.querySelector('#guideBackdrop.is-open #guideSteps li')", label="guide dialog open")
        h.pump(0.25)
        guide_info = h.eval_js("""
          return {
            title: document.getElementById('guideTitle')?.textContent?.trim() || '',
            steps: document.querySelectorAll('#guideDialog #guideSteps li').length,
          };
        """)
        h.snapshot(out_dir / "guide_light_1280.png")
        screenshots.append("guide_light_1280.png")
        h.eval_js("document.getElementById('guideCloseBtn').click();")
        h.wait_for("!document.getElementById('guideBackdrop').classList.contains('is-open')", label="guide closed")
        check("10. Guide opens #guideDialog with 6 steps", guide_info["steps"] == 6 and guide_info["title"] == "How Tracker works", guide_info)

        # ── 12. Release folders: cover art, release date, style and other details ──
        def http_post(payload):
            req = urllib.request.Request(
                base_url + "/api/planner", json.dumps(payload).encode(), {"Content-Type": "application/json"}
            )
            try:
                with urllib.request.urlopen(req, timeout=10) as resp:
                    return resp.status, json.loads(resp.read())
            except urllib.error.HTTPError as exc:
                return exc.code, json.loads(exc.read())

        def release_info(key):
            return http_json(base_url, "/api/planner?key=" + urllib.parse.quote(key))["project"]["release_info"]

        def open_folder(key):
            h.load(base_url + "/#board")
            h.wait_for(f"document.querySelector('#boardColumns article[data-key=\"{key}\"]')", label=f"{key} on board")
            h.eval_js(f"document.querySelector('#boardColumns article[data-key=\"{key}\"] [data-board=\"open-card\"]').click();")
            h.wait_for("document.getElementById('csTitle') && document.querySelector('#appProject [data-pp=\"rail-step\"]')", label=f"{key} folder")

        def type_into(name, value, leave=True):
            h.eval_js(f"""
              const el = document.getElementById('ppRel-{name}');
              el.focus();
              el.value = {json.dumps(value)};
              el.dispatchEvent(new Event('input', {{ bubbles: true }}));
              {"el.dispatchEvent(new Event('change', { bubbles: true }));" if leave else ""}
            """)

        pick_cover = """
          const c = document.createElement('canvas'); c.width = 1600; c.height = 900;
          const x = c.getContext('2d');
          x.fillStyle = '#123a5c'; x.fillRect(0, 0, 1600, 900);
          x.fillStyle = '#ff7a45'; x.beginPath(); x.arc(800, 450, 300, 0, 7); x.fill();
          c.toBlob(b => {
            const dt = new DataTransfer(); dt.items.add(new File([b], 'cover.png', { type: 'image/png' }));
            const input = document.getElementById('ppCoverInput');
            input.files = dt.files; input.dispatchEvent(new Event('change', { bubbles: true }));
          }, 'image/png');
        """
        mix_key = keys["mix"]
        h.load(base_url + "/#board")
        h.wait_for("document.querySelector('#boardColumns .bd-release')", label="release covers")
        cover_split = h.eval_js("""
          const n = s => document.querySelectorAll(s).length;
          return {
            stage: n('.bd-col:not(.bd-onboarding) article'), covered: n('.bd-col:not(.bd-onboarding) article .cover-art'),
            waiting: n('.bd-onboarding article'), waitingCovers: n('.bd-onboarding .cover-art'),
          };
        """)
        check(
            "12a. every Produce/Mix/Master song has a cover; Onboarding songs do not",
            cover_split["stage"] > 0 and cover_split["stage"] == cover_split["covered"]
            and cover_split["waiting"] > 0 and cover_split["waitingCovers"] == 0,
            cover_split,
        )

        open_folder(mix_key)
        release_day = time.strftime("%Y-%m-%d", time.localtime(time.time() + 30 * 86400))
        # Fired back to back so responses overlap.
        for name, value in (("release_date", release_day), ("style", "House"), ("artist", "Zed"), ("musical_key", "E min"), ("bpm", "124.0")):
            type_into(name, value)
        want = {"release_date": release_day, "style": "House", "artist": "Zed", "musical_key": "E min", "bpm": "124"}
        deadline = time.time() + 8
        while {k: release_info(mix_key)[k] for k in want} != want and time.time() < deadline:
            h.pump(0.1)
        saved = release_info(mix_key)
        h.pump(0.3)
        summary = h.eval_js("return document.querySelector('[data-pp-release-summary]').textContent;")
        check(
            "12b. release details typed back to back all save and show in the folder header",
            {k: saved[k] for k in want} == want and "in 30 days" in summary and "Zed · House · E min · 124 BPM" in summary,
            {"saved": saved, "summary": summary},
        )

        type_into("bpm", "fast")
        h.pump(0.6)
        bad = [
            http_post({"action": "release_info", "key": mix_key, "fields": fields})[0]
            for fields in ({"bpm": "9000"}, {"bpm": "nan"}, {"release_date": "2027-02-31"}, {"style": "x" * 61}, {"nope": "1"}, {}, None)
        ] + [
            http_post({"action": "cover", "key": mix_key, "data": data})[0]
            for data in ("not base64!", "PHN2Zz48L3N2Zz4=", None)
        ]
        check(
            "12c. bad BPM, date, style, field names and non-JPEG covers are refused; saved values stay",
            set(bad) == {400} and release_info(mix_key) == saved,
            {"codes": bad, "after": release_info(mix_key)},
        )

        h.eval_js("document.getElementById('ppRel-bpm').value = '124';")
        type_into("style", "Deep house", leave=False)
        # Real typing marks the field as edited; insertText does the same, so blur fires change.
        h.eval_js("""
          const el = document.getElementById('ppRel-style'); el.focus(); el.select();
          document.execCommand('insertText', false, 'Deep house garage');
          document.querySelector('#appProject [data-pp="back"]').click();
        """)
        h.pump(0.8)
        check("12d. closing the folder mid-typing keeps the text", release_info(mix_key)["style"] == "Deep house garage", release_info(mix_key))

        open_folder(mix_key)
        # An artwork update must not discard an edit in another part of the folder.
        type_into("artist", "Zed draft", leave=False)
        h.eval_js(pick_cover)
        h.wait_for("document.querySelector('.pp-cover img')?.naturalWidth > 0", label="cover shown in folder")
        check("12h. artwork updates preserve focused drafts",
              h.eval_js("return document.activeElement.id === 'ppRel-artist' && document.activeElement.value === 'Zed draft';"))
        type_into("artist", "Zed")
        cover_size = h.eval_js("const i = document.querySelector('.pp-cover img'); return [i.naturalWidth, i.naturalHeight];")
        def saved_cover():
            with urllib.request.urlopen(base_url + "/api/cover?key=" + urllib.parse.quote(mix_key), timeout=10) as response:
                return response.read()

        original_cover = saved_cover()
        first_version = release_info(mix_key)["cover"]
        h.eval_js("document.querySelector('[data-pp=\"cover-remove\"]').click();")
        h.wait_for("!document.querySelector('.pp-cover img')", label="cover removed")
        removed = release_info(mix_key)["cover"]
        h.eval_js("[...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Undo').click();")
        h.wait_for("document.querySelector('.pp-cover img')?.naturalWidth > 0", label="cover restored")
        check(
            "12e. a wide image is cropped square and saved; Remove then Undo restores it",
            cover_size == [900, 900] and first_version > 0 and removed == 0 and release_info(mix_key)["cover"] > 0
            and saved_cover() == original_cover,
            {"size": cover_size, "first": first_version, "removed": removed},
        )
        h.pump(0.3)
        h.snapshot(out_dir / "release_folder_light_1280.png")
        screenshots.append("release_folder_light_1280.png")

        h.load(base_url + "/#board")
        h.wait_for(f"document.querySelector('article[data-key=\"{mix_key}\"] .cover-art img')?.naturalWidth > 0", label="cover on board after reload")
        caption = h.eval_js(f"return document.querySelector('article[data-key=\"{mix_key}\"] .bd-release-sub').textContent;")
        check("12f. cover, release date and style show on the board after a reload", "Deep house garage" in caption and "No release date" not in caption, caption)

        # Linking a song into one that has only some details: blanks fill in, existing values win, the cover comes along.
        target = keys["xss"]
        http_post({"action": "release_info", "key": target, "fields": {"style": "Techno"}})
        code, _ = http_post({"action": "merge", "key": mix_key, "target_key": target})
        merged = release_info(target)
        check(
            "12g. linking two songs carries the cover and fills only the blank details",
            code == 200 and merged["style"] == "Techno" and merged["artist"] == "Zed" and merged["release_date"] == release_day and merged["cover"] > 0,
            merged,
        )
        http_post({"action": "cover", "key": target, "data": ""})
        h.load(base_url + "/#board")
        h.wait_for("document.querySelector('#boardColumns .bd-release')", label="board after folder checks")

        # ── 11. XSS, Responsive (760, 824, 1028, 1280px), dark/light, reduced-motion, sessions SHA-256, 0 errors ──
        xss_board = h.eval_js(f"""
          const card = document.querySelector('article.bd-card[data-key="{keys["xss"]}"]');
          return {{
            executed: Boolean(window.__xss),
            hasImg: Boolean(card && card.querySelector('img')),
            textPresent: Boolean(card && card.textContent.includes('<img src=x onerror=window.__xss=1>')),
          }};
        """)
        h.eval_js(f"document.querySelector('article.bd-card[data-key=\"{keys['xss']}\"] [data-board=\"open-card\"]').click();")
        h.wait_for("document.getElementById('csTitle')", label="xss project page")
        xss_pp = h.eval_js("""
          const titleEl = document.getElementById('csTitle');
          return {
            executed: Boolean(window.__xss),
            hasImg: Boolean(titleEl && titleEl.querySelector('img')),
            textPresent: Boolean(titleEl && titleEl.textContent.includes('<img src=x onerror=window.__xss=1>')),
          };
        """)
        # Also verify ProjectPage overflow at 1280px and 824px
        pp_over_1280 = h.eval_js("return document.documentElement.scrollWidth > window.innerWidth;")
        h.resize(824, 860)
        pp_over_824 = h.eval_js("return document.documentElement.scrollWidth > window.innerWidth;")
        h.resize(1280, 860)
        h.eval_js("document.querySelector('#appProject [data-pp=\"back\"]').click();")
        h.wait_for("!document.getElementById('appBoard').hidden", label="back from xss")
        check(
            "11a. XSS title escaped safely on Board card & ProjectPage",
            (not xss_board["executed"]) and (not xss_board["hasImg"]) and xss_board["textPresent"]
            and (not xss_pp["executed"]) and (not xss_pp["hasImg"]) and xss_pp["textPresent"],
            {"board": xss_board, "pp": xss_pp},
        )

        # Pick Today so Board screenshots show full populated Today hero
        h.eval_js(f"document.querySelector('[data-col-lane=\"produce\"] article.bd-card[data-key=\"{keys['fresh_tray']}\"] [data-board=\"make-today\"]').click();")
        h.wait_for("document.querySelector('.bd-today.is-set')", label="today set for screenshots")

        # Light theme across 1280, 1028, 824, 760
        overflow_results = {"pp_1280": pp_over_1280, "pp_824": pp_over_824}
        h.eval_js("document.documentElement.setAttribute('data-theme', 'light');")
        for width in (1280, 1028, 824, 760):
            h.resize(width, 860)
            h.flush_animations()
            overflow_results[f"board_{width}"] = h.eval_js("return document.documentElement.scrollWidth > window.innerWidth;")
            shot_name = f"board_light_{width}.png"
            h.snapshot(out_dir / shot_name)
            screenshots.append(shot_name)

        # Dark theme at 1280px
        h.resize(1280, 860)
        h.eval_js("document.documentElement.setAttribute('data-theme', 'dark');")
        h.flush_animations()
        dark_bg = h.eval_js("return getComputedStyle(document.body).backgroundColor;")
        overflow_results["board_dark_1280"] = h.eval_js("return document.documentElement.scrollWidth > window.innerWidth;")
        h.snapshot(out_dir / "board_dark_1280.png")
        screenshots.append("board_dark_1280.png")
        h.eval_js("document.documentElement.setAttribute('data-theme', 'light');")

        check(
            "11b. Zero horizontal overflow at 760, 824, 1028, 1280px & dark/light themes render",
            (not any(overflow_results.values())) and dark_bg != "rgb(243, 244, 246)",
            {"overflow": overflow_results, "dark_bg": dark_bg},
        )

        # Reduced-motion CSS rule verification in WKWebView
        rm_rules = h.eval_js("""
          const found = {};
          for (const sheet of document.styleSheets) {
            const href = sheet.href || '';
            if (!href.includes('board.css') && !href.includes('card_sheet.css')) continue;
            const key = href.includes('board.css') ? 'board' : 'card_sheet';
            try {
              for (const rule of sheet.cssRules) {
                if (rule.conditionText && rule.conditionText.includes('prefers-reduced-motion')) {
                  const text = rule.cssText;
                  found[key] = text.includes('animation') && text.includes('transition') && text.includes('none');
                }
              }
            } catch {}
          }
          return found;
        """)
        check("11c. prefers-reduced-motion: reduce CSS rules active in board.css and card_sheet.css", rm_rules == {"board": True, "card_sheet": True}, rm_rules)

        digest_after = sessions_digest(db_path)
        check("11d. sessions table SHA-256 unchanged", digest_before == digest_after, {"before": digest_before, "after": digest_after})
        check("11e. zero console/page/5xx errors", len(h.errors) == 0, h.errors)

        passed = all(c["ok"] for c in checks)
        report = {
            "passed": passed,
            "total": len(checks),
            "ok": sum(c["ok"] for c in checks),
            "checks": checks,
            "oracle_runs": oracle_runs,
            "overflow": overflow_results,
            "sessions_digest_before": digest_before,
            "sessions_digest_after": digest_after,
            "sessions_unchanged": digest_before == digest_after,
            "console_errors": h.errors,
            "screenshots": screenshots,
        }
        (out_dir / "results.json").write_text(json.dumps(report, indent=2))
        print(f"\nSUMMARY: {report['ok']}/{report['total']} passed. Artifact: {out_dir / 'results.json'}")
        return 0 if passed else 1
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except Exception:
            proc.kill()


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", type=Path, default=Path("/tmp/ableton_projects_e2e"))
    args = parser.parse_args()
    return run_e2e(args.output)


if __name__ == "__main__":
    raise SystemExit(main())
