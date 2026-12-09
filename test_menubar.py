import os
import sys
import tempfile
import time
import unittest
from datetime import date, timedelta
from dataclasses import replace
from pathlib import Path
from unittest.mock import patch, MagicMock

# Provide a stable rumps mock module so menubar.py can import cleanly.
class _RumpsApp:
    def __init__(self, *args, **kwargs):
        pass

    def run(self):
        pass

class _RumpsMenuItem:
    def __init__(self, title, callback=None, key=None):
        self.title = title
        self.callback = callback
        self.key = key
        self.children = []

    def add(self, item):
        self.children.append(item)

    def clear(self):
        self.children.clear()

    def set_callback(self, callback):
        self.callback = callback

class _RumpsTimer:
    def __init__(self, callback, interval):
        self.callback = callback
        self.interval = interval

    def start(self):
        pass

    def stop(self):
        pass

class _RumpsModule:
    App = _RumpsApp
    MenuItem = _RumpsMenuItem
    Timer = _RumpsTimer

    @staticmethod
    def quit_application():
        pass

    def __getattr__(self, name):
        raise AttributeError(name)

sys.modules["rumps"] = _RumpsModule()

import menubar
from menubar import (
    fmt_dur,
    fmt_plain,
    fmt_quarter,
    fmt_goal_time,
    today_seconds,
    TrackerThread,
    DashboardProcess,
    AbletonTrackerApp,
    PAUSE_FILE,
    TRACKER_WAKE_INTERVAL,
    APP_DIR,
    DASHBOARD_WINDOW_SCRIPT,
    acquire_instance_lock,
)
import dashboard_window
import tracker


class SingleInstanceTests(unittest.TestCase):
    def test_second_lock_is_rejected_until_first_is_closed(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            lock_path = Path(tmpdir) / "tracker-app.lock"
            first = acquire_instance_lock(lock_path)
            self.assertIsNotNone(first)
            try:
                self.assertIsNone(acquire_instance_lock(lock_path))
            finally:
                first.close()

            replacement = acquire_instance_lock(lock_path)
            self.assertIsNotNone(replacement)
            replacement.close()


# ---------------------------------------------------------------------------
# fmt_dur / fmt_quarter — pure functions
# ---------------------------------------------------------------------------

class FmtDurTests(unittest.TestCase):
    def test_zero_seconds(self):
        self.assertEqual(fmt_dur(0), "0m")

    def test_less_than_60_seconds(self):
        self.assertEqual(fmt_dur(30), "0m")
        self.assertEqual(fmt_dur(59), "0m")

    def test_exactly_1_minute(self):
        self.assertEqual(fmt_dur(60), "1m")

    def test_minutes_only(self):
        self.assertEqual(fmt_dur(120), "2m")
        self.assertEqual(fmt_dur(3540), "59m")

    def test_hours_and_minutes(self):
        self.assertEqual(fmt_dur(3600), "1h 0m")
        self.assertEqual(fmt_dur(3660), "1h 1m")
        self.assertEqual(fmt_dur(7200), "2h 0m")
        self.assertEqual(fmt_dur(9000), "2h 30m")

class FmtQuarterTests(unittest.TestCase):
    def test_zero_seconds(self):
        self.assertEqual(fmt_quarter(0), "")

    def test_below_one_quarter(self):
        self.assertEqual(fmt_quarter(100), "")
        self.assertEqual(fmt_quarter(449), "")

    def test_one_quarter_at_15_min(self):
        self.assertEqual(fmt_quarter(900), "\u00bc")

    def test_half_at_30_min(self):
        self.assertEqual(fmt_quarter(1800), "\u00bd")

    def test_three_quarters_at_45_min(self):
        self.assertEqual(fmt_quarter(2700), "\u00be")

    def test_one_hour(self):
        self.assertEqual(fmt_quarter(3600), "1")

    def test_one_and_half_hours(self):
        self.assertEqual(fmt_quarter(5400), "1\u00bd")

    def test_one_and_three_quarters(self):
        self.assertEqual(fmt_quarter(6300), "1\u00be")

    def test_two_hours(self):
        self.assertEqual(fmt_quarter(7200), "2")

    def test_two_and_a_quarter(self):
        self.assertEqual(fmt_quarter(8100), "2\u00bc")

    def test_banker_rounding_down_at_half_quarter(self):
        # 675 / 900 = 0.75 -> round(0.75) = 1 -> 1/4
        self.assertEqual(fmt_quarter(675), "\u00bc")


class FmtPlainAndGoalTests(unittest.TestCase):
    def test_fmt_plain_formats_clean_hours_and_minutes(self):
        self.assertEqual(fmt_plain(0), "0m")
        self.assertEqual(fmt_plain(59), "0m")
        self.assertEqual(fmt_plain(60), "1m")
        self.assertEqual(fmt_plain(2700), "45m")
        self.assertEqual(fmt_plain(3600), "1h")
        self.assertEqual(fmt_plain(5400), "1h 30m")
        self.assertEqual(fmt_plain(6300), "1h 45m")
        self.assertEqual(fmt_plain(7200), "2h")

    def test_fmt_goal_time_plain_and_quarter_styles(self):
        self.assertEqual(fmt_goal_time(5400, None), "1h 30m")
        self.assertEqual(fmt_goal_time(3600, 3.0), "1h/3h")
        self.assertEqual(fmt_goal_time(0, 2.0), "0m/2h")
        self.assertEqual(fmt_goal_time(5400, None, style="quarter"), "1\u00bd")
        self.assertEqual(fmt_goal_time(6300, 3.0, style="quarter"), "1\u00be/3h")
        self.assertEqual(fmt_goal_time(0, None, style="quarter"), "0m")

    def test_menubar_time_format_reads_app_setting_with_plain_fallback(self):
        import dashboard
        with patch.object(dashboard, "get_app_setting", return_value="quarter"):
            self.assertEqual(menubar._menubar_time_format(), "quarter")
        with patch.object(dashboard, "get_app_setting", return_value=None):
            self.assertEqual(menubar._menubar_time_format(), "plain")
        with patch.object(dashboard, "get_app_setting", side_effect=RuntimeError("db locked")):
            self.assertEqual(menubar._menubar_time_format(), "plain")

# ---------------------------------------------------------------------------
# today_seconds
# ---------------------------------------------------------------------------

class TodaySecondsTests(unittest.TestCase):
    def test_returns_zero_on_exception(self):
        with patch.object(menubar, "day_seconds", side_effect=RuntimeError("boom")):
            result = today_seconds()
        self.assertEqual(result, 0)


class TrackerThreadRunTests(unittest.TestCase):
    def setUp(self):
        for p in [
            patch.object(tracker, "acquire_writer_lock", return_value=MagicMock()),
            patch.object(tracker, "setup_db"),
            patch.object(tracker, "close_stale_open_sessions", return_value=0),
            patch.object(tracker.Tracker, "maybe_run_cleanup"),
        ]:
            p.start()
            self.addCleanup(p.stop)
        self.thread = TrackerThread()
        self.thread.tracker = MagicMock()

    def test_run_delegates_to_tracker_run(self):
        self.thread.run()
        self.thread.tracker.run.assert_called_once_with(
            stop_event=self.thread._stop_event,
            wake_interval=TRACKER_WAKE_INTERVAL,
            _lock=self.thread._lock,
        )


# ---------------------------------------------------------------------------
# DashboardProcess
# ---------------------------------------------------------------------------

class DashboardProcessTests(unittest.TestCase):
    def setUp(self):
        self.dp = DashboardProcess()

    def test_open_spawns_when_none_exists(self):
        with patch.object(menubar.subprocess, "Popen") as mock_popen:
            mock_popen.return_value.poll.return_value = None
            self.dp.open()
        mock_popen.assert_called_once()

    def test_open_reuses_running_process(self):
        proc = MagicMock()
        proc.poll.return_value = None
        self.dp.proc = proc
        with patch.object(menubar.subprocess, "Popen") as mock_popen:
            self.dp.open()
        mock_popen.assert_not_called()

    def test_open_restarts_dead_process(self):
        proc = MagicMock()
        proc.poll.return_value = 0
        self.dp.proc = proc
        with patch.object(menubar.subprocess, "Popen") as mock_popen:
            self.dp.open()
        mock_popen.assert_called_once()

    def test_stop_terminates_running(self):
        proc = MagicMock()
        proc.poll.return_value = None
        self.dp.proc = proc
        self.dp.stop()
        proc.terminate.assert_called_once()

    def test_open_passes_correct_args(self):
        with patch.object(menubar.subprocess, "Popen") as mock_popen:
            self.dp.open()
        args = mock_popen.call_args[0][0]
        self.assertEqual(args[0], sys.executable)
        self.assertEqual(args[1], str(DASHBOARD_WINDOW_SCRIPT))
        self.assertEqual(args[2], "tracker")
        self.assertEqual(mock_popen.call_args[1]["cwd"], APP_DIR)


# ---------------------------------------------------------------------------
# AbletonTrackerApp tests
# ---------------------------------------------------------------------------

class _AppTestBase(unittest.TestCase):
    """Shared setUp / tearDown for AbletonTrackerApp tests."""

    def setUp(self):
        # Prevent Tracker.__init__ from hitting the real DB / filesystem.
        self._route_tmpdir = tempfile.TemporaryDirectory()
        self._route_file = Path(self._route_tmpdir.name) / "window-route"
        self._patchers = [
            patch.object(menubar.AbletonTrackerApp, "_refresh_projects"),
            patch.object(menubar, "yesterday_seconds", return_value=0),
            patch.object(menubar, "_menubar_time_format", return_value="plain", create=True),
            patch.object(menubar, "WINDOW_ROUTE_PATH", self._route_file, create=True),
            patch.object(dashboard_window, "WINDOW_ROUTE_PATH", self._route_file, create=True),
            patch.object(tracker, "acquire_writer_lock", return_value=MagicMock()),
            patch.object(tracker, "setup_db"),
            patch.object(tracker, "close_stale_open_sessions", return_value=0),
            patch.object(tracker.Tracker, "maybe_run_cleanup"),
        ]
        for p in self._patchers:
            p.start()

        # Don't actually launch a thread.
        self._thread_start = patch.object(TrackerThread, "start")
        self._thread_start.start()

        # Don't create real rumps Timer objects.
        self._timer_patch = patch.object(menubar.rumps, "Timer")
        self._timer_patch.start()

    def tearDown(self):
        self._timer_patch.stop()
        self._thread_start.stop()
        for p in reversed(self._patchers):
            p.stop()
        self._route_tmpdir.cleanup()


class AbletonTrackerAppPauseTests(_AppTestBase):
    def setUp(self):
        self._tmpdir = tempfile.TemporaryDirectory()
        self._pause_dir = Path(self._tmpdir.name) / ".ableton_tracker"
        self._pause_file = self._pause_dir / "paused"
        self._pause_patch = patch.object(menubar, "PAUSE_FILE", self._pause_file)
        self._pause_patch.start()
        super().setUp()
        self.app = AbletonTrackerApp()
        self.app._refresh = MagicMock()
        self.app.tracker_thread.poll_now = MagicMock()

    def tearDown(self):
        super().tearDown()
        self._pause_patch.stop()
        self._tmpdir.cleanup()

    def test_toggle_pause_creates_pause_file(self):
        self.assertFalse(self._pause_file.exists())
        sender = MagicMock()
        self.app.toggle_pause(sender)
        self.assertTrue(self._pause_file.exists())
        self.app._refresh.assert_called_once_with(None)

    def test_toggle_pause_removes_pause_file(self):
        self._pause_dir.mkdir(parents=True, exist_ok=True)
        self._pause_file.touch()
        sender = MagicMock()
        self.app.toggle_pause(sender)
        self.assertFalse(self._pause_file.exists())
        self.app._refresh.assert_called_once_with(None)

    def test_toggle_pause_calls_poll_now_paused_then_unpaused(self):
        self.app.tracker_thread.poll_now = MagicMock()
        sender = MagicMock()

        # First toggle: not paused → pause it
        self.app.toggle_pause(sender)
        self.app.tracker_thread.poll_now.assert_called_once_with(paused=True)

        # Second toggle: paused → unpause
        self.app.tracker_thread.poll_now.reset_mock()
        self.app.toggle_pause(sender)
        self.app.tracker_thread.poll_now.assert_called_once_with(paused=False)


class AbletonTrackerAppRefreshTests(_AppTestBase):
    def setUp(self):
        self._tmpdir = tempfile.TemporaryDirectory()
        self._pause_dir = Path(self._tmpdir.name) / ".ableton_tracker"
        self._pause_file = self._pause_dir / "paused"
        self._pause_patch = patch.object(menubar, "PAUSE_FILE", self._pause_file)
        self._pause_patch.start()
        super().setUp()
        self.app = AbletonTrackerApp()
        # Replace status on the tracker_thread with a mock so we can control responses.
        self.app.tracker_thread.status = MagicMock()
        # Set error state attributes on the underlying tracker (read-only properties).
        self.app.tracker_thread.tracker._consecutive_failures = 0
        self.app.tracker_thread.tracker._last_error = None

    def tearDown(self):
        super().tearDown()
        self._pause_patch.stop()
        self._tmpdir.cleanup()

    def _make_status(self, state, project_name=None, resume_hint_project=None,
                     hid_idle_seconds=0.0):
        s = tracker.TrackerStatus()
        return replace(s,
                       state=state,
                       project_name=project_name,
                       resume_hint_project=resume_hint_project,
                       hid_idle_seconds=hid_idle_seconds)

    def _touch_pause(self):
        self._pause_dir.mkdir(parents=True, exist_ok=True)
        self._pause_file.touch()

    def test_notifications_receive_daily_goal_and_manual_pause_status(self):
        self._touch_pause()
        self.app.notification_coordinator = MagicMock()
        self.app._next_notification_check = 0
        self.app.tracker_thread.status.return_value = replace(
            tracker.TrackerStatus(), state=tracker.STATE_PAUSED, running=True
        )
        self.app._check_notifications(today=7200, week=9000, weekly_goal=10,
                                      daily_goal=2, streak=3)
        values = self.app.notification_coordinator.check.call_args.kwargs
        self.assertEqual(values["daily_goal_hours"], 2)
        self.assertEqual(values["pause_token"], str(self._pause_file.stat().st_mtime_ns))
        self.assertTrue(values["ableton_running"])
        self.assertIs(values["tracker_status"], self.app.tracker_thread.status.return_value)
        self.app._check_notifications(today=7200, week=9000, weekly_goal=10,
                                      daily_goal=2, streak=3)
        self.assertEqual(self.app.notification_coordinator.check.call_count, 1)

    def test_refresh_shows_paused(self):
        self._touch_pause()
        self.app.tracker_thread.status.return_value = self._make_status(
            tracker.STATE_PAUSED)
        with patch.object(menubar, "day_seconds", return_value=0):
            self.app._refresh(None)
        self.assertNotIn("Resume tracking", [item.title for item in self.app.menu if item])
        self.assertEqual(self.app.status_item.title, "Paused")

    def test_refresh_shows_idle_paused(self):
        self._touch_pause()
        self.app.tracker_thread.status.return_value = self._make_status(
            tracker.STATE_IDLE_PAUSED,
            resume_hint_project="My Song",
            hid_idle_seconds=45)
        with patch.object(menubar, "day_seconds", return_value=0):
            self.app._refresh(None)
        self.assertIn("Idle 45s", self.app.status_item.title)
        self.assertIn("My Song", self.app.status_item.title)

    def test_refresh_idle_paused_seconds_label(self):
        self._touch_pause()
        self.app.tracker_thread.status.return_value = self._make_status(
            tracker.STATE_IDLE_PAUSED,
            resume_hint_project="Song",
            hid_idle_seconds=120)
        with patch.object(menubar, "day_seconds", return_value=0):
            self.app._refresh(None)
        self.assertIn("2m", self.app.status_item.title)

    def test_refresh_shows_tracking(self):
        self.app.tracker_thread.status.return_value = self._make_status(
            tracker.STATE_TRACKING, project_name="Real Song")
        with patch.object(menubar, "day_seconds", return_value=0):
            self.app._refresh(None)
        self.assertIn("Real Song", self.app.status_item.title)

    def test_refresh_shows_ableton_open(self):
        self.app.tracker_thread.status.return_value = self._make_status(
            tracker.STATE_ABLETON_OPEN)
        with patch.object(menubar, "day_seconds", return_value=0):
            self.app._refresh(None)
        self.assertIn("Ableton open", self.app.status_item.title)

    def test_refresh_shows_ableton_closed(self):
        self.app.tracker_thread.status.return_value = self._make_status(
            tracker.STATE_ABLETON_CLOSED)
        with patch.object(menubar, "day_seconds", return_value=0):
            self.app._refresh(None)
        self.assertIn("Ableton not running", self.app.status_item.title)

    def test_refresh_flags_missing_accessibility_permission(self):
        # A rebuilt/re-signed app loses its Accessibility grant; that must read as
        # "not tracking", never as a neutral "Ableton open (no verified project)".
        for state in (tracker.STATE_ABLETON_OPEN, tracker.STATE_IDLE_PAUSED):
            with self.subTest(state=state):
                self.app.tracker_thread.status.return_value = replace(
                    tracker.TrackerStatus(), state=state, running=True, checked_at=1.0,
                    message="Ableton open (no verified project)",
                    source_error="Accessibility permission is unavailable")
                with patch.object(menubar, "day_seconds", return_value=0):
                    self.app._refresh(None)
                self.assertTrue(self.app.title.startswith("⚠"))
                self.assertEqual(self.app.status_item.title,
                                 "Not tracking: allow Tracker in Accessibility settings")

    def test_refresh_manual_pause_wins_over_stale_accessibility_error(self):
        self._touch_pause()
        self.app.tracker_thread.status.return_value = replace(
            tracker.TrackerStatus(), state=tracker.STATE_PAUSED, paused=True, running=True,
            source_error="Accessibility permission is unavailable")
        with patch.object(menubar, "day_seconds", return_value=0):
            self.app._refresh(None)
        self.assertEqual(self.app.status_item.title, "Paused")

    def test_refresh_ignores_accessibility_error_when_ableton_closed(self):
        self.app.tracker_thread.status.return_value = replace(
            tracker.TrackerStatus(), state=tracker.STATE_ABLETON_CLOSED, running=False,
            source_error="Accessibility permission is unavailable")
        with patch.object(menubar, "day_seconds", return_value=0):
            self.app._refresh(None)
        self.assertEqual(self.app.status_item.title, "Ableton not running")

    def test_refresh_shows_error(self):
        self.app.tracker_thread.tracker._consecutive_failures = 3
        self.app.tracker_thread.tracker._last_error = "Something broke badly"
        with patch.object(menubar, "day_seconds", return_value=1800), \
             patch.object(menubar, "production_run_days", return_value=0), \
             patch.object(menubar, "_get_default_goals", return_value=(None, None)):
            self.app._refresh(None)
        self.assertEqual(self.app.title, "\u26a0 30m")
        self.assertIn("Error (3): Something broke badly", self.app.status_item.title)
        self.assertIn("Today: 30m", self.app.today_item.title)

    def test_refresh_today_item_formatted(self):
        self.app.tracker_thread.status.return_value = self._make_status(
            tracker.STATE_TRACKING, project_name="Song")
        with patch.object(menubar, "day_seconds", return_value=3660), \
             patch.object(menubar, "_get_default_goals", return_value=(None, None)):
            self.app._refresh(None)
        self.assertIn("1", self.app.today_item.title)

    def test_refresh_title_includes_plain_time(self):
        self.app.tracker_thread.status.return_value = self._make_status(
            tracker.STATE_TRACKING, project_name="Song")
        with patch.object(menubar, "day_seconds", return_value=5400):
            self.app._refresh(None)
        self.assertIn("1h 30m", self.app.title)

    def test_refresh_title_includes_quarter_when_enabled(self):
        self.app.tracker_thread.status.return_value = self._make_status(
            tracker.STATE_TRACKING, project_name="Song")
        with patch.object(menubar, "_menubar_time_format", return_value="quarter"), \
             patch.object(menubar, "day_seconds", return_value=5400):
            self.app._refresh(None)
        self.assertIn("1\u00bd", self.app.title)

    def test_refresh_title_omits_streak_while_tracking(self):
        self.app.tracker_thread.status.return_value = self._make_status(
            tracker.STATE_TRACKING, project_name="Song")
        with patch.object(menubar, "day_seconds", return_value=5400), \
             patch.object(menubar, "production_run_days", return_value=7):
            self.app._refresh(None)
        self.assertEqual(self.app.title, "1h 30m")
        self.assertEqual(self.app._badge_key[0], "tracking")
        self.assertEqual(self.app.streak_item.title, "Streak: 7 days")

    def test_badge_progress_follows_daily_goal_and_icon_is_reused(self):
        self.app.tracker_thread.status.return_value = self._make_status(
            tracker.STATE_TRACKING, project_name="Song")
        with tempfile.TemporaryDirectory() as tmp, \
             patch.object(menubar, "BADGE_DIR", Path(tmp)), \
             patch.object(menubar, "day_seconds", return_value=3600), \
             patch.object(menubar, "_get_default_goals", return_value=(2.0, None)):
            self.app._refresh(None)
            first_icon = self.app.icon
            self.app._refresh(None)
            self.assertEqual(self.app._badge_key, ("tracking", 12))
            self.assertIs(self.app.icon, first_icon)
            self.assertFalse(self.app.template)

    def test_badge_idle_states_use_template_icon(self):
        self.app.tracker_thread.status.return_value = self._make_status(
            tracker.STATE_ABLETON_CLOSED)
        with tempfile.TemporaryDirectory() as tmp, \
             patch.object(menubar, "BADGE_DIR", Path(tmp)), \
             patch.object(menubar, "day_seconds", return_value=0):
            self.app._refresh(None)
        self.assertEqual(self.app._badge_key[0], "idle")
        self.assertTrue(self.app.template)

    def test_badge_write_failure_falls_back_to_glyph(self):
        self.app.tracker_thread.status.return_value = self._make_status(
            tracker.STATE_TRACKING, project_name="Song")
        with patch.object(menubar, "BADGE_DIR", Path("/dev/null/nope")), \
             patch.object(menubar, "day_seconds", return_value=5400):
            self.app._refresh(None)
        self.assertEqual(self.app.title, "● 1h 30m")

    def test_badge_png_is_valid(self):
        import struct, zlib
        for state in ("tracking", "open", "idle"):
            for progress in (-1, 0, 0.5, 3):
                data = menubar.render_badge_png(state, progress)
                self.assertEqual(data[:8], b"\x89PNG\r\n\x1a\n")
                self.assertEqual(struct.unpack(">II", data[16:24]), (40, 40))
                idat = data[data.index(b"IDAT") + 4:data.index(b"IEND") - 8]
                self.assertEqual(len(zlib.decompress(idat)), 40 * (1 + 40 * 4))

    def test_refresh_title_omits_daily_goal(self):
        self.app.tracker_thread.status.return_value = self._make_status(
            tracker.STATE_TRACKING, project_name="Song")
        with patch.object(menubar, "day_seconds", return_value=7200), \
             patch.object(menubar, "_get_default_goals", return_value=(2.0, None)):
            self.app._refresh(None)
        self.assertNotIn("✓", self.app.title)
        self.assertNotIn("/2h", self.app.title)

    def test_refresh_title_no_quarter_when_zero(self):
        self.app.tracker_thread.status.return_value = self._make_status(
            tracker.STATE_TRACKING, project_name="Song")
        with patch.object(menubar, "day_seconds", return_value=0):
            self.app._refresh(None)
        self.assertNotIn("\u00bc", self.app.title)
        self.assertNotIn("\u00bd", self.app.title)
        self.assertNotIn("\u00be", self.app.title)


class AbletonTrackerAppQuitTests(_AppTestBase):
    def setUp(self):
        super().setUp()
        self.app = AbletonTrackerApp()

    def test_quit_app_stops_tracker_thread(self):
        self.app.tracker_thread.stop = MagicMock()
        self.app.quit_app(None)
        self.app.tracker_thread.stop.assert_called_once()

    def test_quit_app_stops_dashboard(self):
        self.app.tracker_thread.stop = MagicMock()
        self.app.dashboard.stop = MagicMock()
        self.app.quit_app(None)
        self.app.dashboard.stop.assert_called_once()

    def test_quit_app_calls_rumps_quit(self):
        self.app.tracker_thread.stop = MagicMock()
        self.app.dashboard.stop = MagicMock()
        with patch.object(menubar.rumps, "quit_application") as mock_quit:
            self.app.quit_app(None)
        mock_quit.assert_called_once()


class AbletonTrackerAppInitTests(_AppTestBase):
    def setUp(self):
        self._tmpdir = tempfile.TemporaryDirectory()
        self._pause_dir = Path(self._tmpdir.name) / ".ableton_tracker"
        self._pause_file = self._pause_dir / "paused"
        self._pause_patch = patch.object(menubar, "PAUSE_FILE", self._pause_file)
        self._pause_patch.start()
        super().setUp()

    def tearDown(self):
        super().tearDown()
        self._pause_patch.stop()
        self._tmpdir.cleanup()

    def test_init_clears_old_manual_pause_when_control_is_hidden(self):
        self._pause_dir.mkdir(parents=True, exist_ok=True)
        self._pause_file.touch()
        app = AbletonTrackerApp()
        self.assertFalse(self._pause_file.exists())

    def test_init_omits_manual_pause_control(self):
        app = AbletonTrackerApp()
        self.assertNotIn("Pause tracking", [item.title for item in app.menu if item])

    def test_init_has_no_menu_shortcuts(self):
        app = AbletonTrackerApp()
        self.assertIn("Open Project", [item.title for item in app.menu if item])
        self.assertEqual({item.title: item.key for item in app.menu if item and item.key}, {})


class DeckActionTests(_AppTestBase):
    """On Deck wiring, written before the menubar code.

    Failure modes: a pick without a deck song shows a needless prompt or fails to
    open Live; a swap replaces the deck song without asking, or ignores Cancel;
    an unplugged drive crashes instead of explaining; finishing a task leaves no
    way to name the next one; a broken song query takes down the refresh loop.
    """

    def setUp(self):
        self._tmpdir = tempfile.TemporaryDirectory()
        self.db = Path(self._tmpdir.name) / "sessions.db"
        import sqlite3
        with sqlite3.connect(self.db) as conn:
            conn.execute("""CREATE TABLE sessions (id INTEGER PRIMARY KEY AUTOINCREMENT, project_name TEXT NOT NULL,
                start_time REAL NOT NULL, end_time REAL, active_seconds REAL DEFAULT 0, last_seen_time REAL)""")
            now = time.time()
            for name, hours in (("April 2026 - Prince - 130 bpm Emaj", 5), ("August 2026 - DANCE - 118 bpm", 4)):
                conn.execute("INSERT INTO sessions(project_name,start_time,end_time,active_seconds,last_seen_time) VALUES(?,?,?,?,?)",
                             (name, now - 86400, now - 86400 + hours * 3600, hours * 3600, now - 86400 + hours * 3600))
        conn.close()
        self._db_patch = patch.object(tracker, "DB_PATH", self.db)
        self._db_patch.start()
        super().setUp()
        self.app = AbletonTrackerApp()
        self.app._refresh = MagicMock()
        self.opened = []
        self._open_patch = patch.object(menubar, "open_project", side_effect=lambda path, app: self.opened.append(path))
        self._resolve_patch = patch.object(menubar, "resolve_project_path", side_effect=lambda db, name: f"/sets/{name}.als")
        self._alert = patch.object(menubar.rumps, "alert", create=True, return_value=1)
        self._window = patch.object(menubar.rumps, "Window", create=True)
        for p in (self._open_patch, self._resolve_patch, self._alert, self._window):
            p.start()
        import songs as song_model
        self.songs = song_model
        self.keys = {s["title"]: s["key"] for s in song_model.load_songs(self.db)}

    def tearDown(self):
        for p in (self._window, self._alert, self._resolve_patch, self._open_patch):
            p.stop()
        super().tearDown()
        self._db_patch.stop()
        self._tmpdir.cleanup()

    def deck(self):
        return self.songs.current_deck(self.songs.load_songs(self.db))

    def test_first_pick_puts_on_deck_and_opens_without_prompt(self):
        self.app.deck_pick(self.keys["April 2026 - Prince - 130 bpm Emaj"])
        self.assertEqual(self.deck()["title"], "April 2026 - Prince - 130 bpm Emaj")
        self.assertEqual(self.opened, ["/sets/April 2026 - Prince - 130 bpm Emaj.als"])
        menubar.rumps.alert.assert_not_called()
        self.app._refresh.assert_called_with(None)

    def test_swap_switches_without_prompt_or_snooze(self):
        self.app.deck_pick(self.keys["April 2026 - Prince - 130 bpm Emaj"])
        self.app.deck_pick(self.keys["August 2026 - DANCE - 118 bpm"])
        menubar.rumps.alert.assert_not_called()
        self.assertEqual(self.deck()["title"], "August 2026 - DANCE - 118 bpm")
        prince = next(s for s in self.songs.load_songs(self.db) if s["title"].startswith("April"))
        self.assertEqual(prince["snoozed_until"], "")

    def test_offline_drive_explains_instead_of_crashing(self):
        menubar.resolve_project_path.side_effect = ValueError("This Live set is no longer available. Check its folder or reconnect the drive.")
        self.app.deck_pick(self.keys["April 2026 - Prince - 130 bpm Emaj"])
        self.assertEqual(self.deck()["title"], "April 2026 - Prince - 130 bpm Emaj")
        message = menubar.rumps.alert.call_args.kwargs["message"]
        self.assertIn("reconnect the drive", message)

    def test_open_falls_back_to_other_song_file_when_open_name_is_missing(self):
        import sqlite3
        now = time.time()
        with sqlite3.connect(self.db) as conn:
            conn.execute(
                "INSERT INTO sessions(project_name,start_time,end_time,active_seconds,last_seen_time) VALUES(?,?,?,?,?)",
                ("April 2026 - Prince - 130 bpm Emaj - Mixing", now - 600, now, 600, now),
            )
            conn.commit()
        menubar.resolve_project_path.side_effect = lambda db, name: (
            f"/sets/{name}.als"
            if name == "April 2026 - Prince - 130 bpm Emaj"
            else (_ for _ in ()).throw(ValueError(f"Could not find {name}"))
        )
        self.app.deck_pick(self.keys["April 2026 - Prince - 130 bpm Emaj"])
        self.assertEqual(self.opened, ["/sets/April 2026 - Prince - 130 bpm Emaj.als"])
        menubar.rumps.alert.assert_not_called()

    def test_next_task_saves_and_completes_without_a_dialog(self):
        key = self.keys["April 2026 - Prince - 130 bpm Emaj"]
        self.app.deck_pick(key)
        self.app.deck_next_save("write verse 2")
        self.assertEqual(self.deck()["next_task"], "write verse 2")
        self.app.deck_next_complete()
        self.assertEqual(self.deck()["next_task"], "")
        menubar.rumps.Window.assert_not_called()
        self.app._refresh.assert_called_with(None)

    def test_due_and_stage_actions(self):
        self.app.deck_pick(self.keys["April 2026 - Prince - 130 bpm Emaj"])
        self.app.deck_due(7)
        self.assertEqual(self.deck()["due_date"], (date.today() + timedelta(days=7)).isoformat())
        self.app.deck_due(0)
        self.assertEqual(self.deck()["due_date"], "")
        self.app.deck_stage("recording")
        self.assertEqual(self.deck()["stage"], "recording")
        self.app.deck_snooze(7)
        self.assertIsNone(self.deck())

    def test_model_failure_hides_deck_instead_of_breaking_refresh(self):
        with patch.object(menubar.songs, "load_songs", side_effect=RuntimeError("boom")):
            self.assertIsNone(self.app._build_deck_model())
        key = self.keys["April 2026 - Prince - 130 bpm Emaj"]
        self.songs.assign_lane(self.db, key, "mix")
        self.songs.set_lane_deck(self.db, key)
        self.songs.set_now_lane(self.db, "mix")

        model = self.app._build_deck_model()
        self.assertEqual(model["now_lane"], "mix")
        self.assertEqual(model["now_lane_label"], "Mix")
        self.assertEqual([(l["key"], l["label"]) for l in model["lanes"]],
                         [("produce", "Produce"), ("mix", "Mix"), ("master", "Master")])
        mix_lane = next(l for l in model["lanes"] if l["key"] == "mix")
        self.assertEqual(mix_lane["deck"]["key"], key)
        self.assertEqual(model["deck"]["key"], key)

    def test_lane_focus_calls_set_now_lane_and_refreshes(self):
        key = self.keys["April 2026 - Prince - 130 bpm Emaj"]
        self.songs.assign_lane(self.db, key, "mix")
        self.songs.set_lane_deck(self.db, key)
        self.app._totals_key = ("cached",)

        with patch.object(menubar.songs, "set_now_lane", wraps=menubar.songs.set_now_lane) as spy:
            self.app.lane_focus("mix")

        spy.assert_called_once_with(self.db, "mix")
        self.assertIsNone(self.app._totals_key)
        self.app._refresh.assert_called_once_with(None)
        self.assertEqual(self.deck()["key"], key)

    def test_install_panel_wires_lane_focus_and_sync_panel_signature(self):
        self.app._nsapp = MagicMock()
        self.app.open_project_item._menu = MagicMock()
        fake_panel = MagicMock()
        with patch("menubar_panel.MenuBarPanel") as mock_panel_cls:
            mock_panel_cls.attach.return_value = fake_panel
            self.app._install_panel()
        actions = mock_panel_cls.attach.call_args[0][3]
        self.assertIn("lane_focus", actions)
        self.assertEqual(actions["lane_focus"], self.app.lane_focus)
        self.assertIn("deck_forward", actions)
        self.assertEqual(actions["deck_forward"], self.app.deck_forward)
        with patch.object(menubar.songs, "set_now_lane", wraps=menubar.songs.set_now_lane) as spy:
            actions["lane_focus"]("master")
        spy.assert_called_once_with(self.db, "master")
        self.app._refresh.assert_called_with(None)

        self.app._deck_model = {"now_lane": "produce", "now_lane_label": "Produce", "lanes": []}
        self.app._show_open_ableton = True
        self.app._sync_panel("tracking")
        fake_panel.update.assert_called_once_with(
            status=self.app.status_item.title,
            today=self.app.today_item.title,
            week=self.app.week_item.title,
            run=self.app.streak_item.title,
            show_open_ableton=True,
            state="tracking",
            deck=self.app._deck_model,
        )

    def test_build_deck_model_includes_forward_label_and_planned(self):
        key = self.keys["April 2026 - Prince - 130 bpm Emaj"]
        self.songs.assign_lane(self.db, key, "mix")
        self.songs.set_lane_deck(self.db, key)
        self.songs.set_now_lane(self.db, "mix")
        with patch.object(menubar.songs, "column_of", return_value="mix", create=True), \
             patch.object(
                 menubar.songs,
                 "forward_step",
                 return_value={"column": "master", "stage": "mastering", "label": "Move to Master \u2192"},
                 create=True,
             ):
            model = self.app._build_deck_model()
        self.assertEqual(model["deck"]["forward_label"], "Move to Master \u2192")
        self.assertEqual(model["deck"]["column"], "mix")
        self.assertFalse(model["deck"]["planned"])

    def test_deck_forward_advances_non_master_song(self):
        key = self.keys["April 2026 - Prince - 130 bpm Emaj"]
        self.app.deck_pick(key)
        self.app._refresh.reset_mock()
        with patch.object(menubar.songs, "column_of", return_value="produce", create=True), \
             patch.object(menubar.songs, "advance_card", create=True) as mock_advance:
            self.app.deck_forward()
        mock_advance.assert_called_once_with(self.db, key)
        self.app._refresh.assert_called_once_with(None)

    def test_deck_forward_at_master_opens_release_route(self):
        key = self.keys["April 2026 - Prince - 130 bpm Emaj"]
        self.app.deck_pick(key)
        with patch.object(menubar.songs, "column_of", return_value="master", create=True), \
             patch.object(menubar.songs, "advance_card", create=True) as mock_advance, \
             patch.object(self.app, "_native_window_available", return_value=True), \
             patch.object(menubar.DashboardProcess, "open") as mock_open:
            self.app.deck_forward()
        mock_advance.assert_not_called()
        mock_open.assert_called_once()
        self.assertTrue(self._route_file.exists())
        import json, urllib.parse
        payload = json.loads(self._route_file.read_text(encoding="utf-8"))
        self.assertEqual(payload["route"], f"project/{urllib.parse.quote(key, safe='')}/release")

    def test_planned_song_open_routes_to_project_page_without_open_project(self):
        planned = {"key": "my new idea", "title": "My New Idea", "planned": True, "files": []}
        with patch.object(self.app, "_native_window_available", return_value=True), \
             patch.object(menubar.DashboardProcess, "open") as mock_open:
            self.app._open_song(planned)
        self.assertEqual(self.opened, [])
        mock_open.assert_called_once()
        import json
        payload = json.loads(self._route_file.read_text(encoding="utf-8"))
        self.assertEqual(payload["route"], "project/my%20new%20idea")


class WindowRouteIPCTests(_AppTestBase):
    """Window route IPC, customize_projects deep link, and route consumption.

    Failure modes: stale route honored; consumed route left on disk and replayed;
    disallowed route injected; customize_projects opens #board instead of
    settings-projects; live watcher skips evaluate_js on arrival.
    """

    def setUp(self):
        super().setUp()
        self.app = AbletonTrackerApp()

    def test_write_and_consume_route_once(self):
        menubar._write_window_route("settings-projects")
        self.assertTrue(self._route_file.exists())
        self.assertEqual(dashboard_window.consume_window_route(), "settings-projects")
        self.assertFalse(self._route_file.exists())
        self.assertIsNone(dashboard_window.consume_window_route())

    def test_stale_or_disallowed_route_is_ignored_and_unlinked(self):
        import json
        self._route_file.write_text(json.dumps({"route": "settings-projects", "at": time.time() - 31}), encoding="utf-8")
        self.assertIsNone(dashboard_window.consume_window_route())
        self.assertFalse(self._route_file.exists())

        self._route_file.write_text(json.dumps({"route": "javascript:alert(1)", "at": time.time()}), encoding="utf-8")
        self.assertIsNone(dashboard_window.consume_window_route())
        self.assertFalse(self._route_file.exists())

        self._route_file.write_text("{bad json", encoding="utf-8")
        self.assertIsNone(dashboard_window.consume_window_route())
        self.assertFalse(self._route_file.exists())

    def test_customize_projects_writes_route_before_opening_native_window(self):
        events = []

        def fake_open(dp):
            events.append(("open", self._route_file.exists()))

        with patch.object(self.app, "_native_window_available", return_value=True), \
             patch.object(menubar.DashboardProcess, "open", fake_open):
            self.app.customize_projects(None)

        self.assertEqual(events, [("open", True)])
        self.assertEqual(dashboard_window.consume_window_route(), "settings-projects")

    def test_customize_projects_browser_fallback_opens_settings_projects_hash(self):
        with patch.object(self.app, "_native_window_available", return_value=False), \
             patch.object(self.app.dashboard, "start_server") as mock_start, \
             patch("webbrowser.open") as mock_browser:
            self.app.customize_projects(None)
        mock_start.assert_called_once()
        mock_browser.assert_called_once_with(f"{menubar.DASHBOARD_URL}/#settings-projects")

    def test_poll_window_route_once_updates_hash_and_activates(self):
        menubar._write_window_route("project/song%20a/release")
        fake_window = MagicMock()
        with patch.object(dashboard_window, "activate_current_app") as mock_act:
            routed = dashboard_window.poll_window_route_once(fake_window)
        self.assertEqual(routed, "project/song%20a/release")
        fake_window.evaluate_js.assert_called_once_with(
            '(() => { const h = "#project/song%20a/release"; '
            'if (location.hash === h) { window.applyLocationView && applyLocationView(); } '
            'else { location.hash = h; } })();'
        )
        mock_act.assert_called_once()
        self.assertFalse(self._route_file.exists())


class PanelTests(unittest.TestCase):
    """Minimal Three Decks Now-lane popover panel contract."""

    def setUp(self):
        import AppKit as AK
        from menubar_panel import MenuBarPanel

        self.AK = AK
        AK.NSApplication.sharedApplication()
        self.status = AK.NSStatusBar.systemStatusBar().statusItemWithLength_(-1)
        self.fallback_menu = AK.NSMenu.alloc().initWithTitle_("Fallback")
        self.project_menu = AK.NSMenu.alloc().initWithTitle_("Open Project")
        self.project_menu.addItem_(AK.NSMenuItem.alloc().initWithTitle_action_keyEquivalent_("Recent", None, ""))
        owner_item = AK.NSMenuItem.alloc().initWithTitle_action_keyEquivalent_("Open Project", None, "")
        owner_item.setSubmenu_(self.project_menu)
        self.fallback_menu.addItem_(owner_item)
        self.status.setMenu_(self.fallback_menu)

        self.calls = []
        self.actions = {
            name: (lambda n: (lambda *args: self.calls.append((n, *args))))(name)
            for name in ("tracker", "ableton", "quit", "deck_open", "deck_next_save", "deck_next_complete", "lane_focus")
        }
        self.panel = MenuBarPanel.attach(self.status, self.project_menu, lambda: self.calls.append(("refresh",)), self.actions)
        self.addCleanup(self._cleanup)

    def _cleanup(self):
        self.panel.dispose()
        self.AK.NSStatusBar.systemStatusBar().removeStatusItem_(self.status)

    def _deck_model(self, now_lane="mix", with_song=True, next_task="Tame vocals"):
        song = {
            "key": "song-1",
            "title": "Midnight Sketch",
            "stage": "Mixing",
            "next_task": next_task,
            "due_value": "",
            "seconds": 3600.0,
        } if with_song else None
        return {
            "now_lane": now_lane,
            "now_lane_label": {"produce": "Produce", "mix": "Mix", "master": "Master"}[now_lane],
            "lanes": [
                {"key": "produce", "label": "Produce", "deck": None},
                {"key": "mix", "label": "Mix", "deck": song if now_lane == "mix" else None},
                {"key": "master", "label": "Master", "deck": song if now_lane == "master" else None},
            ],
            "deck": song,
        }

    def test_update_signature_and_now_lane_deck_layout(self):
        self.panel.update(
            status="Working on: Midnight Sketch",
            today="Today: 1h 20m",
            week="This week: 6h",
            run="Streak: 4 days",
            show_open_ableton=False,
            state="tracking",
            deck=self._deck_model(now_lane="mix", with_song=True, next_task="Tame vocals"),
        )
        self.assertEqual(self.panel.deck_caption.stringValue(), "Now \u00b7 Mix")
        self.assertEqual(self.panel.deck_title_button.title(), "Midnight Sketch")
        self.assertTrue(self.panel.deck_title_button.primary)
        self.assertFalse(self.panel.deck_check_button.isHidden())
        self.assertEqual(self.panel.deck_next_button.title(), "Tame vocals")
        self.assertEqual(self.panel.stats_label.stringValue(), "Today 1h 20m \u00b7 Week 6h \u00b7 4 days streak")
        self.assertEqual(self.panel.tracker_button.title(), "Open Tracker")
        self.assertTrue(self.panel.tracker_button.primary)
        self.assertEqual(self.panel.more_button.title(), "\u22ef")

        # Removed controls are absent.
        for removed in (
            "header", "status_label", "run_caption", "run_label",
            "today_caption", "week_caption", "today_label", "week_label",
            "deck_stage_button", "deck_due_button", "deck_change_button",
            "deck_pick_buttons", "deck_all_button", "project_button",
            "ableton_button", "quit_button", "scroller",
        ):
            self.assertFalse(hasattr(self.panel, removed), f"{removed} should be removed")

        # Panel fits without scrolling.
        self.assertEqual(
            self.panel.popover.contentSize().height,
            self.panel.root.frame().size.height,
        )
        self.assertIs(self.panel.view_controller.view(), self.panel.root)

        # Segmented lane buttons have equal width and highlight current lane.
        widths = [b.frame().size.width for b in self.panel.lane_buttons]
        self.assertEqual(len(widths), 3)
        self.assertEqual(len(set(widths)), 1)
        self.assertEqual([b.title() for b in self.panel.lane_buttons], ["Produce", "Mix", "Master"])
        self.assertEqual([b.primary for b in self.panel.lane_buttons], [False, True, False])

        # Clicking a lane button calls lane_focus with that lane key.
        self.panel.lane_buttons[2].performClick_(None)
        self.assertEqual(self.calls[-1], ("lane_focus", "master"))

        # Clicking deck title calls deck_open; check calls deck_next_complete.
        self.panel.deck_title_button.performClick_(None)
        self.assertEqual(self.calls[-1], ("deck_open",))
        self.panel.deck_check_button.performClick_(None)
        self.assertIn(("deck_next_complete",), self.calls)

    def test_empty_lane_hint_and_focus_order_and_more_menu(self):
        self.panel.update(
            status="Ableton not running",
            today="Today: 0m",
            week="This week: 2h",
            run="Streak: \u2014",
            show_open_ableton=True,
            state="idle",
            deck=self._deck_model(now_lane="produce", with_song=False),
        )
        self.assertEqual(self.panel.deck_caption.stringValue(), "Now \u00b7 Produce")
        self.assertEqual(
            self.panel.deck_empty_button.title(),
            "Nothing on deck in Produce. Pick one in Tracker.",
        )
        self.assertTrue(self.panel.deck_title_button.isHidden())
        self.assertTrue(self.panel.deck_check_button.isHidden())
        self.panel.deck_empty_button.performClick_(None)
        self.assertEqual(self.calls[-1], ("tracker",))

        # Every focus button has an accessibility label and forms a closed key-view ring.
        buttons = self.panel._focus_buttons
        self.assertEqual(
            buttons,
            [
                self.panel.deck_empty_button,
                *self.panel.lane_buttons,
                self.panel.tracker_button,
                self.panel.more_button,
            ],
        )
        for i, btn in enumerate(buttons):
            self.assertTrue(btn.accessibilityLabel())
            self.assertIs(btn.nextKeyView(), buttons[(i + 1) % len(buttons)])

        # More menu includes Open Project, Open Ableton when show_open_ableton=True, and Quit.
        entries_with_ableton = [e[0] for e in self.panel._more_entries() if e is not None]
        self.assertEqual(entries_with_ableton, ["Open Project", "Open Ableton", "Quit"])

        self.panel.update(
            status="Working",
            today="Today: 0m",
            week="This week: 2h",
            run="Streak: \u2014",
            show_open_ableton=False,
            state="tracking",
            deck=self._deck_model(now_lane="produce", with_song=False),
        )
        entries_without_ableton = [e[0] for e in self.panel._more_entries() if e is not None]
        self.assertEqual(entries_without_ableton, ["Open Project", "Quit"])


class PanelForwardTests(unittest.TestCase):
    """Forward button and More menu forward entry on MenuBarPanel."""

    def setUp(self):
        import AppKit as AK
        from menubar_panel import MenuBarPanel

        self.AK = AK
        AK.NSApplication.sharedApplication()
        self.status = AK.NSStatusBar.systemStatusBar().statusItemWithLength_(-1)
        self.fallback_menu = AK.NSMenu.alloc().initWithTitle_("Fallback")
        self.project_menu = AK.NSMenu.alloc().initWithTitle_("Open Project")
        owner_item = AK.NSMenuItem.alloc().initWithTitle_action_keyEquivalent_("Open Project", None, "")
        owner_item.setSubmenu_(self.project_menu)
        self.fallback_menu.addItem_(owner_item)
        self.status.setMenu_(self.fallback_menu)

        self.calls = []
        self.actions = {
            name: (lambda n: (lambda *args, **kwargs: self.calls.append((n, args, kwargs))))(name)
            for name in (
                "tracker", "ableton", "quit", "deck_open", "deck_next_save",
                "deck_next_complete", "lane_focus", "deck_forward", "deck_stage", "deck_snooze", "deck_pick",
            )
        }
        self.panel = MenuBarPanel.attach(self.status, self.project_menu, lambda: None, self.actions)
        self.addCleanup(self._cleanup)

    def _cleanup(self):
        self.panel.dispose()
        self.AK.NSStatusBar.systemStatusBar().removeStatusItem_(self.status)

    def _deck(self, column="mix", forward_label="Move to Master \u2192", with_song=True):
        song = {
            "key": "song-1",
            "title": "Midnight Sketch",
            "stage": "Mixing",
            "stage_key": "mixing",
            "column": column,
            "forward_label": forward_label,
            "next_task": "Tame vocals",
            "due_value": "",
            "seconds": 3600.0,
        } if with_song else None
        return {
            "now_lane": column if column in ("produce", "mix", "master") else "produce",
            "now_lane_label": column.capitalize(),
            "lanes": [
                {"key": "produce", "label": "Produce", "deck": song if column == "produce" else None},
                {"key": "mix", "label": "Mix", "deck": song if column == "mix" else None},
                {"key": "master", "label": "Master", "deck": song if column == "master" else None},
            ],
            "deck": song,
            "suggestions": [{"key": "song-2", "title": "Second Song", "stage": "idea", "stage_label": "Idea"}],
        }

    def test_forward_button_and_more_menu_when_forward_label_present(self):
        self.panel.update(
            status="Working",
            today="Today: 1h",
            week="This week: 2h",
            run="Streak: \u2014",
            show_open_ableton=False,
            state="tracking",
            deck=self._deck(column="mix", forward_label="Move to Master \u2192"),
        )
        self.assertFalse(self.panel.deck_forward_button.isHidden())
        self.assertEqual(self.panel.deck_forward_button.title(), "Move to Master \u2192")
        self.assertIn(self.panel.deck_forward_button, self.panel._focus_buttons)
        self.panel.deck_forward_button.performClick_(None)
        self.assertEqual(self.calls[-1], ("deck_forward", (), {"song_key": "song-1"}))

        labels = [e[0] for e in self.panel._more_entries() if e is not None]
        self.assertIn("Move to Master \u2192", labels)
        self.assertFalse(any(lbl.startswith("Advance to ") for lbl in labels))
        for expected in ("Mark Released", "Snooze On Deck", "Put On Deck", "Open Project", "Quit"):
            self.assertIn(expected, labels)

    def test_forward_button_hidden_without_song_or_forward_label(self):
        self.panel.update(
            status="Idle",
            today="Today: 0m",
            week="This week: 0m",
            run="Streak: \u2014",
            show_open_ableton=False,
            state="idle",
            deck=self._deck(column="mix", forward_label=""),
        )
        self.assertTrue(self.panel.deck_forward_button.isHidden())
        self.assertNotIn(self.panel.deck_forward_button, self.panel._focus_buttons)

        self.panel.update(
            status="Idle",
            today="Today: 0m",
            week="This week: 0m",
            run="Streak: \u2014",
            show_open_ableton=False,
            state="idle",
            deck=self._deck(with_song=False),
        )
        self.assertTrue(self.panel.deck_forward_button.isHidden())


if __name__ == "__main__":
    unittest.main()
