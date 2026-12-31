"""Exercise real HTTP playback, duplicate names, stems, excluded samples, ZIP and browser UI on disposable files."""
import os, sys, sqlite3, tempfile, threading, subprocess, zipfile, wave, shutil
from pathlib import Path
from http.server import ThreadingHTTPServer
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import tracker, dashboard, projects

with tempfile.TemporaryDirectory() as temp:
    base = Path(temp)
    tracker.DB_PATH = dashboard.DB_PATH = base/'test.db'
    tracker.setup_db()
    with sqlite3.connect(tracker.DB_PATH) as conn:
        dashboard.run_schema_migrations(conn)
        conn.execute("INSERT INTO sessions(project_name,start_time,end_time,last_seen_time,active_seconds) VALUES('Aurora',unixepoch()-600,unixepoch(),unixepoch(),600)")
    key=dashboard.studio_model()['projects'][0]['key']
    dashboard.studio_action(dict(action='shelf',key=key,value='Active'))
    folder=base/'Aurora Project'
    folder.mkdir()
    (folder/'Aurora.als').touch()
    for i,name in enumerate(['old.wav','Exports/latest.wav','Aurora - May 05 2026 - Stems - 160 BPM/Bass.wav','Samples/bad.wav']):
        path=folder/name
        path.parent.mkdir(exist_ok=True)
        with wave.open(str(path),'wb') as w:
            w.setparams((1,2,16000,0,'NONE',''))
            w.writeframes(bytes(range(256))*1500)
        os.utime(path,(1700000000+i,)*2)
    projects.load_pinned_folders=lambda db:[dict(path=str(base))]
    projects._spotlight_matches=lambda *a,**k:[]
    projects._external_volume_roots=lambda:([],False)
    dashboard.DOWNLOADS=base
    cache=next((Path.home()/'.npm/_npx').glob('*/node_modules/playwright/package.json'))
    os.environ.setdefault('NODE_PATH',str(cache.parents[1]))
    server=ThreadingHTTPServer(('127.0.0.1',0),dashboard.Handler)
    threading.Thread(target=server.serve_forever,daemon=True).start()
    subprocess.run(['node',str(Path(__file__).with_suffix('.cjs')),f'http://127.0.0.1:{server.server_port}'],check=True)
    import urllib.request, json
    def library():
        request=urllib.request.Request(f'http://127.0.0.1:{server.server_port}/api/library',
            json.dumps(dict(key=key)).encode(),{'Content-Type':'application/json'})
        with urllib.request.urlopen(request) as response:
            return json.load(response)
    with sqlite3.connect(tracker.DB_PATH) as conn:
        conn.execute("INSERT INTO sessions(project_name,start_time,end_time,last_seen_time,active_seconds) VALUES('Orbit',unixepoch()-600,unixepoch(),unixepoch(),600)")
    dashboard.studio_action(dict(action='move',key=key,file='Orbit'))
    dashboard.studio_action(dict(action='kind',key=key,value='Mix'))
    other=base/'Orbit Project'
    other.mkdir()
    (other/'Orbit.als').touch()
    shutil.copyfile(folder/'old.wav',other/'old.wav')
    os.utime(other/'old.wav',(1700000002,)*2)
    data=library()
    assert len(data['versions'])==3 and len({v['folder'] for v in data['versions']})==2
    url=f"http://127.0.0.1:{server.server_port}/api/audio?id="+data['versions'][0]['id']
    with urllib.request.urlopen(urllib.request.Request(url,headers={'Range':'bytes=5-19'})) as response:
        assert response.status==206 and response.read()==(other/'old.wav').read_bytes()[5:20]
    (other/'Aurora.als').touch()
    data=library()
    assert len(data['versions'])==1 and data['warnings']==['Aurora · multiple folders']
    assert next(base.glob('*.png')).read_bytes() == Path('/tmp/tracker-month.png').read_bytes()
    # Simulate two set folders going offline, metadata only and a new export.
    (other/'Aurora.als').unlink()
    dashboard.sync_library()
    dashboard.backup_library()
    assert not (base/'offline').exists()
    backups=list((base/'backups').glob('*.db'))
    assert len(backups)==1
    with sqlite3.connect(backups[0]) as snapshot:
        assert snapshot.execute('PRAGMA integrity_check').fetchone()==('ok',)
        assert snapshot.execute('SELECT count(*) FROM sessions').fetchone()==(2,)
    latest=next(v for v in library()['versions'] if 'latest.wav' in v['name'])
    assert not library()['offline']
    folder.rename(base/'unplugged')
    other.rename(base/'unplugged2')
    projects.load_pinned_folders=lambda db:[]
    dashboard.sync_library()
    dashboard.backup_library()
    server.audio_files.clear()
    offline=library()
    assert not offline['versions'] and not offline['ids'] and not offline['stems']
    assert len(offline['offline'])==4
    assert any('latest.wav' in v['name'] for v in offline['offline'])
    assert not list((base/'backups').rglob('*.wav'))
    subprocess.run(['node',str(Path(__file__).with_suffix('.cjs')),f'http://127.0.0.1:{server.server_port}','offline'],check=True)
    (base/'unplugged').rename(folder)
    projects.load_pinned_folders=lambda db:[dict(path=str(folder))]
    new=folder/'Exports/revised.wav'
    shutil.copyfile(folder/'old.wav',new)
    os.utime(new,(1750000000,)*2)
    dashboard.sync_library()
    dashboard.backup_library()
    assert 'revised.wav' in library()['versions'][0]['name']
    assert not (base/'offline').exists()
    projects.load_pinned_folders=lambda db:[]
    folder.rename(base/'unplugged')
    assert any('revised.wav' in v['name'] for v in library()['offline'])
    assert len(list((base/'backups').glob('*.db')))==1
    server.shutdown()
    with zipfile.ZipFile(next(base.glob('*.zip'))) as z:
        assert sorted(Path(n).name for n in z.namelist())==['Bass.wav','latest.wav','old.wav']
        assert z.testzip() is None
    print('Library verified. Screenshot in /tmp/tracker-library.png')
