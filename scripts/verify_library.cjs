const assert=require('node:assert/strict');
(async()=>{
 const browser=await require('playwright')[process.env.TRACKER_BROWSER||'chromium'].launch();
 try {
 const page=await browser.newPage({viewport:{width:1000,height:820}}), errors=[];
 page.setDefaultTimeout(8000);
 page.on('pageerror',e=>errors.push(e.message));
 page.on('console',m=>{if(m.type()==='error')errors.push(m.text())});
 await page.goto(process.argv[2]);

 const click=s=>page.locator(s).first().click();
 if(process.argv[3]==='offline'){
   await click('#studioList [data-do=detail]');
   await page.waitForSelector('[data-offline]');
   assert.equal(await page.locator('[data-zip],[data-mix]').count(),0);
   await click('[data-offline] summary');
   assert.match(await page.locator('[data-offline]').innerText(),/latest.wav/);
   assert.match(await page.locator('[data-offline]').innerText(),/Bring up bass/);
   await page.screenshot({path:'/tmp/tracker-offline.png'});
   assert.deepEqual(errors,[]);
   return;
 }
 await click('[data-do=gallery]');
 await page.waitForTimeout(220);
 await page.screenshot({path:'/tmp/tracker-gallery.png'});
 const dt=await page.evaluateHandle(async()=>{
   const transfer=new DataTransfer(),canvas=document.createElement('canvas');
   const png=await new Promise(resolve=>canvas.toBlob(resolve));
   transfer.items.add(new File([png],'test.png',{type:'image/png'}));
   return transfer;
 });
 await page.locator('.records [data-art]').first().dispatchEvent('drop',{dataTransfer:dt});
 await page.waitForSelector('.records .cover-art img');
 await click('.records [data-do=play]');
 await page.waitForFunction(()=>document.querySelector('#deck audio')?.currentTime>0);
 assert.match(await page.locator('#versions option').first().innerText(),/latest.wav/);
 await page.locator('#versions').selectOption({index:1});
 await page.waitForFunction(()=>document.querySelector('#deck audio').currentTime>0);
 await page.fill('#cueText','Bring up bass');
 await click('#cueSave');
 await page.getByText(/Bring up bass/).first().waitFor();
 await click('.records [data-do=detail]');
 await click('[data-zip]');
 await page.getByText(/Saved.*zip/i).first().waitFor();
 await page.waitForTimeout(220);
 await page.screenshot({path:'/tmp/tracker-library.png'});
 await click('[data-do=immersive]');
 await page.waitForSelector('dialog[open]');
 await page.fill('#focusNoteInput','Queue backing vocals');
 await click('#focusNoteForm button[type=submit]');
 await page.waitForFunction(()=>document.querySelector('#focusNoteInput').value==='');
 await page.waitForTimeout(220);
 await page.screenshot({path:'/tmp/tracker-focus.png'});
 await page.keyboard.press('Escape');
 await click('[data-do=back]');
 await click('[data-do=rewind]');
 await page.waitForSelector('dialog[open]');
 await page.waitForSelector('#rewindDownload:enabled');
 await page.waitForTimeout(220);
 await page.screenshot({path:'/tmp/tracker-rewind.png'});
 const [download]=await Promise.all([page.waitForEvent('download'),click('#rewindDownload')]);
 await download.saveAs('/tmp/tracker-month.png');
 await page.evaluate(()=>{window.pywebview={}});
 await click('#rewindDownload');
 await page.getByText('Saved in Downloads',{exact:true}).waitFor();
 await page.keyboard.press('Escape');
 await page.setViewportSize({width:480,height:800});
 await page.emulateMedia({reducedMotion:'reduce'});
 await page.evaluate(()=>document.documentElement.dataset.theme='dark');
 await page.waitForTimeout(220);
 await page.screenshot({path:'/tmp/tracker-gallery-dark.png'});
 assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 await click('.records [data-do=play]');
 await page.waitForFunction(()=>document.querySelector('#versions').selectedIndex===0);
 await page.locator('#versions').selectOption({index:1});
 await page.getByText(/Bring up bass/).first().waitFor();
 assert.deepEqual(errors,[]);
 } finally {await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
