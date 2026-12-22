#!/usr/bin/env node
/*
 * End-to-end Planner UI check: headless Chrome driven over the DevTools protocol (Node 24, no npm deps).
 *
 * Failure modes this run is written to catch (listed before the planner UI code existed):
 *  - Choosing Released and pressing Cancel still changes the stage (UI or server); Confirm does not
 *    release the song or leave it outside Settled; the confirm dialog stays open after either button.
 *  - Contact Delete skips the confirm, Cancel still deletes, or Confirm leaves the contact in the list,
 *    on a song's People, or leaves "Waiting on <name>" on a project that was waiting on them.
 *  - Native window mode (html.native-sidebar, 52px top bar): the left list scrolls away with the page,
 *    or sits under the top bar / header after scrolling a long project.
 *  - The Planner tab opens on something other than Agenda, never leaves the skeleton, or shows an
 *    empty-state while seeded to-dos exist.
 *  - Quick-adding a general to-do does not appear in the agenda, loses its text on error, or the
 *    Enter key does nothing.
 *  - Quick moves on list rows (written before the row buttons existed): the buttons show without hover
 *    or focus, or on a released song; Put on hold / Resume / Move to Settled / Move to Active lands in
 *    the wrong list or is not saved on the server; clicking a move also opens the song; Undo does not
 *    put the song back where it was (including a hold's reason and back-on date); On hold and Settled
 *    stop being pinned at the bottom of the list.
 *  - Project rows are missing, grouped wrongly (held rows outside "On hold", archived rows outside
 *    the collapsed Settled group), or clicking / keyboard Enter does not open the detail pane.
 *  - Star, hold (reason + back-on date + waiting-on), resume, to-do add / check, inline new contact
 *    + link, and notes (save on blur) look saved but are not persisted after a full reload.
 *  - A checked to-do stays in the open list, or is not reachable under "Done".
 *  - The stage track lets a click change a stage below the detected one, marks the wrong segments done /
 *    current, loses arrow-key movement among enabled stages, or does not persist a click; releasing
 *    (from the ... menu) skips the confirm dialog, and clicking an earlier segment does not un-release.
 *  - The top pill navigation is still in the DOM, or the Cmd+K palette cannot open the Planner page.
 *  - User text is injected as HTML (an XSS title / reason renders as markup).
 *  - The Contacts view omits the new contact or its linked song; Save / Delete do not round-trip.
 *  - Narrow layout (700px) keeps two columns, hides the detail "Back" button, or Back fails to
 *    return to the list; horizontal page overflow appears at 700px or 1280px.
 *  - Dark mode keeps light colours (root background not dark) or text becomes unreadable.
 *  - prefers-reduced-motion leaves transitions running.
 *  - Three Decks open + rename (written before that code existed): a deck card or an Up next card has
 *    no "Open" button in its top corner, or its title is not a clickable control; clicking a title or
 *    Open stays on the Dashboard, opens the wrong song, or opens the Planner without its notes and
 *    to-dos; Rename is missing on the project page (including a released song), Enter does not save,
 *    Escape does not cancel, the new name is injected as HTML, is lost after a reload, or does not
 *    reach the Three Decks card; clearing the name does not bring back the Live set name.
 *  - Any uncaught exception, console.error, or failed same-origin request (zero tolerated).
 *  - Chrome is left running after the test.
 *
 * Usage: node scripts/verify_planner_ui.mjs --url http://127.0.0.1:PORT --output DIR [--allow-real]
 * --allow-real relaxes count-specific assertions so the run also works on a copy of real data
 * (server started WITHOUT --synthetic). Seeded songs and contacts must still exist.
 * Needs a server from: python3 scripts/verify_planner_dashboard.py --serve 0 --synthetic --output DIR
 * (fresh server per run; the UI test mutates its database copy).
 * Artifacts: DIR/results.json and PNG screenshots.
 */
import { spawn } from 'node:child_process';
import { mkdirSync, rmSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, parse, resolve } from 'node:path';
import { homedir } from 'node:os';

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, cur, i, all) => {
  if (cur.startsWith('--')) acc.push([cur.slice(2), all[i + 1]]);
  return acc;
}, []));
if (!args.url || !args.output) {
  console.error('usage: verify_planner_ui.mjs --url URL --output DIR');
  process.exit(2);
}
const ALLOW_REAL = 'allow-real' in args;
const BASE = args.url.replace(/#.*$/, '').replace(/\/$/, '');
const OUT = resolve(args.output);
if (OUT === homedir() || OUT === parse(OUT).root || OUT.includes('.ableton_tracker')) {
  console.error(`refusing to wipe ${OUT}: pass a dedicated scratch folder for --output`);
  process.exit(1);
}
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const KEY = 'planner charlie - zed';       // plain active seeded song: no to-dos, no hold
const HELD_KEY = 'planner bravo - zed';     // seeded hold waiting on Ana Ruiz
const checks = [];
const problems = [];
const check = (name, ok, detail = '') => {
  checks.push({ name, ok: Boolean(ok), detail: ok ? '' : String(detail) });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  (${detail})`}`);
};

let chrome = null;
let ws = null;
let nextId = 1;
const pending = new Map();
const listeners = [];

function killChrome() {
  if (chrome && !chrome.killed) {
    try { chrome.kill('SIGKILL'); } catch { /* already gone */ }
  }
}
process.on('exit', killChrome);
process.on('SIGINT', () => { killChrome(); process.exit(130); });
process.on('SIGTERM', () => { killChrome(); process.exit(143); });

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function launch() {
  const profile = join(OUT, 'chrome-profile');
  chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run',
    '--no-default-browser-check', '--disable-gpu', 'about:blank'], { stdio: 'ignore' });
  const portFile = join(profile, 'DevToolsActivePort');
  for (let i = 0; i < 200 && !existsSync(portFile); i += 1) await sleep(50);
  if (!existsSync(portFile)) throw new Error('Chrome did not publish DevToolsActivePort');
  const port = readFileSync(portFile, 'utf8').split('\n')[0];
  const tab = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json();
  ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  ws.onmessage = event => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
    } else if (msg.method) {
      listeners.forEach(fn => fn(msg));
    }
  };
}

const send = (method, params = {}) => new Promise((resolve, reject) => {
  const id = nextId++;
  pending.set(id, { resolve, reject });
  ws.send(JSON.stringify({ id, method, params }));
});

async function ev(expression) {
  const res = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (res.exceptionDetails) throw new Error(`evaluate failed: ${res.exceptionDetails.exception?.description || res.exceptionDetails.text}`);
  return res.result.value;
}

async function waitFor(expression, label, timeout = 8000) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try {
      last = await ev(expression);
      if (last) return last;
    } catch (error) { last = error.message; }
    await sleep(40);
  }
  throw new Error(`timeout waiting for: ${label} (last: ${JSON.stringify(last)})`);
}

const shot = async name => {
  await waitFor(`document.getAnimations().every(a => a.playState !== 'running' || a.effect?.getTiming().iterations === Infinity)`, 'animations settled', 3000).catch(() => {});
  const { data } = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(OUT, `${name}.png`), Buffer.from(data, 'base64'));
};

const q = sel => `document.querySelector(${JSON.stringify(sel)})`;
const click = sel => ev(`(() => { const el = ${q(sel)}; if (!el) throw new Error('missing ${sel.replace(/'/g, "\\'")}'); el.click(); return true; })()`);
const setValue = (sel, value, eventName = 'input') => ev(`(() => {
  const el = ${q(sel)}; if (!el) throw new Error('missing ${sel.replace(/'/g, "\\'")}');
  el.focus(); el.value = ${JSON.stringify(value)};
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  return true; })()`);
const exists = sel => ev(`Boolean(${q(sel)})`);
const text = sel => ev(`${q(sel)}?.textContent?.trim() ?? null`);
const press = key => send('Input.dispatchKeyEvent', { type: 'keyDown', key, code: key, windowsVirtualKeyCode: key === 'Enter' ? 13 : 0, ...(key === 'Enter' ? { text: '\r' } : {}) })
  .then(() => send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key }));
const isoIn = days => { const d = new Date(); d.setDate(d.getDate() + days); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const overflowX = () => ev('document.documentElement.scrollWidth > window.innerWidth + 1');
const row = key => `[data-pl-project="${key}"]`;
// The sidebar shows Active songs; On hold and Settled open from rows pinned at its bottom.
async function showGroup(g) {
  const cur = await ev(`document.querySelector('#plannerRoot [data-pl-drawer-back]')?.dataset.plDrawerBack || 'active'`);
  if (cur === g) return;
  if (cur !== 'active') await click('[data-pl-drawer-back]');
  if (g !== 'active') await click(`[data-pl-group="${g}"]`);
}
async function reveal(sel) {
  for (const g of ['active', 'on_hold', 'archive']) { await showGroup(g); if (await exists(sel)) return true; }
  return false;
}
const clickRow = async sel => { await reveal(sel); return click(sel); };

async function step(name, fn) {
  try {
    await fn();
  } catch (error) {
    check(name, false, error.message);
    problems.push(name);
  }
}

async function main() {
  await launch();
  const consoleErrors = [];
  listeners.push(msg => {
    if (msg.method === 'Runtime.exceptionThrown') {
      consoleErrors.push(`exception: ${msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text}`);
    } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
      consoleErrors.push(`console.error: ${msg.params.args.map(a => a.value ?? a.description).join(' ')}`);
    } else if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error' && !/favicon/.test(msg.params.entry.url || msg.params.entry.text)) {
      consoleErrors.push(`log: ${msg.params.entry.text} ${msg.params.entry.url || ''}`);
    }
  });
  await send('Runtime.enable');
  await send('Log.enable');
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false });
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });

  // 1. Open on Agenda with seeded to-dos.
  await step('planner opens on Agenda', async () => {
    await send('Page.navigate', { url: `${BASE}/#planner` });
    await waitFor(`${q('#plannerRoot [data-pl-pane="agenda"]')} && document.querySelectorAll('#plannerRoot .pl-todo').length >= 5`, 'agenda with seeded to-dos');
    check('planner opens on Agenda with seeded to-dos', true);
    check('Agenda nav row is the current selection', await ev(`${q('[data-pl-nav="agenda"]')}.getAttribute('aria-current') === 'true'`));
    check('On Deck reminder shows the deck song', (await text('.pl-deck')) ?.includes('Planner Delta'), await text('.pl-deck'));
    check('Overdue bucket is shown with seeded overdue to-do', await ev(`[...document.querySelectorAll('#plannerRoot .pl-bucket h3')].some(h => /overdue/i.test(h.textContent))`));
    check('Settled group exists and is collapsed', await ev(`(() => { const t = ${q('[data-pl-group="archive"]')}; return !!t && t.getAttribute('aria-expanded') === 'false' && !${q(row('planner echo - zed'))}; })()`));
    check('every list group head computes 12px', await ev(`(() => { const h = [...document.querySelectorAll('#plannerRoot .pl-group-head')]; return h.length >= 1 && h.every(e => getComputedStyle(e).fontSize === '12px' && getComputedStyle(e).fontWeight === '600'); })()`));
    check('group head text says Settled (not Archive)', (await text('[data-pl-group="archive"] > span:first-child')) === 'Settled', await text('[data-pl-group="archive"]'));
    check('no top pill nav (.header-nav) in the DOM', await ev(`!document.querySelector('.header-nav, .nav-tab, [data-view-tab]')`));
    check('every list group head shares one text colour', await ev(`(() => { const c = [...document.querySelectorAll('#plannerRoot .pl-group-head')].map(e => getComputedStyle(e).color); return c.length >= 1 && c.every(x => x === c[0]); })()`));
    const pin = await ev(`(() => { const l = document.querySelector('.pl-list').getBoundingClientRect(); const b = ['on_hold', 'archive'].map(g => document.querySelector('#plFoot [data-pl-group="' + g + '"]')?.getBoundingClientRect());
      return { ok: b.every(r => r && r.height > 0 && r.bottom <= window.innerHeight + 1), gap: b[1] ? l.bottom - b[1].bottom : null }; })()`);
    check('On hold and Settled rows are pinned on screen at the bottom of the list', pin.ok && pin.gap !== null && pin.gap < 24, JSON.stringify(pin));
    check('held project is not in the main list', !(await exists(`#plNav ${row(HELD_KEY)}`)));
    check('On hold row shows the held count', (await text('[data-pl-group="on_hold"] .pl-count')) === '1', await text('[data-pl-group="on_hold"] .pl-count'));
    await showGroup('on_hold');
    check('held project sits in On hold list', await ev(`!!${q(`[data-pl-list="on_hold"] ${row(HELD_KEY)}`)}`));
    check('opening On hold hides the pinned rows and the Active list, keeps Agenda', await ev(`document.getElementById('plFoot').hidden && !${q('[data-pl-list="active"]')} && !!${q('[data-pl-nav="agenda"]')}`));
    await shot('on-hold-open');
    await showGroup('active');
    check('back row returns to the Active list and the pinned rows', await ev(`!document.getElementById('plFoot').hidden && !!${q('[data-pl-list="active"]')}`));
    check('starred project is in Active group', await ev(`!!${q(`[data-pl-list="active"] ${row('planner alpha - zed')}`)}`));
    await shot('agenda-light');
  });

  // 2. Quick-add general to-do with Enter.
  await step('quick-add general to-do', async () => {
    await setValue('#plQuickText', 'UI test general to-do');
    await ev(`${q('#plQuickText')}.focus()`);
    await press('Enter');
    await waitFor(`[...document.querySelectorAll('#plannerRoot .pl-todo')].some(t => t.textContent.includes('UI test general to-do'))`, 'new general to-do');
    check('Enter on quick-add adds a general to-do to the agenda', true);
    check('quick-add input is cleared', (await ev(`${q('#plQuickText')}.value`)) === '');
  });

  // 3. Search filters, then open project by click.
  await step('search filters the list', async () => {
    await setValue('#plSearch', ALLOW_REAL ? 'planner charlie' : 'charlie');
    await waitFor(`document.querySelectorAll('#plannerRoot [data-pl-project]').length ${ALLOW_REAL ? '>= 1' : '=== 1'}`, 'search narrows to the matching rows');
    check('search narrows the project list', true);
    await ev(`${q('#plSearch')}.focus()`);
    await press('Escape');
    await waitFor(`document.querySelectorAll('#plannerRoot [data-pl-project]').length >= 4`, 'Escape clears search');
    check('Escape clears the search', true);
  });

  await step('open project', async () => {
    await clickRow(row(KEY));
    await waitFor(`${q('[data-pl-pane="project"]')} && ${q('#plTitle')}?.textContent.includes('Planner Charlie')`, 'project pane');
    check('clicking a project row opens its detail pane', true);
  });

  // 4. Stage track: segments, locking, arrow keys, persistence, XSS-safe title rendering.
  const stageState = () => ev(`[...document.querySelectorAll('[data-pl-pane="project"] [data-pl="stage"]')].map(b => ({
    stage: b.dataset.stage, done: b.classList.contains('is-done'), current: b.getAttribute('aria-current') === 'step',
    locked: b.getAttribute('aria-disabled') === 'true', disabled: b.disabled }))`);
  const apiProject = key => ev(`fetch('/api/planner?key=' + encodeURIComponent(${JSON.stringify(key)})).then(r => r.json()).then(d => d.project)`);
  await step('stage track', async () => {
    const segs = await stageState();
    const inferred = (await apiProject(KEY)).inferred_stage;
    const order = ['idea', 'production', 'recording', 'mixing', 'mastering'];
    const lockedExpected = order.slice(0, order.indexOf(inferred));
    check('stage track has five buttons idea..mastering in order', JSON.stringify(segs.map(x => x.stage)) === JSON.stringify(order), JSON.stringify(segs));
    check('stage track is an ordered list labelled Stage', await ev(`document.querySelector('[data-pl-pane="project"] ol.deck-stages')?.getAttribute('aria-label') === 'Stage' && !document.querySelector('#plStage')`));
    check('locked stages (below detected) use aria-disabled, stay focusable, and match the detected stage',
      JSON.stringify(segs.filter(x => x.locked).map(x => x.stage)) === JSON.stringify(lockedExpected) && segs.every(x => !x.disabled), JSON.stringify(segs));
    check('exactly one segment is current (aria-current=step) and earlier ones are done',
      segs.filter(x => x.current).length === 1 && segs.every((x, i) => x.done === (i < segs.findIndex(y => y.current))), JSON.stringify(segs));
    check('locked segment explains itself in its title', await ev(`(() => { const b = document.querySelector('[data-pl="stage"][aria-disabled="true"]'); return !b || /Detected from your/.test(b.title); })()`));
    check('segments are 5 Tab stops minus locked ones (none have tabindex=-1)', await ev(`[...document.querySelectorAll('[data-pl="stage"]')].every(b => b.tabIndex === 0)`));
    const delta = await ev(`fetch('/api/planner?key=' + encodeURIComponent('planner delta - zed')).then(r => r.json()).then(d => d.project.inferred_stage)`);
    check('backend reports inferred stage for locking', typeof delta === 'string', delta);
    await shot('stage-track');

    // Locked click is a no-op (UI and server).
    const lockedStage = segs.find(x => x.locked)?.stage;
    const beforeLocked = (await apiProject(KEY)).stage;
    if (lockedStage) {
      await click(`[data-pl="stage"][data-stage="${lockedStage}"]`);
      await sleep(250);
      check('clicking a locked stage is a no-op in the UI and on the server', (await stageState()).find(x => x.current)?.stage === beforeLocked && (await apiProject(KEY)).stage === beforeLocked);
    } else {
      check('clicking a locked stage is a no-op (no locked stage on this song)', false, 'seed has no locked stage');
    }

    // Arrow keys: focus moves among enabled stages, clamped, locked skipped.
    const cur = segs.find(x => x.current).stage;
    const enabled = segs.filter(x => !x.locked).map(x => x.stage);
    const ci = enabled.indexOf(cur);
    await ev(`document.querySelector('[data-pl="stage"][data-stage="${cur}"]').focus(); true`);
    await press('ArrowRight');
    check('ArrowRight moves focus to the next enabled stage', (await ev(`document.activeElement?.dataset?.stage`)) === enabled[Math.min(ci + 1, enabled.length - 1)], await ev(`document.activeElement?.dataset?.stage`));
    for (let i = 0; i < 6; i += 1) await press('ArrowLeft');
    check('ArrowLeft clamps at the first enabled stage (locked ones are skipped)', (await ev(`document.activeElement?.dataset?.stage`)) === enabled[0], await ev(`document.activeElement?.dataset?.stage`));
    for (let i = 0; i < 6; i += 1) await press('ArrowRight');
    check('ArrowRight clamps at mastering', (await ev(`document.activeElement?.dataset?.stage`)) === 'mastering', await ev(`document.activeElement?.dataset?.stage`));

    // Click persists and keeps focus.
    const target = enabled.find(st => st !== cur && order.indexOf(st) > order.indexOf(cur)) || enabled.find(st => st !== cur);
    await click(`[data-pl="stage"][data-stage="${target}"]`);
    await waitFor(`document.querySelector('[data-pl="stage"][aria-current="step"]')?.dataset.stage === ${JSON.stringify(target)}`, 'clicked stage becomes current');
    const saved = await apiProject(KEY);
    check('clicking a stage persists through /api/planner', saved.stage === target, JSON.stringify(saved.stage));
    check('focus returns to the clicked stage after redraw', (await ev(`document.activeElement?.dataset?.stage`)) === target);
    await click(`[data-pl="stage"][data-stage="${cur}"]`);
    await waitFor(`document.querySelector('[data-pl="stage"][aria-current="step"]')?.dataset.stage === ${JSON.stringify(cur)}`, 'stage restored');
  });

  // 5. Star.
  await step('star project', async () => {
    await click('[data-pl="star"]');
    await waitFor(`${q('[data-pl="star"]')}.getAttribute('aria-pressed') === 'true'`, 'star pressed');
    check('star toggles on', true);
  });

  // 6. Hold with reason + back-on date.
  await step('put on hold', async () => {
    await click('[data-pl="hold"]');
    await waitFor(`${q('#plHoldReason')}`, 'hold form');
    await setValue('#plHoldReason', 'Waiting for <b>vocal</b> takes');
    await setValue('#plHoldUntil', isoIn(10));
    await click('[data-pl="hold-save"]');
    await waitFor(`${q('[data-pl="resume"]')} && ${q('.pl-hold-panel')}`, 'hold saved and resume offered');
    check('hold saves and offers Resume', true);
    check('hold reason is escaped, not injected as HTML', await ev(`!${q('.pl-hold-panel b')} && document.body.innerHTML.includes('&lt;b&gt;vocal')`));
    await showGroup('on_hold');
    await waitFor(`${q(`[data-pl-list="on_hold"] ${row(KEY)}`)}`, 'row in On hold');
    check('project moves to the On hold group', true);
    await shot('project-hold');
  });

  // 7. Add and check a to-do.
  await step('to-do add and check', async () => {
    await setValue('#plTodoText', 'Record guitar overdub');
    await ev(`${q('#plTodoText')}.focus()`);
    await press('Enter');
    await waitFor(`[...document.querySelectorAll('[data-pl-pane="project"] .pl-todo')].some(t => t.textContent.includes('Record guitar overdub'))`, 'to-do added');
    check('to-do can be added to a project', true);
    await ev(`${q('[data-pl-pane="project"] .pl-todo input[type=checkbox]')}.click()`);
    await waitFor(`!${q('[data-pl-pane="project"] .pl-todos-open .pl-todo')} && /Done \\(1\\)/.test(document.querySelector('[data-pl-pane="project"]').textContent)`, 'to-do moved to Done');
    check('checking a to-do moves it to Done (1)', true);
    check('Undo toast is offered', await ev(`!!document.querySelector('#toast .toast-action')`));
  });

  // 8. Inline new contact + link.
  await step('new contact inline', async () => {
    await click('[data-pl="person-add"]');
    await waitFor(`${q('#plPersonSelect')}`, 'person picker');
    await setValue('#plPersonSelect', '__new');
    await waitFor(`${q('#plNewName')}`, 'new contact fields');
    await setValue('#plNewName', 'Test Person');
    await setValue('#plNewRole', 'Drummer');
    await click('[data-pl="person-create"]');
    await waitFor(`[...document.querySelectorAll('[data-pl-pane="project"] .pl-person')].some(p => p.textContent.includes('Test Person'))`, 'person linked');
    check('inline new contact is created and linked to the project', true);
  });

  // 9. Notes saved on blur.
  await step('notes', async () => {
    await setValue('#plNotes', 'Keep the verse sparse.');
    await ev(`${q('#plNotes')}.blur()`);
    await waitFor(`/Saved/.test(document.querySelector('.pl-saved')?.textContent || '')`, 'Saved indicator');
    check('notes save on blur with a Saved indicator', true);
    await shot('project');
  });

  // 10. Reload and verify persistence.
  await step('reload persistence', async () => {
    await send('Page.navigate', { url: `${BASE}/#planner` });
    await send('Page.reload');
    await waitFor(`${q('[data-pl-pane="agenda"]')} && ${q('#plFoot [data-pl-group="on_hold"]')}`, 'planner after reload');
    await clickRow(row(KEY));
    await waitFor(`${q('[data-pl-pane="project"] .pl-hold-panel')} && ${q('#plNotes')}`, 'project detail after reload');
    const state = await ev(`({
      starred: ${q('[data-pl="star"]')}.getAttribute('aria-pressed') === 'true',
      held: !!${q('[data-pl="resume"]')},
      reason: ${q('.pl-hold-panel')}.textContent.includes('Waiting for <b>vocal</b> takes'),
      done: /Done \\(1\\)/.test(document.querySelector('[data-pl-pane="project"]').textContent),
      person: document.querySelector('[data-pl-pane="project"]').textContent.includes('Test Person'),
      notes: ${q('#plNotes')}.value,
      general: null })`);
    check('star persists after reload', state.starred, JSON.stringify(state));
    check('hold + reason persist after reload', state.held && state.reason, JSON.stringify(state));
    check('done to-do persists after reload', state.done, JSON.stringify(state));
    check('new contact link persists after reload', state.person, JSON.stringify(state));
    check('notes persist after reload', state.notes === 'Keep the verse sparse.', state.notes);
    await click('[data-pl-nav="agenda"]');
    await waitFor(`[...document.querySelectorAll('#plannerRoot .pl-todo')].some(t => t.textContent.includes('UI test general to-do'))`, 'general to-do persisted');
    check('general to-do persists after reload', true);
  });

  // 11. Held project from seed shows waiting-on; resume works.
  await step('resume', async () => {
    await clickRow(row(KEY));
    await waitFor(`${q('[data-pl="resume"]')}`, 'resume button');
    await click('[data-pl="resume"]');
    await waitFor(`!${q('[data-pl="resume"]')} && !${q(`[data-pl-list="on_hold"] ${row(KEY)}`)}`, 'resumed out of On hold');
    await showGroup('active');
    await waitFor(`${q(`[data-pl-list="active"] ${row(KEY)}`)}`, 'resumed to Active');
    check('Resume returns the project to Active', true);
    await clickRow(row(HELD_KEY));
    await waitFor(`${q('.pl-hold-panel')}`, 'seeded hold panel');
    check('seeded hold shows Waiting on Ana Ruiz', (await ev(`document.querySelector('.pl-hold-panel').textContent.includes('Ana Ruiz') || document.querySelector('#plHoldWaiting')?.selectedOptions[0]?.textContent.includes('Ana Ruiz')`)));
  });

  // 12. Contacts view.
  await step('contacts view', async () => {
    await click('[data-pl-nav="contacts"]');
    await waitFor(`${q('[data-pl-pane="contacts"]')}`, 'contacts pane');
    await waitFor(`[...document.querySelectorAll('[data-pl-contact]')].some(c => c.textContent.includes('Test Person'))`, 'Test Person in contacts');
    check('Contacts view lists the new contact', true);
    await ev(`[...document.querySelectorAll('[data-pl-contact]')].find(c => c.textContent.includes('Test Person')).click()`);
    await waitFor(`${q('#plContactName')}?.value === 'Test Person'`, 'contact detail');
    check('contact detail lists its linked song', await ev(`[...document.querySelectorAll('[data-pl-pane="contacts"] .pl-linked [data-pl-open]')].some(a => a.textContent.includes('Planner Charlie'))`));
    await setValue('#plContactEmail', 'test@example.com');
    await click('[data-pl="contact-save"]');
    await waitFor(`/Saved/.test(document.querySelector('[data-pl-pane="contacts"]').textContent)`, 'contact saved');
    check('contact edit saves with the explicit Save button', true);
    await shot('contacts');
  });

  // 12b. Richer project (starred, overdue to-do, due date, linked person) with Settled expanded.
  await step('project with Settled open', async () => {
    await showGroup('active');
    await click('[data-pl-group="archive"]');
    await waitFor(`${q(row('planner echo - zed'))}`, 'archive rows');
    check('Settled row opens the Settled list', true);
    await clickRow(row('planner alpha - zed'));
    await waitFor(`${q('#plTitle')}?.textContent.includes('Planner Alpha') && document.querySelectorAll('.pl-todos-open .pl-todo').length ${ALLOW_REAL ? '>= 2' : '=== 2'}`, 'alpha detail');
    await shot('project-alpha');
    await clickRow(row('planner echo - zed'));
    await waitFor(`${q('#plTitle')}?.textContent.includes('Planner Echo')`, 'echo detail');
    check('settled-list project offers Move to Active', await ev(`(async () => { document.querySelector('[data-pl="more"]').click(); await new Promise(r => setTimeout(r, 50)); return /Move to Active/.test(document.querySelector('.pl-menu')?.textContent || ''); })()`));
    await shot('project-archived');
    await shot('settled');
    check('auto-settled project shows a Settled pill (not Archive)', await ev(`[...document.querySelectorAll('[data-pl-pane="project"] .pl-badge-pill')].some(b => b.textContent.trim() === 'Settled') && ![...document.querySelectorAll('#plannerRoot *')].some(e => e.children.length === 0 && /archive/i.test(e.textContent))`));
  });

  // 12c. Released confirm (from the ... menu): Cancel leaves the stage alone, Confirm releases and settles.
  const REL = 'planner foxtrot - zed';   // seeded, active, not On Deck, not in a lane: safe to release
  const apiStage = key => ev(`fetch('/api/planner?key=' + encodeURIComponent(${JSON.stringify(key)})).then(r => r.json()).then(d => ({ stage: d.project.stage, settled: d.project.settled, group: d.project.group }))`);
  const modalOpen = () => ev(`document.getElementById('modal').classList.contains('show')`);
  await step('released confirm', async () => {
    await clickRow(row(REL));
    await waitFor(`${q('#plTitle')}?.textContent.includes('Planner Foxtrot')`, 'foxtrot detail');
    const before = await apiStage(REL);
    check('release target is not yet released', !before.settled && before.stage !== 'released', JSON.stringify(before));
    check('active song menu offers Move to Settled and Mark released', await ev(`(async () => { document.querySelector('[data-pl="more"]').click(); await new Promise(r => setTimeout(r, 50)); const t = document.querySelector('.pl-menu')?.textContent || ''; return /Move to Settled/.test(t) && /Mark released/.test(t) && !/Archive/.test(t); })()`));
    await shot('release-menu');
    await click('[data-pl="release"]');
    await waitFor(`document.getElementById('modal').classList.contains('show')`, 'confirm dialog');
    check('Mark released opens the confirm dialog', /released/i.test(await text('#modalTitle')), await text('#modalTitle'));
    check('confirm body says it moves to Settled', /moves to Settled/.test(await text('#modalBody')), await text('#modalBody'));
    await shot('release-confirm');
    await click('#modalCancel');
    await waitFor(`!document.getElementById('modal').classList.contains('show')`, 'dialog closed after Cancel');
    await sleep(250);
    const ui = (await stageState()).find(x => x.current)?.stage;
    const after = await apiStage(REL);
    check('Cancel keeps the stage in the UI', ui === before.stage, `${ui} vs ${before.stage}`);
    check('Cancel keeps the stage on the server', after.stage === before.stage && !after.settled, JSON.stringify(after));
    check('Cancel closes the menu and focuses the ... button', await ev(`!document.querySelector('.pl-menu') && document.activeElement === document.querySelector('[data-pl="more"]')`));
    await click('[data-pl="more"]');
    await click('[data-pl="release"]');
    await waitFor(`document.getElementById('modal').classList.contains('show')`, 'confirm dialog again');
    await click('#modalConfirm');
    await waitFor(`!document.getElementById('modal').classList.contains('show')`, 'dialog closed after Confirm');
    await waitFor(`[...document.querySelectorAll('[data-pl-pane="project"] .pl-badge-pill')].some(b => b.textContent.trim() === 'Released')`, 'Released badge');
    check('Confirm shows the project as Released', true);
    const done = await apiStage(REL);
    check('Confirm releases the song on the server and moves it to Settled', done.stage === 'released' && done.settled && done.group === 'archive', JSON.stringify(done));
    await showGroup('archive');
    await waitFor(`${q(`[data-pl-list="archive"] ${row(REL)}`)}`, 'row in Settled');
    check('released project row sits in the Settled group', true);
    await showGroup('active');
    check('released row is no longer in Active', await ev(`!${q(`[data-pl-list="active"] ${row(REL)}`)}`));
    await shot('project-released');
    const rel = await stageState();
    check('released song shows all five stages done, none current, no menu', rel.length === 5 && rel.every(x => x.done && !x.current) && !(await exists('[data-pl="more"]')), JSON.stringify(rel));
    await click('[data-pl="stage"][data-stage="mixing"]');
    await waitFor(`document.querySelector('[data-pl="stage"][aria-current="step"]')?.dataset.stage === 'mixing'`, 'earlier segment un-releases');
    check('clicking an earlier segment un-releases without a dialog', !(await modalOpen()));
    const un = await apiStage(REL);
    check('un-release persists: stage mixing, no longer settled', un.stage === 'mixing' && !un.settled, JSON.stringify(un));
    check('Released badge is gone after un-release', await ev(`![...document.querySelectorAll('[data-pl-pane="project"] .pl-badge-pill')].some(b => b.textContent.trim() === 'Released')`));
  });

  // 12d. Contact delete: Cancel keeps, Confirm removes everywhere (list, People, Waiting on).
  const GONE = 'Ana Ruiz';
  const contactRows = () => ev(`[...document.querySelectorAll('[data-pl-contact]')].map(c => c.textContent)`);
  await step('contact delete', async () => {
    await clickRow(row(HELD_KEY));
    await waitFor(`${q('.pl-hold-panel')}`, 'bravo hold panel');
    check('held project shows Waiting on Ana Ruiz before delete', await ev(`document.querySelector('.pl-hold-panel').textContent.includes('Waiting on Ana Ruiz')`));
    check('bravo row subtitle says Waiting on Ana Ruiz', await ev(`${q(row(HELD_KEY))}.textContent.includes('Waiting on Ana Ruiz')`));
    check('Ana Ruiz is listed in bravo People', await ev(`[...document.querySelectorAll('[data-pl-pane="project"] .pl-person')].some(p => p.textContent.includes('Ana Ruiz'))`));
    await click('[data-pl-nav="contacts"]');
    await waitFor(`${q('[data-pl-pane="contacts"]')} && document.querySelectorAll('[data-pl-contact]').length`, 'contacts list');
    const before = (await contactRows()).length;
    await ev(`[...document.querySelectorAll('[data-pl-contact]')].find(c => c.textContent.includes('Ana Ruiz')).click()`);
    await waitFor(`${q('#plContactName')}?.value === 'Ana Ruiz'`, 'Ana detail');
    await click('[data-pl="contact-delete"]');
    await waitFor(`document.getElementById('modal').classList.contains('show')`, 'delete confirm');
    check('Delete opens the confirm dialog naming the contact', (await text('#modalBody')).includes('Ana Ruiz'), await text('#modalBody'));
    await click('#modalCancel');
    await waitFor(`!document.getElementById('modal').classList.contains('show')`, 'dialog closed after Cancel');
    await sleep(250);
    check('Cancel keeps the contact in the list and form open', (await contactRows()).length === before && (await ev(`${q('#plContactName')}?.value`)) === 'Ana Ruiz');
    check('Cancel keeps the contact on the server', await ev(`fetch('/api/planner').then(r => r.json()).then(d => d.contacts.some(c => c.name === 'Ana Ruiz'))`));
    await click('[data-pl="contact-delete"]');
    await waitFor(`document.getElementById('modal').classList.contains('show')`, 'delete confirm again');
    await click('#modalConfirm');
    await waitFor(`!document.getElementById('modal').classList.contains('show')`, 'dialog closed after Confirm');
    await waitFor(`![...document.querySelectorAll('[data-pl-contact]')].some(c => c.textContent.includes('Ana Ruiz'))`, 'Ana gone from the list');
    check('Confirm removes the contact from the list', (await contactRows()).length === before - 1, (await contactRows()).length);
    check('Contacts nav count dropped by one', await ev(`Number(document.querySelector('[data-pl-nav="contacts"] .pl-count').textContent) === ${before - 1}`));
    await shot('contact-deleted');
    await clickRow(row(HELD_KEY));
    await waitFor(`${q('#plTitle')}?.textContent.includes('Planner Bravo')`, 'bravo detail');
    await waitFor(`${q('.pl-hold-panel')}`, 'bravo hold panel');
    check('Ana Ruiz is gone from bravo People', await ev(`![...document.querySelectorAll('[data-pl-pane="project"] .pl-person')].some(p => p.textContent.includes('Ana Ruiz'))`));
    check('bravo no longer shows Waiting on Ana Ruiz (panel and row)', await ev(`!document.querySelector('[data-pl-pane="project"]').textContent.includes('Waiting on Ana Ruiz') && !document.querySelector('[data-pl-list="on_hold"]').textContent.includes('Waiting on Ana Ruiz')`));
    const srv = await ev(`fetch('/api/planner?key=' + encodeURIComponent(${JSON.stringify(HELD_KEY)})).then(r => r.json()).then(d => ({ w: d.project.waiting_on, people: d.people.map(p => p.name), status: d.project.status }))`);
    check('server cleared waiting_on and People for bravo, hold stays', srv.w === null && !srv.people.includes('Ana Ruiz') && srv.status === 'on_hold', JSON.stringify(srv));
  });

  // 12d. One-click moves from list rows, each with Undo.
  await step('quick moves from the list', async () => {
    const info = k => ev(`fetch('/api/planner').then(r => r.json()).then(d => { const p = d.projects.find(x => x.key === ${JSON.stringify(k)}); return p ? { group: p.group, status: p.status, reason: p.hold_reason, until: p.hold_until } : null; })`);
    const undo = async () => { await waitFor(`${q('#toast.show .toast-action')}`, 'Undo in toast'); await click('#toast .toast-action'); };
    const moveBtn = (m, k) => `[data-pl-move="${m}"][data-key="${k}"]`;
    await click('[data-pl-nav="agenda"]');
    await showGroup('active');
    await waitFor(`${q(row(KEY))}`, 'charlie in Active');
    const acts = sel => ev(`getComputedStyle(${q(row(KEY))}.closest('.pl-row-wrap').querySelector('.pl-row-acts')).opacity`);
    check('row quick moves are hidden until hover or focus', (await acts()) === '0', await acts());
    const r = await ev(`(() => { const b = ${q(row(KEY))}.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: r.x, y: r.y });
    await sleep(250);
    check('hovering an Active row shows Put on hold and Move to Settled', (await acts()) === '1' && await exists(moveBtn('hold', KEY)) && await exists(moveBtn('settle', KEY)), await acts());
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 });
    await click(moveBtn('hold', KEY));
    await waitFor(`${q('#toast.show')}`, 'hold toast');
    check('Put on hold from the row saves on the server', (await info(KEY))?.group === 'on_hold', JSON.stringify(await info(KEY)));
    check('a row move does not open the song', await ev(`!!${q('[data-pl-pane="agenda"]')}`));
    check('the moved row leaves Active and the On hold count goes up', !(await exists(`[data-pl-list="active"] ${row(KEY)}`)) && (await text('[data-pl-group="on_hold"] .pl-count')) === '2', await text('[data-pl-group="on_hold"] .pl-count'));
    await undo();
    await waitFor(`${q(`[data-pl-list="active"] ${row(KEY)}`)}`, 'undo hold');
    check('Undo after Put on hold returns the song to Active', (await info(KEY))?.group === 'active', JSON.stringify(await info(KEY)));
    await click(moveBtn('settle', KEY));
    await waitFor(`!${q(`[data-pl-list="active"] ${row(KEY)}`)}`, 'settled from row');
    check('Move to Settled from the row saves on the server', (await info(KEY))?.group === 'archive', JSON.stringify(await info(KEY)));
    await undo();
    await waitFor(`${q(`[data-pl-list="active"] ${row(KEY)}`)}`, 'undo settle');
    check('Undo after Move to Settled returns the song to Active', (await info(KEY))?.group === 'active', JSON.stringify(await info(KEY)));
    const ECHO = 'planner echo - zed';
    await showGroup('archive');
    await waitFor(`${q(row(ECHO))}`, 'echo in Settled');
    check('Settled row offers only Move to Active', await exists(moveBtn('activate', ECHO)) && !(await exists(moveBtn('hold', ECHO))) && !(await exists(moveBtn('settle', ECHO))));
    check('released song row has no quick moves', !(await exists(`[data-pl-move][data-key="${REL}"]`)));
    await click(moveBtn('activate', ECHO));
    await waitFor(`!${q(`[data-pl-list="archive"] ${row(ECHO)}`)}`, 'echo out of Settled');
    check('Move to Active from a Settled row saves on the server', (await info(ECHO))?.group === 'active', JSON.stringify(await info(ECHO)));
    await undo();
    await waitFor(`${q(`[data-pl-list="archive"] ${row(ECHO)}`)}`, 'undo activate');
    check('Undo after Move to Active returns the song to Settled', (await info(ECHO))?.group === 'archive', JSON.stringify(await info(ECHO)));
    await showGroup('on_hold');
    await waitFor(`${q(row(HELD_KEY))}`, 'bravo in On hold');
    const held = await info(HELD_KEY);
    await click(moveBtn('resume', HELD_KEY));
    await waitFor(`!${q(`[data-pl-list="on_hold"] ${row(HELD_KEY)}`)}`, 'bravo resumed');
    check('Resume from the row saves on the server', (await info(HELD_KEY))?.group === 'active', JSON.stringify(await info(HELD_KEY)));
    await undo();
    await waitFor(`${q(`[data-pl-list="on_hold"] ${row(HELD_KEY)}`)}`, 'undo resume');
    const back = await info(HELD_KEY);
    check('Undo after Resume restores the hold with its reason and back-on date', back?.group === 'on_hold' && back.reason === held.reason && back.until === held.until, JSON.stringify({ held, back }));
    await showGroup('active');
    check('On hold and Settled stay pinned after moves', await exists('#plFoot [data-pl-group="on_hold"]') && await exists('#plFoot [data-pl-group="archive"]'));
    await shot('quick-moves');
  });

  // 12e. Native window layout: 52px top bar, long project scrolled, left list stays sticky and visible.
  await step('native sidebar layout', async () => {
    const LONG = 'planner alpha - zed';
    await ev(`(async () => { for (let i = 1; i <= 30; i += 1) await fetch('/api/planner', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'todo_add', key: ${JSON.stringify(LONG)}, text: 'Native layout filler to-do ' + i, due_date: '' }) }); return true; })()`);
    await ev(`document.documentElement.classList.add('native-sidebar'); true`);
    await clickRow(row(LONG));
    await waitFor(`${q('#plTitle')}?.textContent.includes('Planner Alpha') && document.querySelectorAll('.pl-todos-open .pl-todo').length >= 30`, 'long alpha detail');
    check('native-sidebar adds the 52px body offset', (await ev(`parseFloat(getComputedStyle(document.body).paddingTop)`)) === 52);
    const tall = await ev(`document.documentElement.scrollHeight - window.innerHeight`);
    check('long project is taller than the window', tall > 600, tall);
    await ev(`window.scrollTo(0, 700); true`);
    await sleep(200);
    const m = await ev(`(() => {
      const l = document.querySelector('.pl-list').getBoundingClientRect(), h = document.querySelector('header')?.getBoundingClientRect();
      const s = document.querySelector('#plSearch').getBoundingClientRect();
      const hit = document.elementFromPoint(s.left + s.width / 2, s.top + s.height / 2);
      return { scrollY: window.scrollY, listTop: l.top, listBottom: l.bottom, headerBottom: h ? h.bottom : 0, searchHit: !!hit && (hit.id === 'plSearch' || !!hit.closest('.pl-list')),
               navHit: (() => { const r = [...document.querySelectorAll('.pl-nav button')].map(b => b.getBoundingClientRect()).find(b => b.top >= s.bottom && b.bottom <= l.bottom);
                        if (!r) return false; const e = document.elementFromPoint(r.left + 20, r.top + r.height / 2); return !!e && !!e.closest('.pl-list'); })() };
    })()`);
    await shot('native-scrolled');
    check('page actually scrolled down', m.scrollY > 300, JSON.stringify(m));
    check('left list stays on screen (sticky) after scrolling', m.listTop > 0 && m.listTop < 400 && m.listBottom > 200, JSON.stringify(m));
    check('left list is not hidden under the 52px top offset or header', m.listTop >= 52 && m.listTop >= m.headerBottom - 1, JSON.stringify(m));
    check('search box and a visible list row are the topmost elements at their position', m.searchHit && m.navHit, JSON.stringify(m));
    await ev(`window.scrollTo(0, 0); true`);
    await waitFor(`window.scrollY === 0`, 'scrolled back to top', 4000).catch(() => {});
    await shot('native');
    await ev(`document.documentElement.classList.remove('native-sidebar'); true`);
  });

  // 13. Dark mode + reduced motion + overflow.
  await step('dark mode', async () => {
    await click('[data-pl-nav="agenda"]');
    await waitFor(`${q('[data-pl-pane="agenda"]')}`, 'agenda');
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
    await waitFor(`(() => { const c = getComputedStyle(document.body).backgroundColor.match(/\\d+/g).map(Number); return c[0] + c[1] + c[2] < 300; })()`, 'dark background');
    check('dark mode switches page to a dark background', true);
    const contrast = await ev(`(() => { const t = document.querySelector('.pl-todo-text'); const c = getComputedStyle(t).color.match(/\\d+/g).map(Number); return c[0] + c[1] + c[2]; })()`);
    check('dark mode to-do text is light', contrast > 450, contrast);
    await shot('agenda-dark');
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
  });

  await step('reduced motion', async () => {
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }, { name: 'prefers-color-scheme', value: 'light' }] });
    const dur = await ev(`(() => { const r = document.querySelector('[data-pl-project]'); return parseFloat(getComputedStyle(r).transitionDuration) || 0; })()`);
    check('prefers-reduced-motion removes row transitions', dur === 0, dur);
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }, { name: 'prefers-color-scheme', value: 'light' }] });
  });

  await step('desktop overflow', async () => {
    check('no horizontal overflow at 1280px', !(await overflowX()));
  });

  // 14. Narrow layout.
  await step('narrow layout', async () => {
    await send('Emulation.setDeviceMetricsOverride', { width: 700, height: 900, deviceScaleFactor: 1, mobile: false });
    await waitFor(`window.innerWidth === 700`, 'viewport 700');
    await click('[data-pl-nav="agenda"]');
    await waitFor(`${q('[data-pl-pane="agenda"]')}`, 'agenda narrow');
    await shot('narrow');
    check('narrow layout shows a single column (list first)', await ev(`(() => { const l = ${q('.pl-list')}, d = ${q('.pl-detail')}; if (!l || !d) return false; const lr = l.getBoundingClientRect(), dr = d.getBoundingClientRect(); return dr.width === 0 || lr.width === 0 || Math.abs(lr.left - dr.left) < 2 || getComputedStyle(l).display === 'none' || getComputedStyle(d).display === 'none'; })()`));
    await clickRow(row(KEY));
    await waitFor(`${q('[data-pl="back"]')} && ${q('#plTitle')}`, 'Back button');
    check('narrow detail shows a Back button', true);
    check('no horizontal overflow at 700px', !(await overflowX()));
    await click('[data-pl="back"]');
    await waitFor(`!${q('[data-pl="back"]')} || getComputedStyle(${q('[data-pl="back"]')}).display === 'none' || ${q('#plSearch')}?.getBoundingClientRect().width > 0`, 'back to list');
    check('Back returns to the list', await ev(`${q('#plSearch')}.getBoundingClientRect().width > 0`));
    await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false });
  });

  // 15. Dashboard header without pills, and the Cmd+K palette as the way to reach Planner.
  await step('dashboard header and palette', async () => {
    await ev(`location.hash = '#dashboard'; true`);
    await waitFor(`!document.getElementById('appDashboard').hidden && document.getElementById('pageTitle').textContent === 'Dashboard'`, 'dashboard view');
    await sleep(600);
    check('Dashboard view has no top pill nav and keeps the search trigger visible', await ev(`!document.querySelector('.header-nav, .nav-tab, [data-view-tab]') && document.getElementById('commandTrigger').getBoundingClientRect().width > 0`));
    check('header does not overflow horizontally on Dashboard', !(await overflowX()));
    await shot('dashboard');
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'k', code: 'KeyK', modifiers: 4, windowsVirtualKeyCode: 75 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'k', code: 'KeyK', modifiers: 4, windowsVirtualKeyCode: 75 });
    await waitFor(`document.getElementById('commandDialog').open`, 'palette opens on Cmd+K');
    await setValue('#commandSearch', 'planner');
    const entry = await waitFor(`(() => { const b = [...document.querySelectorAll('#commandResults [data-command-index]')].find(x => x.querySelector('small')?.textContent === 'Page' && x.querySelector('span')?.textContent === 'Planner'); return b ? b.dataset.commandIndex : false; })()`, 'Planner page entry in the palette');
    check('Cmd+K palette lists a Planner page entry', entry !== false);
    await shot('palette');
    await click(`#commandResults [data-command-index="${entry}"]`);
    await waitFor(`!document.getElementById('appPlanner').hidden && document.getElementById('pageTitle').textContent === 'Planner'`, 'Planner opened from the palette');
    check('running the Planner palette entry opens the Planner view', true);
    check('search trigger stays visible on Planner', await ev(`document.getElementById('commandTrigger').getBoundingClientRect().width > 0`));
  });

  // 15b. Three Decks: titles and Open buttons open the song in the Planner; Rename from the project page.
  await step('three decks open and rename', async () => {
    const ALPHA = 'planner alpha - zed', DELTA = 'planner delta - zed';
    const post = body => ev(`fetch('/api/lanes', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(${JSON.stringify(body)}) }).then(r => r.status)`);
    const project = key => ev(`fetch('/api/planner?key=' + encodeURIComponent(${JSON.stringify(key)})).then(r => r.json()).then(d => d.project)`);
    await post({ action: 'assign', key: DELTA, lane: 'mix' });
    await post({ action: 'deck', key: DELTA });
    await post({ action: 'assign', key: ALPHA, lane: 'mix' });
    await ev(`location.hash = '#dashboard'; location.reload(); true`);
    await waitFor(`document.readyState === 'complete' && !document.getElementById('appDashboard').hidden`, 'dashboard after reload');
    await waitFor(`${q(`#lanes .lanes-deck-card [data-lanes="open"][data-key="${DELTA}"]`)}`, 'deck card Open button');
    const deckOpen = await ev(`(() => { const card = document.querySelector('#lanes .lanes-deck-card'); const b = card.querySelector('[data-lanes="open"]');
      const c = card.getBoundingClientRect(), r = b.getBoundingClientRect();
      return { text: b.textContent.trim(), tag: b.tagName, top: r.top - c.top < 40, right: c.right - r.right < 80 }; })()`);
    check('deck card has an Open button in its top corner', deckOpen.text === 'Open' && deckOpen.tag === 'BUTTON' && deckOpen.top && deckOpen.right, JSON.stringify(deckOpen));
    const queueOpen = await ev(`(() => { const item = document.querySelector('#lanes .lanes-queue-item [data-lanes="open"][data-key="${ALPHA}"]')?.closest('.lanes-queue-item');
      if (!item) return null; const b = item.querySelector('[data-lanes="open"]'); const c = item.getBoundingClientRect(), r = b.getBoundingClientRect();
      return { text: b.textContent.trim(), top: r.top - c.top < 40, right: c.right - r.right < 80 }; })()`);
    check('Up next card has an Open button in its top corner', queueOpen && queueOpen.text === 'Open' && queueOpen.top && queueOpen.right, JSON.stringify(queueOpen));
    check('deck and Up next titles are buttons (keyboard reachable)', await ev(`(() => { const t = [...document.querySelectorAll('#lanes [data-lanes="open-title"]')]; return t.length >= 2 && t.every(b => b.tagName === 'BUTTON' && b.tabIndex === 0); })()`));
    const LONG = 'October 2026 - Check it - 93 bpm - extended club version with the long vocal intro and alternate bridge';
    await ev(`fetch('/api/planner', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'rename', key: ${JSON.stringify(ALPHA)}, name: ${JSON.stringify(LONG)} }) }).then(r => r.status)`);
    await ev(`Lanes.refresh({ force: true }).then(() => true)`);
    await waitFor(`${q(`#lanes .lanes-queue-item [data-lanes="open-title"][data-key="${ALPHA}"]`)}?.textContent.startsWith('October 2026')`, 'long title in Up next');
    for (const w of [1280, 700]) {
      await send('Emulation.setDeviceMetricsOverride', { width: w, height: 900, deviceScaleFactor: 1, mobile: false });
      await waitFor(`window.innerWidth === ${w}`, `viewport ${w}`);
      const m = await ev(`(() => { const item = document.querySelector('#lanes .lanes-queue-item [data-key="${ALPHA}"]').closest('.lanes-queue-item');
        const b = item.querySelector('[data-lanes="open"]'), c = item.getBoundingClientRect(), r = b.getBoundingClientRect(), t = item.querySelector('[data-lanes="open-title"]').getBoundingClientRect();
        return { top: r.top - c.top < 40, right: c.right - r.right < 40, inside: r.right <= c.right + 1, noOverlap: t.right <= r.left + 1, overflow: document.documentElement.scrollWidth > window.innerWidth + 1 }; })()`);
      check(`a long Up next title wraps beside Open without overflow at ${w}px`, m.top && m.right && m.inside && m.noOverlap && !m.overflow, JSON.stringify(m));
      await ev(`document.getElementById('lanes').scrollIntoView({ block: 'start' }); true`);
      if (w === 700) await shot('three-decks-long-700');
    }
    await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false });
    await waitFor(`window.innerWidth === 1280`, 'viewport 1280');
    await ev(`document.getElementById('lanes').scrollIntoView({ block: 'start' }); true`);
    await shot('three-decks-open');
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
    await shot('three-decks-open-dark');
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
    check('no horizontal overflow with Open buttons on the Dashboard', !(await overflowX()));

    await click(`#lanes .lanes-queue-item [data-lanes="open-title"][data-key="${ALPHA}"]`);
    await waitFor(`!document.getElementById('appPlanner').hidden && document.getElementById('appDashboard').hidden && ${q('#plTitle')}?.textContent.startsWith('October 2026')`, 'Planner opened on alpha from its title');
    check('clicking an Up next title opens that song in the Planner', true);
    check('the opened song shows its to-dos and notes', await ev(`!!${q('#plTodosH')} && !!${q('#plNotes')} && document.querySelectorAll('[data-pl-pane="project"] .pl-todos-open li').length >= 1`));

    await ev(`setActiveView('dashboard'); true`);
    await waitFor(`!document.getElementById('appDashboard').hidden && ${q(`#lanes .lanes-deck-card [data-lanes="open"]`)}`, 'back on dashboard');
    await click(`#lanes .lanes-deck-card [data-lanes="open"][data-key="${DELTA}"]`);
    await waitFor(`!document.getElementById('appPlanner').hidden && ${q('#plTitle')}?.textContent.includes('Planner Delta')`, 'Planner opened on delta from Open');
    check('the deck card Open button opens that song in the Planner', true);

    await click('[data-pl="rename"]');
    await waitFor(`document.activeElement?.id === 'plRenameInput'`, 'rename input focused');
    await press('Enter');
    await waitFor(`!${q('#plRenameInput')}`, 'unchanged save closes the form');
    check('saving an unchanged name keeps the automatic name', !(await project(DELTA)).renamed && !(await exists('.pl-file-name')));
    await click('[data-pl="rename"]');
    await waitFor(`document.activeElement?.id === 'plRenameInput'`, 'rename input focused again');
    check('Rename puts the title into an editable, focused field', (await ev(`${q('#plRenameInput')}.value`)).includes('Planner Delta'));
    await setValue('#plRenameInput', 'Throwaway');
    await press('Escape');
    await waitFor(`!${q('#plRenameInput')} && ${q('#plTitle')}?.textContent.includes('Planner Delta')`, 'Escape cancels rename');
    check('Escape cancels a rename without saving', !(await project(DELTA)).renamed);
    await click('[data-pl="rename"]');
    await waitFor(`${q('#plRenameInput')}`, 'rename input again');
    await setValue('#plRenameInput', 'Night <b>Drive</b> 2.0');
    await press('Enter');
    await waitFor(`!${q('#plRenameInput')} && ${q('#plTitle')}?.textContent === 'Night <b>Drive</b> 2.0'`, 'renamed title shown');
    check('Enter saves the new name and shows it as plain text', !(await exists('#plTitle b')));
    check('renamed song shows its Live set name underneath', /Planner Delta/.test(await text('.pl-file-name') || ''), await text('.pl-file-name'));
    check('rename is saved on the server', (await project(DELTA)).title === 'Night <b>Drive</b> 2.0');
    check('the list row shows the new name', await ev(`${q(row(DELTA))}?.textContent.includes('Night <b>Drive</b> 2.0')`));
    await shot('renamed');

    await ev(`location.hash = '#dashboard'; location.reload(); true`);
    await waitFor(`document.readyState === 'complete' && ${q(`#lanes .lanes-deck-card [data-lanes="open-title"]`)}`, 'dashboard after reload');
    check('the new name reaches the Three Decks card after a reload', (await text('#lanes .lanes-deck-card [data-lanes="open-title"]')) === 'Night <b>Drive</b> 2.0', await text('#lanes .lanes-deck-card [data-lanes="open-title"]'));
    check('the Three Decks name is not injected as HTML', !(await exists('#lanes .lanes-deck-card b')));

    await click(`#lanes .lanes-deck-card [data-lanes="open-title"]`);
    await waitFor(`${q('#plTitle')}?.textContent === 'Night <b>Drive</b> 2.0'`, 'reopened renamed song');
    await click('[data-pl="rename"]');
    await waitFor(`${q('#plRenameInput')}`, 'rename input for reset');
    await setValue('#plRenameInput', '');
    await press('Enter');
    await waitFor(`!${q('#plRenameInput')} && ${q('#plTitle')}?.textContent.includes('Planner Delta')`, 'empty name resets');
    check('clearing the name brings back the Live set name', !(await project(DELTA)).renamed && !(await exists('.pl-file-name')));

    const ECHO = 'planner echo - zed';
    await ev(`fetch('/api/planner', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'stage', key: ${JSON.stringify(ECHO)}, stage: 'released' }) }).then(r => r.status)`);
    await ev(`location.hash = '#planner'; location.reload(); true`);
    await waitFor(`document.readyState === 'complete' && (${q('#plFoot [data-pl-group="archive"]')} || ${q('[data-pl-drawer-back]')})`, 'planner after reload');
    await clickRow(row(ECHO));
    await waitFor(`${q('#plTitle')}?.textContent.includes('Planner Echo')`, 'released project');
    check('a released song still offers Rename', (await project(ECHO)).settled && await exists('[data-pl="rename"]'));
    await ev(`fetch('/api/planner', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'rename', key: ${JSON.stringify(ALPHA)}, name: '' }) }).then(r => r.status)`);
    await post({ action: 'assign', key: ALPHA, lane: '' });
    await post({ action: 'assign', key: DELTA, lane: '' });
  });

  // 16. Stage track and rows at narrow widths (layout unchanged, current label never clipped).
  for (const w of [700, 375]) {
    await step(`stage track at ${w}px`, async () => {
      await send('Emulation.setDeviceMetricsOverride', { width: w, height: 900, deviceScaleFactor: 1, mobile: false });
      await waitFor(`window.innerWidth === ${w}`, `viewport ${w}`);
      await ev(`location.hash = '#planner'; true`);
      await waitFor(`${q('#plFoot [data-pl-group="archive"]')} || ${q('[data-pl-drawer-back]')}`, 'planner list');
      await clickRow(row(KEY));
      await waitFor(`${q('[data-pl="stage"]')}`, 'stage track');
      const m = await ev(`(() => { const c = document.querySelector('.deck-stage.is-current span'); const t = document.querySelector('.deck-stages').getBoundingClientRect();
        const b = document.querySelector('.deck-stage.is-current').getBoundingClientRect();
        return { clipped: c.scrollWidth > c.clientWidth + 1, overflow: document.documentElement.scrollWidth > window.innerWidth + 1, within: b.right <= t.right + 1 }; })()`);
      check(`current stage label is not truncated and nothing overflows at ${w}px`, !m.clipped && !m.overflow, JSON.stringify(m));
      await shot(`stage-track-${w}`);
    });
  }
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false });

  check('zero console errors or uncaught exceptions', consoleErrors.length === 0, consoleErrors.join(' | '));
}

let exitCode = 1;
try {
  await main();
} catch (error) {
  check('test run completed without a harness error', false, error.stack || error.message);
} finally {
  const passed = checks.every(c => c.ok);
  writeFileSync(join(OUT, 'results.json'), JSON.stringify({ passed, total: checks.length, ok: checks.filter(c => c.ok).length, checks }, null, 2));
  console.log(`\n${passed ? 'All checks passed' : 'Some checks failed'} (${checks.filter(c => c.ok).length}/${checks.length}). Artifact: ${join(OUT, 'results.json')}`);
  exitCode = passed ? 0 : 1;
  killChrome();
  try { ws?.close(); } catch { /* ignore */ }
}
process.exit(exitCode);
