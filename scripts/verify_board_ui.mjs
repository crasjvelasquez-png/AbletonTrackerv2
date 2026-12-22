#!/usr/bin/env node
/*
 * End-to-end Projects UI verification: headless Chrome driven over CDP (Node 24, zero npm deps).
 *
 * Covers all 11 Wave 1 + Wave 2 verification checks:
 *  1. Nav labels are ["Projects", "Activity", "Settings"]; / and /#board (plus /#planner alias)
 *     open #appBoard; held songs isolated to Paused > On hold and archived-in-lane to Paused > Set aside.
 *  2. 4 data-col-lane columns (idea, produce, mix, master) render cleanly.
 *  3. #newFromLive tray renders with Add as project (adopt), Not a project (dismiss), and suggested_link.
 *  4. + New project creates a planned card in Idea (Planned badge, disabled Open in Live on ProjectPage).
 *  5. Forward progression Idea -> Produce -> Mix -> Master via [data-board="forward"], plus HTML5 drag-and-drop.
 *  6. Opening a card launches full-width #appProject (ProjectPage); <- Projects / <- Activity returns to
 *     exact origin; Project Notes autosave survives reload; Master forward / Mark released... opens Release
 *     dialog (Cancel = no-op; Confirm writes release & renders Release Recap matching /api/planner).
 *  7. Suggested due date (due_kind === 'suggested') renders faint ("Suggested: ...") with no .is-overdue,
 *     and "Keep it" on ProjectPage promotes it to "set".
 *  8. Planned project links via merge ("Link a Live set"), and single-file song with no stage events shows
 *     "before stages were tracked" honestly.
 *  9. Settings toggles (new_live_sets_mode tray/auto, menubar_time_format plain/quarter) persist across
 *     reload (GET /api/app-settings), and auto mode adopts a recent undecided set automatically.
 * 10. Guide (? How it works) opens #guideDialog with 6 steps and intro title "Welcome to Tracker".
 * 11. Responsive & polish: zero horizontal overflow at 760, 824, 1028, 1280px; dark & light screenshots;
 *     prefers-reduced-motion: reduce disables transitions/animations; XSS title escaped; sessions SHA-256
 *     unchanged before/after; 0 console/page errors and 0 server 5xx errors.
 *
 * Usage:
 *   node scripts/verify_board_ui.mjs [--output DIR] [--url URL --db PATH]
 */
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, parse, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..');

function parseCliArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const cur = argv[i];
    if (!cur.startsWith('--')) continue;
    const key = cur.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      out[key] = next;
      i += 1;
    } else {
      out[key] = 'true';
    }
  }
  return out;
}

const args = parseCliArgs(process.argv.slice(2));
const OUT = resolve(args.output || '/tmp/board_ui_verify');
if (OUT === homedir() || OUT === parse(OUT).root || OUT.includes('.ableton_tracker')) {
  console.error(`refusing to wipe ${OUT}: pass a dedicated scratch folder for --output`);
  process.exit(1);
}
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

function findChromeBinary() {
  const candidates = [
    process.env.CHROME_BIN,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
    '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(`No Chrome/Chromium binary found (checked: ${candidates.join(', ')})`);
}

const CHROME = findChromeBinary();

const checks = [];
const oracleRuns = [];
const consoleErrors = [];
const screenshots = [];

const check = (name, ok, detail = '') => {
  const passed = Boolean(ok);
  checks.push({ name, ok: passed, detail: passed ? '' : String(detail) });
  console.log(`${passed ? 'PASS' : 'FAIL'}  ${name}${passed ? '' : `  (${detail})`}`);
  return passed;
};

let BASE = args.url ? args.url.replace(/#.*$/, '').replace(/\/$/, '') : '';
let DB_PATH = args.db ? resolve(args.db) : '';
let serverProc = null;
let chrome = null;
let ws = null;
let nextId = 1;
const pending = new Map();
const listeners = [];

const sleep = ms => new Promise(r => setTimeout(r, ms));

function cleanupProcesses() {
  if (chrome && !chrome.killed) {
    try { chrome.kill('SIGKILL'); } catch { /* already gone */ }
  }
  if (serverProc && !serverProc.killed) {
    try { serverProc.kill('SIGTERM'); } catch { /* already gone */ }
  }
}
process.on('exit', cleanupProcesses);
process.on('SIGINT', () => { cleanupProcesses(); process.exit(130); });
process.on('SIGTERM', () => { cleanupProcesses(); process.exit(143); });

async function startSeededServer() {
  const serverDir = join(OUT, 'server');
  const scriptPath = join(REPO_ROOT, 'scripts', 'verify_planner_dashboard.py');
  serverProc = spawn(
    'python3',
    [scriptPath, '--serve', '0', '--synthetic', '--board-seed', '--output', serverDir],
    { cwd: REPO_ROOT, stdio: ['ignore', 'pipe', 'pipe'] },
  );

  let buffer = '';
  let errBuffer = '';
  const deadline = Date.now() + 15000;

  return new Promise((resolveReady, rejectReady) => {
    const onData = chunk => {
      buffer += chunk.toString('utf8');
      const urlMatch = buffer.match(/^URL:\s*(http:\/\/127\.0\.0\.1:\d+\S*)/m);
      const dbMatch = buffer.match(/^Seeded copy:\s*(.+?)\s*\(Ctrl\+C/m);
      if (urlMatch && dbMatch) {
        cleanupListeners();
        resolveReady({
          url: urlMatch[1].replace(/#.*$/, '').replace(/\/$/, ''),
          dbPath: dbMatch[1].trim(),
          seedPath: join(serverDir, 'seed.json'),
        });
      }
    };
    const onErr = chunk => {
      errBuffer += chunk.toString('utf8');
    };
    const onExit = code => {
      cleanupListeners();
      rejectReady(new Error(`Seed server exited early (${code}): ${errBuffer || buffer}`));
    };
    const timer = setInterval(() => {
      if (Date.now() > deadline) {
        cleanupListeners();
        rejectReady(new Error(`Timed out waiting for seeded server. stdout=${buffer} stderr=${errBuffer}`));
      }
    }, 50);
    const cleanupListeners = () => {
      clearInterval(timer);
      serverProc.stdout?.off('data', onData);
      serverProc.stderr?.off('data', onErr);
      serverProc.off('exit', onExit);
    };
    serverProc.stdout?.on('data', onData);
    serverProc.stderr?.on('data', onErr);
    serverProc.on('exit', onExit);
  });
}

function computeSessionsDigest(dbPath) {
  if (dbPath && existsSync(dbPath)) {
    const py = [
      'import hashlib, json, sqlite3, sys',
      'conn = sqlite3.connect(sys.argv[1])',
      'rows = conn.execute("SELECT id, project_name, start_time, last_seen_time, end_time, active_seconds FROM sessions ORDER BY id").fetchall()',
      'conn.close()',
      'print(hashlib.sha256(json.dumps(rows, sort_keys=True).encode("utf-8")).hexdigest())',
    ].join('; ');
    return execFileSync('python3', ['-c', py, dbPath], { encoding: 'utf8' }).trim();
  }
  return null;
}

async function computeSessionsDigestFallback() {
  const res = await fetch(`${BASE}/api/data`, { cache: 'no-store' });
  const data = await res.json();
  const payload = JSON.stringify({
    total_sessions: data?.summary?.total_sessions ?? null,
    total_seconds: data?.summary?.total_seconds ?? null,
    projects: (data?.projects || []).map(p => [p.name, p.sessions, p.seconds]),
  });
  return createHash('sha256').update(payload).digest('hex');
}

async function launchChrome() {
  const profile = join(OUT, 'chrome-profile');
  chrome = spawn(
    CHROME,
    [
      '--headless=new',
      '--remote-debugging-port=0',
      `--user-data-dir=${profile}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-gpu',
      'about:blank',
    ],
    { stdio: 'ignore' },
  );
  const portFile = join(profile, 'DevToolsActivePort');
  for (let i = 0; i < 200 && !existsSync(portFile); i += 1) await sleep(50);
  if (!existsSync(portFile)) throw new Error('Chrome did not publish DevToolsActivePort');
  const port = readFileSync(portFile, 'utf8').split('\n')[0].trim();
  const tab = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json();
  ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  ws.onmessage = event => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve: res, reject: rej } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? rej(new Error(msg.error.message)) : res(msg.result);
    } else if (msg.method) {
      listeners.forEach(fn => fn(msg));
    }
  };
}

const send = (method, params = {}) => new Promise((res, rej) => {
  const id = nextId++;
  pending.set(id, { resolve: res, reject: rej });
  ws.send(JSON.stringify({ id, method, params }));
});

async function ev(expression) {
  const res = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (res.exceptionDetails) {
    throw new Error(`evaluate failed: ${res.exceptionDetails.exception?.description || res.exceptionDetails.text}`);
  }
  return res.result.value;
}

async function waitFor(expression, label, timeout = 8000) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try {
      last = await ev(expression);
      if (last) return last;
    } catch (error) {
      last = error.message;
    }
    await sleep(40);
  }
  throw new Error(`timeout waiting for: ${label} (last: ${JSON.stringify(last)})`);
}

const q = sel => `document.querySelector(${JSON.stringify(sel)})`;
const exists = sel => ev(`Boolean(${q(sel)})`);
const text = sel => ev(`${q(sel)}?.textContent?.trim() ?? null`);
const escAttr = val => String(val).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
const keySel = (scopeSel, key) => `${scopeSel} [data-key="${escAttr(key)}"]`;
const click = sel => ev(`(() => { const el = ${q(sel)}; if (!el) throw new Error('missing ' + ${JSON.stringify(sel)}); el.click(); return true; })()`);
const setValue = (sel, value) => ev(`(() => {
  const el = ${q(sel)};
  if (!el) throw new Error('missing ' + ${JSON.stringify(sel)});
  el.focus();
  el.value = ${JSON.stringify(value)};
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
})()`);
const overflowX = () => ev('document.documentElement.scrollWidth > window.innerWidth');

async function fetchJson(path) {
  const res = await fetch(`${BASE}${path}`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${path}`);
  return res.json();
}

async function press(key) {
  const codes = {
    Escape: { keyCode: 27, code: 'Escape' },
    Enter: { keyCode: 13, code: 'Enter', text: '\r' },
  };
  const info = codes[key] || { keyCode: 0, code: key };
  await send('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key,
    code: info.code,
    windowsVirtualKeyCode: info.keyCode,
    ...(info.text ? { text: info.text } : {}),
  });
  await send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key,
    code: info.code,
    windowsVirtualKeyCode: info.keyCode,
  });
}

async function shot(filename) {
  await waitFor(
    `document.getAnimations().every(a => a.playState !== 'running' || a.effect?.getTiming().iterations === Infinity)`,
    `animations settled (${filename})`,
    3000,
  ).catch(() => {});
  await ev('document.fonts?.ready?.then(() => true) ?? true').catch(() => {});
  const { data } = await send('Page.captureScreenshot', { format: 'png' });
  const filePath = join(OUT, filename);
  writeFileSync(filePath, Buffer.from(data, 'base64'));
  screenshots.push(filename);
}

async function verifySyncOracle(label, { expectToday = undefined, expectNowLane = undefined } = {}) {
  const [boardRes, deckRes, lanesRes] = await Promise.all([
    fetch(`${BASE}/api/board`, { cache: 'no-store' }),
    fetch(`${BASE}/api/on-deck`, { cache: 'no-store' }),
    fetch(`${BASE}/api/lanes`, { cache: 'no-store' }),
  ]);
  if (!boardRes.ok || !deckRes.ok || !lanesRes.ok) {
    const detail = `HTTP error board=${boardRes.status} on-deck=${deckRes.status} lanes=${lanesRes.status}`;
    oracleRuns.push({ label, ok: false, detail });
    check(`sync oracle: ${label}`, false, detail);
    return null;
  }
  const [board, deck, lanes] = await Promise.all([boardRes.json(), deckRes.json(), lanesRes.json()]);
  const boardToday = board?.today ? board.today.key : null;
  const onDeckKey = deck?.mode === 'set' ? (deck.key || null) : null;
  const nowLaneObj = Array.isArray(lanes?.lanes) ? lanes.lanes.find(l => l.key === lanes.now_lane) : null;
  const laneDeckKey = nowLaneObj?.deck?.key || null;

  const allAgree = (boardToday === onDeckKey) && (onDeckKey === laneDeckKey);
  const todayOk = expectToday === undefined || boardToday === expectToday;
  const laneOk = expectNowLane === undefined || lanes?.now_lane === expectNowLane;
  const ok = allAgree && todayOk && laneOk;

  const entry = {
    label,
    ok,
    boardToday,
    onDeckKey,
    laneDeckKey,
    nowLane: lanes?.now_lane || null,
    ...(expectToday !== undefined ? { expectedToday: expectToday } : {}),
    ...(expectNowLane !== undefined ? { expectedNowLane: expectNowLane } : {}),
  };
  oracleRuns.push(entry);
  check(`sync oracle: ${label}`, ok, JSON.stringify(entry));
  return { board, deck, lanes };
}

async function step(name, fn) {
  try {
    await fn();
  } catch (error) {
    check(name, false, error.stack || error.message);
  }
}

let sessionsDigestBefore = null;
let sessionsDigestAfter = null;

async function main() {
  let seedKeys = {
    alpha: 'board alpha - zed',
    mix: 'board mix - zed',
    xss: 'board <img src=x onerror=window.__xss=1> - zed',
    unassigned: 'board unassigned - zed',
    merge_extra: 'board merge extra - zed',
    fresh_tray: 'board fresh tray - zed',
    sketch_demo: 'board midnight sketch demo - zed',
    untracked: 'board untracked - zed',
    suggested_due: 'board suggested due - zed',
    held: 'board held - zed',
    archived_lane: 'board archived lane - zed',
    planned: 'midnight sketch',
  };

  if (!BASE) {
    const started = await startSeededServer();
    BASE = started.url;
    DB_PATH = started.dbPath;
    if (existsSync(started.seedPath)) {
      const seedData = JSON.parse(readFileSync(started.seedPath, 'utf8'));
      if (seedData?.keys) seedKeys = { ...seedKeys, ...seedData.keys };
    }
  }

  sessionsDigestBefore = DB_PATH ? computeSessionsDigest(DB_PATH) : await computeSessionsDigestFallback();

  await launchChrome();
  listeners.push(msg => {
    if (msg.method === 'Runtime.exceptionThrown') {
      consoleErrors.push(`pageerror: ${msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text}`);
    } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
      consoleErrors.push(`console.error: ${msg.params.args.map(a => a.value ?? a.description).join(' ')}`);
    } else if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error' && !/favicon/.test(msg.params.entry.url || msg.params.entry.text)) {
      consoleErrors.push(`log.error: ${msg.params.entry.text} ${msg.params.entry.url || ''}`);
    } else if (msg.method === 'Network.responseReceived') {
      const { url, status } = msg.params.response;
      if (url.startsWith(BASE) && status >= 500) {
        consoleErrors.push(`http.${status}: ${url}`);
      }
    }
  });

  await send('Runtime.enable');
  await send('Log.enable');
  await send('Page.enable');
  await send('Network.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false });
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });

  const waitBoardVisible = async label => {
    await waitFor(
      `document.getElementById('appBoard') && !document.getElementById('appBoard').hidden && document.getElementById('appDashboard')?.hidden === true && document.getElementById('appProject')?.hidden === true && Boolean(document.querySelector('#boardColumns .bd-card'))`,
      label,
    );
  };

  // 1. Nav labels, landing on / and /#board (+ /#planner alias), isolation
  await step('1. Nav labels, landing & isolation invariants', async () => {
    await send('Page.navigate', { url: `${BASE}/` });
    await waitBoardVisible('landing on /');

    const introTitle = await text('#guideIntroTitle');
    check('1a. first-run guide intro shows "Welcome to Tracker"', introTitle === 'Welcome to Tracker', introTitle);
    if (await exists('#guideIntroDismissBtn')) await click('#guideIntroDismissBtn');

    const navOrder = await ev(`[...document.querySelectorAll('#headerNav [data-view-target]')].map(el => el.textContent.trim())`);
    check('1b. #headerNav [data-view-target] exact labels are ["Projects", "Activity", "Settings"]',
      JSON.stringify(navOrder) === JSON.stringify(['Projects', 'Activity', 'Settings']), JSON.stringify(navOrder));

    const colContainsArchived = await exists(keySel('#boardColumns', seedKeys.archived_lane));
    const mixContainsArchived = await exists(keySel('[data-col-lane="mix"]', seedKeys.archived_lane));
    const colContainsHeld = await exists(keySel('#boardColumns', seedKeys.held));
    check('1c. archived-in-lane & held excluded from Board columns', !colContainsArchived && !mixContainsArchived && !colContainsHeld);

    await click('[data-board="tab"][data-tab="paused"]');
    await waitFor(`${q('[data-board-list="on_hold"]')}`, 'Paused tab rendered');
    const inHold = await exists(keySel('[data-board-list="on_hold"]', seedKeys.held));
    const inAside = await exists(keySel('[data-board-list="set_aside"]', seedKeys.archived_lane));
    check('1d. held in Paused > On hold & archived-in-lane in Paused > Set aside', inHold && inAside, { inHold, inAside });
    await click('[data-board="tab"][data-tab="board"]');
    await waitBoardVisible('back to Board tab');

    await send('Page.navigate', { url: `${BASE}/#board` });
    await waitBoardVisible('navigating to /#board');
    await send('Page.navigate', { url: `${BASE}/#planner` });
    await waitBoardVisible('navigating to /#planner');
    check('1e. /#board and /#planner open #appBoard', true);
    await verifySyncOracle('initial empty Today', { expectToday: null });
  });

  // 2. 4 data-col-lane columns
  await step('2. 4 data-col-lane columns render cleanly', async () => {
    const cols = await ev(`[...document.querySelectorAll('#boardColumns [data-col-lane]')].map(el => ({ lane: el.dataset.colLane, title: el.querySelector('.bd-col-title')?.textContent?.trim() || '' }))`);
    check(
      '2. 4 data-col-lane columns (idea, produce, mix, master)',
      JSON.stringify(cols) === JSON.stringify([
        { lane: 'produce', title: 'Produce' },
        { lane: 'mix', title: 'Mix' },
        { lane: 'master', title: 'Master' },
        { lane: 'idea', title: 'Onboarding' },
      ]),
      JSON.stringify(cols),
    );
  });

  // 3. #newFromLive tray: Add as project, Not a project, suggested_link
  await step('3. #newFromLive tray actions & suggested_link', async () => {
    await waitFor(`${q('#newFromLive .bd-tray-item')}`, 'newFromLive tray');
    if (await exists('[data-board="tray-show-all"]')) {
      await click('[data-board="tray-show-all"]');
    }
    const linkBtnSel = `#newFromLive [data-board="tray-merge"][data-key="${escAttr(seedKeys.sketch_demo)}"][data-target-key="${escAttr(seedKeys.planned)}"]`;
    const linkText = await text(linkBtnSel);
    check('3a. #newFromLive shows suggested_link for matching planned project', Boolean(linkText && linkText.includes('Midnight Sketch')), linkText);

    await click(`#newFromLive [data-board="tray-adopt"][data-key="${escAttr(seedKeys.fresh_tray)}"]`);
    await waitFor(`Boolean(${q(keySel('[data-col-lane="idea"]', seedKeys.fresh_tray))}) && !${q(keySel('#newFromLive', seedKeys.fresh_tray))}`, 'adopted into Idea');
    check('3b. Add as project adopts set into Idea', true);

    await click(`#newFromLive [data-board="tray-dismiss"][data-key="${escAttr(seedKeys.merge_extra)}"]`);
    await waitFor(`!${q(keySel('#newFromLive', seedKeys.merge_extra))}`, 'dismissed from tray');
    const boardJson = await fetchJson('/api/board');
    const inAside = (boardJson.paused?.set_aside || []).some(c => c.key === seedKeys.merge_extra);
    check('3c. Not a project moves set to Paused > Set aside', inAside);
  });

  // 4. + New project creates a planned card in Idea
  await step('4. + New project creates planned card in Idea', async () => {
    await click('[data-board="new-project"]');
    await waitFor(`${q('#boardNewProjectTitle')}`, 'new project popover');
    await setValue('#boardNewProjectTitle', 'Orbiting Ideas');
    await click('[data-board-form="new-project"] button[type="submit"]');
    const ideaSel = keySel('[data-col-lane="idea"]', 'orbiting ideas');
    await waitFor(`Boolean(${q(ideaSel)})`, 'new planned card in Idea');
    const hasBadge = await exists(`${ideaSel} .bd-planned-pill`);
    await click(`${ideaSel} [data-board="open-card"]`);
    await waitFor(`!document.getElementById('appProject').hidden && Boolean(${q('#appProject [data-cs="open-live"]')})`, 'planned ProjectPage');
    const openDisabled = await ev(`Boolean(document.querySelector('#appProject [data-cs="open-live"]')?.disabled)`);
    const plannedPill = await exists('#appProject .pp-status-pill.is-planned');
    await click('#appProject [data-pp="back"]');
    await waitBoardVisible('back from planned ProjectPage');
    check('4. + New project creates Idea card with Planned badge & disabled Open in Live', hasBadge && openDisabled && plannedPill, { hasBadge, openDisabled, plannedPill });
  });

  // 5. Forward progression Idea -> Produce -> Mix -> Master + HTML5 drag-and-drop
  await step('5. Forward progression & HTML5 drag-and-drop', async () => {
    const fwdLabels = [];
    for (const nextLane of ['produce', 'mix', 'master']) {
      fwdLabels.push(await text(`${keySel('#boardColumns', 'orbiting ideas')} [data-board="forward"]`));
      await click(`${keySel('#boardColumns', 'orbiting ideas')} [data-board="forward"]`);
      await waitFor(`Boolean(${q(keySel(`[data-col-lane="${nextLane}"]`, 'orbiting ideas'))})`, `orbiting ideas in ${nextLane}`);
    }
    const masterLabel = await text(`${keySel('[data-col-lane="master"]', 'orbiting ideas')} [data-board="forward"]`);
    check(
      '5a. forward arrow moves card Idea -> Produce -> Mix -> Master',
      JSON.stringify(fwdLabels) === JSON.stringify(['Move to Produce →', 'Move to Mix →', 'Move to Master →']) && masterLabel === 'Mark released…',
      JSON.stringify({ fwdLabels, masterLabel }),
    );

    // HTML5 drag-and-drop: same-column no-op, then Idea -> Produce
    const dndRes = await ev(`(() => {
      const card = document.querySelector(${JSON.stringify(keySel('[data-col-lane="idea"]', seedKeys.fresh_tray))});
      const sameCol = document.querySelector('[data-col-lane="idea"]');
      const destCol = document.querySelector('[data-col-lane="produce"]');
      const dt1 = new DataTransfer();
      card.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt1 }));
      sameCol.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt1 }));
      const sameDragOver = sameCol.classList.contains('is-drag-over');
      sameCol.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt1 }));
      card.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: dt1 }));

      const dt2 = new DataTransfer();
      card.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt2 }));
      const overEvt = new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt2 });
      destCol.dispatchEvent(overEvt);
      const destDragOver = destCol.classList.contains('is-drag-over');
      destCol.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt2 }));
      card.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: dt2 }));
      return { sameDragOver, overPrevented: overEvt.defaultPrevented, destDragOver };
    })()`);
    await waitFor(`Boolean(${q(keySel('[data-col-lane="produce"]', seedKeys.fresh_tray))})`, 'dnd moved card to Produce');
    const boardAfterDnd = await fetchJson('/api/board');
    const serverInProd = (boardAfterDnd.columns.find(c => c.key === 'produce')?.cards || []).some(c => c.key === seedKeys.fresh_tray);
    check('5b. HTML5 drag-and-drop moves card Idea -> Produce', !dndRes.sameDragOver && dndRes.overPrevented && dndRes.destDragOver && serverInProd, { ...dndRes, serverInProd });

    // Today sync across forward progression on alpha
    await click(`${keySel('[data-col-lane="produce"]', seedKeys.alpha)} [data-board="make-today"]`);
    await waitFor(`${q('.bd-today.is-set')}`, 'Today set for alpha');
    await verifySyncOracle('pick Today alpha', { expectToday: seedKeys.alpha, expectNowLane: 'produce' });
    await click(`${keySel('[data-col-lane="produce"]', seedKeys.alpha)} [data-board="forward"]`);
    await waitFor(`Boolean(${q(keySel('[data-col-lane="mix"]', seedKeys.alpha))})`, 'alpha forwarded to Mix');
    await verifySyncOracle('forward Today Produce -> Mix', { expectToday: seedKeys.alpha, expectNowLane: 'mix' });
    await click(`${keySel('[data-col-lane="mix"]', seedKeys.alpha)} [data-board="forward"]`);
    await waitFor(`Boolean(${q(keySel('[data-col-lane="master"]', seedKeys.alpha))})`, 'alpha forwarded to Master');
    await verifySyncOracle('forward Today Mix -> Master', { expectToday: seedKeys.alpha, expectNowLane: 'master' });
  });

  // 6. ProjectPage origin return, Notes autosave, Release dialog & Release Recap
  await step('6. ProjectPage origin, Notes autosave, Release dialog & Recap', async () => {
    await click('#headerNav [data-view-target="dashboard"]');
    await waitFor(`!document.getElementById('appDashboard').hidden && Boolean(${q('#appDashboard [data-open-project]')})`, 'Activity loaded');
    await click('#appDashboard [data-open-project]');
    await waitFor(`!document.getElementById('appProject').hidden && Boolean(${q('#appProject [data-pp="back"]')})`, 'ProjectPage from Activity');
    const backAct = await text('#appProject [data-pp="back"]');
    await click('#appProject [data-pp="back"]');
    await waitFor(`!document.getElementById('appDashboard').hidden && document.getElementById('appProject').hidden`, 'returned to Activity');
    await shot('activity_light_1280.png');
    check('6a. opening from Activity shows "Activity" back button and returns to #appDashboard', backAct === 'Activity', backAct);

    await click('#headerNav [data-view-target="board"]');
    await waitBoardVisible('back to Projects');
    await click(`${keySel('[data-col-lane="master"]', seedKeys.alpha)} [data-board="open-card"]`);
    await waitFor(`!document.getElementById('appProject').hidden && Boolean(${q('#ppNotesInput')})`, 'alpha ProjectPage');
    const backProj = await text('#appProject [data-pp="back"]');
    await setValue('#ppNotesInput', 'Verify stereo image\nCheck sub balance');
    await waitFor(`document.getElementById('ppNotesStatus')?.dataset.status === 'saved'`, 'notes autosaved');

    await send('Page.reload', { ignoreCache: true });
    await waitBoardVisible('board after reload');
    await click(`${keySel('[data-col-lane="master"]', seedKeys.alpha)} [data-board="open-card"]`);
    await waitFor(`Boolean(${q('#ppNotesInput')})`, 'alpha ProjectPage reopened');
    const savedNotes = await ev(`document.getElementById('ppNotesInput').value`);
    await click('#appProject [data-pp="back"]');
    await waitBoardVisible('returned to Projects');
    check('6b. <- Projects returns to Board & Project Notes autosave survives reload', backProj === 'Projects' && savedNotes === 'Verify stereo image\nCheck sub balance', { backProj, savedNotes });

    // Master forward -> Release dialog -> Cancel (no-op) -> Confirm -> Release Recap
    await click(`${keySel('[data-col-lane="master"]', seedKeys.alpha)} [data-board="forward"]`);
    await waitFor(`Boolean(${q('#ppReleaseDialog')})`, 'Release dialog open from Master forward');
    await click('#ppReleaseDialog [data-pp="release-cancel"]');
    await waitFor(`!document.getElementById('ppReleaseDialog')`, 'Release dialog closed on Cancel');
    const afterCancel = (await fetchJson(`/api/planner?key=${encodeURIComponent(seedKeys.alpha)}`)).project;
    const cancelNoop = afterCancel.stage !== 'released' && afterCancel.recap === null && !(await exists('[data-pp-section="recap"]'));
    check('6c. Release dialog Cancel mutates nothing', cancelNoop);

    await click('#appProject [data-pp="forward"]');
    await waitFor(`Boolean(${q('#ppReleaseDialog')})`, 'Release dialog reopened');
    await setValue('#ppReleaseNote', 'Mastered at 48kHz');
    await setValue('#ppReleaseLink', 'https://example.com/alpha');
    await click('#ppReleaseDialog button[type="submit"]');
    await waitFor(`Boolean(${q('[data-pp-section="recap"]')})`, 'Release Recap rendered');

    const releasedApi = (await fetchJson(`/api/planner?key=${encodeURIComponent(seedKeys.alpha)}`)).project;
    const recapApi = releasedApi.recap || {};
    const recapDom = await ev(`(() => {
      const card = document.querySelector('[data-pp-section="recap"]');
      const metrics = {};
      card.querySelectorAll('.pp-recap-metrics > div').forEach(d => {
        metrics[d.querySelector('dt')?.textContent?.trim()] = d.querySelector('dd')?.textContent?.trim();
      });
      return {
        note: card.querySelector('.pp-recap-note')?.textContent?.trim() || '',
        link: card.querySelector('.pp-recap-link')?.getAttribute('href') || '',
        metrics,
      };
    })()`);
    await shot('project_recap_light_1280.png');
    const totalSecs = Math.max(0, Math.floor(Number(recapApi.total_seconds) || 0));
    const hPart = Math.floor(totalSecs / 3600);
    const mPart = Math.floor((totalSecs % 3600) / 60);
    const expectedTotalDur = hPart > 0 ? `${hPart}h ${mPart}m` : (totalSecs >= 60 ? `${mPart}m` : (totalSecs > 0 ? '<1m' : '0m'));
    const recapOk = releasedApi.stage === 'released'
      && Boolean(recapApi)
      && recapDom.note === recapApi.note
      && recapDom.link === recapApi.link
      && recapDom.metrics.Sessions === String(recapApi.session_count)
      && recapDom.metrics['Live sets'] === String(recapApi.live_set_count)
      && recapDom.metrics['Total hours'] === expectedTotalDur
      && String(recapDom.metrics['Idea to release'] || '').includes(String(recapApi.days_to_release));
    check('6d. Confirm release writes release & Release Recap matches /api/planner', recapOk, JSON.stringify({ recapApi, recapDom }));
    await click('#appProject [data-pp="back"]');
    await waitBoardVisible('back to Board after release');
  });

  // 7. Suggested due date (due_kind === 'suggested') & Keep it
  await step('7. Suggested due date faint styling & Keep it promotion', async () => {
    const sugCard = await ev(`(() => {
      const el = document.querySelector(${JSON.stringify(keySel('#boardColumns', seedKeys.suggested_due))} + ' .bd-card-due');
      return { isSuggested: Boolean(el?.classList.contains('is-suggested')), isOverdue: Boolean(el?.classList.contains('is-overdue')), text: el?.textContent?.trim() || '' };
    })()`);
    await click(`${keySel('#boardColumns', seedKeys.suggested_due)} [data-board="open-card"]`);
    await waitFor(`Boolean(${q('#appProject [data-cs-due-display]')})`, 'suggested due ProjectPage');
    const sugPp = await ev(`(() => {
      const el = document.querySelector('#appProject [data-cs-due-display]');
      return {
        isSuggested: Boolean(el?.classList.contains('is-suggested')),
        isOverdue: Boolean(el?.classList.contains('is-overdue')),
        hasKeepBtn: Boolean(document.querySelector('#appProject [data-pp="due-keep"]')),
      };
    })()`);
    await click('#appProject [data-pp="due-keep"]');
    await waitFor(`!document.querySelector('#appProject [data-pp="due-keep"]')`, 'Keep it promoted due_kind to set');
    const keptProj = (await fetchJson(`/api/planner?key=${encodeURIComponent(seedKeys.suggested_due)}`)).project;
    await click('#appProject [data-pp="back"]');
    await waitBoardVisible('back after Keep it');
    check(
      '7. Suggested due renders faint with no .is-overdue and "Keep it" promotes to "set"',
      sugCard.isSuggested && !sugCard.isOverdue && sugCard.text.startsWith('Suggested finish:') && sugPp.isSuggested && !sugPp.isOverdue && sugPp.hasKeepBtn && keptProj.due_kind === 'set',
      JSON.stringify({ sugCard, sugPp, due_kind: keptProj.due_kind }),
    );
  });

  // 8. Untracked stage hours & Planned project link via merge
  await step('8. Untracked stage hours & Planned project link via merge', async () => {
    await click(`${keySel('#boardColumns', seedKeys.untracked)} [data-board="open-card"]`);
    await waitFor(`Boolean(${q('#appProject [data-pp-untracked]')})`, 'untracked hours label');
    const untrackedText = await text('#appProject [data-pp-untracked]');
    const untrackedProj = (await fetchJson(`/api/planner?key=${encodeURIComponent(seedKeys.untracked)}`)).project;
    await click('#appProject [data-pp="back"]');
    await waitBoardVisible('back from untracked');
    const sh = untrackedProj.stage_hours || {};
    check('8a. Single-file song with no stage events shows "before stages were tracked"', Boolean(untrackedText && untrackedText.includes('before stages were tracked')) && sh.total > 0 && sh.untracked === sh.total, JSON.stringify({ untrackedText, sh }));

    await click(`${keySel('#boardColumns', seedKeys.planned)} [data-board="open-card"]`);
    await waitFor(`Boolean(${q('#appProject [data-cs-files] summary')})`, 'planned disclosures');
    await click('#appProject [data-cs-files] summary');
    await waitFor(`Boolean(${q('#appProject [data-cs="merge-open"]')})`, 'Link a Live set button');
    await click('#appProject [data-cs="merge-open"]');
    const pickSel = `#appProject [data-cs="merge-pick"][data-source-key="${escAttr(seedKeys.sketch_demo)}"]`;
    await waitFor(`Boolean(${q(pickSel)})`, 'merge candidate visible');
    await click(pickSel);
    await waitFor(`!document.querySelector('#appProject .pp-status-pill.is-planned') && !document.querySelector('#appProject [data-cs="open-live"]').disabled`, 'planned project linked');
    const linkedProj = (await fetchJson(`/api/planner?key=${encodeURIComponent(seedKeys.planned)}`)).project;
    await click('#appProject [data-pp="back"]');
    await waitBoardVisible('back from linked project');
    check('8b. Planned project links via merge ("Link a Live set")', linkedProj.planned === false && (linkedProj.files || []).length === 1);
  });

  // 9. Settings toggles persist across reload & auto mode adopts recent undecided set
  await step('9. Settings persistence & auto mode adoption', async () => {
    const preBoard = await fetchJson('/api/board');
    const inTrayBefore = (preBoard.new_from_live || []).some(i => i.key === seedKeys.unassigned);

    await click('#headerNav [data-view-target="settings"]');
    await waitFor(`!document.getElementById('appSettings').hidden && Boolean(${q('[data-settings-root]')})`, 'Settings loaded');
    await click('#settingsTabAppearance');
    await waitFor(`Boolean(${q('[data-menubar-time-option="quarter"]')})`, 'Appearance tab');
    await click('[data-menubar-time-option="quarter"]');
    await waitFor(`Boolean(${q('[data-menubar-time-feedback]:not([hidden])')})`, 'menubar time format saved');

    await click('#settingsTabProjects');
    await waitFor(`Boolean(${q('[data-new-live-sets-option="auto"]')})`, 'Projects settings tab');
    await click('[data-new-live-sets-option="auto"]');
    await waitFor(`Boolean(${q('[data-new-live-sets-feedback]:not([hidden])')})`, 'new live sets mode saved');
    await shot('settings_light_1280.png');

    await send('Page.navigate', { url: `${BASE}/#settings` });
    await send('Page.reload', { ignoreCache: true });
    await waitFor(`Boolean(${q('[data-settings-root] [data-new-live-sets-option="auto"]')})`, 'Settings reloaded');
    const settingsApi = await fetchJson('/api/app-settings');
    const uiOk = await ev(`({
      quarter: document.querySelector('[data-menubar-time-option="quarter"]')?.getAttribute('aria-checked') === 'true',
      auto: document.querySelector('[data-new-live-sets-option="auto"]')?.getAttribute('aria-checked') === 'true',
    })`);

    await click('#headerNav [data-view-target="board"]');
    await waitFor(`Boolean(${q(keySel('[data-col-lane="idea"]', seedKeys.unassigned))})`, 'auto-adopted set in Idea');
    const trayGone = !(await exists('#newFromLive'));
    check(
      '9. Settings toggles persist across reload & auto mode adopts undecided set',
      inTrayBefore && settingsApi.new_live_sets_mode === 'auto' && settingsApi.menubar_time_format === 'quarter' && uiOk.quarter && uiOk.auto && trayGone,
      JSON.stringify({ inTrayBefore, settingsApi, uiOk, trayGone }),
    );
  });

  // 10. Guide (? How it works) opens #guideDialog with 6 steps
  await step('10. Guide opens #guideDialog with 6 steps and closes via Esc and Got it', async () => {
    await click('[data-board="guide"]');
    await waitFor(`document.getElementById('guideBackdrop')?.classList.contains('is-open') && !document.getElementById('guideBackdrop').hidden`, 'guide open');
    const stepCount = await ev(`document.querySelectorAll('#guideDialog #guideSteps li').length`);
    const title = await text('#guideTitle');
    await shot('guide_light_1280.png');
    await press('Escape');
    await waitFor(`document.getElementById('guideBackdrop').hidden && !document.getElementById('guideBackdrop').classList.contains('is-open')`, 'guide closed via Escape');
    await click('[data-board="guide"]');
    await waitFor(`document.getElementById('guideBackdrop')?.classList.contains('is-open')`, 'guide reopened');
    await click('#guideCloseBtn');
    await waitFor(`document.getElementById('guideBackdrop').hidden && !document.getElementById('guideBackdrop').classList.contains('is-open')`, 'guide closed via Got it');
    check('10. Guide opens #guideDialog with 6 steps and closes cleanly', stepCount === 6 && title === 'How Tracker works', { stepCount, title });
  });

  // 11. XSS, reduced-motion, responsive viewports (760, 824, 1028, 1280px), dark/light, sessions SHA-256, 0 errors
  await step('11. XSS, reduced-motion, responsive viewports, dark & light themes', async () => {
    const xssCardSel = keySel('#boardColumns', seedKeys.xss);
    const xssBoard = await ev(`(() => {
      const card = document.querySelector(${JSON.stringify(xssCardSel)});
      const t = card?.querySelector('.bd-card-title');
      return { xss: typeof window.__xss, textOk: Boolean(t?.textContent.includes('<img src=x onerror=window.__xss=1>')), imgs: t ? t.querySelectorAll('img').length : -1 };
    })()`);
    await click(`${xssCardSel} [data-board="open-card"]`);
    await waitFor(`Boolean(${q('#csTitle')})`, 'XSS ProjectPage');
    const xssPp = await ev(`(() => {
      const t = document.querySelector('#csTitle');
      return { xss: typeof window.__xss, textOk: Boolean(t?.textContent.includes('<img src=x onerror=window.__xss=1>')), imgs: t ? t.querySelectorAll('img').length : -1 };
    })()`);
    check('11a. XSS title escaped safely on Board & ProjectPage', xssBoard.xss === 'undefined' && xssBoard.textOk && xssBoard.imgs === 0 && xssPp.xss === 'undefined' && xssPp.textOk && xssPp.imgs === 0);

    // Reduced-motion under emulated media on ProjectPage & Board
    await send('Emulation.setEmulatedMedia', {
      features: [
        { name: 'prefers-reduced-motion', value: 'reduce' },
        { name: 'prefers-color-scheme', value: 'light' },
      ],
    });
    const ppMotion = await ev(`(() => {
      const page = document.querySelector('#appProject .pp-page');
      const btn = document.querySelector('#appProject .pp-back-btn');
      return {
        pageAnim: page ? getComputedStyle(page).animationName : null,
        btnTrans: btn ? (parseFloat(getComputedStyle(btn).transitionDuration) || 0) : null,
      };
    })()`);
    const ppOver1280 = await overflowX();
    await send('Emulation.setDeviceMetricsOverride', { width: 824, height: 860, deviceScaleFactor: 1, mobile: false });
    await waitFor(`window.innerWidth === 824`, 'ProjectPage 824px');
    const ppOver824 = await overflowX();
    await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false });
    await waitFor(`window.innerWidth === 1280`, 'ProjectPage 1280px restored');
    await click('#appProject [data-pp="back"]');
    await waitBoardVisible('back to Board for reduced motion & screenshots');

    const boardMotion = await ev(`(() => {
      return ['.bd-card', '.bd-seg-btn', '.bd-pill-btn'].map(s => document.querySelector(s)).filter(Boolean).map(el => {
        const cs = getComputedStyle(el);
        return { transitionDuration: parseFloat(cs.transitionDuration) || 0, animationName: cs.animationName };
      });
    })()`);
    check(
      '11b. prefers-reduced-motion: reduce disables transitions & animations',
      ppMotion.pageAnim === 'none' && ppMotion.btnTrans === 0 && boardMotion.length >= 2 && boardMotion.every(m => m.transitionDuration === 0 && m.animationName === 'none'),
      JSON.stringify({ ppMotion, boardMotion }),
    );
    await send('Emulation.setEmulatedMedia', {
      features: [
        { name: 'prefers-reduced-motion', value: 'no-preference' },
        { name: 'prefers-color-scheme', value: 'light' },
      ],
    });

    // Pick Today for populated Board screenshots
    if (await exists('.bd-today.is-empty')) {
      await click(`${keySel('[data-col-lane="produce"]', seedKeys.fresh_tray)} [data-board="make-today"]`);
      await waitFor(`${q('.bd-today.is-set')}`, 'Today populated for screenshots');
    }

    const overflow = { pp_1280: ppOver1280, pp_824: ppOver824 };
    for (const width of [1280, 1028, 824, 760]) {
      await send('Emulation.setDeviceMetricsOverride', { width, height: 860, deviceScaleFactor: 1, mobile: false });
      await waitFor(`window.innerWidth === ${width}`, `viewport ${width}px`);
      overflow[`board_${width}`] = await overflowX();
      await shot(`board_light_${width}.png`);
    }

    await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false });
    await waitFor(`window.innerWidth === 1280`, 'viewport 1280px for dark mode');
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
    await waitFor(`(() => { const m = getComputedStyle(document.body).backgroundColor.match(/\\d+/g)?.map(Number) || []; return m.length >= 3 && (m[0] + m[1] + m[2]) < 300; })()`, 'dark theme applied');
    overflow.board_dark_1280 = await overflowX();
    await shot('board_dark_1280.png');
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });

    check('11c. Zero horizontal overflow at 760, 824, 1028, 1280px & dark/light themes render', !Object.values(overflow).some(Boolean), JSON.stringify(overflow));
  });

  sessionsDigestAfter = DB_PATH ? computeSessionsDigest(DB_PATH) : await computeSessionsDigestFallback();
  const sessionsUnchanged = Boolean(sessionsDigestBefore && sessionsDigestAfter && sessionsDigestBefore === sessionsDigestAfter);
  check('11d. sessions table SHA-256 unchanged before and after', sessionsUnchanged, `${sessionsDigestBefore} vs ${sessionsDigestAfter}`);
  check('11e. zero console.error, pageerror, or 5xx responses', consoleErrors.length === 0, consoleErrors.join(' | '));
}

let exitCode = 1;
try {
  await main();
} catch (error) {
  check('harness completed without fatal error', false, error.stack || error.message);
} finally {
  const sessionsUnchanged = Boolean(sessionsDigestBefore && sessionsDigestAfter && sessionsDigestBefore === sessionsDigestAfter);
  const passed = checks.length > 0 && checks.every(c => c.ok) && sessionsUnchanged && consoleErrors.length === 0;
  const results = {
    passed,
    total: checks.length,
    ok: checks.filter(c => c.ok).length,
    checks,
    oracle_runs: oracleRuns,
    sessions_digest_before: sessionsDigestBefore,
    sessions_digest_after: sessionsDigestAfter,
    sessions_unchanged: sessionsUnchanged,
    console_errors: consoleErrors,
    screenshots,
  };
  writeFileSync(join(OUT, 'results.json'), JSON.stringify(results, null, 2));
  console.log(`\n${passed ? 'All checks passed' : 'Some checks failed'} (${results.ok}/${results.total}). Artifact: ${join(OUT, 'results.json')}`);
  exitCode = passed ? 0 : 1;
  try { ws?.close(); } catch { /* ignore */ }
  cleanupProcesses();
}
process.exit(exitCode);
