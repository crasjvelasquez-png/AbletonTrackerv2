const {webkit} = require('playwright');
const assert = require('node:assert/strict');
const [url, day, out] = process.argv.slice(2);

(async () => {
  const browser = await webkit.launch();
  try {
    const page = await browser.newPage({viewport:{width:980,height:820}});
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    page.setDefaultTimeout(5000);
    await page.goto(url + '/#dashboard');
    await page.evaluate(() => setActiveView('settings'));
    await page.click('#settingsTabProjects');
    await page.click('[data-category-edit="custom-demo"]');
    await page.fill('.category-editor:not([hidden]) [name=label]', 'Renamed');
    await page.click('.category-editor:not([hidden]) [type=submit]');
    await page.locator('.category-library-name',{hasText:'Renamed'}).waitFor();
    assert.equal(await page.locator('.category-editor:visible').count(), 0);
    await page.click('#settingsTabAdvanced');
    await page.click('[data-action="clear-notes"]');
    const [response] = await Promise.all([
      page.waitForResponse(r => r.url() === url+'/api/clear-notes'),
      page.click('#modalConfirm')
    ]);
    assert.equal((await response.json()).updated, 1);
    await page.evaluate(() => setActiveView('dashboard'));
    await page.waitForSelector('.activity-total');
    assert.equal(await page.innerText('.activity-total'), '4m');
    await page.selectOption('#range', {label:'Custom'});
    await page.fill('#fromDay', day);
    await page.fill('#toDay', day);
    assert.equal(await page.innerText('.activity-total'), '3m');
    await page.click('#historyView summary');
    await page.focus('#historySearch');
    // Add another session to the temporary database while Activity is open.
    const {execFileSync} = require('node:child_process');
    execFileSync('sqlite3', [out+'/sessions.db', `
      INSERT INTO sessions(project_name,start_time,last_seen_time,end_time,active_seconds)
      SELECT project_name,end_time,end_time+120,end_time+120,120 FROM sessions LIMIT 1`]);
    await page.evaluate(() => load({background:true}));
    await page.waitForFunction(() => document.querySelector('.activity-total')?.textContent==='5m');
    assert.equal(await page.inputValue('#fromDay'), day);
    assert.equal(await page.inputValue('#toDay'), day);
    assert.equal(await page.locator('.time-project[open]').count(), 1);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'historySearch');
    await page.click('#yearActivity summary');
    const cell = page.locator('.year-cell').first();
    const color = () => cell.evaluate(el => getComputedStyle(el).backgroundColor);
    const before = await color();
    await page.click('#themeToggle');
    assert.notEqual(await color(), before);
    await page.locator('#yearActivity').screenshot({path:out+'/year.png'});
    await page.click('#hourlyActivity');
    const offsets = await page.evaluate(() => {
      const rows = document.querySelectorAll('.heatmap-grid-row');
      return [...document.querySelectorAll('.heatmap-yaxis-label')].map((el,i) =>
        el.getBoundingClientRect().top - rows[i].getBoundingClientRect().top);
    });
    assert.equal(offsets.length, 24);
    assert(offsets.every(n => Math.abs(n)<1));
    await page.locator('#activityDialog').screenshot({path:out+'/hours.png'});
    await page.click('#activityClose');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
})();
