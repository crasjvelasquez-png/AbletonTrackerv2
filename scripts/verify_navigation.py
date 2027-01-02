"""Exercise navigation on temporary sample sessions, retaining screenshots and a test database."""
from datetime import datetime, timedelta
from http.server import ThreadingHTTPServer
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import threading
import wave

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import dashboard
import tracker


def main():
    evidence = Path(tempfile.mkdtemp(prefix="tracker-navigation-"))
    print("Verification folder", evidence, flush=True)
    dashboard.DB_PATH = tracker.DB_PATH = db = evidence / "sessions.db"
    tracker.setup_db()
    midnight = datetime.now().replace(hour=0, minute=0, second=0, microsecond=0) - timedelta(days=1)
    start = midnight.timestamp() - 60
    with sqlite3.connect(db) as conn:
        dashboard.run_schema_migrations(conn)
        for i in range(14):
            conn.execute("INSERT INTO sessions(project_name,start_time,last_seen_time,end_time,active_seconds) VALUES(?,?,?,?,?)",("Midnight mix "+str(i),start-i*86400,start-i*86400+240,start-i*86400+240,240))
    for p in dashboard.studio_model()['projects'][:12]:
        dashboard.studio_action(dict(action="shelf", key=p['key'],value="Active"))
    # Exercise the real player and local audio server without scanning personal projects.
    sample = evidence.resolve() / 'Sample Project'
    sample.mkdir()
    with wave.open(str(sample / 'Silent export.wav'), 'wb') as audio:
        audio.setparams((1, 2, 8000, 0, 'NONE', 'not compressed'))
        audio.writeframes(bytes(8000 * 2 * 45))
    dashboard.audio_records = lambda names: []
    dashboard.audio_folders = lambda names, records: ({sample: names}, set(), [])
    dashboard.DOWNLOADS = evidence
    cache = list((Path.home()/".npm/_npx").glob("*/node_modules/playwright/package.json"))
    if cache: os.environ.setdefault("NODE_PATH", str(cache[0].parents[1]))
    with ThreadingHTTPServer(("127.0.0.1",0),dashboard.Handler) as server:
        threading.Thread(target=server.serve_forever,daemon=True).start()
        subprocess.run(['node',str(Path(__file__).with_suffix('.cjs')),f'http://127.0.0.1:{server.server_port}',str(evidence)],check=True)
if __name__ == "__main__": main()
