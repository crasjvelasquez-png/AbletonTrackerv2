"""Render the four screens with isolated sample data. Requires local Playwright WebKit."""
from pathlib import Path
import os, sys, tempfile, threading, subprocess
from http.server import ThreadingHTTPServer
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import dashboard, tracker

out = Path(tempfile.mkdtemp(prefix="tracker-design-"))
print(out, flush=True)
dashboard.DB_PATH = tracker.DB_PATH = out / "sessions.db"
tracker.setup_db()
with dashboard.db_connection() as conn:
    dashboard.run_schema_migrations(conn)
for package in (Path.home()/".npm/_npx").glob("*/node_modules/playwright/package.json"):
    os.environ.setdefault("NODE_PATH", str(package.parents[1]))
with ThreadingHTTPServer(("127.0.0.1", 0), dashboard.Handler) as server:
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        subprocess.run(["node","-e",r"""
const {webkit}=require('playwright');
const [url,out]=process.argv.slice(1);
(async()=>{
 const browser=await webkit.launch();
 try {
 const page=await browser.newPage({colorScheme:'dark',viewport:{width:1240,height:842}});
 page.setDefaultTimeout(5000);
 const errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 page.on('console',m=>{if(m.type()==='error') errors.push(m.text())});
 const stages=['idea','production','recording','mixing','mastering'];
 const projects=['Night Drive','Soft Focus','Eastside Lover','After Hours'].map((title,i)=>{
   const stage=stages[[3,4,1,2][i]], seconds=[252,188,144,66][i]*60;
   return {key:'demo'+(i+3),title,seconds,kind:'Song',shelf:'Active',stage,stage_label:stage[0].toUpperCase()+stage.slice(1),
    allowed_stages:stages,release_info:{},files:[{name:title+' v3',seconds}],notes:'Keep the chorus wide. Let the bass breathe before the second verse and shorten the delay on the last word.',
    steps:[{text:['Tighten the second verse','Export final master','Layer the drums','Record harmonies'][i],date:['2027-01-01','2027-01-05','2027-01-08','2027-01-10'][i]}]};
 });
 await page.route('**/api/studio',r=>r.fulfill({json:{projects,today:'2027-01-01'}}));
 projects[0].steps.push({text:'Check the vocal balance',date:'2027-01-03'},{text:'Print an instrumental',date:'2027-01-05'});
 projects[0].due_value='2027-01-15';
 // Deterministic test noise, loaded paused. No local audio files needed.
 const wav=Buffer.alloc(44+8000*2*228);
 wav.write('RIFF'); wav.writeUInt32LE(wav.length-8,4); wav.write('WAVEfmt ',8);
 wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);
 wav.writeUInt32LE(8000,24);wav.writeUInt32LE(16000,28);wav.writeUInt16LE(2,32);
 wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(wav.length-44,40);
 for(let i=44;i<wav.length;i+=2)wav.writeInt16LE(((i*7919)%65536-32768)*(.2+.5*Math.sin(i/73000)**2),i);
 await page.route('**/api/audio?*',r=>r.fulfill({body:wav,contentType:'audio/wav'}));
 await page.route('**/api/library',r=>r.fulfill({json:{title:'Night Drive',ids:['demo'],stems:[],
   versions:[{id:'demo',name:'Night Drive v3.wav',cues:[[1,84,'Bring the vocal up here']]}],offline:[],warnings:[]}}));
 await page.route('**/api/history',r=>r.fulfill({json:[80,130,0,105,150,55,130].map((m,i)=>{
   const {key,title}=projects[i%4],start=Math.floor(Date.now()/1000)-(6-i)*86400;
   return {id:i,key,title,file:title,start,end:start+60*m,seconds:m*60};
 })}));
 await page.goto(url);
 async function snap(name){
   await page.waitForTimeout(250);
   await page.screenshot({path:out+'/'+name+'.png'});
   for(const width of [900,760,1240]){
     await page.setViewportSize({width,height:842});
     if(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1))errors.push(name+' overflow '+width);
   }
 }
 await page.waitForSelector('.records article');
 await snap('projects');
 await page.click('[data-do=gallery][data-key=list]');
 await page.waitForSelector('.studio-row');
 await page.click('[data-do=gallery][data-key=grid]');
 await page.locator('.records .name').first().click();
 await page.waitForSelector('.project-identity');

 await page.waitForSelector('#cues button[data-jump]');
 await page.evaluate(()=>document.querySelector('#mixAudio').currentTime=84);
 await snap('detail');
 await page.click('#addCue');
 await page.waitForSelector('#cueText');
 await page.click('#addCue');
 await page.click('#headerNav [data-view-target=dashboard]');
 await page.selectOption('#range','Last 7 days');
 await snap('activity');
 await page.click('#headerNav [data-view-target=settings]');
 await page.click('#settingsTabAppearance');
 await snap('settings');
 await page.click('[data-theme-option=light]');
 await snap('light');
 await page.evaluate(()=>document.documentElement.classList.add('native-sidebar'));
 await page.click('#headerNav [data-view-target=board]');
 await page.waitForSelector('#studio:visible');
 await snap('mac-layout');
 await page.click('.brand-tools');
 await page.click('#commandTrigger');
 await page.waitForSelector('#commandDialog[open]');
 if(errors.length)throw Error(errors.join('\n'));
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
""", f"http://127.0.0.1:{server.server_port}", str(out)],check=True)
    finally:
        server.shutdown()
