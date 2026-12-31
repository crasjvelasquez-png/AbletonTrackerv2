"""Run against a disposable backup. Check migration loss, regrouping, stale
tasks, notification leaks, duplicate opens, theme overflow and Activity edits."""
import json
import os
from datetime import datetime, timedelta
from types import SimpleNamespace
from unittest.mock import patch
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import threading
from http.server import ThreadingHTTPServer

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import dashboard
import tracker
import songs
import notifications
import projects

# Use an existing Playwright installation only.
cache = list((Path.home()/'.npm/_npx').glob('*/node_modules/playwright/package.json'))
if cache:
    os.environ.setdefault('NODE_PATH',str(cache[0].parents[1]))

with tempfile.TemporaryDirectory() as tmp:
    db = Path(tmp) / 'sessions.db'
    with sqlite3.connect(dashboard.DB_PATH.as_uri()+'?mode=ro', uri=True) as src, sqlite3.connect(db) as c:
        src.backup(c)
        dashboard.DB_PATH = tracker.DB_PATH = db
        def snapshot():
            return {t: c.execute('SELECT * FROM '+t).fetchall() for t in
                    ('sessions','project_tasks','project_metadata','project_aliases','song_tasks','song_events','project_plan')}
        before = snapshot()
        for _ in range(2):
            dashboard.run_schema_migrations(c)
        assert before == snapshot()
        c.commit()
        groups = songs.load_songs(db)
        print('Multi-file hours',sum(s['seconds'] for s in groups if len(s['files'])>1)/3600)
        server = ThreadingHTTPServer(('127.0.0.1',0),dashboard.Handler)
        threading.Thread(target=server.serve_forever,daemon=True).start()
        subprocess.run(['node',str(Path(__file__).with_suffix('.cjs')),f'http://127.0.0.1:{server.server_port}',str(len(before['sessions']))],check=True)
        server.shutdown()
        after = snapshot()
        for table in ('sessions','project_aliases','project_metadata','project_tasks'):
            assert before[table] == after[table], table
        model = dashboard.studio_model()
        project = next(p for p in model['projects'] if p['title']=='Verification only')
        key = project['key']
        assert project['shelf']=='Waiting' and project['kind']=='Mix'
        assert [t['text'] for t in project['steps']]==['Second step']
        now = datetime.now().replace(hour=11,minute=0)
        dashboard.studio_action(dict(action='remind',key=key,text='Second step',value=now.date().isoformat()))
        state = Path(tmp)/'state.json'
        coordinator = notifications.NotificationCoordinator(db,state)
        sent, opened = [], []
        def check(at, active=False):
            coordinator.check(now=at, today_seconds=100, deliver=sent.append, open_project=opened.append,
                              tracker_status=SimpleNamespace(state=tracker.STATE_TRACKING if active else 'idle'))
        check(now,True)
        assert not sent
        check(now)
        assert sent[-1].category=='project'
        coordinator = notifications.NotificationCoordinator(db,state)
        check(now)
        assert len(sent)==1
        def respond(action):
            coordinator.actions_path.write_text(json.dumps(dict(action=action,day=sent[-1].day,at=now.timestamp())))
            check(now)
        respond('project-open')
        assert opened==[key]
        respond('project-snooze')
        check(now+timedelta(minutes=59))
        assert len(sent)==1
        check(now+timedelta(hours=1))
        assert len(sent)==2
        group=next(p for p in model['projects'] if p['files'])
        name=group['files'][0]['name']
        candidates=[dict(name=name,path=str(Path(tmp)/folder/(name+'.als'))) for folder in ('one','two')]
        with patch.object(projects,'_spotlight_matches',return_value=candidates), patch.object(
                projects,'load_pinned_folders',return_value=[]), patch.object(projects,'_external_volume_roots',return_value=([],False)), patch.object(
                dashboard,'find_ableton_app',return_value='mock'), patch.object(dashboard,'open_project') as launch:
            request=dict(action='open',key=group['key'],file=name)
            choices=dashboard.studio_action(request)['paths']
            launch.assert_not_called()
            dashboard.studio_action(dict(request,path=choices[1]))
            launch.assert_called_once_with(choices[1],'mock')
        artifact = dict(sessions=len(before['sessions']),names=len({r[1] for r in before['sessions']}),
                        seconds=sum(r[4] or 0 for r in before['sessions']),unchanged=True,
                        simulated=['native reminders','snooze','open project','duplicate set launch'])
        Path('/tmp/tracker-workspace.json').write_text(json.dumps(artifact,indent=2))
        print(artifact)
