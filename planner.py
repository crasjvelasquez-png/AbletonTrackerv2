"""Planner: project plans (hold, priority, notes), contacts and the to-do agenda (no GUI imports).

Songs and their to-dos stay in songs.py (song_state, song_tasks); this module adds the
planner-only tables and read models. General to-dos are song_tasks rows with song_key ''.
Reads open the database read-only and never migrate; writes use one transaction each.
"""
import base64
import sqlite3
import time
from contextlib import contextmanager
from datetime import date, datetime, timedelta
from pathlib import Path

import songs

STALE_DAYS = 21
AUTO_ARCHIVE_DAYS = 45
AGENDA_WEEK_DAYS = 7
STATUSES = ("active", "on_hold")
LIST_OVERRIDES = ("", "active", "archive")
MAX_REASON, MAX_NOTES = 200, 5000
RELEASE_FIELDS = ("release_date", "artist", "style", "musical_key", "bpm")
MAX_ARTIST, MAX_STYLE, MAX_MUSICAL_KEY = 120, 60, 20
MAX_COVER_BYTES = 700_000  # base64 of this still fits the dashboard's 1 MB request limit
MAX_NAME, MAX_ROLE, MAX_EMAIL, MAX_PHONE, MAX_CONTACT_NOTES = 120, 80, 200, 60, 2000

SCHEMA = (
    """CREATE TABLE IF NOT EXISTS project_plan (
        song_key      TEXT PRIMARY KEY,
        status        TEXT NOT NULL DEFAULT 'active',
        hold_reason   TEXT NOT NULL DEFAULT '',
        hold_until    TEXT NOT NULL DEFAULT '',
        hold_since    REAL,
        waiting_on    INTEGER,
        priority      INTEGER NOT NULL DEFAULT 0,
        notes         TEXT NOT NULL DEFAULT '',
        list_override TEXT NOT NULL DEFAULT '',
        updated_at    REAL NOT NULL
    )""",
    """CREATE TABLE IF NOT EXISTS planner_contacts (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        name       TEXT NOT NULL,
        role       TEXT NOT NULL DEFAULT '',
        email      TEXT NOT NULL DEFAULT '',
        phone      TEXT NOT NULL DEFAULT '',
        notes      TEXT NOT NULL DEFAULT '',
        created_at REAL NOT NULL,
        updated_at REAL NOT NULL
    )""",
    """CREATE TABLE IF NOT EXISTS planner_contact_songs (
        contact_id INTEGER NOT NULL,
        song_key   TEXT NOT NULL,
        created_at REAL NOT NULL,
        PRIMARY KEY (contact_id, song_key)
    )""",
    "CREATE INDEX IF NOT EXISTS idx_planner_contact_songs_key ON planner_contact_songs(song_key)",
    """CREATE TABLE IF NOT EXISTS project_release (
        song_key     TEXT PRIMARY KEY,
        release_date TEXT NOT NULL DEFAULT '',
        artist       TEXT NOT NULL DEFAULT '',
        style        TEXT NOT NULL DEFAULT '',
        musical_key  TEXT NOT NULL DEFAULT '',
        bpm          TEXT NOT NULL DEFAULT '',
        updated_at   REAL NOT NULL
    )""",
    """CREATE TABLE IF NOT EXISTS project_covers (
        song_key   TEXT PRIMARY KEY,
        image      BLOB NOT NULL,
        updated_at REAL NOT NULL
    )""",
)


def ensure_planner_schema(conn: sqlite3.Connection) -> None:
    for statement in SCHEMA:
        conn.execute(statement)


@contextmanager
def _connect(db_path):
    """One committed (or rolled back) write transaction; never caches the connection."""
    conn = sqlite3.connect(db_path, timeout=5)
    try:
        conn.execute("PRAGMA busy_timeout=5000")
        with conn:
            songs.ensure_song_schema(conn)
            ensure_planner_schema(conn)
            yield conn
    finally:
        conn.close()


def _today(now: float) -> date:
    return datetime.fromtimestamp(now).date()


# --- validation -------------------------------------------------------------

def _text(value, label: str, limit: int, required: bool = False, collapse: bool = True) -> str:
    if value is None:
        value = ""
    if not isinstance(value, str):
        raise ValueError(f"{label} must be text")
    cleaned = " ".join(value.split()) if collapse else value.strip()
    if required and not cleaned:
        raise ValueError(f"{label} is required")
    if len(cleaned) > limit:
        raise ValueError(f"{label} is too long (max {limit} characters)")
    return cleaned


def _id(value, label: str = "id") -> int:
    if isinstance(value, bool) or value is None:
        raise ValueError(f"{label} is required")
    if isinstance(value, int):
        return value
    if isinstance(value, str) and value.strip().isdigit():
        return int(value.strip())
    raise ValueError(f"{label} must be an integer")


def _key(value) -> str:
    if value is None:
        return ""
    if not isinstance(value, str):
        raise ValueError("Song key must be text")
    return value


def _date(value, label: str = "date") -> str:
    if value is None:
        return ""
    if not isinstance(value, str):
        raise ValueError("Use a YYYY-MM-DD date")
    value = value.strip()
    if value and not songs._parse_date(value):
        raise ValueError("Use a YYYY-MM-DD date")
    return value


def _require_song(db_path, key: str, now: float) -> dict:
    if not key:
        raise ValueError("Song key is required")
    return songs._find(songs.load_songs(db_path, now=now), key)


def _require_contact(conn, contact_id: int) -> tuple:
    row = conn.execute("SELECT id, name FROM planner_contacts WHERE id = ?", (contact_id,)).fetchone()
    if row is None:
        raise ValueError("That contact no longer exists")
    return row


def _ensure_plan(conn, key: str, now: float) -> None:
    conn.execute("INSERT INTO project_plan(song_key, updated_at) VALUES(?, ?) ON CONFLICT(song_key) DO NOTHING", (key, now))


def _set_plan(conn, key: str, now: float, **fields) -> None:
    _ensure_plan(conn, key, now)
    assignments = ", ".join(f"{column} = ?" for column in fields)
    conn.execute(f"UPDATE project_plan SET {assignments}, updated_at = ? WHERE song_key = ?", (*fields.values(), now, key))


def _link(conn, contact_id: int, key: str, now: float) -> None:
    conn.execute("INSERT OR IGNORE INTO planner_contact_songs(contact_id, song_key, created_at) VALUES(?, ?, ?)",
                 (contact_id, key, now))


# --- read models ------------------------------------------------------------

def _read_context(db_path) -> dict:
    """Everything the read models need from one read-only connection; tolerates missing tables."""
    ctx = {"plans": {}, "contacts": {}, "links": [], "open": [], "counts": {}, "lanes": {},
           "release": {}, "covers": {}}
    path = Path(db_path)
    if not path.exists():
        return ctx
    try:
        conn = sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=3)
    except sqlite3.OperationalError:
        return ctx
    with conn:
        for row in songs._optional_rows(conn, """SELECT song_key, status, hold_reason, hold_until, hold_since,
                waiting_on, priority, notes, list_override FROM project_plan"""):
            ctx["plans"][row[0]] = {"status": row[1], "hold_reason": row[2], "hold_until": row[3], "hold_since": row[4],
                                    "waiting_on": row[5], "priority": int(row[6] or 0), "notes": row[7], "list_override": row[8]}
        for row in songs._optional_rows(conn, "SELECT id, name, role, email, phone, notes FROM planner_contacts"):
            ctx["contacts"][row[0]] = {"id": row[0], "name": row[1], "role": row[2], "email": row[3], "phone": row[4], "notes": row[5]}
        ctx["links"] = songs._optional_rows(conn, "SELECT contact_id, song_key FROM planner_contact_songs")
        ctx["open"] = songs._optional_rows(conn, """SELECT id, song_key, text, due_date, created_at FROM song_tasks
            WHERE done_at IS NULL ORDER BY CASE WHEN due_date = '' THEN 1 ELSE 0 END, due_date, created_at, id""")
        for key, done_at_null, count in songs._optional_rows(
                conn, "SELECT song_key, done_at IS NULL, COUNT(*) FROM song_tasks GROUP BY song_key, done_at IS NULL"):
            ctx["counts"].setdefault(key, [0, 0])[0 if done_at_null else 1] += count
        for key, lane, is_deck in songs._optional_rows(conn, "SELECT song_key, lane, is_deck FROM song_lanes"):
            ctx["lanes"][key] = (lane, bool(is_deck))
        for row in songs._optional_rows(conn, f"SELECT song_key, {', '.join(RELEASE_FIELDS)} FROM project_release"):
            ctx["release"][row[0]] = dict(zip(RELEASE_FIELDS, row[1:]))
        for key, updated_at in songs._optional_rows(conn, "SELECT song_key, updated_at FROM project_covers"):
            ctx["covers"][key] = int(updated_at * 1000)
    conn.close()
    return ctx


def _hold_expired(plan: dict, today: date) -> bool:
    until = songs._parse_date(plan["hold_until"])
    return plan["status"] == "on_hold" and bool(until and until <= today)


def _group(song: dict, plan: dict, todo_open: int, days_idle: int, today: date, in_lane: str) -> str:
    if song["settled"] or plan["list_override"] == "archive":
        return "archive"
    on_hold = plan["status"] == "on_hold"
    if (plan["list_override"] != "active" and plan["priority"] == 0 and not on_hold and plan["notes"] == ""
            and todo_open == 0 and not songs._parse_date(song["due_date"]) and days_idle > AUTO_ARCHIVE_DAYS
            and not song["on_deck"] and not in_lane and not song.get("planned") and not song.get("manual_stage")):
        return "dormant"
    return "on_hold" if on_hold and not _hold_expired(plan, today) else "active"


def _project(song: dict, ctx: dict, today: date) -> dict:
    plan = dict(ctx["plans"].get(song["key"]) or {"status": "active", "hold_reason": "", "hold_until": "", "hold_since": None,
                                                  "waiting_on": None, "priority": 0, "notes": "", "list_override": ""})
    open_count, done_count = ctx["counts"].get(song["key"], [0, 0])
    days_idle = max((today - datetime.fromtimestamp(song["last_seen"]).date()).days, 0)
    expired = _hold_expired(plan, today)
    effective = "active" if expired else plan["status"]
    disp = songs.deck_display(song, today)
    due = songs._effective_due(song)
    contact = ctx["contacts"].get(plan["waiting_on"]) if plan["waiting_on"] is not None else None
    lane, is_deck = ctx["lanes"].get(song["key"], ("", False))
    next_todo = next((row[2] for row in ctx["open"] if row[1] == song["key"]), "")
    col = song.get("column") or songs.column_of(song)
    return {
        "key": song["key"],
        "title": songs.song_title(song),
        "full_title": song["title"],
        "renamed": bool(song.get("custom_title")),
        "stage": song["stage"],
        "stage_label": disp["stage_label"],
        "column": col,
        "forward": songs.forward_step(col),
        "status": plan["status"],
        "effective_status": effective,
        "hold_expired": expired,
        "hold_reason": plan["hold_reason"],
        "hold_until": plan["hold_until"],
        "hold_since": plan["hold_since"],
        "waiting_on": plan["waiting_on"],
        "waiting_on_name": contact["name"] if contact else "",
        "list_override": plan["list_override"],
        "priority": plan["priority"],
        "due_value": due.isoformat() if due else "",
        "due_kind": song.get("due_kind", ""),
        "due": disp["due"],
        "overdue": disp["overdue"],
        "days_idle": days_idle,
        "stale": effective == "active" and not song["settled"] and days_idle >= STALE_DAYS,
        "todo_open": open_count,
        "todo_done": done_count,
        "next_todo": next_todo,
        "in_lane": lane,
        "is_deck": is_deck,
        "on_deck": bool(song["on_deck"]),
        "pinned": bool(song["on_deck"]),
        "planned": bool(song.get("planned")),
        "planned_at": song.get("planned_at"),
        "settled": bool(song["settled"]),
        "group": _group(song, plan, open_count, days_idle, today, lane),
        "last_seen": song["last_seen"],
        # cover is a version stamp for /api/cover (0 = no artwork uploaded).
        "release_info": {**(ctx["release"].get(song["key"]) or dict.fromkeys(RELEASE_FIELDS, "")),
                         "cover": ctx["covers"].get(song["key"], 0)},
    }


def _sort_key(project: dict):
    due = songs._parse_date(project["due_value"])
    return (-project["priority"], not project["overdue"], due.toordinal() if due else 10 ** 9, -project["last_seen"])


def _bucket(due: str, today: date) -> str:
    parsed = songs._parse_date(due)
    if not parsed:
        return "someday"
    if parsed < today:
        return "overdue"
    if parsed == today:
        return "today"
    return "week" if parsed <= today + timedelta(days=AGENDA_WEEK_DAYS) else "later"


def _agenda(ctx: dict, by_key: dict, today: date) -> list[dict]:
    items = []
    for task_id, key, text, due, created_at in ctx["open"]:
        project = by_key.get(key)
        items.append({
            "id": task_id, "text": text, "due_date": due or "", "song_key": key,
            "song_title": "" if not key else project["title"] if project else key,
            "orphan": bool(key) and project is None,
            "overdue": _bucket(due, today) == "overdue" and bool(due),
            "bucket": _bucket(due, today),
            "_sort": (not due, due or "", created_at, task_id),
        })
    items.sort(key=lambda item: item["_sort"])
    for item in items:
        del item["_sort"]
    return items


def _build(db_path, now: float):
    today = _today(now)
    ctx = _read_context(db_path)
    all_songs = songs.load_songs(db_path, now=now)
    projects = sorted((_project(song, ctx, today) for song in all_songs), key=_sort_key)
    by_key = {p["key"]: p for p in projects}
    return today, ctx, all_songs, projects, by_key


def get_overview(db_path, now: float | None = None) -> dict:
    now = time.time() if now is None else now
    today, ctx, all_songs, projects, by_key = _build(db_path, now)
    agenda = _agenda(ctx, by_key, today)
    counted = {p["key"] for p in projects if p["group"] not in ("archive", "dormant") and p["effective_status"] != "on_hold"}
    deck = songs.current_deck(all_songs)
    link_counts: dict[int, int] = {}
    for contact_id, _key_ in ctx["links"]:
        link_counts[contact_id] = link_counts.get(contact_id, 0) + 1
    contacts = sorted(({"id": c["id"], "name": c["name"], "role": c["role"], "song_count": link_counts.get(c["id"], 0)}
                       for c in ctx["contacts"].values()), key=lambda c: (c["name"].casefold(), c["id"]))
    return {
        "today": today.isoformat(),
        "counts": {
            "active": sum(1 for p in projects if p["group"] == "active"),
            "on_hold": sum(1 for p in projects if p["group"] == "on_hold"),
            "dormant": sum(1 for p in projects if p["group"] == "dormant"),
            "released": sum(1 for p in projects if p["group"] == "archive"),
            "overdue_todos": sum(1 for a in agenda if a["overdue"] and (not a["song_key"] or a["song_key"] not in by_key
                                                                         or a["song_key"] in counted)),
            "due_today_todos": sum(1 for a in agenda if a["bucket"] == "today" and (not a["song_key"] or a["song_key"] not in by_key
                                                                                    or a["song_key"] in counted)),
            "overdue_projects": sum(1 for p in projects if p["key"] in counted and p["overdue"]),
        },
        "deck": {"key": deck["key"], "title": songs.song_title(deck),
                 "stage_label": songs.STAGE_LABELS.get(deck["stage"], deck["stage"]),
                 "due": songs.deck_display(deck, today)["due"]} if deck else None,
        "projects": projects,
        "agenda": agenda,
        "contacts": contacts,
    }


def get_project(db_path, key: str, now: float | None = None) -> dict:
    now = time.time() if now is None else now
    today, ctx, all_songs, projects, by_key = _build(db_path, now)
    project = by_key.get(key)
    if project is None:
        raise LookupError("That song is no longer in the tracker")
    song = next(s for s in all_songs if s["key"] == key)
    if song.get("work_type"):
        project["work_type"] = song["work_type"]
    plan = ctx["plans"].get(key) or {}
    own_due = songs._parse_date(song["due_date"])
    linked = sorted((ctx["contacts"][cid] for cid, k in ctx["links"] if k == key and cid in ctx["contacts"]),
                    key=lambda c: (c["name"].casefold(), c["id"]))
    _, due_hint = songs.propose_due_date(all_songs, song, today)
    link_candidates = []
    if song.get("planned") and len(key) >= 3:
        for candidate in all_songs:
            cand_key = candidate["key"]
            if not candidate["settled"] and not candidate.get("planned") and cand_key != key and len(cand_key) >= 3:
                if key in cand_key or cand_key in key:
                    link_candidates.append({
                        "key": candidate["key"],
                        "title": songs.song_title(candidate),
                        "seconds": candidate["seconds"],
                        "last_seen": candidate["last_seen"],
                    })
                    if len(link_candidates) >= 5:
                        break
    return {
        "project": {**project, "notes": plan.get("notes", ""), "next_task": song["next_task"], "seconds": song["seconds"],
                    "inferred_stage": song["inferred_stage"], "list_override": plan.get("list_override", ""),
                    "due_source": "song" if own_due else "legacy" if project["due_value"] else "",
                    "due_hint": due_hint,
                    "stage_hours": songs.stage_hours(db_path, song),
                    "release": songs.latest_release_event(db_path, key),
                    "recap": songs.release_recap(db_path, song, now=now),
                    "link_candidates": link_candidates,
                    "files": [{"name": f["name"], "seconds": f["seconds"], "last_seen": f["last_seen"],
                               "aliased": bool(f.get("aliased"))} for f in song["files"]]},
        "todos": songs.list_song_tasks(db_path, key, now=now),
        "people": [{k: c[k] for k in ("id", "name", "role", "email", "phone")} for c in linked],
        "contacts_all": sorted(({k: c[k] for k in ("id", "name", "role")} for c in ctx["contacts"].values()),
                               key=lambda c: (c["name"].casefold(), c["id"])),
    }


def get_contact(db_path, contact_id: int, now: float | None = None) -> dict:
    now = time.time() if now is None else now
    ctx = _read_context(db_path)
    contact = ctx["contacts"].get(contact_id)
    if contact is None:
        raise LookupError("That contact no longer exists")
    by_key = {s["key"]: s for s in songs.load_songs(db_path, now=now)}
    linked = []
    for cid, key in ctx["links"]:
        if cid != contact_id:
            continue
        song = by_key.get(key)
        linked.append({"key": key, "title": songs.song_title(song) if song else key,
                       "stage_label": songs.STAGE_LABELS.get(song["stage"], song["stage"]) if song else "",
                       "orphan": song is None})
    linked.sort(key=lambda s: (s["title"].casefold(), s["key"]))
    return {"contact": dict(contact), "songs": linked}


def known_song_keys(db_path, now: float | None = None) -> set[str]:
    return {s["key"] for s in songs.load_songs(db_path, now=time.time() if now is None else now)}


# --- project plan writes ----------------------------------------------------

def _validate_hold(reason, until, today: date) -> tuple[str, str]:
    clean_reason = _text(reason, "Reason", MAX_REASON)
    clean_until = _date(until)
    if clean_until and songs._parse_date(clean_until) <= today:
        raise ValueError("Pick a back-on date after today")
    return clean_reason, clean_until


def _hold_in(conn: sqlite3.Connection, key: str, reason: str, until: str,
             contact_id: int | None, today: date, now: float) -> None:
    row = conn.execute("SELECT status, hold_until, hold_since FROM project_plan WHERE song_key = ?", (key,)).fetchone()
    held = bool(row and row[0] == "on_hold" and not _hold_expired({"status": row[0], "hold_until": row[1]}, today))
    since = row[2] if held and row[2] is not None else now
    _set_plan(conn, key, now, status="on_hold", hold_reason=reason, hold_until=until, hold_since=since, waiting_on=contact_id)
    if contact_id is not None:
        _link(conn, contact_id, key, now)
    songs._event(conn, key, "plan_hold", reason or until, now)


def set_hold(db_path, key: str, reason, until, waiting_on, now: float | None = None) -> None:
    now = time.time() if now is None else now
    today = _today(now)
    reason, until = _validate_hold(reason, until, today)
    contact_id = None if waiting_on is None else _id(waiting_on, "Contact")
    _require_song(db_path, key, now)
    with _connect(db_path) as conn:
        if contact_id is not None:
            _require_contact(conn, contact_id)
        _hold_in(conn, key, reason, until, contact_id, today, now)


def hold_card(db_path, key: str, reason="", until="", now: float | None = None) -> None:
    """Put a board card on hold, demoting any lane deck and clearing Today in one transaction."""
    now = time.time() if now is None else now
    today = _today(now)
    key = _key(key)
    reason, until = _validate_hold(reason, until, today)
    _require_song(db_path, key, now)
    with _connect(db_path) as conn:
        _hold_in(conn, key, reason, until, None, today, now)
        lane_row = conn.execute("SELECT lane, is_deck FROM song_lanes WHERE song_key = ?", (key,)).fetchone()
        if lane_row and lane_row[1]:
            conn.execute(
                "UPDATE song_lanes SET is_deck = 0, position = -1, updated_at = ? WHERE song_key = ?",
                (now, key),
            )
            songs._reindex_lane_queue(conn, lane_row[0])
        conn.execute(
            "UPDATE song_state SET on_deck = 0, on_deck_since = NULL, updated_at = ? "
            "WHERE song_key = ? AND on_deck = 1",
            (now, key),
        )


def resume(db_path, key: str, now: float | None = None) -> None:
    now = time.time() if now is None else now
    _require_song(db_path, key, now)
    with _connect(db_path) as conn:
        row = conn.execute("SELECT status FROM project_plan WHERE song_key = ?", (key,)).fetchone()
        if row and row[0] == "on_hold":
            _set_plan(conn, key, now, status="active", hold_reason="", hold_until="", hold_since=None, waiting_on=None)
            songs._event(conn, key, "plan_resume", "", now)


def set_priority(db_path, key: str, value, now: float | None = None) -> None:
    if isinstance(value, bool):
        value = int(value)
    if not isinstance(value, int) or value not in (0, 1):
        raise ValueError("Priority must be on or off")
    now = time.time() if now is None else now
    _require_song(db_path, key, now)
    with _connect(db_path) as conn:
        row = conn.execute("SELECT priority FROM project_plan WHERE song_key = ?", (key,)).fetchone()
        if (row[0] if row else 0) != value:
            _set_plan(conn, key, now, priority=value)
            songs._event(conn, key, "plan_priority", str(value), now)


def set_notes(db_path, key: str, text, now: float | None = None) -> None:
    notes = _text(text, "Notes", MAX_NOTES, collapse=False)
    now = time.time() if now is None else now
    _require_song(db_path, key, now)
    with _connect(db_path) as conn:
        _set_plan(conn, key, now, notes=notes)


def rename(db_path, key: str, name, now: float | None = None) -> None:
    now = time.time() if now is None else now
    if name is None:
        name = ""
    if not isinstance(name, str):
        raise ValueError("Name must be text")
    _require_song(db_path, key, now)
    songs.rename_song(db_path, key, name, now=now)


def set_list(db_path, key: str, value, now: float | None = None) -> None:
    if value is None:
        value = ""
    if value not in LIST_OVERRIDES:
        raise ValueError("List must be active, archive or empty")
    now = time.time() if now is None else now
    _require_song(db_path, key, now)
    with _connect(db_path) as conn:
        _set_plan(conn, key, now, list_override=value)


def set_stage(db_path, key: str, stage, now: float | None = None) -> None:
    now = time.time() if now is None else now
    if not isinstance(stage, str) or stage not in songs.STAGE_RANK:
        raise ValueError(f"Unknown stage: {stage}")
    _require_song(db_path, key, now)
    songs.set_stage(db_path, key, stage, now=now)


def merge(db_path, source_key: str, target_key: str, now: float | None = None) -> str:
    now = time.time() if now is None else now
    return songs.merge_songs(db_path, source_key, target_key, now=now)


def unalias(db_path, file_name: str, now: float | None = None) -> bool:
    now = time.time() if now is None else now
    return songs.unalias_file(db_path, file_name, now=now)


def set_due(db_path, key: str, value, now: float | None = None) -> None:
    now = time.time() if now is None else now
    _require_song(db_path, key, now)
    songs.set_due_date(db_path, key, _date(value), now=now)


def _ensure_active_list_override(conn: sqlite3.Connection, key: str, now: float) -> None:
    row = conn.execute("SELECT list_override FROM project_plan WHERE song_key = ?", (key,)).fetchone()
    if not row or row[0] == "":
        _set_plan(conn, key, now, list_override="active")


def suggested_column_for(song: dict) -> str:
    files = song.get("files") or []
    if any(f.get("stage") == "mastering" for f in files):
        return "master"
    if any(f.get("stage") == "mixing" for f in files):
        return "mix"
    return "idea"


def create_planned(db_path, title, due_date="", now: float | None = None) -> str:
    """Create a planned project with no Live set yet, placed in Idea."""
    now = time.time() if now is None else now
    clean_title = _text(title, "Project name", songs.MAX_SONG_NAME, required=True)
    key = songs.song_key(clean_title)
    if not key:
        raise ValueError("Use a more specific project name")
    if songs.is_noise(clean_title):
        raise ValueError("Use a real project name")
    existing = next((s for s in songs.load_songs(db_path, now=now) if s["key"] == key), None)
    if existing is not None:
        raise ValueError(f"A project called \u201c{songs.song_title(existing)}\u201d already exists")
    clean_due = _date(due_date)
    with _connect(db_path) as conn:
        conn.execute(
            "INSERT INTO planned_projects(song_key, title, created_at) VALUES(?, ?, ?)",
            (key, clean_title, now),
        )
        conn.execute(
            "INSERT INTO song_names(song_key, name, updated_at) VALUES(?, ?, ?) "
            "ON CONFLICT(song_key) DO UPDATE SET name = excluded.name, updated_at = excluded.updated_at",
            (key, clean_title, now),
        )
        songs._upsert(conn, key, now, stage="idea", due_date=clean_due)
        _set_plan(conn, key, now, list_override="active")
        songs._event(conn, key, "planned_create", clean_title, now)
        songs._event(conn, key, "stage", "idea", now)
        if clean_due:
            songs._event(conn, key, "due_date", clean_due, now)
    return key


def adopt(db_path, key: str, now: float | None = None) -> dict:
    """Promote an undecided Live set onto the Board in its suggested column."""
    now = time.time() if now is None else now
    key = _key(key)
    song = _require_song(db_path, key, now)
    col = suggested_column_for(song)
    res = songs.move_card(db_path, key, col, now=now)
    with _connect(db_path) as conn:
        _set_plan(conn, key, now, list_override="active")
        songs._event(conn, key, "adopt", col, now)
    return res


def dismiss(db_path, key: str, now: float | None = None) -> None:
    """Move an undecided Live set to Paused > Set aside."""
    now = time.time() if now is None else now
    key = _key(key)
    _require_song(db_path, key, now)
    with _connect(db_path) as conn:
        _set_plan(conn, key, now, list_override="archive")
        songs._event(conn, key, "dismiss", "", now)


def move(db_path, key: str, column: str, now: float | None = None) -> dict:
    """Move a card to a board column and keep it active on the Board."""
    now = time.time() if now is None else now
    key = _key(key)
    _require_song(db_path, key, now)
    res = songs.move_card(db_path, key, column, now=now)
    with _connect(db_path) as conn:
        _ensure_active_list_override(conn, key, now)
    return res


def advance(db_path, key: str, now: float | None = None) -> dict:
    """Advance a card one column forward and keep it active on the Board."""
    now = time.time() if now is None else now
    key = _key(key)
    _require_song(db_path, key, now)
    res = songs.advance_card(db_path, key, now=now)
    with _connect(db_path) as conn:
        _ensure_active_list_override(conn, key, now)
    return res


def release(db_path, key: str, release_date="", note="", link="", now: float | None = None) -> None:
    """Release a project with optional date (defaults to today), note, and link."""
    now = time.time() if now is None else now
    key = _key(key)
    _require_song(db_path, key, now)
    clean_date = _date(release_date) or _today(now).isoformat()
    songs.release_song(db_path, key, clean_date, note=note or "", link=link or "", now=now)


# --- release folder ---------------------------------------------------------

def _bpm(value) -> str:
    text = _text(value, "BPM", 10)
    if not text:
        return ""
    try:
        bpm = float(text)
    except ValueError:
        raise ValueError("BPM must be a number") from None
    if not 20 <= bpm <= 400:
        raise ValueError("BPM must be between 20 and 400")
    return f"{bpm:.2f}".rstrip("0").rstrip(".")


def set_release_info(db_path, key: str, fields, now: float | None = None) -> None:
    """Save only the release details present in fields; the others keep their saved values."""
    now = time.time() if now is None else now
    if not isinstance(fields, dict) or not fields or set(fields) - set(RELEASE_FIELDS):
        raise ValueError("Unknown release detail")
    clean_with = {
        "release_date": lambda v: _date(v),
        "artist": lambda v: _text(v, "Artist", MAX_ARTIST),
        "style": lambda v: _text(v, "Style", MAX_STYLE),
        "musical_key": lambda v: _text(v, "Key", MAX_MUSICAL_KEY),
        "bpm": _bpm,
    }
    clean = {name: clean_with[name](value) for name, value in fields.items()}
    _require_song(db_path, key, now)
    with _connect(db_path) as conn:
        conn.execute("INSERT INTO project_release(song_key, updated_at) VALUES(?, ?) ON CONFLICT(song_key) DO NOTHING", (key, now))
        assignments = ", ".join(f"{name} = ?" for name in clean)
        conn.execute(f"UPDATE project_release SET {assignments}, updated_at = ? WHERE song_key = ?", (*clean.values(), now, key))


def set_cover(db_path, key: str, data, now: float | None = None) -> None:
    """Store base64 JPEG artwork for a project; empty data removes it."""
    now = time.time() if now is None else now
    if not isinstance(data, str):
        raise ValueError("Cover art must be an image")
    image = b""
    if data:
        try:
            image = base64.b64decode(data, validate=True)
        except ValueError:
            raise ValueError("Cover art must be an image") from None
        if not image.startswith(b"\xff\xd8\xff"):
            raise ValueError("Cover art must be a JPEG image")
        if len(image) > MAX_COVER_BYTES:
            raise ValueError("That cover image is too large")
    _require_song(db_path, key, now)
    with _connect(db_path) as conn:
        if image:
            conn.execute(
                "INSERT INTO project_covers(song_key, image, updated_at) VALUES(?, ?, ?) "
                "ON CONFLICT(song_key) DO UPDATE SET image = excluded.image, updated_at = excluded.updated_at",
                (key, image, now),
            )
        else:
            conn.execute("DELETE FROM project_covers WHERE song_key = ?", (key,))


def get_cover(db_path, key: str) -> bytes | None:
    path = Path(db_path)
    if not path.exists():
        return None
    conn = sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=3)
    try:
        rows = songs._optional_rows(conn, "SELECT image FROM project_covers WHERE song_key = ?", (key,))
    finally:
        conn.close()
    return rows[0][0] if rows else None


# --- to-dos -----------------------------------------------------------------

def add_todo(db_path, key: str, text, due_date="", now: float | None = None) -> int:
    now = time.time() if now is None else now
    if key:
        _require_song(db_path, key, now)
    if not isinstance(text, str):
        raise ValueError("Write the task first")
    return songs.add_song_task(db_path, key, text, due_date=_date(due_date), now=now)


# --- contacts ---------------------------------------------------------------

def save_contact(db_path, contact_id, name, role="", email="", phone="", notes="", now: float | None = None) -> int:
    now = time.time() if now is None else now
    fields = (_text(name, "Name", MAX_NAME, required=True), _text(role, "Role", MAX_ROLE), _text(email, "Email", MAX_EMAIL),
              _text(phone, "Phone", MAX_PHONE), _text(notes, "Notes", MAX_CONTACT_NOTES, collapse=False))
    cid = None if contact_id is None else _id(contact_id, "Contact")
    with _connect(db_path) as conn:
        if cid is None:
            cur = conn.execute("""INSERT INTO planner_contacts(name, role, email, phone, notes, created_at, updated_at)
                                  VALUES(?, ?, ?, ?, ?, ?, ?)""", (*fields, now, now))
            return int(cur.lastrowid)
        _require_contact(conn, cid)
        conn.execute("UPDATE planner_contacts SET name = ?, role = ?, email = ?, phone = ?, notes = ?, updated_at = ? WHERE id = ?",
                     (*fields, now, cid))
        return cid


def delete_contact(db_path, contact_id, now: float | None = None) -> None:
    cid = _id(contact_id, "Contact")
    now = time.time() if now is None else now
    with _connect(db_path) as conn:
        _require_contact(conn, cid)
        conn.execute("DELETE FROM planner_contact_songs WHERE contact_id = ?", (cid,))
        conn.execute("UPDATE project_plan SET waiting_on = NULL, updated_at = ? WHERE waiting_on = ?", (now, cid))
        conn.execute("DELETE FROM planner_contacts WHERE id = ?", (cid,))


def link_contact(db_path, contact_id, key: str, now: float | None = None) -> None:
    cid = _id(contact_id, "Contact")
    now = time.time() if now is None else now
    _require_song(db_path, key, now)
    with _connect(db_path) as conn:
        _require_contact(conn, cid)
        _link(conn, cid, key, now)


def unlink_contact(db_path, contact_id, key: str, now: float | None = None) -> None:
    """Orphan keys are accepted so a renamed song's link can always be removed."""
    cid = _id(contact_id, "Contact")
    now = time.time() if now is None else now
    with _connect(db_path) as conn:
        _require_contact(conn, cid)
        conn.execute("DELETE FROM planner_contact_songs WHERE contact_id = ? AND song_key = ?", (cid, key))
        conn.execute("UPDATE project_plan SET waiting_on = NULL, updated_at = ? WHERE song_key = ? AND waiting_on = ?",
                     (now, key, cid))
