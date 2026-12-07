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

    def test_put_on_deck_sets_proposed_due_date_once(self):
        k = self.keys()
        due = songs.put_on_deck(self.db, k["April 2026 - Prince - 130 bpm Emaj"], now=NOW)
        self.assertGreaterEqual(date.fromisoformat(due), TODAY + timedelta(days=3))
        songs.set_due_date(self.db, k["April 2026 - Prince - 130 bpm Emaj"], (TODAY + timedelta(days=30)).isoformat(), now=NOW)
        songs.put_on_deck(self.db, k["April 2026 - Prince - 130 bpm Emaj"], now=NOW + 60)
        self.assertEqual(self.by_title("April 2026 - Prince - 130 bpm Emaj")["due_date"], (TODAY + timedelta(days=30)).isoformat())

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
        self.assertEqual(kinds, ["on_deck", "due_date", "next_task", "task_done"])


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


if __name__ == "__main__":
    unittest.main()
