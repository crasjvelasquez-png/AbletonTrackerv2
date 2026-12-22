import hashlib
import json
import os
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from contextlib import closing
from datetime import date, datetime, timedelta
from http.server import HTTPServer
from unittest.mock import patch

import dashboard
import planner
import songs
import tracker


class DashboardCategoryTests(unittest.TestCase):
    def setUp(self):
        fd, path = tempfile.mkstemp(suffix=".db")
        os.close(fd)
        self.db_path = tracker.Path(path)
        self.addCleanup(self._cleanup_db)

        tracker.DB_PATH = self.db_path
        dashboard.DB_PATH = self.db_path
        tracker.setup_db()
        with closing(tracker.sqlite3.connect(tracker.DB_PATH)) as conn:
            dashboard.run_schema_migrations(conn)

    def _cleanup_db(self):
        for suffix in ("", "-shm", "-wal"):
            try:
                (tracker.Path(str(self.db_path) + suffix)).unlink()
            except FileNotFoundError:
                pass

    def test_set_project_category_persists_and_is_returned_by_stats(self):
        created = dashboard.create_category("Production", "#00a6ff")

        with closing(tracker.sqlite3.connect(tracker.DB_PATH)) as conn:
            conn.execute(
                """
                INSERT INTO sessions (project_name, start_time, last_seen_time, end_time, active_seconds)
                VALUES (?, ?, ?, ?, ?)
                """,
                ("Real Song", 100.0, 200.0, 200.0, 100.0),
            )
            conn.commit()

        result = dashboard.set_project_category("Real Song", created["category"]["key"])
        self.assertTrue(result["ok"])
        self.assertEqual(result["category"]["label"], "Production")

        stats = dashboard.get_stats()
        self.assertEqual(stats["projects"][0]["category_key"], created["category"]["key"])
        self.assertEqual(stats["projects"][0]["category_label"], "Production")
        self.assertEqual(stats["projects"][0]["category_color"], "#00A6FF")
        self.assertEqual(stats["recent"][0]["category_key"], created["category"]["key"])

    def test_set_project_category_none_clears_existing_assignment(self):
        created = dashboard.create_category("Mixing", "#8b5a2b")

        with closing(tracker.sqlite3.connect(tracker.DB_PATH)) as conn:
            conn.execute(
                """
                INSERT INTO sessions (project_name, start_time, last_seen_time, end_time, active_seconds)
                VALUES (?, ?, ?, ?, ?)
                """,
                ("Real Song", 100.0, 200.0, 200.0, 100.0),
            )
            conn.commit()

        dashboard.set_project_category("Real Song", created["category"]["key"])
        cleared = dashboard.set_project_category("Real Song", None)

        self.assertTrue(cleared["ok"])
        stats = dashboard.get_stats()
        self.assertIsNone(stats["projects"][0]["category_key"])
        self.assertIsNone(stats["recent"][0]["category_key"])

    def test_create_category_adds_custom_option_and_allows_assignment(self):
        created = dashboard.create_category("Sound Design", "#7c5cff")

        self.assertTrue(created["ok"])
        self.assertEqual(created["category"]["label"], "Sound Design")
        self.assertEqual(created["category"]["color"], "#7C5CFF")

        with closing(tracker.sqlite3.connect(tracker.DB_PATH)) as conn:
            conn.execute(
                """
                INSERT INTO sessions (project_name, start_time, last_seen_time, end_time, active_seconds)
                VALUES (?, ?, ?, ?, ?)
                """,
                ("Custom Song", 100.0, 200.0, 200.0, 100.0),
            )
            conn.commit()

        assigned = dashboard.set_project_category("Custom Song", created["category"]["key"])
        self.assertTrue(assigned["ok"])

        stats = dashboard.get_stats()
        option = next(
            item for item in stats["category_options"]
            if item["key"] == created["category"]["key"]
        )
        self.assertEqual(option["label"], created["category"]["label"])
        self.assertEqual(option["color"], created["category"]["color"])
        self.assertEqual(option["assignment_count"], 1)
        self.assertEqual(stats["custom_category_count"], 1)
        self.assertEqual(stats["projects"][0]["category_label"], "Sound Design")
        self.assertEqual(stats["projects"][0]["category_color"], "#7C5CFF")

    def test_update_category_changes_name_and_color(self):
        created = dashboard.create_category("Sound Design", "#7c5cff")

        updated = dashboard.update_category(
            created["category"]["key"],
            "Vocal Production",
            "#11aa88",
        )

        self.assertTrue(updated["ok"])
        self.assertEqual(updated["category"]["label"], "Vocal Production")
        self.assertEqual(updated["category"]["color"], "#11AA88")

        stats = dashboard.get_stats()
        option = next(
            item for item in stats["category_options"]
            if item["key"] == created["category"]["key"]
        )
        self.assertEqual(option["label"], "Vocal Production")
        self.assertEqual(option["color"], "#11AA88")

    def test_delete_category_clears_project_assignments(self):
        created = dashboard.create_category("Sound Design", "#7c5cff")

        with closing(tracker.sqlite3.connect(tracker.DB_PATH)) as conn:
            conn.execute(
                """
                INSERT INTO sessions (project_name, start_time, last_seen_time, end_time, active_seconds)
                VALUES (?, ?, ?, ?, ?)
                """,
                ("Custom Song", 100.0, 200.0, 200.0, 100.0),
            )
            conn.commit()

        dashboard.set_project_category("Custom Song", created["category"]["key"])
        deleted = dashboard.delete_category(created["category"]["key"])

        self.assertTrue(deleted["ok"])
        self.assertEqual(deleted["cleared_assignments"], 1)

        stats = dashboard.get_stats()
        self.assertFalse(
            any(item["key"] == created["category"]["key"] for item in stats["category_options"])
        )
        self.assertIsNone(stats["projects"][0]["category_key"])

    def test_legacy_seeded_categories_are_purged(self):
        with closing(tracker.sqlite3.connect(tracker.DB_PATH)) as conn:
            dashboard.ensure_category_definitions_table(conn)
            dashboard.ensure_project_category_table(conn)
            conn.execute(
                """
                INSERT INTO category_definitions (key, label, color, updated_at)
                VALUES (?, ?, ?, 0)
                """,
                ("production", "Production", "#00A6FF"),
            )
            conn.execute(
                """
                INSERT INTO project_categories (project_name, category_key, updated_at)
                VALUES (?, ?, 0)
                """,
                ("Legacy Song", "production"),
            )
            conn.commit()
            dashboard.purge_legacy_categories(conn)

        stats = dashboard.get_stats()
        self.assertFalse(any(item["key"] == "production" for item in stats["category_options"]))
        self.assertEqual(stats["custom_category_count"], 0)

    def test_category_table_migration_removes_is_default_column(self):
        with closing(tracker.sqlite3.connect(tracker.DB_PATH)) as conn:
            conn.execute("DROP TABLE IF EXISTS category_definitions")
            conn.execute(
                """
                CREATE TABLE category_definitions (
                    key         TEXT PRIMARY KEY,
                    label       TEXT NOT NULL,
                    color       TEXT NOT NULL,
                    is_default  INTEGER NOT NULL DEFAULT 0,
                    updated_at  INTEGER NOT NULL
                )
                """
            )
            conn.execute(
                """
                INSERT INTO category_definitions (key, label, color, is_default, updated_at)
                VALUES (?, ?, ?, ?, 0)
                """,
                ("custom-mixing", "Mixing", "#11AA88", 0),
            )
            conn.commit()

            dashboard.ensure_category_definitions_table(conn)
            columns = [row[1] for row in conn.execute("PRAGMA table_info(category_definitions)").fetchall()]
            row = conn.execute(
                "SELECT key, label, color, updated_at FROM category_definitions WHERE key = ?",
                ("custom-mixing",),
            ).fetchone()

        self.assertEqual(columns, ["key", "label", "color", "updated_at"])
        self.assertEqual(tuple(row), ("custom-mixing", "Mixing", "#11AA88", 0))






class DashboardWeeklyTargetTests(unittest.TestCase):
    def setUp(self):
        fd, path = tempfile.mkstemp(suffix=".db")
        os.close(fd)
        self.db_path = tracker.Path(path)
        self.addCleanup(self._cleanup_db)

        tracker.DB_PATH = self.db_path
        dashboard.DB_PATH = self.db_path
        tracker.setup_db()
        with closing(tracker.sqlite3.connect(tracker.DB_PATH)) as conn:
            dashboard.run_schema_migrations(conn)

    def _cleanup_db(self):
        for suffix in ("", "-shm", "-wal"):
            try:
                (tracker.Path(str(self.db_path) + suffix)).unlink()
            except FileNotFoundError:
                pass

    def test_friday_week_range_uses_previous_friday_through_thursday(self):
        self.assertEqual(
            dashboard.get_week_range(date(2026, 4, 24), week_start_weekday=4),
            (date(2026, 4, 24), date(2026, 4, 30)),
        )
        self.assertEqual(
            dashboard.get_week_range(date(2026, 4, 27), week_start_weekday=4),
            (date(2026, 4, 24), date(2026, 4, 30)),
        )
        self.assertEqual(
            dashboard.get_week_range(date(2026, 4, 30), week_start_weekday=4),
            (date(2026, 4, 24), date(2026, 4, 30)),
        )
        self.assertEqual(
            dashboard.get_week_range(date(2026, 5, 1), week_start_weekday=4),
            (date(2026, 5, 1), date(2026, 5, 7)),
        )

    def test_weekly_target_aggregates_friday_to_thursday_progress(self):
        friday_start = datetime(2026, 4, 24, 10, 0).timestamp()
        friday_end = datetime(2026, 4, 24, 12, 0).timestamp()
        thursday_start = datetime(2026, 4, 30, 13, 0).timestamp()
        thursday_end = datetime(2026, 4, 30, 14, 0).timestamp()
        next_friday_start = datetime(2026, 5, 1, 10, 0).timestamp()
        next_friday_end = datetime(2026, 5, 1, 12, 0).timestamp()

        with closing(tracker.sqlite3.connect(tracker.DB_PATH)) as conn:
            conn.executemany(
                """
                INSERT INTO sessions (project_name, start_time, last_seen_time, end_time, active_seconds)
                VALUES (?, ?, ?, ?, ?)
                """,
                [
                    ("Friday", friday_start, friday_end, friday_end, 7200.0),
                    ("Thursday", thursday_start, thursday_end, thursday_end, 3600.0),
                    ("Next Friday", next_friday_start, next_friday_end, next_friday_end, 7200.0),
                ],
            )
            conn.commit()

        target = dashboard.get_weekly_target("2026-04-27")

        self.assertEqual(target["week_start"], "2026-04-24")
        self.assertEqual(target["week_end"], "2026-04-30")
        self.assertEqual(target["weekly_start_date"], "2026-04-24")
        self.assertEqual(target["weekly_end_date"], "2026-04-30")
        self.assertEqual(target["progress_seconds"], 10800)
        self.assertEqual(target["reset_at"], "2026-05-01T00:00:00")
        self.assertGreaterEqual(target["seconds_until_reset"], 0)

    def test_weekly_target_is_independent_from_daily_goals(self):
        friday_start = datetime(2026, 4, 24, 10, 0).timestamp()
        friday_end = datetime(2026, 4, 24, 12, 0).timestamp()

        with closing(tracker.sqlite3.connect(tracker.DB_PATH)) as conn:
            conn.execute(
                """
                INSERT INTO sessions (project_name, start_time, last_seen_time, end_time, active_seconds)
                VALUES (?, ?, ?, ?, ?)
                """,
                ("Friday", friday_start, friday_end, friday_end, 7200.0),
            )
            conn.commit()

        baseline = dashboard.get_weekly_target("2026-04-27")

        dashboard.set_daily_target("2026-04-24", 2.5)
        dashboard.set_daily_target("2026-04-30", 3.5)
        dashboard.set_daily_target("2026-04-27", 8.0)

        after_daily_changes = dashboard.get_weekly_target("2026-04-27")

        self.assertEqual(after_daily_changes["progress_seconds"], baseline["progress_seconds"])
        self.assertEqual(after_daily_changes["goal_hours"], baseline["goal_hours"])
        self.assertFalse(after_daily_changes["has_target"])
        self.assertNotIn("goal_day_count", after_daily_changes)

    # ── configurable week start ───────────────────────────────────

    def test_week_range_defaults_to_friday(self):
        self.assertEqual(
            dashboard.get_week_range(date(2026, 4, 27)),
            (date(2026, 4, 24), date(2026, 4, 30)),
        )

    def test_week_range_monday_start(self):
        self.assertEqual(
            dashboard.get_week_range(date(2026, 4, 27), week_start_weekday=0),
            (date(2026, 4, 27), date(2026, 5, 3)),
        )

    def test_week_range_sunday_start(self):
        self.assertEqual(
            dashboard.get_week_range(date(2026, 4, 27), week_start_weekday=6),
            (date(2026, 4, 26), date(2026, 5, 2)),
        )

    def test_week_range_saturday_start(self):
        self.assertEqual(
            dashboard.get_week_range(date(2026, 4, 27), week_start_weekday=5),
            (date(2026, 4, 25), date(2026, 5, 1)),
        )

    def test_session_notes_migration_adds_todo_notes_column(self):
        with closing(tracker.sqlite3.connect(tracker.DB_PATH)) as conn:
            columns = {
                row[1] for row in conn.execute("PRAGMA table_info(sessions)").fetchall()
            }
        self.assertIn("notes", columns)
        self.assertIn("todo_notes", columns)

    def test_set_session_notes_saves_worked_on_and_todos(self):
        with closing(tracker.sqlite3.connect(tracker.DB_PATH)) as conn:
            cur = conn.execute(
                """
                INSERT INTO sessions (project_name, start_time, last_seen_time, end_time, active_seconds)
                VALUES (?, ?, ?, ?, ?)
                """,
                ("Notes Project", 100.0, 200.0, 200.0, 100.0),
            )
            session_id = cur.lastrowid
            conn.commit()

        result = dashboard.set_session_notes(session_id, "Built drums", "Bounce stems")

        self.assertTrue(result["ok"])
        self.assertEqual(result["notes"], "Built drums")
        self.assertEqual(result["todo_notes"], "Bounce stems")
        with closing(tracker.sqlite3.connect(tracker.DB_PATH)) as conn:
            row = conn.execute(
                "SELECT notes, todo_notes FROM sessions WHERE id = ?",
                (session_id,),
            ).fetchone()
        self.assertEqual(row[0], "Built drums")
        self.assertEqual(row[1], "Bounce stems")

    def test_clear_session_notes_preserves_sessions(self):
        with closing(tracker.sqlite3.connect(tracker.DB_PATH)) as conn:
            cur = conn.execute(
                """
                INSERT INTO sessions (project_name, start_time, last_seen_time, end_time, active_seconds, notes, todo_notes, todos_json)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    "Notes Project",
                    100.0,
                    200.0,
                    200.0,
                    100.0,
                    "Built drums",
                    "Bounce stems",
                    '[{"text":"Bounce stems","done":false}]',
                ),
            )
            session_id = cur.lastrowid
            conn.commit()

        result = dashboard.clear_session_notes()

        self.assertTrue(result["ok"])
        self.assertEqual(result["updated"], 1)
        with closing(tracker.sqlite3.connect(tracker.DB_PATH)) as conn:
            row = conn.execute(
                "SELECT project_name, active_seconds, notes, todo_notes, todos_json FROM sessions WHERE id = ?",
                (session_id,),
            ).fetchone()
        self.assertEqual(row[0], "Notes Project")
        self.assertEqual(row[1], 100.0)
        self.assertEqual(row[2], "")
        self.assertEqual(row[3], "")
        self.assertEqual(row[4], "[]")

    def test_recent_payload_includes_session_todo_notes(self):
        with closing(tracker.sqlite3.connect(tracker.DB_PATH)) as conn:
            cur = conn.execute(
                """
                INSERT INTO sessions (project_name, start_time, last_seen_time, end_time, active_seconds, notes, todo_notes)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                ("Notes Project", 100.0, 200.0, 200.0, 100.0, "Built drums", "Bounce stems"),
            )
            session_id = cur.lastrowid
            conn.commit()

        stats = dashboard.get_stats()
        recent = stats["recent"][0]

        self.assertEqual(recent["session_notes"][str(session_id)], "Built drums")
        self.assertEqual(recent["session_todo_notes"][str(session_id)], "Bounce stems")

    def test_todos_json_migration_adds_todos_json_column(self):
        with closing(tracker.sqlite3.connect(tracker.DB_PATH)) as conn:
            columns = {
                row[1] for row in conn.execute("PRAGMA table_info(sessions)").fetchall()
            }
        self.assertIn("todos_json", columns)

    def test_set_session_notes_saves_structured_todos(self):
        with closing(tracker.sqlite3.connect(tracker.DB_PATH)) as conn:
            cur = conn.execute(
                """
                INSERT INTO sessions (project_name, start_time, last_seen_time, end_time, active_seconds)
                VALUES (?, ?, ?, ?, ?)
                """,
                ("Notes Project", 100.0, 200.0, 200.0, 100.0),
            )
            session_id = cur.lastrowid
            conn.commit()

        result = dashboard.set_session_notes(
            session_id, "Built drums", "",
            [{"text": "Bounce stems", "done": False}, {"text": "Export mix", "done": True}]
        )

        self.assertTrue(result["ok"])
        self.assertEqual(result["todo_notes"], "Bounce stems | Export mix")
        self.assertEqual(len(result["todos"]), 2)
        self.assertEqual(result["todos"][0]["text"], "Bounce stems")
        self.assertFalse(result["todos"][0]["done"])
        self.assertTrue(result["todos"][1]["done"])
        with closing(tracker.sqlite3.connect(tracker.DB_PATH)) as conn:
            row = conn.execute(
                "SELECT notes, todo_notes, todos_json FROM sessions WHERE id = ?",
                (session_id,),
            ).fetchone()
        self.assertEqual(row[0], "Built drums")
        self.assertEqual(row[1], "Bounce stems | Export mix")
        self.assertIn("Bounce stems", row[2])

    def test_get_last_session_todos_returns_todos_for_project(self):
        with closing(tracker.sqlite3.connect(tracker.DB_PATH)) as conn:
            cur = conn.execute(
                """
                INSERT INTO sessions (project_name, start_time, last_seen_time, end_time, active_seconds, todos_json)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                ("Alpha", 100.0, 200.0, 200.0, 100.0,
                 '[{"text":"Fix bass","done":false}]'),
            )
            conn.commit()

        result = dashboard.get_last_session_todos("Alpha")
        self.assertEqual(len(result["todos"]), 1)
        self.assertEqual(result["todos"][0]["text"], "Fix bass")
        self.assertEqual(result["project_name"], "Alpha")

    def test_get_last_session_todos_empty_when_none(self):
        result = dashboard.get_last_session_todos("Nonexistent")
        self.assertEqual(result["todos"], [])

    def test_get_last_session_todos_filters_by_project(self):
        with closing(tracker.sqlite3.connect(tracker.DB_PATH)) as conn:
            conn.execute(
                """
                INSERT INTO sessions (project_name, start_time, last_seen_time, end_time, active_seconds, todos_json)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                ("Alpha", 100.0, 200.0, 200.0, 100.0,
                 '[{"text":"Alpha task","done":false}]'),
            )
            conn.execute(
                """
                INSERT INTO sessions (project_name, start_time, last_seen_time, end_time, active_seconds, todos_json)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                ("Beta", 150.0, 250.0, 250.0, 100.0,
                 '[{"text":"Beta task","done":false}]'),
            )
            conn.commit()

        alpha = dashboard.get_last_session_todos("Alpha")
        beta = dashboard.get_last_session_todos("Beta")
        self.assertEqual(alpha["todos"][0]["text"], "Alpha task")
        self.assertEqual(beta["todos"][0]["text"], "Beta task")

    def test_get_session_notes_entry_returns_project_neighbors(self):
        with closing(tracker.sqlite3.connect(tracker.DB_PATH)) as conn:
            first = conn.execute(
                """
                INSERT INTO sessions (project_name, start_time, last_seen_time, end_time, active_seconds, notes, todos_json)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                ("Alpha", 100.0, 160.0, 160.0, 60.0, "First", '[{"text":"First task","done":false}]'),
            ).lastrowid
            second = conn.execute(
                """
                INSERT INTO sessions (project_name, start_time, last_seen_time, end_time, active_seconds, notes, todos_json)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                ("Alpha", 200.0, 260.0, 260.0, 60.0, "Second", "[]"),
            ).lastrowid
            third = conn.execute(
                """
                INSERT INTO sessions (project_name, start_time, last_seen_time, end_time, active_seconds, notes, todos_json)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                ("Alpha", 300.0, 360.0, 360.0, 60.0, "Third", "[]"),
            ).lastrowid
            conn.execute(
                """
                INSERT INTO sessions (project_name, start_time, last_seen_time, end_time, active_seconds, notes, todos_json)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                ("Beta", 400.0, 460.0, 460.0, 60.0, "Beta", "[]"),
            )
            conn.commit()

        result = dashboard.get_session_notes_entry(second, "Alpha")

        self.assertTrue(result["ok"])
        self.assertEqual(result["session"]["id"], second)
        self.assertEqual(result["session"]["notes"], "Second")
        self.assertEqual(result["previous_session_id"], first)
        self.assertEqual(result["next_session_id"], third)
        self.assertEqual([entry["id"] for entry in result["history"]], [third, second, first])

        latest = dashboard.get_session_notes_entry("", "Alpha")
        self.assertTrue(latest["ok"])
        self.assertEqual(latest["session"]["id"], third)
        self.assertEqual([entry["id"] for entry in latest["history"]], [third, second, first])

    def test_recent_payload_includes_session_todos(self):
        with closing(tracker.sqlite3.connect(tracker.DB_PATH)) as conn:
            cur = conn.execute(
                """
                INSERT INTO sessions (project_name, start_time, last_seen_time, end_time, active_seconds, todos_json)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                ("Notes Project", 100.0, 200.0, 200.0, 100.0,
                 '[{"text":"Mix drums","done":true}]'),
            )
            session_id = cur.lastrowid
            conn.commit()

        stats = dashboard.get_stats()
        recent = stats["recent"][0]

        self.assertIn(str(session_id), recent["session_todos"])
        self.assertEqual(recent["session_todos"][str(session_id)][0]["text"], "Mix drums")
        self.assertTrue(recent["session_todos"][str(session_id)][0]["done"])

    def test_weekly_target_includes_week_start_weekday(self):
        with closing(tracker.sqlite3.connect(tracker.DB_PATH)) as conn:
            conn.execute(
                """
                INSERT INTO sessions (project_name, start_time, last_seen_time, end_time, active_seconds)
                VALUES (?, ?, ?, ?, ?)
                """,
                ("Test", datetime(2026, 4, 24, 10, 0).timestamp(),
                 datetime(2026, 4, 24, 12, 0).timestamp(),
                 datetime(2026, 4, 24, 12, 0).timestamp(), 7200.0),
            )
            conn.commit()

        target = dashboard.get_weekly_target("2026-04-27")
        self.assertEqual(target["week_start_weekday"], 4)
        self.assertEqual(target["week_start_weekday_name"], "Friday")

    def test_weekly_target_respects_custom_week_start(self):
        dashboard.set_app_setting("week_start_weekday", "0")  # Monday
        with closing(tracker.sqlite3.connect(tracker.DB_PATH)) as conn:
            conn.execute(
                """
                INSERT INTO sessions (project_name, start_time, last_seen_time, end_time, active_seconds)
                VALUES (?, ?, ?, ?, ?)
                """,
                ("Test", datetime(2026, 4, 27, 10, 0).timestamp(),
                 datetime(2026, 4, 27, 12, 0).timestamp(),
                 datetime(2026, 4, 27, 12, 0).timestamp(), 7200.0),
            )
            conn.commit()

        target = dashboard.get_weekly_target("2026-04-27")
        self.assertEqual(target["week_start"], "2026-04-27")
        self.assertEqual(target["week_end"], "2026-05-03")
        self.assertEqual(target["week_start_weekday"], 0)
        self.assertEqual(target["week_start_weekday_name"], "Monday")


class DashboardRolloverTests(unittest.TestCase):
    def setUp(self):
        fd, path = tempfile.mkstemp(suffix=".db")
        os.close(fd)
        self.db_path = tracker.Path(path)
        self.addCleanup(self._cleanup_db)

        tracker.DB_PATH = self.db_path
        dashboard.DB_PATH = self.db_path
        tracker.setup_db()
        with closing(tracker.sqlite3.connect(tracker.DB_PATH)) as conn:
            dashboard.run_schema_migrations(conn)

    def _cleanup_db(self):
        for suffix in ("", "-shm", "-wal"):
            try:
                (tracker.Path(str(self.db_path) + suffix)).unlink()
            except FileNotFoundError:
                pass

    def test_cross_midnight_session_counts_toward_new_day_and_hour(self):
        start_ts = datetime(2026, 4, 24, 23, 59).timestamp()
        last_seen_ts = datetime(2026, 4, 25, 0, 3).timestamp()

        with closing(tracker.sqlite3.connect(tracker.DB_PATH)) as conn:
            conn.execute(
                """
                INSERT INTO sessions (project_name, start_time, last_seen_time, end_time, active_seconds)
                VALUES (?, ?, ?, ?, ?)
                """,
                ("Late Session", start_ts, last_seen_ts, None, 240.0),
            )
            conn.commit()

        class FrozenDate(date):
            @classmethod
            def today(cls):
                return cls(2026, 4, 25)

        with patch.object(dashboard, "date", FrozenDate):
            stats = dashboard.get_stats()

        self.assertEqual(stats["summary"]["today_seconds"], 180.0)
        self.assertEqual(stats["summary"]["week_seconds"], 240.0)

        daily = {row["day"]: row["total_seconds"] for row in stats["year_daily"]}
        self.assertEqual(daily["2026-04-24"], 60.0)
        self.assertEqual(daily["2026-04-25"], 180.0)

        hourly = {
            (row["day"], row["hour"]): row["active_seconds"]
            for row in stats["year_hourly"]
        }
        self.assertEqual(hourly[("2026-04-24", 23)], 60.0)
        self.assertEqual(hourly[("2026-04-25", 0)], 180.0)
        self.assertEqual(stats["summary"]["streak_days"], 2)

    def test_streak_does_not_reset_right_after_midnight_without_activity_yet(self):
        session_1_start_ts = datetime(2026, 4, 23, 12, 0).timestamp()
        session_1_end_ts = datetime(2026, 4, 23, 12, 10).timestamp()
        session_2_start_ts = datetime(2026, 4, 24, 12, 0).timestamp()
        session_2_end_ts = datetime(2026, 4, 24, 12, 10).timestamp()

        with closing(tracker.sqlite3.connect(tracker.DB_PATH)) as conn:
            conn.execute(
                """
                INSERT INTO sessions (project_name, start_time, last_seen_time, end_time, active_seconds)
                VALUES (?, ?, ?, ?, ?)
                """,
                ("Day 1", session_1_start_ts, session_1_end_ts, session_1_end_ts, 600.0),
            )
            conn.execute(
                """
                INSERT INTO sessions (project_name, start_time, last_seen_time, end_time, active_seconds)
                VALUES (?, ?, ?, ?, ?)
                """,
                ("Day 2", session_2_start_ts, session_2_end_ts, session_2_end_ts, 600.0),
            )
            conn.commit()

        class FrozenDate(date):
            @classmethod
            def today(cls):
                return cls(2026, 4, 25)

        with patch.object(dashboard, "date", FrozenDate):
            stats = dashboard.get_stats()

        self.assertEqual(stats["summary"]["streak_days"], 2)

    def test_production_run_requires_fifteen_minutes_and_keeps_midnight_grace(self):
        today = date(2026, 4, 25)
        result = dashboard.calculate_production_run(
            {
                "2026-04-21": 900.0,
                "2026-04-22": 1200.0,
                "2026-04-23": 899.0,
                "2026-04-24": 900.0,
                "2026-04-25": 450.0,
            },
            today,
        )

        self.assertEqual(result["current_days"], 1)
        self.assertEqual(result["best_days"], 2)
        self.assertEqual(result["qualifying_seconds"], 900)
        self.assertEqual(result["today_seconds"], 450.0)
        self.assertFalse(result["today_qualifies"])
        self.assertEqual(result["today_progress_ratio"], 0.5)
        self.assertEqual(result["remaining_seconds"], 450.0)
        self.assertEqual(len(result["recent_days"]), 7)
        self.assertEqual(result["recent_days"][-1]["state"], "partial")

    def test_production_run_exact_threshold_advances_and_sets_record(self):
        result = dashboard.calculate_production_run(
            {
                "2026-04-23": 900.0,
                "2026-04-24": 901.0,
                "2026-04-25": 900.0,
            },
            date(2026, 4, 25),
        )

        self.assertEqual(result["current_days"], 3)
        self.assertEqual(result["best_days"], 3)
        self.assertTrue(result["today_qualifies"])
        self.assertEqual(result["today_progress_ratio"], 1.0)
        self.assertEqual(result["remaining_seconds"], 0.0)

    def test_production_run_empty_and_broken_history_are_neutral(self):
        empty = dashboard.calculate_production_run({}, date(2026, 4, 25))
        broken = dashboard.calculate_production_run(
            {"2026-04-20": 900.0, "2026-04-22": 900.0, "2026-04-26": 900.0},
            date(2026, 4, 25),
        )

        self.assertEqual(empty["current_days"], 0)
        self.assertEqual(empty["best_days"], 0)
        self.assertEqual(empty["remaining_seconds"], 900.0)
        self.assertEqual(broken["current_days"], 0)
        self.assertEqual(broken["best_days"], 1)

    def test_cross_midnight_fragments_qualify_independently_for_production_run(self):
        start_ts = datetime(2026, 4, 24, 23, 40).timestamp()
        end_ts = datetime(2026, 4, 25, 0, 20).timestamp()
        with closing(tracker.sqlite3.connect(tracker.DB_PATH)) as conn:
            conn.execute(
                """
                INSERT INTO sessions (project_name, start_time, last_seen_time, end_time, active_seconds)
                VALUES (?, ?, ?, ?, ?)
                """,
                ("Boundary", start_ts, end_ts, end_ts, 1800.0),
            )
            conn.commit()

        class FrozenDate(date):
            @classmethod
            def today(cls):
                return cls(2026, 4, 25)

        with patch.object(dashboard, "date", FrozenDate):
            run = dashboard.get_stats()["summary"]["production_run"]

        self.assertEqual(run["today_seconds"], 900.0)
        self.assertTrue(run["today_qualifies"])
        self.assertEqual(run["current_days"], 2)

    def test_today_reflection_stats_use_only_todays_allocated_time(self):
        late_start_ts = datetime(2026, 4, 24, 23, 50).timestamp()
        late_end_ts = datetime(2026, 4, 25, 0, 10).timestamp()
        today_1_start_ts = datetime(2026, 4, 25, 10, 0).timestamp()
        today_1_end_ts = datetime(2026, 4, 25, 10, 20).timestamp()
        today_2_start_ts = datetime(2026, 4, 25, 13, 0).timestamp()
        today_2_end_ts = datetime(2026, 4, 25, 13, 15).timestamp()
        yesterday_start_ts = datetime(2026, 4, 24, 14, 0).timestamp()
        yesterday_end_ts = datetime(2026, 4, 24, 14, 30).timestamp()

        with closing(tracker.sqlite3.connect(tracker.DB_PATH)) as conn:
            conn.executemany(
                """
                INSERT INTO sessions (project_name, start_time, last_seen_time, end_time, active_seconds)
                VALUES (?, ?, ?, ?, ?)
                """,
                [
                    ("Song A", late_start_ts, late_end_ts, late_end_ts, 1200.0),
                    ("Song A", today_1_start_ts, today_1_end_ts, today_1_end_ts, 1200.0),
                    ("Song B", today_2_start_ts, today_2_end_ts, today_2_end_ts, 900.0),
                    ("Yesterday", yesterday_start_ts, yesterday_end_ts, yesterday_end_ts, 1800.0),
                ],
            )
            conn.commit()

        class FrozenDate(date):
            @classmethod
            def today(cls):
                return cls(2026, 4, 25)

        with patch.object(dashboard, "date", FrozenDate):
            stats = dashboard.get_stats()

        self.assertEqual(stats["summary"]["today_seconds"], 2700.0)
        self.assertEqual(stats["summary"]["today_session_count"], 3)
        self.assertEqual(stats["summary"]["today_project_count"], 2)
        self.assertEqual(stats["summary"]["today_average_session_seconds"], 900.0)

    def test_selected_month_uses_allocated_time_within_that_month(self):
        april_start_ts = datetime(2026, 4, 15, 10, 0).timestamp()
        april_end_ts = datetime(2026, 4, 15, 12, 0).timestamp()
        crossing_start_ts = datetime(2026, 4, 30, 23, 30).timestamp()
        crossing_end_ts = datetime(2026, 5, 1, 0, 30).timestamp()
        may_start_ts = datetime(2026, 5, 3, 9, 0).timestamp()
        may_end_ts = datetime(2026, 5, 3, 10, 0).timestamp()

        with closing(tracker.sqlite3.connect(tracker.DB_PATH)) as conn:
            conn.executemany(
                """
                INSERT INTO sessions (project_name, start_time, last_seen_time, end_time, active_seconds)
                VALUES (?, ?, ?, ?, ?)
                """,
                [
                    ("April Song", april_start_ts, april_end_ts, april_end_ts, 7200.0),
                    ("Boundary Song", crossing_start_ts, crossing_end_ts, crossing_end_ts, 3600.0),
                    ("May Song", may_start_ts, may_end_ts, may_end_ts, 3600.0),
                ],
            )
            conn.commit()

        class FrozenDate(date):
            @classmethod
            def today(cls):
                return cls(2026, 5, 10)

        with patch.object(dashboard, "date", FrozenDate):
            april_stats = dashboard.get_stats("2026-04")
            may_stats = dashboard.get_stats("2026-05")

        april_projects = {row["project_name"]: row["month_seconds"] for row in april_stats["projects"]}
        may_projects = {row["project_name"]: row["month_seconds"] for row in may_stats["projects"]}

        self.assertEqual(april_stats["summary"]["selected_month"], "2026-04")
        self.assertEqual(april_stats["summary"]["month_seconds"], 9000.0)
        self.assertEqual(april_stats["summary"]["month_project_count"], 2)
        self.assertEqual(april_projects["April Song"], 7200.0)
        self.assertEqual(april_projects["Boundary Song"], 1800.0)
        self.assertEqual(may_stats["summary"]["selected_month"], "2026-05")
        self.assertEqual(may_stats["summary"]["month_seconds"], 5400.0)
        self.assertEqual(may_projects["Boundary Song"], 1800.0)
        self.assertEqual(may_projects["May Song"], 3600.0)

    def test_monthly_campaign_ranks_previous_month_shares_and_live_project(self):
        def ts(month, day, hour):
            return datetime(2026, month, day, hour, 0).timestamp()

        with closing(tracker.sqlite3.connect(tracker.DB_PATH)) as conn:
            conn.executemany(
                """
                INSERT INTO sessions (project_name, start_time, last_seen_time, end_time, active_seconds)
                VALUES (?, ?, ?, ?, ?)
                """,
                [
                    ("Alpha", ts(4, 2, 10), ts(4, 2, 12), ts(4, 2, 12), 7200.0),
                    ("Beta", ts(4, 3, 10), ts(4, 3, 11), ts(4, 3, 11), 3600.0),
                    ("Alpha", ts(5, 2, 10), ts(5, 2, 11), ts(5, 2, 11), 3600.0),
                    ("Alpha", ts(5, 3, 10), ts(5, 3, 11), ts(5, 3, 11), 3600.0),
                    ("Beta", ts(5, 4, 10), ts(5, 4, 13), ts(5, 4, 13), 10800.0),
                    ("Gamma", ts(5, 5, 10), ts(5, 5, 11), ts(5, 5, 11), 3600.0),
                    ("Delta", ts(5, 6, 10), ts(5, 6, 11), ts(5, 6, 11), 3600.0),
                    ("Beta", ts(5, 10, 10), ts(5, 10, 10), None, 60.0),
                ],
            )
            conn.commit()

        class FrozenDate(date):
            @classmethod
            def today(cls):
                return cls(2026, 5, 10)

        with patch.object(dashboard, "date", FrozenDate), patch.object(dashboard.time, "time", return_value=ts(5, 10, 10)):
            stats = dashboard.get_stats("2026-05")

        rows = {row["project_name"]: row for row in stats["projects"]}
        self.assertEqual(rows["Alpha"]["month_seconds"], 7200.0)
        self.assertEqual(rows["Alpha"]["previous_month_seconds"], 7200.0)
        self.assertEqual(rows["Alpha"]["month_rank"], 2)
        self.assertEqual(rows["Alpha"]["previous_month_rank"], 1)
        self.assertEqual(rows["Alpha"]["rank_delta"], -1)
        self.assertEqual(rows["Beta"]["month_rank"], 1)
        self.assertEqual(rows["Beta"]["previous_month_rank"], 2)
        self.assertEqual(rows["Beta"]["rank_delta"], 1)
        self.assertTrue(rows["Beta"]["is_live_project"])
        self.assertIsNone(rows["Gamma"]["previous_month_rank"])
        self.assertIsNone(rows["Gamma"]["rank_delta"])
        self.assertEqual(rows["Delta"]["month_rank"], 3)
        self.assertEqual(rows["Gamma"]["month_rank"], 4)
        campaign_rows = [row for row in rows.values() if row["month_rank"] is not None]
        self.assertAlmostEqual(sum(row["month_share_percent"] for row in campaign_rows), 100.0)


class ConsolidateSessionsTests(unittest.TestCase):
    def setUp(self):
        fd, path = tempfile.mkstemp(suffix=".db")
        os.close(fd)
        self.db_path = tracker.Path(path)
        self.addCleanup(self._cleanup_db)

        tracker.DB_PATH = self.db_path
        dashboard.DB_PATH = self.db_path
        tracker.setup_db()
        with closing(tracker.sqlite3.connect(tracker.DB_PATH)) as conn:
            dashboard.run_schema_migrations(conn)

    def _cleanup_db(self):
        for suffix in ("", "-shm", "-wal"):
            try:
                (tracker.Path(str(self.db_path) + suffix)).unlink()
            except FileNotFoundError:
                pass

    def _insert(self, project, start_ts, end_ts, active, notes="", todos_json="[]"):
        with closing(tracker.sqlite3.connect(tracker.DB_PATH)) as conn:
            cur = conn.execute(
                """
                INSERT INTO sessions (project_name, start_time, last_seen_time, end_time, active_seconds, notes, todos_json)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (project, start_ts, end_ts, end_ts, active, notes, todos_json),
            )
            conn.commit()
            return cur.lastrowid

    def _row_count(self):
        with closing(tracker.sqlite3.connect(tracker.DB_PATH)) as conn:
            return conn.execute("SELECT COUNT(*) FROM sessions").fetchone()[0]

    def _all_rows(self):
        with closing(tracker.sqlite3.connect(tracker.DB_PATH)) as conn:
            conn.row_factory = tracker.sqlite3.Row
            return conn.execute(
                "SELECT * FROM sessions ORDER BY start_time ASC"
            ).fetchall()

    def test_merges_short_interruption(self):
        """A(X) → short B(Y) → A(X): merge X fragments."""
        x1_end = 100.0 + 900.0
        y1_start = x1_end
        y1_end = y1_start + 300.0
        x2_start = y1_end
        x2_end = x2_start + 1500.0

        self._insert("X", 100.0, x1_end, 900.0)
        self._insert("Y", y1_start, y1_end, 300.0)
        self._insert("X", x2_start, x2_end, 1500.0)

        self.assertEqual(self._row_count(), 3)
        result = dashboard.consolidate_sessions()
        self.assertTrue(result["ok"])
        self.assertEqual(result["merged"], 1)
        self.assertEqual(result["deleted"], 1)
        self.assertEqual(self._row_count(), 2)

        rows = self._all_rows()
        projects = [r["project_name"] for r in rows]
        self.assertIn("X", projects)
        self.assertIn("Y", projects)

        x_row = next(r for r in rows if r["project_name"] == "X")
        self.assertAlmostEqual(x_row["active_seconds"], 2400.0)
        self.assertAlmostEqual(x_row["start_time"], 100.0)
        self.assertAlmostEqual(x_row["end_time"], x2_end)

    def test_does_not_merge_long_single_interruption(self):
        """A(X) → long B(Y) > 15 min → A(X): don't merge."""
        x1_end = 100.0 + 900.0
        y1_start = x1_end
        y1_end = y1_start + 1200.0  # 20 min > 15 min
        x2_start = y1_end
        x2_end = x2_start + 1500.0

        self._insert("X", 100.0, x1_end, 900.0)
        self._insert("Y", y1_start, y1_end, 1200.0)
        self._insert("X", x2_start, x2_end, 1500.0)

        result = dashboard.consolidate_sessions()
        self.assertTrue(result["ok"])
        self.assertEqual(result["merged"], 0)
        self.assertEqual(result["deleted"], 0)
        self.assertEqual(self._row_count(), 3)

    def test_does_not_merge_across_midnight(self):
        """Day 1 X → day 2 X: don't merge."""
        ts1 = datetime(2026, 6, 15, 23, 50).timestamp()
        ts2 = datetime(2026, 6, 15, 23, 55).timestamp()
        ts3 = datetime(2026, 6, 16, 0, 0).timestamp()
        ts4 = datetime(2026, 6, 16, 0, 5).timestamp()
        ts5 = datetime(2026, 6, 16, 0, 10).timestamp()

        self._insert("X", ts1, ts2, 300.0)
        self._insert("Y", ts3, ts4, 300.0)
        self._insert("X", ts4, ts5, 300.0)

        result = dashboard.consolidate_sessions()
        self.assertTrue(result["ok"])
        self.assertEqual(result["merged"], 0)
        self.assertEqual(self._row_count(), 3)

    def test_skips_active_sessions(self):
        """Active sessions are never merged or deleted."""
        x1_end = 100.0 + 900.0
        y1_start = x1_end
        y1_end = y1_start + 300.0

        self._insert("X", 100.0, x1_end, 900.0)
        self._insert("Y", y1_start, y1_end, 300.0)
        # Insert an active session (end_time IS NULL)
        with closing(tracker.sqlite3.connect(tracker.DB_PATH)) as conn:
            conn.execute(
                """
                INSERT INTO sessions (project_name, start_time, last_seen_time, active_seconds)
                VALUES (?, ?, ?, ?)
                """,
                ("X", y1_end, y1_end, 0.0),
            )
            conn.commit()

        result = dashboard.consolidate_sessions()
        self.assertTrue(result["ok"])
        self.assertEqual(result["merged"], 0)
        # X1 is closed, Y is closed, X2 is active — no merges
        rows = self._all_rows()
        self.assertEqual(len(rows), 3)

    def test_does_not_merge_return_window_exceeded(self):
        """Gap > 30 min: don't merge."""
        x1_end = 100.0 + 600.0
        y1_start = x1_end
        y1_end = y1_start + 300.0
        x2_start = y1_end + (31 * 60)  # 31 min later

        self._insert("X", 100.0, x1_end, 600.0)
        self._insert("Y", y1_start, y1_end, 300.0)
        # Need another X to check — but gap > 30 min, so won't merge
        self._insert("X", x2_start, x2_start + 600.0, 600.0)

        result = dashboard.consolidate_sessions()
        self.assertTrue(result["ok"])
        self.assertEqual(result["merged"], 0)
        self.assertEqual(self._row_count(), 3)

    def test_does_not_merge_total_intervening_exceeded(self):
        """Two intervening projects totaling > 20 min: don't merge."""
        x1_end = 100.0 + 300.0
        y1_start = x1_end
        y1_end = y1_start + 660.0  # 11 min each
        z1_start = y1_end
        z1_end = z1_start + 660.0  # 11 min each, total 22 min > 20 min
        x2_start = z1_end
        x2_end = x2_start + 600.0

        self._insert("X", 100.0, x1_end, 300.0)
        self._insert("Y", y1_start, y1_end, 660.0)
        self._insert("Z", z1_start, z1_end, 660.0)
        self._insert("X", x2_start, x2_end, 600.0)

        result = dashboard.consolidate_sessions()
        self.assertTrue(result["ok"])
        self.assertEqual(result["merged"], 0)
        self.assertEqual(self._row_count(), 4)

    def test_preserves_notes_and_todos(self):
        """Merged notes concatenate, todos deduplicate with latest done."""
        x1_end = 100.0 + 900.0
        y1_start = x1_end
        y1_end = y1_start + 300.0
        x2_start = y1_end
        x2_end = x2_start + 1500.0

        self._insert("X", 100.0, x1_end, 900.0,
                     notes="Drums",
                     todos_json='[{"text":"Kick","done":false}]')
        self._insert("Y", y1_start, y1_end, 300.0,
                     notes="Check ref")
        self._insert("X", x2_start, x2_end, 1500.0,
                     notes="Bass",
                     todos_json='[{"text":"Kick","done":true},{"text":"Snare","done":false}]')

        result = dashboard.consolidate_sessions()
        self.assertTrue(result["ok"])
        self.assertEqual(result["merged"], 1)

        rows = self._all_rows()
        self.assertEqual(len(rows), 2)
        x_row = next(r for r in rows if r["project_name"] == "X")
        self.assertIn("Drums", x_row["notes"])
        self.assertIn("Bass", x_row["notes"])

        todos = json.loads(x_row["todos_json"] or "[]")
        todos_by_text = {t["text"]: t["done"] for t in todos}
        self.assertTrue(todos_by_text.get("Kick"))
        self.assertFalse(todos_by_text.get("Snare"))

    def test_preserves_total_active_seconds(self):
        """Total active_seconds across all rows should be unchanged."""
        x1_end = 100.0 + 900.0
        y1_start = x1_end
        y1_end = y1_start + 300.0
        x2_start = y1_end
        x2_end = x2_start + 1500.0

        self._insert("X", 100.0, x1_end, 900.0)
        self._insert("Y", y1_start, y1_end, 300.0)
        self._insert("X", x2_start, x2_end, 1500.0)

        with closing(tracker.sqlite3.connect(tracker.DB_PATH)) as conn:
            before = conn.execute("SELECT COALESCE(SUM(active_seconds),0) FROM sessions").fetchone()[0]

        dashboard.consolidate_sessions()

        with closing(tracker.sqlite3.connect(tracker.DB_PATH)) as conn:
            after = conn.execute("SELECT COALESCE(SUM(active_seconds),0) FROM sessions").fetchone()[0]

        self.assertAlmostEqual(before, after)
        self.assertAlmostEqual(before, 2700.0)

    def test_empty_db_returns_ok(self):
        result = dashboard.consolidate_sessions()
        self.assertTrue(result["ok"])
        self.assertEqual(result["merged"], 0)
        self.assertEqual(result["deleted"], 0)

    def test_single_row_no_merge(self):
        self._insert("X", 100.0, 200.0, 100.0)
        result = dashboard.consolidate_sessions()
        self.assertTrue(result["ok"])
        self.assertEqual(result["merged"], 0)
        self.assertEqual(result["deleted"], 0)

    def test_different_projects_only_no_merge(self):
        self._insert("X", 100.0, 200.0, 100.0)
        self._insert("Y", 200.0, 300.0, 100.0)
        self._insert("Z", 300.0, 400.0, 100.0)
        result = dashboard.consolidate_sessions()
        self.assertTrue(result["ok"])
        self.assertEqual(result["merged"], 0)

    def test_merges_same_project_idle_gap(self):
        """Same project, no intervening rows, gap ≤ 90 min → merge."""
        x1_end = 100.0 + 900.0
        gap = 50 * 60  # 50 min idle
        x2_start = x1_end + gap
        x2_end = x2_start + 600.0

        self._insert("X", 100.0, x1_end, 900.0)
        self._insert("X", x2_start, x2_end, 600.0)

        result = dashboard.consolidate_sessions()
        self.assertTrue(result["ok"])
        self.assertEqual(result["merged"], 1)
        self.assertEqual(result["deleted"], 1)
        self.assertEqual(self._row_count(), 1)

        row = self._all_rows()[0]
        self.assertAlmostEqual(row["start_time"], 100.0)
        self.assertAlmostEqual(row["end_time"], x2_end)
        self.assertAlmostEqual(row["active_seconds"], 1500.0)

    def test_does_not_merge_same_project_idle_gap_exceeded(self):
        """Same project, no intervening rows, gap > 90 min → don't merge."""
        x1_end = 100.0 + 900.0
        gap = 95 * 60  # 95 min idle
        x2_start = x1_end + gap
        x2_end = x2_start + 600.0

        self._insert("X", 100.0, x1_end, 900.0)
        self._insert("X", x2_start, x2_end, 600.0)

        result = dashboard.consolidate_sessions()
        self.assertTrue(result["ok"])
        self.assertEqual(result["merged"], 0)
        self.assertEqual(self._row_count(), 2)

    def test_chains_multiple_same_project_fragments(self):
        """5 same-project fragments with idle gaps ≤ 90 min → 1 row."""
        base = 100.0
        t = base
        for i in range(5):
            dur = 600.0
            t_end = t + dur
            self._insert("X", t, t_end, dur)
            t = t_end + (10 * 60)  # 10 min gap between each

        result = dashboard.consolidate_sessions()
        self.assertTrue(result["ok"])
        self.assertEqual(result["merged"], 4)
        self.assertEqual(result["deleted"], 4)
        self.assertEqual(self._row_count(), 1)

        row = self._all_rows()[0]
        self.assertAlmostEqual(row["start_time"], 100.0)
        self.assertAlmostEqual(row["active_seconds"], 3000.0)

    def test_chains_mixed_idle_and_vibe_check(self):
        """Chain with idle gaps + one short vibe-check interruption."""
        x1_end = 100.0 + 600.0
        y1_start = x1_end
        y1_end = y1_start + 300.0  # 5 min vibe check
        x2_start = y1_end
        x2_end = x2_start + 600.0

        self._insert("X", 100.0, x1_end, 600.0)
        self._insert("Y", y1_start, y1_end, 300.0)
        self._insert("X", x2_start, x2_end, 600.0)

        result = dashboard.consolidate_sessions()
        self.assertTrue(result["ok"])
        self.assertEqual(result["merged"], 1)
        self.assertEqual(self._row_count(), 2)

        rows = self._all_rows()
        x_row = next(r for r in rows if r["project_name"] == "X")
        self.assertAlmostEqual(x_row["active_seconds"], 1200.0)
        self.assertAlmostEqual(x_row["start_time"], 100.0)
        self.assertAlmostEqual(x_row["end_time"], x2_end)



class FocusTimelineTests(unittest.TestCase):
    def setUp(self):
        fd, path = tempfile.mkstemp(suffix=".db")
        os.close(fd)
        self.db_path = tracker.Path(path)
        self.addCleanup(self._cleanup_db)

        tracker.DB_PATH = self.db_path
        dashboard.DB_PATH = self.db_path
        tracker.setup_db()
        with closing(tracker.sqlite3.connect(tracker.DB_PATH)) as conn:
            dashboard.run_schema_migrations(conn)

    def _cleanup_db(self):
        for suffix in ("", "-shm", "-wal"):
            try:
                (tracker.Path(str(self.db_path) + suffix)).unlink()
            except FileNotFoundError:
                pass

    def _insert_session(self, name, start, end, active=100.0):
        with closing(tracker.sqlite3.connect(tracker.DB_PATH)) as conn:
            conn.execute(
                """
                INSERT INTO sessions (project_name, start_time, last_seen_time, end_time, active_seconds)
                VALUES (?, ?, ?, ?, ?)
                """,
                (name, start, end, end, active),
            )
            conn.commit()

    def test_migrations_create_pauses_table(self):
        with closing(tracker.sqlite3.connect(tracker.DB_PATH)) as conn:
            row = conn.execute(
                "SELECT name FROM sqlite_master WHERE name='pauses'"
            ).fetchone()
        self.assertIsNotNone(row)

    def test_focus_timeline_interleaves_sessions_and_pauses(self):
        self._insert_session("Song A", 1000.0, 1100.0)
        self._insert_session("Song B", 1500.0, 1600.0)
        rebuilt = dashboard.rebuild_pause_history()
        self.assertEqual(rebuilt["created"], 1)

        result = dashboard.get_focus_timeline(days=0)
        self.assertEqual(result["session_count"], 2)
        self.assertEqual(result["pause_count"], 1)
        self.assertEqual(result["total_pause_seconds"], 400.0)
        kinds = [event["kind"] for event in result["events"]]
        self.assertEqual(kinds, ["session", "pause", "session"])
        self.assertIn("BREAK", result["timeline_markdown"])
        self.assertIn("Song A", result["timeline_markdown"])
        self.assertIn("Song B", result["timeline_markdown"])

    def test_focus_timeline_empty_db_returns_empty_markdown(self):
        result = dashboard.get_focus_timeline(days=0)
        self.assertEqual(result["events"], [])
        self.assertIn("No sessions or pauses", result["timeline_markdown"])

    def test_focus_timeline_counts_within_pauses_separately(self):
        self._insert_session("Song A", 1000.0, 1600.0, active=500.0)
        with closing(tracker.sqlite3.connect(tracker.DB_PATH)) as conn:
            dashboard.ensure_pauses_table(conn)
            conn.commit()
        tracker.record_pause(
            1100.0, 1200.0, reason="no_input_listening",
            prev_project="Song A", next_project="Song A",
            kind="within", session_id=1,
        )
        result = dashboard.get_focus_timeline(days=0)
        self.assertEqual(result["session_count"], 1)
        self.assertEqual(result["pause_count"], 0)
        self.assertEqual(result["within_pause_count"], 1)
        self.assertEqual(result["total_within_pause_seconds"], 100.0)
        self.assertEqual(result["total_pause_seconds"], 0.0)
        self.assertIn("- PAUSE", result["timeline_markdown"])
        self.assertIn("during: Song A", result["timeline_markdown"])

    def test_get_pauses_filter_by_kind(self):
        self._insert_session("Song A", 1000.0, 1100.0)
        self._insert_session("Song B", 1500.0, 1600.0)
        dashboard.rebuild_pause_history()
        tracker.record_pause(
            1025.0, 1090.0, reason="no_input",
            prev_project="Song A", next_project="Song A",
            kind="within", session_id=1,
        )
        self.assertEqual(len(dashboard.get_pauses()), 2)
        self.assertEqual(len(dashboard.get_pauses(kind="within")), 1)
        self.assertEqual(len(dashboard.get_pauses(kind="between")), 1)


class DashboardLanesTests(unittest.TestCase):
    def setUp(self):
        fd, path = tempfile.mkstemp(suffix=".db")
        os.close(fd)
        self.db_path = tracker.Path(path)
        self.addCleanup(self._cleanup_db)

        tracker.DB_PATH = self.db_path
        dashboard.DB_PATH = self.db_path
        tracker.setup_db()
        with closing(tracker.sqlite3.connect(tracker.DB_PATH)) as conn:
            dashboard.run_schema_migrations(conn)

        self.now = 1_700_000_000.0
        self._insert_session("Song Alpha", self.now - 3600, self.now - 1800, 1800.0)
        self._insert_session("Song Beta - Mixing", self.now - 1800, self.now - 900, 900.0)
        self._insert_session("Song Gamma - Master", self.now - 900, self.now - 300, 600.0)
        self._insert_session("Song Delta", self.now - 300, self.now - 60, 240.0)
        loaded = {s["title"]: s["key"] for s in songs.load_songs(self.db_path, now=self.now)}
        self.alpha = loaded["Song Alpha"]
        self.beta = loaded["Song Beta - Mixing"]
        self.gamma = loaded["Song Gamma - Master"]
        self.delta = loaded["Song Delta"]

    def _cleanup_db(self):
        for suffix in ("", "-shm", "-wal"):
            try:
                (tracker.Path(str(self.db_path) + suffix)).unlink()
            except FileNotFoundError:
                pass

    def _insert_session(self, name, start, end, active):
        with closing(tracker.sqlite3.connect(tracker.DB_PATH)) as conn:
            conn.execute(
                """
                INSERT INTO sessions (project_name, start_time, last_seen_time, end_time, active_seconds)
                VALUES (?, ?, ?, ?, ?)
                """,
                (name, start, end, end, active),
            )
            conn.commit()

    def _start_server(self):
        server = HTTPServer(("127.0.0.1", 0), dashboard.Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(server.shutdown)
        self.addCleanup(server.server_close)
        return f"http://127.0.0.1:{server.server_port}"

    def _request_json(self, url, method="GET", payload=None):
        data = None if payload is None else json.dumps(payload).encode("utf-8")
        headers = {"Content-Type": "application/json"} if payload is not None else {}
        req = urllib.request.Request(url, data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req) as resp:
                return resp.status, json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as err:
            return err.code, json.loads(err.read().decode("utf-8"))

    def test_get_lanes_and_lanes_action_flow(self):
        initial = dashboard.get_lanes(now=self.now)
        self.assertEqual(initial["now_lane"], "produce")
        self.assertEqual([l["key"] for l in initial["lanes"]], ["produce", "mix", "master"])
        self.assertEqual(len(initial["available"]), 4)

        res = dashboard.lanes_action({"action": "assign", "key": self.alpha, "lane": "produce"}, now=self.now)
        res = dashboard.lanes_action({"action": "assign", "key": self.delta, "lane": "produce"}, now=self.now)
        res = dashboard.lanes_action({"action": "assign", "key": self.beta, "lane": "mix"}, now=self.now)
        res = dashboard.lanes_action({"action": "deck", "key": self.alpha}, now=self.now)
        self.assertEqual(dashboard.get_on_deck(now=self.now)["key"], self.alpha)

        res = dashboard.lanes_action({"action": "deck", "key": self.beta}, now=self.now)
        # now_lane is produce, so legacy On Deck stays on alpha
        self.assertEqual(dashboard.get_on_deck(now=self.now)["key"], self.alpha)

        res = dashboard.lanes_action({"action": "focus", "lane": "mix"}, now=self.now)
        self.assertEqual(res["now_lane"], "mix")
        self.assertEqual(dashboard.get_on_deck(now=self.now)["key"], self.beta)

        res = dashboard.lanes_action({"action": "assign", "key": self.gamma, "lane": "produce"}, now=self.now)
        res = dashboard.lanes_action({"action": "move", "key": self.gamma, "delta": -1}, now=self.now)
        produce_queue = [s["key"] for s in res["lanes"][0]["queue"]]
        self.assertEqual(produce_queue, [self.gamma, self.delta])

        with self.assertRaises(ValueError):
            dashboard.lanes_action({"action": "bogus"}, now=self.now)
        with self.assertRaises(ValueError):
            dashboard.lanes_action({"action": "focus", "lane": "unknown"}, now=self.now)

    def test_http_get_and_post_lanes_endpoints(self):
        base = self._start_server()
        status, body = self._request_json(f"{base}/api/lanes")
        self.assertEqual(status, 200)
        self.assertEqual(body["now_lane"], "produce")
        self.assertEqual(len(body["available"]), 4)

        status, body = self._request_json(
            f"{base}/api/lanes",
            method="POST",
            payload={"action": "assign", "key": self.beta, "lane": "mix"},
        )
        self.assertEqual(status, 200)
        self.assertTrue(body["ok"])
        self.assertEqual([s["key"] for s in body["lanes"]["lanes"][1]["queue"]], [self.beta])

        status, body = self._request_json(
            f"{base}/api/lanes",
            method="POST",
            payload={"action": "deck", "key": self.beta},
        )
        self.assertEqual(status, 200)
        self.assertEqual(body["lanes"]["lanes"][1]["deck"]["key"], self.beta)

        status, body = self._request_json(
            f"{base}/api/lanes",
            method="POST",
            payload={"action": "focus", "lane": "mix"},
        )
        self.assertEqual(status, 200)
        self.assertEqual(body["lanes"]["now_lane"], "mix")

        status, deck_body = self._request_json(f"{base}/api/on-deck")
        self.assertEqual(status, 200)
        self.assertEqual(deck_body["key"], self.beta)

        # Error cases return 400 with {"error": msg}
        for bad_payload in (
            {"action": "nope"},
            {"action": "assign", "key": self.alpha, "lane": "badlane"},
            {"action": "deck", "key": self.alpha},
            {"action": "focus", "lane": "badlane"},
            {"action": "move", "key": self.alpha, "delta": 2},
        ):
            status, err_body = self._request_json(f"{base}/api/lanes", method="POST", payload=bad_payload)
            self.assertEqual(status, 400)
            self.assertIn("error", err_body)


class BoardTests(unittest.TestCase):
    """Atomic board backend tests, written before get_board / hold_card / place changes.

    Failure modes this class guards against:
    1. GET /api/board leaks archived (settled or list_override='archive') or on_hold
       songs into columns when a stale song_lanes row exists, instead of planner group winning.
    2. GET /api/board fails to sort dormant songs last in not_on_board, or fails to
       order lane deck before queue in columns.
    3. GET /api/board omits or misshapes card fields, today (null when unset, or card
       object with group even when held/archived via legacy paths), due_today,
       suggestions (including active lane decks not already today), or counts.
    4. hold_card fails to mark on_hold, demote is_deck=0 while preserving the lane
       row, or clear on_deck=0; or resume fails to return the card to its column.
    5. Done -> bring back: setting stage released or list_override='archive' fails to
       move the card to done, or un-releasing/un-archiving + place fails to return it
       to its column.
    6. Bad lane or unknown key on POST /api/lanes action='place' or POST /api/planner
       action='hold_card' does not return HTTP 400 with {'error': ...}, or existing
       assign/deck/focus/move actions regress.
    """

    CARD_KEYS = {
        "key", "title", "lane", "stage", "inferred_stage", "group", "settled",
        "list_override", "is_today", "is_deck", "next_task", "due_value", "due",
        "overdue", "todo_open", "seconds", "file_count", "hold_reason", "hold_until",
<<<<<<< Updated upstream
        "column", "forward", "due_kind", "planned", "last_seen",
=======
>>>>>>> Stashed changes
    }
    SUGGESTION_KEYS = {"key", "title", "lane", "stage", "seconds", "due_value"}

    def setUp(self):
        fd, path = tempfile.mkstemp(suffix=".db")
        os.close(fd)
        self.db_path = tracker.Path(path)
        self.addCleanup(self._cleanup_db)

        tracker.DB_PATH = self.db_path
        dashboard.DB_PATH = self.db_path
        tracker.setup_db()
        with closing(tracker.sqlite3.connect(tracker.DB_PATH)) as conn:
            dashboard.run_schema_migrations(conn)

        self.now = 1_700_000_000.0
        self.today = datetime.fromtimestamp(self.now).date()
        self._insert_session("Song Alpha", self.now - 3600, self.now - 1800, 1800.0)
        self._insert_session("Song Beta - Mixing", self.now - 1800, self.now - 900, 1200.0)
        self._insert_session("Song Gamma - Master", self.now - 900, self.now - 300, 1000.0)
        self._insert_session("Song Delta", self.now - 300, self.now - 60, 240.0)
        self._insert_session("Dormant Old", self.now - 60 * 86400, self.now - 60 * 86400 + 1800, 1800.0)
        loaded = {s["title"]: s["key"] for s in songs.load_songs(self.db_path, now=self.now)}
        self.alpha = loaded["Song Alpha"]
        self.beta = loaded["Song Beta - Mixing"]
        self.gamma = loaded["Song Gamma - Master"]
        self.delta = loaded["Song Delta"]
        self.dormant = loaded["Dormant Old"]

    def _cleanup_db(self):
        for suffix in ("", "-shm", "-wal"):
            try:
                (tracker.Path(str(self.db_path) + suffix)).unlink()
            except FileNotFoundError:
                pass

    def _insert_session(self, name, start, end, active):
        with closing(tracker.sqlite3.connect(tracker.DB_PATH)) as conn:
            conn.execute(
                """
                INSERT INTO sessions (project_name, start_time, last_seen_time, end_time, active_seconds)
                VALUES (?, ?, ?, ?, ?)
                """,
                (name, start, end, end, active),
            )
            conn.commit()

    def _start_server(self):
        server = HTTPServer(("127.0.0.1", 0), dashboard.Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(server.shutdown)
        self.addCleanup(server.server_close)
        return f"http://127.0.0.1:{server.server_port}"

    def _request_json(self, url, method="GET", payload=None):
        data = None if payload is None else json.dumps(payload).encode("utf-8")
        headers = {"Content-Type": "application/json"} if payload is not None else {}
        req = urllib.request.Request(url, data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req) as resp:
                return resp.status, json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as err:
            return err.code, json.loads(err.read().decode("utf-8"))

    def test_board_shape_partitioning_ordering_and_archive_wins_over_lane(self):
        # Put alpha as Today in produce, delta in produce queue, beta as mix deck, gamma in mix queue
        songs.assign_lane(self.db_path, self.alpha, "produce", now=self.now + 1)
        songs.assign_lane(self.db_path, self.delta, "produce", now=self.now + 2)
        songs.put_on_deck(self.db_path, self.alpha, now=self.now + 3)
        songs.assign_lane(self.db_path, self.beta, "mix", now=self.now + 4)
        songs.assign_lane(self.db_path, self.gamma, "mix", now=self.now + 5)
        songs.set_lane_deck(self.db_path, self.beta, now=self.now + 6)

        # Put another song in master, then archive it via list_override while keeping its song_lanes row!
        self._insert_session("Legacy Archived", self.now - 500, self.now - 100, 1200.0)
        archived_key = songs.song_key("Legacy Archived")
        songs.assign_lane(self.db_path, archived_key, "master", now=self.now + 7)
        songs.set_lane_deck(self.db_path, archived_key, now=self.now + 8)
        planner.set_list(self.db_path, archived_key, "archive", now=self.now + 9)

        # Add an active song not in any lane, plus agenda tasks (overdue, today, later)
        self._insert_session("Unplaced Active", self.now - 400, self.now - 50, 1500.0)
        unplaced_key = songs.song_key("Unplaced Active")
        planner.add_todo(self.db_path, self.alpha, "Overdue item",
                         due_date=(self.today - timedelta(days=1)).isoformat(), now=self.now + 10)
        planner.add_todo(self.db_path, self.beta, "Today item",
                         due_date=self.today.isoformat(), now=self.now + 11)
        planner.add_todo(self.db_path, self.gamma, "Later item",
                         due_date=(self.today + timedelta(days=10)).isoformat(), now=self.now + 12)

        board = dashboard.get_board(now=self.now + 15)
        self.assertEqual(
            set(board.keys()),
<<<<<<< Updated upstream
            {
                "now_lane", "today", "suggestions", "columns", "not_on_board", "on_hold", "done",
                "due_today", "counts", "released", "paused", "new_from_live", "new_live_sets_mode",
            },
        )
        self.assertEqual(board["now_lane"], "produce")
        self.assertEqual(board["new_live_sets_mode"], "tray")
=======
            {"now_lane", "today", "suggestions", "columns", "not_on_board", "on_hold", "done", "due_today", "counts"},
        )
        self.assertEqual(board["now_lane"], "produce")
>>>>>>> Stashed changes
        self.assertIsNotNone(board["today"])
        self.assertEqual(board["today"]["key"], self.alpha)
        self.assertTrue(board["today"]["is_today"])
        self.assertEqual(set(board["today"].keys()), self.CARD_KEYS)

        cols = {c["key"]: c for c in board["columns"]}
<<<<<<< Updated upstream
        self.assertEqual([c["key"] for c in board["columns"]], ["idea", "produce", "mix", "master"])
=======
        self.assertEqual([c["key"] for c in board["columns"]], ["produce", "mix", "master"])
>>>>>>> Stashed changes
        # Lane deck first, then queue
        self.assertEqual([c["key"] for c in cols["produce"]["cards"]], [self.alpha, self.delta])
        self.assertTrue(cols["produce"]["cards"][0]["is_deck"])
        self.assertFalse(cols["produce"]["cards"][1]["is_deck"])
        self.assertEqual([c["key"] for c in cols["mix"]["cards"]], [self.beta, self.gamma])
        self.assertTrue(cols["mix"]["cards"][0]["is_deck"])
<<<<<<< Updated upstream
        # Archived song with stale song_lanes row MUST NOT appear in columns, ONLY in done / paused.set_aside
        self.assertEqual(cols["master"]["cards"], [])
        self.assertEqual([c["key"] for c in board["done"]], [archived_key])
        self.assertEqual(board["released"], [])
        self.assertEqual([c["key"] for c in board["paused"]["set_aside"]], [archived_key])
        self.assertEqual(board["paused"]["on_hold"], [])
=======
        # Archived song with stale song_lanes row MUST NOT appear in columns, ONLY in done
        self.assertEqual(cols["master"]["cards"], [])
        self.assertEqual([c["key"] for c in board["done"]], [archived_key])
>>>>>>> Stashed changes

        # not_on_board has active unplaced first, dormant sorted last
        nob_keys = [c["key"] for c in board["not_on_board"]]
        self.assertEqual(nob_keys, [unplaced_key, self.dormant])
<<<<<<< Updated upstream
        self.assertEqual([item["key"] for item in board["new_from_live"]], [unplaced_key])
=======
>>>>>>> Stashed changes

        # due_today has only overdue + today buckets
        self.assertEqual([a["text"] for a in board["due_today"]], ["Overdue item", "Today item"])

        # suggestions includes active lane deck not already today (beta) and excludes alpha (today) & archived
        sugg_keys = [s["key"] for s in board["suggestions"]]
        self.assertIn(self.beta, sugg_keys)
        self.assertNotIn(self.alpha, sugg_keys)
        self.assertNotIn(archived_key, sugg_keys)
        for s in board["suggestions"]:
            self.assertEqual(set(s.keys()), self.SUGGESTION_KEYS)

        self.assertEqual(
            board["counts"],
<<<<<<< Updated upstream
            {
                "board": 4, "not_on_board": 2, "on_hold": 0, "done": 1, "due_today": 2,
                "released": 0, "paused": 1, "new_from_live": 1,
            },
=======
            {"board": 4, "not_on_board": 2, "on_hold": 0, "done": 1, "due_today": 2},
>>>>>>> Stashed changes
        )

    def test_board_today_null_and_retained_when_held_or_archived_via_legacy(self):
        board = dashboard.get_board(now=self.now)
        self.assertIsNone(board["today"])

        # Legacy set_hold leaves on_deck=1: today should still return card with group='on_hold'
        songs.put_on_deck(self.db_path, self.alpha, now=self.now + 1)
        planner.set_hold(self.db_path, self.alpha, "waiting for stems", "", None, now=self.now + 2)
        board = dashboard.get_board(now=self.now + 3)
        self.assertIsNotNone(board["today"])
        self.assertEqual(board["today"]["key"], self.alpha)
        self.assertEqual(board["today"]["group"], "on_hold")
        self.assertEqual([c["key"] for c in board["on_hold"]], [self.alpha])
<<<<<<< Updated upstream
        cols = {c["key"]: c for c in board["columns"]}
        self.assertEqual([c["key"] for c in cols["produce"]["cards"]], [])
=======
        self.assertEqual([c["key"] for c in board["columns"][0]["cards"]], [])
>>>>>>> Stashed changes

        # Legacy list_override='archive' while on_deck=1: today still returns card with group='archive'
        planner.resume(self.db_path, self.alpha, now=self.now + 4)
        planner.set_list(self.db_path, self.alpha, "archive", now=self.now + 5)
        board = dashboard.get_board(now=self.now + 6)
        self.assertIsNotNone(board["today"])
        self.assertEqual(board["today"]["group"], "archive")
        self.assertEqual([c["key"] for c in board["done"]], [self.alpha])

    def test_hold_card_demotes_deck_clears_today_and_resume_restores_column(self):
        songs.assign_lane(self.db_path, self.alpha, "produce", now=self.now + 1)
        songs.assign_lane(self.db_path, self.delta, "produce", now=self.now + 2)
        songs.put_on_deck(self.db_path, self.alpha, now=self.now + 3)
        future = (self.today + timedelta(days=5)).isoformat()

        res = dashboard.planner_action(
            {"action": "hold_card", "key": self.alpha, "reason": "Waiting on vocals", "until": future},
            now=self.now + 4,
        )
        self.assertTrue(res["ok"])
        self.assertEqual(res["view"], "project")
        self.assertEqual(res["project"]["key"], self.alpha)
        self.assertIn("board", res)

        board = res["board"]
        self.assertIsNone(board["today"])
        self.assertEqual([c["key"] for c in board["on_hold"]], [self.alpha])
        self.assertEqual(board["on_hold"][0]["hold_reason"], "Waiting on vocals")
        self.assertEqual(board["on_hold"][0]["hold_until"], future)
<<<<<<< Updated upstream
        cols = {c["key"]: c for c in board["columns"]}
        self.assertEqual([c["key"] for c in cols["produce"]["cards"]], [self.delta])
=======
        self.assertEqual([c["key"] for c in board["columns"][0]["cards"]], [self.delta])
>>>>>>> Stashed changes

        # Verify song_lanes row kept in queue (is_deck=0) and song_state.on_deck=0
        with closing(tracker.sqlite3.connect(self.db_path)) as conn:
            lane_row = conn.execute("SELECT lane, is_deck FROM song_lanes WHERE song_key = ?", (self.alpha,)).fetchone()
            on_deck = conn.execute("SELECT on_deck FROM song_state WHERE song_key = ?", (self.alpha,)).fetchone()
        self.assertEqual(lane_row, ("produce", 0))
        self.assertEqual(on_deck, (0,))

        # Resume puts alpha back in Produce column
        planner.resume(self.db_path, self.alpha, now=self.now + 5)
        board_after = dashboard.get_board(now=self.now + 6)
        self.assertEqual(board_after["on_hold"], [])
<<<<<<< Updated upstream
        cols_after = {c["key"]: c for c in board_after["columns"]}
        self.assertIn(self.alpha, [c["key"] for c in cols_after["produce"]["cards"]])
=======
        self.assertIn(self.alpha, [c["key"] for c in board_after["columns"][0]["cards"]])
>>>>>>> Stashed changes

    def test_done_and_bring_back_via_released_and_archive(self):
        songs.assign_lane(self.db_path, self.alpha, "produce", now=self.now + 1)
        songs.set_stage(self.db_path, self.alpha, "released", now=self.now + 2)
        board = dashboard.get_board(now=self.now + 3)
<<<<<<< Updated upstream
        cols = {c["key"]: c for c in board["columns"]}
        self.assertEqual([c["key"] for c in board["done"]], [self.alpha])
        self.assertEqual(cols["produce"]["cards"], [])
=======
        self.assertEqual([c["key"] for c in board["done"]], [self.alpha])
        self.assertEqual(board["columns"][0]["cards"], [])
>>>>>>> Stashed changes

        # Un-release and place back into mix
        songs.set_stage(self.db_path, self.alpha, "mixing", now=self.now + 4)
        res = dashboard.lanes_action({"action": "place", "key": self.alpha, "lane": "mix"}, now=self.now + 5)
        self.assertTrue(res["ok"])
        self.assertEqual(res["board"]["done"], [])
<<<<<<< Updated upstream
        cols_mix = {c["key"]: c for c in res["board"]["columns"]}
        self.assertEqual([c["key"] for c in cols_mix["mix"]["cards"]], [self.alpha])
=======
        self.assertEqual([c["key"] for c in res["board"]["columns"][1]["cards"]], [self.alpha])
>>>>>>> Stashed changes

        # Archive via list_override -> done; un-archive + place -> back in column
        planner.set_list(self.db_path, self.alpha, "archive", now=self.now + 6)
        board2 = dashboard.get_board(now=self.now + 7)
<<<<<<< Updated upstream
        cols2 = {c["key"]: c for c in board2["columns"]}
        self.assertEqual([c["key"] for c in board2["done"]], [self.alpha])
        self.assertEqual(cols2["mix"]["cards"], [])
=======
        self.assertEqual([c["key"] for c in board2["done"]], [self.alpha])
        self.assertEqual(board2["columns"][1]["cards"], [])
>>>>>>> Stashed changes

        planner.set_list(self.db_path, self.alpha, "", now=self.now + 8)
        res2 = dashboard.lanes_action({"action": "place", "key": self.alpha, "lane": "master"}, now=self.now + 9)
        self.assertEqual(res2["board"]["done"], [])
<<<<<<< Updated upstream
        cols_master = {c["key"]: c for c in res2["board"]["columns"]}
        self.assertEqual([c["key"] for c in cols_master["master"]["cards"]], [self.alpha])
=======
        self.assertEqual([c["key"] for c in res2["board"]["columns"][2]["cards"]], [self.alpha])
>>>>>>> Stashed changes

    def test_http_board_place_hold_card_errors_and_existing_actions(self):
        base = self._start_server()

        # GET /api/board
        status, board = self._request_json(f"{base}/api/board")
        self.assertEqual(status, 200)
        self.assertIn("columns", board)
        self.assertIn("counts", board)

        # POST /api/lanes action="place"
        status, res = self._request_json(
            f"{base}/api/lanes",
            method="POST",
            payload={"action": "place", "key": self.alpha, "lane": "produce"},
        )
        self.assertEqual(status, 200)
        self.assertTrue(res["ok"])
        self.assertIn("lanes", res)
        self.assertIn("board", res)
<<<<<<< Updated upstream
        cols_after = {c["key"]: c for c in res["board"]["columns"]}
        self.assertEqual([c["key"] for c in cols_after["produce"]["cards"]], [self.alpha])
=======
        self.assertEqual([c["key"] for c in res["board"]["columns"][0]["cards"]], [self.alpha])
>>>>>>> Stashed changes

        # Existing assign/deck/focus/move actions still return {"ok": True, "lanes": ...}
        status, res_assign = self._request_json(
            f"{base}/api/lanes",
            method="POST",
            payload={"action": "assign", "key": self.beta, "lane": "produce"},
        )
        self.assertEqual(status, 200)
        self.assertEqual(set(res_assign.keys()), {"ok", "lanes"})

        # POST /api/planner action="hold_card"
        status, hold_res = self._request_json(
            f"{base}/api/planner",
            method="POST",
            payload={"action": "hold_card", "key": self.alpha, "reason": "Mix break", "until": ""},
        )
        self.assertEqual(status, 200)
        self.assertTrue(hold_res["ok"])
        self.assertEqual(hold_res["view"], "project")
        self.assertEqual(hold_res["project"]["key"], self.alpha)
        self.assertIn("board", hold_res)
        self.assertEqual([c["key"] for c in hold_res["board"]["on_hold"]], [self.alpha])

        # Error cases return 400 with {"error": ...}
        for bad_lane_payload in (
            {"action": "place", "key": self.alpha, "lane": "badlane"},
            {"action": "place", "key": "nonexistent key", "lane": "produce"},
            {"action": "place", "key": "", "lane": "produce"},
        ):
            status, err = self._request_json(f"{base}/api/lanes", method="POST", payload=bad_lane_payload)
            self.assertEqual(status, 400)
            self.assertIn("error", err)

        for bad_hold_payload in (
            {"action": "hold_card", "key": "nonexistent key", "reason": "x", "until": ""},
            {"action": "hold_card", "key": "", "reason": "x", "until": ""},
            {"action": "hold_card", "key": self.alpha, "reason": "x", "until": "2020-01-01"},
        ):
            status, err = self._request_json(f"{base}/api/planner", method="POST", payload=bad_hold_payload)
            self.assertEqual(status, 400)
            self.assertIn("error", err)


<<<<<<< Updated upstream
class ProjectsRedesignBoardTests(unittest.TestCase):
    """Projects redesign API & board contract tests, written before implementation.

    Failure modes this class guards against:
    1. lanes_model lane membership and get_board columns disagree after move, advance,
       set_stage, put_on_deck, unpin, or place.
    2. new_from_live leaks tiny/dormant/project songs or misses suggested_column/suggested_link,
       or auto-mode adopt drops sets after 14 days, repeats writes, or touches sessions.
    3. A4b: legacy finished/abandoned metadata or released stage land in wrong shelf.
    4. A4c: card idle >45 days moved to Idea or with manual_stage goes dormant instead of staying on Board.
    5. HTTP /api/planner new actions (move, advance, release, create, adopt, dismiss, unpin),
       planned-song open guards, or app-settings validation fail or leak wrong status codes.
    """

    def setUp(self):
        fd, path = tempfile.mkstemp(suffix=".db")
        os.close(fd)
        self.db_path = tracker.Path(path)
        self.addCleanup(self._cleanup_db)
        dashboard.CONFIG_CACHE.clear()
        self.addCleanup(dashboard.CONFIG_CACHE.clear)

        tracker.DB_PATH = self.db_path
        dashboard.DB_PATH = self.db_path
        tracker.setup_db()
        with closing(tracker.sqlite3.connect(tracker.DB_PATH)) as conn:
            dashboard.run_schema_migrations(conn)

        self.now = 1_700_000_000.0
        self.today = datetime.fromtimestamp(self.now).date()

    def _cleanup_db(self):
        for suffix in ("", "-shm", "-wal"):
            try:
                (tracker.Path(str(self.db_path) + suffix)).unlink()
            except FileNotFoundError:
                pass

    def _insert_session(self, name, start, end, active):
        with closing(tracker.sqlite3.connect(tracker.DB_PATH)) as conn:
            conn.execute(
                "INSERT INTO sessions (project_name, start_time, last_seen_time, end_time, active_seconds) "
                "VALUES (?, ?, ?, ?, ?)",
                (name, start, end, end, active),
            )
            conn.commit()

    def _sessions_checksum(self):
        with closing(tracker.sqlite3.connect(self.db_path)) as conn:
            rows = conn.execute(
                "SELECT id, project_name, start_time, end_time, active_seconds, last_seen_time FROM sessions ORDER BY id"
            ).fetchall()
        return hashlib.sha256(json.dumps(rows).encode("utf-8")).hexdigest()

    def _start_server(self):
        server = HTTPServer(("127.0.0.1", 0), dashboard.Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(server.shutdown)
        self.addCleanup(server.server_close)
        return f"http://127.0.0.1:{server.server_port}"

    def _request_json(self, url, method="GET", payload=None):
        data = None if payload is None else json.dumps(payload).encode("utf-8")
        headers = {"Content-Type": "application/json"} if payload is not None else {}
        req = urllib.request.Request(url, data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req) as resp:
                return resp.status, json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as err:
            return err.code, json.loads(err.read().decode("utf-8"))

    def test_lanes_model_and_get_board_placement_agreement(self):
        self._insert_session("Song One", self.now - 3600, self.now - 1800, 1800.0)
        self._insert_session("Song Two - Mixing", self.now - 1800, self.now - 900, 1200.0)
        k1 = songs.song_key("Song One")
        k2 = songs.song_key("Song Two - Mixing")

        def assert_agreement():
            lm = songs.lanes_model(self.db_path, now=self.now + 10)
            bd = dashboard.get_board(now=self.now + 10)
            board_cols = {c["key"]: [card["key"] for card in c["cards"]] for c in bd["columns"]}
            for lane in lm["lanes"]:
                lk = lane["key"]
                expected_lane_keys = ([lane["deck"]["key"]] if lane["deck"] else []) + [q["key"] for q in lane["queue"]]
                for sk in expected_lane_keys:
                    self.assertIn(sk, board_cols[lk])
                if lk == lm["now_lane"] and lane["deck"]:
                    self.assertIsNotNone(bd["today"])
                    self.assertEqual(bd["today"]["key"], lane["deck"]["key"])

        planner.move(self.db_path, k1, "produce", now=self.now + 1)
        assert_agreement()
        songs.put_on_deck(self.db_path, k1, now=self.now + 2)
        assert_agreement()
        planner.advance(self.db_path, k1, now=self.now + 3)
        assert_agreement()
        songs.set_stage(self.db_path, k1, "mastering", now=self.now + 4)
        assert_agreement()
        songs.unpin(self.db_path, k1, now=self.now + 5)
        assert_agreement()
        planner.move(self.db_path, k2, "mix", now=self.now + 6)
        assert_agreement()
        planner.move(self.db_path, k1, "idea", now=self.now + 7)
        assert_agreement()

    def test_new_from_live_tray_and_auto_adopt_idempotence(self):
        self._insert_session("Recent Idea 120bpm", self.now - 2 * 86400, self.now - 2 * 86400 + 1800, 1800.0)
        self._insert_session("Recent Mix - Mixing", self.now - 3 * 86400, self.now - 3 * 86400 + 1200, 1200.0)
        self._insert_session("Tiny Sketch", self.now - 86400, self.now - 86400 + 300, 300.0)
        self._insert_session("Stale Undecided", self.now - 20 * 86400, self.now - 20 * 86400 + 3600, 3600.0)
        planner.create_planned(self.db_path, "Recent Idea", now=self.now - 5 * 86400)

        before_sum = self._sessions_checksum()
        board = dashboard.get_board(now=self.now)
        tray = {item["key"]: item for item in board["new_from_live"]}
        idea_k = songs.song_key("Recent Idea 120bpm")
        mix_k = songs.song_key("Recent Mix - Mixing")
        self.assertEqual(set(tray.keys()), {idea_k, mix_k})
        self.assertEqual(tray[idea_k]["suggested_column"], "idea")
        self.assertEqual(tray[idea_k]["suggested_link"], {"key": "recent idea", "title": "Recent Idea"})
        self.assertEqual(tray[mix_k]["suggested_column"], "mix")
        self.assertIsNone(tray[mix_k]["suggested_link"])

        # Enable auto mode -> adopts tray-eligible sets once, never drops after 14+ days, never touches sessions
        dashboard.set_app_setting("new_live_sets_mode", "auto")
        board_auto = dashboard.get_board(now=self.now + 1)
        self.assertEqual(board_auto["new_live_sets_mode"], "auto")
        self.assertEqual(board_auto["new_from_live"], [])
        cols = {c["key"]: [card["key"] for card in c["cards"]] for c in board_auto["columns"]}
        self.assertIn(idea_k, cols["idea"])
        self.assertIn(mix_k, cols["mix"])

        # Repeat call is idempotent, and cards survive past day 15
        board_later = dashboard.get_board(now=self.now + 20 * 86400)
        cols_later = {c["key"]: [card["key"] for card in c["cards"]] for c in board_later["columns"]}
        self.assertIn(idea_k, cols_later["idea"])
        self.assertIn(mix_k, cols_later["mix"])
        self.assertEqual(self._sessions_checksum(), before_sum)

    def test_a4b_released_vs_set_aside_split(self):
        self._insert_session("Modern Release", self.now - 1000, self.now - 500, 1800.0)
        self._insert_session("Legacy Finished", self.now - 2000, self.now - 1500, 1800.0)
        self._insert_session("Legacy Abandoned", self.now - 3000, self.now - 2500, 1800.0)
        self._insert_session("Dismissed Set", self.now - 4000, self.now - 3500, 1800.0)
        with closing(tracker.sqlite3.connect(self.db_path)) as conn:
            conn.execute(
                "CREATE TABLE IF NOT EXISTS project_metadata "
                "(project_name TEXT PRIMARY KEY, status TEXT NOT NULL DEFAULT '', "
                "due_date TEXT NOT NULL DEFAULT '', updated_at INTEGER NOT NULL DEFAULT 0)"
            )
            conn.execute(
                "INSERT INTO project_metadata(project_name, status, due_date, updated_at) VALUES(?, 'finished', '', 0)",
                ("Legacy Finished",),
            )
            conn.execute(
                "INSERT INTO project_metadata(project_name, status, due_date, updated_at) VALUES(?, 'abandoned', '', 0)",
                ("Legacy Abandoned",),
            )
            conn.commit()

        mod_k = songs.song_key("Modern Release")
        fin_k = songs.song_key("Legacy Finished")
        abn_k = songs.song_key("Legacy Abandoned")
        dis_k = songs.song_key("Dismissed Set")
        planner.release(self.db_path, mod_k, self.today.isoformat(), now=self.now)
        planner.dismiss(self.db_path, dis_k, now=self.now)

        board = dashboard.get_board(now=self.now + 1)
        self.assertEqual({c["key"] for c in board["released"]}, {mod_k, fin_k})
        self.assertEqual({c["key"] for c in board["paused"]["set_aside"]}, {abn_k, dis_k})
        self.assertIsNone(planner.get_project(self.db_path, fin_k, now=self.now + 1)["project"]["recap"])

    def test_a4c_dormant_guard_for_idea_planned_and_manual_stage(self):
        self._insert_session("Old Sketch", self.now - 60 * 86400, self.now - 60 * 86400 + 600, 600.0)
        self._insert_session("Old Mix", self.now - 60 * 86400, self.now - 60 * 86400 + 600, 600.0)
        old_k = songs.song_key("Old Sketch")
        mix_k = songs.song_key("Old Mix")
        planner.move(self.db_path, old_k, "idea", now=self.now)
        songs.set_stage(self.db_path, mix_k, "mixing", now=self.now)
        planned_k = planner.create_planned(self.db_path, "Ancient Idea", now=self.now - 60 * 86400)

        board = dashboard.get_board(now=self.now + 1)
        cols = {c["key"]: [card["key"] for card in c["cards"]] for c in board["columns"]}
        self.assertIn(old_k, cols["idea"])
        self.assertIn(planned_k, cols["idea"])
        self.assertIn(mix_k, cols["mix"])

    def test_http_planner_new_actions_open_guards_and_settings_validation(self):
        self._insert_session("Live Candidate", self.now - 1000, self.now - 500, 1800.0)
        self._insert_session("Queued Mix - Mixing", self.now - 2000, self.now - 1500, 1800.0)
        live_k = songs.song_key("Live Candidate")
        queued_k = songs.song_key("Queued Mix - Mixing")
        base = self._start_server()

        # Create planned project
        status, created = self._request_json(
            f"{base}/api/planner",
            method="POST",
            payload={"action": "create", "title": "Dream Song", "due_date": (self.today + timedelta(days=7)).isoformat()},
        )
        self.assertEqual(status, 200)
        self.assertTrue(created["ok"])
        pk = created["created_key"]
        self.assertEqual(created["project"]["column"], "idea")
        self.assertTrue(created["project"]["planned"])
        self.assertEqual(created["project"]["due_kind"], "set")
        self.assertIn("stage_hours", created["project"])
        self.assertIn("link_candidates", created["project"])

        # Open on planned song returns 400 on /api/planner, /api/on-deck, and /api/open-project
        expected_msg = "This project has no Live set yet. Save one in Live with the same name, or link a Live set."
        status, err = self._request_json(f"{base}/api/planner", method="POST", payload={"action": "open", "key": pk})
        self.assertEqual(status, 400)
        self.assertEqual(err["error"], expected_msg)
        status, err = self._request_json(f"{base}/api/open-project", method="POST", payload={"song_key": pk})
        self.assertEqual(status, 400)
        self.assertEqual(err["error"], expected_msg)
        songs.put_on_deck(self.db_path, pk, now=self.now + 1)
        status, err = self._request_json(f"{base}/api/on-deck", method="POST", payload={"action": "open", "key": pk})
        self.assertEqual(status, 400)
        self.assertEqual(err["error"], expected_msg)

        # Unpin
        status, unpinned = self._request_json(f"{base}/api/planner", method="POST", payload={"action": "unpin", "key": pk})
        self.assertEqual(status, 200)
        self.assertFalse(unpinned["project"]["pinned"])

        # Move / advance / release (with queued_k in mix to verify next_up)
        self._request_json(f"{base}/api/planner", method="POST", payload={"action": "move", "key": queued_k, "column": "master"})
        status, adv = self._request_json(f"{base}/api/planner", method="POST", payload={"action": "advance", "key": pk})
        self.assertEqual(status, 200)
        self.assertEqual(adv["project"]["column"], "mix")
        status, adv2 = self._request_json(f"{base}/api/planner", method="POST", payload={"action": "advance", "key": pk})
        self.assertEqual(status, 200)
        self.assertEqual(adv2["project"]["column"], "master")
        status, bad_adv = self._request_json(f"{base}/api/planner", method="POST", payload={"action": "advance", "key": pk})
        self.assertEqual(status, 400)

        status, rel = self._request_json(
            f"{base}/api/planner",
            method="POST",
            payload={"action": "release", "key": pk, "note": "Released!", "link": "https://example.com"},
        )
        self.assertEqual(status, 200)
        self.assertEqual(rel["project"]["column"], "released")
        self.assertIsNotNone(rel["project"]["recap"])
        self.assertEqual(rel["next_up"]["key"], queued_k)

        # Adopt and dismiss
        status, adopted = self._request_json(f"{base}/api/planner", method="POST", payload={"action": "adopt", "key": live_k})
        self.assertEqual(status, 200)
        self.assertEqual(adopted["project"]["column"], "idea")
        status, dismissed = self._request_json(f"{base}/api/planner", method="POST", payload={"action": "dismiss", "key": live_k})
        self.assertEqual(status, 200)
        self.assertIn(live_k, [c["key"] for c in dismissed["board"]["paused"]["set_aside"]])

        # Unknown column -> 400
        status, _ = self._request_json(f"{base}/api/planner", method="POST", payload={"action": "move", "key": queued_k, "column": "bad"})
        self.assertEqual(status, 400)

        # Settings validation
        for k, good, bad in (
            ("new_live_sets_mode", "auto", "everywhere"),
            ("menubar_time_format", "quarter", "decimal"),
        ):
            status, _ = self._request_json(f"{base}/api/app-settings", method="POST", payload={"key": k, "value": good})
            self.assertEqual(status, 200)
            status, _ = self._request_json(f"{base}/api/app-settings", method="POST", payload={"key": k, "value": bad})
            self.assertEqual(status, 400)


=======
>>>>>>> Stashed changes
if __name__ == "__main__":
    unittest.main()
