"""Songs and On Deck: groups stage-split Live sets into songs (no GUI imports).

A song is every set that shares a normalized name: the song file holds idea,
production and recording; "- Mixing" and "- Master" files hold later stages.
Session rows stay the source of truth; this module only adds song_state and
song_events, and reads legacy planner tables when they exist.
"""
import math
from contextlib import contextmanager
import re
import sqlite3
import statistics
import time
from datetime import date, datetime, timedelta
from pathlib import Path

STAGES = ("idea", "production", "recording", "mixing", "mastering", "released")
STAGE_LABELS = {stage: stage.capitalize() for stage in STAGES}
STAGE_RANK = {stage: index for index, stage in enumerate(STAGES)}
LANES = (("produce", "Produce"), ("mix", "Mix"), ("master", "Master"))
LANE_KEYS = {key for key, _ in LANES}
# Labeled estimates used until the history has evidence for a stage.
DEFAULT_STAGE_HOURS = {"idea": 4.0, "production": 8.0, "recording": 4.0, "mixing": 4.0, "mastering": 1.0}
PACE_WINDOW_DAYS = 28
MIN_PACE_HOURS_PER_WEEK = 1.0
MIN_DUE_DAYS, MAX_DUE_DAYS = 3, 42
RECENT_DAYS = 45
MIN_SUGGEST_SECONDS = 15 * 60
MAX_TASK_LENGTH = 200
MAX_SONG_NAME = 120

# Live dialogs and empty sets that the window-title parser reports as projects.
NOISE_NAMES = {"", "save", "menu", "message manager_popup", "input config", "save synplant patch", "bounce..."}

_MASTER = re.compile(r"(?<=\S)[\s\-–_]+master(ing)?\b", re.IGNORECASE)
_MIX = re.compile(r"(?<=\S)[\s\-–_]+mix(ing)?\b", re.IGNORECASE)
_TRAILING = (
    re.compile(r"\s*\[[^\]]*\]$"),                                         # Live backup timestamps
    re.compile(r"[\s\-–_]+v\d+(?:\.\d+)?[a-z]?$"),                         # "v2", "_v2", "v2.1", "v2b"
    re.compile(r"\s+\d{1,2}\.\d{1,2}(\.\d+)?$"),                           # Live version resaves: "12.4"
    re.compile(r"[\s\-–_]+(final|wip|rough|draft|alt|stems)(?:\s*\d+)?$"), # Trailing draft/bounce markers
    re.compile(r"[\s\-–_]*\b(mixing|mix|mastering|master)(\s+session)?$"),
    re.compile(r"[\s\-–_]+$"),
)

SCHEMA = (
    """CREATE TABLE IF NOT EXISTS song_state (
        song_key      TEXT PRIMARY KEY,
        stage         TEXT NOT NULL DEFAULT '',
        on_deck       INTEGER NOT NULL DEFAULT 0,
        on_deck_since REAL,
        snoozed_until TEXT NOT NULL DEFAULT '',
        due_date      TEXT NOT NULL DEFAULT '',
        next_task     TEXT NOT NULL DEFAULT '',
        released_at   REAL,
        updated_at    REAL NOT NULL
    )""",
    "CREATE UNIQUE INDEX IF NOT EXISTS idx_song_state_single_deck ON song_state(on_deck) WHERE on_deck = 1",
    """CREATE TABLE IF NOT EXISTS song_events (
        id       INTEGER PRIMARY KEY AUTOINCREMENT,
        song_key TEXT NOT NULL,
        kind     TEXT NOT NULL,
        value    TEXT NOT NULL DEFAULT '',
        at       REAL NOT NULL
    )""",
    "CREATE INDEX IF NOT EXISTS idx_song_events_key ON song_events(song_key, at)",
    """CREATE TABLE IF NOT EXISTS song_tasks (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        song_key   TEXT NOT NULL,
        text       TEXT NOT NULL,
        due_date   TEXT NOT NULL DEFAULT '',
        done_at    REAL,
        created_at REAL NOT NULL,
        updated_at REAL NOT NULL
    )""",
    "CREATE INDEX IF NOT EXISTS idx_song_tasks_key ON song_tasks(song_key, done_at)",
    """CREATE TABLE IF NOT EXISTS song_lanes (
        song_key   TEXT PRIMARY KEY,
        lane       TEXT NOT NULL,
        position   INTEGER NOT NULL,
        is_deck    INTEGER NOT NULL DEFAULT 0,
        updated_at REAL NOT NULL
    )""",
    "CREATE UNIQUE INDEX IF NOT EXISTS idx_song_lanes_single_deck ON song_lanes(lane) WHERE is_deck = 1",
    """CREATE TABLE IF NOT EXISTS lane_settings (
        key   TEXT PRIMARY KEY,
        value TEXT NOT NULL
    )""",
    # A name the user chose for a song. Display only: the song key, the sessions rows and the Live
    # set lookup keep using the file names, so notes, to-dos, lanes and Open in Live stay attached.
    """CREATE TABLE IF NOT EXISTS song_names (
        song_key   TEXT PRIMARY KEY,
        name       TEXT NOT NULL,
        updated_at REAL NOT NULL
    )""",
    """CREATE TABLE IF NOT EXISTS project_aliases (
        alias_name     TEXT PRIMARY KEY,
        canonical_name TEXT NOT NULL
    )""",
)


def ensure_song_schema(conn: sqlite3.Connection) -> None:
    for statement in SCHEMA:
        conn.execute(statement)


def is_noise(name: str) -> bool:
    folded = (name or "").strip().casefold()
    return folded in NOISE_NAMES or folded.startswith("untitled")


def file_stage(name: str):
    """'mastering' or 'mixing' for stage-split files; None for the song file."""
    if _MASTER.search(name or ""):
        return "mastering"
    if _MIX.search(name or ""):
        return "mixing"
    return None


def song_key(name: str) -> str:
    key = " ".join((name or "").casefold().split())
    previous = None
    while key != previous:
        previous = key
        for pattern in _TRAILING:
            key = pattern.sub("", key)
    return key


_VERSION_SUFFIX = re.compile(r"(\s*\[[^\]]*\]|\s+\d{1,2}\.\d{1,2}(\.\d+)?)+$")
TRACK_STAGES = STAGES[:-1]  # Released completes the track rather than being a step on it.


def display_title(name: str) -> str:
    """Set name without Live-version resave or backup suffixes; the full name stays in tooltips."""
    return _VERSION_SUFFIX.sub("", name or "").strip() or (name or "")


def song_title(song: dict) -> str:
    """What to call a song on screen: the user's chosen name as typed, else the trimmed set name."""
    return song.get("custom_title") or display_title(song["title"])


def _local_date(now: float) -> date:
    return datetime.fromtimestamp(now).date()


def _parse_date(value):
    try:
        return date.fromisoformat(value) if value else None
    except (TypeError, ValueError):
        return None


def _optional_rows(conn, sql, params=()):
    try:
        return conn.execute(sql, params).fetchall()
    except sqlite3.OperationalError:
        return []  # Legacy or not-yet-created table.


def load_songs(db_path, now: float | None = None) -> list[dict]:
    now = time.time() if now is None else now
    path = Path(db_path)
    if not path.exists():
        return []
    try:
        conn = sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=3)
    except sqlite3.OperationalError:
        return []
    with conn:
        rows = _optional_rows(conn, """
            SELECT project_name, COALESCE(SUM(active_seconds), 0),
                   MAX(COALESCE(last_seen_time, end_time, start_time)),
                   COALESCE(SUM(CASE WHEN start_time >= ? THEN active_seconds END), 0)
            FROM sessions GROUP BY project_name""", (now - PACE_WINDOW_DAYS * 86400,))
        aliases = dict(_optional_rows(conn, "SELECT alias_name, canonical_name FROM project_aliases"))
        legacy = {name: (status or "", due or "") for name, status, due in
                  _optional_rows(conn, "SELECT project_name, status, due_date FROM project_metadata")}
        states = {row[0]: row for row in _optional_rows(conn, """
            SELECT song_key, stage, on_deck, on_deck_since, snoozed_until, due_date, next_task
            FROM song_state""")}
        plans = {row[0]: (row[1] or "active", row[2] or "", int(row[3] or 0)) for row in _optional_rows(
            conn, "SELECT song_key, status, hold_until, priority FROM project_plan")}
        names = dict(_optional_rows(conn, "SELECT song_key, name FROM song_names"))
        lane_rows = {row[0]: (row[1], int(row[2] or 0), bool(row[3])) for row in _optional_rows(
            conn, "SELECT song_key, lane, position, is_deck FROM song_lanes")}
        top_tasks: dict[str, tuple[int, str]] = {}
        for task_id, t_key, t_text in _optional_rows(
            conn,
            """SELECT id, song_key, text FROM song_tasks
               WHERE done_at IS NULL AND song_key != ''
               ORDER BY CASE WHEN due_date = '' THEN 1 ELSE 0 END ASC,
                        due_date ASC, created_at ASC, id ASC""",
        ):
            if t_key not in top_tasks:
                top_tasks[t_key] = (int(task_id), t_text or "")
    conn.close()

    grouped: dict[str, dict] = {}
    for name, seconds, last_seen, recent in rows:
        if is_noise(name):
            continue
        aliased_to = aliases.get(name)
        key = song_key(aliased_to or name)
        if not key:
            continue
        song = grouped.setdefault(key, {"key": key, "files": []})
        song["files"].append({"name": name, "seconds": float(seconds or 0), "last_seen": float(last_seen or 0),
                              "recent_seconds": float(recent or 0), "stage": file_stage(name),
                              "aliased": aliased_to is not None})

    result = []
    for key, song in grouped.items():
        files = sorted(song["files"], key=lambda f: (-f["last_seen"], f["name"]))
        song["files"] = files
        song_files = [f for f in files if f["stage"] is None]
        seconds = sum(f["seconds"] for f in files)
        inferred = ("mastering" if any(f["stage"] == "mastering" for f in files)
                    else "mixing" if any(f["stage"] == "mixing" for f in files)
                    else "idea" if seconds < 3600 else "production")
        _, manual, on_deck, since, snoozed, due, task = states.get(key, (key, "", 0, None, "", "", ""))
        manual = manual if manual in STAGE_RANK else ""
        stage = manual if manual else inferred
        stage_type = stage if stage in ("mixing", "mastering") else None
        stage_files = [f for f in files if f["stage"] == stage_type] or files
        open_file = files[0] if files[0]["last_seen"] > stage_files[0]["last_seen"] else stage_files[0]
        statuses = [legacy.get(f["name"], ("", ""))[0].casefold() for f in files]
        legacy_due = min((d for d in (legacy.get(f["name"], ("", ""))[1] for f in files) if _parse_date(d)), default="")
        legacy_settled = any(s in ("finished", "abandoned") for s in statuses)
        plan_status, hold_until, priority = plans.get(key, ("active", "", 0))
        lane_name, lane_pos, lane_deck = lane_rows.get(key, ("", 0, False))
        top_task_id, top_task_text = top_tasks.get(key, (None, ""))
        effective_task = top_task_text or task or ""
        song.update(
            title=(song_files or files)[0]["name"],
            custom_title=names.get(key) or "",
            seconds=seconds,
            recent_seconds=sum(f["recent_seconds"] for f in files),
            last_seen=files[0]["last_seen"],
            inferred_stage=inferred,
            manual_stage=manual,
            stage=stage,
            stage_seconds=sum(f["seconds"] for f in stage_files),
            open_name=open_file["name"],
            on_deck=bool(on_deck),
            on_deck_since=since,
            snoozed_until=snoozed or "",
            due_date=due or "",
            legacy_due_date=legacy_due,
            next_task=effective_task,
            next_task_id=top_task_id,
            plan_status=plan_status,
            hold_until=hold_until,
            priority=priority,
            lane=lane_name,
            lane_position=lane_pos,
            lane_is_deck=lane_deck,
            settled=stage == "released" or (legacy_settled and not on_deck and not manual),
        )
        result.append(song)
    return sorted(result, key=lambda s: (-s["last_seen"], s["title"].casefold()))


def current_deck(songs):
    return next((s for s in songs if s["on_deck"]), None)


def _effective_due(song):
    return _parse_date(song.get("due_date")) or _parse_date(song.get("legacy_due_date"))


def suggestions(songs, today: date, limit: int = 3) -> list[dict]:
    """Nearest deadline first, then starred/queued, then furthest along among recent songs, then recency."""
    recent_cutoff = datetime.combine(today - timedelta(days=RECENT_DAYS), datetime.min.time()).timestamp()
    candidates = []
    for song in songs:
        snoozed = _parse_date(song["snoozed_until"])
        if song["on_deck"] or song["settled"] or song["seconds"] < MIN_SUGGEST_SECONDS or (snoozed and snoozed >= today):
            continue
        hold_until = _parse_date(song.get("hold_until"))
        if song.get("plan_status") == "on_hold" and not (hold_until and hold_until <= today):
            continue  # Planner hold; it ends on its own once the back-on date arrives.
        due = _effective_due(song)
        priority = 1 if song.get("priority") else 0
        in_lane = bool(song.get("lane"))
        lane_pos = int(song.get("lane_position", 999)) if in_lane else 999
        if due:
            rank = (0, due.toordinal(), -priority, 0, 0, 0)
        elif priority or in_lane:
            rank = (1, 0, -priority, 0 if in_lane else 1, lane_pos, -song["last_seen"])
        elif song["last_seen"] >= recent_cutoff:
            rank = (2, 0, 0, 0, -STAGE_RANK[song["stage"]], -song["last_seen"])
        else:
            rank = (3, 0, 0, 0, 0, -song["last_seen"])
        candidates.append((rank, song["title"].casefold(), song))
    return [song for _, _, song in sorted(candidates, key=lambda c: (c[0], c[1]))][:limit]


def stage_estimate_hours(songs, stage: str) -> float:
    """Median of your own completed stage files when there is evidence."""
    samples = []
    if stage in ("mixing", "mastering"):
        for song in songs:
            stages = {f["stage"] for f in song["files"]}
            if {"mixing", "mastering"} <= stages:
                total = sum(f["seconds"] for f in song["files"] if f["stage"] == stage)
                if total > 0:
                    samples.append(total / 3600)
    if len(samples) >= 3:
        return round(statistics.median(samples), 1)
    return DEFAULT_STAGE_HOURS.get(stage, DEFAULT_STAGE_HOURS["production"])


def weekly_pace_hours(songs) -> float:
    recent = sum(s.get("recent_seconds", 0) for s in songs) / 3600
    return max(recent / (PACE_WINDOW_DAYS / 7), MIN_PACE_HOURS_PER_WEEK)


def propose_due_date(songs, song, today: date):
    stage = song["stage"] if song["stage"] in DEFAULT_STAGE_HOURS else "production"
    estimate = stage_estimate_hours(songs, stage)
    if stage in ("mixing", "mastering"):
        remaining = max(estimate - song.get("stage_seconds", 0) / 3600, 1.0)
    else:
        remaining = estimate  # Time spent in the song file does not measure what is left.
    pace = weekly_pace_hours(songs)
    days = min(max(math.ceil(remaining / pace * 7), MIN_DUE_DAYS), MAX_DUE_DAYS)
    return today + timedelta(days=days), f"≈{remaining:.1f}h left at {pace:.1f}h/week"


@contextmanager
def _connect(db_path):
    """One committed (or rolled back) write transaction; never caches the connection."""
    conn = sqlite3.connect(db_path, timeout=5)
    try:
        conn.execute("PRAGMA busy_timeout=5000")
        with conn:
            ensure_song_schema(conn)
            yield conn
    finally:
        conn.close()


def _upsert(conn, key, now, **fields):
    conn.execute("INSERT INTO song_state(song_key, updated_at) VALUES(?, ?) ON CONFLICT(song_key) DO NOTHING", (key, now))
    if fields:
        assignments = ", ".join(f"{column} = ?" for column in fields)
        conn.execute(f"UPDATE song_state SET {assignments}, updated_at = ? WHERE song_key = ?",
                     (*fields.values(), now, key))


def _event(conn, key, kind, value, now):
    conn.execute("INSERT INTO song_events(song_key, kind, value, at) VALUES(?, ?, ?, ?)", (key, kind, value or "", now))


def _find(songs, key):
    song = next((s for s in songs if s["key"] == key), None)
    if song is None:
        raise ValueError("That song is no longer in the tracker")
    return song


def _lanes_initialized(conn: sqlite3.Connection) -> bool:
    if conn.execute("SELECT 1 FROM lane_settings WHERE key = 'migrated'").fetchone():
        return True
    return conn.execute("SELECT COUNT(*) FROM song_lanes").fetchone()[0] > 0


def _sync_lane_deck_for_on_deck(conn: sqlite3.Connection, key: str, now: float) -> None:
    """Keep song_lanes.is_deck and now_lane aligned whenever put_on_deck updates song_state."""
    if not _lanes_initialized(conn):
        return
    existing = conn.execute("SELECT lane, is_deck FROM song_lanes WHERE song_key = ?", (key,)).fetchone()
    if existing:
        target_lane, was_deck = existing[0], bool(existing[1])
    else:
        nl = conn.execute("SELECT value FROM lane_settings WHERE key = 'now_lane'").fetchone()
        target_lane = nl[0] if nl and nl[0] in LANE_KEYS else "produce"
        was_deck = False
    if not was_deck:
        prev_deck = conn.execute(
            "SELECT song_key FROM song_lanes WHERE lane = ? AND is_deck = 1 AND song_key != ?",
            (target_lane, key),
        ).fetchone()
        if prev_deck:
            conn.execute(
                "UPDATE song_lanes SET is_deck = 0, position = -1, updated_at = ? WHERE song_key = ?",
                (now, prev_deck[0]),
            )
        conn.execute(
            """INSERT INTO song_lanes(song_key, lane, position, is_deck, updated_at)
               VALUES(?, ?, 0, 1, ?)
               ON CONFLICT(song_key) DO UPDATE SET
                   lane = excluded.lane, position = 0, is_deck = 1, updated_at = excluded.updated_at""",
            (key, target_lane, now),
        )
        _reindex_lane_queue(conn, target_lane)
    conn.execute(
        "INSERT INTO lane_settings(key, value) VALUES('now_lane', ?) "
        "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        (target_lane,),
    )


def put_on_deck(db_path, key, now: float | None = None, snooze_previous_days: int | None = None) -> str:
    """Make one song On Deck (snoozing the previous one if asked); returns its due date."""
    now = time.time() if now is None else now
    today = _local_date(now)
    songs = load_songs(db_path, now=now)
    song = _find(songs, key)
    with _connect(db_path) as conn:
        row = conn.execute("SELECT song_key FROM song_state WHERE on_deck = 1").fetchone()
        if row and row[0] != key:
            snoozed = (today + timedelta(days=snooze_previous_days)).isoformat() if snooze_previous_days else ""
            _upsert(conn, row[0], now, on_deck=0, on_deck_since=None, snoozed_until=snoozed)
            _event(conn, row[0], "snoozed" if snoozed else "off_deck", snoozed, now)
            if snoozed:
                prev_lane = conn.execute("SELECT lane FROM song_lanes WHERE song_key = ? AND is_deck = 1", (row[0],)).fetchone()
                if prev_lane:
                    conn.execute("UPDATE song_lanes SET is_deck = 0, position = -1, updated_at = ? WHERE song_key = ?", (now, row[0]))
                    _reindex_lane_queue(conn, prev_lane[0])
        if not row or row[0] != key:
            _upsert(conn, key, now, on_deck=1, on_deck_since=now, snoozed_until="")
            _event(conn, key, "on_deck", song["stage"], now)
        _sync_lane_deck_for_on_deck(conn, key, now)
        due = song["due_date"]
        if not _parse_date(due):
            legacy = _parse_date(song["legacy_due_date"])
            due = (legacy if legacy and legacy >= today else propose_due_date(songs, song, today)[0]).isoformat()
            _upsert(conn, key, now, due_date=due)
            _event(conn, key, "due_date", due, now)
    return due


def snooze_deck(db_path, days: int, now: float | None = None, key: str | None = None) -> None:
    now = time.time() if now is None else now
    until = (_local_date(now) + timedelta(days=days)).isoformat()
    with _connect(db_path) as conn:
        target = key
        if not target:
            row = conn.execute("SELECT song_key FROM song_state WHERE on_deck = 1").fetchone()
            target = row[0] if row else None
        if target:
            _upsert(conn, target, now, on_deck=0, on_deck_since=None, snoozed_until=until)
            lane_row = conn.execute("SELECT lane, is_deck FROM song_lanes WHERE song_key = ?", (target,)).fetchone()
            if lane_row and lane_row[1]:
                conn.execute("UPDATE song_lanes SET is_deck = 0, position = -1, updated_at = ? WHERE song_key = ?", (now, target))
                _reindex_lane_queue(conn, lane_row[0])
            _event(conn, target, "snoozed", until, now)


def set_stage(db_path, key, stage: str, now: float | None = None) -> None:
    if stage not in STAGE_RANK:
        raise ValueError(f"Unknown stage: {stage}")
    now = time.time() if now is None else now
    with _connect(db_path) as conn:
        if stage == "released":
            _upsert(conn, key, now, stage=stage, on_deck=0, on_deck_since=None, released_at=now)
            lane_row = conn.execute("SELECT lane FROM song_lanes WHERE song_key = ?", (key,)).fetchone()
            if lane_row:
                conn.execute("DELETE FROM song_lanes WHERE song_key = ?", (key,))
                _reindex_lane_queue(conn, lane_row[0])
        else:
            _upsert(conn, key, now, stage=stage)
        _event(conn, key, "stage", stage, now)


def set_due_date(db_path, key, value: str, now: float | None = None) -> None:
    if value and not _parse_date(value):
        raise ValueError("Use a YYYY-MM-DD date")
    now = time.time() if now is None else now
    with _connect(db_path) as conn:
        _upsert(conn, key, now, due_date=value or "")
        _event(conn, key, "due_date", value, now)


def rename_song(db_path, key, name: str, now: float | None = None) -> str:
    """Store the user's name for a song; an empty name goes back to the Live set name."""
    if not isinstance(name, str):
        raise ValueError("Name must be text")
    name = " ".join(name.split())
    if len(name) > MAX_SONG_NAME:
        raise ValueError(f"Name is too long (max {MAX_SONG_NAME} characters)")
    now = time.time() if now is None else now
    with _connect(db_path) as conn:
        if name:
            conn.execute("""INSERT INTO song_names(song_key, name, updated_at) VALUES(?, ?, ?)
                            ON CONFLICT(song_key) DO UPDATE SET name = excluded.name, updated_at = excluded.updated_at""",
                         (key, name, now))
        else:
            conn.execute("DELETE FROM song_names WHERE song_key = ?", (key,))
        _event(conn, key, "rename", name, now)
    return name


def set_next_task(db_path, key, text: str, now: float | None = None) -> None:
    text = " ".join((text or "").split())[:MAX_TASK_LENGTH]
    now = time.time() if now is None else now
    with _connect(db_path) as conn:
        _upsert(conn, key, now, next_task=text)
        top = conn.execute(
            """SELECT id FROM song_tasks
               WHERE song_key = ? AND done_at IS NULL
               ORDER BY CASE WHEN due_date = '' THEN 1 ELSE 0 END ASC,
                        due_date ASC, created_at ASC, id ASC
               LIMIT 1""",
            (key,),
        ).fetchone()
        if text:
            if top:
                conn.execute("UPDATE song_tasks SET text = ?, updated_at = ? WHERE id = ?", (text, now, top[0]))
            else:
                conn.execute(
                    """INSERT INTO song_tasks(song_key, text, due_date, done_at, created_at, updated_at)
                       VALUES(?, ?, '', NULL, ?, ?)""",
                    (key, text, now, now),
                )
        _event(conn, key, "next_task", text, now)


def complete_next_task(db_path, key, now: float | None = None) -> str:
    now = time.time() if now is None else now
    with _connect(db_path) as conn:
        top = conn.execute(
            """SELECT id, text FROM song_tasks
               WHERE song_key = ? AND done_at IS NULL
               ORDER BY CASE WHEN due_date = '' THEN 1 ELSE 0 END ASC,
                        due_date ASC, created_at ASC, id ASC
               LIMIT 1""",
            (key,),
        ).fetchone()
        if top:
            task = top[1] or ""
            conn.execute("UPDATE song_tasks SET done_at = ?, updated_at = ? WHERE id = ?", (float(now), now, top[0]))
            _upsert(conn, key, now, next_task="")
            if task:
                _event(conn, key, "task_done", task, now)
            return task
        row = conn.execute("SELECT next_task FROM song_state WHERE song_key = ?", (key,)).fetchone()
        task = row[0] if row else ""
        if task:
            _upsert(conn, key, now, next_task="")
            _event(conn, key, "task_done", task, now)
    return task


def list_song_tasks(db_path, key, now: float | None = None) -> list[dict]:
    path = Path(db_path)
    if not path.exists():
        return []
    try:
        conn = sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=3)
    except sqlite3.OperationalError:
        return []
    with conn:
        open_rows = _optional_rows(
            conn,
            """SELECT id, text, due_date, done_at, created_at
               FROM song_tasks
               WHERE song_key = ? AND done_at IS NULL
               ORDER BY CASE WHEN due_date = '' THEN 1 ELSE 0 END ASC,
                        due_date ASC,
                        created_at ASC,
                        id ASC""",
            (key,),
        )
        done_rows = _optional_rows(
            conn,
            """SELECT id, text, due_date, done_at, created_at
               FROM song_tasks
               WHERE song_key = ? AND done_at IS NOT NULL
               ORDER BY done_at DESC, id DESC
               LIMIT 20""",
            (key,),
        )
    conn.close()
    return [
        {
            "id": int(row[0]),
            "text": row[1],
            "due_date": row[2] or "",
            "done": row[3] is not None,
            "done_at": row[3],
            "created_at": float(row[4]),
        }
        for row in (*open_rows, *done_rows)
    ]


def open_task_counts(db_path, now: float | None = None) -> dict[str, int]:
    path = Path(db_path)
    if not path.exists():
        return {}
    try:
        conn = sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=3)
    except sqlite3.OperationalError:
        return {}
    with conn:
        rows = _optional_rows(
            conn,
            "SELECT song_key, COUNT(*) FROM song_tasks WHERE done_at IS NULL GROUP BY song_key",
        )
    conn.close()
    return {row[0]: int(row[1]) for row in rows}


def _normalize_task_text(text: str) -> str:
    normalized = " ".join((text or "").split())[:MAX_TASK_LENGTH]
    if not normalized:
        raise ValueError("Write the task first")
    return normalized


def _normalize_task_due(due_date: str) -> str:
    due = (due_date or "").strip()
    if due and not _parse_date(due):
        raise ValueError("Use a YYYY-MM-DD date")
    return due


def add_song_task(db_path, key, text: str, due_date: str = "", now: float | None = None) -> int:
    clean_text = _normalize_task_text(text)
    clean_due = _normalize_task_due(due_date)
    now = time.time() if now is None else now
    with _connect(db_path) as conn:
        cur = conn.execute(
            """INSERT INTO song_tasks(song_key, text, due_date, done_at, created_at, updated_at)
               VALUES(?, ?, ?, NULL, ?, ?)""",
            (key, clean_text, clean_due, now, now),
        )
        _event(conn, key, "song_task_added", clean_text, now)
        return int(cur.lastrowid)


def update_song_task(
    db_path,
    key,
    task_id: int,
    text: str | None = None,
    due_date: str | None = None,
    done: bool | None = None,
    now: float | None = None,
) -> None:
    clean_text = _normalize_task_text(text) if text is not None else None
    clean_due = _normalize_task_due(due_date) if due_date is not None else None
    now = time.time() if now is None else now
    with _connect(db_path) as conn:
        row = conn.execute(
            "SELECT text, due_date, done_at FROM song_tasks WHERE id = ? AND song_key = ?",
            (task_id, key),
        ).fetchone()
        if row is None:
            raise ValueError("That task is no longer there")
        new_text = row[0] if clean_text is None else clean_text
        new_due = row[1] if clean_due is None else clean_due
        new_done_at = (float(now) if done else None) if done is not None else row[2]
        conn.execute(
            "UPDATE song_tasks SET text = ?, due_date = ?, done_at = ?, updated_at = ? WHERE id = ? AND song_key = ?",
            (new_text, new_due, new_done_at, now, task_id, key),
        )
        if text is not None or due_date is not None:
            _event(conn, key, "song_task_updated", new_text, now)
        if done is not None:
            _event(conn, key, "song_task_done" if done else "song_task_reopened", new_text, now)


def delete_song_task(db_path, key, task_id: int, now: float | None = None) -> None:
    now = time.time() if now is None else now
    with _connect(db_path) as conn:
        row = conn.execute(
            "SELECT text FROM song_tasks WHERE id = ? AND song_key = ?",
            (task_id, key),
        ).fetchone()
        if row is None:
            raise ValueError("That task is no longer there")
        conn.execute("DELETE FROM song_tasks WHERE id = ? AND song_key = ?", (task_id, key))
        _event(conn, key, "song_task_deleted", row[0], now)


def deck_display(song, today: date) -> dict:
    due = _effective_due(song)
    overdue = bool(due and due < today)
    if not due:
        due_text, primary, secondary = "No due date", "No due date", "Set one"
    elif overdue:
        late = (today - due).days
        plural = 's' if late != 1 else ''
        due_text, primary, secondary = f"Overdue by {late} day{plural}", "Overdue", f"by {late} day{plural}"
    elif due == today:
        due_text, primary, secondary = "Due today", "Due today", f"{due:%b} {due.day}"
    elif due == today + timedelta(days=1):
        due_text, primary, secondary = "Due tomorrow", "Due tomorrow", f"{due:%b} {due.day}"
    else:
        left = (due - today).days
        due_text, primary, secondary = f"Due {due:%b} {due.day} · {left} days left", f"Due {due:%b} {due.day}", f"{left} days left"
    return {
        "key": song["key"],
        "title": song["title"],
        "stage": song["stage"],
        "stage_label": STAGE_LABELS.get(song["stage"], song["stage"]),
        "next": f"Next: {song['next_task']}" if song.get("next_task") else "Add a next task…",
        "has_next": bool(song.get("next_task")),
        "due": due_text,
        "due_primary": primary,
        "due_secondary": secondary,
        "overdue": overdue,
        "display_title": song_title(song),
        "task": song.get("next_task") or "",
        "stage_index": TRACK_STAGES.index(song["stage"]) if song["stage"] in TRACK_STAGES else len(TRACK_STAGES),
        "stage_count": len(TRACK_STAGES),
    }


def panel_model(songs, today: date) -> dict:
    """Plain data for the menu-bar panel: either the On Deck song or pickable suggestions."""
    label = lambda s: (s["key"], song_title(s), STAGE_LABELS.get(s["stage"], s["stage"]))
    model = {
        "mode": "empty",
        "suggestions": [label(s) for s in suggestions(songs, today, limit=3)],
        "more": [label(s) for s in suggestions(songs, today, limit=6)],
        "all": [label(s) for s in songs if not s["settled"] and not s["on_deck"]],
        "stages": [(stage, STAGE_LABELS[stage]) for stage in STAGES],
    }
    deck = current_deck(songs)
    if deck:
        _, due_hint = propose_due_date(songs, deck, today)
        model.update(deck_display(deck, today), mode="set", due_hint=due_hint)
    return model


def _lane_song(song: dict) -> dict:
    due = _effective_due(song)
    return {
        "key": song["key"],
        "title": song_title(song),
        "stage": STAGE_LABELS.get(song["stage"], song["stage"]),
        "next_task": song.get("next_task") or "",
        "due_value": due.isoformat() if due else "",
        "seconds": song["seconds"],
    }


def _validate_lane(lane: str) -> str:
    if not isinstance(lane, str):
        raise ValueError(f"Unknown lane: {lane}")
    cleaned = lane.strip()
    if cleaned not in LANE_KEYS:
        raise ValueError(f"Unknown lane: {lane}")
    return cleaned


def _reindex_lane_queue(conn: sqlite3.Connection, lane: str) -> None:
    rows = conn.execute(
        "SELECT song_key FROM song_lanes WHERE lane = ? AND is_deck = 0 "
        "ORDER BY position ASC, updated_at ASC, song_key ASC",
        (lane,),
    ).fetchall()
    for idx, (sk,) in enumerate(rows):
        conn.execute("UPDATE song_lanes SET position = ? WHERE song_key = ?", (idx, sk))


def lanes_model(db_path, now: float | None = None) -> dict:
    now = time.time() if now is None else now
    all_songs = load_songs(db_path, now=now)
    path = Path(db_path)
    settings: dict[str, str] = {}
    lane_rows: list[tuple] = []

    if path.exists():
        ro = None
        try:
            ro = sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=3)
            with ro:
                settings = dict(_optional_rows(ro, "SELECT key, value FROM lane_settings"))
                lane_rows = _optional_rows(
                    ro,
                    "SELECT song_key, lane, position, is_deck FROM song_lanes "
                    "ORDER BY position ASC, updated_at ASC, song_key ASC",
                )
        except sqlite3.OperationalError:
            settings = {}
            lane_rows = []
        finally:
            if ro is not None:
                ro.close()

        if "migrated" not in settings:
            with _connect(db_path) as conn:
                if not conn.execute("SELECT 1 FROM lane_settings WHERE key = 'migrated'").fetchone():
                    count = conn.execute("SELECT COUNT(*) FROM song_lanes").fetchone()[0]
                    if count == 0:
                        legacy_deck = current_deck(all_songs)
                        if legacy_deck and not legacy_deck["settled"]:
                            stage = legacy_deck["stage"]
                            target_lane = (
                                "mix" if stage == "mixing"
                                else "master" if stage == "mastering"
                                else "produce"
                            )
                            conn.execute(
                                "INSERT INTO song_lanes(song_key, lane, position, is_deck, updated_at) "
                                "VALUES(?, ?, 0, 1, ?)",
                                (legacy_deck["key"], target_lane, now),
                            )
                            conn.execute(
                                "INSERT INTO lane_settings(key, value) VALUES('now_lane', ?) "
                                "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                                (target_lane,),
                            )
                    conn.execute(
                        "INSERT INTO lane_settings(key, value) VALUES('migrated', '1') "
                        "ON CONFLICT(key) DO UPDATE SET value = '1'"
                    )
                settings = dict(conn.execute("SELECT key, value FROM lane_settings").fetchall())
                lane_rows = conn.execute(
                    "SELECT song_key, lane, position, is_deck FROM song_lanes "
                    "ORDER BY position ASC, updated_at ASC, song_key ASC"
                ).fetchall()

    now_lane = settings.get("now_lane", "produce")
    if now_lane not in LANE_KEYS:
        now_lane = "produce"

    today = _local_date(now)
    active_by_key = {s["key"]: s for s in all_songs if not s["settled"]}
    decks = {k: None for k, _ in LANES}
    queues = {k: [] for k, _ in LANES}
    in_any_lane = set()

    for song_key, lane, _pos, is_deck in lane_rows:
        in_any_lane.add(song_key)
        song = active_by_key.get(song_key)
        if song is None or lane not in LANE_KEYS:
            continue
        item = _lane_song(song)
        snoozed = _parse_date(song.get("snoozed_until"))
        if is_deck and not (snoozed and snoozed >= today):
            decks[lane] = item
        else:
            queues[lane].append(item)

    available = [
        {
            "key": s["key"],
            "title": song_title(s),
            "stage": STAGE_LABELS.get(s["stage"], s["stage"]),
        }
        for s in all_songs
        if not s["settled"] and s["key"] not in in_any_lane
    ]

    return {
        "now_lane": now_lane,
        "lanes": [
            {"key": key, "label": label, "deck": decks[key], "queue": queues[key]}
            for key, label in LANES
        ],
        "available": available,
    }


def assign_lane(db_path, key: str, lane: str | None, now: float | None = None) -> None:
    now = time.time() if now is None else now
    key = str(key or "")
    if not key:
        raise ValueError("Song key is required")

    if lane is None or (isinstance(lane, str) and lane.strip() == ""):
        with _connect(db_path) as conn:
            prev = conn.execute("SELECT lane, is_deck FROM song_lanes WHERE song_key = ?", (key,)).fetchone()
            if prev:
                conn.execute("DELETE FROM song_lanes WHERE song_key = ?", (key,))
                _reindex_lane_queue(conn, prev[0])
                nl = conn.execute("SELECT value FROM lane_settings WHERE key = 'now_lane'").fetchone()
                now_lane = nl[0] if nl and nl[0] in LANE_KEYS else "produce"
                if prev[1] and prev[0] == now_lane:
                    conn.execute("UPDATE song_state SET on_deck = 0, on_deck_since = NULL, updated_at = ? WHERE song_key = ? AND on_deck = 1", (now, key))
                _event(conn, key, "lane_remove", prev[0], now)
        return

    target_lane = _validate_lane(lane)
    _find(load_songs(db_path, now=now), key)
    with _connect(db_path) as conn:
        prev = conn.execute("SELECT lane FROM song_lanes WHERE song_key = ?", (key,)).fetchone()
        max_pos = conn.execute(
            "SELECT COALESCE(MAX(position), -1) FROM song_lanes "
            "WHERE lane = ? AND is_deck = 0 AND song_key != ?",
            (target_lane, key),
        ).fetchone()[0]
        conn.execute(
            """INSERT INTO song_lanes(song_key, lane, position, is_deck, updated_at)
               VALUES(?, ?, ?, 0, ?)
               ON CONFLICT(song_key) DO UPDATE SET
                   lane       = excluded.lane,
                   position   = excluded.position,
                   is_deck    = 0,
                   updated_at = excluded.updated_at""",
            (key, target_lane, max_pos + 1, now),
        )
        if prev and prev[0] != target_lane:
            _reindex_lane_queue(conn, prev[0])
        _reindex_lane_queue(conn, target_lane)
        _event(conn, key, "lane_assign", target_lane, now)


def set_lane_deck(db_path, key: str, now: float | None = None) -> None:
    now = time.time() if now is None else now
    key = str(key or "")
    if not key:
        raise ValueError("Song key is required")
    all_songs = load_songs(db_path, now=now)
    song = _find(all_songs, key)

    with _connect(db_path) as conn:
        row = conn.execute("SELECT lane, is_deck FROM song_lanes WHERE song_key = ?", (key,)).fetchone()
        if row is None:
            raise ValueError("Song must be in a lane first")
        lane, was_deck = row[0], bool(row[1])
        if not was_deck:
            prev_deck = conn.execute(
                "SELECT song_key FROM song_lanes WHERE lane = ? AND is_deck = 1",
                (lane,),
            ).fetchone()
            if prev_deck:
                conn.execute(
                    "UPDATE song_lanes SET is_deck = 0, position = -1, updated_at = ? WHERE song_key = ?",
                    (now, prev_deck[0]),
                )
            conn.execute(
                "UPDATE song_lanes SET is_deck = 1, position = 0, updated_at = ? WHERE song_key = ?",
                (now, key),
            )
            _reindex_lane_queue(conn, lane)
            _event(conn, key, "lane_deck", lane, now)
        nl_row = conn.execute("SELECT value FROM lane_settings WHERE key = 'now_lane'").fetchone()
        now_lane = nl_row[0] if nl_row and nl_row[0] in LANE_KEYS else "produce"

    if lane == now_lane and not song["settled"]:
        put_on_deck(db_path, key, now=now)


def set_now_lane(db_path, lane: str, now: float | None = None) -> None:
    now = time.time() if now is None else now
    target_lane = _validate_lane(lane)
    with _connect(db_path) as conn:
        conn.execute(
            "INSERT INTO lane_settings(key, value) VALUES('now_lane', ?) "
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            (target_lane,),
        )
        deck_row = conn.execute(
            "SELECT song_key FROM song_lanes WHERE lane = ? AND is_deck = 1",
            (target_lane,),
        ).fetchone()
        deck_key = deck_row[0] if deck_row else None

    synced = False
    if deck_key:
        today = _local_date(now)
        all_songs = load_songs(db_path, now=now)
        deck_song = next((s for s in all_songs if s["key"] == deck_key and not s["settled"]), None)
        snoozed = _parse_date(deck_song.get("snoozed_until")) if deck_song else None
        if deck_song is not None and not (snoozed and snoozed >= today):
            put_on_deck(db_path, deck_key, now=now)
            synced = True
    if not synced:
        with _connect(db_path) as conn:
            conn.execute("UPDATE song_state SET on_deck = 0, on_deck_since = NULL, updated_at = ? WHERE on_deck = 1", (now,))


def lane_next_up(db_path, lane: str | None, now: float | None = None) -> dict | None:
    """Return the top queued song in a lane (to offer 1-click promotion after release)."""
    if not lane or lane not in LANE_KEYS:
        return None
    model = lanes_model(db_path, now=now)
    target = next((l for l in model["lanes"] if l["key"] == lane), None)
    if target and target["queue"]:
        top = target["queue"][0]
        return {"key": top["key"], "title": top["title"], "lane": lane, "lane_label": target["label"]}
    return None


def merge_songs(db_path, source_key: str, target_key: str, now: float | None = None) -> str:
    """Reversibly merge source_key into target_key via project_aliases without modifying sessions."""
    now = time.time() if now is None else now
    if not source_key or not target_key:
        raise ValueError("Source and target songs are required")
    if source_key == target_key:
        raise ValueError("Pick a different song to merge into")
    all_songs = load_songs(db_path, now=now)
    src = _find(all_songs, source_key)
    tgt = _find(all_songs, target_key)
    canonical = tgt["title"]

    with _connect(db_path) as conn:
        for f in src["files"]:
            conn.execute(
                "INSERT OR REPLACE INTO project_aliases(alias_name, canonical_name) VALUES(?, ?)",
                (f["name"], canonical),
            )
        # Update any existing aliases that previously pointed to source files.
        src_names = {f["name"] for f in src["files"]}
        for alias_name, old_canon in _optional_rows(conn, "SELECT alias_name, canonical_name FROM project_aliases"):
            if old_canon in src_names or song_key(old_canon) == source_key:
                conn.execute(
                    "UPDATE project_aliases SET canonical_name = ? WHERE alias_name = ?",
                    (canonical, alias_name),
                )
        # Move tasks from source to target.
        conn.execute("UPDATE song_tasks SET song_key = ?, updated_at = ? WHERE song_key = ?", (target_key, now, source_key))
        # Move planner contacts & notes if those tables exist.
        tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()}
        if "planner_contact_songs" in tables:
            conn.execute(
                """INSERT OR IGNORE INTO planner_contact_songs(contact_id, song_key, created_at)
                   SELECT contact_id, ?, created_at FROM planner_contact_songs WHERE song_key = ?""",
                (target_key, source_key),
            )
            conn.execute("DELETE FROM planner_contact_songs WHERE song_key = ?", (source_key,))
        if "project_plan" in tables:
            src_plan = conn.execute("SELECT notes, priority FROM project_plan WHERE song_key = ?", (source_key,)).fetchone()
            if src_plan:
                src_notes, src_prio = src_plan[0] or "", int(src_plan[1] or 0)
                tgt_plan = conn.execute("SELECT notes, priority FROM project_plan WHERE song_key = ?", (target_key,)).fetchone()
                if tgt_plan:
                    tgt_notes, tgt_prio = tgt_plan[0] or "", int(tgt_plan[1] or 0)
                    merged_notes = tgt_notes
                    if src_notes and src_notes not in tgt_notes:
                        merged_notes = f"{tgt_notes}\n\n{src_notes}".strip() if tgt_notes else src_notes
                    conn.execute(
                        "UPDATE project_plan SET notes = ?, priority = ?, updated_at = ? WHERE song_key = ?",
                        (merged_notes, max(tgt_prio, src_prio), now, target_key),
                    )
                else:
                    conn.execute(
                        "INSERT INTO project_plan(song_key, notes, priority, updated_at) VALUES(?, ?, ?, ?)",
                        (target_key, src_notes, src_prio, now),
                    )
                conn.execute("DELETE FROM project_plan WHERE song_key = ?", (source_key,))
        # Clean up source lane/deck state; promote target if source was on deck.
        was_on_deck = bool(conn.execute("SELECT on_deck FROM song_state WHERE song_key = ?", (source_key,)).fetchone()
                           and conn.execute("SELECT on_deck FROM song_state WHERE song_key = ?", (source_key,)).fetchone()[0])
        src_lane = conn.execute("SELECT lane FROM song_lanes WHERE song_key = ?", (source_key,)).fetchone()
        if src_lane:
            conn.execute("DELETE FROM song_lanes WHERE song_key = ?", (source_key,))
            _reindex_lane_queue(conn, src_lane[0])
        conn.execute("UPDATE song_state SET on_deck = 0, on_deck_since = NULL, updated_at = ? WHERE song_key = ?", (now, source_key))
        _event(conn, target_key, "merged_from", source_key, now)

    if was_on_deck and not tgt["settled"]:
        put_on_deck(db_path, target_key, now=now)
    return target_key


def unalias_file(db_path, file_name: str, now: float | None = None) -> bool:
    """Remove a manual alias so a merged Live set returns to its own song."""
    now = time.time() if now is None else now
    if not file_name or not isinstance(file_name, str):
        raise ValueError("File name is required")
    with _connect(db_path) as conn:
        cur = conn.execute("DELETE FROM project_aliases WHERE alias_name = ?", (file_name,))
        if cur.rowcount:
            _event(conn, song_key(file_name), "unaliased", file_name, now)
            return True
    return False


def move_in_lane(db_path, key: str, delta: int, now: float | None = None) -> None:
    now = time.time() if now is None else now
    key = str(key or "")
    if not key:
        raise ValueError("Song key is required")
    if isinstance(delta, bool) or delta not in (-1, 1):
        raise ValueError("delta must be -1 or 1")

    unsettled_keys = {s["key"] for s in load_songs(db_path, now=now) if not s["settled"]}
    with _connect(db_path) as conn:
        row = conn.execute("SELECT lane, is_deck FROM song_lanes WHERE song_key = ?", (key,)).fetchone()
        if row is None:
            raise ValueError("Song is not in any lane")
        lane, is_deck = row[0], bool(row[1])
        if is_deck:
            raise ValueError("Deck song cannot be reordered in the queue")
        rows = conn.execute(
            "SELECT song_key FROM song_lanes WHERE lane = ? AND is_deck = 0 "
            "ORDER BY position ASC, updated_at ASC, song_key ASC",
            (lane,),
        ).fetchall()
        all_keys = [r[0] for r in rows]
        if key in unsettled_keys:
            visible = [k for k in all_keys if k in unsettled_keys]
            hidden = [k for k in all_keys if k not in unsettled_keys]
        else:
            visible = all_keys
            hidden = []
        idx = visible.index(key)
        new_idx = idx + delta
        if 0 <= new_idx < len(visible):
            visible[idx], visible[new_idx] = visible[new_idx], visible[idx]
            for pos, sk in enumerate([*visible, *hidden]):
                conn.execute(
                    "UPDATE song_lanes SET position = ?, updated_at = ? WHERE song_key = ?",
                    (pos, now, sk),
                )

