/* Projects board view: Today's Focus hero, Due Today strip, New from Live tray,
   release covers (Produce, Mix, Master) with the Onboarding queue (Idea + New from Live) below, List view, Paused & Released shelves.
   Mounts into #boardRoot (inside #appBoard) and exposes window.Board = { show, refresh, syncLiveSongKey }.

   UI failure modes guarded by this module:
   1. Drop on the same column is a no-op (no network request or flicker).
   2. A failed move or advance rolls back the optimistic UI state and surfaces an error toast.
   3. Forward progression at Master opens the full ProjectPage release flow instead of advancing past Master.
   4. Planned cards with zero Live files show a quiet "Planned" badge and never expose broken Open buttons.
   5. Suggested due dates (due_kind === 'suggested') render as faint "Suggested: ..." and are never styled overdue red.
   6. Keyboard-accessible Move menu and one-tap forward button provide complete non-drag alternatives.
   7. All user-provided strings (titles, tasks, notes, hold reasons, link targets) are HTML-escaped via esc().
*/
window.Board = (() => {
  'use strict';

  const esc = value => typeof escapeHtml === 'function'
    ? escapeHtml(String(value ?? ''))
    : String(value ?? '').replace(/[&<>"']/g, c => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
      }[c]));

  const DEFAULT_COLUMNS = [
    { key: 'idea', label: 'Onboarding', cards: [] },
    { key: 'produce', label: 'Produce', cards: [] },
    { key: 'mix', label: 'Mix', cards: [] },
    { key: 'master', label: 'Master', cards: [] },
  ];

  const COLUMN_KEYS = ['idea', 'produce', 'mix', 'master'];

  // The board shows the 'idea' column as Onboarding: songs waiting to become releases.
  const LANE_LABELS = {
    idea: 'Onboarding',
    produce: 'Produce',
    mix: 'Mix',
    master: 'Master',
  };

  const STAGE_LABELS = {
    idea: 'Idea',
    production: 'Production',
    recording: 'Recording',
    mixing: 'Mixing',
    mastering: 'Mastering',
    released: 'Released',
  };

  const FORWARD_MAP = {
    idea: { column: 'produce', stage: 'production', label: 'Move to Produce \u2192' },
    produce: { column: 'mix', stage: 'mixing', label: 'Move to Mix \u2192' },
    mix: { column: 'master', stage: 'mastering', label: 'Move to Master \u2192' },
    master: { column: 'released', stage: 'released', label: 'Mark released\u2026' },
  };

  const TABS = [
    { key: 'board', label: 'Active', countKey: 'board' },
    { key: 'paused', label: 'Paused', countKey: 'paused' },
    { key: 'released', label: 'Released', countKey: 'released' },
  ];

  const ONBOARDING_PREVIEW = 6;

  const TRAY_COLLAPSED_KEY = 'ableton_tracker_new_live_collapsed_v1';

  function readTrayCollapsed() {
    try {
      return window.localStorage.getItem(TRAY_COLLAPSED_KEY) === '1';
    } catch {
      return false;
    }
  }

  function writeTrayCollapsed(collapsed) {
    try {
      window.localStorage.setItem(TRAY_COLLAPSED_KEY, collapsed ? '1' : '0');
    } catch {
      // Ignore storage errors (private mode, quota, disabled storage)
    }
  }

  const state = {
    model: null,
    error: '',
    busy: false,
    tab: 'board',
    activeMode: 'board', // 'board' | 'list'
    search: '',
    liveKey: '',
    editingTodayTask: false,
    trayCollapsed: readTrayCollapsed(),
    showAllOnboarding: false,
    showAllTray: false,
    otherSetsOpen: false,
    highlightedKey: '',
    dragKey: '',
    dragFromCol: '',
    popover: null, // { type, triggerSelector, key, lane, filter, activeIndex, titleDraft, dueDraft, error }
  };

  let root = null;
  let guideSlotEl = null;
  let mainEl = null;
  let popoverLayerEl = null;
  let fetchSeq = 0;
  let introRequested = false;
  let listenersBound = false;
  let highlightTimer = null;

  const liveSongKey = () => String(state.liveKey || window.__liveSongKey || '');

  function notify(message, action = null) {
    if (typeof toast === 'function') toast(message, action);
  }

  function laneLabel(lane) {
    const raw = String(lane ?? '').trim().toLowerCase();
    return LANE_LABELS[raw] || (raw ? raw.charAt(0).toUpperCase() + raw.slice(1) : '');
  }

  function stageLabel(stage) {
    const raw = String(stage ?? '').trim().toLowerCase();
    return STAGE_LABELS[raw] || (raw ? raw.charAt(0).toUpperCase() + raw.slice(1) : '');
  }

  function formatHours(seconds) {
    const secs = Math.max(0, Number(seconds) || 0);
    if (secs === 0) return '0h';
    const hrs = Math.round(secs / 360) / 10;
    return hrs === 0 ? '<0.1h' : `${hrs}h`;
  }

  function formatRecentTime(ts) {
    const sec = Number(ts) || 0;
    if (!sec) return '';
    const diffDays = Math.max(0, Math.floor((Date.now() / 1000 - sec) / 86400));
    if (diffDays === 0) return 'Today';
    if (diffDays === 1) return 'Yesterday';
    if (diffDays < 14) return `${diffDays}d ago`;
    const d = new Date(sec * 1000);
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }

  function formatShortDate(iso) {
    const raw = String(iso ?? '').trim();
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
    if (!match) return raw;
    const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
    if (Number.isNaN(date.getTime())) return raw;
    const opts = { month: 'short', day: 'numeric' };
    if (date.getFullYear() !== new Date().getFullYear()) opts.year = 'numeric';
    return date.toLocaleDateString(undefined, opts);
  }

  function isSuggestedDue(card) {
    return card?.due_kind === 'suggested';
  }

  function isOverdueCard(card) {
    return !isSuggestedDue(card) && Boolean(card?.overdue);
  }

  function formatDueLabel(card) {
    if (!card) return '';
    const due = String(card.due ?? '').trim();
    const dueIso = String(card.due_value ?? '').trim();
    if (!dueIso && (!due || /^no due date$/i.test(due))) return '';
    if (isSuggestedDue(card)) {
      if (due && /^suggested/i.test(due)) return due;
      if (dueIso) return `Suggested: ${formatShortDate(dueIso)}`;
      return due ? `Suggested: ${due}` : '';
    }
    if (due && !/^no due date$/i.test(due)) return due;
    if (!dueIso) return '';
    const formatted = formatShortDate(dueIso);
    return card.overdue ? `Overdue \u00b7 ${formatted}` : `Due ${formatted}`;
  }

  function getColumns(m) {
    const cols = Array.isArray(m?.columns) && m.columns.length ? m.columns : DEFAULT_COLUMNS;
    return cols.map(col => ({
      key: String(col?.key ?? ''),
      label: col?.key === 'idea' ? LANE_LABELS.idea : String(col?.label || laneLabel(col?.key) || ''),
      cards: Array.isArray(col?.cards) ? col.cards : [],
    }));
  }

  function allBoardCards(m) {
    return getColumns(m).flatMap(col => col.cards);
  }

  function getBoardCount(m) {
    if (typeof m?.counts?.board === 'number') return m.counts.board;
    return allBoardCards(m).length;
  }

  function getPausedLists(m) {
    const onHold = Array.isArray(m?.paused?.on_hold)
      ? m.paused.on_hold
      : (Array.isArray(m?.on_hold) ? m.on_hold : []);
    const setAside = Array.isArray(m?.paused?.set_aside) ? m.paused.set_aside : [];
    return { onHold, setAside };
  }

  function getReleasedList(m) {
    if (Array.isArray(m?.released)) return m.released;
    return Array.isArray(m?.done) ? m.done : [];
  }

  function allActiveProjects(m) {
    const seen = new Set();
    const out = [];
    for (const card of [...allBoardCards(m), ...(Array.isArray(m?.not_on_board) ? m.not_on_board : [])]) {
      const key = String(card?.key ?? '');
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push(card);
    }
    return out;
  }

  function findCard(key) {
    const target = String(key ?? '');
    if (!target || !state.model) return null;
    const m = state.model;
    const { onHold, setAside } = getPausedLists(m);
    const pool = [
      m.today,
      ...allBoardCards(m),
      ...(Array.isArray(m.not_on_board) ? m.not_on_board : []),
      ...onHold,
      ...setAside,
      ...getReleasedList(m),
      ...(Array.isArray(m.on_hold) ? m.on_hold : []),
      ...(Array.isArray(m.done) ? m.done : []),
    ];
    return pool.find(item => item && String(item.key) === target) || null;
  }

  function getTodaySuggestions(m) {
    const seen = new Set();
    const out = [];
    const cols = getColumns(m);
    const nowLane = String(m?.now_lane ?? '');
    const orderedCols = nowLane
      ? [...cols.filter(c => c.key === nowLane), ...cols.filter(c => c.key !== nowLane)]
      : cols;

    for (const col of orderedCols) {
      for (const card of col.cards) {
        if (!card?.is_deck || !card.key || seen.has(card.key)) continue;
        seen.add(card.key);
        out.push({
          key: card.key,
          title: card.title,
          lane: card.lane || col.key,
          stage: card.stage,
          seconds: card.seconds,
          due_value: card.due_value,
        });
      }
    }

    for (const sug of Array.isArray(m?.suggestions) ? m.suggestions : []) {
      const key = String(sug?.key ?? '');
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push(sug);
    }

    return out.slice(0, 6);
  }

  function matchesSearch(card, query) {
    if (!query) return true;
    const haystack = [
      card?.title,
      card?.next_task,
      card?.lane,
      card?.column,
      card?.stage,
      card?.hold_reason,
      card?.release_info?.artist,
      card?.release_info?.style,
    ].filter(Boolean).join(' ').toLowerCase();
    return haystack.includes(query);
  }

  function isBusy() {
    if (state.busy || state.editingTodayTask || state.popover || state.dragKey) return true;
    const active = document.activeElement;
    if (!root || !active || !root.contains(active)) return false;
    return /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName);
  }

  function maybeShowIntro() {
    if (introRequested || !guideSlotEl) return;
    if (typeof window.Guide?.maybeShowIntro === 'function') {
      introRequested = true;
      window.Guide.maybeShowIntro(guideSlotEl);
    }
  }

  function availableColumns(card) {
    if (!card?.work_type) return COLUMN_KEYS;
    const roles = card.work_type.split(' + ');
    return COLUMN_KEYS.filter(col => roles.includes({idea:'Song', produce:'Song', mix:'Mix', master:'Master'}[col]));
  }

  function openProjectPage(key, opts = {}) {
    if (!key) return;
    const card = findCard(key);
    const fallbackName = opts.fallbackName || card?.title || '';
    if (window.ProjectPage?.open) {
      window.ProjectPage.open(key, {
        from: opts.from || 'board',
        fallbackName,
        openRelease: Boolean(opts.openRelease),
      });
    } else if (window.CardSheet?.open) {
      window.CardSheet.open(key, fallbackName);
    }
  }

  function cloneModel(m) {
    try {
      return JSON.parse(JSON.stringify(m));
    } catch {
      return null;
    }
  }

  function applyOptimisticMove(key, targetCol) {
    if (!state.model || !COLUMN_KEYS.includes(targetCol)) return;
    const cols = getColumns(state.model);
    let movedCard = null;
    for (const col of cols) {
      const idx = col.cards.findIndex(c => String(c?.key) === String(key));
      if (idx >= 0) {
        movedCard = col.cards.splice(idx, 1)[0];
        break;
      }
    }
    if (!movedCard) {
      const existing = findCard(key);
      if (!existing) return;
      movedCard = { ...existing };
    }
    movedCard.column = targetCol;
    movedCard.lane = targetCol === 'idea' ? '' : targetCol;
    movedCard.forward = FORWARD_MAP[targetCol] ? { ...FORWARD_MAP[targetCol] } : null;
    movedCard.group = 'active';
    if (targetCol === 'idea') {
      movedCard.is_today = false;
      movedCard.is_deck = false;
      if (state.model.today && String(state.model.today.key) === String(key)) {
        state.model.today = null;
      }
    } else if (state.model.today && String(state.model.today.key) === String(key)) {
      state.model.today.column = targetCol;
      state.model.today.lane = targetCol;
      state.model.today.forward = FORWARD_MAP[targetCol] ? { ...FORWARD_MAP[targetCol] } : null;
    }
    const destCol = cols.find(c => c.key === targetCol);
    if (destCol) destCol.cards.push(movedCard);
    state.model.columns = cols;
    if (state.model.counts) {
      state.model.counts.board = cols.reduce((sum, c) => sum + c.cards.length, 0);
    }
  }

  function highlightCardLater(key) {
    if (!key) return;
    state.highlightedKey = key;
    if (highlightTimer) clearTimeout(highlightTimer);
    requestAnimationFrame(() => {
      const el = mainEl?.querySelector(`article.bd-card[data-key="${CSS.escape(key)}"]`);
      if (el) {
        const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
        el.scrollIntoView({ block: 'nearest', behavior: reduced ? 'auto' : 'smooth' });
      }
    });
    highlightTimer = setTimeout(() => {
      state.highlightedKey = '';
      mainEl?.querySelectorAll('.bd-card.is-new-highlight').forEach(el => el.classList.remove('is-new-highlight'));
    }, 2200);
  }

  // ---- Mounting & Global Lifecycle -----------------------------------------

  function mount() {
    const target = document.getElementById('boardRoot');
    if (!target) return false;
    if (root === target && mainEl && mainEl.isConnected) return true;

    root = target;
    root.innerHTML = `
      <div class="bd" id="boardContainer">
        <header class="bd-topbar"><button class="btn small" type="button" id="compactProjects">‹ Projects</button><h2 class="board-heading">Stage board</h2>
          <button class="btn small subtle bd-guide-btn" type="button" data-board="guide" aria-label="How it works">
            <span class="bd-guide-q" aria-hidden="true">?</span>
            <span>How it works</span>
          </button>
        </header>
        <div class="bd-guide-slot" id="boardGuideSlot"></div>
        <div class="bd-main" id="boardMain"></div>
        <div class="bd-popover-layer" id="boardPopoverLayer"></div>
      </div>
    `;

    root.querySelector('#compactProjects').onclick = () => Studio.fromBoard(state.search);
    guideSlotEl = root.querySelector('#boardGuideSlot');
    mainEl = root.querySelector('#boardMain');
    popoverLayerEl = root.querySelector('#boardPopoverLayer');

    root.addEventListener('click', onClick);
    root.addEventListener('submit', onSubmit);
    root.addEventListener('input', onInput);
    root.addEventListener('keydown', onKeydown);
    root.addEventListener('toggle', onToggle, true);
    root.addEventListener('dragstart', onDragStart);
    root.addEventListener('dragend', onDragEnd);
    root.addEventListener('dragover', onDragOver);
    root.addEventListener('dragleave', onDragLeave);
    root.addEventListener('drop', onDrop);

    if (!listenersBound) {
      listenersBound = true;
      document.addEventListener('pointerdown', onDocumentPointerDown);
      window.addEventListener('resize', positionPopover);
      window.addEventListener('scroll', positionPopover, true);
      window.addEventListener('board:changed', () => refresh({ force: true }));
      window.addEventListener('focus', () => refresh());
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden) refresh();
      });
    }

    draw();
    return true;
  }

  async function refresh({ force = false } = {}) {
    if (!mount() || root.hidden) return;
    if (!force && isBusy()) return;
    const seq = ++fetchSeq;
    try {
      const res = await fetch('/api/board', { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (seq !== fetchSeq) return;
      if (!force && isBusy()) return;
      state.model = data;
      state.error = '';
    } catch (error) {
      console.error(error);
      if (seq !== fetchSeq) return;
      if (!state.model) state.error = 'Projects could not load.';
    }
    draw();
    maybeShowIntro();
  }

  function show(query) {
    if (!mount()) return;
    if (typeof query === 'string') state.search = query;
    maybeShowIntro();
    return refresh({ force: true });
  }

  function syncLiveSongKey(key) {
    const next = String(key || '');
    if (next === state.liveKey) return;
    state.liveKey = next;
    if (!isBusy() && state.model) draw();
  }

  // ---- API Helpers ---------------------------------------------------------

  async function postJson(url, body) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    return { res, data };
  }

  async function pickToday(key) {
    if (!key || state.busy) return false;
    const existing = findCard(key);
    const wasIdea = Boolean(existing && (existing.column === 'idea' || (!existing.column && !existing.lane)));
    state.busy = true;
    closePopover({ returnFocus: false });
    try {
      const { res, data } = await postJson('/api/on-deck', { action: 'pick', key });
      if (res.status === 409) {
        notify('Changed in the menu bar');
        await refresh({ force: true });
        return false;
      }
      if (!res.ok || data.error || data.ok === false) {
        notify(data.error || 'Could not update Today project.');
        return false;
      }
      state.editingTodayTask = false;
      await refresh({ force: true });
      if (wasIdea) {
        notify('Pinned for today \u2014 moved to Produce');
      }
      return true;
    } catch (error) {
      console.error(error);
      notify('The dashboard server is not responding.');
      return false;
    } finally {
      state.busy = false;
    }
  }

  async function saveTodayTask(key, text) {
    if (!key || state.busy) return;
    state.busy = true;
    try {
      const { res, data } = await postJson('/api/on-deck', { action: 'task', key, text });
      if (res.status === 409) {
        state.editingTodayTask = false;
        notify('Changed in the menu bar');
        await refresh({ force: true });
        return;
      }
      if (!res.ok || data.error || data.ok === false) {
        notify(data.error || 'Could not save next step.');
        return;
      }
      state.editingTodayTask = false;
      await refresh({ force: true });
    } catch (error) {
      console.error(error);
      notify('The dashboard server is not responding.');
    } finally {
      state.busy = false;
    }
  }

  async function completeTodayTask(key, prevText) {
    if (!key || state.busy) return;
    state.busy = true;
    try {
      const { res, data } = await postJson('/api/on-deck', { action: 'task_done', key });
      if (res.status === 409) {
        notify('Changed in the menu bar');
        await refresh({ force: true });
        return;
      }
      if (!res.ok || data.error || data.ok === false) {
        notify(data.error || 'Could not complete next step.');
        return;
      }
      await refresh({ force: true });
      if (prevText) {
        notify(`Done: ${prevText}`, {
          label: 'Undo',
          onClick: async () => {
            await saveTodayTask(key, prevText);
          },
        });
      }
    } catch (error) {
      console.error(error);
      notify('The dashboard server is not responding.');
    } finally {
      state.busy = false;
    }
  }

  async function openInLive(key, title, button) {
    if (!key) return;
    const prevLabel = button ? button.textContent : '';
    if (button) {
      button.disabled = true;
      button.textContent = 'Opening\u2026';
    }
    try {
      const { res, data } = await postJson('/api/open-project', { song_key: key });
      if (!res.ok || data.error || data.ok === false) {
        notify(data.error || 'Could not open in Live.');
        return;
      }
      notify(`Opening ${title || 'project'} in Live`);
    } catch (error) {
      console.error(error);
      notify('The dashboard server is not responding.');
    } finally {
      if (button?.isConnected) {
        button.disabled = false;
        button.textContent = prevLabel || 'Open in Live';
      }
    }
  }

  async function moveCard(key, targetCol, { fromCol = '', clearArchive = false, toastMessage = '' } = {}) {
    if (!key || !COLUMN_KEYS.includes(targetCol) || state.busy) return false;
    const existing = findCard(key);
    if (!availableColumns(existing).includes(targetCol)) {
      notify('Choose a stage included in this project’s type.');
      return false;
    }
    const prevCol = fromCol || existing?.column || '';
    if (prevCol === targetCol && !clearArchive) return false;

    const wasToday = Boolean(existing?.is_today || state.model?.today?.key === key);
    const snapshot = cloneModel(state.model);

    state.busy = true;
    closePopover({ returnFocus: false });

    if (snapshot && state.tab === 'board') {
      applyOptimisticMove(key, targetCol);
      draw();
    }

    try {
      if (clearArchive) {
        const listRes = await postJson('/api/planner', { action: 'list', key, value: '' });
        if (!listRes.res.ok || listRes.data.error || listRes.data.ok === false) {
          if (snapshot) { state.model = snapshot; draw(); }
          notify(listRes.data.error || 'Could not restore project.');
          return false;
        }
      }
      const { res, data } = await postJson('/api/planner', {
        action: 'move',
        key,
        column: targetCol,
      });
      if (!res.ok || data.error || data.ok === false) {
        if (snapshot) { state.model = snapshot; draw(); }
        notify(data.error || 'Could not move project.');
        return false;
      }
      if (data.board) {
        state.model = data.board;
        draw();
      } else {
        await refresh({ force: true });
      }
      if (targetCol === 'idea' && wasToday) {
        notify('Unpinned \u2014 moved to Idea');
      } else if (toastMessage) {
        notify(toastMessage);
      }
      return true;
    } catch (error) {
      console.error(error);
      if (snapshot) { state.model = snapshot; draw(); }
      notify('The dashboard server is not responding.');
      return false;
    } finally {
      state.busy = false;
    }
  }

  async function advanceCard(key) {
    if (!key || state.busy) return false;
    const card = findCard(key);
    const currentCol = card?.column || '';
    if (currentCol === 'master' || card?.forward?.column === 'released') {
      openProjectPage(key, { from: 'board', fallbackName: card?.title || '', openRelease: true });
      return true;
    }
    const nextCol = card?.forward?.column || FORWARD_MAP[currentCol]?.column || '';
    const snapshot = cloneModel(state.model);

    state.busy = true;
    closePopover({ returnFocus: false });

    if (snapshot && nextCol && COLUMN_KEYS.includes(nextCol)) {
      applyOptimisticMove(key, nextCol);
      draw();
    }

    try {
      const { res, data } = await postJson('/api/planner', { action: 'advance', key });
      if (!res.ok || data.error || data.ok === false) {
        if (snapshot) { state.model = snapshot; draw(); }
        notify(data.error || 'Could not advance project.');
        return false;
      }
      if (data.board) {
        state.model = data.board;
        draw();
      } else {
        await refresh({ force: true });
      }
      return true;
    } catch (error) {
      console.error(error);
      if (snapshot) { state.model = snapshot; draw(); }
      notify('The dashboard server is not responding.');
      return false;
    } finally {
      state.busy = false;
    }
  }

  async function createPlannedProject(title, dueDate) {
    if (state.busy) return;
    const trimmed = String(title ?? '').trim();
    if (!trimmed) {
      if (state.popover?.type === 'new-project') {
        state.popover.error = 'Enter a project name.';
        drawPopover();
        popoverLayerEl?.querySelector('#boardNewProjectTitle')?.focus();
      }
      return;
    }
    state.busy = true;
    try {
      const { res, data } = await postJson('/api/planner', {
        action: 'create',
        title: trimmed,
        due_date: String(dueDate ?? '').trim(),
      });
      if (!res.ok || data.error || data.ok === false) {
        if (state.popover?.type === 'new-project') {
          state.popover.error = data.error || 'Could not create project.';
          drawPopover();
          popoverLayerEl?.querySelector('#boardNewProjectTitle')?.focus();
        } else {
          notify(data.error || 'Could not create project.');
        }
        return;
      }
      const createdKey = data.created_key || data.project?.key || '';
      const createdTitle = data.project?.title || trimmed;
      closePopover({ returnFocus: false });
      state.tab = 'board';
      if (data.board) {
        state.model = data.board;
        draw();
      } else {
        await refresh({ force: true });
      }
      highlightCardLater(createdKey);
      notify(`Created \u201c${createdTitle}\u201d`);
    } catch (error) {
      console.error(error);
      if (state.popover?.type === 'new-project') {
        state.popover.error = 'The dashboard server is not responding.';
        drawPopover();
      } else {
        notify('The dashboard server is not responding.');
      }
    } finally {
      state.busy = false;
    }
  }

  async function adoptTrayItem(key) {
    if (!key || state.busy) return;
    const item = (state.model?.new_from_live || []).find(i => String(i.key) === String(key));
    state.busy = true;
    try {
      const { res, data } = await postJson('/api/planner', { action: 'adopt', key });
      if (!res.ok || data.error || data.ok === false) {
        notify(data.error || 'Could not add project.');
        return;
      }
      const col = data.project?.column || item?.suggested_column || 'idea';
      if (data.board) {
        state.model = data.board;
        draw();
      } else {
        await refresh({ force: true });
      }
      highlightCardLater(key);
      notify(`Added \u201c${item?.title || data.project?.title || 'project'}\u201d to ${laneLabel(col)}`);
    } catch (error) {
      console.error(error);
      notify('The dashboard server is not responding.');
    } finally {
      state.busy = false;
    }
  }

  async function dismissProject(key, title, { fromTray = false } = {}) {
    if (!key || state.busy) return;
    const existing = findCard(key);
    const prevCol = fromTray ? '' : (existing?.column || '');
    state.busy = true;
    closePopover({ returnFocus: false });
    try {
      const { res, data } = await postJson('/api/planner', { action: 'dismiss', key });
      if (!res.ok || data.error || data.ok === false) {
        notify(data.error || 'Could not set project aside.');
        return;
      }
      if (data.board) {
        state.model = data.board;
        draw();
      } else {
        await refresh({ force: true });
      }
      notify(`Set aside \u201c${title || existing?.title || 'project'}\u201d`, {
        label: 'Undo',
        onClick: async () => {
          await postJson('/api/planner', { action: 'list', key, value: '' });
          if (prevCol && COLUMN_KEYS.includes(prevCol)) {
            await postJson('/api/planner', { action: 'move', key, column: prevCol });
          }
          await refresh({ force: true });
        },
      });
    } catch (error) {
      console.error(error);
      notify('The dashboard server is not responding.');
    } finally {
      state.busy = false;
    }
  }

  async function mergeTrayItem(key, targetKey, targetTitle) {
    if (!key || !targetKey || state.busy) return;
    state.busy = true;
    try {
      const { res, data } = await postJson('/api/planner', {
        action: 'merge',
        key,
        target_key: targetKey,
      });
      if (!res.ok || data.error || data.ok === false) {
        notify(data.error || 'Could not link Live set.');
        return;
      }
      await refresh({ force: true });
      highlightCardLater(data.merged_into || targetKey);
      notify(`Linked to \u201c${targetTitle || data.project?.title || 'project'}\u201d`);
    } catch (error) {
      console.error(error);
      notify('The dashboard server is not responding.');
    } finally {
      state.busy = false;
    }
  }

  async function holdCard(key, title) {
    if (!key || state.busy) return;
    state.busy = true;
    closePopover({ returnFocus: false });
    try {
      const { res, data } = await postJson('/api/planner', {
        action: 'hold_card',
        key,
        reason: '',
        until: '',
      });
      if (!res.ok || data.error || data.ok === false) {
        notify(data.error || 'Could not put project on hold.');
        return;
      }
      if (data.board) {
        state.model = data.board;
        draw();
      } else {
        await refresh({ force: true });
      }
      notify(`${title || 'Project'} put on hold`, {
        label: 'Undo',
        onClick: async () => {
          await resumeCard(key, title, { silent: true });
        },
      });
    } catch (error) {
      console.error(error);
      notify('The dashboard server is not responding.');
    } finally {
      state.busy = false;
    }
  }

  async function resumeCard(key, title, { silent = false } = {}) {
    if (!key || state.busy) return;
    state.busy = true;
    try {
      const { res, data } = await postJson('/api/planner', { action: 'resume', key });
      if (!res.ok || data.error || data.ok === false) {
        notify(data.error || 'Could not resume project.');
        return;
      }
      await refresh({ force: true });
      if (!silent) notify(`Resumed ${title || 'project'}`);
    } catch (error) {
      console.error(error);
      notify('The dashboard server is not responding.');
    } finally {
      state.busy = false;
    }
  }

  async function bringBackAside(card) {
    if (!card?.key) return;
    await moveCard(card.key, 'idea', {
      clearArchive: true,
      toastMessage: `Brought ${card.title || 'project'} back to Idea`,
    });
  }

  async function bringBackReleased(card) {
    if (!card?.key) return;
    await moveCard(card.key, 'produce', {
      clearArchive: card.list_override === 'archive',
      toastMessage: `Brought ${card.title || 'project'} back to Produce`,
    });
  }

  async function completeDueTask(songKey, taskId, text) {
    if (!songKey || taskId === undefined || taskId === null || state.busy) return;
    state.busy = true;
    try {
      const { res, data } = await postJson('/api/planner', {
        action: 'todo_update',
        key: songKey,
        id: taskId,
        done: true,
      });
      if (!res.ok || data.error || data.ok === false) {
        notify(data.error || 'Could not complete task.');
        return;
      }
      await refresh({ force: true });
      notify(`Done: ${text || 'task'}`, {
        label: 'Undo',
        onClick: async () => {
          const undo = await postJson('/api/planner', {
            action: 'todo_update',
            key: songKey,
            id: taskId,
            done: false,
          });
          if (!undo.res.ok || undo.data.error || undo.data.ok === false) {
            notify(undo.data.error || 'Could not undo task.');
            return;
          }
          await refresh({ force: true });
        },
      });
    } catch (error) {
      console.error(error);
      notify('The dashboard server is not responding.');
    } finally {
      state.busy = false;
    }
  }

  // ---- Rendering -----------------------------------------------------------

  function draw() {
    if (!mainEl) return;
    const m = state.model;
    if (!m) {
      mainEl.innerHTML = state.error
        ? `<section class="bd-today"><p class="bd-error">${esc(state.error)}</p><div class="bd-today-actions"><button class="btn small" type="button" data-board="retry">Retry</button></div></section>`
        : '<section class="bd-today"><p class="bd-muted">Loading projects\u2026</p></section>';
      drawPopover();
      return;
    }

    let heroSlot = mainEl.querySelector('#boardHeroSlot');
    let dueSlot = mainEl.querySelector('#boardDueSlot');
    let toolbarSlot = mainEl.querySelector('#boardToolbarSlot');
    let viewSlot = mainEl.querySelector('#boardView');

    if (!heroSlot || !dueSlot || !toolbarSlot || !viewSlot) {
      mainEl.innerHTML = `
        <div id="boardHeroSlot"></div>
        <div id="boardDueSlot"></div>
        <div id="boardToolbarSlot"></div>
        <div id="boardView" class="bd-view"></div>
      `;
      heroSlot = mainEl.querySelector('#boardHeroSlot');
      dueSlot = mainEl.querySelector('#boardDueSlot');
      toolbarSlot = mainEl.querySelector('#boardToolbarSlot');
      viewSlot = mainEl.querySelector('#boardView');
    }

    heroSlot.innerHTML = renderTodayHero(m);
    dueSlot.innerHTML = renderDueToday(m);
    updateToolbar(toolbarSlot, m);
    viewSlot.innerHTML = renderActiveTab(m);

    drawPopover();
  }

  function updateToolbar(toolbarSlot, m) {
    const searchActive = document.activeElement?.id === 'boardSearch';
    if (searchActive && toolbarSlot.querySelector('#boardToolbar')) {
      for (const tab of TABS) {
        const btn = toolbarSlot.querySelector(`[data-board="tab"][data-tab="${tab.key}"]`);
        if (!btn) continue;
        const active = state.tab === tab.key;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-selected', String(active));
        const countEl = btn.querySelector('.bd-seg-count');
        if (countEl) countEl.textContent = String(getTabCount(m, tab));
      }
      return;
    }
    toolbarSlot.innerHTML = renderToolbar(m);
  }

  function getTabCount(m, tab) {
    const counts = m?.counts || {};
    if (typeof counts[tab.countKey] === 'number') return counts[tab.countKey];
    if (tab.key === 'board') return allBoardCards(m).length;
    if (tab.key === 'paused') {
      const { onHold, setAside } = getPausedLists(m);
      return onHold.length + setAside.length;
    }
    if (tab.key === 'released') return getReleasedList(m).length;
    return 0;
  }

  function renderTodayHero(m) {
    const today = m?.today || null;
    const pickerExpanded = state.popover?.type === 'today-picker';

    if (!today) {
      const suggestions = getTodaySuggestions(m);
      const activeProjects = allActiveProjects(m);
      const chipsHtml = suggestions.map(item => {
        const meta = laneLabel(item.lane) || stageLabel(item.stage);
        return `<button class="bd-pick-chip" type="button" data-board="pick-chip" data-key="${esc(item.key)}">
          <span class="bd-pick-chip-title">${esc(item.title)}</span>
          ${meta ? `<span class="bd-pick-chip-meta">${esc(meta)}</span>` : ''}
        </button>`;
      }).join('');

      return `<section class="bd-today is-empty" aria-labelledby="boardTodayHeading">
        <div class="bd-today-head">
          <span class="bd-eyebrow" id="boardTodayHeading">TODAY</span>
          ${activeProjects.length ? `<button class="btn small bd-pill-btn" type="button" data-board="pick-today" aria-haspopup="dialog" aria-expanded="${pickerExpanded}">Choose a project\u2026</button>` : ''}
        </div>
        <h2 class="bd-today-prompt">What do you have to work on today?</h2>
        ${chipsHtml ? `<div class="bd-suggestions" role="list" aria-label="Suggested projects for today">${chipsHtml}</div>` : ''}
        ${!chipsHtml && !activeProjects.length ? '<p class="bd-muted bd-today-empty-note">Projects appear here once you add or open a Live set.</p>' : ''}
      </section>`;
    }

    const isLive = Boolean(today.key) && today.key === liveSongKey();
    const isPlannedNoFiles = Boolean(today.planned) && (Number(today.file_count) || 0) === 0;
    const dueLabel = formatDueLabel(today);
    const dueSuggested = isSuggestedDue(today);
    const dueOverdue = isOverdueCard(today);
    const colText = laneLabel(today.column || today.lane);
    const isReleasedToday = today.stage === 'released' || today.column === 'released';
    const noticeHtml = today.group === 'on_hold'
      ? `<p class="bd-today-notice" role="status">This project is on hold \u2014 <button type="button" class="bd-inline-link" data-board="resume-card" data-key="${esc(today.key)}">Resume it</button> or <button type="button" class="bd-inline-link" data-board="pick-today">pick another for today</button>.</p>`
      : today.group === 'archive'
        ? `<p class="bd-today-notice" role="status">${isReleasedToday ? 'Released' : 'Set aside'} \u2014 <button type="button" class="bd-inline-link" data-board="${isReleasedToday ? 'bring-back-released' : 'bring-back-aside'}" data-key="${esc(today.key)}">Bring it back</button> or <button type="button" class="bd-inline-link" data-board="pick-today">pick another</button>.</p>`
        : '';

    return `<section class="bd-today is-set" aria-labelledby="boardTodayHeading">
      <div class="bd-today-head">
        <span class="bd-eyebrow" id="boardTodayHeading">TODAY</span>
        <div class="bd-today-actions">
          ${!isPlannedNoFiles ? `<button class="btn small is-primary bd-pill-btn" type="button" data-board="open-live" data-key="${esc(today.key)}" data-title="${esc(today.title)}">Open in Live</button>` : ''}
          <button class="btn small bd-pill-btn" type="button" data-board="open-card" data-key="${esc(today.key)}">Details</button>
          <button class="btn small subtle bd-pill-btn" type="button" data-board="pick-today" aria-haspopup="dialog" aria-expanded="${pickerExpanded}">Switch</button>
        </div>
      </div>

      <div class="bd-today-body">
        <h2 class="bd-today-title-wrap">
          <button type="button" class="bd-today-title" data-board="open-card" data-key="${esc(today.key)}">${esc(today.title)}</button>
        </h2>
        <div class="bd-today-meta">
          ${isLive ? '<span class="bd-live-pill"><i class="bd-live-dot" aria-hidden="true"></i>In Live</span>' : ''}
          ${isPlannedNoFiles ? '<span class="bd-planned-pill">Planned</span>' : ''}
          ${colText ? `<span class="bd-lane-pill">${esc(colText)}</span>` : ''}
          <span class="bd-hours bd-mono">${esc(formatHours(today.seconds))}</span>
          ${dueLabel ? `<button type="button" class="bd-due-chip${dueSuggested ? ' is-suggested' : (dueOverdue ? ' is-overdue' : '')}" data-board="open-card" data-key="${esc(today.key)}">${esc(dueLabel)}</button>` : ''}
        </div>
        ${noticeHtml}
      </div>

      <div class="bd-today-next">
        ${renderTodayNextStep(today)}
      </div>
    </section>`;
  }

  function renderTodayNextStep(today) {
    const currentText = String(today?.next_task ?? '');
    if (state.editingTodayTask) {
      return `<form class="bd-today-task-form" data-board-form="today-task">
        <input class="bd-today-task-input" id="boardTodayTaskInput" name="task" maxlength="200" autocomplete="off" placeholder="Next step for this project" aria-label="Next step" value="${esc(currentText)}">
        <button class="btn small is-primary" type="submit">Save</button>
        <button class="btn small subtle" type="button" data-board="today-task-cancel">Cancel</button>
      </form>`;
    }
    if (currentText) {
      return `<div class="bd-today-task-row">
        <button class="bd-check" type="button" data-board="today-task-done" data-key="${esc(today.key)}" aria-label="Mark next step done: ${esc(currentText)}" title="Mark done"></button>
        <button class="bd-today-task-edit" type="button" data-board="today-task-edit" title="Edit next step">
          <span class="bd-today-next-label">Next</span>
          <span>${esc(currentText)}</span>
        </button>
      </div>`;
    }
    return `<button class="bd-today-task-add" type="button" data-board="today-task-edit">+ Add next step</button>`;
  }

  function renderDueToday(m) {
    const items = Array.isArray(m?.due_today) ? m.due_today : [];
    if (!items.length) return '';
    return `<section class="bd-due-today" aria-labelledby="boardDueHeading">
      <div class="bd-due-head">
        <h3 class="bd-due-title" id="boardDueHeading">Due today</h3>
        <span class="bd-count">${esc(items.length)}</span>
      </div>
      <ul class="bd-due-list">
        ${items.map(item => `<li class="bd-due-row">
          <button class="bd-check" type="button" data-board="due-done" data-key="${esc(item.song_key)}" data-id="${esc(item.id)}" aria-label="Complete ${esc(item.text)}"></button>
          <span class="bd-due-text">${esc(item.text)}</span>
          <button class="bd-due-song" type="button" data-board="open-card" data-key="${esc(item.song_key)}">${esc(item.song_title)}</button>
          <span class="bd-due-pill${item.overdue ? ' is-overdue' : ''}">${item.overdue ? 'Overdue' : 'Today'}</span>
        </li>`).join('')}
      </ul>
    </section>`;
  }

  function renderToolbar(m) {
    const tabsHtml = TABS.map(tab => {
      const active = state.tab === tab.key;
      const count = getTabCount(m, tab);
      return `<button type="button" role="tab" class="bd-seg-btn${active ? ' is-active' : ''}" data-board="tab" data-tab="${esc(tab.key)}" aria-selected="${active}">${esc(tab.label)} <span class="bd-seg-count">${esc(count)}</span></button>`;
    }).join('');

    const modeToggleHtml = state.tab === 'board'
      ? `<div class="bd-segmented bd-view-toggle" role="group" aria-label="Layout">
          <button type="button" class="bd-seg-btn${state.activeMode === 'board' ? ' is-active' : ''}" data-board="view-mode" data-mode="board" aria-pressed="${state.activeMode === 'board'}">Board</button>
          <button type="button" class="bd-seg-btn${state.activeMode === 'list' ? ' is-active' : ''}" data-board="view-mode" data-mode="list" aria-pressed="${state.activeMode === 'list'}">List</button>
        </div>`
      : '';

    const newPopOpen = state.popover?.type === 'new-project';

    return `<div class="bd-toolbar" id="boardToolbar">
      <div class="bd-segmented" role="tablist" aria-label="Project views">${tabsHtml}</div>
      <div class="bd-toolbar-right">
        ${modeToggleHtml}
        <div class="bd-search-wrap">
          <svg class="bd-search-ico" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
          <input id="boardSearch" class="bd-search-input" type="search" placeholder="Filter projects\u2026" aria-label="Filter projects" autocomplete="off" spellcheck="false" value="${esc(state.search)}">
        </div>
        <button type="button" class="btn small is-primary bd-new-project-btn" data-board="new-project" aria-haspopup="dialog" aria-expanded="${newPopOpen}">+ New project</button>
      </div>
    </div>`;
  }

  function renderNewFromLiveTray(m, { prominent = false } = {}) {
    const items = Array.isArray(m?.new_from_live) ? m.new_from_live : [];
    if (!items.length) return '';

    const collapsed = !prominent && state.trayCollapsed;
    const visibleItems = (prominent || state.showAllTray) ? items : items.slice(0, 3);
    const remaining = items.length - visibleItems.length;

    const headTitle = prominent
      ? (items.length === 1
          ? `Ableton saw ${items[0].title}`
          : `Ableton saw ${items[0].title} and ${items.length - 1} more`)
      : 'New from Live';

    const headSub = prominent
      ? 'Add a Live set as a project to track it on your board, or dismiss sets you do not need here.'
      : '';

    const rowsHtml = collapsed ? '' : `
      <ul class="bd-tray-list">
        ${visibleItems.map(item => {
          const timeText = [formatRecentTime(item.last_seen), formatHours(item.seconds)].filter(Boolean).join(' \u00b7 ');
          const link = item.suggested_link;
          return `<li class="bd-tray-item" data-key="${esc(item.key)}">
            <div class="bd-tray-item-info">
              <button type="button" class="bd-tray-item-title" data-board="open-card" data-key="${esc(item.key)}">${esc(item.title)}</button>
              <span class="bd-tray-item-meta">${esc(timeText)}</span>
            </div>
            <div class="bd-tray-item-actions">
              <button type="button" class="btn small is-primary bd-tray-btn" data-board="tray-adopt" data-key="${esc(item.key)}">Add as project</button>
              ${link ? `<button type="button" class="btn small bd-tray-btn" data-board="tray-merge" data-key="${esc(item.key)}" data-target-key="${esc(link.key)}" data-target-title="${esc(link.title)}">Link to ${esc(link.title)}</button>` : ''}
              <button type="button" class="btn small subtle bd-tray-btn" data-board="tray-dismiss" data-key="${esc(item.key)}" data-title="${esc(item.title)}">Not a project</button>
            </div>
          </li>`;
        }).join('')}
      </ul>
      ${remaining > 0 ? `<div class="bd-tray-more"><button type="button" class="bd-inline-link" data-board="tray-show-all">Show all (${esc(items.length)})</button></div>` : (items.length > 3 && state.showAllTray && !prominent ? '<div class="bd-tray-more"><button type="button" class="bd-inline-link" data-board="tray-show-less">Show fewer</button></div>' : '')}
    `;

    return `<section class="bd-new-live${prominent ? ' is-prominent' : ''}${collapsed ? ' is-collapsed' : ''}" id="newFromLive" aria-labelledby="newFromLiveHeading">
      <div class="bd-tray-head">
        <div class="bd-tray-head-text">
          <div class="bd-tray-title-row">
            <h3 class="bd-tray-title" id="newFromLiveHeading">${esc(headTitle)}</h3>
            ${!prominent ? `<span class="bd-count">${esc(items.length)}</span>` : ''}
          </div>
          ${headSub ? `<p class="bd-tray-sub">${esc(headSub)}</p>` : ''}
        </div>
        ${!prominent ? `<button type="button" class="btn small subtle bd-tray-toggle" data-board="tray-toggle" aria-expanded="${!collapsed}">${collapsed ? 'Show' : 'Hide'}</button>` : ''}
      </div>
      ${rowsHtml}
    </section>`;
  }

  function renderReleasedFooter(m) {
    const releasedCount = getTabCount(m, { key: 'released', countKey: 'released' });
    return `<div class="bd-board-footer">
      <button type="button" class="bd-released-shelf-link" data-board="tab" data-tab="released">
        <span>Released (${esc(releasedCount)})</span>
        <span aria-hidden="true">\u2192</span>
      </button>
    </div>`;
  }

  function renderActiveTab(m) {
    const query = state.search.trim().toLowerCase();
    if (state.tab === 'board') {
      const boardCount = getBoardCount(m);
      const trayItems = Array.isArray(m?.new_from_live) ? m.new_from_live : [];

      if (boardCount === 0) {
        if (trayItems.length > 0) {
          return `${renderNewFromLiveTray(m, { prominent: true })}${renderReleasedFooter(m)}`;
        }
        return `<section class="bd-empty-state" aria-label="No active projects">
          <p class="bd-empty-state-copy">Open any Live set, or start a new project above.</p>
        </section>${renderReleasedFooter(m)}`;
      }

      const bodyHtml = state.activeMode === 'list'
        ? `${renderNewFromLiveTray(m)}${renderActiveListView(m, query)}`
        : renderBoardColumns(m, query);
      return `${bodyHtml}${renderReleasedFooter(m)}`;
    }
    if (state.tab === 'paused') return renderPausedTab(m, query);
    if (state.tab === 'released') return renderReleasedTab(m, query);
    return renderBoardColumns(m, query);
  }

  function renderBoardColumns(m, query) {
    const cols = getColumns(m);
    const stagesHtml = cols.filter(col => col.key !== 'idea').map(col => renderStageColumn(col, query)).join('');
    const onboarding = cols.find(col => col.key === 'idea');
    return `<div class="bd-columns" id="boardColumns">${stagesHtml}${onboarding ? renderOnboarding(m, onboarding, query) : ''}</div>`;
  }

  function renderColumnHead(col, count, sub = '') {
    const addExpanded = state.popover?.type === 'col-add' && state.popover?.lane === col.key;
    return `<header class="bd-col-head">
      <div class="bd-col-title-wrap">
        <h3 class="bd-col-title" id="bdCol-${esc(col.key)}">${esc(col.label)}</h3>
        <span class="bd-col-count">${esc(count)}</span>
        ${sub ? `<p class="bd-col-sub">${esc(sub)}</p>` : ''}
      </div>
      <button class="btn small subtle bd-col-add-btn" type="button" data-board="add-to-col" data-lane="${esc(col.key)}" aria-haspopup="dialog" aria-expanded="${addExpanded}" aria-label="Add to ${esc(col.label)}">
        <span aria-hidden="true">+</span> Add
      </button>
    </header>`;
  }

  function renderStageColumn(col, query) {
    const visible = col.cards.filter(card => matchesSearch(card, query));
    const bodyHtml = visible.length
      ? `<div class="bd-release-grid">${visible.map(card => renderReleaseCard(card, col.key)).join('')}</div>`
      : `<p class="bd-col-empty">${query ? `No matches in ${esc(col.label)}` : `Nothing in ${esc(col.label)} yet`}</p>`;
    return `<section class="bd-col" data-col-lane="${esc(col.key)}" aria-labelledby="bdCol-${esc(col.key)}">
      ${renderColumnHead(col, visible.length)}
      ${bodyHtml}
    </section>`;
  }

  function renderOnboarding(m, col, query) {
    const matches = col.cards.filter(card => matchesSearch(card, query));
    // A card that was just added must be on screen even when it lands past the preview.
    if (state.highlightedKey && matches.findIndex(card => card.key === state.highlightedKey) >= ONBOARDING_PREVIEW) {
      state.showAllOnboarding = true;
    }
    const visible = query || state.showAllOnboarding ? matches : matches.slice(0, ONBOARDING_PREVIEW);
    const moreHtml = !query && matches.length > ONBOARDING_PREVIEW
      ? `<div class="bd-tray-more"><button type="button" class="bd-inline-link" data-board="onboarding-toggle" aria-expanded="${visible.length === matches.length}">${visible.length < matches.length ? `Show all (${esc(matches.length)})` : 'Show fewer'}</button></div>`
      : '';
    const bodyHtml = visible.length
      ? `<div class="bd-onboarding-rows">${visible.map(card => renderListRow(card, col.key, { draggable: true })).join('')}</div>${moreHtml}`
      : `<p class="bd-col-empty">${query ? 'No matches in Onboarding' : 'Nothing is waiting'}</p>`;
    return `<section class="bd-col bd-onboarding" data-col-lane="${esc(col.key)}" aria-labelledby="bdCol-${esc(col.key)}">
      ${renderColumnHead(col, matches.length, 'Ideas wait here until you move them to Produce.')}
      ${bodyHtml}
      ${renderNewFromLiveTray(m)}
    </section>`;
  }

  function renderCardBadges(card) {
    const isLive = Boolean(card?.key) && card.key === liveSongKey();
    const isToday = Boolean(card?.is_today);
    const isPlannedNoFiles = Boolean(card?.planned) && (Number(card?.file_count) || 0) === 0;
    if (!isLive && !isToday && !isPlannedNoFiles) return '';
    return `<div class="bd-card-badges">
      ${isLive ? '<span class="bd-live-dot" title="In Live" aria-label="In Live"></span>' : ''}
      ${isPlannedNoFiles ? '<span class="bd-planned-pill">Planned</span>' : ''}
      ${isToday ? '<span class="bd-today-pill">Today</span>' : ''}
    </div>`;
  }

  function renderCardMeta(card) {
    const dueLabel = formatDueLabel(card);
    const dueSuggested = isSuggestedDue(card);
    const dueOverdue = isOverdueCard(card);
    const todoOpen = Math.max(0, Number(card?.todo_open) || 0);
    const fileCount = Math.max(0, Number(card?.file_count) || 0);
    return `<div class="bd-card-meta">
      <span class="bd-mono">${esc(formatHours(card?.seconds))}</span>
      ${dueLabel ? `<span class="bd-card-due${dueSuggested ? ' is-suggested' : (dueOverdue ? ' is-overdue' : '')}">${esc(dueLabel)}</span>` : ''}
      ${todoOpen > 0 ? `<span class="bd-card-todos">${esc(todoOpen)} ${todoOpen === 1 ? 'task' : 'tasks'}</span>` : ''}
      ${fileCount > 1 ? `<span class="bd-card-files">${esc(fileCount)} files</span>` : ''}
    </div>`;
  }

  /* One release: square artwork, title, release date and style. Everything else lives in the folder. */
  function renderReleaseCard(card, laneKey) {
    const key = String(card?.key ?? '');
    const title = String(card?.title ?? '');
    const info = card?.release_info || {};
    const menuOpen = state.popover?.type === 'card-move' && state.popover?.key === key;
    const isHighlighted = state.highlightedKey && state.highlightedKey === key;
    const isPlannedNoFiles = Boolean(card?.planned) && (Number(card?.file_count) || 0) === 0;
    const isLive = Boolean(key) && key === liveSongKey();
    const fwd = card?.work_type ? null : card?.forward && card.forward.label ? card.forward : FORWARD_MAP[laneKey] || null;
    // The artwork only has room for the destination; "Move to" stays for screen readers.
    const fwdMatch = /^(Move to )(.+)$/.exec(fwd?.label || '');
    const fwdHtml = fwdMatch ? `<span class="sr-only">${esc(fwdMatch[1])}</span>${esc(fwdMatch[2])}` : esc(fwd?.label);
    // Named so it is not mistaken for the release date above it.
    const dueLabel = formatDueLabel(card).replace(/^Suggested: /, 'Suggested finish: ').replace(/^Due /, 'Finish by ');
    const releaseText = card?.work_type || (info.release_date ? formatShortDate(info.release_date) : 'No release date');

    return `<article class="bd-card bd-release${card?.is_today ? ' is-today' : ''}${menuOpen ? ' is-menu-open' : ''}${isHighlighted ? ' is-new-highlight' : ''}" data-key="${esc(key)}" data-column="${esc(laneKey)}" draggable="true">
      <div class="bd-cover">
        ${window.CoverArt.html(key, info)}
        <div class="bd-cover-top">
          ${card?.is_today
            ? '<span class="bd-cover-chip">Today</span>'
            : `<button type="button" class="bd-cover-chip bd-cover-hover" data-board="make-today" data-key="${esc(key)}" aria-label="Pick ${esc(title)} for today">Today</button>`}
          ${isLive ? '<span class="bd-cover-chip"><i class="bd-live-dot" aria-hidden="true"></i>In Live</span>' : ''}
        </div>
        ${fwd ? `<button type="button" class="bd-cover-chip bd-cover-hover bd-card-forward" data-board="forward" data-key="${esc(key)}" data-column="${esc(laneKey)}">${fwdHtml}</button>` : ''}
        ${!isPlannedNoFiles ? `<button type="button" class="bd-cover-open" data-board="open-live" data-key="${esc(key)}" data-title="${esc(title)}" aria-label="Open ${esc(title)} in Live" title="Open in Live">
          <svg viewBox="0 0 14 14" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.5 9.5l5-5M5.5 4.5h4v4"/></svg>
        </button>` : ''}
      </div>
      <div class="bd-release-caption">
        <div class="bd-release-text">
          <button type="button" class="bd-card-title" data-board="open-card" data-key="${esc(key)}" title="${esc(title)}">${esc(title)}</button>
          <p class="bd-release-sub${info.release_date ? '' : ' is-empty'}">${esc([releaseText, info.style].filter(Boolean).join(' \u00b7 '))}</p>
          ${dueLabel ? `<p class="bd-release-sub bd-card-due${isSuggestedDue(card) ? ' is-suggested' : (isOverdueCard(card) ? ' is-overdue' : '')}">${esc(dueLabel)}</p>` : ''}
          ${isPlannedNoFiles ? '<p class="bd-release-sub bd-release-planned">Planned, no Live set yet</p>' : ''}
        </div>
        <button type="button" class="bd-release-menu" data-board="move-menu" data-key="${esc(key)}" data-lane="${esc(laneKey)}" aria-haspopup="menu" aria-expanded="${menuOpen}" aria-label="Move ${esc(title)}" title="Move">
          <svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden="true"><circle cx="3" cy="8" r="1.3"/><circle cx="8" cy="8" r="1.3"/><circle cx="13" cy="8" r="1.3"/></svg>
        </button>
      </div>
    </article>`;
  }

  function renderActiveListView(m, query) {
    const cols = getColumns(m);
    const sections = cols.map(col => {
      const visible = col.cards.filter(card => matchesSearch(card, query));
      if (!visible.length && query) return '';
      const rowsHtml = visible.length
        ? visible.map(card => renderListRow(card, col.key)).join('')
        : `<p class="bd-list-stage-empty">No projects in ${esc(col.label)} yet.</p>`;
      return `<section class="bd-list-section" data-list-stage="${esc(col.key)}" aria-labelledby="bdListStage-${esc(col.key)}">
        <header class="bd-list-section-head">
          <h3 class="bd-list-section-title" id="bdListStage-${esc(col.key)}">${esc(col.label)}</h3>
          <span class="bd-count">${esc(visible.length)}</span>
        </header>
        <div class="bd-list-rows">${rowsHtml}</div>
      </section>`;
    }).filter(Boolean).join('');

    const trayKeys = new Set((m?.new_from_live || []).map(item => String(item.key)));
    const otherSets = (Array.isArray(m?.not_on_board) ? m.not_on_board : [])
      .filter(card => !trayKeys.has(String(card?.key ?? '')))
      .filter(card => matchesSearch(card, query));

    const otherOpen = state.otherSetsOpen || (Boolean(query) && otherSets.length > 0);
    const otherHtml = otherSets.length
      ? `<details class="bd-other-sets" id="boardOtherLiveSets"${otherOpen ? ' open' : ''}>
          <summary class="bd-other-sets-summary">Other Live sets (${esc(otherSets.length)})</summary>
          <div class="bd-list-rows">
            ${otherSets.map(card => renderOtherSetRow(card)).join('')}
          </div>
        </details>`
      : '';

    const emptySearch = query && !sections && !otherSets.length
      ? `<div class="bd-list-empty">No projects match \u201c${esc(state.search.trim())}\u201d.</div>`
      : '';

    return `<div class="bd-list-view" id="boardListView">${emptySearch}${sections}${otherHtml}</div>`;
  }

  function renderListRow(card, colKey, { draggable = false } = {}) {
    const key = String(card?.key ?? '');
    const nextTask = String(card?.next_task ?? '').trim();
    const menuOpen = state.popover?.type === 'card-move' && state.popover?.key === key;
    const fwd = card?.work_type ? null : card?.forward && card.forward.label ? card.forward : FORWARD_MAP[colKey] || null;
    return `<article class="bd-card bd-list-row${card?.is_today ? ' is-today' : ''}${menuOpen ? ' is-menu-open' : ''}${state.highlightedKey === key ? ' is-new-highlight' : ''}" data-key="${esc(key)}" data-column="${esc(colKey)}"${draggable ? ' draggable="true"' : ''}>
      <div class="bd-list-row-main">
        <div class="bd-list-row-titleline">
          <button type="button" class="bd-card-title" data-board="open-card" data-key="${esc(key)}">${esc(card?.title)}</button>
          ${renderCardBadges(card)}
        </div>
        ${nextTask ? `<p class="bd-card-next">${esc(nextTask)}</p>` : ''}
        ${renderCardMeta(card)}
      </div>
      <div class="bd-list-row-actions">
        ${fwd ? `<button type="button" class="bd-card-act bd-card-forward" data-board="forward" data-key="${esc(key)}" data-column="${esc(colKey)}">${esc(fwd.label)}</button>` : ''}
        ${!card?.is_today ? `<button type="button" class="bd-card-act" data-board="make-today" data-key="${esc(key)}">Today</button>` : ''}
        <button type="button" class="bd-card-act" data-board="move-menu" data-key="${esc(key)}" data-lane="${esc(colKey)}" aria-haspopup="menu" aria-expanded="${menuOpen}">Move</button>
      </div>
    </article>`;
  }

  function renderOtherSetRow(card) {
    const key = String(card?.key ?? '');
    const menuOpen = state.popover?.type === 'card-add-lane' && state.popover?.key === key;
    const recent = formatRecentTime(card?.last_seen);
    return `<article class="bd-card bd-list-row${card?.is_today ? ' is-today' : ''}${menuOpen ? ' is-menu-open' : ''}" data-key="${esc(key)}">
      <div class="bd-list-row-main">
        <div class="bd-list-row-titleline">
          <button type="button" class="bd-card-title" data-board="open-card" data-key="${esc(key)}">${esc(card?.title)}</button>
          ${renderCardBadges(card)}
        </div>
        <div class="bd-card-meta">
          <span class="bd-mono">${esc(formatHours(card?.seconds))}</span>
          ${recent ? `<span>${esc(recent)}</span>` : ''}
        </div>
      </div>
      <div class="bd-list-row-actions">
        ${!card?.is_today ? `<button type="button" class="bd-card-act" data-board="make-today" data-key="${esc(key)}">Today</button>` : ''}
        <button type="button" class="bd-card-act is-accent" data-board="add-to-board" data-key="${esc(key)}" aria-haspopup="menu" aria-expanded="${menuOpen}">Add to board</button>
      </div>
    </article>`;
  }

  function renderPausedTab(m, query) {
    const { onHold, setAside } = getPausedLists(m);
    const holdVisible = onHold.filter(card => matchesSearch(card, query));
    const asideVisible = setAside.filter(card => matchesSearch(card, query));

    const holdSection = `<section class="bd-shelf-section" aria-labelledby="bdPausedHoldHeading">
      <header class="bd-list-section-head">
        <h3 class="bd-list-section-title" id="bdPausedHoldHeading">On hold</h3>
        <span class="bd-count">${esc(holdVisible.length)}</span>
      </header>
      ${holdVisible.length
        ? `<div class="bd-list-grid" data-board-list="on_hold">${holdVisible.map(card => renderPausedCard(card, 'on_hold')).join('')}</div>`
        : `<div class="bd-list-empty">${query ? `No held projects match \u201c${esc(state.search.trim())}\u201d.` : 'No projects are on hold.'}</div>`}
    </section>`;

    const asideSection = `<section class="bd-shelf-section" aria-labelledby="bdPausedAsideHeading">
      <header class="bd-list-section-head">
        <h3 class="bd-list-section-title" id="bdPausedAsideHeading">Set aside</h3>
        <span class="bd-count">${esc(asideVisible.length)}</span>
      </header>
      ${asideVisible.length
        ? `<div class="bd-list-grid" data-board-list="set_aside">${asideVisible.map(card => renderPausedCard(card, 'set_aside')).join('')}</div>`
        : `<div class="bd-list-empty">${query ? `No set-aside projects match \u201c${esc(state.search.trim())}\u201d.` : 'No projects set aside.'}</div>`}
    </section>`;

    return `<div class="bd-shelf-stack" data-board-list="paused">${holdSection}${asideSection}</div>`;
  }

  function renderPausedCard(card, kind) {
    const key = String(card?.key ?? '');
    const reason = String(card?.hold_reason ?? '').trim();
    const until = card?.hold_until ? `Until ${formatShortDate(card.hold_until)}` : '';
    const waitingText = reason
      ? (/^waiting\s+on/i.test(reason) ? reason : `Waiting on: ${reason}`)
      : '';
    const isLive = Boolean(key) && key === liveSongKey();

    return `<article class="bd-card" data-key="${esc(key)}">
      <div class="bd-card-top">
        <button type="button" class="bd-card-title" data-board="open-card" data-key="${esc(key)}">${esc(card?.title)}</button>
        ${isLive ? '<div class="bd-card-badges"><span class="bd-live-dot" title="In Live" aria-label="In Live"></span></div>' : ''}
      </div>
      ${kind === 'on_hold' && (waitingText || until)
        ? `<div class="bd-paused-chips">
            ${waitingText ? `<span class="bd-waiting-chip">${esc(waitingText)}</span>` : ''}
            ${until ? `<span class="bd-muted bd-mono">${esc(until)}</span>` : ''}
          </div>`
        : ''}
      <div class="bd-card-foot">
        <div class="bd-card-meta"><span class="bd-mono">${esc(formatHours(card?.seconds))}</span></div>
        <div class="bd-card-actions">
          ${kind === 'on_hold'
            ? `<button type="button" class="bd-card-act is-accent" data-board="resume-card" data-key="${esc(key)}">Resume</button>`
            : `<button type="button" class="bd-card-act" data-board="bring-back-aside" data-key="${esc(key)}">Bring back</button>`}
        </div>
      </div>
    </article>`;
  }

  function renderReleasedTab(m, query) {
    const released = getReleasedList(m).filter(card => matchesSearch(card, query));
    if (!released.length) {
      const msg = query
        ? `No released projects match \u201c${state.search.trim()}\u201d.`
        : 'No released projects yet.';
      return `<div class="bd-list-empty">${esc(msg)}</div>`;
    }
    return `<div class="bd-list-grid" data-board-list="released">
      ${released.map(card => {
        const key = String(card?.key ?? '');
        const isLive = Boolean(key) && key === liveSongKey();
        return `<article class="bd-card" data-key="${esc(key)}">
          <div class="bd-card-top">
            <button type="button" class="bd-card-title" data-board="open-card" data-key="${esc(key)}">${esc(card?.title)}</button>
            <div class="bd-card-badges">
              ${isLive ? '<span class="bd-live-dot" title="In Live" aria-label="In Live"></span>' : ''}
              <span class="bd-released-pill">Released</span>
            </div>
          </div>
          <div class="bd-card-foot">
            <div class="bd-card-meta">
              <span class="bd-mono">${esc(formatHours(card?.seconds))}</span>
              ${card?.file_count > 1 ? `<span>${esc(card.file_count)} files</span>` : ''}
            </div>
            <div class="bd-card-actions">
              <button type="button" class="bd-card-act" data-board="bring-back-released" data-key="${esc(key)}">Bring back</button>
            </div>
          </div>
        </article>`;
      }).join('')}
    </div>`;
  }

  // ---- Popovers ------------------------------------------------------------

  function getPopoverTriggerEl() {
    if (!state.popover?.triggerSelector || !root) return null;
    return root.querySelector(state.popover.triggerSelector);
  }

  function syncPopoverTriggerState() {
    if (!mainEl) return;
    mainEl.querySelectorAll('.bd-card.is-menu-open').forEach(el => el.classList.remove('is-menu-open'));
    mainEl.querySelectorAll('[aria-expanded="true"]').forEach(el => {
      if (!el.closest('#newFromLive')) el.setAttribute('aria-expanded', 'false');
    });
    const trigger = getPopoverTriggerEl();
    if (trigger && state.popover) {
      trigger.setAttribute('aria-expanded', 'true');
      trigger.closest('.bd-card')?.classList.add('is-menu-open');
    }
  }

  function openPopover(config, trigger) {
    let triggerSelector = '';
    if (trigger?.dataset?.board) {
      triggerSelector = `[data-board="${CSS.escape(trigger.dataset.board)}"]`;
      if (trigger.dataset.key) triggerSelector += `[data-key="${CSS.escape(trigger.dataset.key)}"]`;
      if (trigger.dataset.lane) triggerSelector += `[data-lane="${CSS.escape(trigger.dataset.lane)}"]`;
    }
    state.popover = {
      filter: '',
      activeIndex: 0,
      titleDraft: '',
      dueDraft: '',
      error: '',
      ...config,
      triggerSelector,
    };
    syncPopoverTriggerState();
    drawPopover();
    const pop = popoverLayerEl?.querySelector('.bd-popover');
    (pop?.querySelector('.bd-pop-input') || pop?.querySelector('button'))?.focus({ preventScroll: true });
  }

  function closePopover({ returnFocus = true } = {}) {
    if (!state.popover) return;
    const selector = state.popover.triggerSelector;
    state.popover = null;
    syncPopoverTriggerState();
    drawPopover();
    if (returnFocus && selector && root) {
      root.querySelector(selector)?.focus({ preventScroll: true });
    }
  }

  function getPickerCandidates() {
    const p = state.popover;
    const m = state.model;
    if (!p || !m) return [];
    const filter = String(p.filter || '').trim().toLowerCase();

    if (p.type === 'today-picker') {
      const currentKey = m.today?.key || '';
      return allActiveProjects(m)
        .filter(item => item.key !== currentKey)
        .filter(item => !filter || `${item.title || ''} ${laneLabel(item.column || item.lane)} ${stageLabel(item.stage)}`.toLowerCase().includes(filter))
        .map(item => ({
          key: item.key,
          title: item.title,
          meta: laneLabel(item.column || item.lane) || stageLabel(item.stage) || '',
        }));
    }

    if (p.type === 'col-add') {
      const targetLane = p.lane;
      const seen = new Set();
      const candidates = [];
      for (const card of Array.isArray(m.not_on_board) ? m.not_on_board : []) {
        if (!card?.key || seen.has(card.key)) continue;
        seen.add(card.key);
        candidates.push({ key: card.key, title: card.title, meta: 'Live set' });
      }
      for (const col of getColumns(m)) {
        if (col.key === targetLane) continue;
        for (const card of col.cards) {
          if (!card?.key || seen.has(card.key)) continue;
          seen.add(card.key);
          candidates.push({ key: card.key, title: card.title, meta: `In ${col.label}` });
        }
      }
      return candidates.filter(item => !filter || `${item.title || ''} ${item.meta || ''}`.toLowerCase().includes(filter));
    }

    return [];
  }

  function drawPopover() {
    if (!popoverLayerEl) return;
    const p = state.popover;
    if (!p) {
      popoverLayerEl.innerHTML = '';
      return;
    }

    if (p.type === 'new-project') {
      popoverLayerEl.innerHTML = `<div class="bd-popover is-wide" role="dialog" aria-label="New project">
        <div class="bd-pop-label">New project</div>
        <form class="bd-new-proj-form" data-board-form="new-project">
          <label class="bd-pop-field">
            <span>Project name</span>
            <input class="bd-pop-input" id="boardNewProjectTitle" name="title" type="text" maxlength="120" required autocomplete="off" placeholder="e.g. Midnight Echo" value="${esc(p.titleDraft || '')}">
          </label>
          <label class="bd-pop-field">
            <span>Due date <small>(optional)</small></span>
            <input class="bd-pop-input" id="boardNewProjectDue" name="due_date" type="date" value="${esc(p.dueDraft || '')}">
          </label>
          ${p.error ? `<p class="bd-pop-error" role="alert">${esc(p.error)}</p>` : ''}
          <div class="bd-pop-actions">
            <button class="btn small subtle" type="button" data-board="pop-close">Cancel</button>
            <button class="btn small is-primary" type="submit">Create project</button>
          </div>
        </form>
      </div>`;
      positionPopover();
      return;
    }

    if (p.type === 'today-picker' || p.type === 'col-add') {
      const label = p.type === 'today-picker'
        ? 'Choose project for today'
        : `Add to ${laneLabel(p.lane)}`;
      const items = getPickerCandidates();
      const activeIdx = Math.min(Math.max(0, p.activeIndex || 0), Math.max(0, items.length - 1));
      p.activeIndex = activeIdx;

      popoverLayerEl.innerHTML = `<div class="bd-popover is-wide" role="dialog" aria-label="${esc(label)}">
        <div class="bd-pop-label">${esc(label)}</div>
        <div class="bd-pop-search">
          <input class="bd-pop-input" id="boardPopoverFilter" type="search" placeholder="Search projects\u2026" aria-label="Search projects" autocomplete="off" spellcheck="false" value="${esc(p.filter || '')}">
        </div>
        <div class="bd-pop-list" role="listbox">
          ${renderPickerItems(items, activeIdx, p.type)}
        </div>
      </div>`;
      positionPopover();
      return;
    }

    if (p.type === 'card-move') {
      const cols = availableColumns(findCard(p.key)).filter(c => c !== p.lane);
      popoverLayerEl.innerHTML = `<div class="bd-popover" role="menu" aria-label="Move project">
        <div class="bd-pop-label">Move to</div>
        <div class="bd-pop-list">
          ${cols.map(col => `<button type="button" role="menuitem" class="bd-pop-item" data-board="pop-move" data-key="${esc(p.key)}" data-column="${esc(col)}"><span>${esc(laneLabel(col))}</span></button>`).join('')}
          <hr class="bd-pop-sep">
          <button type="button" role="menuitem" class="bd-pop-item" data-board="pop-hold" data-key="${esc(p.key)}"><span>Put on hold</span></button>
          <button type="button" role="menuitem" class="bd-pop-item is-danger" data-board="pop-dismiss" data-key="${esc(p.key)}"><span>Set aside</span></button>
        </div>
      </div>`;
      positionPopover();
      return;
    }

    if (p.type === 'card-add-lane') {
      popoverLayerEl.innerHTML = `<div class="bd-popover" role="menu" aria-label="Add to board">
        <div class="bd-pop-label">Add to column</div>
        <div class="bd-pop-list">
          ${availableColumns(findCard(p.key)).map(col => `<button type="button" role="menuitem" class="bd-pop-item" data-board="pop-move" data-key="${esc(p.key)}" data-column="${esc(col)}"><span>${esc(laneLabel(col))}</span></button>`).join('')}
        </div>
      </div>`;
      positionPopover();
    }
  }

  function renderPickerItems(items, activeIdx, type) {
    if (!items.length) {
      return '<p class="bd-pop-empty">No matching projects.</p>';
    }
    const action = type === 'today-picker' ? 'pop-pick-today' : 'pop-add-col';
    return items.map((item, idx) => `<button type="button" role="option" aria-selected="${idx === activeIdx}" class="bd-pop-item${idx === activeIdx ? ' is-active' : ''}" data-board="${action}" data-key="${esc(item.key)}" data-index="${idx}">
      <span class="bd-pop-item-title">${esc(item.title)}</span>
      ${item.meta ? `<small>${esc(item.meta)}</small>` : ''}
    </button>`).join('');
  }

  function positionPopover() {
    if (!state.popover || !popoverLayerEl) return;
    const pop = popoverLayerEl.querySelector('.bd-popover');
    const trigger = getPopoverTriggerEl();
    if (!pop || !trigger) return;

    const tr = trigger.getBoundingClientRect();
    const popW = pop.offsetWidth || 260;
    const popH = pop.offsetHeight || 220;
    const margin = 8;

    let left = tr.right - popW;
    if (left < margin) left = tr.left;
    left = Math.max(margin, Math.min(left, window.innerWidth - popW - margin));

    let top = tr.bottom + 6;
    if (top + popH > window.innerHeight - margin && tr.top - 6 - popH >= margin) {
      top = tr.top - 6 - popH;
    } else {
      top = Math.max(margin, Math.min(top, window.innerHeight - popH - margin));
    }

    pop.style.left = `${Math.round(left)}px`;
    pop.style.top = `${Math.round(top)}px`;
  }

  // ---- Drag and Drop Handlers ----------------------------------------------

  function onDragStart(event) {
    const target = event.target instanceof Element ? event.target : null;
    const cardEl = target?.closest('article.bd-card[data-key]');
    if (!cardEl || !cardEl.closest('#boardColumns')) return;
    const key = cardEl.dataset.key || '';
    const col = cardEl.dataset.column || '';
    if (!key || !col) return;

    closePopover({ returnFocus: false });
    state.dragKey = key;
    state.dragFromCol = col;
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', key);
    }
    requestAnimationFrame(() => {
      cardEl.classList.add('is-dragging');
    });
  }

  function onDragEnd() {
    state.dragKey = '';
    state.dragFromCol = '';
    mainEl?.querySelectorAll('.bd-card.is-dragging').forEach(el => el.classList.remove('is-dragging'));
    mainEl?.querySelectorAll('.bd-col.is-drag-over').forEach(el => el.classList.remove('is-drag-over'));
  }

  function onDragOver(event) {
    const target = event.target instanceof Element ? event.target : null;
    const colEl = target?.closest('.bd-col[data-col-lane]');
    if (!colEl || !state.dragKey) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    const targetCol = colEl.dataset.colLane || '';
    mainEl?.querySelectorAll('.bd-col.is-drag-over').forEach(el => {
      if (el !== colEl) el.classList.remove('is-drag-over');
    });
    if (targetCol && targetCol !== state.dragFromCol) {
      colEl.classList.add('is-drag-over');
    }
  }

  function onDragLeave(event) {
    const target = event.target instanceof Element ? event.target : null;
    const colEl = target?.closest('.bd-col[data-col-lane]');
    if (!colEl) return;
    const related = event.relatedTarget instanceof Node ? event.relatedTarget : null;
    if (!related || !colEl.contains(related)) {
      colEl.classList.remove('is-drag-over');
    }
  }

  async function onDrop(event) {
    const target = event.target instanceof Element ? event.target : null;
    const colEl = target?.closest('.bd-col[data-col-lane]');
    const targetCol = colEl?.dataset.colLane || '';
    const key = state.dragKey || event.dataTransfer?.getData('text/plain') || '';
    const fromCol = state.dragFromCol || findCard(key)?.column || '';

    onDragEnd();
    if (!colEl) return;
    event.preventDefault();

    if (!key || !targetCol || targetCol === fromCol) return;
    await moveCard(key, targetCol, { fromCol });
  }

  // ---- Event Handlers ------------------------------------------------------

  function onDocumentPointerDown(event) {
    if (!state.popover || !popoverLayerEl) return;
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    if (target.closest('.bd-popover')) return;
    const trigger = getPopoverTriggerEl();
    if (trigger && trigger.contains(target)) return;
    closePopover({ returnFocus: false });
  }

  function onToggle(event) {
    const el = event.target;
    if (el instanceof HTMLDetailsElement && el.id === 'boardOtherLiveSets') {
      state.otherSetsOpen = el.open;
    }
  }

  async function onClick(event) {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;

    const btn = target.closest('[data-board]');
    if (!btn) {
      const cardEl = target.closest('.bd-card');
      if (cardEl && !target.closest('.bd-card-actions') && !target.closest('.bd-list-row-actions') && !target.closest('.bd-card-forward') && !target.closest('.bd-popover')) {
        const key = cardEl.dataset.key;
        if (key) openProjectPage(key, { from: 'board' });
      }
      return;
    }

    if (btn.disabled) return;
    const kind = btn.dataset.board;

    if (kind === 'guide') {
      window.Guide?.open?.();
      return;
    }
    if (kind === 'retry') {
      state.error = '';
      await refresh({ force: true });
      return;
    }
    if (kind === 'open-card') {
      const key = btn.dataset.key;
      if (key) openProjectPage(key, { from: 'board' });
      return;
    }
    if (kind === 'open-live') {
      await openInLive(btn.dataset.key, btn.dataset.title, btn);
      return;
    }
    if (kind === 'new-project') {
      if (state.popover?.type === 'new-project') closePopover();
      else openPopover({ type: 'new-project' }, btn);
      return;
    }
    if (kind === 'pop-close') {
      closePopover({ returnFocus: true });
      return;
    }
    if (kind === 'view-mode') {
      const nextMode = btn.dataset.mode === 'list' ? 'list' : 'board';
      if (nextMode === state.activeMode) return;
      state.activeMode = nextMode;
      closePopover({ returnFocus: false });
      draw();
      return;
    }
    if (kind === 'tray-toggle') {
      state.trayCollapsed = !state.trayCollapsed;
      writeTrayCollapsed(state.trayCollapsed);
      draw();
      return;
    }
    if (kind === 'onboarding-toggle') {
      state.showAllOnboarding = !state.showAllOnboarding;
      draw();
      mainEl?.querySelector('[data-board="onboarding-toggle"]')?.focus({ preventScroll: true });
      return;
    }
    if (kind === 'tray-show-all') {
      state.showAllTray = true;
      draw();
      return;
    }
    if (kind === 'tray-show-less') {
      state.showAllTray = false;
      draw();
      return;
    }
    if (kind === 'tray-adopt') {
      await adoptTrayItem(btn.dataset.key);
      return;
    }
    if (kind === 'tray-dismiss') {
      await dismissProject(btn.dataset.key, btn.dataset.title, { fromTray: true });
      return;
    }
    if (kind === 'tray-merge') {
      await mergeTrayItem(btn.dataset.key, btn.dataset.targetKey, btn.dataset.targetTitle);
      return;
    }
    if (kind === 'forward') {
      await advanceCard(btn.dataset.key);
      return;
    }
    if (kind === 'pick-chip' || kind === 'make-today' || kind === 'pop-pick-today') {
      await pickToday(btn.dataset.key);
      return;
    }
    if (kind === 'pick-today') {
      if (state.popover?.type === 'today-picker') closePopover();
      else openPopover({ type: 'today-picker' }, btn);
      return;
    }
    if (kind === 'add-to-col') {
      const lane = btn.dataset.lane || 'idea';
      if (state.popover?.type === 'col-add' && state.popover?.lane === lane) closePopover();
      else openPopover({ type: 'col-add', lane }, btn);
      return;
    }
    if (kind === 'move-menu') {
      const key = btn.dataset.key;
      const lane = btn.dataset.lane || '';
      if (state.popover?.type === 'card-move' && state.popover?.key === key) closePopover();
      else openPopover({ type: 'card-move', key, lane }, btn);
      return;
    }
    if (kind === 'add-to-board') {
      const key = btn.dataset.key;
      if (state.popover?.type === 'card-add-lane' && state.popover?.key === key) closePopover();
      else openPopover({ type: 'card-add-lane', key }, btn);
      return;
    }
    if (kind === 'pop-add-col') {
      const lane = state.popover?.lane;
      if (lane) await moveCard(btn.dataset.key, lane);
      return;
    }
    if (kind === 'pop-move') {
      const col = btn.dataset.column || 'idea';
      await moveCard(btn.dataset.key, col);
      return;
    }
    if (kind === 'pop-hold') {
      const card = findCard(btn.dataset.key);
      await holdCard(btn.dataset.key, card?.title);
      return;
    }
    if (kind === 'pop-dismiss') {
      const card = findCard(btn.dataset.key);
      await dismissProject(btn.dataset.key, card?.title);
      return;
    }
    if (kind === 'resume-card') {
      const card = findCard(btn.dataset.key);
      await resumeCard(btn.dataset.key, card?.title);
      return;
    }
    if (kind === 'bring-back-aside') {
      const card = findCard(btn.dataset.key);
      if (card) await bringBackAside(card);
      return;
    }
    if (kind === 'bring-back-released' || kind === 'bring-back') {
      const card = findCard(btn.dataset.key);
      if (card) await bringBackReleased(card);
      return;
    }
    if (kind === 'today-task-edit') {
      state.editingTodayTask = true;
      draw();
      const input = mainEl?.querySelector('#boardTodayTaskInput');
      input?.focus();
      input?.select();
      return;
    }
    if (kind === 'today-task-cancel') {
      state.editingTodayTask = false;
      draw();
      mainEl?.querySelector('[data-board="today-task-edit"]')?.focus();
      return;
    }
    if (kind === 'today-task-done') {
      const today = state.model?.today;
      const prevText = String(today?.next_task || '');
      btn.classList.add('is-checked');
      await completeTodayTask(btn.dataset.key, prevText);
      return;
    }
    if (kind === 'due-done') {
      const key = btn.dataset.key;
      const idAttr = btn.dataset.id;
      const match = (state.model?.due_today || []).find(
        item => String(item.song_key) === String(key) && String(item.id) === String(idAttr)
      );
      btn.classList.add('is-checked');
      await completeDueTask(key, match ? match.id : idAttr, match?.text || '');
      return;
    }
    if (kind === 'tab') {
      const nextTab = btn.dataset.tab || 'board';
      if (nextTab === state.tab) return;
      state.tab = nextTab;
      closePopover({ returnFocus: false });
      draw();
    }
  }

  async function onSubmit(event) {
    const form = event.target;
    if (!(form instanceof HTMLFormElement)) return;
    if (form.dataset.boardForm === 'today-task') {
      event.preventDefault();
      const today = state.model?.today;
      if (!today?.key) return;
      const text = String(form.elements.task?.value || '').trim();
      if (text === String(today.next_task || '')) {
        state.editingTodayTask = false;
        draw();
        mainEl?.querySelector('[data-board="today-task-edit"]')?.focus();
        return;
      }
      await saveTodayTask(today.key, text);
      return;
    }
    if (form.dataset.boardForm === 'new-project') {
      event.preventDefault();
      const title = form.elements.title?.value || '';
      const dueDate = form.elements.due_date?.value || '';
      await createPlannedProject(title, dueDate);
    }
  }

  function onInput(event) {
    const target = event.target;
    if (!(target instanceof HTMLInputElement)) return;

    if (target.id === 'boardSearch') {
      state.search = target.value;
      const viewEl = mainEl?.querySelector('#boardView');
      if (viewEl && state.model) {
        viewEl.innerHTML = renderActiveTab(state.model);
      }
      return;
    }

    if (target.id === 'boardNewProjectTitle' && state.popover?.type === 'new-project') {
      state.popover.titleDraft = target.value;
      if (state.popover.error) {
        state.popover.error = '';
        const errEl = popoverLayerEl?.querySelector('.bd-pop-error');
        if (errEl) errEl.remove();
      }
      return;
    }

    if (target.id === 'boardNewProjectDue' && state.popover?.type === 'new-project') {
      state.popover.dueDraft = target.value;
      return;
    }

    if (target.id === 'boardPopoverFilter' && state.popover) {
      state.popover.filter = target.value;
      state.popover.activeIndex = 0;
      const list = popoverLayerEl?.querySelector('.bd-pop-list');
      if (list) {
        const items = getPickerCandidates();
        list.innerHTML = renderPickerItems(items, 0, state.popover.type);
        positionPopover();
      }
    }
  }

  function onKeydown(event) {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;

    if (target.id === 'boardSearch' && event.key === 'Escape') {
      if (state.search) {
        event.preventDefault();
        state.search = '';
        target.value = '';
        const viewEl = mainEl?.querySelector('#boardView');
        if (viewEl && state.model) viewEl.innerHTML = renderActiveTab(state.model);
      }
      return;
    }

    if (state.editingTodayTask && target.closest('.bd-today-task-form') && event.key === 'Escape') {
      event.preventDefault();
      state.editingTodayTask = false;
      draw();
      mainEl?.querySelector('[data-board="today-task-edit"]')?.focus();
      return;
    }

    if (target.closest('[role="tablist"]') && (event.key === 'ArrowRight' || event.key === 'ArrowLeft')) {
      const tabs = [...mainEl.querySelectorAll('[data-board="tab"]')];
      const idx = tabs.indexOf(document.activeElement);
      if (idx >= 0) {
        event.preventDefault();
        const nextIdx = (idx + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
        const nextBtn = tabs[nextIdx];
        if (nextBtn) {
          state.tab = nextBtn.dataset.tab || 'board';
          draw();
          mainEl?.querySelector(`[data-board="tab"][data-tab="${CSS.escape(state.tab)}"]`)?.focus();
        }
      }
      return;
    }

    const pop = target.closest('.bd-popover');
    if (pop && state.popover) {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        closePopover({ returnFocus: true });
        return;
      }

      if (state.popover.type === 'today-picker' || state.popover.type === 'col-add') {
        const items = getPickerCandidates();
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          if (!items.length) return;
          const delta = event.key === 'ArrowDown' ? 1 : -1;
          const next = (state.popover.activeIndex + delta + items.length) % items.length;
          state.popover.activeIndex = next;
          const els = [...pop.querySelectorAll('.bd-pop-item')];
          els.forEach((el, i) => {
            el.classList.toggle('is-active', i === next);
            el.setAttribute('aria-selected', String(i === next));
            if (i === next) el.scrollIntoView({ block: 'nearest' });
          });
          return;
        }
        if (event.key === 'Enter' && target.id === 'boardPopoverFilter') {
          event.preventDefault();
          const chosen = items[state.popover.activeIndex || 0];
          if (chosen) {
            if (state.popover.type === 'today-picker') pickToday(chosen.key);
            else if (state.popover.lane) moveCard(chosen.key, state.popover.lane);
          }
          return;
        }
      } else if (state.popover.type !== 'new-project' && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
        const buttons = [...pop.querySelectorAll('.bd-pop-item')];
        if (buttons.length) {
          event.preventDefault();
          const idx = buttons.indexOf(document.activeElement);
          const next = (idx + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
          buttons[next]?.focus();
        }
      }
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      if (document.getElementById('boardRoot')) {
        mount();
      }
    }, { once: true });
  } else if (document.getElementById('boardRoot')) {
    mount();
  }

  return { show, refresh, syncLiveSongKey };
})();
