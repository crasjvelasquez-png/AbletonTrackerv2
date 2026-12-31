"""Check stage selection, incorrect grouping, undo and overflow on disposable data."""
import os, sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
cache = list((Path.home()/'.npm/_npx').glob('*/node_modules/playwright/package.json'))
if cache:
    os.environ.setdefault('NODE_PATH',str(cache[0].parents[1]))
import dashboard as d, tracker as t, sqlite3,tempfile,time,threading,subprocess
from pathlib import Path
from http.server import ThreadingHTTPServer
with tempfile.TemporaryDirectory() as td:
 d.DB_PATH=t.DB_PATH=Path(td)/'test.db'
 t.setup_db()
 with sqlite3.connect(d.DB_PATH) as c:
  d.run_schema_migrations(c)
  for i,n in enumerate(['Orbit','Orbit - Mix','Orbit - Master','Analog Drums','Mirage','Eclipse','Tape Hits','Modular Kicks']):
   now=time.time()-i*8000-7200
   c.execute('insert into sessions(project_name,start_time,last_seen_time,end_time,active_seconds) values(?,?,?,?,?)',(n,now-4200,now,now,4200))
 for key,kind,step in [('orbit','Song + Mix + Master','Check the final bounce on headphones'),('analog drums','Sample pack','Export the last eight kicks'),('mirage','Mix','Tame the vocal peaks'),('eclipse','Song','Finish the second verse')]:
  k=next(p['key'] for p in d.studio_model()['projects'] if p['title'].lower()==key)
  for a in [dict(action='kind',value=kind),dict(action='shelf',value='Active'),dict(action='add',text=step,date=d.studio_model()['today'] if key=='orbit' else '')]:
   d.studio_action(dict(a,key=k))
 server=ThreadingHTTPServer(('127.0.0.1',0),d.Handler)
 threading.Thread(target=server.serve_forever,daemon=True).start()
 subprocess.run(['node',str(Path(__file__).with_suffix('.cjs')),f'http://127.0.0.1:{server.server_port}'],check=True)
