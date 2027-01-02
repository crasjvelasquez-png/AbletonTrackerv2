const engine = require('playwright')[process.env.TRACKER_BROWSER||'chromium'], assert = require('node:assert/strict');
(async()=>{
 const browser = await engine.launch(), page = await browser.newPage(), errors=[];
 try {
 page.setDefaultTimeout(12000);
 page.on('pageerror',e=>errors.push(e.message));
 page.on('console',m=>{if(m.type()==='error')errors.push(m.text())});
 await page.goto(process.argv[2]);
 await page.waitForSelector('#studioList.records');
 assert.equal(await page.getAttribute('html','data-theme'),'dark');
 await page.click('[data-do=gallery][data-key=list]');
 await page.waitForSelector('#studio .studio-row');
 const read=async path=>(await page.request.get(process.argv[2]+path)).json();
 const history=await read('/api/history');
 assert.equal(history.length,+process.argv[3]);
 const change=async data=>{
   const r=await page.request.post(process.argv[2]+'/api/studio',{data});
   const body=await r.json();assert.ok(r.ok(),JSON.stringify(body));return body;
 };
 const model=await read('/api/studio'), [a,b]=model.projects.filter(p=>p.files.length>1);
 const file=a.files[0].name;
 await change({action:'move',key:b.key,file});
 assert.ok((await read('/api/studio')).projects.find(p=>p.key===b.key).files.some(f=>f.name===file));
 await change({action:'undo'});
 await change({action:'split',key:a.key,file});
 await change({action:'undo'});
 assert.deepEqual(await read('/api/history'),history);
 for(const [theme,width] of [['light',1100],['dark',760]]){
   await page.setViewportSize({width,height:850});
   await page.evaluate(t=>document.documentElement.dataset.theme=t,theme);
   for(const view of ['board','dashboard']){
     await page.evaluate(v=>setActiveView(v),view);
     await page.waitForSelector(view==='board'?'#studio .studio-row':'#historyView details');
     if(view==='dashboard'){
       assert.equal(await page.locator('#appDashboard .row-note,#appDashboard .row-del,#appDashboard [data-open-project]').count(),0);
       await page.locator('#historyView summary').first().click();
     }
     assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
     await page.screenshot({path:'/tmp/tracker-'+view+'-'+theme+'.png'});
   }
 }
 await page.locator('#historySearch').fill('nonexistent-session-for-check');
 assert.equal(await page.locator('#historyView details').count(),0);
 await page.locator('#historySearch').clear();
 await page.locator('#range').selectOption({label:'Custom'});
 await page.locator('#fromDay').fill('2099-01-01');
 assert.equal(await page.locator('#historyView details').count(),0);
 await page.evaluate(()=>setActiveView('board'));
 const click=action=>page.locator('#studio [data-do="'+action+'"]').first().click();
 await click('create');
 await page.fill('#newText','Verification only');
 await click('createNow');
 await click('editStep');
 await page.waitForSelector('#stepText');
 await page.selectOption('#shelf','Waiting');
 await page.waitForFunction(()=>document.querySelector('label[for=stepDate]').textContent==='Follow up');
 await page.selectOption('#kind','Mix');
 await page.fill('#stepText','First step');
 await click('quick');
 await page.check('#notify');
 await click('save');
 await page.waitForSelector('#studio [data-do="add"]');
 await click('add');
 await page.fill('#newText','Second step');
 await click('addNow');
 await page.getByText('Second step',{exact:false}).first().waitFor();
 await page.screenshot({path:'/tmp/tracker-reminder-dark.png'});
 await click('complete');
 await page.waitForFunction(()=>document.querySelector('.step-row [data-do=editStep]')?.textContent==='Second step');
 await page.reload();
 await page.waitForSelector('#projectQuery');
 await page.fill('#projectQuery','Verification only');
 await page.locator('#studioList [data-do=detail]').first().click();
 await page.waitForFunction(()=>document.querySelector('.step-row [data-do=editStep]')?.textContent==='Second step');
 assert.equal(await page.inputValue('#kind'),'Mix');
 assert.equal(await page.locator('#stepText').isVisible(),false);
 await click('editStep');
 assert.equal(await page.inputValue('#stepText'),'Second step');
 await click('closeEditor');
 await click('back');
 await page.click('.more-tools summary');
 await click('board');
 await page.waitForSelector('#compactProjects');
 await page.click('#compactProjects');
 await page.waitForSelector('#studioList');
 const fresh=model.projects.find(p=>p.shelf==='New from Live');
 if(fresh){
   await change({action:'shelf',key:fresh.key,value:'Potential'});
   const getFresh=async()=> (await read('/api/studio')).projects.find(p=>p.key===fresh.key);
   assert.equal((await getFresh()).shelf,'Potential');
   await change({action:'focus',key:fresh.key});
   assert.equal((await getFresh()).stage,fresh.stage);
   await change({action:'shelf',key:fresh.key,value:'Hidden'});
   assert.equal((await getFresh()).shelf,'Hidden');
   assert.deepEqual(await read('/api/history'),history);
 }
 assert.deepEqual(errors,[]);
 console.log(JSON.stringify({sessions:history.length,errors,checks:'migration, move, split, undo, Activity, light/dark'}));
 } finally {await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
