"""Replay midnight, refresh, calendar, hold and settings actions on synthetic data only."""
from datetime import datetime, timedelta
from http.server import ThreadingHTTPServer
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import threading

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import dashboard
import tracker


def main():
    evidence = Path(tempfile.mkdtemp(prefix="tracker-activity-"))
    print("Verification folder", evidence, flush=True)
    dashboard.DB_PATH = tracker.DB_PATH = db = evidence / "sessions.db"
    tracker.setup_db()
    midnight = datetime.now().replace(hour=0, minute=0, second=0, microsecond=0) - timedelta(days=1)
    start = midnight.timestamp() - 60
    with sqlite3.connect(db) as conn:
        dashboard.run_schema_migrations(conn)
        conn.execute("""INSERT INTO sessions(project_name,start_time,last_seen_time,end_time,active_seconds,notes)
                        VALUES(?,?,?,?,?,?)""", ("Midnight mix", start, start+240, start+240, 240, "demo"))
    dashboard.create_category("Demo", "#123456")
    key = dashboard.studio_model()["projects"][0]["key"]
    dashboard.studio_action(dict(action="shelf", key=key, value="Waiting"))
    for days, expected in [(1, "Waiting"), (0, "Active"), (-1, "Active")]:
        date = datetime.now().date() + timedelta(days=days)
        dashboard.studio_action(dict(action="followup", key=key, date=date.isoformat()))
        assert dashboard.studio_model()["projects"][0]["shelf"] == expected

    cache = list((Path.home()/".npm/_npx").glob("*/node_modules/playwright/package.json"))
    if cache:
        os.environ.setdefault("NODE_PATH", str(cache[0].parents[1]))
    with ThreadingHTTPServer(("127.0.0.1", 0), dashboard.Handler) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            subprocess.run(["node", str(Path(__file__).with_suffix(".cjs")),
                            f"http://127.0.0.1:{server.server_port}", midnight.date().isoformat(),
                            str(evidence)], check=True)
        finally:
            server.shutdown()
    with sqlite3.connect(db) as conn:
        assert conn.execute("SELECT notes,active_seconds FROM sessions WHERE id=1").fetchall() == [("", 240)]
    print("Activity and settings checks passed")


if __name__ == "__main__":
    main()
