#!/usr/bin/env python3
"""Ableton Tracker — menu bar app with embedded tracker daemon."""

import sys
import time
import signal
import threading
import subprocess
import os
import fcntl
import importlib.util
import json
import math
import struct
import tempfile
import urllib.parse
import zlib
from datetime import date, datetime, timedelta
from pathlib import Path

import rumps

sys.stdout.reconfigure(line_buffering=True)
sys.stderr.reconfigure(line_buffering=True)

from tracker import (
    STATE_ABLETON_CLOSED,
    STATE_ABLETON_OPEN,
    STATE_IDLE_PAUSED,
    STATE_PAUSED,
    STATE_TRACKING,
    day_seconds,
    is_ableton_running,
    is_phantom_session_name,
    production_run_days,
    week_seconds,
    yesterday_seconds,
    Tracker,
)
from notifications import NotificationCoordinator, NotificationMessage
from projects import ProjectCatalog, find_ableton_app, open_project, resolve_project_path, resolve_song_path
import songs

DASHBOARD_PORT = 7421
DASHBOARD_URL = f"http://localhost:{DASHBOARD_PORT}"
APP_DIR = Path(__file__).resolve().parent
DASHBOARD_WINDOW_SCRIPT = APP_DIR / "dashboard_window.py"
PAUSE_FILE = Path.home() / ".ableton_tracker" / "paused"
REFRESH_INTERVAL = 5
TRACKER_WAKE_INTERVAL = 5
NOTIFICATION_CHECK_INTERVAL = 30
NOTIFICATION_STATE_PATH = Path.home() / ".ableton_tracker" / "notification_state.json"
WINDOW_ROUTE_PATH = Path.home() / ".ableton_tracker" / "window-route"
INSTANCE_LOCK_PATH = Path.home() / ".ableton_tracker" / "tracker-app.lock"
BADGE_DIR = Path.home() / ".ableton_tracker" / "menubar-badges"
BADGE_PX = 40  # rumps sizes status icons to 20pt; draw at 2x.
BADGE_STEPS = 24
BADGE_ACCENT = (101, 232, 187)
BADGE_GLYPHS = {"tracking": "●", "open": "◐", "idle": "○"}
STATUS_ITEM_AUTOSAVE_NAME = "TrackerStatusItem"
STATUS_ITEM_DEFAULT_POSITION = 400.0  # points from the screen's right edge


def render_badge_png(state: str, progress: float) -> bytes:
    """Draw the minimal status badge: a thin goal ring, filled clockwise from 12."""
    progress = min(max(progress or 0.0, 0.0), 1.0)
    color = BADGE_ACCENT if state == "tracking" else (0, 0, 0)
    arc_alpha = 0.55 if state == "idle" else 1.0
    center, radius, half_stroke, dot = BADGE_PX / 2, 12.0, 1.5, 3.0
    sub = 4

    def alpha_at(x: float, y: float) -> float:
        dx, dy = x - center, y - center
        dist = math.hypot(dx, dy)
        if abs(dist - radius) <= half_stroke:
            angle = math.atan2(dx, -dy) % math.tau
            return arc_alpha if angle < progress * math.tau else 0.28
        if state == "tracking" and dist <= dot:
            return 1.0
        return 0.0

    rows = bytearray()
    for py in range(BADGE_PX):
        rows.append(0)
        for px in range(BADGE_PX):
            total = sum(
                alpha_at(px + (i + 0.5) / sub, py + (j + 0.5) / sub)
                for i in range(sub) for j in range(sub)
            )
            rows += bytes((*color, round(255 * total / (sub * sub))))

    def chunk(kind: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))

    header = struct.pack(">IIBBBBB", BADGE_PX, BADGE_PX, 8, 6, 0, 0, 0)
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header)
            + chunk(b"IDAT", zlib.compress(bytes(rows), 9)) + chunk(b"IEND", b""))


def _dispatch_main(fn) -> None:
    """Run UI callbacks on the AppKit main thread, or directly in unit tests."""
    if "unittest" in sys.modules:
        fn()
        return
    try:
        from PyObjCTools import AppHelper
        AppHelper.callAfter(fn)
        return
    except Exception:
        pass
    try:
        from Foundation import NSOperationQueue
        NSOperationQueue.mainQueue().addOperationWithBlock_(fn)
        return
    except Exception:
        pass
    fn()


def acquire_instance_lock(path: Path = INSTANCE_LOCK_PATH):
    """Hold an exclusive lock for the lifetime of the Tracker menu-bar app."""
    path.parent.mkdir(parents=True, exist_ok=True)
    lock_file = path.open("a+")
    try:
        fcntl.flock(lock_file.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        lock_file.close()
        return None
    return lock_file


def pin_status_item_position(status_item, defaults=None) -> None:
    """Remember the status item's slot, seeding one beside the clock on first run.

    macOS puts a new status item leftmost, which on notched MacBooks lands it
    under the notch where it is silently hidden. A saved position (which
    Cmd-dragging later updates) keeps it in view across relaunches.
    """
    if defaults is None:
        from Foundation import NSUserDefaults
        defaults = NSUserDefaults.standardUserDefaults()
    key = f"NSStatusItem Preferred Position {STATUS_ITEM_AUTOSAVE_NAME}"
    if defaults.objectForKey_(key) is None:
        defaults.setDouble_forKey_(STATUS_ITEM_DEFAULT_POSITION, key)
    status_item.setAutosaveName_(STATUS_ITEM_AUTOSAVE_NAME)


def install_reopen_handler(on_reopen) -> None:
    """Open the Tracker window when Tracker.app is launched while already running.

    LaunchServices routes a second launch to this process as a "reopen" event
    instead of starting a new copy, so without a handler it does nothing.
    """
    import objc

    class NSApp(objc.Category(rumps.rumps.NSApp)):  # PyObjC requires the class's own name
        @objc.typedSelector(b"Z@:@Z")
        def applicationShouldHandleReopen_hasVisibleWindows_(self, _app, _visible):
            try:
                on_reopen()
            except Exception as exc:
                print(f"[reopen] could not open Tracker: {exc}", file=sys.stderr)
            return True


def fmt_dur(seconds: float) -> str:
    s = int(seconds or 0)
    if s < 60:
        return "0m"
    h, m = divmod(s // 60, 60)
    return f"{h}h {m}m" if h else f"{m}m"


def fmt_plain(seconds: float) -> str:
    s = int(seconds or 0)
    if s < 60:
        return "0m"
    h, m = divmod(s // 60, 60)
    if h and m:
        return f"{h}h {m}m"
    if h:
        return f"{h}h"
    return f"{m}m"


_QUARTER_GLYPH = {0: "", 1: "¼", 2: "½", 3: "¾"}


def fmt_quarter(seconds: float) -> str:
    """Round seconds to the nearest quarter hour, render as e.g. '1¾'. Empty if zero."""
    quarters = round((seconds or 0) / 900)
    if quarters == 0:
        return ""
    whole, frac = divmod(quarters, 4)
    if whole and frac:
        return f"{whole}{_QUARTER_GLYPH[frac]}"
    if whole:
        return str(whole)
    return _QUARTER_GLYPH[frac]


def _menubar_time_format() -> str:
    try:
        from dashboard import get_app_setting
        return "quarter" if get_app_setting("menubar_time_format") == "quarter" else "plain"
    except Exception:
        return "plain"


def fmt_goal_time(seconds: float, goal_hours: float | None, style: str = "plain") -> str:
    """Format time with optional goal suffix like '1h 45m/3h' or '1¾/3h'."""
    if style == "quarter":
        frac = fmt_quarter(seconds)
        prefix = frac if frac else "0m"
    else:
        prefix = fmt_plain(seconds)
    if goal_hours is not None and goal_hours > 0:
        g = f"{int(goal_hours)}h" if goal_hours == int(goal_hours) else f"{goal_hours}h"
        return f"{prefix}/{g}"
    return prefix


def _write_window_route(route: str, path: Path | None = None, now: float | None = None) -> Path:
    """Atomically write the pending deep-link route for dashboard_window."""
    target = WINDOW_ROUTE_PATH if path is None else Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    payload = json.dumps({"route": route, "at": time.time() if now is None else float(now)})
    fd, tmp_name = tempfile.mkstemp(prefix=".window-route.", suffix=".tmp", dir=str(target.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(payload)
            fh.flush()
        os.replace(tmp_name, target)
    except Exception:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise
    return target


def today_seconds() -> float:
    try:
        return day_seconds(date.today())
    except Exception:
        return 0


def _get_default_goals() -> tuple[float | None, float | None]:
    try:
        from dashboard import get_app_setting
        daily = get_app_setting("default_daily_goal_hours")
        weekly = get_app_setting("default_weekly_goal_hours")
        dh = float(daily) if daily else None
        wh = float(weekly) if weekly else None
        return dh, wh
    except Exception:
        return None, None


_find_ableton_app = find_ableton_app


class TrackerThread(threading.Thread):
    """Runs the tracker loop in a background thread; respects the pause flag."""

    def __init__(self):
        super().__init__(daemon=True)
        self.tracker = Tracker()
        self._lock = threading.Lock()
        self._stop_event = threading.Event()
        if sys.platform == 'darwin' and 'unittest' not in sys.modules:
            from activity_observer import NativeObserver
            self.tracker.observer = NativeObserver()
            self.tracker.observer.start()

    @property
    def consecutive_failures(self) -> int:
        return self.tracker._consecutive_failures

    @property
    def last_error(self) -> str | None:
        return self.tracker._last_error

    def stop(self):
        self._stop_event.set()
        if self.tracker.observer is not None:
            self.tracker.observer.wake.set()
        if self.is_alive():
            self.join(timeout=5)
        if not self.is_alive():
            self.tracker.shutdown()

    def poll_now(self, paused: bool):
        with self._lock:
            self.tracker.poll_once(paused=paused)

    def current_project(self) -> str | None:
        return self.tracker.status().project_name

    def status(self):
        return self.tracker.status()

    def run(self):
        self.tracker.run(
            stop_event=self._stop_event,
            wake_interval=TRACKER_WAKE_INTERVAL,
            _lock=self._lock,
        )


class DashboardProcess:
    """Keeps the dashboard server warm and opens the embedded window on demand."""

    def __init__(self):
        self.proc: subprocess.Popen | None = None
        self.server_proc: subprocess.Popen | None = None
        self._lock = threading.Lock()

    def prewarm(self):
        if "unittest" in sys.modules:
            return
        threading.Thread(target=self.start_server, daemon=True).start()

    def start_server(self):
        with self._lock:
            if self.server_proc is not None and self.server_proc.poll() is None:
                return
            env = os.environ.copy()
            env.pop("ABLETON_TRACKER_BACKGROUND", None)
            env["ABLETON_TRACKER_NO_BROWSER"] = "1"
            self.server_proc = subprocess.Popen(
                [sys.executable, str(APP_DIR / "dashboard.py")],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                cwd=APP_DIR,
                env=env,
            )

    def open(self):
        if self.proc is None or self.proc.poll() is not None:
            env = os.environ.copy()
            env.pop("ABLETON_TRACKER_BACKGROUND", None)
            self.proc = subprocess.Popen(
                [sys.executable, str(DASHBOARD_WINDOW_SCRIPT), "tracker"],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                cwd=APP_DIR,
                env=env,
            )
        elif sys.platform == "darwin" and "unittest" not in sys.modules:
            activated = False
            try:
                from AppKit import NSApplicationActivateIgnoringOtherApps, NSRunningApplication

                app = NSRunningApplication.runningApplicationWithProcessIdentifier_(self.proc.pid)
                if app is not None:
                    activated = bool(app.activateWithOptions_(NSApplicationActivateIgnoringOtherApps))
            except Exception:
                activated = False
            if not activated:
                subprocess.Popen(
                    [
                        "osascript",
                        "-e",
                        'tell application id "com.abletontracker.tracker"\nreopen\nactivate\nend tell',
                    ],
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                )

    def stop(self):
        if self.proc and self.proc.poll() is None:
            self.proc.terminate()
        if self.server_proc and self.server_proc.poll() is None:
            self.server_proc.terminate()


class AbletonTrackerApp(rumps.App):
    def __init__(self):
        super().__init__("●", quit_button=None)
        self.icon = None
        self.tracker_thread = TrackerThread()
        self.dashboard = DashboardProcess()
        self.notification_coordinator = NotificationCoordinator(
            db_path=Path.home() / ".ableton_tracker" / "sessions.db",
            state_path=NOTIFICATION_STATE_PATH,
            enabled="unittest" not in sys.modules,
        )
        self._next_notification_check = 0.0
        # The manual pause control is hidden; do not strand an old paused run.
        try:
            PAUSE_FILE.unlink(missing_ok=True)
        except OSError as exc:
            print(f"[startup] could not clear manual pause: {exc}", file=sys.stderr)
        from tracker import DB_PATH
        self.project_catalog = ProjectCatalog(DB_PATH)
        self._next_project_refresh = 0.0
        self._project_snapshot = None
        self.open_project_item = rumps.MenuItem("Open Project")
        self.open_project_item.add(rumps.MenuItem("Loading projects…"))
        self.open_project_item.add(None)
        self.open_project_item.add(rumps.MenuItem("Customize…", callback=self.customize_projects))

        self.open_ableton_item = rumps.MenuItem(
            "Open Ableton", callback=self.open_ableton
        )
        self.status_item = rumps.MenuItem("Idle")
        self.status_item.set_callback(None)
        self.today_item = rumps.MenuItem("Today: 0m")
        self.today_item.set_callback(None)
        self.yesterday_item = rumps.MenuItem("Yesterday: —")
        self.yesterday_item.set_callback(None)
        self.week_item = rumps.MenuItem("This week: 0m")
        self.week_item.set_callback(None)
        self.streak_item = rumps.MenuItem("Streak: —")
        self.streak_item.set_callback(None)
        self.menu = [
            self.open_ableton_item,
            self.status_item,
            self.today_item,
            self.week_item,
            self.streak_item,
            None,
            self.open_project_item,
            rumps.MenuItem("Open Tracker", callback=self.open_dashboard),
            None,
            rumps.MenuItem("Quit", callback=self.quit_app),
        ]
        self.panel = None
        self._show_open_ableton = False
        self._error_kind = ""
        # rumps creates its native status item immediately before this event.
        if hasattr(rumps, "events"):
            rumps.events.before_start.register(self._install_panel)

        self.tracker_thread.start()
        self.dashboard.prewarm()
        if os.environ.get("ABLETON_TRACKER_OPEN_WINDOW") == "1":
            self.dashboard.open()
        self.refresh_timer = rumps.Timer(self._refresh, REFRESH_INTERVAL)
        self.refresh_timer.start()
        self._refresh(None)

    def _refresh(self, _):
        self._refresh_projects()

        daily_goal, weekly_goal = _get_default_goals()
        from tracker import DB_PATH
        revision = []
        for path in (DB_PATH, Path(str(DB_PATH)+'-wal')):
            try:
                stat = path.stat()
                revision.append((stat.st_mtime_ns,stat.st_size))
            except FileNotFoundError:
                revision.append(None)
        key = (tuple(revision),date.today(),time.tzname)
        if getattr(self,'_totals_key',None) != key or 'unittest' in sys.modules:
            today = today_seconds()
            yesterday = yesterday_seconds()
            streak,week = 0,0.0
            try:
                streak = production_run_days()
                week = week_seconds()
            except Exception as e:
                print(f"[refresh] streak/week error: {e}",file=sys.stderr)
            self._totals = today,yesterday,streak,week
            self._deck_model = self._build_deck_model()
            self._totals_key = key
        today,yesterday,streak,week = self._totals

        self._check_notifications(
            today=today,
            week=week,
            weekly_goal=weekly_goal,
            daily_goal=daily_goal,
            streak=streak,
        )

        failures = self.tracker_thread.consecutive_failures
        last_error = self.tracker_thread.last_error
        time_style = _menubar_time_format()
        if failures > 0:
            self.icon, self._badge_key = None, None
            self.title = f"⚠ {fmt_goal_time(today, None, style=time_style)}"
            trunc = (last_error or "unknown")[:60]
            self.status_item.title = f"Error ({failures}): {trunc}"
            self.today_item.title = f"Today: {fmt_goal_time(today, daily_goal, style=time_style)}"
            self.yesterday_item.title = f"Yesterday: {fmt_dur(yesterday)}"
            self.week_item.title = f"This week: {fmt_goal_time(week, weekly_goal, style=time_style)}"
            self._update_streak(streak)
            self._update_open_ableton(False)
            self._detection_mode = ""
            self._active_project = None
            self._error_kind = (
                "accessibility"
                if "accessibility" in (last_error or "").casefold()
                else "tracker"
            )
            self._sync_panel("error")
            return

        status = self.tracker_thread.status()
        ableton_up = status.state not in (STATE_ABLETON_CLOSED,)

        if status.state == STATE_PAUSED:
            self.title = self._build_title("idle", today, daily_goal, streak, active=False, time_style=time_style)
            self.status_item.title = "Paused"
        elif status.state == STATE_IDLE_PAUSED:
            self.title = self._build_title("idle", today, daily_goal, streak, active=False, time_style=time_style)
            idle_seconds = int(status.hid_idle_seconds)
            if idle_seconds < 60:
                idle_label = f"{idle_seconds}s"
            else:
                idle_label = f"{max(1, idle_seconds // 60)}m"
            project = status.resume_hint_project or "last project"
            self.status_item.title = f"Idle {idle_label} — {project}"
        elif status.state == STATE_TRACKING and status.project_name:
            self.title = self._build_title("tracking", today, daily_goal, streak, active=True, time_style=time_style)
            self.status_item.title = f"Working on: {status.project_name}"
        elif status.state == STATE_ABLETON_OPEN:
            self.title = self._build_title("open", today, daily_goal, streak, active=False, time_style=time_style)
            self.status_item.title = "Ableton open (no project)"
        elif status.state == STATE_ABLETON_CLOSED:
            self.title = self._build_title("idle", today, daily_goal, streak, active=False, time_style=time_style)
            self.status_item.title = "Ableton not running"
        else:
            self.title = self._build_title("idle", today, daily_goal, streak, active=False, time_style=time_style)
            self.status_item.title = "Idle"
        if status.checked_at and status.message:
            self.status_item.title = status.message
        # Without Accessibility the tracker cannot read Live's project title and
        # records nothing; macOS drops the grant when the app's signature changes.
        needs_accessibility = (ableton_up and status.running and not status.paused
                               and status.state != STATE_TRACKING
                               and "Accessibility permission" in (status.source_error or ""))
        if needs_accessibility:
            self.icon, self._badge_key = None, None
            self.title = f"⚠ {fmt_goal_time(today, None, style=time_style)}"
            self.status_item.title = "Not tracking: allow Tracker in Accessibility settings"

        self.today_item.title = f"Today: {fmt_goal_time(today, daily_goal, style=time_style)}"
        self.yesterday_item.title = f"Yesterday: {fmt_dur(yesterday)}"
        self.week_item.title = f"This week: {fmt_goal_time(week, weekly_goal, style=time_style)}"
        self._update_streak(streak)
        self._update_open_ableton(not ableton_up)
        self._detection_mode = "" if needs_accessibility else self._compute_detection_mode(status)
        self._active_project = self._active_project_info(status, getattr(self, "_deck_model", None))
        self._error_kind = "accessibility" if needs_accessibility else ""
        self._sync_panel("error" if needs_accessibility else "tracking" if status.state == STATE_TRACKING else "idle")

    def _install_panel(self):
        """Attach presentation only after rumps has initialized the native menu."""
        if "unittest" not in sys.modules:
            try:
                pin_status_item_position(self._nsapp.nsstatusitem)
                install_reopen_handler(lambda: self.open_dashboard(None))
            except Exception as exc:
                print(f"[startup] status item setup failed: {exc}", file=sys.stderr)
        try:
            from menubar_panel import MenuBarPanel
            self.panel = MenuBarPanel.attach(
                self._nsapp.nsstatusitem,
                self.open_project_item._menu,
                lambda: self._refresh(None),
                {
                    "tracker": lambda: self.open_dashboard(None),
                    "ableton": lambda: self.open_ableton(None),
                    "accessibility": lambda: self.open_accessibility_settings(None),
                    "retry": lambda: self.retry_tracking(None),
                    "quit": lambda: self.quit_app(None),
                    "deck_open": self.deck_open,
                    "deck_pick": self.deck_pick,
                    "deck_pin": self.deck_pin,
                    "deck_forward": self.deck_forward,
                    "deck_stage": self.deck_stage,
                    "deck_next_save": self.deck_next_save,
                    "deck_next_complete": self.deck_next_complete,
                    "deck_due": self.deck_due,
                    "deck_snooze": self.deck_snooze,
                    "lane_focus": self.lane_focus,
                    "project_next_save": self.project_next_save,
                },
            )
            self._refresh(None)
        except Exception as exc:
            if self.panel is not None:
                self.panel.dispose()
                self.panel = None
            print(f"[panel] using native menu fallback: {exc}", file=sys.stderr)

    def _sync_panel(self, state):
        if self.panel is None:
            return
        try:
            kwargs = dict(
                status=self.status_item.title,
                today=self.today_item.title,
                week=self.week_item.title,
                run=self.streak_item.title,
                show_open_ableton=self._show_open_ableton,
                state=state,
                deck=getattr(self, "_deck_model", None),
            )
            detection_mode = getattr(self, "_detection_mode", "")
            if detection_mode:
                kwargs["detection_mode"] = detection_mode
            active_project = getattr(self, "_active_project", None)
            if active_project is not None:
                kwargs["active_project"] = active_project
            error_kind = getattr(self, "_error_kind", "") if state == "error" else ""
            if error_kind:
                kwargs["error_kind"] = error_kind
            self.panel.update(**kwargs)
        except Exception as exc:
            self.panel.dispose()
            self.panel = None
            print(f"[panel] using native menu fallback: {exc}", file=sys.stderr)

    def _check_notifications(
        self,
        *,
        today: float,
        week: float,
        weekly_goal: float | None,
        streak: int,
        daily_goal: float | None = None,
    ) -> None:
        now_monotonic = time.monotonic()
        if now_monotonic < self._next_notification_check:
            return
        self._next_notification_check = now_monotonic + NOTIFICATION_CHECK_INTERVAL
        try:
            try:
                pause_token = str(PAUSE_FILE.stat().st_mtime_ns)
            except FileNotFoundError:
                pause_token = None
            status = self.tracker_thread.status()
            self.notification_coordinator.check(
                now=datetime.now(),
                today_seconds=today,
                week_seconds=week,
                weekly_goal_hours=weekly_goal,
                daily_goal_hours=daily_goal,
                pause_token=pause_token,
                ableton_running=status.running and self.tracker_thread.consecutive_failures == 0,
                tracker_status=status,
                streak_days=streak,
                deliver=self._deliver_notification,
                open_project=lambda key: self._open_route("project/" + urllib.parse.quote(key, safe="")),
            )
        except Exception as exc:
            print(f"[notifications] check error: {exc}", file=sys.stderr)

    @staticmethod
    def _deliver_notification(notification: NotificationMessage) -> None:
        packaged = APP_DIR.parent / "Tracker Notifications.app" / "Contents" / "MacOS" / "tracker-notify"
        development = APP_DIR / "dist" / "Tracker.app" / "Contents" / "Resources" / "Tracker Notifications.app" / "Contents" / "MacOS" / "tracker-notify"
        sender = packaged if packaged.exists() else development
        if not sender.exists():
            raise RuntimeError("Build Tracker.app to enable Tracker notifications")
        args = [str(sender), notification.title, notification.subtitle, notification.message]
        if notification.category:
            args += [notification.category, notification.day]
        result = subprocess.run(args,
                                timeout=15, capture_output=True, text=True)
        if result.returncode:
            raise RuntimeError(result.stderr.strip() or f"Tracker notification sender exited {result.returncode}")

    def _build_title(
        self,
        state: str,
        seconds: float,
        goal: float | None,
        streak: int,
        active: bool,
        time_style: str | None = None,
    ) -> str:
        style = _menubar_time_format() if time_style is None else time_style
        time_str = fmt_goal_time(seconds, None, style=style)
        progress = seconds / (goal * 3600) if goal and goal > 0 else 0.0
        if self._set_badge(state, progress):
            return time_str
        return f"{BADGE_GLYPHS[state]} {time_str}"

    def _set_badge(self, state: str, progress: float) -> bool:
        """Swap the status icon only when the drawn badge changes; False means use glyphs."""
        key = (state, round(min(max(progress, 0.0), 1.0) * BADGE_STEPS))
        if getattr(self, "_badge_key", None) == key:
            return True
        path = BADGE_DIR / f"{key[0]}-{key[1]}-{bytes(BADGE_ACCENT).hex()}.png"
        try:
            if not path.exists():
                BADGE_DIR.mkdir(parents=True, exist_ok=True)
                tmp = path.with_suffix(".tmp")
                tmp.write_bytes(render_badge_png(key[0], key[1] / BADGE_STEPS))
                tmp.replace(path)
            self.template = state != "tracking"
            self.icon = str(path)
        except Exception as exc:
            print(f"[badge] falling back to glyph title: {exc}", file=sys.stderr)
            self._badge_key = None
            self.icon = None
            return False
        self._badge_key = key
        return True

    def _update_streak(self, streak: int):
        if streak > 0:
            day_word = "day" if streak == 1 else "days"
            self.streak_item.title = f"Streak: {streak} {day_word}"
        else:
            self.streak_item.title = "Streak: —"

    def _update_open_ableton(self, show: bool):
        self._show_open_ableton = show
        native_item = getattr(self.open_ableton_item, "_menuitem", None)
        if native_item is not None:
            native_item.setHidden_(not show)

    def open_ableton(self, _):
        app_path = _find_ableton_app()
        if app_path:
            subprocess.Popen(
                ["open", "-a", app_path],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
        else:
            subprocess.Popen(
                ["open", "-a", "Ableton Live"],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )

    def open_dashboard(self, _):
        self.dashboard.open()

    def open_accessibility_settings(self, _=None):
        subprocess.Popen(
            ["open", "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )

    def retry_tracking(self, _=None):
        try:
            self.tracker_thread.poll_now(paused=PAUSE_FILE.exists())
        except Exception as exc:
            print(f"[retry] poll failed: {exc}", file=sys.stderr)
        self._refresh(None)

    def _native_window_available(self) -> bool:
        if self.dashboard.proc is not None and self.dashboard.proc.poll() is None:
            return True
        if not DASHBOARD_WINDOW_SCRIPT.exists():
            return False
        return importlib.util.find_spec("webview") is not None

    def _open_route(self, route: str) -> None:
        if self._native_window_available():
            try:
                _write_window_route(route)
                self.dashboard.open()
                return
            except Exception as exc:
                print(f"[dashboard] native window failed, falling back to browser: {exc}", file=sys.stderr)
        import webbrowser
        self.dashboard.start_server()
        webbrowser.open(f"{DASHBOARD_URL}/#{route}")

    def customize_projects(self, _):
        self._open_route("settings-projects")

    def _refresh_projects(self):
        now = time.monotonic()
        if now >= self._next_project_refresh:
            self._next_project_refresh = now + 30
            self.project_catalog.refresh_async()
        snapshot = self.project_catalog.take_snapshot()
        if snapshot is None or snapshot == self._project_snapshot:
            return
        self._project_snapshot = snapshot
        menu = self.open_project_item
        menu.clear()
        # Explicit keys avoid collisions with headings or identically named sets.
        def add(parent, key, title, path=None):
            item = rumps.MenuItem(title, callback=(lambda _: self._open_project(path)) if path else None)
            parent[key] = item
        menu.add(rumps.MenuItem("Recent"))
        recent_items = snapshot["recent"]
        name_counts = {}
        for project in recent_items:
            name_counts[project["name"]] = name_counts.get(project["name"], 0) + 1
        for index, project in enumerate(recent_items):
            if project["path"]:
                label = project["name"]
                if name_counts.get(project["name"], 0) > 1:
                    folder_name = Path(project["path"]).parent.name
                    if folder_name:
                        label = f"{label} ({folder_name})"
            else:
                label = project["name"] + " (not found)"
            add(menu, f"recent-{index}", label, project["path"])
        if not recent_items:
            menu.add(rumps.MenuItem("No saved projects tracked yet"))
        menu.add(None)
        menu.add(rumps.MenuItem("New from Template"))
        for index, template in enumerate(snapshot.get("templates", [])):
            add(menu, f"template-{index}", template["name"], template["path"])
        if not snapshot.get("templates"):
            menu["template-hint"] = rumps.MenuItem("Choose templates in Customize…", callback=self.customize_projects)
        menu.add(None)
        menu.add(rumps.MenuItem("Pinned Folders"))
        for index, folder in enumerate(snapshot["folders"]):
            item = rumps.MenuItem(folder["label"] + (" (missing)" if folder["missing"] else ""))
            menu[f"folder-{index}"] = item
            if folder["missing"]:
                continue
            for project_index, project in enumerate(folder["projects"]):
                label = os.path.relpath(project["path"], folder["path"])
                add(item, f"set-{project_index}", label, project["path"])
            if not folder["projects"]:
                item.add(rumps.MenuItem("No Live sets found"))
            if folder["more"]:
                item.add(rumps.MenuItem("Showing the 25 newest sets"))
            if folder["warning"]:
                item.add(rumps.MenuItem(folder["warning"]))
        if not snapshot["folders"]:
            menu.add(rumps.MenuItem("Pin folders in Customize…"))
        if snapshot.get("warning"):
            menu.add(rumps.MenuItem(snapshot["warning"]))
        menu.add(None)
        menu.add(rumps.MenuItem("Customize…", callback=self.customize_projects))

    def _run_async_open(self, work, on_success, error_title):
        def _task():
            try:
                result = work()
            except Exception as exc:
                message = str(exc)
                _dispatch_main(lambda: rumps.alert(title=error_title, message=message))
                return

            def _finish():
                try:
                    on_success(result)
                except Exception as exc:
                    rumps.alert(title=error_title, message=str(exc))

            _dispatch_main(_finish)

        if "unittest" in sys.modules:
            _task()
        else:
            threading.Thread(target=_task, daemon=True).start()

    def _open_project(self, path):
        label = Path(path).stem if path else "project"
        self._run_async_open(
            lambda: (path, _find_ableton_app()),
            lambda resolved: open_project(resolved[0], resolved[1]),
            f"Could not open \u201c{label}\u201d",
        )

    # -- On Deck ----------------------------------------------------------

    @staticmethod
    def _db_path():
        import tracker
        return tracker.DB_PATH

    def _compute_detection_mode(self, status) -> str:
        if status is None or status.state in (STATE_PAUSED, STATE_ABLETON_CLOSED):
            return ""
        play_mode = bool(getattr(self.tracker_thread.tracker, "_play_mode", False))
        evidence = (status.evidence_source or "").lower()
        source_err = (status.source_error or "").lower()
        if status.reason == "listening" or "osc" in evidence or status.audio_active or play_mode:
            return "Playback"
        if "playback/audio unavailable" in source_err or (
            status.checked_at and status.state == STATE_TRACKING and not play_mode
        ):
            return "Input fallback"
        return ""

    def _active_project_info(self, status, deck_model):
        name = status.project_name if status is not None else None
        if not name or songs.is_noise(name) or is_phantom_session_name(name):
            return None
        key = songs.song_key(name)
        if not key:
            return None
        deck_song = (deck_model or {}).get("deck")
        deck_key = deck_song.get("key") if deck_song else None
        if key == deck_key:
            return None
        lookup = getattr(self, "_song_lookup", None) or {}
        if key in lookup:
            title, next_task = lookup[key]
        else:
            title, next_task = songs.display_title(name), ""
        return {"key": key, "title": title, "next_task": next_task}

    def _build_deck_model(self):
        """Display-only snapshot for the panel; None hides the section on failure."""
        try:
            db_path = self._db_path()
            all_songs = songs.load_songs(db_path)
            self._song_lookup = {
                s["key"]: (songs.song_title(s), s.get("next_task") or "")
                for s in all_songs
            }
            model = songs.lanes_model(db_path)
            now_lane = model.get("now_lane", "produce")
            lanes = model.get("lanes") or []
            active = next((lane for lane in lanes if lane.get("key") == now_lane), None)
            if active is None and lanes:
                active = lanes[0]
            now_label = active["label"] if active else now_lane.capitalize()
            deck_song = active.get("deck") if active else None
            if deck_song is not None:
                deck_song = dict(deck_song)
                full_song = next((s for s in all_songs if s["key"] == deck_song.get("key")), None)
                if full_song is not None:
                    deck_song.setdefault("stage_key", full_song["stage"])
                    deck_song["planned"] = bool(full_song.get("planned") and not full_song.get("files"))
                    col_fn = getattr(songs, "column_of", None)
                    fwd_fn = getattr(songs, "forward_step", None)
                    if callable(col_fn) and callable(fwd_fn):
                        col = col_fn(full_song)
                        step = fwd_fn(col)
                        deck_song["column"] = col
                        deck_song["forward_label"] = step["label"] if step else ""
                    else:
                        deck_song.setdefault("column", now_lane)
                        deck_song.setdefault("forward_label", "")
                else:
                    deck_song.setdefault("planned", False)
            deck_key = deck_song.get("key") if deck_song else None
            sug_list = [
                {
                    "key": s["key"],
                    "title": songs.song_title(s),
                    "stage": s["stage"],
                    "stage_label": songs.STAGE_LABELS.get(s["stage"], s["stage"]),
                    "planned": bool(s.get("planned") and not s.get("files")),
                }
                for s in songs.suggestions(all_songs, date.today(), limit=4)
                if s["key"] != deck_key
            ][:3]
            return {
                "now_lane": now_lane,
                "now_lane_label": now_label,
                "lanes": [
                    {
                        "key": lane["key"],
                        "label": lane["label"],
                        "deck": lane.get("deck"),
                    }
                    for lane in lanes
                ],
                "deck": deck_song,
                "suggestions": sug_list,
            }
        except Exception as exc:
            print(f"[deck] unavailable: {exc}", file=sys.stderr)
            return None

    def _deck_song(self, song_key=None):
        db_path = self._db_path()
        all_songs = songs.load_songs(db_path)
        if song_key is not None:
            return next((s for s in all_songs if s["key"] == song_key), None)
        try:
            model = songs.lanes_model(db_path)
            now_lane = model.get("now_lane", "produce")
            lanes = model.get("lanes") or []
            active = next((lane for lane in lanes if lane.get("key") == now_lane), None)
            if active is None and lanes:
                active = lanes[0]
            lane_deck = active.get("deck") if active else None
            if lane_deck and lane_deck.get("key"):
                match = next((s for s in all_songs if s["key"] == lane_deck["key"]), None)
                if match is not None:
                    return match
        except Exception:
            pass
        return songs.current_deck(all_songs)

    def _deck_changed(self):
        self._totals_key = None
        self._refresh(None)

    def lane_focus(self, lane):
        songs.set_now_lane(self._db_path(), lane)
        self._deck_changed()

    def _open_song(self, song):
        if song.get("planned") and not song.get("files"):
            route = f"project/{urllib.parse.quote(song['key'], safe='')}"
            self._open_route(route)
            return
        db_path = self._db_path()
        title = songs.song_title(song) if song.get("title") else "the On Deck song"
        self._run_async_open(
            lambda: (resolve_song_path(db_path, song, resolver=resolve_project_path), _find_ableton_app()),
            lambda resolved: open_project(resolved[0], resolved[1]),
            f"Could not open \u201c{title}\u201d" if song.get("title") else "Could not open the On Deck song",
        )

    def deck_pin(self, key):
        """Pin a song On Deck without launching Ableton Live."""
        songs.put_on_deck(self._db_path(), key, snooze_previous_days=None)
        self._deck_changed()

    def deck_pick(self, key):
        songs.put_on_deck(self._db_path(), key, snooze_previous_days=None)
        self._deck_changed()
        song = self._deck_song(key)
        if song:
            self._open_song(song)

    def deck_forward(self, song_key=None):
        song = self._deck_song(song_key)
        if not song:
            return
        col_fn = getattr(songs, "column_of", None)
        col = col_fn(song) if callable(col_fn) else None
        if col is None:
            stage = song.get("stage", "")
            col = "master" if stage == "mastering" else "mix" if stage == "mixing" else "produce"
        if col == "master":
            route = f"project/{urllib.parse.quote(song['key'], safe='')}/release"
            self._open_route(route)
            return
        songs.advance_card(self._db_path(), song["key"])
        self._deck_changed()

    def deck_open(self, song_key=None):
        song = self._deck_song(song_key)
        if song:
            self._open_song(song)

    def deck_stage(self, stage, song_key=None):
        song = self._deck_song(song_key)
        if song:
            songs.set_stage(self._db_path(), song["key"], stage)
            self._deck_changed()

    def deck_next_save(self, text, song_key=None):
        song = self._deck_song(song_key)
        if song:
            songs.set_next_task(self._db_path(), song["key"], text)
            self._deck_changed()

    def deck_next_complete(self, song_key=None):
        song = self._deck_song(song_key)
        if song:
            songs.complete_next_task(self._db_path(), song["key"])
            self._deck_changed()

    def deck_due(self, days, song_key=None):
        song = self._deck_song(song_key)
        if song:
            value = (date.today() + timedelta(days=days)).isoformat() if days else ""
            songs.set_due_date(self._db_path(), song["key"], value)
            self._deck_changed()

    def deck_snooze(self, days, song_key=None):
        song = self._deck_song(song_key)
        if song:
            songs.snooze_deck(self._db_path(), days, key=song["key"])
            self._deck_changed()

    def project_next_save(self, song_key, text):
        if not song_key:
            return
        songs.set_next_task(self._db_path(), song_key, text)
        self._deck_changed()

    def toggle_pause(self, sender):
        if PAUSE_FILE.exists():
            PAUSE_FILE.unlink()
            sender.title = "Pause tracking"
            self.tracker_thread.poll_now(paused=False)
        else:
            PAUSE_FILE.parent.mkdir(parents=True, exist_ok=True)
            PAUSE_FILE.touch()
            sender.title = "Resume tracking"
            self.tracker_thread.poll_now(paused=True)
        self._refresh(None)

    def quit_app(self, _):
        if self.panel is not None:
            self.panel.dispose()
        self.tracker_thread.stop()
        self.dashboard.stop()
        rumps.quit_application()


if __name__ == "__main__":
    instance_lock = acquire_instance_lock()
    if instance_lock is None:
        if os.environ.get("ABLETON_TRACKER_OPEN_WINDOW") == "1":
            DashboardProcess().open()
        print("Tracker is already running; ignoring duplicate launch.")
        sys.exit(0)
    app = AbletonTrackerApp()
    signal.signal(signal.SIGTERM, lambda *args: app.quit_app(None))
    try:
        app.run()
    finally:
        app.tracker_thread.stop()
        app.dashboard.stop()
