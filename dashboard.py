#!/usr/bin/env python3
"""Ableton Tracker Dashboard — local web server."""

import os
import re
import subprocess
import sqlite3
import planner
import songs
from songs import ensure_song_schema
import json
import hashlib
import time
import traceback
import webbrowser
import threading
import gzip
from contextlib import closing, contextmanager
from datetime import date, datetime, timedelta
from pathlib import Path
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from urllib.parse import parse_qs, urlparse
from projects import (PINNED_FOLDERS_KEY, TEMPLATES_KEY, find_ableton_app, list_templates, normalize_pinned_folders,
                      normalize_templates, open_project, resolve_project_path, resolve_song_path)
from activity_store import ensure_activity_schema, load_activity_rows, read_tracking_status
from tracking_policy import POLICY_TEXT

from tracker import (
    allocate_session_activity,
    build_activity_rollups,
    build_focus_timeline,
    cleanup_phantom_sessions,
    cleanup_untitled_sessions,
    condense_recent_sessions,
    count_phantom_sessions,
    ensure_pauses_table as _ensure_pauses_table,
    format_focus_timeline_markdown,
    get_condense_gap_seconds,
    get_pauses as _tracker_get_pauses,
    is_ableton_running,
    rebuild_pauses_from_sessions as _rebuild_pauses,
    session_end_time,
)

DB_PATH = Path.home() / ".ableton_tracker" / "sessions.db"
MAX_REQUEST_SIZE = 1_048_576  # 1 MB
TEMPLATE_PATH = Path(__file__).with_name("templates") / "dashboard.html"
TEMPLATES_DIR = Path(__file__).with_name("templates").resolve()
STATIC_DIR = Path(__file__).with_name("static").resolve()
STATIC_CONTENT_TYPES = {
    ".js":   "application/javascript; charset=utf-8",
    ".css":  "text/css; charset=utf-8",
    ".html": "text/html; charset=utf-8",
    ".svg":  "image/svg+xml",
    ".png":  "image/png",
    ".json": "application/json; charset=utf-8",
}
PORT = 7421
UNTITLED_NAMES = {"untitled", "untitled project"}
MAX_CUSTOM_CATEGORIES = 12
CONFIG_CACHE_TTL_SECONDS = 60
RECENT_SESSION_PAGE_SIZE = 60
CONFIG_CACHE: dict[str, tuple[float, object]] = {}
LEGACY_CATEGORY_KEYS = [
    "c4milo",
    "production",
    "mixing",
    "mastering",
    "instrumentation",
]
WEEKDAY_NAMES = [
    "Monday", "Tuesday", "Wednesday", "Thursday",
    "Friday", "Saturday", "Sunday",
]
DEFAULT_WEEK_START_WEEKDAY = 4  # Friday
PRODUCTION_RUN_QUALIFYING_SECONDS = 15 * 60


@contextmanager
def db_connection():
    conn = sqlite3.connect(DB_PATH, timeout=10)
    try:
        yield conn
    finally:
        conn.close()


def calculate_production_run(daily_totals: dict, today: date) -> dict:
    """Return qualifying-day run state without mutating recorded activity."""
    qualifying_seconds = PRODUCTION_RUN_QUALIFYING_SECONDS

    def seconds_for(day_value: date) -> float:
        return float(daily_totals.get(day_value.isoformat(), 0) or 0)

    qualifying_days = set()
    for day_key, seconds in daily_totals.items():
        day_value = date.fromisoformat(day_key)
        if day_value <= today and float(seconds or 0) >= qualifying_seconds:
            qualifying_days.add(day_value)

    best_days = 0
    current_best = 0
    previous_day = None
    for day_value in sorted(qualifying_days):
        if previous_day is not None and day_value == previous_day + timedelta(days=1):
            current_best += 1
        else:
            current_best = 1
        best_days = max(best_days, current_best)
        previous_day = day_value

    cursor_day = today if today in qualifying_days else today - timedelta(days=1)
    current_days = 0
    while cursor_day in qualifying_days:
        current_days += 1
        cursor_day -= timedelta(days=1)

    today_seconds = seconds_for(today)
    today_qualifies = today_seconds >= qualifying_seconds
    recent_days = []
    for offset in range(6, -1, -1):
        day_value = today - timedelta(days=offset)
        seconds = seconds_for(day_value)
        qualifies = seconds >= qualifying_seconds
        if qualifies:
            state = "completed"
        elif day_value == today and seconds > 0:
            state = "partial"
        elif day_value == today:
            state = "today"
        else:
            state = "missed"
        recent_days.append({
            "day": day_value.isoformat(),
            "seconds": seconds,
            "qualifies": qualifies,
            "is_today": day_value == today,
            "state": state,
        })

    return {
        "current_days": current_days,
        "best_days": best_days,
        "qualifying_seconds": qualifying_seconds,
        "today_seconds": today_seconds,
        "today_qualifies": today_qualifies,
        "today_progress_ratio": min(today_seconds / qualifying_seconds, 1.0),
        "remaining_seconds": max(qualifying_seconds - today_seconds, 0.0),
        "recent_days": recent_days,
    }


# ─────────────────────────────────────────────────────────────
#  Mutations
# ─────────────────────────────────────────────────────────────

def clear_all_sessions() -> dict:
    if not DB_PATH.exists():
        return {"ok": True, "deleted": 0}
    with db_connection() as conn:
        cur = conn.execute("DELETE FROM sessions WHERE end_time IS NOT NULL")
        conn.commit()
        return {"ok": True, "deleted": cur.rowcount}


def clear_unsaved_projects() -> dict:
    return cleanup_untitled_sessions()


def clear_phantom_sessions() -> dict:
    return cleanup_phantom_sessions()


CONSOLIDATE_RETURN_WINDOW_SECONDS = 30 * 60      # must return to same project within 30 min (vibe-checks)
CONSOLIDATE_MAX_SINGLE_INTERVENING_SECONDS = 15 * 60  # each vibe-check project must be ≤ 15 min
CONSOLIDATE_MAX_TOTAL_INTERVENING_SECONDS = 20 * 60   # total intervening time must be ≤ 20 min
CONSOLIDATE_SAME_PROJECT_IDLE_SECONDS = 90 * 60    # idle/break gap with no intervening projects


def consolidate_sessions() -> dict:
    """Merge same-day same-project fragments separated by short gaps.

    Only closed rows are considered; active sessions are never touched.
    Two merge modes:

    1. Same-project idle gaps (no intervening rows): merges across
       gaps ≤ CONSOLIDATE_SAME_PROJECT_IDLE_SECONDS (default 90 min).

    2. Vibe-check interruptions (intervening other-project rows between
       same-project fragments): merges when gap ≤ RETURN_WINDOW (30 min),
       each intervening fragment ≤ MAX_SINGLE_INTERVENING (15 min),
       and total intervening time ≤ MAX_TOTAL_INTERVENING (20 min).

    Chaining: after a merge the accumulated end_time is used for
    subsequent gap comparisons so multi-fragment chains merge correctly.
    """
    if not DB_PATH.exists():
        return {"ok": True, "merged": 0, "deleted": 0}

    with db_connection() as conn:
        conn.row_factory = sqlite3.Row
        rows = conn.execute(
            """
            SELECT id, project_name, start_time, last_seen_time, end_time,
                   active_seconds, notes, todos_json, policy_version
            FROM sessions
            WHERE end_time IS NOT NULL
            ORDER BY start_time ASC, id ASC
            """
        ).fetchall()

        if len(rows) < 2:
            return {"ok": True, "merged": 0, "deleted": 0}

        # last index per project (index into rows list)
        last_idx_by_project: dict[str, int] = {}
        absorb: dict[int, int] = {}  # absorbed_id -> survivor_id
        survivors: dict[int, dict] = {}  # survivor_id -> accumulated row state
        merged_count = 0

        for i, row in enumerate(rows):
            pid = int(row["id"])
            project = row["project_name"]
            start_ts = float(row["start_time"] or 0)
            end_ts = float(row["end_time"] or 0)
            last_seen_ts = float(row["last_seen_time"] or 0)
            active = float(row["active_seconds"] or 0)
            notes = (row["notes"] or "").strip()
            todos_raw = (row["todos_json"] or "[]")

            if project not in last_idx_by_project:
                last_idx_by_project[project] = i
                continue

            prev_idx = last_idx_by_project[project]
            if row['policy_version'] != rows[prev_idx]['policy_version']:
                last_idx_by_project[project] = i
                continue

            # Resolve survivor chain to find the true survivor
            survivor_id = int(rows[prev_idx]["id"])
            while survivor_id in absorb:
                survivor_id = absorb[survivor_id]

            # Use accumulated survivor state for end/start times if available
            if survivor_id in survivors:
                survivor_state = survivors[survivor_id]
                prev_end_ts = survivor_state["end_time"]
                prev_start_ts = survivor_state["start_time"]
            else:
                prev_end_ts = float(rows[prev_idx]["end_time"] or 0)
                prev_start_ts = float(rows[prev_idx]["start_time"] or 0)

            # Must be same calendar day (local time)
            prev_day = datetime.fromtimestamp(prev_start_ts).date()
            cur_day = datetime.fromtimestamp(start_ts).date()
            if prev_day != cur_day:
                last_idx_by_project[project] = i
                continue

            gap_seconds = start_ts - prev_end_ts
            if gap_seconds <= 0:
                last_idx_by_project[project] = i
                continue

            # Determine merge mode based on whether there are *unabsorbed* intervening rows
            intervening_rows = [
                j for j in range(prev_idx + 1, i)
                if int(rows[j]["id"]) not in absorb
            ]

            if not intervening_rows:
                # Mode 1: same-project idle gap — no intervening projects
                if gap_seconds > CONSOLIDATE_SAME_PROJECT_IDLE_SECONDS:
                    last_idx_by_project[project] = i
                    continue
            else:
                # Mode 2: vibe-check interruption
                if gap_seconds > CONSOLIDATE_RETURN_WINDOW_SECONDS:
                    last_idx_by_project[project] = i
                    continue

                total_intervening = 0.0
                ok_to_merge = True
                for j in intervening_rows:
                    intervening = rows[j]
                    if intervening["project_name"] == project:
                        ok_to_merge = False
                        break
                    int_active = float(intervening["active_seconds"] or 0)
                    if int_active > CONSOLIDATE_MAX_SINGLE_INTERVENING_SECONDS:
                        ok_to_merge = False
                        break
                    total_intervening += int_active

                if not ok_to_merge or total_intervening > CONSOLIDATE_MAX_TOTAL_INTERVENING_SECONDS:
                    last_idx_by_project[project] = i
                    continue

            # Merge this row into the survivor
            if survivor_id not in survivors:
                survivors[survivor_id] = {
                    "start_time": prev_start_ts,
                    "end_time": max(prev_end_ts, end_ts),
                    "last_seen_time": max(
                        float(row["last_seen_time"] or 0) if int(rows[prev_idx]["id"]) == survivor_id else 0,
                        last_seen_ts,
                    ),
                    "active_seconds": float(rows[prev_idx]["active_seconds"] or 0),
                    "notes_list": [(rows[prev_idx]["notes"] or "").strip()],
                    "todos_map": {},
                }
                # Parse previous todos
                prev_todos = _parse_todos_json(rows[prev_idx]["todos_json"] or "[]")
                for t in prev_todos:
                    survivors[survivor_id]["todos_map"][t["text"]] = t["done"]

            state = survivors[survivor_id]
            state["end_time"] = max(state["end_time"], end_ts)
            state["last_seen_time"] = max(state["last_seen_time"], last_seen_ts)
            state["active_seconds"] += active
            if notes:
                state["notes_list"].append(notes)
            for t in _parse_todos_json(todos_raw):
                state["todos_map"][t["text"]] = t["done"]

            absorb[pid] = survivor_id
            merged_count += 1
            # Keep last_idx_by_project pointing to the earliest fragment so
            # chains continue through the accumulated survivor state.

        if not survivors:
            return {"ok": True, "merged": 0, "deleted": 0}

        # Write survivors and delete absorbed rows
        for survivor_id, state in survivors.items():
            merged_notes = " | ".join(
                n for n in state["notes_list"] if n
            )
            merged_todos = [
                {"text": txt, "done": done}
                for txt, done in state["todos_map"].items()
            ]
            merged_todos_json = json.dumps(merged_todos, separators=(",", ":"))
            conn.execute(
                """
                UPDATE sessions
                SET end_time = ?, last_seen_time = ?, active_seconds = ?,
                    notes = ?, todos_json = ?
                WHERE id = ?
                """,
                (
                    state["end_time"],
                    state["last_seen_time"],
                    state["active_seconds"],
                    merged_notes,
                    merged_todos_json,
                    survivor_id,
                ),
            )

        for absorbed_id, survivor_id in absorb.items():
            while survivor_id in absorb:
                survivor_id = absorb[survivor_id]
            conn.execute('UPDATE activity_intervals SET session_id=? WHERE session_id=?',
                         (survivor_id,absorbed_id))
        deleted_ids = list(absorb.keys())
        placeholders = ",".join("?" * len(deleted_ids))
        conn.execute(
            f"DELETE FROM sessions WHERE id IN ({placeholders})",
            deleted_ids,
        )
        deleted_count = conn.execute(
            f"SELECT changes()"
        ).fetchone()[0]
        conn.commit()

        return {
            "ok": True,
            "merged": merged_count,
            "deleted": deleted_count,
        }


def delete_sessions(session_ids) -> dict:
    if not isinstance(session_ids, list) or not session_ids:
        return {"error": "session_ids required"}

    clean_ids: list[int] = []
    for raw in session_ids:
        try:
            clean_ids.append(int(raw))
        except (TypeError, ValueError):
            return {"error": "invalid session id"}

    if not DB_PATH.exists():
        return {"ok": True, "deleted": 0, "skipped_live": 0}

    placeholders = ",".join("?" * len(clean_ids))
    with db_connection() as conn:
        live_rows = conn.execute(
            f"SELECT id FROM sessions WHERE id IN ({placeholders}) AND end_time IS NULL",
            clean_ids,
        ).fetchall()
        live_ids = {row[0] for row in live_rows}
        deletable = [i for i in clean_ids if i not in live_ids]

        deleted = 0
        if deletable:
            del_placeholders = ",".join("?" * len(deletable))
            cur = conn.execute(
                f"DELETE FROM sessions WHERE id IN ({del_placeholders}) AND end_time IS NOT NULL",
                deletable,
            )
            conn.commit()
            deleted = cur.rowcount

        return {"ok": True, "deleted": deleted, "skipped_live": len(live_ids)}


MAX_NOTES_LENGTH = 500


def _normalize_todos(todos) -> list[dict]:
    if not isinstance(todos, list):
        return []
    normalized = []
    for item in todos:
        if not isinstance(item, dict):
            continue
        text = str(item.get("text") or "").strip()
        if not text:
            continue
        normalized.append({"text": text, "done": bool(item.get("done"))})
    return normalized


def _parse_todos_json(value) -> list[dict]:
    if not value:
        return []
    try:
        return _normalize_todos(json.loads(value))
    except (TypeError, ValueError, json.JSONDecodeError):
        return []


def set_session_notes(session_id, notes: str, todo_notes: str = "", todos_json=None) -> dict:
    """Save notes and to-dos for a single session."""
    try:
        sid = int(session_id)
    except (TypeError, ValueError):
        return {"error": "invalid session_id"}

    if not DB_PATH.exists():
        return {"error": "no data yet"}

    trimmed = (notes or "").strip()[:MAX_NOTES_LENGTH]

    with db_connection() as conn:
        ensure_sessions_notes_column(conn)
        if todos_json is not None:
            todos = _normalize_todos(todos_json)
            trimmed_todo_notes = " | ".join(todo["text"] for todo in todos)
            todos_text = json.dumps(todos, separators=(",", ":"))
            cur = conn.execute(
                "UPDATE sessions SET notes = ?, todo_notes = ?, todos_json = ? WHERE id = ?",
                (trimmed, trimmed_todo_notes, todos_text, sid),
            )
            conn.commit()
            if cur.rowcount == 0:
                return {"error": "session not found"}
            return {
                "ok": True,
                "session_id": sid,
                "notes": trimmed,
                "todo_notes": trimmed_todo_notes,
                "todos": todos,
            }
        elif todo_notes:
            trimmed_todo = (todo_notes or "").strip()
            cur = conn.execute(
                "UPDATE sessions SET notes = ?, todo_notes = ? WHERE id = ?",
                (trimmed, trimmed_todo, sid),
            )
            conn.commit()
            if cur.rowcount == 0:
                return {"error": "session not found"}
            return {
                "ok": True,
                "session_id": sid,
                "notes": trimmed,
                "todo_notes": trimmed_todo,
            }
        else:
            cur = conn.execute(
                "UPDATE sessions SET notes = ? WHERE id = ?",
                (trimmed, sid),
            )
            conn.commit()
            if cur.rowcount == 0:
                return {"error": "session not found"}
            return {
                "ok": True,
                "session_id": sid,
                "notes": trimmed,
            }


def clear_session_notes() -> dict:
    if not DB_PATH.exists():
        return {"ok": True, "updated": 0}
    with db_connection() as conn:
        ensure_sessions_notes_column(conn)
        cur = conn.execute("""UPDATE sessions SET notes = '', todo_notes = '', todos_json = '[]'
                              WHERE notes != '' OR todo_notes != '' OR todos_json NOT IN ('', '[]')""")
        conn.commit()
        return {"ok": True, "updated": cur.rowcount}


def get_last_session_todos(project_name: str) -> dict:
    project = (project_name or "").strip()
    if not project or not DB_PATH.exists():
        return {"project_name": project, "todos": []}
    with db_connection() as conn:
        ensure_sessions_notes_column(conn)
        conn.row_factory = sqlite3.Row
        row = conn.execute(
            "SELECT project_name, todos_json FROM sessions WHERE project_name = ? "
            "ORDER BY start_time DESC, id DESC LIMIT 1",
            (project,),
        ).fetchone()
    if not row:
        return {"project_name": project, "todos": []}
    return {"project_name": row["project_name"], "todos": _parse_todos_json(row["todos_json"])}


def get_session_notes_entry(session_id, project_name: str = "") -> dict:
    raw_session_id = str(session_id or "").strip()
    sid = None
    if raw_session_id:
        try:
            sid = int(raw_session_id)
        except (TypeError, ValueError):
            return {"error": "invalid session_id"}
    if not DB_PATH.exists():
        return {"error": "no data yet"}

    project = (project_name or "").strip()
    if sid is None and not project:
        return {"error": "session_id or project required"}
    with db_connection() as conn:
        ensure_sessions_notes_column(conn)
        conn.row_factory = sqlite3.Row
        if sid is not None:
            current = conn.execute(
                "SELECT project_name FROM sessions WHERE id = ?", (sid,)
            ).fetchone()
            if not current:
                return {"error": "session not found"}
            if not project:
                project = current["project_name"]
        rows = conn.execute(
            "SELECT id, project_name, start_time, last_seen_time, end_time, active_seconds, notes, todos_json "
            "FROM sessions WHERE project_name = ? ORDER BY start_time DESC, id DESC",
            (project,),
        ).fetchall()
    if sid is None:
        if not rows:
            return {"error": "session not found for project"}
        sid = int(rows[0]["id"])
    index = next((i for i, row in enumerate(rows) if int(row["id"]) == sid), None)
    if index is None:
        return {"error": "session not found for project"}

    def serialize(row):
        return {
            "id": int(row["id"]), "project_name": row["project_name"],
            "start_time": float(row["start_time"] or 0),
            "last_seen_time": float(row["last_seen_time"] or 0),
            "end_time": float(row["end_time"]) if row["end_time"] is not None else None,
            "active_seconds": float(row["active_seconds"] or 0),
            "notes": (row["notes"] or "").strip(),
            "todos": _parse_todos_json(row["todos_json"]),
        }

    return {
        "ok": True, "session": serialize(rows[index]),
        "previous_session_id": int(rows[index + 1]["id"]) if index + 1 < len(rows) else None,
        "next_session_id": int(rows[index - 1]["id"]) if index > 0 else None,
        "history": [serialize(row) for row in rows],
    }


def ensure_project_category_table(conn: sqlite3.Connection) -> None:
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS project_categories (
            project_name TEXT PRIMARY KEY,
            category_key TEXT NOT NULL,
            updated_at   INTEGER NOT NULL
        )
        """
    )



def ensure_category_definitions_table(conn: sqlite3.Connection) -> None:
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS category_definitions (
            key         TEXT PRIMARY KEY,
            label       TEXT NOT NULL,
            color       TEXT NOT NULL,
            updated_at  INTEGER NOT NULL
        )
        """
    )
    columns = [
        row[1]
        for row in conn.execute("PRAGMA table_info(category_definitions)").fetchall()
    ]
    expected_columns = ["key", "label", "color", "updated_at"]
    if columns != expected_columns:
        try:
            conn.execute("BEGIN")
            conn.execute("ALTER TABLE category_definitions RENAME TO category_definitions_legacy")
            conn.execute(
                """
                CREATE TABLE category_definitions (
                    key         TEXT PRIMARY KEY,
                    label       TEXT NOT NULL,
                    color       TEXT NOT NULL,
                    updated_at  INTEGER NOT NULL
                )
                """
            )
            conn.execute(
                """
                INSERT INTO category_definitions (key, label, color, updated_at)
                SELECT key, label, color, updated_at
                FROM category_definitions_legacy
                """
            )
            conn.execute("DROP TABLE category_definitions_legacy")
            conn.commit()
        except Exception:
            conn.rollback()
            raise


def ensure_daily_metrics_table(conn: sqlite3.Connection) -> None:
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS daily_metrics (
            metric_date      TEXT PRIMARY KEY,
            goal_hours       REAL,
            updated_at       INTEGER NOT NULL
        )
        """
    )


def ensure_app_settings_table(conn: sqlite3.Connection) -> None:
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS app_settings (
            key         TEXT PRIMARY KEY,
            value       TEXT NOT NULL,
            updated_at  INTEGER NOT NULL
        )
        """
    )


def get_app_setting(key: str, default: str | None = None) -> str | None:
    if not DB_PATH.exists():
        return default
    try:
        with db_connection() as conn:
            conn.row_factory = sqlite3.Row
            row = conn.execute(
                "SELECT value FROM app_settings WHERE key = ?", (key,)
            ).fetchone()
            return row["value"] if row else default
    except sqlite3.OperationalError:
        return default


def _cache_get(key: str):
    entry = CONFIG_CACHE.get(key)
    if not entry:
        return None
    cached_at, value = entry
    if time.monotonic() - cached_at > CONFIG_CACHE_TTL_SECONDS:
        CONFIG_CACHE.pop(key, None)
        return None
    return value


def _cache_set(key: str, value) -> None:
    CONFIG_CACHE[key] = (time.monotonic(), value)


def _cache_clear(key: str | None = None) -> None:
    if key is None:
        CONFIG_CACHE.clear()
    else:
        CONFIG_CACHE.pop(key, None)


VALID_NEW_LIVE_SETS_MODES = ("tray", "auto")
VALID_MENUBAR_TIME_FORMATS = ("plain", "quarter")


def set_app_setting(key: str, value: str) -> None:
    if key == PINNED_FOLDERS_KEY:
        value = json.dumps(normalize_pinned_folders(value), ensure_ascii=False)
    elif key == TEMPLATES_KEY:
        value = json.dumps(normalize_templates(value), ensure_ascii=False)
    elif key == "new_live_sets_mode":
        if value not in VALID_NEW_LIVE_SETS_MODES:
            raise ValueError("new_live_sets_mode must be 'tray' or 'auto'")
    elif key == "menubar_time_format":
        if value not in VALID_MENUBAR_TIME_FORMATS:
            raise ValueError("menubar_time_format must be 'plain' or 'quarter'")
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    with db_connection() as conn:
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute(
            """
            INSERT INTO app_settings (key, value, updated_at)
            VALUES (?, ?, strftime('%s', 'now'))
            ON CONFLICT(key) DO UPDATE SET
                value = excluded.value,
                updated_at = excluded.updated_at
            """,
            (key, value),
        )
        conn.commit()
    _cache_clear("all_app_settings")


def get_all_app_settings() -> dict[str, str]:
    if not DB_PATH.exists():
        return {}
    cache_key = "all_app_settings"
    cached = _cache_get(cache_key)
    if cached is not None:
        return dict(cached)
    with db_connection() as conn:
        conn.row_factory = sqlite3.Row
        rows = conn.execute(
            "SELECT key, value FROM app_settings ORDER BY key"
        ).fetchall()
        settings = {row["key"]: row["value"] for row in rows}
        _cache_set(cache_key, settings)
        return settings


def ensure_pauses_table(conn: sqlite3.Connection) -> None:
    """Dashboard-side migration for the tracker-owned pauses table."""
    _ensure_pauses_table(conn)


def ensure_indexes(conn: sqlite3.Connection) -> None:
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_sessions_project_name ON sessions(project_name)"
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_sessions_start_time ON sessions(start_time)"
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_sessions_end_time ON sessions(end_time)"
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_pauses_start ON pauses(pause_start)"
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_pauses_end ON pauses(pause_end)"
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_project_categories_key ON project_categories(category_key)"
    )



def studio_schema(conn):
    for statement in (
        "CREATE TABLE IF NOT EXISTS audio_listings(set_name TEXT PRIMARY KEY, listing TEXT NOT NULL)",
        "CREATE TABLE IF NOT EXISTS audio_cues(id INTEGER PRIMARY KEY, version TEXT, position REAL, note TEXT)",
        "CREATE INDEX IF NOT EXISTS cues_by_version ON audio_cues(version,position)",
        "CREATE TABLE IF NOT EXISTS session_steps(token TEXT PRIMARY KEY, text TEXT, due TEXT, done INTEGER)",
        "CREATE TABLE IF NOT EXISTS set_links(file TEXT PRIMARY KEY, owner TEXT NOT NULL)",
        "CREATE TABLE IF NOT EXISTS link_history(id INTEGER PRIMARY KEY, file TEXT, previous TEXT, anchor TEXT)",
        """CREATE TABLE IF NOT EXISTS studio_projects(
            owner TEXT PRIMARY KEY, shelf TEXT DEFAULT '', kind TEXT DEFAULT '',
            remind TEXT DEFAULT '', snooze REAL DEFAULT 0, message TEXT DEFAULT '', title TEXT DEFAULT '')""",
    ):
        conn.execute(statement)


def session_history():
    # Deliberately separate from the planner. Include even noise and dismissed sets.
    if not DB_PATH.exists():
        return []
    owners = {f["name"]: (s["key"], songs.song_title(s))
              for s in songs.load_songs(DB_PATH) for f in s["files"]}
    with db_connection() as conn:
        # Read the intervals and session totals from the same tracking tick.
        conn.execute("BEGIN")
        by_day: dict[int, dict[str, float]] = {}
        for sid, _name, start_time, last_seen_time, end_time, active_seconds in load_activity_rows(conn):
            end_ts = end_time or last_seen_time or start_time
            per_day = by_day.setdefault(int(sid), {})
            for day_key, _hour, seconds in allocate_session_activity(start_time, end_ts, active_seconds):
                per_day[day_key] = per_day.get(day_key, 0.0) + seconds
        return [
            dict(
                id=i,
                file=name,
                key=key,
                title=title,
                start=start,
                end=end,
                seconds=seconds or 0,
                days=by_day.get(i, {}),
            )
            for i, name, start, end, seconds in conn.execute(
                "SELECT id, project_name, start_time, end_time, active_seconds FROM sessions ORDER BY start_time DESC,id DESC"
            )
            for key, title in [owners.get(name, ('raw:' + str(name), name or 'Untitled'))]
        ]


def studio_model():
    now = time.time()
    today, ctx, groups, projects, _ = planner._build(DB_PATH, now)
    live_mode = get_app_setting("new_live_sets_mode","tray")
    by_key = {s['key']: s for s in groups}
    owners = {f['name']: s['key'] for s in groups for f in s['files']}
    with sqlite3.connect(DB_PATH) as conn:
        conn.row_factory = sqlite3.Row
        prefs = {r['owner']: dict(r) for r in conn.execute('SELECT * FROM studio_projects')}
        undo = conn.execute('SELECT file FROM link_history ORDER BY id DESC LIMIT 1').fetchone()
        legacy = songs._optional_rows(conn, """SELECT id, project_name, title, due_date, created_at
            FROM project_tasks WHERE status='open' ORDER BY created_at,id""")
        session_steps = {r['token']:r for r in conn.execute('SELECT * FROM session_steps')}
        captures = conn.execute("""SELECT id,project_name,todos_json,todo_notes,start_time FROM sessions
            WHERE todos_json != '[]' OR todo_notes != '' ORDER BY start_time DESC""").fetchall()
        old_steps = dict(conn.execute("SELECT song_key,next_task FROM song_state WHERE next_task != ''"))
        counts = dict(conn.execute('SELECT project_name,count(*) FROM sessions GROUP BY project_name'))
        last = conn.execute('SELECT project_name,end_time FROM sessions ORDER BY start_time DESC LIMIT 1').fetchone()
    tasks = {}
    for source, rows in [('song',ctx['open']), ('legacy',legacy)]:
        for i, name, text, due, created in rows:
            key = name if source == 'song' else owners.get(name, songs.song_key(name))
            tasks.setdefault(key, []).append(dict(source=source,id=i,text=text,date=due or '',created=created))
    # Session notes are historical snapshots. Keep completion and edits separate.
    seen = set()
    for sid, name, raw, notes, started in captures:
        key = owners.get(name)
        items = _parse_todos_json(raw) or [{'text':v.strip(),'done':False} for v in (notes or '').split('|') if v.strip()]
        for item in items:
            identity = (key,item['text'])
            if identity in seen:
                continue
            seen.add(identity)
            token = str(sid)+'-'+hashlib.sha256(item['text'].encode()).hexdigest()
            saved = session_steps.get(token)
            if item['done'] or (saved and saved['done']):
                continue
            text = saved['text'] if saved else item['text']
            if not any(t['text']==text for t in tasks.get(key,[])):
                tasks.setdefault(key,[]).append(dict(source='session',id=token,text=text,
                    date=saved['due'] if saved else '',created=started))
    for p in projects:
        key = p['key']
        s = by_key[key]
        pref = prefs.get(key, {})
        steps = tasks.get(key, [])
        old = old_steps.get(key)
        if old and not any(t['text']==old for t in steps):
            steps.append(dict(source='step',id=0,text=old,date='',created=0))
        steps.sort(key=lambda t: (t['date'] or '9999', t['created']))
        shelf = pref.get('shelf')
        if p['stage']=='released' and not shelf:
            shelf = 'Finished'
        if shelf == 'Waiting' and p['effective_status'] != 'on_hold':
            shelf = 'Active'
        if shelf == 'Active' and p['effective_status']=='on_hold':
            shelf = 'Waiting'
        if not shelf:
            if p['effective_status']=='on_hold':
                shelf = 'Waiting'
            elif p['stage']=='released' or s.get('legacy_status')=='finished':
                shelf = 'Finished'
            elif p['group']=='archive':
                shelf = 'Archived'
            elif _is_board_project(p,s) or steps or p['due_value']:
                shelf = 'Active'
            elif p['group']=='dormant':
                shelf = 'Archived'
            else:
                shelf = 'New from Live'
        if shelf=='New from Live' and live_mode=='auto' and _is_new_from_live(p,s,now-songs.NEW_FROM_LIVE_DAYS*86400):
            shelf = 'Active'
        p.update(notes=ctx['plans'].get(key,{}).get('notes',''),files=s['files'],seconds=s['seconds'],steps=steps,shelf=shelf,
                 open_name=(next((f['name'] for f in s['files'] if f['stage']==s['stage']), s['open_name'])
                            if pref.get('kind') != 'Sample pack' else (s['files'][0]['name'] if s['files'] else '')),
                 allowed_stages=songs.work_stages(pref.get('kind')),
                 kind=pref.get('kind',''),remind=pref.get('remind',''),snooze=pref.get('snooze',0),
                 repeats=sum(counts.get(f['name'],0) for f in s['files']),
                 recent_end=bool(last and last[1] and last[1]>now-86400 and owners.get(last[0])==key))
    return dict(projects=projects,today=today.isoformat(),undo=undo[0] if undo else '')


def studio_action(data):
    import uuid
    import projects as catalog
    if not isinstance(data,dict):
        raise ValueError('Invalid request')
    action = data.get('action')
    key = planner._key(data.get('key',''))
    now = time.time()
    if action == 'create':
        return {'key':planner.create_planned(DB_PATH,data.get('title'))}
    if action == 'undo':
        with sqlite3.connect(DB_PATH) as conn:
            conn.execute('BEGIN IMMEDIATE')
            row = conn.execute('SELECT id,file,previous,anchor FROM link_history ORDER BY id DESC LIMIT 1').fetchone()
            if not row:
                raise ValueError('Nothing to undo')
            i,file,previous,anchor = row
            # Undo only the link. Preserve work added to a split project since then.
            current = conn.execute('SELECT owner FROM set_links WHERE file=?',(file,)).fetchone()
            if current and current[0].startswith('set-') and any(
                    conn.execute(f'SELECT 1 FROM {table} WHERE {column}=?',(current[0],)).fetchone()
                    for table,column in (('studio_projects','owner'),('song_tasks','song_key'),
                                         ('song_names','song_key'),('project_plan','song_key'),
                                         ('song_state','song_key'),('project_release','song_key'))):
                conn.execute('INSERT OR IGNORE INTO planned_projects VALUES(?,?,?)',(current[0],file,now))
            conn.execute('DELETE FROM set_links WHERE file=?',(file,))
            if previous:
                conn.execute('INSERT INTO set_links VALUES(?,?)',(file,previous))
            if anchor:
                conn.execute('DELETE FROM planned_projects WHERE song_key=?',(anchor,))
            conn.execute('DELETE FROM link_history WHERE id=?',(i,))
        return {}
    model = studio_model()
    p = next((p for p in model['projects'] if p['key']==key),None)
    if not p:
        raise ValueError('Project unavailable')
    file = data.get('file')
    if action in ('move','split'):
        source = next((s for s in model['projects'] if any(f['name']==file for f in s['files'])),None)
        if not source or (action=='move' and source['key']==key):
            raise ValueError('Choose a different project')
        if data.get('fromKey',source['key']) != source['key']:
            raise ValueError('This file has moved. Reload Projects.')
        if action=='split':
            if len(source['files']) < 2 or source['key'] != key:
                raise ValueError('Choose a linked set to split')
            key = 'set-'+uuid.uuid4().hex
        with sqlite3.connect(DB_PATH) as conn:
            if action == 'move':
                # Keep the destination title when a newer or differently named set arrives.
                conn.execute('INSERT OR IGNORE INTO studio_projects(owner,title) VALUES(?,?)',(key,p['title']))
                conn.execute("UPDATE studio_projects SET title=? WHERE owner=? AND title=''",(p['title'],key))
            previous = conn.execute('SELECT owner FROM set_links WHERE file=?',(file,)).fetchone()
            anchor = ''
            if len(source['files'])==1 and (source['shelf']!='New from Live' or source['notes'] or source['renamed'] or source['kind']):
                if conn.execute('INSERT OR IGNORE INTO planned_projects VALUES(?,?,?)',
                                (source['key'],source['title'],now)).rowcount:
                    anchor = source['key']
            conn.execute('INSERT INTO link_history(file,previous,anchor) VALUES(?,?,?)',
                         (file,previous[0] if previous else None,anchor))
            conn.execute('INSERT OR REPLACE INTO set_links VALUES(?,?)',(file,key))
        return {'key':key}
    if action=='open':
        if not any(f['name']==file for f in p['files']):
            raise ValueError('Choose a linked set')
        candidates = catalog._spotlight_matches([file])
        for pin in catalog.load_pinned_folders(DB_PATH):
            candidates.extend(catalog._scan_folder(Path(pin['path']),time.monotonic()+catalog.SCAN_SECONDS)[0])
        for volume in catalog._external_volume_roots()[0]:
            candidates.extend(catalog._spotlight_matches([file],only_in=str(volume)))
        matches = [(catalog._match_tier(file,r['name']),r['path']) for r in candidates]
        best = min((tier for tier,_ in matches if tier is not None),default=-1)
        paths = sorted({path for tier,path in matches if tier==best})
        if not paths:
            raise ValueError('Exact set unavailable. Check the drive or pinned folders.')
        if data.get('path') and data['path'] not in paths:
            raise ValueError('That set is no longer available. Choose again.')
        if data.get('path') not in paths and (len(paths)>1 or best != 0):
            return {'paths':paths}
        open_project(data.get('path') if data.get('path') in paths else paths[0],find_ableton_app())
    elif action=='stage' and data.get('value') in p['allowed_stages']:
        songs.set_stage(DB_PATH,key,data['value'])
    elif action=='notes':
        planner.set_notes(DB_PATH,key,data.get('text'))
    elif action=='focus':
        songs.put_on_deck(DB_PATH,key,keep_stage=True)
        if p['shelf'] != 'Active':
            studio_action(dict(action='shelf',key=key,value='Active'))
    elif action=='followup':
        with sqlite3.connect(DB_PATH) as conn:
            planner._set_plan(conn,key,now,hold_until=planner._date(data.get('date')))
    elif action=='date':
        planner.set_due(DB_PATH,key,planner._date(data.get('date')))
    elif action in ('complete','reschedule','edit'):
        step = next((t for t in p['steps'] if t['id']==data.get('id') and t['source']==data.get('source')),None)
        if not step or (data.get('original') is not None and data['original']!=step['text']):
            raise ValueError('Step changed. Reload Projects.')
        done = action=='complete'
        due = planner._date(data.get('date',step['date']))
        text = songs._normalize_task_text(data.get('text')) if action=='edit' else step['text']
        with sqlite3.connect(DB_PATH) as conn:
            if step['source']=='session':
                conn.execute('INSERT OR REPLACE INTO session_steps VALUES(?,?,?,?)',(step['id'],text,due,done))
            elif step['source']=='legacy':
                conn.execute('UPDATE project_tasks SET title=?,due_date=?,status=?,completed_at=?,updated_at=? WHERE id=?',
                             (text,due,'done' if done else 'open',int(now) if done else None,int(now),step['id']))
            elif step['source']=='song':
                conn.execute('UPDATE song_tasks SET text=?,due_date=?,done_at=?,updated_at=? WHERE id=? AND song_key=?',
                             (text,due,now if done else None,now,step['id'],key))
            elif not done:
                conn.execute('INSERT INTO song_tasks(song_key,text,due_date,created_at,updated_at) VALUES(?,?,?,?,?)',
                             (key,text,due,now,now))
            conn.execute("UPDATE song_state SET next_task='' WHERE song_key=? AND next_task=?",(key,step['text']))
            if done:
                conn.execute("UPDATE studio_projects SET remind='' WHERE owner=? AND message=?",(key,step['text']))
            else:
                conn.execute("UPDATE studio_projects SET message=?,remind=? WHERE owner=? AND message=? AND remind!=''",
                             (text,due,key,step['text']))
    elif action=='add':
        planner.add_todo(DB_PATH,key,data.get('text'),data.get('date',''))
    elif action in ('shelf','kind','remind','snooze'):
        value = data.get('value','')
        with sqlite3.connect(DB_PATH) as conn:
            conn.execute('INSERT OR IGNORE INTO studio_projects(owner) VALUES(?)',(key,))
            if action=='shelf' and value in ('Potential','Active','Waiting','Finished','Archived','Hidden'):
                conn.execute('UPDATE studio_projects SET shelf=? WHERE owner=?',(value,key))
                if value == 'Waiting' and p['status'] != 'on_hold':
                    planner._set_plan(conn,key,now,status='on_hold',hold_since=now)
                elif value == 'Active':
                    planner._set_plan(conn,key,now,status='active',hold_until='',list_override='active')
                elif value in ('Hidden','Archived','Finished'):
                    planner._set_plan(conn,key,now,list_override='archive')
                if value != 'Active':
                    conn.execute('UPDATE song_state SET on_deck=0,on_deck_since=NULL WHERE song_key=?',(key,))
            elif action=='kind' and value in songs.WORK_TYPES:
                conn.execute('UPDATE studio_projects SET kind=? WHERE owner=?',(value,key))
            elif action=='remind':
                conn.execute('UPDATE studio_projects SET remind=?,message=?,title=?,snooze=0 WHERE owner=?',
                             (planner._date(value),str(data.get('text',''))[:300],p['title'],key))
            elif action=='snooze':
                conn.execute('UPDATE studio_projects SET snooze=? WHERE owner=?',(now+3600,key))
            else:
                raise ValueError('Invalid choice')
    else:
        raise ValueError('Unknown project action')
    return {}


def run_schema_migrations(conn: sqlite3.Connection) -> None:
    ensure_category_definitions_table(conn)
    ensure_project_category_table(conn)
    ensure_daily_metrics_table(conn)
    ensure_app_settings_table(conn)
    ensure_pauses_table(conn)
    ensure_sessions_notes_column(conn)
    ensure_activity_schema(conn)
    ensure_indexes(conn)
    ensure_song_schema(conn)
    planner.ensure_planner_schema(conn)
    studio_schema(conn)
    purge_legacy_categories(conn)


def ensure_sessions_notes_column(conn: sqlite3.Connection) -> None:
    columns = {
        row[1] for row in conn.execute("PRAGMA table_info(sessions)").fetchall()
    }
    if "notes" not in columns:
        conn.execute("ALTER TABLE sessions ADD COLUMN notes TEXT DEFAULT ''")
    if "todo_notes" not in columns:
        conn.execute("ALTER TABLE sessions ADD COLUMN todo_notes TEXT DEFAULT ''")
    if "todos_json" not in columns:
        conn.execute("ALTER TABLE sessions ADD COLUMN todos_json TEXT DEFAULT '[]'")
    conn.execute("UPDATE sessions SET notes = COALESCE(notes, '') WHERE notes IS NULL")
    conn.execute("UPDATE sessions SET todo_notes = COALESCE(todo_notes, '') WHERE todo_notes IS NULL")
    conn.execute("UPDATE sessions SET todos_json = COALESCE(todos_json, '[]') WHERE todos_json IS NULL")
    conn.commit()


def purge_legacy_categories(conn: sqlite3.Connection) -> None:
    placeholders = ",".join("?" * len(LEGACY_CATEGORY_KEYS))
    conn.execute(
        f"DELETE FROM project_categories WHERE category_key IN ({placeholders})",
        LEGACY_CATEGORY_KEYS,
    )
    conn.execute(
        f"DELETE FROM category_definitions WHERE key IN ({placeholders})",
        LEGACY_CATEGORY_KEYS,
    )
    conn.commit()


def get_category_options(conn: sqlite3.Connection) -> list[dict]:
    rows = conn.execute(
        """
        SELECT category.key,
               category.label,
               category.color,
               COUNT(project.project_name) AS assignment_count
        FROM category_definitions
        AS category
        LEFT JOIN project_categories AS project
          ON project.category_key = category.key
        GROUP BY category.key, category.label, category.color
        ORDER BY LOWER(category.label) ASC
        """
    ).fetchall()
    return [
        {
            "key": row["key"],
            "label": row["label"],
            "color": row["color"],
            "assignment_count": row["assignment_count"],
        }
        for row in rows
    ]


def get_category_maps(conn: sqlite3.Connection) -> tuple[list[dict], dict[str, dict]]:
    options = get_category_options(conn)
    return options, {option["key"]: option for option in options}


def get_project_categories(conn: sqlite3.Connection) -> dict[str, dict]:
    _, category_by_key = get_category_maps(conn)
    rows = conn.execute(
        """
        SELECT project_name, category_key
        FROM project_categories
        """
    ).fetchall()
    categories = {}
    for row in rows:
        category = category_by_key.get(row["category_key"])
        if not category:
            continue
        categories[row["project_name"]] = {
            "key": category["key"],
            "label": category["label"],
            "color": category["color"],
        }
    return categories



def set_project_category(project_name: str, category_key: str | None) -> dict:
    if not DB_PATH.exists():
        return {"error": "No data yet — start the tracker first."}

    normalized_name = (project_name or "").strip()
    if not normalized_name:
        return {"error": "Project name is required."}

    normalized_key = (category_key or "").strip().lower() or None

    with db_connection() as conn:
        conn.row_factory = sqlite3.Row
        _, category_by_key = get_category_maps(conn)
        if normalized_key is not None and normalized_key not in category_by_key:
            return {"error": "Unknown category."}
        if normalized_key is None:
            cur = conn.execute(
                "DELETE FROM project_categories WHERE project_name = ?",
                (normalized_name,),
            )
            conn.commit()
            return {"ok": True, "deleted": cur.rowcount, "project_name": normalized_name}

        conn.execute(
            """
            INSERT INTO project_categories (project_name, category_key, updated_at)
            VALUES (?, ?, strftime('%s', 'now'))
            ON CONFLICT(project_name) DO UPDATE SET
                category_key = excluded.category_key,
                updated_at = excluded.updated_at
            """,
            (normalized_name, normalized_key),
        )
        conn.commit()
        category = category_by_key[normalized_key]
        return {
            "ok": True,
            "project_name": normalized_name,
            "category": {
                "key": category["key"],
                "label": category["label"],
                "color": category["color"],
            },
        }


def normalize_category_key(label: str) -> str:
    collapsed = "".join(ch.lower() if ch.isalnum() else "-" for ch in label.strip())
    cleaned = "-".join(part for part in collapsed.split("-") if part)
    return cleaned[:36] or "category"


def normalize_hex_color(color: str) -> str | None:
    normalized = (color or "").strip().upper()
    if (
        len(normalized) != 7
        or not normalized.startswith("#")
        or any(ch not in "0123456789ABCDEF" for ch in normalized[1:])
    ):
        return None
    return normalized


def create_category(label: str, color: str) -> dict:
    if not DB_PATH.exists():
        return {"error": "No data yet — start the tracker first."}

    normalized_label = " ".join((label or "").strip().split())
    if not normalized_label:
        return {"error": "Category name is required."}
    if len(normalized_label) > 32:
        return {"error": "Category name must be 32 characters or less."}

    normalized_color = normalize_hex_color(color)
    if not normalized_color:
        return {"error": "Pick a valid hex color."}

    with db_connection() as conn:
        conn.row_factory = sqlite3.Row
        custom_count = conn.execute(
            "SELECT COUNT(*) FROM category_definitions"
        ).fetchone()[0]
        if custom_count >= MAX_CUSTOM_CATEGORIES:
            return {"error": f"You can create up to {MAX_CUSTOM_CATEGORIES} custom categories."}

        existing_label = conn.execute(
            "SELECT key FROM category_definitions WHERE LOWER(label) = LOWER(?)",
            (normalized_label,),
        ).fetchone()
        if existing_label:
            return {"error": "A category with that name already exists."}

        base_key = f"custom-{normalize_category_key(normalized_label)}"
        category_key = base_key
        suffix = 2
        while conn.execute(
            "SELECT 1 FROM category_definitions WHERE key = ?",
            (category_key,),
        ).fetchone():
            category_key = f"{base_key}-{suffix}"
            suffix += 1

        conn.execute(
            """
            INSERT INTO category_definitions (key, label, color, updated_at)
            VALUES (?, ?, ?, strftime('%s', 'now'))
            """,
            (category_key, normalized_label, normalized_color),
        )
        conn.commit()
        return {
            "ok": True,
            "category": {
                "key": category_key,
                "label": normalized_label,
                "color": normalized_color,
            },
            "custom_category_limit": MAX_CUSTOM_CATEGORIES,
            "custom_category_count": custom_count + 1,
        }


def update_category(category_key: str, label: str, color: str) -> dict:
    if not DB_PATH.exists():
        return {"error": "No data yet — start the tracker first."}

    normalized_key = (category_key or "").strip().lower()
    normalized_label = " ".join((label or "").strip().split())
    if not normalized_key:
        return {"error": "Category key is required."}
    if not normalized_label:
        return {"error": "Category name is required."}
    if len(normalized_label) > 32:
        return {"error": "Category name must be 32 characters or less."}

    normalized_color = normalize_hex_color(color)
    if not normalized_color:
        return {"error": "Pick a valid hex color."}

    with db_connection() as conn:
        conn.row_factory = sqlite3.Row
        row = conn.execute(
            """
            SELECT key
            FROM category_definitions
            WHERE key = ?
            """,
            (normalized_key,),
        ).fetchone()
        if not row:
            return {"error": "Category not found."}

        existing_label = conn.execute(
            """
            SELECT key
            FROM category_definitions
            WHERE LOWER(label) = LOWER(?)
              AND key != ?
            """,
            (normalized_label, normalized_key),
        ).fetchone()
        if existing_label:
            return {"error": "A category with that name already exists."}

        conn.execute(
            """
            UPDATE category_definitions
            SET label = ?, color = ?, updated_at = strftime('%s', 'now')
            WHERE key = ?
            """,
            (normalized_label, normalized_color, normalized_key),
        )
        conn.commit()
        return {
            "ok": True,
            "category": {
                "key": normalized_key,
                "label": normalized_label,
                "color": normalized_color,
            },
        }


def delete_category(category_key: str) -> dict:
    if not DB_PATH.exists():
        return {"error": "No data yet — start the tracker first."}

    normalized_key = (category_key or "").strip().lower()
    if not normalized_key:
        return {"error": "Category key is required."}

    with db_connection() as conn:
        conn.row_factory = sqlite3.Row
        row = conn.execute(
            """
            SELECT key, label, color
            FROM category_definitions
            WHERE key = ?
            """,
            (normalized_key,),
        ).fetchone()
        if not row:
            return {"error": "Category not found."}

        cleared = conn.execute(
            "DELETE FROM project_categories WHERE category_key = ?",
            (normalized_key,),
        ).rowcount
        conn.execute(
            "DELETE FROM category_definitions WHERE key = ?",
            (normalized_key,),
        )
        conn.commit()
        return {
            "ok": True,
            "deleted_category_key": normalized_key,
            "cleared_assignments": cleared,
            "category": {
                "key": row["key"],
                "label": row["label"],
                "color": row["color"],
            },
        }


def parse_iso_date(value: str) -> date:
    try:
        return date.fromisoformat((value or "").strip())
    except ValueError as exc:
        raise ValueError("invalid date") from exc


def parse_month_key(value: str) -> date:
    try:
        return date.fromisoformat(f"{(value or '').strip()}-01")
    except ValueError as exc:
        raise ValueError("invalid month") from exc


def get_week_range(target_date: date, week_start_weekday: int | None = None) -> tuple[date, date]:
    if week_start_weekday is None:
        raw = get_app_setting("week_start_weekday")
        week_start_weekday = int(raw) if raw is not None else DEFAULT_WEEK_START_WEEKDAY
    week_start = target_date - timedelta(days=(target_date.weekday() - week_start_weekday) % 7)
    return week_start, week_start + timedelta(days=6)


def get_daily_progress_seconds(conn: sqlite3.Connection, target_date: date) -> int:
    day_start = datetime.combine(target_date, datetime.min.time()).timestamp()
    day_end = datetime.combine(target_date + timedelta(days=1), datetime.min.time()).timestamp()
    rows = load_activity_rows(conn)
    target_key = target_date.isoformat()
    total_seconds = 0.0
    for row in rows:
        end_time = row["end_time"] or row["last_seen_time"] or row["start_time"]
        for day_key, _hour, seconds in allocate_session_activity(
            row["start_time"],
            end_time,
            row["active_seconds"],
        ):
            if day_key == target_key:
                total_seconds += seconds
    return round(total_seconds)


def get_range_progress_seconds(conn: sqlite3.Connection, start_date: date, end_date: date) -> int:
    range_start = datetime.combine(start_date, datetime.min.time()).timestamp()
    range_end = datetime.combine(end_date + timedelta(days=1), datetime.min.time()).timestamp()
    rows = load_activity_rows(conn)
    total_seconds = 0.0
    for row in rows:
        end_time = row["end_time"] or row["last_seen_time"] or row["start_time"]
        for day_key, _hour, seconds in allocate_session_activity(
            row["start_time"],
            end_time,
            row["active_seconds"],
        ):
            if start_date <= date.fromisoformat(day_key) <= end_date:
                total_seconds += seconds
    return round(total_seconds)


def get_daily_target(date_value: str) -> dict:
    target_date = parse_iso_date(date_value)
    date_key = target_date.isoformat()

    if not DB_PATH.exists():
        return {
            "date": date_key,
            "goal_hours": None,
            "progress_seconds": 0,
            "has_target": False,
        }

    with db_connection() as conn:
        conn.execute("PRAGMA journal_mode=WAL")
        conn.row_factory = sqlite3.Row
        row = conn.execute(
            """
            SELECT goal_hours
            FROM daily_metrics
            WHERE metric_date = ?
            """,
            (date_key,),
        ).fetchone()
        progress_seconds = get_daily_progress_seconds(conn, target_date)
        goal_hours = None
        if row and row["goal_hours"] is not None:
            goal_hours = round(float(row["goal_hours"]) * 10) / 10
        if goal_hours is None:
            default_raw = get_app_setting("default_daily_goal_hours")
            if default_raw is not None:
                try:
                    goal_hours = round(float(default_raw) * 10) / 10
                except (ValueError, TypeError):
                    goal_hours = None
        return {
            "date": date_key,
            "goal_hours": goal_hours,
            "progress_seconds": progress_seconds,
            "has_target": goal_hours is not None,
        }


def set_daily_target(date_value: str, goal_hours: object) -> dict:
    target_date = parse_iso_date(date_value)
    try:
        normalized_goal = round(float(goal_hours) * 10) / 10
    except (TypeError, ValueError) as exc:
        raise ValueError("invalid goal") from exc
    if normalized_goal <= 0 or normalized_goal > 100:
        raise ValueError("invalid goal")

    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    with db_connection() as conn:
        conn.execute("PRAGMA journal_mode=WAL")
        conn.row_factory = sqlite3.Row
        conn.execute(
            """
            INSERT INTO daily_metrics (metric_date, goal_hours, updated_at)
            VALUES (?, ?, strftime('%s', 'now'))
            ON CONFLICT(metric_date) DO UPDATE SET
                goal_hours = excluded.goal_hours,
                updated_at = excluded.updated_at
            """,
            (target_date.isoformat(), normalized_goal),
        )
        conn.commit()
    set_app_setting("default_daily_goal_hours", str(normalized_goal))
    return get_daily_target(target_date.isoformat())


def get_weekly_target(date_value: str = "") -> dict:
    target_date = parse_iso_date(date_value) if date_value else date.today()
    week_start_weekday = int(get_app_setting("week_start_weekday") or DEFAULT_WEEK_START_WEEKDAY)
    week_start, week_end = get_week_range(target_date, week_start_weekday)
    start_key = week_start.isoformat()
    end_key = week_end.isoformat()

    default_raw = get_app_setting("default_weekly_goal_hours")
    goal_hours = None
    if default_raw is not None:
        try:
            goal_hours = round(float(default_raw) * 10) / 10
        except (ValueError, TypeError):
            goal_hours = None

    base = {
        "week_start": start_key,
        "week_end": end_key,
        "weekly_start_date": start_key,
        "weekly_end_date": end_key,
        "goal_hours": goal_hours or 0,
        "progress_seconds": 0,
        "has_target": goal_hours is not None and goal_hours > 0,
        "week_start_weekday": week_start_weekday,
        "week_start_weekday_name": WEEKDAY_NAMES[week_start_weekday],
    }

    if not DB_PATH.exists():
        return base

    with db_connection() as conn:
        conn.execute("PRAGMA journal_mode=WAL")
        conn.row_factory = sqlite3.Row
        reset_at = datetime.combine(week_end + timedelta(days=1), datetime.min.time())
        seconds_until_reset = max(0, int(round(reset_at.timestamp() - datetime.now().timestamp())))
        return {
            **base,
            "reset_at": reset_at.isoformat(),
            "seconds_until_reset": seconds_until_reset,
            "progress_seconds": get_range_progress_seconds(conn, week_start, week_end),
        }


def set_weekly_target(goal_hours: object) -> dict:
    try:
        normalized_goal = round(float(goal_hours) * 10) / 10
    except (TypeError, ValueError) as exc:
        raise ValueError("invalid goal") from exc
    if normalized_goal <= 0 or normalized_goal > 168:
        raise ValueError("invalid goal")
    set_app_setting("default_weekly_goal_hours", str(normalized_goal))
    return get_weekly_target()


# ─────────────────────────────────────────────────────────────
#  Data layer
# ─────────────────────────────────────────────────────────────

def _compute_data_etag(month_value: str = "") -> str:
    """Lightweight hash of tracker data state — returns empty if no DB."""
    if not DB_PATH.exists():
        return ""
    with db_connection() as conn:
        conn.execute("PRAGMA journal_mode=WAL")
        sessions = conn.execute(
            "SELECT COUNT(*), MAX(rowid), MAX(COALESCE(last_seen_time, start_time)), "
            "(SELECT COUNT(*) FROM sessions WHERE end_time IS NULL) FROM sessions"
        ).fetchone()
        notes = conn.execute(
            "SELECT COUNT(*), MAX(rowid), GROUP_CONCAT(id || ':' || COALESCE(notes, '') || ':' || "
            "COALESCE(todo_notes, '') || ':' || COALESCE(todos_json, ''), '|') FROM "
            "(SELECT id, rowid, notes, todo_notes, todos_json FROM sessions ORDER BY id)"
        ).fetchone()
        categories = conn.execute(
            "SELECT key, label, color FROM category_definitions ORDER BY key"
        ).fetchall()
        assignments = conn.execute(
            "SELECT project_name, category_key FROM project_categories ORDER BY project_name"
        ).fetchall()
        daily_metrics = conn.execute("SELECT COUNT(*), MAX(rowid) FROM daily_metrics").fetchone()
        settings = conn.execute(
            "SELECT GROUP_CONCAT(key || ':' || value, '|') FROM "
            "(SELECT key, value FROM app_settings ORDER BY key)"
        ).fetchone()
        decision = read_tracking_status(conn,time.time())
        raw = f"{decision}|{sessions}|{notes}|{categories}|{assignments}|{daily_metrics}|{settings}|{month_value}|{(DB_PATH.parent / 'paused').exists()}|{int(time.time() // 30)}"
        return hashlib.sha256(raw.encode()).hexdigest()[:16]


def get_project_list() -> list[str]:
    if not DB_PATH.exists():
        return []
    cache_key = "project_list"
    cached = _cache_get(cache_key)
    if cached is not None:
        return list(cached)
    with db_connection() as conn:
        conn.row_factory = sqlite3.Row
        rows = conn.execute(
            "SELECT DISTINCT project_name FROM sessions WHERE project_name IS NOT NULL "
            "ORDER BY LOWER(project_name) ASC"
        ).fetchall()
        projects = [row["project_name"] for row in rows if row["project_name"]]
        _cache_set(cache_key, projects)
        return projects


def get_project_list_recent() -> list[dict]:
    """Return tracker projects ordered by their most recent session."""
    if not DB_PATH.exists():
        return []
    with db_connection() as conn:
        conn.row_factory = sqlite3.Row
        rows = conn.execute(
            "SELECT project_name, MAX(COALESCE(last_seen_time, start_time, 0)) AS last_active "
            "FROM sessions WHERE project_name IS NOT NULL AND TRIM(project_name) != '' "
            "GROUP BY project_name ORDER BY last_active DESC, LOWER(project_name) ASC"
        ).fetchall()
        return [{"project_name": row["project_name"], "last_active": row["last_active"]} for row in rows]



def get_project_report(project_name: str) -> dict:
    if not DB_PATH.exists():
        return {"error": "No data"}
    with db_connection() as conn:
        conn.row_factory = sqlite3.Row
        rows = conn.execute(
            "SELECT id, project_name, start_time, last_seen_time, end_time, active_seconds, "
            "notes, todo_notes, todos_json FROM sessions "
            "WHERE project_name = ? AND active_seconds > 0 ORDER BY start_time DESC",
            (project_name,),
        ).fetchall()
        
        if not rows:
            return {
                "project_name": project_name,
                "sessions": [],
                "total_duration": "00:00:00",
                "total_duration_seconds": 0,
                "session_count": 0
            }
        
        # Build per-session maps for condensed entries.
        raw_notes = {}
        raw_todo_notes = {}
        raw_todos = {}
        raw_start_times = {}
        raw_end_times = {}
        raw_last_seen_times = {}
        raw_entries = {}
        for r in rows:
            sid = int(r["id"])
            raw_notes[sid] = (r["notes"] or "").strip()
            raw_todo_notes[sid] = (r["todo_notes"] or "").strip()
            raw_todos[sid] = _parse_todos_json(r["todos_json"])
            raw_start_times[sid] = float(r["start_time"] or 0)
            raw_end_times[sid] = float(r["end_time"]) if r["end_time"] is not None else None
            raw_last_seen_times[sid] = float(r["last_seen_time"] or 0)
            start_ts = r["start_time"]
            end_ts = r["end_time"] if r["end_time"] is not None else r["last_seen_time"]
            start_dt = datetime.fromtimestamp(start_ts)
            end_dt = datetime.fromtimestamp(end_ts) if end_ts else start_dt
            raw_entries[sid] = {
                "id": sid,
                "date": start_dt.strftime("%Y-%m-%d"),
                "day": start_dt.strftime("%a"),
                "start_time": start_dt.strftime("%H:%M"),
                "end_time": end_dt.strftime("%H:%M"),
                "start_timestamp": start_ts,
                "end_timestamp": end_ts,
                "active_seconds": float(r["active_seconds"] or 0),
            }
            
        recent = condense_recent_sessions([dict(r) for r in rows])
        # Reverses order to chronological (oldest → newest)
        recent.reverse()
        
        sessions = []
        total_seconds = 0
        
        for row in recent:
            session_ids = row.get("session_ids", [])
            # Concatenate notes
            notes_list = []
            # session_ids is in newest->oldest order if derived from DESC start_time query?
            # Wait, condensation groups them. Let's make sure we sort IDs chronologically or just append.
            # condense_recent_sessions groups them. 
            for sid in session_ids:
                note = raw_notes.get(sid, "")
                if note:
                    notes_list.append(note)
            
            merged_notes = " | ".join(notes_list)
            
            start_dt = datetime.fromtimestamp(row["start_time"])
            end_ts = row["end_time"] if row["end_time"] is not None else row["last_seen_time"]
            end_dt = datetime.fromtimestamp(end_ts) if end_ts else start_dt
            
            dur_sec = int(row["active_seconds"])
            total_seconds += dur_sec
            
            h, rem = divmod(dur_sec, 3600)
            m, s = divmod(rem, 60)
            duration_str = f"{h:02d}:{m:02d}:{s:02d}"
            
            sessions.append({
                "date": start_dt.strftime("%Y-%m-%d"),
                "start_time": start_dt.strftime("%H:%M"),
                "end_time": end_dt.strftime("%H:%M"),
                "duration": duration_str,
                "duration_seconds": dur_sec,
                "notes": merged_notes,
                "session_ids": session_ids,
                "session_entries": [raw_entries[sid] for sid in session_ids if sid in raw_entries],
            })
            
        # Build per-session maps keyed by session id string
        session_notes_map = {}
        session_todo_notes_map = {}
        session_todos_map = {}
        session_start_times_map = {}
        session_end_times_map = {}
        session_last_seen_times_map = {}
        for sid in raw_notes:
            sid_str = str(sid)
            if raw_notes.get(sid):
                session_notes_map[sid_str] = raw_notes[sid]
            if raw_todo_notes.get(sid):
                session_todo_notes_map[sid_str] = raw_todo_notes[sid]
            todos = raw_todos.get(sid, [])
            if todos:
                session_todos_map[sid_str] = todos
            session_start_times_map[sid_str] = raw_start_times.get(sid, 0)
            session_end_times_map[sid_str] = raw_end_times.get(sid)
            session_last_seen_times_map[sid_str] = raw_last_seen_times.get(sid, 0)

        th, trem = divmod(total_seconds, 3600)
        tm, ts = divmod(trem, 60)
        
        return {
            "project_name": project_name,
            "sessions": sessions,
            "total_duration": f"{th:02d}:{tm:02d}:{ts:02d}",
            "total_duration_seconds": total_seconds,
            "session_count": len(sessions),
            "notes": session_notes_map,
            "todo_notes": session_todo_notes_map,
            "todos": session_todos_map,
            "start_times": session_start_times_map,
            "end_times": session_end_times_map,
            "last_seen_times": session_last_seen_times_map,
        }


def get_pauses(since: float | None = None, until: float | None = None, limit: int = 500, kind: str | None = None) -> list[dict]:
    """Dashboard-side read of recorded pauses (tracker-owned table)."""
    if not DB_PATH.exists():
        return []
    with db_connection() as conn:
        ensure_pauses_table(conn)
        conn.commit()
    return _tracker_get_pauses(since=since, until=until, limit=limit, kind=kind)


def rebuild_pause_history(reason: str = "unknown") -> dict:
    """Backfill pauses from session gaps. Idempotent; safe on real data."""
    if not DB_PATH.exists():
        return {"ok": True, "created": 0, "skipped": 0}
    with db_connection() as conn:
        ensure_pauses_table(conn)
        conn.commit()
    return _rebuild_pauses(reason=reason)


def get_focus_timeline(
    days: int = 7,
    limit: int = 500,
    since: float | None = None,
    until: float | None = None,
) -> dict:
    """LLM-ready work + break timeline for focus analysis (not a UI feature).

    Returns {"events", "timeline_markdown", "session_count", "pause_count",
    "total_pause_seconds", "within_pause_count", "total_within_pause_seconds"}.
    pause_count/total_pause_seconds cover BREAKs between work;
    within_pause_count/total_within_pause_seconds cover PAUSEs inside one
    session. Times are local. Paste timeline_markdown into any LLM with:
    "Here is my Ableton activity with breaks. Where do I lose focus?"
    """
    if not DB_PATH.exists():
        return {
            "events": [],
            "timeline_markdown": (
                "# Ableton focus timeline\n\n_No sessions or pauses recorded yet._\n"
            ),
            "session_count": 0,
            "pause_count": 0,
            "total_pause_seconds": 0.0,
            "within_pause_count": 0,
            "total_within_pause_seconds": 0.0,
        }
    if since is None and days and days > 0:
        since = time.time() - float(days) * 86400
    with db_connection() as conn:
        ensure_pauses_table(conn)
        conn.commit()
    events = build_focus_timeline(since=since, until=until, limit=limit)
    between_seconds = sum(
        float(event.get("duration_seconds") or 0)
        for event in events
        if event.get("kind") == "pause"
        and event.get("pause_kind") != "within"
    )
    within_seconds = sum(
        float(event.get("duration_seconds") or 0)
        for event in events
        if event.get("kind") == "pause"
        and event.get("pause_kind") == "within"
    )
    return {
        "events": events,
        "timeline_markdown": format_focus_timeline_markdown(events),
        "session_count": sum(1 for event in events if event.get("kind") == "session"),
        "pause_count": sum(
            1 for event in events
            if event.get("kind") == "pause"
            and event.get("pause_kind") != "within"
        ),
        "total_pause_seconds": between_seconds,
        "within_pause_count": sum(
            1 for event in events
            if event.get("kind") == "pause"
            and event.get("pause_kind") == "within"
        ),
        "total_within_pause_seconds": within_seconds,
    }


def get_stats(month_value: str = "", recent_before: float | None = None) -> dict:
    if not DB_PATH.exists():
        return {"error": "No data yet — start the tracker first."}
    try:
        with db_connection() as conn:
            conn.execute("PRAGMA journal_mode=WAL")
            conn.row_factory = sqlite3.Row
            category_options, _ = get_category_maps(conn)
            project_categories = get_project_categories(conn)

            activity_rows = load_activity_rows(conn)
            daily_totals, hourly_totals = build_activity_rollups(activity_rows)

            projects = conn.execute("""
                SELECT project_name,
                       SUM(active_seconds) AS total_seconds,
                       COUNT(*) AS session_count,
                       MIN(start_time) AS first_seen,
                       MAX(COALESCE(end_time, last_seen_time, start_time)) AS last_seen,
                       AVG(active_seconds) AS avg_seconds
                FROM sessions
                WHERE active_seconds > 0
                GROUP BY project_name
                ORDER  BY total_seconds DESC
            """).fetchall()

            today = date.today()
            selected_month_start = parse_month_key(month_value) if month_value else today.replace(day=1)
            current_month_start = today.replace(day=1)
            if selected_month_start > current_month_start:
                selected_month_start = current_month_start
            selected_month_end = (
                selected_month_start.replace(day=28) + timedelta(days=4)
            ).replace(day=1) - timedelta(days=1)
            selected_month_key = selected_month_start.strftime("%Y-%m")
            previous_month_end = selected_month_start - timedelta(days=1)
            previous_month_start = previous_month_end.replace(day=1)
            last_year_ago = (today - timedelta(days=364)).isoformat()
            year_daily = [
                {"day": day, "total_seconds": total_seconds}
                for day, total_seconds in sorted(daily_totals.items())
                if day >= last_year_ago
            ]

            year_hourly = [
                {"day": day, "hour": hour, "active_seconds": active_seconds}
                for (day, hour), active_seconds in sorted(hourly_totals.items())
                if day >= last_year_ago
            ]

            recent_params: tuple[float, ...] = ()
            recent_before_clause = ""
            if recent_before and recent_before > 0:
                recent_before_clause = "AND start_time < ?"
                recent_params = (recent_before,)

            recent = conn.execute(f"""
                SELECT id, project_name, start_time, last_seen_time, end_time, active_seconds, notes, todo_notes, todos_json
                FROM   sessions
                WHERE  (active_seconds >= 5 OR end_time IS NULL)
                  {recent_before_clause}
                ORDER  BY start_time DESC
                LIMIT  240
            """, recent_params).fetchall()
            # Build notes, start-time, end-time, and last-seen maps from raw rows before condensation
            raw_notes = {}
            raw_todo_notes = {}
            raw_todos = {}
            raw_start_times = {}
            raw_end_times = {}
            raw_last_seen_times = {}
            raw_active_seconds = {}
            for r in recent:
                sid = int(r["id"])
                raw_notes[sid] = (r["notes"] or "").strip()
                raw_todo_notes[sid] = (r["todo_notes"] or "").strip()
                raw_todos[sid] = _parse_todos_json(r["todos_json"])
                raw_start_times[sid] = float(r["start_time"] or 0)
                raw_end_times[sid] = float(r["end_time"]) if r["end_time"] is not None else None
                raw_last_seen_times[sid] = float(r["last_seen_time"] or 0)
                raw_active_seconds[sid] = float(r["active_seconds"] or 0)
            condensed_recent = condense_recent_sessions(recent)
            recent_has_more = len(condensed_recent) > RECENT_SESSION_PAGE_SIZE
            recent = condensed_recent[:RECENT_SESSION_PAGE_SIZE]

            today_str   = today.isoformat()
            week_start_weekday = int(get_app_setting("week_start_weekday") or DEFAULT_WEEK_START_WEEKDAY)
            goal_week_start, goal_week_end = get_week_range(today, week_start_weekday)
            month_start_key = selected_month_start.isoformat()
            month_end_key = selected_month_end.isoformat()
            previous_month_start_key = previous_month_start.isoformat()
            previous_month_end_key = previous_month_end.isoformat()

            today_by_session = {}
            today_project_names = set()
            month_per_project = {}
            previous_month_per_project = {}
            week_per_project = {}
            for row in activity_rows:
                row_today_seconds = 0.0
                row_month_seconds = 0.0
                row_previous_month_seconds = 0.0
                end_time = row["end_time"] or row["last_seen_time"] or row["start_time"]
                for day_key, _hour, seconds in allocate_session_activity(
                    row["start_time"],
                    end_time,
                    row["active_seconds"],
                ):
                    if day_key == today_str:
                        row_today_seconds += seconds
                    if goal_week_start.isoformat() <= day_key <= today_str:
                        name = row["project_name"]
                        week_per_project[name] = week_per_project.get(name, 0.0) + seconds
                    if month_start_key <= day_key <= month_end_key:
                        row_month_seconds += seconds
                    if previous_month_start_key <= day_key <= previous_month_end_key:
                        row_previous_month_seconds += seconds
                if row_today_seconds > 0:
                    today_by_session[row["id"]] = today_by_session.get(row["id"],0) + row_today_seconds
                    today_project_names.add(row["project_name"])
                if row_month_seconds > 0:
                    project_name = row["project_name"]
                    month_per_project[project_name] = month_per_project.get(project_name, 0.0) + row_month_seconds
                if row_previous_month_seconds > 0:
                    project_name = row["project_name"]
                    previous_month_per_project[project_name] = (
                        previous_month_per_project.get(project_name, 0.0) + row_previous_month_seconds
                    )

            today_session_seconds = list(today_by_session.values())
            today_session_count = len(today_session_seconds)
            today_avg_session_seconds = (
                sum(today_session_seconds) / today_session_count
                if today_session_count
                else 0
            )

            def scalar(q, *p):
                return conn.execute(q, p).fetchone()[0] or 0

            total_s  = scalar("SELECT COALESCE(SUM(active_seconds),0) FROM sessions")
            today_s  = daily_totals.get(today_str, 0)
            week_s   = sum(
                seconds
                for day_key, seconds in daily_totals.items()
                if goal_week_start.isoformat() <= day_key <= goal_week_end.isoformat()
            )
            month_s  = sum(month_per_project.values())
            month_project_count = len(month_per_project)
            closed_session_count = scalar("SELECT COUNT(*) FROM sessions WHERE end_time IS NOT NULL")

            placeholders = ",".join("?" * len(UNTITLED_NAMES))
            unsaved_closed_count = conn.execute(
                f"""
                SELECT COUNT(*)
                FROM sessions
                WHERE end_time IS NOT NULL
                  AND LOWER(TRIM(project_name)) IN ({placeholders})
                """,
                tuple(UNTITLED_NAMES),
            ).fetchone()[0] or 0
            phantom_closed_count = count_phantom_sessions()

            # Streak: consecutive days with activity ending today (or yesterday, right after midnight)
            active_days = {day for day, seconds in daily_totals.items() if seconds > 0}
            streak = 0
            cursor_day = None
            if today.isoformat() in active_days:
                cursor_day = today
            elif (today - timedelta(days=1)).isoformat() in active_days:
                cursor_day = today - timedelta(days=1)

            while cursor_day and cursor_day.isoformat() in active_days:
                streak += 1
                cursor_day -= timedelta(days=1)

            production_run = calculate_production_run(daily_totals, today)

            # Compare equal, completed weekdays. Today's incomplete day is excluded
            # from both comparison periods, but remains in the current week total.
            completed_days = (today - goal_week_start).days
            comparison_seconds = sum(
                daily_totals.get((goal_week_start + timedelta(days=offset)).isoformat(), 0)
                for offset in range(completed_days)
            )
            previous_comparison_seconds = sum(
                daily_totals.get((goal_week_start + timedelta(days=offset - 7)).isoformat(), 0)
                for offset in range(completed_days)
            )
            week_days = [
                {"day": day_key, "total_seconds": seconds}
                for day_key, seconds in daily_totals.items()
                if goal_week_start.isoformat() <= day_key <= today_str and seconds > 0
            ]
            best_day = min(week_days, key=lambda row: (-row["total_seconds"], row["day"])) if week_days else None
            top_name = min(week_per_project, key=lambda name: (-week_per_project[name], name.casefold())) if week_per_project else None
            weekly_review = {
                "week_start": goal_week_start.isoformat(),
                "week_end": goal_week_end.isoformat(),
                "total_seconds": sum(week_per_project.values()),
                "top_project": {"project_name": top_name, "total_seconds": week_per_project[top_name]} if top_name else None,
                "best_day": best_day,
                "completed_days": completed_days,
                "comparison_seconds": comparison_seconds,
                "previous_comparison_seconds": previous_comparison_seconds,
            }

            now_ts = time.time()

            # Currently active session (end_time IS NULL)
            live = conn.execute("""
                SELECT project_name, start_time, last_seen_time, active_seconds
                FROM sessions
                WHERE end_time IS NULL ORDER BY start_time DESC LIMIT 1
            """).fetchone()
            live_duration_seconds = 0.0
            live_start_time = None
            ableton_has_project = False
            if live:
                live_start_time = float(live["start_time"] or 0)
                live_last_seen = float(live["last_seen_time"] or live_start_time or now_ts)
                live_active_seconds = float(live["active_seconds"] or 0)
                live_duration_seconds = max(
                    live_active_seconds,
                    0.0,
                )
                ableton_has_project = bool((live["project_name"] or "").strip())
            policy_status = read_tracking_status(conn,now_ts)
            ableton_running = bool(policy_status.get('running')) if policy_status else (True if ableton_has_project else is_ableton_running())
            tracking_paused = (DB_PATH.parent / "paused").exists()
            tracking_active = bool(live and not tracking_paused and
                (policy_status.get('state')=='tracking' if policy_status else 0<=now_ts-live_last_seen<=10))

            campaign_names = sorted(month_per_project, key=lambda name: (-month_per_project[name], name.casefold()))
            previous_campaign_names = sorted(previous_month_per_project, key=lambda name: (-previous_month_per_project[name], name.casefold()))
            month_ranks = {name: rank for rank, name in enumerate(campaign_names, 1)}
            previous_month_ranks = {name: rank for rank, name in enumerate(previous_campaign_names, 1)}

            project_rows = []
            for row in projects:
                project = dict(row)
                category = project_categories.get(project["project_name"])
                project["category_key"] = category["key"] if category else None
                project["category_label"] = category["label"] if category else None
                project["category_color"] = category["color"] if category else None
                project["display_name"] = project["project_name"]
                project["month_seconds"] = month_per_project.get(project["project_name"], 0)
                project["previous_month_seconds"] = previous_month_per_project.get(project["project_name"], 0)
                project["month_rank"] = month_ranks.get(project["project_name"])
                project["previous_month_rank"] = previous_month_ranks.get(project["project_name"])
                project["rank_delta"] = (
                    previous_month_ranks[project["project_name"]] - month_ranks[project["project_name"]]
                    if project["project_name"] in month_ranks and project["project_name"] in previous_month_ranks
                    else None
                )
                project["month_share_percent"] = (
                    project["month_seconds"] / month_s * 100.0 if month_s else 0.0
                )
                project["is_live_project"] = bool(
                    live and project["project_name"] == live["project_name"]
                )
                project["song_key"] = songs.song_key(project["project_name"])
                project_rows.append(project)

            recent_rows = []
            for row in recent:
                category = project_categories.get(row["project_name"])
                session_ids = row.get("session_ids", [])
                # Build per-session notes, start-times, end-times, and last-seen maps
                session_notes = {}
                session_todo_notes = {}
                session_todos = {}
                session_start_times = {}
                session_end_times = {}
                session_last_seen_times = {}
                session_active_seconds = {}
                for sid in session_ids:
                    note = raw_notes.get(sid, "")
                    if note:
                        session_notes[str(sid)] = note
                    todo_note = raw_todo_notes.get(sid, "")
                    if todo_note:
                        session_todo_notes[str(sid)] = todo_note
                    todos = raw_todos.get(sid, [])
                    if todos:
                        session_todos[str(sid)] = todos
                    session_start_times[str(sid)] = raw_start_times.get(sid, 0)
                    session_end_times[str(sid)] = raw_end_times.get(sid)
                    session_last_seen_times[str(sid)] = raw_last_seen_times.get(sid, 0)
                    session_active_seconds[str(sid)] = raw_active_seconds.get(sid, 0)
                recent_rows.append(
                    {
                        "project_name": row["project_name"],
                        "display_name": row["project_name"],
                        "start_time": row["start_time"],
                        "end_time": row["end_time"],
                        "active_seconds": row["active_seconds"],
                        "session_ids": session_ids,
                        "session_notes": session_notes,
                        "session_todo_notes": session_todo_notes,
                        "session_todos": session_todos,
                        "session_start_times": session_start_times,
                        "session_end_times": session_end_times,
                        "session_last_seen_times": session_last_seen_times,
                        "session_active_seconds": session_active_seconds,
                        "category_key": category["key"] if category else None,
                        "category_label": category["label"] if category else None,
                        "category_color": category["color"] if category else None,
                    }
                )

            planner_overdue_todos = 0
            planner_due_today_todos = 0
            try:
                today_iso = today.isoformat()
                row_counts = conn.execute(
                    """SELECT
                           SUM(CASE WHEN due_date != '' AND due_date < ? THEN 1 ELSE 0 END),
                           SUM(CASE WHEN due_date = ? THEN 1 ELSE 0 END)
                       FROM song_tasks WHERE done_at IS NULL""",
                    (today_iso, today_iso),
                ).fetchone()
                if row_counts:
                    planner_overdue_todos = int(row_counts[0] or 0)
                    planner_due_today_todos = int(row_counts[1] or 0)
            except sqlite3.OperationalError:
                pass

            return {
                "summary": {
                    "total_seconds":  total_s,
                    "today_seconds":  today_s,
                    "today_average_session_seconds": today_avg_session_seconds,
                    "today_session_count": today_session_count,
                    "today_project_count": len(today_project_names),
                    "week_seconds":   week_s,
                    "goal_week_start": goal_week_start.isoformat(),
                    "goal_week_end": goal_week_end.isoformat(),
                    "week_start_weekday": week_start_weekday,
                    "week_start_weekday_name": WEEKDAY_NAMES[week_start_weekday],
                    "week_end_weekday_name": WEEKDAY_NAMES[(week_start_weekday + 6) % 7],
                    "month_seconds":  month_s,
                    "month_project_count": month_project_count,
                    "selected_month": selected_month_key,
                    "selected_month_start": month_start_key,
                    "selected_month_end": month_end_key,
                    "selected_month_label": selected_month_start.strftime("%B %Y"),
                    "selected_month_is_current": selected_month_key == current_month_start.strftime("%Y-%m"),
                    "project_count":  len(projects),
                    "streak_days":    streak,
                    "production_run": production_run,
                    "live_project":   live["project_name"] if live else None,
                    "live_song_key":  songs.song_key(live["project_name"]) if live and live["project_name"] else "",
                    "planner_overdue_todos": planner_overdue_todos,
                    "planner_due_today_todos": planner_due_today_todos,
                    "live_session_start_time": live_start_time,
                    "live_session_duration_seconds": live_duration_seconds,
                    "live_session_recorded_seconds": max(float(live["active_seconds"] or 0), 0) if live else 0,
                    "live_session_last_seen_time": float(live["last_seen_time"] or 0) if live else None,
                    "weekly_review": weekly_review,
                    "tracking_paused": tracking_paused,
                    "tracking_active": tracking_active,
                    "tracking_status": policy_status,
                    "tracking_policy": POLICY_TEXT,
                    "historical_precision": "Older sessions use estimated hour/day allocation.",
                    "ableton_running": ableton_running,
                    "ableton_has_project": ableton_has_project,
                    "generated_at": now_ts,
                    "closed_session_count": closed_session_count,
                    "unsaved_closed_count": unsaved_closed_count,
                    "phantom_closed_count": phantom_closed_count,
                },
                "projects": project_rows,
                "year_daily": [dict(r) for r in year_daily],
                "year_hourly": [dict(r) for r in year_hourly],
                "recent": recent_rows,
                "recent_has_more": recent_has_more,
                "recent_oldest_start_time": min((row["start_time"] for row in recent_rows), default=None),
                "category_options": category_options,
                "custom_category_limit": MAX_CUSTOM_CATEGORIES,
                "custom_category_count": len(category_options),
            }
    except sqlite3.Error as e:
        return {"error": str(e)}
    except Exception:
        traceback.print_exc()
        raise


# ─────────────────────────────────────────────────────────────
#  HTML template
# ─────────────────────────────────────────────────────────────

_STATIC_ASSET_RE = re.compile(r'"(/static/([^"?]+))(?:\?[^"]*)?"')


def _load_html() -> str:
    if TEMPLATE_PATH.exists():
        html = TEMPLATE_PATH.read_text(encoding="utf-8")
        # Static files are cached for an hour. Version every local asset by mtime so
        # source updates never mix a fresh template with stale CSS/JavaScript.
        def _version_asset(match: re.Match) -> str:
            rel = match.group(2)
            path = (STATIC_DIR / rel).resolve()
            try:
                path.relative_to(STATIC_DIR.resolve())
            except ValueError:
                return match.group(0)
            if path.is_file():
                return f'"/static/{rel}?v={path.stat().st_mtime_ns}"'
            return match.group(0)

        return _STATIC_ASSET_RE.sub(_version_asset, html)
    raise FileNotFoundError(f"Dashboard template missing: {TEMPLATE_PATH}")


# -- On Deck ----------------------------------------------------------------

ON_DECK_SNOOZE_DAYS = (7, 30)


PLANNED_OPEN_ERROR = "This project has no Live set yet. Save one in Live with the same name, or link a Live set."


class OnDeckConflict(Exception):
    """The client acted on a song that is no longer On Deck."""


def get_on_deck(now: float | None = None) -> dict:
    """The menu-bar On Deck model plus the fields the dashboard edits in place."""
    now = time.time() if now is None else now
    all_songs = songs.load_songs(DB_PATH, now=now)
    model = songs.panel_model(all_songs, datetime.fromtimestamp(now).date())
    model["track_stages"] = [(stage, songs.STAGE_LABELS[stage]) for stage in songs.TRACK_STAGES]
    deck = songs.current_deck(all_songs)
    if deck:
        due = songs._effective_due(deck)
        own_due = songs._parse_date(deck["due_date"])
        model.update(inferred_stage=deck["inferred_stage"], due_value=due.isoformat() if due else "",
                     due_source="song" if own_due else "legacy" if due else "",
                     seconds=deck["seconds"], open_name=deck["open_name"])
    return model


def on_deck_action(payload: dict) -> dict:
    action = payload.get("action")
    key = str(payload.get("key") or "")
    if action == "pick":
        snooze = payload.get("snooze_days")
        if snooze is not None and snooze not in ON_DECK_SNOOZE_DAYS:
            raise ValueError("Snooze for 7 or 30 days")
        songs.put_on_deck(DB_PATH, key, snooze_previous_days=snooze)
        return get_on_deck()
    if action == "snooze":
        days = payload.get("days")
        if days not in ON_DECK_SNOOZE_DAYS:
            raise ValueError("Snooze for 7 or 30 days")
    elif action not in ("stage", "due", "task", "task_done", "open"):
        raise ValueError("Unknown On Deck action")
    deck = songs.current_deck(songs.load_songs(DB_PATH))
    if not deck or deck["key"] != key:
        raise OnDeckConflict("On Deck changed in another window. Showing the current song.")
    next_up = None
    if action == "snooze":
        songs.snooze_deck(DB_PATH, payload["days"], key=key)
    elif action == "stage":
        new_stage = str(payload.get("stage") or "")
        prev_lane = deck.get("lane") if new_stage == "released" else None
        songs.set_stage(DB_PATH, key, new_stage)
        if prev_lane:
            next_up = songs.lane_next_up(DB_PATH, prev_lane)
    elif action == "due":
        songs.set_due_date(DB_PATH, key, str(payload.get("date") or ""))
    elif action == "task":
        songs.set_next_task(DB_PATH, key, str(payload.get("text") or ""))
    elif action == "task_done":
        songs.complete_next_task(DB_PATH, key)
    elif action == "open":
        if deck.get("planned") or not deck.get("files"):
            raise ValueError(PLANNED_OPEN_ERROR)
        open_project(resolve_song_path(DB_PATH, deck, resolver=resolve_project_path), find_ableton_app())
    result = get_on_deck()
    if next_up:
        result["next_up"] = next_up
    return result


def get_lanes(now: float | None = None) -> dict:
    return songs.lanes_model(DB_PATH, now=now)


def lanes_action(payload: dict, now: float | None = None) -> dict:
    action = payload.get("action")
    if action == "assign":
        key = str(payload.get("key") or "")
        if not key:
            raise ValueError("Song key is required")
        lane = payload.get("lane")
        if lane is not None and not isinstance(lane, str):
            raise ValueError("Unknown lane")
        songs.assign_lane(DB_PATH, key, lane, now=now)
    elif action == "deck":
        key = str(payload.get("key") or "")
        if not key:
            raise ValueError("Song key is required")
        songs.set_lane_deck(DB_PATH, key, now=now)
    elif action == "focus":
        lane = payload.get("lane")
        if not isinstance(lane, str):
            raise ValueError("Unknown lane")
        songs.set_now_lane(DB_PATH, lane, now=now)
    elif action == "move":
        key = str(payload.get("key") or "")
        if not key:
            raise ValueError("Song key is required")
        songs.move_in_lane(DB_PATH, key, payload.get("delta"), now=now)
    elif action == "place":
        key = str(payload.get("key") or "")
        if not key:
            raise ValueError("Song key is required")
        lane = payload.get("lane")
        if lane is not None and not isinstance(lane, str):
            raise ValueError("Unknown lane")
        songs.place_card(DB_PATH, key, lane, now=now)
        return {"ok": True, "lanes": get_lanes(now=now), "board": get_board(now=now)}
    else:
        raise ValueError("Unknown lanes action")
    return get_lanes(now=now)


def _board_card(project: dict, song: dict, is_today: bool, is_deck: bool) -> dict:
    col = song.get("column") or songs.column_of(song)
    due_kind = song.get("due_kind", "")
    return {
        "key": project["key"],
        "title": project["title"],
        "lane": project["in_lane"],
        "column": col,
        "forward": songs.forward_step(col),
        "stage": project["stage"],
        "inferred_stage": song["inferred_stage"],
        "group": project["group"],
        "settled": bool(project["settled"]),
        "list_override": project["list_override"],
        "is_today": is_today,
        "is_deck": is_deck,
        "next_task": song["next_task"],
        "due_value": project["due_value"],
        "due_kind": due_kind,
        "due": project["due"],
        "overdue": False if due_kind == "suggested" else bool(project["overdue"]),
        "planned": bool(song.get("planned")),
        "last_seen": song["last_seen"],
        "todo_open": project["todo_open"],
        "seconds": song["seconds"],
        "file_count": len(song["files"]),
        "hold_reason": project["hold_reason"],
        "hold_until": project["hold_until"],
        "release_info": project["release_info"],
    }


def _board_suggestion(song: dict) -> dict:
    due = songs._effective_due(song)
    return {
        "key": song["key"],
        "title": songs.song_title(song),
        "lane": song.get("lane") or "",
        "stage": song["stage"],
        "seconds": song["seconds"],
        "due_value": due.isoformat() if due else "",
    }


def _is_board_project(project: dict, song: dict) -> bool:
    if project["group"] != "active":
        return False
    return bool(
        project["list_override"] == "active"
        or project["in_lane"]
        or song.get("manual_stage")
        or project["on_deck"]
        or project["priority"]
        or song.get("planned")
    )


def _is_new_from_live(project: dict, song: dict, cutoff: float) -> bool:
    return (
        project["group"] == "active"
        and not _is_board_project(project, song)
        and song["last_seen"] >= cutoff
        and song["seconds"] >= songs.MIN_SUGGEST_SECONDS
    )


def _release_dates_by_key() -> dict[str, str]:
    if not DB_PATH.exists():
        return {}
    dates: dict[str, str] = {}
    try:
        conn = sqlite3.connect(DB_PATH.as_uri() + "?mode=ro", uri=True, timeout=3)
    except sqlite3.OperationalError:
        return {}
    try:
        with conn:
            rows = songs._optional_rows(
                conn,
                "SELECT song_key, value FROM song_events WHERE kind = 'release' ORDER BY at ASC, id ASC",
            )
    finally:
        conn.close()
    for sk, val in rows:
        try:
            data = json.loads(val)
        except (TypeError, ValueError):
            continue
        if isinstance(data, dict) and data.get("date"):
            dates[sk] = str(data["date"])
    return dates


def get_board(now: float | None = None) -> dict:
    """Unified board read model composing columns, planner state, Today deck, tray, and shelves."""
    now = time.time() if now is None else now
    today_date = datetime.fromtimestamp(now).date()
    cutoff = now - songs.NEW_FROM_LIVE_DAYS * 86400
    mode = get_app_setting("new_live_sets_mode", "tray")
    if mode not in VALID_NEW_LIVE_SETS_MODES:
        mode = "tray"

    lanes = songs.lanes_model(DB_PATH, now=now)
    all_songs = songs.load_songs(DB_PATH, now=now)
    songs_by_key = {s["key"]: s for s in all_songs}
    overview = planner.get_overview(DB_PATH, now=now)

    if mode == "auto":
        adopted_any = False
        for p in overview["projects"]:
            song = songs_by_key.get(p["key"])
            if song is None:
                continue
            if _is_new_from_live(p, song, cutoff):
                planner.adopt(DB_PATH, p["key"], now=now)
                adopted_any = True
        if adopted_any:
            lanes = songs.lanes_model(DB_PATH, now=now)
            all_songs = songs.load_songs(DB_PATH, now=now)
            songs_by_key = {s["key"]: s for s in all_songs}
            overview = planner.get_overview(DB_PATH, now=now)

    on_deck = get_on_deck(now=now)
    today_key = on_deck.get("key") if on_deck.get("mode") == "set" else None

    lane_deck_keys = {l["deck"]["key"] for l in lanes["lanes"] if l["deck"]}
    projects_by_key = {p["key"]: p for p in overview["projects"]}
    cards_by_key: dict[str, dict] = {}
    for p in overview["projects"]:
        k = p["key"]
        song = songs_by_key.get(k)
        if song is None:
            continue
        col = song.get("column") or songs.column_of(song)
        is_today = (k == today_key)
        is_deck = (p["group"] == "active" and k in lane_deck_keys and col == p["in_lane"])
        cards_by_key[k] = _board_card(p, song, is_today, is_deck)
        if song.get("work_type"):
            cards_by_key[k]["work_type"] = song["work_type"]

    lanes_by_key = {l["key"]: l for l in lanes["lanes"]}
    columns = []
    placed_keys: set[str] = set()
    for col_key, col_label in songs.COLUMNS:
        cards = []
        lane_obj = lanes_by_key.get(col_key)
        if lane_obj:
            ordered = ([lane_obj["deck"]] if lane_obj["deck"] else []) + list(lane_obj["queue"])
            for item in ordered:
                card = cards_by_key.get(item["key"])
                proj = projects_by_key.get(item["key"])
                song = songs_by_key.get(item["key"])
                if (
                    card
                    and proj
                    and song
                    and card["group"] == "active"
                    and card.get("work_type") != "Sample pack" and card["column"] == col_key
                    and _is_board_project(proj, song)
                ):
                    cards.append(card)
                    placed_keys.add(card["key"])
        no_lane_cards = []
        for p in overview["projects"]:
            k = p["key"]
            if k in placed_keys:
                continue
            card = cards_by_key[k]
            song = songs_by_key[k]
            if card["group"] == "active" and card.get("work_type") != "Sample pack" and card["column"] == col_key and _is_board_project(p, song):
                no_lane_cards.append(((-p["priority"], -song["last_seen"], card["title"].casefold()), card))
        no_lane_cards.sort(key=lambda pair: pair[0])
        for _, card in no_lane_cards:
            cards.append(card)
            placed_keys.add(card["key"])
        columns.append({"key": col_key, "label": col_label, "cards": cards})

    not_on_board_active = []
    not_on_board_dormant = []
    on_hold = []
    done = []
    released = []
    set_aside = []
    for p in overview["projects"]:
        k = p["key"]
        card = cards_by_key[k]
        song = songs_by_key[k]
        grp = card["group"]
        if grp == "archive":
            done.append(card)
            if song["stage"] == "released" or song.get("legacy_status") == "finished":
                released.append(card)
            else:
                set_aside.append(card)
        elif grp == "on_hold":
            on_hold.append(card)
        elif grp == "dormant":
            not_on_board_dormant.append(card)
        elif k not in placed_keys:
            not_on_board_active.append(card)

    release_dates = _release_dates_by_key()
    released.sort(key=lambda c: (release_dates.get(c["key"], ""), c["last_seen"]), reverse=True)

    unlinked_planned = [s for s in all_songs if s.get("planned") and len(s["key"]) >= 3]
    new_from_live = []
    for card in sorted(not_on_board_active, key=lambda c: (-c["last_seen"], c["title"].casefold())):
        k = card["key"]
        song = songs_by_key[k]
        proj = projects_by_key[k]
        if not _is_new_from_live(proj, song, cutoff):
            continue
        matches = [p for p in unlinked_planned if p["key"] in k]
        link = None
        if matches:
            best = max(matches, key=lambda p: (len(p["key"]), p.get("planned_at") or 0.0))
            link = {"key": best["key"], "title": songs.song_title(best)}
        new_from_live.append({
            "key": k,
            "title": card["title"],
            "last_seen": song["last_seen"],
            "seconds": song["seconds"],
            "file_count": len(song["files"]),
            "suggested_column": planner.suggested_column_for(song),
            "suggested_link": link,
        })

    not_on_board = not_on_board_active + not_on_board_dormant
    due_today = [item for item in overview["agenda"] if item.get("bucket") in ("overdue", "today")]

    seen_sugg: set[str] = set()
    board_suggestions: list[dict] = []
    for s in songs.suggestions(all_songs, today_date):
        c = cards_by_key.get(s["key"])
        if c and c["group"] not in ("archive", "on_hold") and not c["is_today"] and s["key"] not in seen_sugg:
            seen_sugg.add(s["key"])
            board_suggestions.append(_board_suggestion(s))
    for lane_obj in lanes["lanes"]:
        deck_item = lane_obj["deck"]
        if not deck_item:
            continue
        dk = deck_item["key"]
        c = cards_by_key.get(dk)
        if c and c["group"] == "active" and not c["is_today"] and dk not in seen_sugg:
            seen_sugg.add(dk)
            board_suggestions.append(_board_suggestion(songs_by_key[dk]))

    today_card = cards_by_key.get(today_key) if today_key else None
    board_count = sum(len(col["cards"]) for col in columns)

    return {
        "now_lane": lanes["now_lane"],
        "today": today_card,
        "suggestions": board_suggestions,
        "columns": columns,
        "released": released,
        "paused": {"on_hold": on_hold, "set_aside": set_aside},
        "new_from_live": new_from_live,
        "new_live_sets_mode": mode,
        "not_on_board": not_on_board,
        "on_hold": on_hold,
        "done": done,
        "due_today": due_today,
        "counts": {
            "board": board_count,
            "not_on_board": len(not_on_board),
            "on_hold": len(on_hold),
            "done": len(done),
            "due_today": len(due_today),
            "released": len(released),
            "paused": len(on_hold) + len(set_aside),
            "new_from_live": len(new_from_live),
        },
    }


def get_song_planner_list(query: str = "", now: float | None = None) -> dict:
    now = time.time() if now is None else now
    today = datetime.fromtimestamp(now).date()
    q = (query or "").strip()
    needle = q.casefold()
    all_songs = songs.load_songs(DB_PATH, now=now)
    counts = songs.open_task_counts(DB_PATH, now=now)
    items = []
    for song in all_songs:
        if needle and not any(needle in text.casefold() for text in (song["title"], song["key"], song["custom_title"])):
            continue
        due = songs._effective_due(song)
        disp = songs.deck_display(song, today)
        items.append(
            {
                "key": song["key"],
                "title": songs.song_title(song),
                "full_title": song["title"],
                "stage": song["stage"],
                "stage_label": disp["stage_label"],
                "due_value": due.isoformat() if due else "",
                "due": disp["due"],
                "overdue": disp["overdue"],
                "on_deck": bool(song["on_deck"]),
                "settled": bool(song["settled"]),
                "open_tasks": counts.get(song["key"], 0),
            }
        )
        if not needle and len(items) >= 500:
            break
    return {"query": q, "songs": items}


def get_song_planner_song(key: str, now: float | None = None) -> dict:
    now = time.time() if now is None else now
    today = datetime.fromtimestamp(now).date()
    all_songs = songs.load_songs(DB_PATH, now=now)
    song = next((s for s in all_songs if s["key"] == key), None)
    if song is None:
        raise LookupError("That song is no longer in the tracker")
    due = songs._effective_due(song)
    own_due = songs._parse_date(song["due_date"])
    disp = songs.deck_display(song, today)
    _, due_hint = songs.propose_due_date(all_songs, song, today)
    return {
        "song": {
            "key": song["key"],
            "title": song["title"],
            "display_title": disp["display_title"],
            "stage": song["stage"],
            "stage_label": disp["stage_label"],
            "inferred_stage": song["inferred_stage"],
            "due_value": due.isoformat() if due else "",
            "due_source": "song" if own_due else "legacy" if due else "",
            "due": disp["due"],
            "due_hint": due_hint,
            "overdue": disp["overdue"],
            "on_deck": bool(song["on_deck"]),
            "settled": bool(song["settled"]),
            "seconds": song["seconds"],
            "open_name": song["open_name"],
        },
        "tasks": songs.list_song_tasks(DB_PATH, key, now=now),
    }


def _parse_task_id(raw_id) -> int:
    if isinstance(raw_id, bool) or raw_id is None:
        raise ValueError("Task id is required")
    try:
        return int(raw_id)
    except (TypeError, ValueError):
        raise ValueError("Task id must be an integer")


def song_planner_action(payload: dict, now: float | None = None) -> dict:
    action = payload.get("action")
    if action not in ("due", "stage", "task_add", "task_update", "task_delete"):
        raise ValueError("Unknown song planner action")
    key = str(payload.get("key") or "")
    songs._find(songs.load_songs(DB_PATH, now=now), key)
    if action == "due":
        songs.set_due_date(DB_PATH, key, str(payload.get("date") or ""), now=now)
    elif action == "stage":
        songs.set_stage(DB_PATH, key, str(payload.get("stage") or ""), now=now)
    elif action == "task_add":
        songs.add_song_task(
            DB_PATH,
            key,
            str(payload.get("text") or ""),
            due_date=str(payload.get("due_date") or ""),
            now=now,
        )
    elif action == "task_update":
        task_id = _parse_task_id(payload.get("id"))
        text = str(payload["text"] or "") if "text" in payload and payload["text"] is not None else None
        due_date = str(payload["due_date"] or "") if "due_date" in payload and payload["due_date"] is not None else None
        done = None
        if "done" in payload and payload["done"] is not None:
            if not isinstance(payload["done"], bool):
                raise ValueError("done must be a boolean")
            done = payload["done"]
        songs.update_song_task(DB_PATH, key, task_id, text=text, due_date=due_date, done=done, now=now)
    elif action == "task_delete":
        task_id = _parse_task_id(payload.get("id"))
        songs.delete_song_task(DB_PATH, key, task_id, now=now)
    return get_song_planner_song(key, now=now)


def get_planner(key=None, contact=None, now: float | None = None) -> dict:
    """Planner overview, one project's detail (key) or one contact's detail (contact)."""
    if key is not None:
        return planner.get_project(DB_PATH, key, now=now)
    if contact is not None:
        return planner.get_contact(DB_PATH, planner._id(contact, "Contact"), now=now)
    return planner.get_overview(DB_PATH, now=now)


PLANNER_ACTIONS = ("hold", "hold_card", "resume", "priority", "notes", "due", "stage", "todo_add", "todo_update", "todo_delete",
                   "contact_save", "contact_delete", "contact_link", "contact_unlink", "list", "open", "rename",
                   "merge", "unalias", "move", "advance", "release", "create", "adopt", "dismiss", "unpin",
                   "release_info", "cover")


def _planner_project(key: str, now) -> dict:
    return {"view": "project", **planner.get_project(DB_PATH, key, now=now)}


def _planner_overview(now) -> dict:
    return {"view": "overview", **planner.get_overview(DB_PATH, now=now)}


def planner_action(payload: dict, now: float | None = None) -> dict:
    action = payload.get("action")
    if action not in PLANNER_ACTIONS:
        raise ValueError("Unknown planner action")
    key = planner._key(payload.get("key"))
    if action == "hold":
        planner.set_hold(DB_PATH, key, payload.get("reason"), payload.get("until"), payload.get("waiting_on"), now=now)
    elif action == "hold_card":
        planner.hold_card(DB_PATH, key, payload.get("reason", ""), payload.get("until", ""), now=now)
        return {"ok": True, **_planner_project(key, now), "board": get_board(now=now)}
    elif action == "resume":
        planner.resume(DB_PATH, key, now=now)
    elif action == "priority":
        planner.set_priority(DB_PATH, key, payload.get("value"), now=now)
    elif action == "notes":
        planner.set_notes(DB_PATH, key, payload.get("text"), now=now)
    elif action == "due":
        planner.set_due(DB_PATH, key, payload.get("date"), now=now)
    elif action == "stage":
        new_stage = payload.get("stage")
        prev_lane = None
        if new_stage == "released":
            existing = next((s for s in songs.load_songs(DB_PATH, now=now) if s["key"] == key), None)
            prev_lane = existing.get("lane") if existing else None
        planner.set_stage(DB_PATH, key, new_stage, now=now)
        resp = _planner_project(key, now)
        if prev_lane:
            next_up = songs.lane_next_up(DB_PATH, prev_lane, now=now)
            if next_up:
                resp["next_up"] = next_up
        return resp
    elif action == "merge":
        target_key = planner._key(payload.get("target_key"))
        merged_key = planner.merge(DB_PATH, key, target_key, now=now)
        return {**_planner_project(merged_key, now), "merged_into": merged_key}
    elif action == "unalias":
        file_name = str(payload.get("file_name") or "")
        planner.unalias(DB_PATH, file_name, now=now)
        if key and key in planner.known_song_keys(DB_PATH, now=now):
            return _planner_project(key, now)
        return _planner_overview(now)
    elif action == "list":
        planner.set_list(DB_PATH, key, payload.get("value"), now=now)
    elif action == "rename":
        planner.rename(DB_PATH, key, payload.get("name"), now=now)
    elif action == "todo_add":
        planner.add_todo(DB_PATH, key, payload.get("text"), payload.get("due_date"), now=now)
        return _planner_project(key, now) if key else _planner_overview(now)
    elif action in ("todo_update", "todo_delete"):
        task_id = _parse_task_id(payload.get("id"))
        if action == "todo_delete":
            songs.delete_song_task(DB_PATH, key, task_id, now=now)
        else:
            text, due, done = payload.get("text"), payload.get("due_date"), payload.get("done")
            if done is not None and not isinstance(done, bool):
                raise ValueError("done must be a boolean")
            if (text is not None and not isinstance(text, str)) or (due is not None and not isinstance(due, str)):
                raise ValueError("text and due_date must be text")
            songs.update_song_task(DB_PATH, key, task_id, text=text, due_date=due, done=done, now=now)
        if key and key in planner.known_song_keys(DB_PATH, now=now):
            return _planner_project(key, now)
        return _planner_overview(now)
    elif action == "contact_save":
        contact_id = planner.save_contact(DB_PATH, payload.get("id"), payload.get("name"), payload.get("role"),
                                          payload.get("email"), payload.get("phone"), payload.get("notes"), now=now)
        return {"view": "contact", **planner.get_contact(DB_PATH, contact_id, now=now)}
    elif action == "contact_delete":
        planner.delete_contact(DB_PATH, payload.get("id"), now=now)
        return _planner_overview(now)
    elif action == "contact_link":
        planner.link_contact(DB_PATH, payload.get("id"), key, now=now)
    elif action == "contact_unlink":
        planner.unlink_contact(DB_PATH, payload.get("id"), key, now=now)
        if payload.get("from") == "contact" or key not in planner.known_song_keys(DB_PATH, now=now):
            return {"view": "contact", **planner.get_contact(DB_PATH, planner._id(payload.get("id")), now=now)}
    elif action == "move":
        planner.move(DB_PATH, key, payload.get("column"), now=now)
        return {**_planner_project(key, now), "board": get_board(now=now)}
    elif action == "advance":
        existing = next((s for s in songs.load_songs(DB_PATH, now=now) if s["key"] == key), None)
        prev_lane = existing.get("lane") if existing else None
        res = planner.advance(DB_PATH, key, now=now)
        resp = {**_planner_project(key, now), "board": get_board(now=now)}
        if prev_lane and prev_lane != res.get("lane"):
            next_up = songs.lane_next_up(DB_PATH, prev_lane, now=now)
            if next_up:
                resp["next_up"] = next_up
        return resp
    elif action == "release":
        existing = next((s for s in songs.load_songs(DB_PATH, now=now) if s["key"] == key), None)
        prev_lane = existing.get("lane") if existing else None
        planner.release(
            DB_PATH,
            key,
            payload.get("date", ""),
            payload.get("note", ""),
            payload.get("link", ""),
            now=now,
        )
        resp = {**_planner_project(key, now), "board": get_board(now=now)}
        if prev_lane:
            next_up = songs.lane_next_up(DB_PATH, prev_lane, now=now)
            if next_up:
                resp["next_up"] = next_up
        return resp
    elif action == "create":
        created_key = planner.create_planned(
            DB_PATH,
            payload.get("title"),
            due_date=payload.get("due_date", ""),
            now=now,
        )
        return {**_planner_project(created_key, now), "board": get_board(now=now), "created_key": created_key}
    elif action == "adopt":
        planner.adopt(DB_PATH, key, now=now)
        return {**_planner_project(key, now), "board": get_board(now=now)}
    elif action == "dismiss":
        planner.dismiss(DB_PATH, key, now=now)
        return {**_planner_project(key, now), "board": get_board(now=now)}
    elif action == "release_info":
        planner.set_release_info(DB_PATH, key, payload.get("fields"), now=now)
    elif action == "cover":
        planner.set_cover(DB_PATH, key, payload.get("data"), now=now)
    elif action == "unpin":
        songs.unpin(DB_PATH, key, now=now)
        return {**_planner_project(key, now), "board": get_board(now=now)}
    elif action == "open":
        song = planner._require_song(DB_PATH, key, time.time() if now is None else now)
        if song.get("planned") or not song.get("files"):
            raise ValueError(PLANNED_OPEN_ERROR)
        open_project(resolve_song_path(DB_PATH, song, resolver=resolve_project_path), find_ableton_app())
        return {}
    return _planner_project(key, now)


DOWNLOADS = Path.home() / "Downloads"
AUDIO_TYPES = {'.wav':'audio/wav', '.aiff':'audio/aiff', '.aif':'audio/aiff',
               '.mp3':'audio/mpeg', '.m4a':'audio/mp4', '.flac':'audio/flac'}
STEM_FOLDER = re.compile(r'\bstems?\b', re.I)
EXPORT_FOLDER = re.compile(r'\b(exports?|bounces?|renders?|mixdowns?|masters?)\b', re.I)


def backup_library():
    """Take a consistent SQLite snapshot including committed WAL changes."""
    root = DB_PATH.parent/'backups'
    root.mkdir(mode=0o700, exist_ok=True)
    target = root/f'tracker-{date.today().isoformat()}.db'
    if target.exists():
        return
    temporary = target.with_suffix('.part')
    temporary.unlink(missing_ok=True)
    try:
        with db_connection() as source, closing(sqlite3.connect(temporary)) as snapshot:
            source.backup(snapshot, pages=256)
            snapshot.execute('PRAGMA journal_mode=DELETE')
            if snapshot.execute('PRAGMA quick_check').fetchone()!=('ok',):
                raise sqlite3.DatabaseError('Invalid backup')
        temporary.replace(target)
        for old in sorted(root.glob('tracker-????-??-??.db'), reverse=True)[7:]:
            if re.fullmatch(r'tracker-\d{4}-\d{2}-\d{2}\.db',old.name):
                old.unlink()
    finally:
        temporary.unlink(missing_ok=True)


def audio_records(names, background=False):
    import projects as catalog
    if not names:
        return []
    records = []
    for pin in catalog.load_pinned_folders(DB_PATH):
        records.extend(catalog._scan_folder(Path(pin['path']), time.monotonic()+catalog.SCAN_SECONDS)[0])
    for volume in catalog._external_volume_roots()[0]:
        records.extend(catalog._spotlight_matches(names, only_in=str(volume)))
    if not background:
        records.extend(catalog._spotlight_matches(names))
    return records


def audio_folders(names, records):
    import projects as catalog
    folders, missing, warnings = {}, set(), []
    for name in names:
        paths = {Path(r['path']).parent.resolve() for r in records
                 if catalog._match_tier(name,r['name']) == 0 and not Path(r['path']).is_symlink()}
        if len(paths)==1:
            folders.setdefault(paths.pop(), []).append(name)
        elif paths:
            warnings.append(name+' · multiple folders')
        else:
            missing.add(name)
    return folders, missing, warnings


def audio_id(path):
    stat = path.stat()
    return hashlib.sha256(f'{path}:{stat.st_mtime_ns}:{stat.st_size}'.encode()).hexdigest()


def remember_audio(folders, files):
    """Store the last observed listing only. Audio stays on the source volume."""
    rows = []
    for number, folder in enumerate(sorted(folders),1):
        listing = [dict(id=token,name=item['label'].split(' · ',1)[1],
                        modified=item['modified']//1_000_000,stem=item['stem'])
                   for token,item in files.items() if item['folder']==number]
        if not listing or not folder.is_dir():
            continue
        payload = json.dumps(sorted(listing,key=lambda item:item['modified'],reverse=True))
        rows.extend((name,payload) for name in folders[folder])
    if rows:
        with db_connection() as conn, conn:
            conn.executemany("""INSERT INTO audio_listings(set_name,listing) VALUES(?,?)
                ON CONFLICT(set_name) DO UPDATE SET listing=excluded.listing
                WHERE listing!=excluded.listing""",rows)


def sync_library():
    names = list({f['name'] for p in songs.load_songs(DB_PATH) for f in p['files']})
    folders, _, _ = audio_folders(names,audio_records(names,background=True))
    for folder, linked in folders.items():
        try:
            group = {folder:linked}
            remember_audio(group,folder_audio(group))
        except OSError:
            # A drive can disconnect between directory enumeration and stat.
            continue


def library_worker():
    while True:
        for action in (sync_library,backup_library):
            try:
                action()
            except Exception:
                traceback.print_exc()
        time.sleep(90)


def project_audio(key):
    project = next((p for p in studio_model()['projects'] if p['key']==key), None)
    if not project:
        raise ValueError('Project unavailable')
    names = [f['name'] for f in project['files']]
    folders, missing, warnings = audio_folders(names,audio_records(names))
    files = folder_audio(folders)
    remember_audio(folders,files)
    offline = {}
    with db_connection() as conn:
        for name in sorted(missing):
            row = conn.execute('SELECT listing FROM audio_listings WHERE set_name=?',(name,)).fetchone()
            if not row:
                warnings.append(name+' · set offline or missing')
                continue
            for item in json.loads(row[0]):
                token = item['id']
                if token not in files and token not in offline:
                    item['cues'] = conn.execute('SELECT position,note FROM audio_cues WHERE version=? ORDER BY position',(token,)).fetchall()
                    offline[token] = item
    return project['title'], files, warnings, list(offline.values())


def folder_audio(folders):
    files = {}
    for n, folder in enumerate(sorted(folders),1):
        names = folders[folder]
        # Ignore Live's Samples, Backup, devices, hidden files and unrelated subtrees.
        dedicated = (folder/'Ableton Project Info').is_dir() or folder.name.lower().endswith(' project')
        for base, dirs, entries in os.walk(folder):
            root = Path(base)
            dirs[:] = [d for d in dirs if not d.startswith('.') and not (root/d).is_symlink()
                       and d.casefold() not in ('samples','backup','ableton project info','presets')
                       and (root!=folder or STEM_FOLDER.search(d) or EXPORT_FOLDER.search(d))]
            stem = any(STEM_FOLDER.search(d) for d in root.relative_to(folder).parts)
            for entry in entries:
                path = root/entry
                if entry.startswith('.') or path.suffix.lower() not in AUDIO_TYPES or path.is_symlink() or not path.is_file():
                    continue
                if root==folder and not dedicated and not any(path.stem.casefold().startswith(s.casefold().strip()) for s in names):
                    continue
                token = audio_id(path)
                files[token] = dict(path=path, stem=stem, modified=path.stat().st_mtime_ns,
                                    label=f'{n} · {folder.name}/{path.relative_to(folder)}', folder=n)
    return files


def library_action(server, data):
    import zipfile
    key = data['key']
    title, files, warnings, offline = project_audio(key)
    if data.get('action') == 'zip':
        if offline or warnings:
            raise ValueError('Reconnect all project folders before saving a ZIP.')
        if not files or sorted(files)!=sorted(data['ids']):
            raise ValueError('Files changed. Refresh the project before saving.')
        name = re.sub(r'[/\\:\x00-\x1f]', '-', title).strip('. ')[:55] or 'Project'
        DOWNLOADS.mkdir(exist_ok=True)
        target = DOWNLOADS / f"{name} - {datetime.now():%Y-%m-%d %H.%M.%S}.zip"
        if target.exists():
            target = DOWNLOADS / f"{name} - {datetime.now():%Y-%m-%d %H.%M.%S.%f}.zip"
        with target.open('xb') as stream:
            try:
                with zipfile.ZipFile(stream,'w',strict_timestamps=False) as archive:
                    for item in files.values():
                        archive.write(item['path'],item['label'])
            except Exception:
                target.unlink(missing_ok=True)
                raise
        return dict(saved=target.name)
    versions = []
    with closing(sqlite3.connect(DB_PATH)) as conn, conn:
        for token,item in sorted(files.items(),key=lambda pair:pair[1]['modified'],reverse=True):
            if item['stem']:
                continue
            server.audio_files[token] = item['path']
            cues = conn.execute('SELECT id,position,note FROM audio_cues WHERE version=? ORDER BY position',(token,)).fetchall()
            versions.append(dict(id=token, name=item['label'], folder=item['folder'],
                                 modified=item['modified']//1_000_000, cues=cues))
    return dict(title=title,versions=versions,offline=offline,ids=[] if offline or warnings else list(files),warnings=warnings,
                stems=[v['label'] for v in files.values() if v['stem']])


def audio_note(server,data):
    token = data['id']
    if token not in server.audio_files:
        raise ValueError('Refresh the player first')
    with closing(sqlite3.connect(DB_PATH)) as conn, conn:
        if 'remove' in data:
            conn.execute('DELETE FROM audio_cues WHERE version=? AND id=?',(token,data['remove']))
        else:
            position, note = float(data['position']), data['text'].strip()
            if not 0 <= position < 86400 or not 0 < len(note) <= 500:
                raise ValueError('Choose a time and enter a note')
            conn.execute('INSERT INTO audio_cues(version,position,note) VALUES(?,?,?)',(token,position,note))
        return conn.execute('SELECT id,position,note FROM audio_cues WHERE version=? ORDER BY position',(token,)).fetchall()


def save_rewind(handler):
    """Save the poster directly in the desktop view, which lacks browser downloads."""
    month = handler.headers.get('X-Rewind-Month', '')
    length = int(handler.headers.get('Content-Length', '0'))
    if not re.fullmatch(r'[0-9]{4}-(?:0[1-9]|1[0-2])', month) or not 0 < length <= 8*1024*1024:
        raise ValueError('Invalid rewind poster')
    image = handler.rfile.read(length)
    if not image.startswith(b'\x89PNG\r\n\x1a\n') or len(image) != length:
        raise ValueError('Invalid image')
    DOWNLOADS.mkdir(exist_ok=True)
    target = DOWNLOADS / f"Studio Rewind {month} - {datetime.now():%H.%M.%S.%f}.png"
    with target.open('xb') as stream:
        stream.write(image)
    return {'saved':target.name}


def stream_audio(handler, token):
    path = getattr(handler.server,'audio_files',{}).get(token)
    if not path or not path.is_file() or path.resolve()!=path:
        return handler.send_error(404)
    with path.open('rb') as source:
        size = os.fstat(source.fileno()).st_size
        start, end = 0, size-1
        match = re.fullmatch(r'bytes=(\d*)-(\d*)',handler.headers.get('Range',''))
        if match:
            left,right = match.groups()
            if left:
                start,end = int(left), min(end,int(right)) if right else end
            else:
                start = max(0,size-int(right or 0))
            if start>end:
                return handler.send_error(416)
        handler.send_response(206 if match else 200)
        if match:
            handler.send_header('Content-Range',f'bytes {start}-{end}/{size}')
        handler.send_header('Cache-Control','no-store')
        handler.send_header('Accept-Ranges','bytes')
        handler.send_header('Content-Type',AUDIO_TYPES[path.suffix.lower()])
        handler.send_header('Content-Length',str(end-start+1))
        handler.send_header('Cross-Origin-Resource-Policy','same-origin')
        handler.end_headers()
        source.seek(start)
        try:
            while start<=end:
                chunk=source.read(min(131072,end-start+1))
                if not chunk:
                    break
                handler.wfile.write(chunk)
                start+=len(chunk)
        except (BrokenPipeError,ConnectionResetError):
            pass


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass  # silence access logs

    def _request_json(self):
        length = int(self.headers.get("Content-Length", "0") or "0")
        if length <= 0:
            return None
        if length > MAX_REQUEST_SIZE:
            return None
        raw = self.rfile.read(length)
        if not raw:
            return None
        return json.loads(raw.decode("utf-8"))

    def _json(self, payload, status=200, etag=None):
        body = json.dumps(payload).encode()
        accept_encoding = self.headers.get("Accept-Encoding", "")
        use_gzip = "gzip" in accept_encoding.lower() and len(body) > 1024 and status != 304
        if use_gzip:
            body = gzip.compress(body)
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Vary", "Accept-Encoding")
        if use_gzip:
            self.send_header("Content-Encoding", "gzip")
        if etag:
            self.send_header("ETag", etag)
        self.end_headers()
        self.wfile.write(body)

    def _serve_static(self, base_dir: Path, relative: str) -> bool:
        relative = relative.lstrip("/")
        if not relative:
            self._json({"error": "not found"}, status=404)
            return True
        candidate = (base_dir / relative).resolve()
        try:
            candidate.relative_to(base_dir)
        except ValueError:
            self._json({"error": "forbidden"}, status=403)
            return True
        if not candidate.is_file():
            self._json({"error": "not found"}, status=404)
            return True
        ctype = STATIC_CONTENT_TYPES.get(candidate.suffix.lower())
        if not ctype:
            self._json({"error": "forbidden"}, status=403)
            return True
        body = candidate.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "public, max-age=3600")
        self.end_headers()
        self.wfile.write(body)
        return True

    def do_GET(self):
        parsed = urlparse(self.path)
        if parsed.path.startswith("/static/"):
            self._serve_static(STATIC_DIR, parsed.path[len("/static/"):])
            return
        if parsed.path.startswith("/partials/"):
            self._serve_static(TEMPLATES_DIR, parsed.path[len("/partials/"):])
            return
        if parsed.path == "/api/audio":
            return stream_audio(self, parse_qs(parsed.query).get("id", [""])[0])
        if parsed.path == "/api/history":
            self._json(session_history())
        elif parsed.path == "/api/studio":
            self._json(studio_model())
        elif parsed.path == "/api/data":
            query = parse_qs(parsed.query)
            month_value = query.get("month", [""])[0]
            recent_before_value = query.get("recent_before", [""])[0]
            recent_before = None
            if recent_before_value:
                try:
                    recent_before = float(recent_before_value)
                except ValueError:
                    self._json({"error": "recent_before must be a timestamp"}, status=400)
                    return
            etag = _compute_data_etag(month_value)
            if_none_match = self.headers.get("If-None-Match", "")
            if etag and if_none_match == etag and recent_before is None:
                self.send_response(304)
                self.send_header("Cache-Control", "no-cache")
                self.end_headers()
                return
            try:
                self._json(get_stats(month_value, recent_before), etag=etag if recent_before is None else None)
            except ValueError as exc:
                self._json({"error": str(exc)}, status=400)
        elif parsed.path == "/api/daily-target":
            date_value = parse_qs(parsed.query).get("date", [""])[0]
            try:
                self._json(get_daily_target(date_value))
            except ValueError as exc:
                self._json({"error": str(exc)}, status=400)
        elif parsed.path in ("/api/weekly-target", "/api/get_weekly_target"):
            date_value = parse_qs(parsed.query).get("date", [""])[0]
            try:
                self._json(get_weekly_target(date_value))
            except ValueError as exc:
                self._json({"error": str(exc)}, status=400)
        elif parsed.path == "/api/on-deck":
            self._json(get_on_deck())
        elif parsed.path == "/api/lanes":
            self._json(get_lanes())
        elif parsed.path == "/api/board":
            self._json(get_board())
        elif parsed.path == "/api/song-planner":
            query = parse_qs(parsed.query, keep_blank_values=True)
            if "key" in query:
                key = query.get("key", [""])[0]
                try:
                    self._json(get_song_planner_song(key))
                except LookupError as exc:
                    self._json({"error": str(exc)}, status=404)
            else:
                q = query.get("q", [""])[0]
                self._json(get_song_planner_list(q))
        elif parsed.path == "/api/planner":
            query = parse_qs(parsed.query, keep_blank_values=True)
            try:
                if "key" in query:
                    self._json(get_planner(key=query["key"][0]))
                elif "contact" in query:
                    self._json(get_planner(contact=query["contact"][0]))
                else:
                    self._json(get_planner())
            except LookupError as exc:
                self._json({"error": str(exc)}, status=404)
            except ValueError as exc:
                self._json({"error": str(exc)}, status=400)
        elif parsed.path == "/api/app-settings":
            self._json(get_all_app_settings())
        elif parsed.path == "/api/project-templates":
            self._json({"available": list_templates()})
        elif parsed.path == "/api/project-list":
            sort_value = parse_qs(parsed.query).get("sort", [""])[0]
            self._json(get_project_list_recent() if sort_value == "recent" else get_project_list())
        elif parsed.path == "/api/last-session-todos":
            project = parse_qs(parsed.query).get("project", [""])[0]
            self._json(get_last_session_todos(project))
        elif parsed.path == "/api/session-notes-entry":
            query = parse_qs(parsed.query)
            result = get_session_notes_entry(
                query.get("session_id", [""])[0],
                query.get("project", [""])[0],
            )
            self._json(result, status=200 if result.get("ok") else 400)
        elif parsed.path == "/api/project-report":
            project = parse_qs(parsed.query).get("project", [""])[0]
            if not project:
                self._json({"error": "project required"}, status=400)
                return
            self._json(get_project_report(project))
        elif parsed.path == "/api/project-report/download":
            project = parse_qs(parsed.query).get("project", [""])[0]
            fmt = parse_qs(parsed.query).get("format", ["text"])[0].lower()
            if not project:
                self._json({"error": "project required"}, status=400)
                return
            report = get_project_report(project)
            if "error" in report:
                self._json(report, status=400)
                return
                
            content = []
            if fmt == "csv":
                import csv
                import io
                output = io.StringIO()
                writer = csv.writer(output)
                writer.writerow(["Date", "Start", "End", "Duration", "Notes"])
                for s in report["sessions"]:
                    writer.writerow([s["date"], s["start_time"], s["end_time"], s["duration"], s.get("notes") or ""])
                writer.writerow([])
                writer.writerow(["Total Duration", "", "", report["total_duration"], ""])
                writer.writerow(["Sessions", "", "", str(report["session_count"]), ""])
                content_str = output.getvalue()
                content_type = "text/csv"
                ext = "csv"
            else:
                content.append(f"Project: {report['project_name']}")
                content.append(f"Total Time: {report['total_duration']}")
                content.append(f"Total Sessions: {report['session_count']}")
                content.append("")
                for s in report["sessions"]:
                    content.append(f"{s['date']}  {s['start_time']} - {s['end_time']}  ({s['duration']})")
                    if s["notes"]:
                        content.append(f"  Notes: {s['notes']}")
                content_str = "\n".join(content)
                content_type = "text/plain"
                ext = "txt"
                
            body = content_str.encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", f"{content_type}; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            safe_name = report['project_name'].replace(' ', '_').replace('"', '_')
            filename = f"{safe_name}_report.{ext}"
            self.send_header("Content-Disposition", f'attachment; filename="{filename}"')
            self.end_headers()
            self.wfile.write(body)
        elif parsed.path == "/api/focus-timeline":
            query = parse_qs(parsed.query)
            try:
                days = int(query.get("days", ["7"])[0] or 7)
            except ValueError:
                self._json({"error": "days must be an integer"}, status=400)
                return
            try:
                limit = int(query.get("limit", ["500"])[0] or 500)
            except ValueError:
                self._json({"error": "limit must be an integer"}, status=400)
                return
            self._json(get_focus_timeline(days=days, limit=limit))
        elif parsed.path == "/api/focus-timeline/download":
            query = parse_qs(parsed.query)
            try:
                days = int(query.get("days", ["7"])[0] or 7)
            except ValueError:
                self._json({"error": "days must be an integer"}, status=400)
                return
            fmt = query.get("format", ["markdown"])[0].lower()
            result = get_focus_timeline(days=days)
            if fmt == "json":
                content_str = json.dumps(result["events"], indent=2)
                content_type = "application/json"
                ext = "json"
            else:
                content_str = result["timeline_markdown"]
                content_type = "text/markdown"
                ext = "md"
            body = content_str.encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", f"{content_type}; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header(
                "Content-Disposition",
                f'attachment; filename="focus_timeline.{ext}"',
            )
            self.end_headers()
            self.wfile.write(body)
        else:
            body = _load_html().encode()
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
            self.send_header("Pragma", "no-cache")
            self.send_header("Expires", "0")
            self.end_headers()
            self.wfile.write(body)

    def do_POST(self):
        if self.path in ("/api/library", "/api/cue", "/api/rewind-image"):
            poster = self.path == "/api/rewind-image"
            mime = 'image/png' if poster else 'application/json'
            origin = self.headers.get('Origin')
            if self.headers.get_content_type() != mime or (origin and origin != 'http://'+self.headers.get('Host','')):
                return self.send_error(403)
            try:
                if poster:
                    return self._json(save_rewind(self))
                self.server.__dict__.setdefault('audio_files', {})
                action = library_action if self.path == '/api/library' else audio_note
                self._json(action(self.server, self._request_json()))
            except (ValueError, KeyError, TypeError, OSError, RuntimeError, sqlite3.Error) as exc:
                self._json({"error":str(exc)},status=400)
            return
        if self.path == "/api/studio":
            try:
                self._json(studio_action(self._request_json()))
            except (ValueError, TypeError, OSError, RuntimeError, sqlite3.Error) as exc:
                self._json({"error": str(exc)}, status=400)
        elif self.path == "/api/clear-recent":
            self._json(clear_all_sessions())
        elif self.path == "/api/clear-unsaved":
            self._json(clear_unsaved_projects())
        elif self.path == "/api/clear-phantoms":
            self._json(clear_phantom_sessions())
        elif self.path == "/api/clear-notes":
            if self.headers.get("Origin") != "http://" + self.headers.get("Host", ""):
                return self.send_error(403)
            self._json(clear_session_notes())
        elif self.path == "/api/rebuild-pauses":
            self._json(rebuild_pause_history())
        elif self.path == "/api/consolidate-sessions":
            self._json(consolidate_sessions())
        elif self.path == "/api/delete-session":
            try:
                payload = self._request_json()
            except json.JSONDecodeError:
                self._json({"error": "invalid json"}, status=400)
                return
            if payload is None:
                self._json({"error": "request body is required"}, status=400)
                return
            result = delete_sessions(payload.get("session_ids") or [])
            self._json(result, status=200 if result.get("ok") else 400)
        elif self.path == "/api/session-notes":
            try:
                payload = self._request_json()
            except json.JSONDecodeError:
                self._json({"error": "invalid json"}, status=400)
                return
            if payload is None:
                self._json({"error": "request body is required"}, status=400)
                return
            result = set_session_notes(
                payload.get("session_id"),
                payload.get("notes", ""),
                payload.get("todo_notes", ""),
                payload.get("todos") if "todos" in payload else None,
            )
            self._json(result, status=200 if result.get("ok") else 400)
        elif self.path == "/api/project-category":
            try:
                payload = self._request_json()
            except json.JSONDecodeError:
                self._json({"error": "invalid json"}, status=400)
                return
            if payload is None:
                self._json({"error": "request body is required"}, status=400)
                return
            result = set_project_category(
                payload.get("project_name", ""),
                payload.get("category_key"),
            )
            self._json(result, status=200 if result.get("ok") else 400)
        elif self.path == "/api/category-options":
            try:
                payload = self._request_json()
            except json.JSONDecodeError:
                self._json({"error": "invalid json"}, status=400)
                return
            if payload is None:
                self._json({"error": "request body is required"}, status=400)
                return
            result = create_category(
                payload.get("label", ""),
                payload.get("color", ""),
            )
            self._json(result, status=200 if result.get("ok") else 400)
        elif self.path == "/api/category-options/update":
            try:
                payload = self._request_json()
            except json.JSONDecodeError:
                self._json({"error": "invalid json"}, status=400)
                return
            if payload is None:
                self._json({"error": "request body is required"}, status=400)
                return
            result = update_category(
                payload.get("key", ""),
                payload.get("label", ""),
                payload.get("color", ""),
            )
            self._json(result, status=200 if result.get("ok") else 400)
        elif self.path == "/api/category-options/delete":
            try:
                payload = self._request_json()
            except json.JSONDecodeError:
                self._json({"error": "invalid json"}, status=400)
                return
            if payload is None:
                self._json({"error": "request body is required"}, status=400)
                return
            result = delete_category(payload.get("key", ""))
            self._json(result, status=200 if result.get("ok") else 400)
        elif self.path == "/api/daily-target":
            try:
                payload = self._request_json()
                if payload is None:
                    self._json({"error": "request body is required"}, status=400)
                    return
                result = set_daily_target(
                    payload.get("date", ""),
                    payload.get("goal_hours"),
                )
            except json.JSONDecodeError:
                self._json({"error": "invalid json"}, status=400)
                return
            except ValueError as exc:
                self._json({"error": str(exc)}, status=400)
                return
            self._json(result)
        elif self.path == "/api/weekly-target":
            try:
                payload = self._request_json()
                if payload is None:
                    self._json({"error": "request body is required"}, status=400)
                    return
                result = set_weekly_target(payload.get("goal_hours"))
            except json.JSONDecodeError:
                self._json({"error": "invalid json"}, status=400)
                return
            except ValueError as exc:
                self._json({"error": str(exc)}, status=400)
                return
            self._json(result)
        elif self.path == "/api/on-deck":
            try:
                payload = self._request_json()
            except (json.JSONDecodeError, UnicodeDecodeError):
                self._json({"error": "invalid json"}, status=400)
                return
            if not isinstance(payload, dict):
                self._json({"error": "request body is required"}, status=400)
                return
            try:
                self._json({"ok": True, "deck": on_deck_action(payload)})
            except OnDeckConflict as exc:
                self._json({"error": str(exc), "deck": get_on_deck()}, status=409)
            except (ValueError, RuntimeError, OSError, subprocess.TimeoutExpired) as exc:
                self._json({"error": str(exc)}, status=400)
        elif self.path == "/api/lanes":
            try:
                payload = self._request_json()
            except (json.JSONDecodeError, UnicodeDecodeError):
                self._json({"error": "invalid json"}, status=400)
                return
            if not isinstance(payload, dict):
                self._json({"error": "request body is required"}, status=400)
                return
            try:
                result = lanes_action(payload)
                if payload.get("action") == "place":
                    self._json(result)
                else:
                    self._json({"ok": True, "lanes": result})
            except ValueError as exc:
                self._json({"error": str(exc)}, status=400)
        elif self.path == "/api/song-planner":
            try:
                payload = self._request_json()
            except (json.JSONDecodeError, UnicodeDecodeError):
                self._json({"error": "invalid json"}, status=400)
                return
            if not isinstance(payload, dict):
                self._json({"error": "request body is required"}, status=400)
                return
            try:
                self._json({"ok": True, **song_planner_action(payload)})
            except (ValueError, LookupError) as exc:
                self._json({"error": str(exc)}, status=400)
        elif self.path == "/api/planner":
            try:
                payload = self._request_json()
            except (json.JSONDecodeError, UnicodeDecodeError):
                self._json({"error": "invalid json"}, status=400)
                return
            if not isinstance(payload, dict):
                self._json({"error": "request body is required"}, status=400)
                return
            try:
                self._json({"ok": True, **planner_action(payload)})
            except (ValueError, LookupError, RuntimeError, OSError, subprocess.TimeoutExpired, sqlite3.Error, OverflowError) as exc:
                self._json({"error": str(exc)}, status=400)
        elif self.path == "/api/open-project":
            try:
                payload = self._request_json()
            except (json.JSONDecodeError, UnicodeDecodeError):
                self._json({"error": "invalid json"}, status=400)
                return
            if not isinstance(payload, dict):
                self._json({"error": "request body is required"}, status=400)
                return
            try:
                song_key_val = str(payload.get("song_key") or "").strip()
                project_name = str(payload.get("project_name") or "").strip()
                if song_key_val:
                    song = songs._find(songs.load_songs(DB_PATH), song_key_val)
                    if song.get("planned") or not song.get("files"):
                        raise ValueError(PLANNED_OPEN_ERROR)
                    resolved = resolve_song_path(DB_PATH, song, resolver=resolve_project_path)
                elif project_name:
                    all_songs = songs.load_songs(DB_PATH)
                    matched = next((s for s in all_songs if s["key"] == songs.song_key(project_name)), None)
                    if matched is not None:
                        if matched.get("planned") or not matched.get("files"):
                            raise ValueError(PLANNED_OPEN_ERROR)
                        resolved = resolve_song_path(DB_PATH, matched, resolver=resolve_project_path)
                    else:
                        resolved = resolve_project_path(DB_PATH, project_name)
                else:
                    raise ValueError("Provide a song or project name to open")
                open_project(resolved, find_ableton_app())
                self._json({"ok": True, "opened": str(resolved)})
            except (ValueError, LookupError, RuntimeError, OSError, subprocess.TimeoutExpired) as exc:
                self._json({"error": str(exc)}, status=400)
        elif self.path == "/api/app-settings":
            try:
                payload = self._request_json()
            except json.JSONDecodeError:
                self._json({"error": "invalid json"}, status=400)
                return
            if payload is None:
                self._json({"error": "request body is required"}, status=400)
                return
            key = (payload.get("key") or "").strip()
            if not key:
                self._json({"error": "key is required"}, status=400)
                return
            value = payload.get("value", "")
            try:
                set_app_setting(key, str(value))
            except ValueError as exc:
                self._json({"error": str(exc)}, status=400)
                return
            self._json({"ok": True, "key": key, "value": value})
        else:
            self._json({"error": "not found"}, status=404)


def main():
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    with db_connection() as conn:
        conn.execute("PRAGMA journal_mode=WAL")
        run_schema_migrations(conn)
    server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    threading.Thread(target=library_worker, daemon=True, name="offline-library").start()
    url = f"http://localhost:{PORT}"
    print(f"Dashboard running at {url}")
    print("Ctrl+C to stop\n")
    if os.environ.get("ABLETON_TRACKER_NO_BROWSER") != "1":
        threading.Timer(1.0, lambda: webbrowser.open(url)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nDashboard stopped.")


if __name__ == "__main__":
    main()
