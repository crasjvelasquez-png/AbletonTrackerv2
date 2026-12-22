"""On Deck song model tests, written before songs.py.

Failure modes this file guards against:
1. Stage-split files (Mixing / Master / Mastering Session / Stems), Live-version
   resaves ("12.4") and "v2" copies are counted as separate songs.
2. "Remixed" or a title word containing "mix" is mistaken for a Mixing file.
3. Legacy aliases are ignored, or a database without the legacy tables crashes.
4. Live dialog titles ("Save", "menu", "Untitled") appear as songs.
5. File evidence is overwritten by a lower manual stage, or Released does not settle.
6. Two songs end up On Deck, re-picking duplicates state, or a swap drops the
   previous song without snoozing it.
7. Snoozed, settled, tiny-sketch or already-On-Deck songs are suggested, or the
   ordering is nondeterministic.
8. Due-date proposals ignore recent pace, divide by zero with no recent work,
   or produce absurd dates.
9. Panel strings misreport overdue / due today / remaining days.
10. "Open" targets the production file while the song is in mixing.
11. Writes touch the source-of-truth sessions rows.
12. A missing database or missing song tables break reads.
"""
import sqlite3
import tempfile
import unittest
from datetime import date, datetime, timedelta
from pathlib import Path

import songs

DAY = 86400.0


def ts(day: date, hour: int = 20) -> float:
    return datetime(day.year, day.month, day.day, hour).timestamp()


TODAY = date(2026, 11, 10)
NOW = ts(TODAY, 12)


class SongTestCase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.db = Path(self.tmp.name) / "sessions.db"
        with sqlite3.connect(self.db) as conn:
            conn.execute("""CREATE TABLE sessions (
                id INTEGER PRIMARY KEY AUTOINCREMENT, project_name TEXT NOT NULL,
                start_time REAL NOT NULL, end_time REAL, active_seconds REAL DEFAULT 0,
                last_seen_time REAL)""")

    def tearDown(self):
        self.tmp.cleanup()

    def add(self, name, days_ago, hours):
        start = ts(TODAY - timedelta(days=days_ago))
        with sqlite3.connect(self.db) as conn:
            conn.execute(
                "INSERT INTO sessions(project_name,start_time,end_time,active_seconds,last_seen_time) VALUES(?,?,?,?,?)",
                (name, start, start + hours * 3600, hours * 3600, start + hours * 3600))

    def legacy(self, aliases=(), metadata=()):
        with sqlite3.connect(self.db) as conn:
            conn.execute("CREATE TABLE project_aliases (alias_name TEXT PRIMARY KEY, canonical_name TEXT NOT NULL)")
            conn.execute("""CREATE TABLE project_metadata (project_name TEXT PRIMARY KEY,
                status TEXT NOT NULL DEFAULT '', due_date TEXT NOT NULL DEFAULT '', updated_at INTEGER NOT NULL)""")
            conn.executemany("INSERT INTO project_aliases VALUES(?,?)", aliases)
            conn.executemany("INSERT INTO project_metadata(project_name,status,due_date,updated_at) VALUES(?,?,?,0)", metadata)

    def load(self, now=NOW):
        return {s["key"]: s for s in songs.load_songs(self.db, now=now)}

    def by_title(self, title, now=NOW):
        return next(s for s in songs.load_songs(self.db, now=now) if s["title"] == title)


class GroupingTests(SongTestCase):
    def test_stage_split_files_and_resaves_form_one_song(self):
        for name in ("Hard pill to swallow - Zenny - Mixing", "Hard pill to swallow - Zenny - Mixing 12.4",
                     "Hard pill to swallow - Zenny - Master"):
            self.add(name, 5, 1)
        self.add("First of the Month - Misa James - Mixing Session", 9, 1)
        self.add("First of the Month - Misa James - Mixing Session Stems", 8, 1)
        self.add("First of the Month - Misa James - Mastering Session", 7, 1)
        self.add("QUERIDA - MAIN PROJECT 2025 12.3 v2", 6, 1)
        self.add("April 2026 - How deep is your love - 97 bpm Emaj", 4, 2)
        self.add("April 2026 - How deep is your love - 97 bpm Emaj - MASTER", 3, 1)
        loaded = songs.load_songs(self.db, now=NOW)
        files = sorted(len(s["files"]) for s in loaded)
        self.assertEqual(files, [1, 2, 3, 3])
        self.assertEqual(songs.song_key("Querida - c4milo MIXING"), songs.song_key("Querida - c4milo - Mastering Session"))
        self.assertEqual(songs.song_key("blessed 87 bpm Emin - c4milo 12.3"), songs.song_key("blessed 87 bpm Emin - c4milo"))
        self.assertEqual(songs.song_key("how it be - Zenny - Master Session"), songs.song_key("how it be - Zenny - Mixing Session"))

    def test_mix_word_detection_is_word_based(self):
        self.assertIsNone(songs.file_stage("Wandered - Remixed 2026 - Misa James"))
        self.assertIsNone(songs.file_stage("Mixtape vibes - 90 bpm"))
        self.assertEqual(songs.file_stage("forest mixing post freeze"), "mixing")
        self.assertEqual(songs.file_stage("Querida - c4milo MIXING"), "mixing")
        self.assertEqual(songs.file_stage("Wonder Woman - Zenny - Master"), "mastering")
        self.assertEqual(songs.file_stage("TOMORROW - Teo - Mastering Session"), "mastering")
        self.assertNotEqual(songs.song_key("Wandered - Remixed 2026 - Misa James"), songs.song_key("Wandered - 2025"))

    def test_different_artists_stay_separate(self):
        self.add("Talk about it - Zenny - Mixing", 3, 1)
        self.add("Talk about it - Misa James - Mixing", 3, 1)
        self.assertEqual(len(songs.load_songs(self.db, now=NOW)), 2)

    def test_legacy_aliases_merge_and_missing_tables_are_fine(self):
        self.add("QUERIDA - MAIN PROJECT 2025 12.3 v2", 6, 3)
        self.add("Querida - c4milo MIXING", 5, 2)
        self.assertEqual(len(songs.load_songs(self.db, now=NOW)), 2)
        self.legacy(aliases=[("Querida - c4milo MIXING", "QUERIDA - MAIN PROJECT 2025 12.3 v2")])
        loaded = songs.load_songs(self.db, now=NOW)
        self.assertEqual(len(loaded), 1)
        self.assertEqual(loaded[0]["stage"], "mixing")

    def test_dialog_titles_are_not_songs(self):
        for name in ("Save", "menu", "Message Manager_Popup", "Input Config", "Save Synplant Patch",
                     "Untitled", "Untitled Project", "Bounce...", " "):
            self.add(name, 1, 2)
        self.add("long drive", 1, 1)
        self.assertEqual([s["title"] for s in songs.load_songs(self.db, now=NOW)], ["long drive"])

    def test_missing_database_and_tables_read_empty(self):
        self.assertEqual(songs.load_songs(Path(self.tmp.name) / "nope.db", now=NOW), [])
        self.assertEqual(songs.load_songs(self.db, now=NOW), [])


class StageTests(SongTestCase):
    def test_inferred_stage_and_manual_override(self):
        self.add("ufo Emin 125 bpm - c4milo", 2, 0.2)
        self.add("April 2026 - Prince - 130 bpm Emaj", 2, 5)
        self.add("Neighbors - Zenny - Mixing", 2, 2)
        self.assertEqual(self.by_title("ufo Emin 125 bpm - c4milo")["stage"], "idea")
        prince = self.by_title("April 2026 - Prince - 130 bpm Emaj")
        self.assertEqual(prince["stage"], "production")
        songs.set_stage(self.db, prince["key"], "recording", now=NOW)
        self.assertEqual(self.by_title("April 2026 - Prince - 130 bpm Emaj")["stage"], "recording")
        neighbors = self.by_title("Neighbors - Zenny - Mixing")
        songs.set_stage(self.db, neighbors["key"], "production", now=NOW)
        self.assertEqual(self.by_title("Neighbors - Zenny - Mixing")["stage"], "production")
        with self.assertRaises(ValueError):
            songs.set_stage(self.db, prince["key"], "vibing", now=NOW)

    def test_released_settles_and_leaves_deck(self):
        self.add("long drive", 2, 3)
        key = self.by_title("long drive")["key"]
        songs.put_on_deck(self.db, key, now=NOW)
        songs.set_stage(self.db, key, "released", now=NOW)
        song = self.by_title("long drive")
        self.assertTrue(song["settled"])
        self.assertFalse(song["on_deck"])
        self.assertIsNone(songs.current_deck(songs.load_songs(self.db, now=NOW)))

    def test_open_target_follows_stage(self):
        self.add("Fall this way - Zenny", 10, 1)
        self.add("Fall this way - Zenny - Mixing", 2, 2)
        self.assertEqual(self.by_title("Fall this way - Zenny")["open_name"], "Fall this way - Zenny - Mixing")
        self.add("Fall this way - Zenny - Master", 1, 1)
        self.assertEqual(self.by_title("Fall this way - Zenny")["open_name"], "Fall this way - Zenny - Master")
        # Editing the main arrangement set more recently than the older master file opens the newer file.
        self.add("Fall this way - Zenny", 0, 1)
        self.assertEqual(self.by_title("Fall this way - Zenny")["open_name"], "Fall this way - Zenny")


class DeckTests(SongTestCase):
    def setUp(self):
        super().setUp()
        self.add("April 2026 - Prince - 130 bpm Emaj", 3, 4)
        self.add("August 2026 - DANCE - 118 bpm", 4, 4)
        self.add("September 2026 - Colorful - 138 bpm", 5, 4)

    def keys(self):
        return {s["title"]: s["key"] for s in songs.load_songs(self.db, now=NOW)}

    def test_only_one_song_on_deck_and_swap_snoozes_previous(self):
        k = self.keys()
        songs.put_on_deck(self.db, k["April 2026 - Prince - 130 bpm Emaj"], now=NOW)
        songs.put_on_deck(self.db, k["April 2026 - Prince - 130 bpm Emaj"], now=NOW + 60)
        songs.put_on_deck(self.db, k["August 2026 - DANCE - 118 bpm"], now=NOW + 120, snooze_previous_days=7)
        loaded = songs.load_songs(self.db, now=NOW + 180)
        self.assertEqual([s["title"] for s in loaded if s["on_deck"]], ["August 2026 - DANCE - 118 bpm"])
        prince = next(s for s in loaded if s["title"].startswith("April"))
        self.assertEqual(prince["snoozed_until"], (TODAY + timedelta(days=7)).isoformat())
        with sqlite3.connect(self.db) as conn:
            self.assertEqual(conn.execute("SELECT count(*) FROM song_state WHERE on_deck=1").fetchone()[0], 1)
            self.assertEqual(conn.execute("SELECT count(*), sum(active_seconds) FROM sessions").fetchone(), (3, 12 * 3600))

    def test_put_on_deck_never_writes_due_date(self):
        k = self.keys()
        due = songs.put_on_deck(self.db, k["April 2026 - Prince - 130 bpm Emaj"], now=NOW)
        self.assertEqual(due, "")
        self.assertEqual(self.by_title("April 2026 - Prince - 130 bpm Emaj")["due_date"], "")
        with sqlite3.connect(self.db) as conn:
            due_events = conn.execute(
                "SELECT value FROM song_events WHERE song_key=? AND kind='due_date'",
                (k["April 2026 - Prince - 130 bpm Emaj"],),
            ).fetchall()
        self.assertEqual(due_events, [])

        user_due = (TODAY + timedelta(days=30)).isoformat()
        songs.set_due_date(self.db, k["April 2026 - Prince - 130 bpm Emaj"], user_due, now=NOW + 30)
        kept = songs.put_on_deck(self.db, k["April 2026 - Prince - 130 bpm Emaj"], now=NOW + 60)
        self.assertEqual(kept, user_due)
        self.assertEqual(self.by_title("April 2026 - Prince - 130 bpm Emaj")["due_date"], user_due)

    def test_snoozed_songs_return_after_date(self):
        k = self.keys()
        songs.put_on_deck(self.db, k["April 2026 - Prince - 130 bpm Emaj"], now=NOW)
        songs.snooze_deck(self.db, days=7, now=NOW)
        titles = [s["title"] for s in songs.suggestions(songs.load_songs(self.db, now=NOW), today=TODAY)]
        self.assertNotIn("April 2026 - Prince - 130 bpm Emaj", titles)
        later = NOW + 8 * DAY
        titles = [s["title"] for s in songs.suggestions(songs.load_songs(self.db, now=later), today=TODAY + timedelta(days=8))]
        self.assertIn("April 2026 - Prince - 130 bpm Emaj", titles)

    def test_suggestions_order_and_exclusions(self):
        self.add("tiny sketch", 1, 0.1)
        self.add("Hot Shot - Zenny - Mixing Session", 1, 3)
        self.add("Old Song - Zenny - Master", 1, 1)
        self.legacy(metadata=[("Hot Shot - Zenny - Mixing Session", "finished", ""),
                              ("September 2026 - Colorful - 138 bpm", "", (TODAY + timedelta(days=9)).isoformat())])
        k = self.keys()
        songs.set_due_date(self.db, k["August 2026 - DANCE - 118 bpm"], (TODAY + timedelta(days=2)).isoformat(), now=NOW)
        titles = [s["title"] for s in songs.suggestions(songs.load_songs(self.db, now=NOW), today=TODAY, limit=5)]
        self.assertEqual(titles[:3], ["August 2026 - DANCE - 118 bpm", "September 2026 - Colorful - 138 bpm",
                                      "Old Song - Zenny - Master"])
        self.assertNotIn("tiny sketch", titles)
        self.assertNotIn("Hot Shot - Zenny - Mixing Session", titles)
        songs.put_on_deck(self.db, k["August 2026 - DANCE - 118 bpm"], now=NOW)
        titles = [s["title"] for s in songs.suggestions(songs.load_songs(self.db, now=NOW), today=TODAY, limit=2)]
        self.assertEqual(len(titles), 2)
        self.assertNotIn("August 2026 - DANCE - 118 bpm", titles)

    def test_suggestions_skip_held_songs(self):
        """Planner holds hide a song from suggestions until the hold expires."""
        self.add("Held Forever - Zenny", 1, 2)
        self.add("Held Until - Zenny", 1, 2)
        self.add("Held Expired - Zenny", 1, 2)
        self.add("Free Song - Zenny", 1, 2)

        def titles():
            return [s["title"] for s in songs.suggestions(songs.load_songs(self.db, now=NOW), today=TODAY, limit=10)]

        # No planner table at all: unchanged behavior, plan_status defaults to active.
        baseline = titles()
        self.assertIn("Held Forever - Zenny", baseline)
        self.assertIn("Held Until - Zenny", baseline)
        self.assertEqual(self.by_title("Free Song - Zenny")["plan_status"], "active")
        self.assertEqual(self.by_title("Free Song - Zenny")["hold_until"], "")

        k = {t: songs.song_key(t) for t in ("Held Forever - Zenny", "Held Until - Zenny", "Held Expired - Zenny")}
        future = (TODAY + timedelta(days=5)).isoformat()
        past = (TODAY - timedelta(days=1)).isoformat()
        with sqlite3.connect(self.db) as conn:
            conn.execute("""CREATE TABLE project_plan (song_key TEXT PRIMARY KEY, status TEXT NOT NULL DEFAULT 'active',
                hold_reason TEXT NOT NULL DEFAULT '', hold_until TEXT NOT NULL DEFAULT '', hold_since REAL,
                waiting_on INTEGER, priority INTEGER NOT NULL DEFAULT 0, notes TEXT NOT NULL DEFAULT '',
                list_override TEXT NOT NULL DEFAULT '', updated_at REAL NOT NULL)""")
            conn.executemany("INSERT INTO project_plan(song_key, status, hold_until, updated_at) VALUES(?, 'on_hold', ?, 0)",
                             [(k["Held Forever - Zenny"], ""), (k["Held Until - Zenny"], future),
                              (k["Held Expired - Zenny"], past)])
        got = titles()
        self.assertNotIn("Held Forever - Zenny", got)
        self.assertNotIn("Held Until - Zenny", got)
        self.assertIn("Held Expired - Zenny", got)
        self.assertIn("Free Song - Zenny", got)
        self.assertEqual(self.by_title("Held Until - Zenny")["plan_status"], "on_hold")
        self.assertEqual(self.by_title("Held Until - Zenny")["hold_until"], future)
        # The hold expires on its own: a week later the song is suggested again.
        later = [s["title"] for s in songs.suggestions(songs.load_songs(self.db, now=NOW + 6 * DAY),
                                                       today=TODAY + timedelta(days=6), limit=10)]
        self.assertIn("Held Until - Zenny", later)
        self.assertNotIn("Held Forever - Zenny", later)

    def test_next_task_done_and_events(self):
        k = self.keys()["April 2026 - Prince - 130 bpm Emaj"]
        songs.put_on_deck(self.db, k, now=NOW)
        songs.set_next_task(self.db, k, "  write verse 2 lyrics  ", now=NOW)
        self.assertEqual(self.by_title("April 2026 - Prince - 130 bpm Emaj")["next_task"], "write verse 2 lyrics")
        songs.complete_next_task(self.db, k, now=NOW + 60)
        self.assertEqual(self.by_title("April 2026 - Prince - 130 bpm Emaj")["next_task"], "")
        with sqlite3.connect(self.db) as conn:
            kinds = [r[0] for r in conn.execute("SELECT kind FROM song_events WHERE song_key=? ORDER BY id", (k,))]
        self.assertEqual(kinds, ["on_deck", "next_task", "task_done"])


class DueDateTests(SongTestCase):
    def test_proposal_uses_recent_pace_and_clamps(self):
        self.add("Talk about it - Zenny - Mixing", 3, 2)
        song = self.by_title("Talk about it - Zenny - Mixing")
        due, why = songs.propose_due_date(songs.load_songs(self.db, now=NOW), song, today=TODAY)
        # Default mix estimate 4h, 2h done, pace 2h / 4 weeks = 0.5h/week -> 1h/week floor -> 14 days.
        self.assertEqual(due, TODAY + timedelta(days=14))
        self.assertIn("h/week", why)
        for day in range(1, 28, 2):
            self.add("Busy - c4milo", day, 3)
        due, _ = songs.propose_due_date(songs.load_songs(self.db, now=NOW), self.by_title("Talk about it - Zenny - Mixing"), today=TODAY)
        self.assertEqual(due, TODAY + timedelta(days=3))

    def test_mix_estimate_uses_finished_mix_evidence(self):
        for name, hours in (("A - Zenny - Mixing", 3), ("B - Zenny - Mixing", 5), ("C - Zenny - Mixing", 7)):
            self.add(name, 20, hours)
            self.add(name.replace("Mixing", "Master"), 19, 0.5)
        self.assertEqual(songs.stage_estimate_hours(songs.load_songs(self.db, now=NOW), "mixing"), 5)
        self.assertEqual(songs.stage_estimate_hours([], "mixing"), songs.DEFAULT_STAGE_HOURS["mixing"])

    def test_no_activity_does_not_divide_by_zero(self):
        song = {"key": "x", "stage": "production", "stage_seconds": 0, "files": []}
        due, _ = songs.propose_due_date([], song, today=TODAY)
        self.assertEqual(due, TODAY + timedelta(days=42))


class PanelModelTests(unittest.TestCase):
    def song(self, **kw):
        base = dict(key="k", title="Prince", stage="recording", next_task="", due_date="", on_deck=True)
        return base | kw

    def test_due_strings(self):
        m = songs.deck_display(self.song(due_date=(TODAY + timedelta(days=14)).isoformat()), today=TODAY)
        self.assertEqual(m["stage_label"], "Recording")
        self.assertEqual(m["due"], "Due Nov 24 · 14 days left")
        self.assertFalse(m["overdue"])
        self.assertEqual(songs.deck_display(self.song(due_date=TODAY.isoformat()), today=TODAY)["due"], "Due today")
        self.assertEqual(songs.deck_display(self.song(due_date=(TODAY + timedelta(days=1)).isoformat()), today=TODAY)["due"], "Due tomorrow")
        late = songs.deck_display(self.song(due_date=(TODAY - timedelta(days=3)).isoformat()), today=TODAY)
        self.assertEqual(late["due"], "Overdue by 3 days")
        self.assertTrue(late["overdue"])
        self.assertEqual(songs.deck_display(self.song(), today=TODAY)["due"], "No due date")

    def test_display_fields(self):
        m = songs.deck_display(self.song(title="April 2026 - Prince - 130 bpm Emaj 12.4",
                                         due_date=(TODAY + timedelta(days=17)).isoformat()), today=TODAY)
        self.assertEqual(m["display_title"], "April 2026 - Prince - 130 bpm Emaj")
        self.assertEqual((m["due_primary"], m["due_secondary"]), ("Due Nov 27", "17 days left"))
        self.assertEqual(m["stage_index"], 2)
        self.assertEqual(m["task"], "")
        late = songs.deck_display(self.song(due_date=(TODAY - timedelta(days=1)).isoformat(), next_task="lyrics"), today=TODAY)
        self.assertEqual((late["due_primary"], late["due_secondary"]), ("Overdue", "by 1 day"))
        self.assertEqual(late["task"], "lyrics")
        today = songs.deck_display(self.song(due_date=TODAY.isoformat()), today=TODAY)
        self.assertEqual((today["due_primary"], today["due_secondary"]), ("Due today", "Nov 10"))
        none = songs.deck_display(self.song(), today=TODAY)
        self.assertEqual((none["due_primary"], none["due_secondary"]), ("No due date", "Set one"))
        self.assertEqual(songs.display_title("Hard pill to swallow - Zenny - Mixing 12.4"), "Hard pill to swallow - Zenny - Mixing")
        self.assertEqual(songs.display_title("May 11 - Gas - 90 bpm Bbmin"), "May 11 - Gas - 90 bpm Bbmin")

    def test_next_task_strings(self):
        self.assertEqual(songs.deck_display(self.song(), today=TODAY)["next"], "Add a next task\u2026")
        self.assertEqual(songs.deck_display(self.song(next_task="verse 2 lyrics"), today=TODAY)["next"], "Next: verse 2 lyrics")


class SongTaskTests(SongTestCase):
    """Per-song task list tests, written before song_tasks implementation.

    Failure modes this class guards against:
    1. Missing database or missing song_tasks table crashes list_song_tasks or
       open_task_counts instead of returning [] / {}.
    2. Open tasks are not ordered before done tasks, empty due dates sort before
       dated tasks, ties ignore created_at, or done tasks are not ordered most
       recently done first and capped at 20.
    3. Task text is not normalized/capped at MAX_TASK_LENGTH, or empty/blank
       text does not raise ValueError("Write the task first").
    4. Invalid due_date strings do not raise ValueError("Use a YYYY-MM-DD date").
    5. update_song_task clobbers fields that were not passed, or update/delete
       succeeds on a missing task ID or a task owned by another song_key instead
       of raising ValueError("That task is no longer there").
    6. Adding, updating, completing, reopening, or deleting tasks fails to emit
       the expected song_events or leaves open_task_counts out of sync.
    7. Task writes alter the source-of-truth sessions rows.
    """

    def setUp(self):
        super().setUp()
        self.add("April 2026 - Prince - 130 bpm Emaj", 3, 4)
        self.add("August 2026 - DANCE - 118 bpm", 4, 4)
        loaded = {s["title"]: s["key"] for s in songs.load_songs(self.db, now=NOW)}
        self.prince = loaded["April 2026 - Prince - 130 bpm Emaj"]
        self.dance = loaded["August 2026 - DANCE - 118 bpm"]

    def test_missing_db_and_missing_table_return_empty(self):
        missing = Path(self.tmp.name) / "missing.db"
        self.assertEqual(songs.list_song_tasks(missing, self.prince), [])
        self.assertEqual(songs.open_task_counts(missing), {})
        self.assertEqual(songs.list_song_tasks(self.db, self.prince), [])
        self.assertEqual(songs.open_task_counts(self.db), {})

    def test_add_normalizes_validates_and_orders_tasks(self):
        with self.assertRaisesRegex(ValueError, "Write the task first"):
            songs.add_song_task(self.db, self.prince, "   \t  ", now=NOW)
        with self.assertRaisesRegex(ValueError, "Use a YYYY-MM-DD date"):
            songs.add_song_task(self.db, self.prince, "bad due", due_date="2026-02-30", now=NOW)

        long_text = "  comp   lead\tvocal " + "x" * 300
        t_nodue_1 = songs.add_song_task(self.db, self.prince, long_text, due_date="", now=NOW + 10)
        t_later = songs.add_song_task(self.db, self.prince, "bounce stems", due_date="2026-11-20", now=NOW + 20)
        t_sooner = songs.add_song_task(self.db, self.prince, "tune chorus", due_date="2026-11-12", now=NOW + 30)
        t_nodue_2 = songs.add_song_task(self.db, self.prince, "check mono", due_date="", now=NOW + 40)
        songs.add_song_task(self.db, self.dance, "other song task", due_date="2026-11-11", now=NOW + 50)

        self.assertEqual(songs.open_task_counts(self.db), {self.prince: 4, self.dance: 1})
        tasks = songs.list_song_tasks(self.db, self.prince)
        self.assertEqual([t["id"] for t in tasks], [t_sooner, t_later, t_nodue_1, t_nodue_2])
        self.assertEqual(len(tasks[2]["text"]), songs.MAX_TASK_LENGTH)
        self.assertTrue(tasks[2]["text"].startswith("comp lead vocal "))
        self.assertTrue(all(t["done"] is False and t["done_at"] is None for t in tasks))

    def test_update_complete_reopen_delete_ownership_and_events(self):
        t1 = songs.add_song_task(self.db, self.prince, "write bridge", due_date="2026-11-15", now=NOW + 1)
        t2 = songs.add_song_task(self.db, self.prince, "cut muddy lows", due_date="", now=NOW + 2)

        # Partial update: only text changes, due_date stays intact.
        songs.update_song_task(self.db, self.prince, t1, text="  write   bridge lyrics ", now=NOW + 10)
        tasks = {t["id"]: t for t in songs.list_song_tasks(self.db, self.prince)}
        self.assertEqual(tasks[t1]["text"], "write bridge lyrics")
        self.assertEqual(tasks[t1]["due_date"], "2026-11-15")

        # Partial update: only due_date changes, text stays intact.
        songs.update_song_task(self.db, self.prince, t1, due_date="2026-11-18", now=NOW + 15)
        tasks = {t["id"]: t for t in songs.list_song_tasks(self.db, self.prince)}
        self.assertEqual(tasks[t1]["text"], "write bridge lyrics")
        self.assertEqual(tasks[t1]["due_date"], "2026-11-18")

        # Complete t1 and t2 at different times; most recently done comes first among done tasks.
        songs.update_song_task(self.db, self.prince, t1, done=True, now=NOW + 20)
        songs.update_song_task(self.db, self.prince, t2, done=True, now=NOW + 30)
        self.assertEqual(songs.open_task_counts(self.db).get(self.prince, 0), 0)
        listed = songs.list_song_tasks(self.db, self.prince)
        self.assertEqual([t["id"] for t in listed], [t2, t1])
        self.assertTrue(all(t["done"] is True for t in listed))
        self.assertEqual([t["done_at"] for t in listed], [NOW + 30, NOW + 20])

        # Reopen t1: it moves back ahead of done task t2.
        songs.update_song_task(self.db, self.prince, t1, done=False, now=NOW + 40)
        self.assertEqual(songs.open_task_counts(self.db), {self.prince: 1})
        listed = songs.list_song_tasks(self.db, self.prince)
        self.assertEqual([t["id"] for t in listed], [t1, t2])
        self.assertFalse(listed[0]["done"])
        self.assertIsNone(listed[0]["done_at"])

        # Ownership & existence checks.
        with self.assertRaisesRegex(ValueError, "That task is no longer there"):
            songs.update_song_task(self.db, self.dance, t1, text="hijack", now=NOW + 50)
        with self.assertRaisesRegex(ValueError, "That task is no longer there"):
            songs.update_song_task(self.db, self.prince, 99999, text="ghost", now=NOW + 50)
        with self.assertRaisesRegex(ValueError, "That task is no longer there"):
            songs.delete_song_task(self.db, self.dance, t1, now=NOW + 50)
        with self.assertRaisesRegex(ValueError, "Write the task first"):
            songs.update_song_task(self.db, self.prince, t1, text="   ", now=NOW + 50)
        with self.assertRaisesRegex(ValueError, "Use a YYYY-MM-DD date"):
            songs.update_song_task(self.db, self.prince, t1, due_date="not-a-date", now=NOW + 50)

        # Delete t2.
        songs.delete_song_task(self.db, self.prince, t2, now=NOW + 60)
        self.assertEqual([t["id"] for t in songs.list_song_tasks(self.db, self.prince)], [t1])

        with sqlite3.connect(self.db) as conn:
            events = conn.execute(
                "SELECT kind, value FROM song_events WHERE song_key = ? ORDER BY id",
                (self.prince,),
            ).fetchall()
            session_summary = conn.execute("SELECT count(*), sum(active_seconds) FROM sessions").fetchone()
        self.assertEqual(
            events,
            [
                ("song_task_added", "write bridge"),
                ("song_task_added", "cut muddy lows"),
                ("song_task_updated", "write bridge lyrics"),
                ("song_task_updated", "write bridge lyrics"),
                ("song_task_done", "write bridge lyrics"),
                ("song_task_done", "cut muddy lows"),
                ("song_task_reopened", "write bridge lyrics"),
                ("song_task_deleted", "cut muddy lows"),
            ],
        )
        self.assertEqual(session_summary, (2, 8 * 3600))

    def test_done_tasks_capped_at_twenty_most_recent(self):
        open_id = songs.add_song_task(self.db, self.prince, "still open", now=NOW)
        done_ids = []
        for idx in range(25):
            tid = songs.add_song_task(self.db, self.prince, f"done {idx}", now=NOW + idx + 1)
            songs.update_song_task(self.db, self.prince, tid, done=True, now=NOW + 100 + idx)
            done_ids.append(tid)
        listed = songs.list_song_tasks(self.db, self.prince)
        self.assertEqual(listed[0]["id"], open_id)
        done_listed = [t["id"] for t in listed if t["done"]]
        self.assertEqual(len(done_listed), 20)
        self.assertEqual(done_listed, list(reversed(done_ids[-20:])))


class LanesTests(SongTestCase):
    def setUp(self):
        super().setUp()
        self.add("April 2026 - Prince - 130 bpm Emaj 12.4", 1, 4)
        self.add("Neighbors - Zenny - Mixing", 2, 2)
        self.add("Wonder Woman - Zenny - Master", 3, 1.5)
        self.add("August 2026 - DANCE - 118 bpm", 4, 3)
        self.add("September 2026 - Colorful - 138 bpm", 5, 2)
        loaded = {s["title"]: s["key"] for s in songs.load_songs(self.db, now=NOW)}
        self.prince = loaded["April 2026 - Prince - 130 bpm Emaj 12.4"]
        self.neighbors = loaded["Neighbors - Zenny - Mixing"]
        self.wonder = loaded["Wonder Woman - Zenny - Master"]
        self.dance = loaded["August 2026 - DANCE - 118 bpm"]
        self.colorful = loaded["September 2026 - Colorful - 138 bpm"]

    def test_idempotent_schema_creates_lanes_tables_and_unique_deck_index(self):
        with sqlite3.connect(self.db) as conn:
            songs.ensure_song_schema(conn)
            songs.ensure_song_schema(conn)
            cols = [r[1] for r in conn.execute("PRAGMA table_info(song_lanes)").fetchall()]
            settings_cols = [r[1] for r in conn.execute("PRAGMA table_info(lane_settings)").fetchall()]
            indexes = [r[1] for r in conn.execute("PRAGMA index_list(song_lanes)").fetchall()]
        self.assertEqual(cols, ["song_key", "lane", "position", "is_deck", "updated_at"])
        self.assertEqual(settings_cols, ["key", "value"])
        self.assertTrue(any("deck" in idx for idx in indexes))

        with sqlite3.connect(self.db) as conn:
            conn.execute(
                "INSERT INTO song_lanes(song_key, lane, position, is_deck, updated_at) VALUES(?, ?, 0, 1, ?)",
                (self.prince, "produce", NOW),
            )
            with self.assertRaises(sqlite3.IntegrityError):
                conn.execute(
                    "INSERT INTO song_lanes(song_key, lane, position, is_deck, updated_at) VALUES(?, ?, 0, 1, ?)",
                    (self.dance, "produce", NOW),
                )

    def test_default_model_available_limit_and_song_shape(self):
        songs.set_next_task(self.db, self.neighbors, "tame vocals", now=NOW)
        songs.set_due_date(self.db, self.neighbors, "2026-11-20", now=NOW)
        for i in range(45):
            self.add(f"Extra Song {i:02d}", 10 + i, 1)

        model = songs.lanes_model(self.db, now=NOW)
        self.assertEqual(model["now_lane"], "produce")
        self.assertEqual([(l["key"], l["label"]) for l in model["lanes"]],
                         [("produce", "Produce"), ("mix", "Mix"), ("master", "Master")])
        self.assertTrue(all(l["deck"] is None and l["queue"] == [] for l in model["lanes"]))
        self.assertEqual(len(model["available"]), 50)
        self.assertEqual(
            model["available"][0],
            {"key": self.prince, "title": "April 2026 - Prince - 130 bpm Emaj", "stage": "Production"},
        )

        songs.assign_lane(self.db, self.neighbors, "mix", now=NOW)
        songs.set_lane_deck(self.db, self.neighbors, now=NOW)
        model = songs.lanes_model(self.db, now=NOW)
        mix_lane = next(l for l in model["lanes"] if l["key"] == "mix")
        self.assertEqual(
            mix_lane["deck"],
            {
                "key": self.neighbors,
                "title": "Neighbors - Zenny - Mixing",
                "stage": "Mixing",
                "next_task": "tame vocals",
                "due_value": "2026-11-20",
                "seconds": 7200.0,
            },
        )
        self.assertNotIn(self.neighbors, [a["key"] for a in model["available"]])

    def test_assign_reassign_and_remove(self):
        songs.assign_lane(self.db, self.prince, "produce", now=NOW + 1)
        songs.assign_lane(self.db, self.dance, "produce", now=NOW + 2)
        songs.set_lane_deck(self.db, self.prince, now=NOW + 3)

        # Reassigning a deck song to another lane drops deck status and appends to target queue.
        songs.assign_lane(self.db, self.colorful, "mix", now=NOW + 4)
        songs.assign_lane(self.db, self.prince, "mix", now=NOW + 5)

        model = songs.lanes_model(self.db, now=NOW + 6)
        by_lane = {l["key"]: l for l in model["lanes"]}
        self.assertIsNone(by_lane["produce"]["deck"])
        self.assertEqual([s["key"] for s in by_lane["produce"]["queue"]], [self.dance])
        self.assertIsNone(by_lane["mix"]["deck"])
        self.assertEqual([s["key"] for s in by_lane["mix"]["queue"]], [self.colorful, self.prince])

        # Reassigning to same lane moves to end of queue; removing with None or "" restores to available.
        songs.assign_lane(self.db, self.colorful, "mix", now=NOW + 7)
        by_lane = {l["key"]: l for l in songs.lanes_model(self.db, now=NOW + 8)["lanes"]}
        self.assertEqual([s["key"] for s in by_lane["mix"]["queue"]], [self.prince, self.colorful])

        songs.assign_lane(self.db, self.prince, None, now=NOW + 9)
        songs.assign_lane(self.db, self.colorful, "", now=NOW + 10)
        model = songs.lanes_model(self.db, now=NOW + 11)
        by_lane = {l["key"]: l for l in model["lanes"]}
        self.assertEqual(by_lane["mix"]["queue"], [])
        avail_keys = [a["key"] for a in model["available"]]
        self.assertIn(self.prince, avail_keys)
        self.assertIn(self.colorful, avail_keys)

    def test_deck_promotion_and_one_deck_per_lane(self):
        with self.assertRaises(ValueError):
            songs.set_lane_deck(self.db, self.prince, now=NOW)

        songs.assign_lane(self.db, self.prince, "produce", now=NOW + 1)
        songs.assign_lane(self.db, self.dance, "produce", now=NOW + 2)
        songs.assign_lane(self.db, self.colorful, "produce", now=NOW + 3)
        songs.assign_lane(self.db, self.neighbors, "mix", now=NOW + 4)
        songs.assign_lane(self.db, self.wonder, "master", now=NOW + 5)

        songs.set_lane_deck(self.db, self.prince, now=NOW + 6)
        # Promoting colorful pushes previous deck (prince) to front of queue, ahead of dance.
        songs.set_lane_deck(self.db, self.colorful, now=NOW + 7)
        songs.set_lane_deck(self.db, self.neighbors, now=NOW + 8)
        songs.set_lane_deck(self.db, self.wonder, now=NOW + 9)

        model = songs.lanes_model(self.db, now=NOW + 10)
        by_lane = {l["key"]: l for l in model["lanes"]}
        self.assertEqual(by_lane["produce"]["deck"]["key"], self.colorful)
        self.assertEqual([s["key"] for s in by_lane["produce"]["queue"]], [self.prince, self.dance])
        self.assertEqual(by_lane["mix"]["deck"]["key"], self.neighbors)
        self.assertEqual(by_lane["master"]["deck"]["key"], self.wonder)

    def test_focus_and_legacy_on_deck_sync(self):
        songs.assign_lane(self.db, self.prince, "produce", now=NOW + 1)
        songs.assign_lane(self.db, self.neighbors, "mix", now=NOW + 2)
        songs.assign_lane(self.db, self.wonder, "master", now=NOW + 3)

        # now_lane defaults to "produce"; promoting prince syncs legacy On Deck.
        songs.set_lane_deck(self.db, self.prince, now=NOW + 4)
        self.assertEqual(songs.current_deck(songs.load_songs(self.db, now=NOW + 4))["key"], self.prince)

        # Promoting mix deck while now_lane is "produce" leaves legacy On Deck on prince.
        songs.set_lane_deck(self.db, self.neighbors, now=NOW + 5)
        self.assertEqual(songs.current_deck(songs.load_songs(self.db, now=NOW + 5))["key"], self.prince)

        # Focusing "mix" syncs legacy On Deck to neighbors.
        songs.set_now_lane(self.db, "mix", now=NOW + 6)
        self.assertEqual(songs.lanes_model(self.db, now=NOW + 6)["now_lane"], "mix")
        self.assertEqual(songs.current_deck(songs.load_songs(self.db, now=NOW + 6))["key"], self.neighbors)

        # Focusing "master" when master has no deck clears On Deck so every surface agrees it is empty.
        songs.set_now_lane(self.db, "master", now=NOW + 7)
        self.assertEqual(songs.lanes_model(self.db, now=NOW + 7)["now_lane"], "master")
        self.assertIsNone(songs.current_deck(songs.load_songs(self.db, now=NOW + 7)))

        # Focusing "produce", then removing produce's deck clears On Deck too.
        songs.set_now_lane(self.db, "produce", now=NOW + 8)
        self.assertEqual(songs.current_deck(songs.load_songs(self.db, now=NOW + 8))["key"], self.prince)
        songs.assign_lane(self.db, self.prince, None, now=NOW + 9)
        self.assertIsNone(songs.current_deck(songs.load_songs(self.db, now=NOW + 9)))

    def test_move_in_lane_reorders_queue_and_validates(self):
        songs.assign_lane(self.db, self.prince, "produce", now=NOW + 1)
        songs.assign_lane(self.db, self.dance, "produce", now=NOW + 2)
        songs.assign_lane(self.db, self.colorful, "produce", now=NOW + 3)

        songs.move_in_lane(self.db, self.prince, 1, now=NOW + 4)
        q = [s["key"] for s in songs.lanes_model(self.db, now=NOW + 4)["lanes"][0]["queue"]]
        self.assertEqual(q, [self.dance, self.prince, self.colorful])

        songs.move_in_lane(self.db, self.colorful, -1, now=NOW + 5)
        q = [s["key"] for s in songs.lanes_model(self.db, now=NOW + 5)["lanes"][0]["queue"]]
        self.assertEqual(q, [self.dance, self.colorful, self.prince])

        # Boundary moves are safe no-ops.
        songs.move_in_lane(self.db, self.dance, -1, now=NOW + 6)
        songs.move_in_lane(self.db, self.prince, 1, now=NOW + 7)
        q = [s["key"] for s in songs.lanes_model(self.db, now=NOW + 7)["lanes"][0]["queue"]]
        self.assertEqual(q, [self.dance, self.colorful, self.prince])

        with self.assertRaises(ValueError):
            songs.move_in_lane(self.db, self.dance, 0, now=NOW + 8)
        with self.assertRaises(ValueError):
            songs.move_in_lane(self.db, self.neighbors, 1, now=NOW + 8)
        songs.set_lane_deck(self.db, self.dance, now=NOW + 9)
        with self.assertRaises(ValueError):
            songs.move_in_lane(self.db, self.dance, 1, now=NOW + 10)

    def test_migration_from_legacy_on_deck_runs_once(self):
        # Mixing stage -> mix lane
        songs.put_on_deck(self.db, self.neighbors, now=NOW)
        model = songs.lanes_model(self.db, now=NOW + 1)
        self.assertEqual(model["now_lane"], "mix")
        by_lane = {l["key"]: l for l in model["lanes"]}
        self.assertEqual(by_lane["mix"]["deck"]["key"], self.neighbors)

        # Removing migrated song and calling lanes_model again does not re-migrate.
        songs.assign_lane(self.db, self.neighbors, None, now=NOW + 2)
        model2 = songs.lanes_model(self.db, now=NOW + 3)
        self.assertIsNone(model2["lanes"][1]["deck"])

    def test_migration_master_and_produce_stages(self):
        songs.put_on_deck(self.db, self.wonder, now=NOW)
        model = songs.lanes_model(self.db, now=NOW + 1)
        self.assertEqual(model["now_lane"], "master")
        self.assertEqual(model["lanes"][2]["deck"]["key"], self.wonder)

    def test_migration_skipped_if_song_lanes_already_populated(self):
        songs.put_on_deck(self.db, self.neighbors, now=NOW)
        songs.assign_lane(self.db, self.prince, "produce", now=NOW + 1)
        model = songs.lanes_model(self.db, now=NOW + 2)
        self.assertEqual(model["now_lane"], "produce")
        by_lane = {l["key"]: l for l in model["lanes"]}
        self.assertIsNone(by_lane["mix"]["deck"])
        self.assertEqual([s["key"] for s in by_lane["produce"]["queue"]], [self.prince])

    def test_released_or_missing_songs_skipped_and_unknown_lane_errors(self):
        songs.assign_lane(self.db, self.prince, "produce", now=NOW + 1)
        songs.set_lane_deck(self.db, self.prince, now=NOW + 2)
        songs.assign_lane(self.db, self.dance, "produce", now=NOW + 3)
        songs.set_stage(self.db, self.prince, "released", now=NOW + 4)

        model = songs.lanes_model(self.db, now=NOW + 5)
        produce = model["lanes"][0]
        self.assertIsNone(produce["deck"])
        self.assertEqual([s["key"] for s in produce["queue"]], [self.dance])
        self.assertNotIn(self.prince, [a["key"] for a in model["available"]])

        with self.assertRaises(ValueError):
            songs.assign_lane(self.db, self.dance, "invalid", now=NOW + 6)
        with self.assertRaises(ValueError):
            songs.set_now_lane(self.db, "invalid", now=NOW + 6)


class PlaceCardTests(SongTestCase):
    """Atomic board placement tests, written before songs.place_card.

    Failure modes this class guards against:
    1. Moving the Today (on_deck=1) card between lanes leaves now_lane stale,
       fails to promote it to the target lane deck, or drops the previous
       target deck instead of bumping it to the target lane queue.
    2. place_card(db, key, None) removes the lane row without clearing on_deck=0
       for the Today card.
    3. place_card on a non-Today card alters song_state.on_deck or now_lane.
    4. Unknown song keys or invalid lane names succeed instead of raising ValueError.
    5. Existing assign_lane behavior changes for non-place callers.
    """

    def setUp(self):
        super().setUp()
        self.add("April 2026 - Prince - 130 bpm Emaj 12.4", 1, 4)
        self.add("Neighbors - Zenny - Mixing", 2, 2)
        self.add("Wonder Woman - Zenny - Master", 3, 1.5)
        self.add("August 2026 - DANCE - 118 bpm", 4, 3)
        loaded = {s["title"]: s["key"] for s in songs.load_songs(self.db, now=NOW)}
        self.prince = loaded["April 2026 - Prince - 130 bpm Emaj 12.4"]
        self.neighbors = loaded["Neighbors - Zenny - Mixing"]
        self.wonder = loaded["Wonder Woman - Zenny - Master"]
        self.dance = loaded["August 2026 - DANCE - 118 bpm"]

    def test_place_today_card_across_lanes_syncs_now_lane_and_bumps_prev_deck(self):
        songs.assign_lane(self.db, self.prince, "produce", now=NOW + 1)
        songs.assign_lane(self.db, self.neighbors, "mix", now=NOW + 2)
        songs.assign_lane(self.db, self.wonder, "mix", now=NOW + 3)
        songs.set_lane_deck(self.db, self.neighbors, now=NOW + 4)
        songs.put_on_deck(self.db, self.prince, now=NOW + 5)

        songs.place_card(self.db, self.prince, "mix", now=NOW + 6)

        lanes = songs.lanes_model(self.db, now=NOW + 6)
        panel = songs.panel_model(songs.load_songs(self.db, now=NOW + 6), TODAY)
        by_lane = {l["key"]: l for l in lanes["lanes"]}
        self.assertEqual(lanes["now_lane"], "mix")
        self.assertEqual(panel["mode"], "set")
        self.assertEqual(panel["key"], self.prince)
        self.assertEqual(by_lane["mix"]["deck"]["key"], self.prince)
        self.assertIsNone(by_lane["produce"]["deck"])
        self.assertEqual([c["key"] for c in by_lane["mix"]["queue"]], [self.neighbors, self.wonder])

    def test_place_card_none_removes_from_lane_and_clears_on_deck(self):
        songs.assign_lane(self.db, self.prince, "produce", now=NOW + 1)
        songs.assign_lane(self.db, self.dance, "produce", now=NOW + 2)
        songs.put_on_deck(self.db, self.prince, now=NOW + 3)

        songs.place_card(self.db, self.prince, None, now=NOW + 4)

        lanes = songs.lanes_model(self.db, now=NOW + 4)
        by_lane = {l["key"]: l for l in lanes["lanes"]}
        self.assertIsNone(by_lane["produce"]["deck"])
        self.assertEqual([c["key"] for c in by_lane["produce"]["queue"]], [self.dance])
        self.assertIsNone(songs.current_deck(songs.load_songs(self.db, now=NOW + 4)))

    def test_place_non_today_card_leaves_on_deck_and_now_lane_unchanged(self):
        songs.assign_lane(self.db, self.prince, "produce", now=NOW + 1)
        songs.put_on_deck(self.db, self.prince, now=NOW + 2)
        songs.assign_lane(self.db, self.neighbors, "mix", now=NOW + 3)
        songs.set_lane_deck(self.db, self.neighbors, now=NOW + 4)

        # Moving non-Today mix deck (neighbors) to master puts it in master queue without touching Today/now_lane.
        songs.place_card(self.db, self.neighbors, "master", now=NOW + 5)
        songs.place_card(self.db, self.dance, "mix", now=NOW + 6)

        lanes = songs.lanes_model(self.db, now=NOW + 6)
        by_lane = {l["key"]: l for l in lanes["lanes"]}
        self.assertEqual(lanes["now_lane"], "produce")
        self.assertEqual(songs.current_deck(songs.load_songs(self.db, now=NOW + 6))["key"], self.prince)
        self.assertIsNone(by_lane["mix"]["deck"])
        self.assertEqual([c["key"] for c in by_lane["mix"]["queue"]], [self.dance])
        self.assertEqual([c["key"] for c in by_lane["master"]["queue"]], [self.neighbors])

    def test_place_card_validates_key_and_lane(self):
        with self.assertRaises(ValueError):
            songs.place_card(self.db, "nonexistent song key", "produce", now=NOW)
        with self.assertRaises(ValueError):
            songs.place_card(self.db, "nonexistent song key", None, now=NOW)
        with self.assertRaises(ValueError):
            songs.place_card(self.db, self.prince, "invalid", now=NOW)
        with self.assertRaises(ValueError):
            songs.place_card(self.db, "", "produce", now=NOW)


<<<<<<< Updated upstream
class ProjectsRedesignTests(SongTestCase):
    """Projects redesign backend model tests, written before implementation.

    Failure modes this class guards against:
    1. column_of / forward_step disagree with placement rules or omit Idea/Released.
    2. move_card, advance_card, set_stage, put_on_deck, or unpin leave song_lanes
       and song_state out of sync, or put_on_deck on Idea places into now_lane.
    3. placement_v1 reconcile misses newer manual stage events or overrides newer lane events.
    4. Zero-file planned projects raise IndexError on files[0], auto-link fails, or merge leaves
       orphaned planned rows / overwrites non-empty target fields.
    5. due_kind misclassifies same-now manual dates or copied legacy dates as suggested, or
       deck_display marks suggested dates overdue.
    6. release_song accepts invalid dates/links/notes, release_recap reads stale released_at,
       or stage_hours buckets fail to sum to song['seconds'].
    """

    def test_column_of_and_forward_step_contract(self):
        self.assertEqual([k for k, _ in songs.COLUMNS], ["idea", "produce", "mix", "master"])
        self.assertEqual(songs.NEW_FROM_LIVE_DAYS, 14)
        self.assertEqual(songs.column_of({"stage": "released", "lane": "mix"}), "released")
        self.assertEqual(songs.column_of({"stage": "production", "lane": "master"}), "master")
        self.assertEqual(songs.column_of({"stage": "", "lane": ""}), "idea")
        self.assertEqual(songs.column_of({"stage": "idea", "lane": ""}), "idea")
        self.assertEqual(songs.column_of({"stage": "production", "lane": ""}), "produce")
        self.assertEqual(songs.column_of({"stage": "recording", "lane": ""}), "produce")
        self.assertEqual(songs.column_of({"stage": "mixing", "lane": ""}), "mix")
        self.assertEqual(songs.column_of({"stage": "mastering", "lane": ""}), "master")

        self.assertEqual(
            songs.forward_step("idea"),
            {"column": "produce", "stage": "production", "label": "Move to Produce \u2192"},
        )
        self.assertEqual(
            songs.forward_step("produce"),
            {"column": "mix", "stage": "mixing", "label": "Move to Mix \u2192"},
        )
        self.assertEqual(
            songs.forward_step("mix"),
            {"column": "master", "stage": "mastering", "label": "Move to Master \u2192"},
        )
        self.assertEqual(
            songs.forward_step("master"),
            {"column": "released", "stage": "released", "label": "Mark released\u2026"},
        )
        self.assertIsNone(songs.forward_step("released"))

    def test_move_card_advance_card_set_stage_put_on_deck_and_unpin(self):
        self.add("Idea Sketch", 1, 0.25)
        self.add("Recording Song", 1, 3.0)
        self.add("Mix Song - Mixing", 2, 2.0)
        loaded = self.load()
        idea_k = songs.song_key("Idea Sketch")
        rec_k = songs.song_key("Recording Song")
        mix_k = songs.song_key("Mix Song - Mixing")
        self.assertEqual(loaded[idea_k]["column"], "idea")

        # Initialize lanes with now_lane = "mix" via mix_k deck
        songs.assign_lane(self.db, mix_k, "mix", now=NOW)
        songs.set_lane_deck(self.db, mix_k, now=NOW + 1)
        songs.set_now_lane(self.db, "mix", now=NOW + 2)
        self.assertEqual(songs.lanes_model(self.db, now=NOW + 2)["now_lane"], "mix")

        # A5: pinning Idea card puts it in produce + stage production (NOT now_lane="mix")
        songs.put_on_deck(self.db, idea_k, now=NOW + 3)
        after_pin = self.load(now=NOW + 4)[idea_k]
        self.assertEqual(after_pin["lane"], "produce")
        self.assertEqual(after_pin["column"], "produce")
        self.assertEqual(after_pin["stage"], "production")
        self.assertTrue(after_pin["on_deck"])
        self.assertEqual(songs.lanes_model(self.db, now=NOW + 4)["now_lane"], "produce")

        # unpin clears on_deck, demotes lane deck, writes off_deck
        songs.unpin(self.db, idea_k, now=NOW + 5)
        after_unpin = self.load(now=NOW + 6)[idea_k]
        self.assertFalse(after_unpin["on_deck"])
        self.assertFalse(after_unpin["lane_is_deck"])
        self.assertEqual(after_unpin["column"], "produce")

        # moving back to Idea removes lane row and clears on_deck
        songs.put_on_deck(self.db, idea_k, now=NOW + 7)
        res = songs.move_card(self.db, idea_k, "idea", now=NOW + 8)
        self.assertEqual(res, {"key": idea_k, "column": "idea", "stage": "idea", "lane": ""})
        after_idea = self.load(now=NOW + 9)[idea_k]
        self.assertEqual(after_idea["lane"], "")
        self.assertFalse(after_idea["on_deck"])

        # advance_card walks idea -> produce -> mix -> master, then raises at master
        self.assertEqual(songs.advance_card(self.db, idea_k, now=NOW + 10)["column"], "produce")
        self.assertEqual(songs.advance_card(self.db, idea_k, now=NOW + 11)["column"], "mix")
        self.assertEqual(songs.advance_card(self.db, idea_k, now=NOW + 12)["column"], "master")
        with self.assertRaisesRegex(ValueError, "Mark it released instead"):
            songs.advance_card(self.db, idea_k, now=NOW + 13)

        # move_card preserves "recording" when target column is "produce"
        songs.set_stage(self.db, rec_k, "recording", now=NOW + 14)
        res_rec = songs.move_card(self.db, rec_k, "produce", now=NOW + 15)
        self.assertEqual(res_rec["stage"], "recording")
        self.assertEqual(self.load(now=NOW + 16)[rec_k]["stage"], "recording")

        # set_stage syncs existing lane row to new column
        songs.set_stage(self.db, rec_k, "mixing", now=NOW + 17)
        self.assertEqual(self.load(now=NOW + 18)[rec_k]["lane"], "mix")
        self.assertEqual(self.load(now=NOW + 18)[rec_k]["column"], "mix")

        # set_stage("released") then advance raises ValueError
        songs.set_stage(self.db, rec_k, "released", now=NOW + 19)
        with self.assertRaises(ValueError):
            songs.advance_card(self.db, rec_k, now=NOW + 20)

    def test_placement_v1_reconcile_runs_once_and_respects_newer_event(self):
        self.add("Newer Stage Song", 1, 2.0)
        self.add("Newer Lane Song", 1, 2.0)
        k_stage = songs.song_key("Newer Stage Song")
        k_lane = songs.song_key("Newer Lane Song")
        with sqlite3.connect(self.db) as conn:
            songs.ensure_song_schema(conn)
            conn.execute("INSERT INTO lane_settings(key, value) VALUES('migrated', '1')")
            conn.execute(
                "INSERT INTO song_lanes(song_key, lane, position, is_deck, updated_at) VALUES(?, 'produce', 0, 0, ?)",
                (k_stage, NOW),
            )
            conn.execute(
                "INSERT INTO song_state(song_key, stage, updated_at) VALUES(?, 'mixing', ?)",
                (k_stage, NOW + 10),
            )
            conn.execute("INSERT INTO song_events(song_key, kind, value, at) VALUES(?, 'lane_assign', 'produce', ?)", (k_stage, NOW))
            conn.execute("INSERT INTO song_events(song_key, kind, value, at) VALUES(?, 'stage', 'mixing', ?)", (k_stage, NOW + 10))

            conn.execute(
                "INSERT INTO song_lanes(song_key, lane, position, is_deck, updated_at) VALUES(?, 'produce', 1, 0, ?)",
                (k_lane, NOW + 20),
            )
            conn.execute(
                "INSERT INTO song_state(song_key, stage, updated_at) VALUES(?, 'mixing', ?)",
                (k_lane, NOW),
            )
            conn.execute("INSERT INTO song_events(song_key, kind, value, at) VALUES(?, 'stage', 'mixing', ?)", (k_lane, NOW))
            conn.execute("INSERT INTO song_events(song_key, kind, value, at) VALUES(?, 'lane_assign', 'produce', ?)", (k_lane, NOW + 20))

        model = songs.lanes_model(self.db, now=NOW + 30)
        by_lane = {l["key"]: [s["key"] for s in l["queue"]] for l in model["lanes"]}
        self.assertIn(k_stage, by_lane["mix"])
        self.assertIn(k_lane, by_lane["produce"])
        with sqlite3.connect(self.db) as conn:
            flag = conn.execute("SELECT value FROM lane_settings WHERE key='placement_v1'").fetchone()
            reconcile_events = conn.execute(
                "SELECT song_key, value FROM song_events WHERE kind='lane_reconcile'"
            ).fetchall()
        self.assertEqual(flag, ("1",))
        self.assertEqual(reconcile_events, [(k_stage, "mix")])

    def test_planned_projects_zero_files_autolink_and_merge(self):
        with sqlite3.connect(self.db) as conn:
            songs.ensure_song_schema(conn)
            conn.execute(
                "INSERT INTO planned_projects(song_key, title, created_at) VALUES(?, ?, ?)",
                ("midnight drive", "Midnight Drive", NOW - 10 * DAY),
            )
            conn.execute(
                "INSERT INTO planned_projects(song_key, title, created_at) VALUES(?, ?, ?)",
                ("sunrise", "Sunrise", NOW - 5 * DAY),
            )
            conn.execute("INSERT INTO song_state(song_key, stage, due_date, updated_at) VALUES(?, 'production', '2026-12-01', ?)",
                         ("sunrise", NOW))
            conn.execute("INSERT INTO song_names(song_key, name, updated_at) VALUES(?, 'Sunrise Custom', ?)",
                         ("sunrise", NOW))

        loaded = self.load()
        p_mid = loaded["midnight drive"]
        self.assertTrue(p_mid["planned"])
        self.assertEqual(p_mid["planned_at"], NOW - 10 * DAY)
        self.assertEqual(p_mid["files"], [])
        self.assertEqual(p_mid["seconds"], 0)
        self.assertEqual(p_mid["last_seen"], NOW - 10 * DAY)
        self.assertEqual(p_mid["open_name"], "")
        self.assertEqual(p_mid["column"], "idea")

        # Auto-link when a Live set with the exact song_key appears
        self.add("Midnight Drive 12.4", 1, 2.0)
        linked = self.load()["midnight drive"]
        self.assertFalse(linked["planned"])
        self.assertEqual(linked["planned_at"], NOW - 10 * DAY)
        self.assertEqual(len(linked["files"]), 1)

        # Merge planned source (sunrise) into Live target (midnight drive) preserves target's non-empty stage & name
        self.add("Other Set", 2, 1.0)
        other_k = songs.song_key("Other Set")
        songs.merge_songs(self.db, "sunrise", other_k, now=NOW + 1)
        loaded_after = self.load(now=NOW + 2)
        self.assertNotIn("sunrise", loaded_after)
        self.assertEqual(loaded_after[other_k]["stage"], "production")
        self.assertEqual(loaded_after[other_k]["due_date"], "2026-12-01")
        self.assertEqual(loaded_after[other_k]["custom_title"], "Sunrise Custom")

        # Merge Live source into planned target resolves aliases to planned key
        with sqlite3.connect(self.db) as conn:
            conn.execute(
                "INSERT INTO planned_projects(song_key, title, created_at) VALUES(?, ?, ?)",
                ("velvet sky", "Velvet Sky", NOW - 3 * DAY),
            )
        self.add("Rough Sketch 128bpm", 1, 1.5)
        songs.merge_songs(self.db, songs.song_key("Rough Sketch 128bpm"), "velvet sky", now=NOW + 5)
        merged_target = self.load(now=NOW + 6)["velvet sky"]
        self.assertFalse(merged_target["planned"])
        self.assertEqual(merged_target["planned_at"], NOW - 3 * DAY)
        self.assertEqual([f["name"] for f in merged_target["files"]], ["Rough Sketch 128bpm"])

    def test_due_kind_and_deck_display_suggested_never_overdue(self):
        self.add("Suggested Song", 1, 2.0)
        self.add("Same Now Manual", 1, 2.0)
        self.add("Legacy Copied", 1, 2.0)
        self.legacy(metadata=[("Legacy Copied", "", "2026-11-20")])
        s_k = songs.song_key("Suggested Song")
        m_k = songs.song_key("Same Now Manual")
        l_k = songs.song_key("Legacy Copied")

        # Legacy auto-suggested pattern: on_deck + due_date with same `at`
        with sqlite3.connect(self.db) as conn:
            songs.ensure_song_schema(conn)
            for key, due, pred_kind in (
                (s_k, "2026-11-01", "on_deck"),
                (l_k, "2026-11-20", "on_deck"),
            ):
                songs._upsert(conn, key, NOW, on_deck=0, due_date=due)
                songs._event(conn, key, pred_kind, "", NOW)
                songs._event(conn, key, "due_date", due, NOW)
            # test_songs:192 pattern: legacy auto-date at NOW, then manual set_due_date at same NOW
            songs._upsert(conn, m_k, NOW + 10, on_deck=1, due_date="2026-11-18")
            songs._event(conn, m_k, "on_deck", "production", NOW + 10)
            songs._event(conn, m_k, "due_date", "2026-11-18", NOW + 10)

        songs.set_due_date(self.db, m_k, "2026-11-25", now=NOW + 10)

        loaded = self.load(now=NOW + 20)
        self.assertEqual(loaded[s_k]["due_kind"], "suggested")
        self.assertEqual(loaded[m_k]["due_kind"], "set")
        self.assertEqual(loaded[l_k]["due_kind"], "set")

        # deck_display never marks suggested dates overdue even when in the past
        disp = songs.deck_display(loaded[s_k], today=TODAY)
        self.assertFalse(disp["overdue"])
        self.assertEqual(disp["due"], "Suggested: Nov 1")
        self.assertEqual(disp["due_primary"], "Suggested")
        self.assertEqual(disp["due_secondary"], "Nov 1")

    def test_release_song_validation_recap_and_stage_hours(self):
        # Single-file song with no stage events -> 100% untracked
        self.add("Single File", 5, 2.0)
        sf_k = songs.song_key("Single File")
        sf_song = self.load()[sf_k]
        hours_sf = songs.stage_hours(self.db, sf_song)
        self.assertEqual(hours_sf["untracked"], 7200.0)
        self.assertEqual(hours_sf["total"], 7200.0)
        self.assertAlmostEqual(sum(v for k, v in hours_sf.items() if k != "total"), sf_song["seconds"], places=6)

        # Multi-stage song with stage events + mixing/mastering files + post-release session
        self.add("Album Track", 20, 1.0)  # before stage events -> untracked (3600)
        t_k = songs.song_key("Album Track")
        songs.move_card(self.db, t_k, "idea", now=ts(TODAY - timedelta(days=15)))
        self.add("Album Track", 14, 1.5)  # idea (5400)
        songs.move_card(self.db, t_k, "produce", now=ts(TODAY - timedelta(days=10)))
        self.add("Album Track", 9, 2.5)   # produce (9000)
        self.add("Album Track - Mixing", 6, 3.0)  # file_stage mixing -> mix (10800)
        self.add("Album Track - Master", 4, 1.0)  # file_stage mastering -> master (3600)

        # Validation failures
        with self.assertRaises(ValueError):
            songs.release_song(self.db, t_k, (TODAY + timedelta(days=400)).isoformat(), now=NOW)
        with self.assertRaises(ValueError):
            songs.release_song(self.db, t_k, TODAY.isoformat(), note="x" * 501, now=NOW)
        with self.assertRaises(ValueError):
            songs.release_song(self.db, t_k, TODAY.isoformat(), link="ftp://bad", now=NOW)

        # Before release, recap is None
        self.assertIsNone(songs.release_recap(self.db, self.load()[t_k], now=NOW))

        rel_date = TODAY.isoformat()
        songs.release_song(self.db, t_k, rel_date, note="Out now", link="https://example.com/track", now=ts(TODAY - timedelta(days=2)))
        self.add("Album Track", 1, 0.5)  # post-release session -> released (1800)

        rel_song = self.load(now=NOW)[t_k]
        hours = songs.stage_hours(self.db, rel_song)
        self.assertEqual(hours["untracked"], 3600.0)
        self.assertEqual(hours["idea"], 5400.0)
        self.assertEqual(hours["produce"], 9000.0)
        self.assertEqual(hours["mix"], 10800.0)
        self.assertEqual(hours["master"], 3600.0)
        self.assertEqual(hours["released"], 1800.0)
        self.assertEqual(hours["total"], rel_song["seconds"])
        self.assertAlmostEqual(sum(v for k, v in hours.items() if k != "total"), rel_song["seconds"], places=6)

        recap = songs.release_recap(self.db, rel_song, now=NOW)
        self.assertIsNotNone(recap)
        self.assertEqual(recap["release_date"], rel_date)
        self.assertEqual(recap["note"], "Out now")
        self.assertEqual(recap["link"], "https://example.com/track")
        self.assertEqual(recap["total_seconds"], rel_song["seconds"])
        self.assertEqual(recap["session_count"], 6)
        self.assertEqual(recap["live_set_count"], 3)
        self.assertEqual(recap["first_date"], (TODAY - timedelta(days=20)).isoformat())
        self.assertEqual(recap["days_to_release"], 20)
        self.assertEqual(recap["stage_hours"], hours)

        # Un-releasing returns recap=None even though a historical release event exists
        songs.move_card(self.db, t_k, "master", now=NOW + 1)
        self.assertIsNone(songs.release_recap(self.db, self.load(now=NOW + 2)[t_k], now=NOW + 2))


=======
>>>>>>> Stashed changes
if __name__ == "__main__":
    unittest.main()
