(async()=>{
const browser=await require('playwright').chromium.launch();
try{
const p=await browser.newPage({viewport:{width:1160,height:1040}});p.setDefaultTimeout(3500);
const errors=[];p.on('pageerror',e=>errors.push(e.message));p.on('console',m=>{if(m.type()==='error')errors.push(m.text())});
await p.goto(process.argv[2]);await p.waitForSelector('#studioList');
const snap=async n=>{await p.screenshot({path:'/tmp/studio-'+n+'.png'})};
await p.waitForTimeout(450);await snap('list');
const click=a=>p.locator('#studio [data-do="'+a+'"]').first().click();
await p.locator('#studioList button',{hasText:'Orbit'}).click();await snap('detail');
const assert=require('node:assert/strict');
for(const [type,stages] of [['Mix',0],['Master',0],['Song',3],['Song + Mix',4],['Song + Master',4],['Mix + Master',2],['Song + Mix + Master',5]]){
 const saved=p.waitForResponse(r=>r.url().endsWith('/api/studio')&&r.request().method()==='GET');
 await p.selectOption('#kind',type);
 await saved;
 await p.waitForFunction(n=>document.querySelectorAll('[data-do=setStage]').length===n,stages);
}
await p.click('[data-do=setStage][data-key=mixing]');
await p.waitForSelector('[data-key=mixing][aria-current=step]');
assert.equal(await p.locator('.stage-track .lit').count(),4);
await p.waitForFunction(()=>document.querySelectorAll('#setRows .fileItem')[1].textContent.includes('Opens by default'));

await click('back');await p.locator('#studioList button',{hasText:'Analog Drums'}).click();await click('pick');
for(const name of ['Tape Hits','Modular Kicks'])await p.locator('#setPicker label',{hasText:name}).first().click();
await snap('picker');await click('linkMany');await p.waitForSelector('.fileItem:nth-of-type(3)');
await p.setViewportSize({width:390,height:844});await snap('mobile');
assert(await p.evaluate(()=>innerWidth>=document.documentElement.scrollWidth));
await click('undo');
await p.waitForFunction(()=>document.querySelectorAll('#setRows .fileItem').length===2);
await click('undo');
await p.waitForFunction(()=>document.querySelectorAll('#setRows .fileItem').length===1);
assert.deepEqual(errors,[]);
console.log('Project types, stage, multi-link, undo, mobile width and console passed');
}finally{await browser.close()}
})()
