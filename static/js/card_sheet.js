<<<<<<< Updated upstream
/* Full-width ProjectPage (replaces slide-over CardSheet).
   Exposes:
     window.ProjectPage = { open(key, opts = {}), close(), isOpen() }
     window.CardSheet   = { open(key, fallbackName = ''), close() }  // compatibility alias */
window.ProjectPage = (() => {
=======
/* Unified, Apple-calm 5-section Project Card Sheet.
   Exposes window.CardSheet = { open(key, fallbackProjectName), close() }. */
window.CardSheet = (() => {
>>>>>>> Stashed changes
  'use strict';

  const STAGE_LABELS = {
    idea: 'Idea',
    production: 'Production',
    recording: 'Recording',
    mixing: 'Mixing',
    mastering: 'Mastering',
    released: 'Released',
  };

<<<<<<< Updated upstream
  const RAIL_STEPS = [
    { key: 'idea', label: 'Idea' },
    { key: 'produce', label: 'Produce' },
    { key: 'mix', label: 'Mix' },
    { key: 'master', label: 'Master' },
    { key: 'released', label: 'Released' },
  ];

  const COLUMN_LABELS = {
    idea: 'Idea',
    produce: 'Produce',
    mix: 'Mix',
    master: 'Master',
    released: 'Released',
  };

  const ICONS = {
    back: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 3.5 5.5 8 10 12.5"/></svg>',
=======
  const LANES = [
    ['produce', 'Produce'],
    ['mix', 'Mix'],
    ['master', 'Master'],
  ];

  const ICONS = {
>>>>>>> Stashed changes
    close: '<svg viewBox="0 0 14 14" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M3.5 3.5l7 7M10.5 3.5l-7 7"/></svg>',
    pencil: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11.5 2.5a1.5 1.5 0 0 1 2.1 2.1L5.2 13l-2.9.7.7-2.9 8.5-8.3Z"/></svg>',
    check: '<svg viewBox="0 0 14 14" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 7.5 5.5 10.5 11.5 3.5"/></svg>',
    chevron: '<svg class="cs-chevron" viewBox="0 0 14 14" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 3l4 4-4 4"/></svg>',
<<<<<<< Updated upstream
    external: '<svg viewBox="0 0 14 14" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 2.5H3a1 1 0 0 0-1 1v7.5a1 1 0 0 0 1 1h7.5a1 1 0 0 0 1-1V8"/><path d="M8.5 2h3.5v3.5M6.5 7.5 12 2"/></svg>',
=======
>>>>>>> Stashed changes
  };

  const state = {
    open: false,
<<<<<<< Updated upstream
    origin: 'board', // 'board' | 'activity'
=======
>>>>>>> Stashed changes
    loading: false,
    busy: false,
    key: '',
    fallbackProjectName: '',
<<<<<<< Updated upstream
    pendingOpenRelease: false,
=======
>>>>>>> Stashed changes
    notFound: false,
    error: '',
    detail: null,
    renaming: false,
    holdFormOpen: false,
    editingNextStep: false,
    doneTasksOpen: false,
    filesOpen: false,
    sessionsOpen: false,
    mergeOpen: false,
    mergeQuery: '',
    mergeProjects: null,
    mergeLoading: false,
    mergeError: '',
<<<<<<< Updated upstream
    releaseOpen: false,
    releaseError: '',
    releaseSubmitting: false,
    reports: {},         // { [fileName]: { loading, error, data, open } }
    notesDirty: false,
    notesStatus: '',     // '' | 'saving' | 'saved' | 'error'
=======
    reports: {},         // { [fileName]: { loading, error, data, open } }
>>>>>>> Stashed changes
    drafts: {
      todoText: '',
      todoDate: '',
      holdReason: '',
      holdUntil: '',
<<<<<<< Updated upstream
      notes: '',
      releaseDate: '',
      releaseNote: '',
      releaseLink: '',
    },
  };

  let mountEl = null;
=======
    },
  };

  let backdropEl = null;
  let sheetEl = null;
>>>>>>> Stashed changes
  let triggerEl = null;
  let loadController = null;
  let loadSeq = 0;
  let notesObserver = null;
<<<<<<< Updated upstream
  let hiddenObserver = null;
  let notesSaveTimer = null;
  let notesSavedFadeTimer = null;
  let globalListenersBound = false;
=======
>>>>>>> Stashed changes

  // ---- helpers -------------------------------------------------------------

  function esc(value) {
    if (typeof window.escapeHtml === 'function') return window.escapeHtml(String(value ?? ''));
    return String(value ?? '').replace(/[&<>"']/g, c => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    }[c]));
  }

  function notify(message, action = null) {
    if (typeof window.toast === 'function') window.toast(message, action);
  }

<<<<<<< Updated upstream
=======
  async function confirmAction(opts) {
    if (typeof window.confirmDialog === 'function') return window.confirmDialog(opts);
    return window.confirm(opts.title);
  }

>>>>>>> Stashed changes
  function stageLabel(stage) {
    const raw = String(stage || '').trim();
    if (!raw) return 'Idea';
    return STAGE_LABELS[raw.toLowerCase()] || (raw.charAt(0).toUpperCase() + raw.slice(1));
  }

  function localIso(date) {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  }

  function daysFromToday(days) {
    const d = new Date();
    d.setDate(d.getDate() + days);
    return localIso(d);
  }

  function fmtDur(seconds) {
    if (window.fmt && typeof window.fmt.dur === 'function') return window.fmt.dur(seconds);
    const s = Math.max(0, Number(seconds) || 0);
    if (!s || s < 60) return s > 0 ? '<1m' : '0m';
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    return h > 0 ? `${h}h ${m}m` : `${m}m`;
  }

  function fmtShortDate(iso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
    if (!m) return String(iso || '');
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    const opts = { month: 'short', day: 'numeric' };
    if (d.getFullYear() !== new Date().getFullYear()) opts.year = 'numeric';
    return d.toLocaleDateString(undefined, opts);
  }

<<<<<<< Updated upstream
  function isSafeHttpUrl(raw) {
    const str = String(raw || '').trim();
    return /^https?:\/\/\S+$/i.test(str);
  }

=======
>>>>>>> Stashed changes
  function emitBoardChanged() {
    window.dispatchEvent(new CustomEvent('board:changed', { detail: { key: state.key } }));
  }

  function higherModalOpen() {
    return Boolean(
<<<<<<< Updated upstream
      document.querySelector(
        '#modal.show, #notesModal.show, #categoryModal.show, #detailModal.is-open, ' +
        '#guideBackdrop.is-open, #guideBackdrop:not([hidden]), dialog[open]'
      )
    );
  }

  function isOpen() {
    return Boolean(state.open && mountEl && !mountEl.hidden);
  }

  function ensureMount() {
    if (mountEl && mountEl.isConnected) return mountEl;
    mountEl = document.getElementById('appProject');
    if (!mountEl) {
      mountEl = document.createElement('section');
      mountEl.id = 'appProject';
      mountEl.hidden = true;
      const app = document.getElementById('app');
      const board = document.getElementById('appBoard');
      if (board && board.parentNode) {
        board.parentNode.insertBefore(mountEl, board.nextSibling);
      } else if (app) {
        app.appendChild(mountEl);
      } else {
        document.body.appendChild(mountEl);
      }
    }
    mountEl.classList.add('pp-mount');

    if (!mountEl.dataset.ppBound) {
      mountEl.dataset.ppBound = 'true';
      mountEl.addEventListener('click', onPageClick);
      mountEl.addEventListener('submit', onPageSubmit);
      mountEl.addEventListener('change', onPageChange);
      mountEl.addEventListener('input', onPageInput);
      mountEl.addEventListener('focusout', onPageFocusOut);
      mountEl.addEventListener('keydown', onPageKeydown);
      mountEl.addEventListener('toggle', onPageToggle, true);

      hiddenObserver?.disconnect();
      hiddenObserver = new MutationObserver(() => {
        if (state.open && mountEl.hidden) {
          cleanupOnExternalHide();
        }
      });
      hiddenObserver.observe(mountEl, { attributes: true, attributeFilter: ['hidden'] });
    }

    if (!globalListenersBound) {
      globalListenersBound = true;
      document.addEventListener('keydown', onDocumentKeydown, true);
    }

    return mountEl;
=======
      document.querySelector('#modal.show, #notesModal.show, #categoryModal.show, #detailModal.is-open, dialog[open]')
    );
  }

  function ensureDom() {
    if (backdropEl && backdropEl.isConnected) return;
    backdropEl = document.createElement('div');
    backdropEl.id = 'cardSheetBackdrop';
    backdropEl.className = 'cs-backdrop';
    backdropEl.hidden = true;
    backdropEl.setAttribute('aria-hidden', 'true');

    sheetEl = document.createElement('div');
    sheetEl.id = 'cardSheet';
    sheetEl.className = 'cs-sheet';
    sheetEl.setAttribute('role', 'dialog');
    sheetEl.setAttribute('aria-modal', 'true');
    sheetEl.setAttribute('aria-labelledby', 'csTitle');
    sheetEl.tabIndex = -1;

    backdropEl.appendChild(sheetEl);
    document.body.appendChild(backdropEl);

    backdropEl.addEventListener('click', onBackdropClick);
    sheetEl.addEventListener('click', onSheetClick);
    sheetEl.addEventListener('submit', onSheetSubmit);
    sheetEl.addEventListener('change', onSheetChange);
    sheetEl.addEventListener('input', onSheetInput);
    sheetEl.addEventListener('keydown', onSheetKeydown);
    sheetEl.addEventListener('toggle', onSheetToggle, true);
    document.addEventListener('keydown', onDocumentKeydown, true);
>>>>>>> Stashed changes
  }

  // ---- API helpers ---------------------------------------------------------

  async function apiGet(url, signal) {
    const res = await fetch(url, { cache: 'no-store', signal });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || `Request failed (${res.status})`);
      err.status = res.status;
      throw err;
    }
    return data;
  }

  async function apiPost(url, payload) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.error || data.ok === false) {
      const err = new Error(data.error || 'That change did not save. Try again.');
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

<<<<<<< Updated upstream
  function syncNotesDraftFromDetail(project, { force = false } = {}) {
    if (!project) return;
    if (force || !state.notesDirty) {
      state.drafts.notes = String(project.notes || '');
      state.notesDirty = false;
    }
  }

=======
>>>>>>> Stashed changes
  async function refreshProject({ quiet = false } = {}) {
    if (!state.key) return null;
    loadController?.abort();
    loadController = new AbortController();
    const seq = ++loadSeq;
    if (!quiet) {
      state.loading = true;
      state.notFound = false;
      state.error = '';
      render();
    }
    try {
      const data = await apiGet(`/api/planner?key=${encodeURIComponent(state.key)}`, loadController.signal);
      if (seq !== loadSeq || !state.open) return null;
      state.detail = data;
<<<<<<< Updated upstream
      syncNotesDraftFromDetail(data?.project);
      state.loading = false;
      state.notFound = false;
      state.error = '';
      if (state.pendingOpenRelease && data?.project) {
        state.pendingOpenRelease = false;
        prepareReleaseDraft(data.project);
        state.releaseOpen = true;
      }
      render();
      if (state.releaseOpen) {
        mountEl?.querySelector('#ppReleaseDate')?.focus({ preventScroll: true });
      }
=======
      state.loading = false;
      state.notFound = false;
      state.error = '';
      render();
>>>>>>> Stashed changes
      return data;
    } catch (error) {
      if (error.name === 'AbortError' || seq !== loadSeq || !state.open) return null;
      state.loading = false;
<<<<<<< Updated upstream
      state.pendingOpenRelease = false;
=======
>>>>>>> Stashed changes
      if (error.status === 404) {
        state.detail = null;
        state.notFound = true;
        state.error = '';
      } else {
        state.error = error.message || 'Project details could not load.';
      }
      render();
      return null;
    }
  }

  async function loadMergeProjects() {
    state.mergeLoading = true;
    state.mergeError = '';
    render();
    try {
      const data = await apiGet('/api/planner');
<<<<<<< Updated upstream
      state.mergeProjects = Array.isArray(data.projects) ? data.projects : [];
=======
      const list = Array.isArray(data.projects) ? data.projects : [];
      state.mergeProjects = list;
>>>>>>> Stashed changes
    } catch (error) {
      state.mergeError = error.message || 'Could not load projects.';
    } finally {
      state.mergeLoading = false;
      render();
<<<<<<< Updated upstream
      mountEl?.querySelector('#csMergeSearch')?.focus({ preventScroll: true });
=======
      const input = sheetEl?.querySelector('#csMergeSearch');
      input?.focus({ preventScroll: true });
>>>>>>> Stashed changes
    }
  }

  async function loadFileReport(fileName, { force = false } = {}) {
    if (!fileName) return null;
    const prev = state.reports[fileName];
    if (!force && prev && (prev.loading || prev.data)) return prev.data || null;
    state.reports[fileName] = { ...(prev || {}), loading: true, error: '', open: true };
    render();
    try {
      const data = await apiGet(`/api/project-report?project=${encodeURIComponent(fileName)}`);
      if (!state.open) return null;
      state.reports[fileName] = { loading: false, error: '', data, open: true };
      render();
      return data;
    } catch (error) {
      if (!state.open) return null;
      state.reports[fileName] = { loading: false, error: error.message || 'Could not load sessions.', data: null, open: true };
      render();
      return null;
    }
  }

  async function loadAllFileReportsIfNeeded() {
    const files = state.detail?.project?.files || [];
    if (!files.length) return;
<<<<<<< Updated upstream
=======
    const first = files[0].name;
>>>>>>> Stashed changes
    await Promise.all(files.map((f, idx) => {
      const cur = state.reports[f.name];
      if (cur && (cur.data || cur.loading)) return Promise.resolve();
      const shouldOpen = idx === 0 && files.length === 1;
      state.reports[f.name] = { loading: true, error: '', data: null, open: shouldOpen };
      return apiGet(`/api/project-report?project=${encodeURIComponent(f.name)}`)
        .then(data => {
          if (!state.open) return;
          state.reports[f.name] = {
            loading: false,
            error: '',
            data,
            open: state.reports[f.name]?.open ?? shouldOpen,
          };
        })
        .catch(err => {
          if (!state.open) return;
          state.reports[f.name] = {
            loading: false,
            error: err.message || 'Could not load sessions.',
            data: null,
            open: state.reports[f.name]?.open ?? shouldOpen,
          };
        });
    }));
    if (state.open) render();
  }

<<<<<<< Updated upstream
  // ---- Notes autosave ------------------------------------------------------

  function updateNotesStatusDom(status, label) {
    state.notesStatus = status;
    const el = mountEl?.querySelector('#ppNotesStatus');
    if (!el) return;
    el.textContent = label || '';
    el.dataset.status = status || '';
  }

  function clearNotesTimers() {
    window.clearTimeout(notesSaveTimer);
    window.clearTimeout(notesSavedFadeTimer);
    notesSaveTimer = null;
    notesSavedFadeTimer = null;
  }

  async function persistNotes(key, text) {
    if (!key) return;
    const savedOnServer = String(state.detail?.project?.notes || '');
    if (text === savedOnServer && !state.notesDirty) return;
    updateNotesStatusDom('saving', 'Saving…');
    try {
      const data = await apiPost('/api/planner', { action: 'notes', key, text });
      if (state.key === key && state.detail?.project) {
        state.detail.project.notes = data?.project?.notes ?? text;
        if (state.drafts.notes === text) {
          state.notesDirty = false;
        }
      }
      updateNotesStatusDom('saved', 'Saved');
      window.clearTimeout(notesSavedFadeTimer);
      notesSavedFadeTimer = window.setTimeout(() => {
        if (state.notesStatus === 'saved') updateNotesStatusDom('', '');
      }, 2000);
    } catch (error) {
      updateNotesStatusDom('error', 'Not saved');
      notify(error.message || 'Could not save notes.');
    }
  }

  function scheduleNotesSave() {
    const key = state.key;
    const text = state.drafts.notes;
    clearNotesTimers();
    updateNotesStatusDom('saving', 'Saving…');
    notesSaveTimer = window.setTimeout(() => {
      notesSaveTimer = null;
      persistNotes(key, state.drafts.notes);
    }, 600);
    return text;
  }

  function flushPendingNotes() {
    if (notesSaveTimer) {
      window.clearTimeout(notesSaveTimer);
      notesSaveTimer = null;
    }
    if (state.notesDirty && state.key) {
      persistNotes(state.key, state.drafts.notes);
    }
  }

  // ---- Public open / close -------------------------------------------------

  function resetTransientState() {
    clearNotesTimers();
=======
  // ---- Public open / close -------------------------------------------------

  function resetTransientState() {
>>>>>>> Stashed changes
    state.loading = false;
    state.busy = false;
    state.notFound = false;
    state.error = '';
    state.detail = null;
    state.renaming = false;
    state.holdFormOpen = false;
    state.editingNextStep = false;
    state.doneTasksOpen = false;
    state.filesOpen = false;
    state.sessionsOpen = false;
    state.mergeOpen = false;
    state.mergeQuery = '';
    state.mergeProjects = null;
    state.mergeLoading = false;
    state.mergeError = '';
<<<<<<< Updated upstream
    state.releaseOpen = false;
    state.releaseError = '';
    state.releaseSubmitting = false;
    state.reports = {};
    state.notesDirty = false;
    state.notesStatus = '';
    state.drafts = {
      todoText: '',
      todoDate: '',
      holdReason: '',
      holdUntil: '',
      notes: '',
      releaseDate: localIso(new Date()),
      releaseNote: '',
      releaseLink: '',
    };
  }

  function cleanupOnExternalHide() {
    flushPendingNotes();
    loadController?.abort();
    loadSeq++;
    notesObserver?.disconnect();
    notesObserver = null;
    state.open = false;
    state.releaseOpen = false;
    state.pendingOpenRelease = false;
  }

  function open(key, opts = {}) {
    const el = ensureMount();
    flushPendingNotes();
    if (!state.open) {
      const active = document.activeElement;
      triggerEl = (active instanceof HTMLElement && !el.contains(active)) ? active : null;
    }
    const rawFrom = opts?.from;
    const origin = (rawFrom === 'activity' || rawFrom === 'dashboard') ? 'activity' : 'board';
    resetTransientState();
    state.open = true;
    state.origin = origin;
    state.key = String(key || '');
    state.fallbackProjectName = String(opts?.fallbackName || '');
    state.pendingOpenRelease = Boolean(opts?.openRelease);

    window.setActiveView?.('project', { origin });
    el.hidden = false;
=======
    state.reports = {};
    state.drafts = { todoText: '', todoDate: '', holdReason: '', holdUntil: '' };
  }

  function open(key, fallbackProjectName = '') {
    ensureDom();
    if (!state.open) {
      triggerEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    }
    resetTransientState();
    state.open = true;
    state.key = String(key || '');
    state.fallbackProjectName = String(fallbackProjectName || '');

    document.documentElement.classList.add('cs-open');
    backdropEl.hidden = false;
    backdropEl.classList.add('is-open');
    backdropEl.setAttribute('aria-hidden', 'false');
>>>>>>> Stashed changes

    if (!state.key) {
      state.notFound = true;
      render();
<<<<<<< Updated upstream
      focusPageEntry();
=======
      focusSheetEntry();
>>>>>>> Stashed changes
      return;
    }

    state.loading = true;
    render();
<<<<<<< Updated upstream
    focusPageEntry();
    window.scrollTo?.({ top: 0, behavior: 'auto' });
=======
    focusSheetEntry();
>>>>>>> Stashed changes
    refreshProject({ quiet: false });
  }

  function close() {
    if (!state.open) return;
<<<<<<< Updated upstream
    flushPendingNotes();
=======
>>>>>>> Stashed changes
    loadController?.abort();
    loadSeq++;
    notesObserver?.disconnect();
    notesObserver = null;
<<<<<<< Updated upstream
    state.releaseOpen = false;
    state.pendingOpenRelease = false;
    state.open = false;

    if (mountEl) mountEl.hidden = true;

    const targetView = state.origin === 'activity' ? 'dashboard' : 'board';
    if (window.location?.hash?.startsWith('#project/')) {
      try {
        window.history.replaceState(null, '', `#${targetView}`);
      } catch {
        // Ignore restricted history contexts.
      }
    }
    window.setActiveView?.(targetView);

    const returnTo = triggerEl;
    triggerEl = null;
    if (returnTo && returnTo.isConnected && !returnTo.closest('[inert]') && !returnTo.closest('[hidden]')) {
=======
    state.open = false;
    document.documentElement.classList.remove('cs-open');
    if (backdropEl) {
      backdropEl.hidden = true;
      backdropEl.classList.remove('is-open');
      backdropEl.setAttribute('aria-hidden', 'true');
    }
    const returnTo = triggerEl;
    triggerEl = null;
    if (returnTo && returnTo.isConnected && !returnTo.closest('[inert]')) {
>>>>>>> Stashed changes
      returnTo.focus({ preventScroll: true });
    }
  }

<<<<<<< Updated upstream
  function focusPageEntry() {
    if (!mountEl || !state.open) return;
    const target = mountEl.querySelector('[data-pp="back"]') || mountEl;
    if (target === mountEl && !mountEl.hasAttribute('tabindex')) mountEl.tabIndex = -1;
=======
  function focusSheetEntry() {
    if (!sheetEl || !state.open) return;
    const target = sheetEl.querySelector('[data-cs="close"]') || sheetEl;
>>>>>>> Stashed changes
    target.focus({ preventScroll: true });
  }

  // ---- Focus preservation across re-renders --------------------------------

  function captureFocusSnapshot() {
<<<<<<< Updated upstream
    const active = mountEl?.contains(document.activeElement) ? document.activeElement : null;
    if (!active) return null;
    return {
      id: active.id || '',
      pp: active.dataset.pp || '',
      cs: active.dataset.cs || '',
      column: active.dataset.column || '',
=======
    const active = sheetEl?.contains(document.activeElement) ? document.activeElement : null;
    if (!active) return null;
    return {
      id: active.id || '',
      cs: active.dataset.cs || '',
      lane: active.dataset.lane || '',
>>>>>>> Stashed changes
      date: active.dataset.date || '',
      todoId: active.dataset.todoId || '',
      todoToggle: active.dataset.csTodoToggle || '',
      fileName: active.dataset.fileName || '',
      selectionStart: typeof active.selectionStart === 'number' ? active.selectionStart : null,
      selectionEnd: typeof active.selectionEnd === 'number' ? active.selectionEnd : null,
    };
  }

  function restoreFocusSnapshot(snap) {
<<<<<<< Updated upstream
    if (!snap || !mountEl) return;
    let el = null;
    if (snap.id) {
      el = mountEl.querySelector(`#${CSS.escape(snap.id)}`);
    } else if (snap.todoToggle) {
      el = mountEl.querySelector(`[data-cs-todo-toggle="${CSS.escape(snap.todoToggle)}"]`);
    } else if (snap.pp) {
      let sel = `[data-pp="${CSS.escape(snap.pp)}"]`;
      if (snap.column) sel += `[data-column="${CSS.escape(snap.column)}"]`;
      el = mountEl.querySelector(sel);
    } else if (snap.cs) {
      let sel = `[data-cs="${CSS.escape(snap.cs)}"]`;
      if (snap.date) sel += `[data-date="${CSS.escape(snap.date)}"]`;
      if (snap.todoId) sel += `[data-todo-id="${CSS.escape(snap.todoId)}"]`;
      if (snap.fileName) sel += `[data-file-name="${CSS.escape(snap.fileName)}"]`;
      el = mountEl.querySelector(sel);
=======
    if (!snap || !sheetEl) return;
    let el = null;
    if (snap.id) {
      el = sheetEl.querySelector(`#${CSS.escape(snap.id)}`);
    } else if (snap.todoToggle) {
      el = sheetEl.querySelector(`[data-cs-todo-toggle="${CSS.escape(snap.todoToggle)}"]`);
    } else if (snap.cs) {
      let sel = `[data-cs="${CSS.escape(snap.cs)}"]`;
      if (snap.lane) sel += `[data-lane="${CSS.escape(snap.lane)}"]`;
      if (snap.date) sel += `[data-date="${CSS.escape(snap.date)}"]`;
      if (snap.todoId) sel += `[data-todo-id="${CSS.escape(snap.todoId)}"]`;
      if (snap.fileName) sel += `[data-file-name="${CSS.escape(snap.fileName)}"]`;
      el = sheetEl.querySelector(sel);
>>>>>>> Stashed changes
    }
    if (el && !el.disabled) {
      el.focus({ preventScroll: true });
      if (snap.selectionStart !== null && typeof el.setSelectionRange === 'function') {
        try {
          el.setSelectionRange(snap.selectionStart, snap.selectionEnd ?? snap.selectionStart);
        } catch {
<<<<<<< Updated upstream
          // Ignore input types without selection ranges.
        }
      }
    } else if (!mountEl.contains(document.activeElement)) {
      focusPageEntry();
    }
  }

=======
          // Ignore input types that do not support selection ranges (e.g. date).
        }
      }
    } else if (!sheetEl.contains(document.activeElement)) {
      focusSheetEntry();
    }
  }

  function focusableInsideSheet() {
    if (!sheetEl) return [];
    const selector = [
      'a[href]',
      'button:not(:disabled)',
      'input:not(:disabled):not([type="hidden"])',
      'select:not(:disabled)',
      'textarea:not(:disabled)',
      'summary',
      '[tabindex]:not([tabindex="-1"])',
    ].join(',');
    return [...sheetEl.querySelectorAll(selector)].filter(el => {
      if (el.closest('[hidden]')) return false;
      const closedDetails = el.closest('details:not([open])');
      if (closedDetails && el.parentElement !== closedDetails) return false;
      if (el.offsetParent === null && getComputedStyle(el).position !== 'fixed') return false;
      return true;
    });
  }

>>>>>>> Stashed changes
  // ---- Derived state -------------------------------------------------------

  function projectFlags(p) {
    const isHeld = p.effective_status === 'on_hold';
<<<<<<< Updated upstream
    const isReleased = Boolean(p.column === 'released' || p.stage === 'released' || p.legacy_status === 'finished');
    const isSetAside = Boolean(!isReleased && (p.list_override === 'archive' || p.legacy_status === 'abandoned'));
    const isDone = Boolean(isReleased || isSetAside || p.settled || p.group === 'archive');
    const isPlannedNoFiles = Boolean(p.planned && (!Array.isArray(p.files) || p.files.length === 0));
    const isPinned = Boolean(p.pinned || p.on_deck);
    return { isHeld, isReleased, isSetAside, isDone, isPlannedNoFiles, isPinned };
  }

  function backLabel() {
    return state.origin === 'activity' ? 'Activity' : 'Projects';
  }

  function prepareReleaseDraft(p) {
    const existing = p?.recap || p?.release || null;
    state.releaseError = '';
    state.drafts.releaseDate = existing?.release_date || existing?.date || localIso(new Date());
    state.drafts.releaseNote = existing?.note || '';
    state.drafts.releaseLink = existing?.link || '';
  }

  function openReleaseDialog() {
    const p = state.detail?.project;
    if (!p) return;
    prepareReleaseDraft(p);
    state.releaseOpen = true;
    render();
    mountEl?.querySelector('#ppReleaseDate')?.focus({ preventScroll: true });
  }

  function closeReleaseDialog() {
    if (!state.releaseOpen) return;
    state.releaseOpen = false;
    state.releaseError = '';
    render();
    const restoreBtn = mountEl?.querySelector('[data-pp="forward"], [data-pp="open-release"], [data-pp="rail-step"][data-column="released"]');
    restoreBtn?.focus({ preventScroll: true });
=======
    const isDone = Boolean(p.settled || p.group === 'archive');
    const nonReleasedStage = (p.inferred_stage && p.inferred_stage !== 'released') ? p.inferred_stage : 'production';
    return { isHeld, isDone, nonReleasedStage };
>>>>>>> Stashed changes
  }

  // ---- Rendering -----------------------------------------------------------

  function render() {
<<<<<<< Updated upstream
    if (!mountEl || !state.open) return;
    const snap = captureFocusSnapshot();
=======
    if (!sheetEl || !state.open) return;
    const snap = captureFocusSnapshot();
    const scrollTop = sheetEl.scrollTop;

>>>>>>> Stashed changes
    let html = '';
    if (state.loading && !state.detail) {
      html = renderLoadingView();
    } else if (state.notFound) {
      html = renderNotFoundView();
    } else if (state.error && !state.detail) {
      html = renderErrorView();
    } else if (state.detail?.project) {
      html = renderProjectView(state.detail);
    } else {
      html = renderNotFoundView();
    }

<<<<<<< Updated upstream
    mountEl.innerHTML = `<div class="pp-page">${html}${state.releaseOpen ? renderReleaseDialog() : ''}</div>`;
    restoreFocusSnapshot(snap);
  }

  function renderTopNavRow(statusPillsHtml = '') {
    return `<div class="pp-nav-row">
      <button type="button" class="pp-back-btn" data-pp="back" data-cs="close">
        ${ICONS.back}<span>${esc(backLabel())}</span>
      </button>
      ${statusPillsHtml ? `<div class="pp-status-chips">${statusPillsHtml}</div>` : ''}
    </div>`;
  }

  function renderLoadingView() {
    return `<header class="pp-topbar">
        ${renderTopNavRow()}
        <div class="pp-title-block">
          <h2 class="pp-title" id="csTitle">${esc(state.fallbackProjectName || 'Loading project…')}</h2>
        </div>
      </header>
      <div class="pp-card pp-state-box" aria-busy="true">
=======
    sheetEl.innerHTML = `<div class="cs-inner">${html}</div>`;
    sheetEl.scrollTop = scrollTop;
    restoreFocusSnapshot(snap);
  }

  function renderLoadingView() {
    return `<header class="cs-header" data-cs-section="header">
        <div class="cs-header-top">
          <div class="cs-title-block">
            <h2 class="cs-title" id="csTitle">${esc(state.fallbackProjectName || 'Loading project…')}</h2>
          </div>
          <button type="button" class="cs-icon-btn cs-close-btn" data-cs="close" aria-label="Close project sheet">${ICONS.close}</button>
        </div>
      </header>
      <div class="cs-state-box" aria-busy="true">
>>>>>>> Stashed changes
        <div class="cs-skel is-lg"></div>
        <div class="cs-skel"></div>
        <div class="cs-skel"></div>
      </div>`;
  }

  function renderNotFoundView() {
<<<<<<< Updated upstream
    const heading = state.fallbackProjectName || 'Project not found';
    return `<header class="pp-topbar">
        ${renderTopNavRow()}
        <div class="pp-title-block">
          <h2 class="pp-title" id="csTitle">${esc(heading)}</h2>
        </div>
      </header>
      <div class="pp-card pp-state-box">
        <p>This project isn't on your Projects board yet.</p>
        <div class="pp-action-row">
          ${state.fallbackProjectName
            ? '<button type="button" class="btn small is-primary" data-cs="open-fallback">Open in Live</button>'
            : ''}
          <button type="button" class="btn small" data-pp="back" data-cs="close">Back to ${esc(backLabel())}</button>
=======
    const heading = state.fallbackProjectName || 'Project not on board';
    return `<header class="cs-header" data-cs-section="header">
        <div class="cs-header-top">
          <div class="cs-title-block">
            <h2 class="cs-title" id="csTitle">${esc(heading)}</h2>
          </div>
          <button type="button" class="cs-icon-btn cs-close-btn" data-cs="close" aria-label="Close project sheet">${ICONS.close}</button>
        </div>
      </header>
      <div class="cs-state-box">
        <p>This project isn't on the board yet.</p>
        <div class="cs-header-actions">
          ${state.fallbackProjectName
            ? '<button type="button" class="btn small is-primary" data-cs="open-fallback">Open in Live</button>'
            : ''}
          <button type="button" class="btn small" data-cs="close">Close</button>
>>>>>>> Stashed changes
        </div>
      </div>`;
  }

  function renderErrorView() {
<<<<<<< Updated upstream
    return `<header class="pp-topbar">
        ${renderTopNavRow()}
        <div class="pp-title-block">
          <h2 class="pp-title" id="csTitle">${esc(state.fallbackProjectName || 'Project')}</h2>
        </div>
      </header>
      <div class="pp-card pp-state-box">
        <p>${esc(state.error)}</p>
        <div class="pp-action-row">
          <button type="button" class="btn small is-primary" data-cs="retry">Retry</button>
          <button type="button" class="btn small" data-pp="back" data-cs="close">Back to ${esc(backLabel())}</button>
=======
    return `<header class="cs-header" data-cs-section="header">
        <div class="cs-header-top">
          <div class="cs-title-block">
            <h2 class="cs-title" id="csTitle">Project</h2>
          </div>
          <button type="button" class="cs-icon-btn cs-close-btn" data-cs="close" aria-label="Close project sheet">${ICONS.close}</button>
        </div>
      </header>
      <div class="cs-state-box">
        <p>${esc(state.error)}</p>
        <div class="cs-header-actions">
          <button type="button" class="btn small is-primary" data-cs="retry">Retry</button>
          <button type="button" class="btn small" data-cs="close">Close</button>
>>>>>>> Stashed changes
        </div>
      </div>`;
  }

  function renderProjectView(detail) {
    const p = detail.project;
    const todos = Array.isArray(detail.todos) ? detail.todos : [];
<<<<<<< Updated upstream
    const flags = projectFlags(p);

    return [
      renderTopBar(p, flags),
      renderHoldPanel(p, flags),
      renderStageRail(p, flags),
      renderRecapCard(p, flags),
      renderPlannedBanner(p),
      `<div class="pp-main-grid">
        <div class="pp-main-col">${renderTasksCard(p, todos)}</div>
        <div class="pp-side-col">
          ${renderNotesCard(p)}
          ${renderDueCard(p)}
        </div>
      </div>`,
=======
    const { isHeld, isDone } = projectFlags(p);

    return [
      renderHeaderSection(p, { isHeld, isDone }),
      renderStatusSection(p, { isHeld, isDone }),
      renderTasksSection(p, todos),
      renderDueSection(p),
>>>>>>> Stashed changes
      renderDisclosuresSection(p),
    ].join('');
  }

<<<<<<< Updated upstream
  // 1. Top Bar
  function renderTopBar(p, flags) {
    const { isHeld, isReleased, isSetAside, isDone, isPlannedNoFiles, isPinned } = flags;
    const detected = stageLabel(p.inferred_stage || p.stage);

    const pills = [];
    if (p.planned) pills.push('<span class="pp-status-pill is-planned">Planned</span>');
    if (isHeld) pills.push('<span class="pp-status-pill is-paused">Paused</span>');
    if (p.hold_reason) {
      pills.push(`<span class="pp-status-pill is-waiting" data-pp-waiting-chip>Waiting on: ${esc(p.hold_reason)}</span>`);
    }
    if (isReleased) pills.push('<span class="pp-status-pill is-released">Released</span>');
    else if (isSetAside) pills.push('<span class="pp-status-pill is-paused">Set aside</span>');

=======
  // 1. Header
  function renderHeaderSection(p, { isHeld, isDone }) {
    const detected = stageLabel(p.inferred_stage || p.stage);

>>>>>>> Stashed changes
    let titleHtml;
    if (state.renaming) {
      titleHtml = `<form class="cs-rename-form" data-cs-form="rename" autocomplete="off">
        <div class="cs-rename-row">
          <input class="text-input" id="csRenameInput" type="text" maxlength="120" value="${esc(p.title)}" aria-label="Project title" spellcheck="false">
          <button type="submit" class="btn small is-primary">Save</button>
          <button type="button" class="btn small subtle" data-cs="rename-cancel">Cancel</button>
        </div>
<<<<<<< Updated upstream
        <p class="cs-hint">Press Enter to save, or clear to reset to the Live set name.</p>
      </form>`;
    } else {
      titleHtml = `<div class="cs-title-row">
          <h2 class="pp-title" id="csTitle" title="${esc(p.full_title || p.title)}">
=======
        <p class="cs-hint">Press Enter to save, or leave empty to reset to the Live set name.</p>
      </form>`;
    } else {
      titleHtml = `<div class="cs-title-row">
          <h2 class="cs-title" id="csTitle" title="${esc(p.full_title || p.title)}">
>>>>>>> Stashed changes
            <button type="button" class="cs-title-trigger" data-cs="rename-start">${esc(p.title)}</button>
          </h2>
          <button type="button" class="cs-icon-btn" data-cs="rename-start" aria-label="Rename project" title="Rename">${ICONS.pencil}</button>
        </div>
        ${p.renamed ? `<p class="cs-subline">Live set: ${esc(p.full_title)}</p>` : ''}`;
    }

<<<<<<< Updated upstream
    const actions = [];
    if (!isHeld && !isDone && p.forward && p.forward.label) {
      actions.push(`<button type="button" class="btn small is-primary" data-pp="forward">${esc(p.forward.label)}</button>`);
    }
    if (isHeld) {
      actions.push('<button type="button" class="btn small is-primary" data-cs="resume">Resume</button>');
    } else if (isDone || isReleased || isSetAside) {
      actions.push('<button type="button" class="btn small is-primary" data-cs="bring-back">Bring back</button>');
    }

    if (isPlannedNoFiles) {
      actions.push(
        '<span class="pp-open-wrap">' +
          '<button type="button" class="btn small" data-cs="open-live" disabled aria-describedby="ppOpenDisabledHint">Open in Live</button>' +
          '<span class="pp-inline-hint" id="ppOpenDisabledHint">No Live set yet</span>' +
        '</span>'
      );
    } else {
      actions.push('<button type="button" class="btn small" data-cs="open-live">Open in Live</button>');
    }

    if (!isHeld && !isDone) {
      if (isPinned) {
        actions.push('<button type="button" class="btn small" data-pp="unpin">Unpin</button>');
      } else {
        actions.push('<button type="button" class="btn small" data-pp="pin">Pin for today</button>');
      }
      actions.push(`<button type="button" class="btn small" data-cs="hold-open" aria-expanded="${state.holdFormOpen}">Pause</button>`);
    }

    const metaParts = [
      `<span class="pp-meta-stat cs-mono">${esc(fmtDur(p.seconds || 0))} total</span>`,
    ];
    if (isPinned && !isHeld && !isDone) {
      metaParts.push('<span class="cs-today-pill" data-cs-today>Pinned for today</span>');
    }

    return `<header class="pp-topbar" data-cs-section="header">
      ${renderTopNavRow(pills.join(''))}
      <div class="pp-header-main">
        <div class="pp-title-block">
          ${titleHtml}
          <div class="cs-header-meta">${metaParts.join('')}</div>
        </div>
        <div class="pp-action-row">${actions.join('')}</div>
=======
    let secondaryAction = '';
    if (isHeld) {
      secondaryAction = '<button type="button" class="btn small" data-cs="resume">Resume</button>';
    } else if (isDone) {
      secondaryAction = '<button type="button" class="btn small" data-cs="bring-back">Bring back</button>';
    } else if (p.on_deck) {
      secondaryAction = '<span class="cs-today-pill" data-cs-today>Today</span>';
    } else {
      secondaryAction = '<button type="button" class="btn small" data-cs="work-today">Work on today</button>';
    }

    return `<header class="cs-header" data-cs-section="header">
      <div class="cs-header-top">
        <div class="cs-title-block">
          ${titleHtml}
          <div class="cs-header-meta">
            <span class="cs-stage-badge" data-cs-stage-badge>Detected: ${esc(detected)}</span>
          </div>
        </div>
        <button type="button" class="cs-icon-btn cs-close-btn" data-cs="close" aria-label="Close project sheet">${ICONS.close}</button>
      </div>
      <div class="cs-header-actions">
        <button type="button" class="btn small is-primary" data-cs="open-live">Open in Live</button>
        ${secondaryAction}
>>>>>>> Stashed changes
      </div>
    </header>`;
  }

<<<<<<< Updated upstream
  function renderHoldPanel(p, { isHeld }) {
    if (state.holdFormOpen) {
      const minDate = daysFromToday(1);
      return `<section class="pp-card pp-hold-card" data-cs-section="hold-form">
        <form class="cs-hold-form" data-cs-form="hold" autocomplete="off">
          <div class="cs-section-head">
            <h3 class="cs-label">Pause project</h3>
            <span class="cs-hint">Moves it to Paused until you resume or the return date arrives.</span>
          </div>
          <div class="cs-hold-fields">
            <label class="cs-field">
              <span>Waiting on / reason (optional)</span>
              <input class="text-input" id="csHoldReason" type="text" maxlength="200" placeholder="Waiting on vocals, mix notes, taking a break…" value="${esc(state.drafts.holdReason)}">
            </label>
            <label class="cs-field">
              <span>Return date (optional)</span>
=======
  // 2. Column / Status
  function renderStatusSection(p, { isHeld, isDone }) {
    const activeLane = (!isHeld && !isDone && !state.holdFormOpen) ? (p.in_lane || '') : '';
    const holdActive = isHeld || state.holdFormOpen;
    const doneActive = isDone && !state.holdFormOpen;

    const laneButtons = LANES.map(([laneKey, laneLabel]) => {
      const active = activeLane === laneKey;
      return `<button type="button" class="cs-seg-btn${active ? ' is-active' : ''}" data-cs="lane" data-lane="${laneKey}" aria-pressed="${active}">${laneLabel}</button>`;
    }).join('');

    const holdBtn = `<button type="button" class="cs-seg-btn${holdActive ? ' is-active' : ''}" data-cs="hold-open" aria-pressed="${holdActive}">On hold</button>`;
    const doneBtn = `<button type="button" class="cs-seg-btn${doneActive ? ' is-active' : ''}" data-cs="done" aria-pressed="${doneActive}">Done</button>`;

    let panelHtml = '';
    if (state.holdFormOpen) {
      const minDate = daysFromToday(1);
      panelHtml = `<div class="cs-status-panel">
        <form class="cs-hold-form" data-cs-form="hold" autocomplete="off">
          <div class="cs-hold-fields">
            <label class="cs-field">
              <span>Reason (optional)</span>
              <input class="text-input" id="csHoldReason" type="text" maxlength="200" placeholder="Waiting on vocals, taking a break…" value="${esc(state.drafts.holdReason)}">
            </label>
            <label class="cs-field">
              <span>Return date</span>
>>>>>>> Stashed changes
              <input class="text-input cs-date-input" id="csHoldUntil" type="date" min="${esc(minDate)}" value="${esc(state.drafts.holdUntil)}">
            </label>
          </div>
          <div class="cs-header-actions">
<<<<<<< Updated upstream
            <button type="submit" class="btn small is-primary">Pause project</button>
            <button type="button" class="btn small subtle" data-cs="hold-cancel">Cancel</button>
          </div>
        </form>
      </section>`;
    }

    if (isHeld) {
      const untilText = p.hold_until ? `Back on ${fmtShortDate(p.hold_until)}` : '';
      const reasonText = p.hold_reason ? `Waiting on: ${p.hold_reason}` : '';
      const meta = [reasonText, untilText].filter(Boolean).join(' · ') || 'Paused for now.';
      return `<section class="pp-card pp-hold-card is-paused" data-cs-section="hold-status">
        <div class="cs-status-panel-row">
          <div class="cs-status-panel-text">
            <p class="cs-status-panel-title">Paused</p>
            <p class="cs-status-panel-meta">${esc(meta)}</p>
          </div>
          <button type="button" class="btn small is-primary" data-cs="resume">Resume</button>
        </div>
      </section>`;
    }

    return '';
  }

  // 2. 5-Step Stage Progress Rail
  function renderStageRail(p, { isHeld, isReleased, isSetAside }) {
    const activeCol = isReleased ? 'released' : (p.column || 'idea');
    const currentIdx = Math.max(0, RAIL_STEPS.findIndex(s => s.key === activeCol));
    const hours = p.stage_hours || {};
    const untracked = Number(hours.untracked || 0);

    const stepNodes = RAIL_STEPS.map((step, idx) => {
      const isCurrent = !isHeld && !isSetAside && idx === currentIdx;
      const isDoneStep = !isHeld && !isSetAside && idx < currentIdx;
      const cls = [
        'pp-rail-step',
        isCurrent ? 'is-current' : '',
        isDoneStep ? 'is-done' : '',
        (!isCurrent && !isDoneStep) ? 'is-upcoming' : '',
      ].filter(Boolean).join(' ');
      const stepSecs = Number(hours[step.key] || 0);
      const stepHoursText = fmtDur(stepSecs);

      const lineHtml = idx < RAIL_STEPS.length - 1
        ? `<span class="pp-rail-line${(!isHeld && !isSetAside && idx < currentIdx) ? ' is-filled' : ''}" aria-hidden="true"></span>`
        : '';

      return `<div class="pp-rail-item">
        <button type="button" class="${cls}" data-pp="rail-step" data-column="${step.key}" aria-current="${isCurrent ? 'step' : 'false'}">
          <span class="pp-rail-dot" aria-hidden="true">${isDoneStep ? ICONS.check : ''}</span>
          <span class="pp-rail-label">${esc(step.label)}</span>
          <span class="pp-rail-hours cs-mono">${esc(stepHoursText)}</span>
        </button>
        ${lineHtml}
      </div>`;
    }).join('');

    const untrackedHtml = untracked > 0
      ? `<p class="pp-rail-untracked" data-pp-untracked>${esc(fmtDur(untracked))} before stages were tracked</p>`
      : '';

    return `<section class="pp-card pp-rail-card" data-pp-section="rail" aria-label="Project stage">
      <div class="pp-rail" role="list">${stepNodes}</div>
      ${untrackedHtml}
    </section>`;
  }

  // 3. Release Recap Card
  function renderRecapCard(p, { isReleased }) {
    const recap = p.recap;
    if (recap) {
      const sh = recap.stage_hours || p.stage_hours || {};
      const stagePills = [
        ['idea', 'Idea'],
        ['produce', 'Produce'],
        ['mix', 'Mix'],
        ['master', 'Master'],
        ['released', 'Released'],
      ].map(([k, label]) => {
        const secs = Number(sh[k] || 0);
        return `<div class="pp-recap-stage"><span>${label}</span><strong class="cs-mono">${esc(fmtDur(secs))}</strong></div>`;
      });
      if (Number(sh.untracked || 0) > 0) {
        stagePills.push(`<div class="pp-recap-stage is-untracked"><span>Before stages were tracked</span><strong class="cs-mono">${esc(fmtDur(sh.untracked))}</strong></div>`);
      }

      const daysText = (recap.days_to_release !== null && recap.days_to_release !== undefined)
        ? `${recap.days_to_release} day${recap.days_to_release === 1 ? '' : 's'}`
        : '—';

      const linkHtml = isSafeHttpUrl(recap.link)
        ? `<a class="pp-recap-link" href="${esc(recap.link.trim())}" target="_blank" rel="noopener noreferrer">${ICONS.external}<span>${esc(recap.link.trim())}</span></a>`
        : '';

      return `<section class="pp-card pp-recap-card" data-pp-section="recap">
        <div class="pp-recap-head">
          <div class="pp-recap-title-group">
            <span class="pp-status-pill is-released">Released</span>
            <h3 class="pp-recap-date">${esc(fmtShortDate(recap.release_date))}</h3>
          </div>
          <button type="button" class="btn small subtle" data-pp="open-release">Edit release details</button>
        </div>
        ${recap.note ? `<p class="pp-recap-note">${esc(recap.note)}</p>` : ''}
        ${linkHtml}
        <dl class="pp-recap-metrics">
          <div><dt>Total hours</dt><dd class="cs-mono">${esc(fmtDur(recap.total_seconds || 0))}</dd></div>
          <div><dt>Sessions</dt><dd class="cs-mono">${esc(String(recap.session_count ?? 0))}</dd></div>
          <div><dt>Idea to release</dt><dd class="cs-mono">${esc(daysText)}</dd></div>
          <div><dt>Live sets</dt><dd class="cs-mono">${esc(String(recap.live_set_count ?? 0))}</dd></div>
        </dl>
        <div class="pp-recap-stages">${stagePills.join('')}</div>
      </section>`;
    }

    if (isReleased) {
      return `<section class="pp-card pp-recap-card is-quiet" data-pp-section="recap-empty">
        <div class="cs-status-panel-row">
          <div class="cs-status-panel-text">
            <p class="cs-status-panel-title">Released</p>
            <p class="cs-status-panel-meta">Add a release date to create a release recap.</p>
          </div>
          <button type="button" class="btn small" data-pp="open-release">Add release date</button>
        </div>
      </section>`;
    }

    return '';
  }

  // 4. Planned Project Linking Banner
  function renderPlannedBanner(p) {
    if (!p.planned) return '';
    const candidates = Array.isArray(p.link_candidates) ? p.link_candidates : [];
    const candidateButtons = candidates.length
      ? `<div class="pp-candidate-row">
          <span class="cs-hint">Possible matches:</span>
          ${candidates.map(c => `<button type="button" class="btn small" data-pp="link-candidate" data-candidate-key="${esc(c.key)}" data-candidate-title="${esc(c.title)}">Link “${esc(c.title)}”</button>`).join('')}
        </div>`
      : '';

    return `<section class="pp-card pp-planned-banner" data-pp-section="planned-banner">
      <p class="pp-planned-copy">Not opened in Live yet. Save a Live set named “${esc(p.title)}” to link automatically, or link an existing Live set below.</p>
      ${candidateButtons}
    </section>`;
  }

  // 5. Next step & Checklist Card
  function renderTasksCard(p, todos) {
=======
            <button type="submit" class="btn small is-primary">Put on hold</button>
            <button type="button" class="btn small subtle" data-cs="hold-cancel">Cancel</button>
          </div>
        </form>
      </div>`;
    } else if (isHeld) {
      const untilText = p.hold_until ? `Back on ${fmtShortDate(p.hold_until)}` : '';
      const reasonText = p.hold_reason || '';
      const meta = [reasonText, untilText].filter(Boolean).join(' · ') || 'Paused for now.';
      panelHtml = `<div class="cs-status-panel">
        <div class="cs-status-panel-row">
          <div class="cs-status-panel-text">
            <p class="cs-status-panel-title">On hold</p>
            <p class="cs-status-panel-meta">${esc(meta)}</p>
          </div>
          <button type="button" class="btn small" data-cs="resume">Resume</button>
        </div>
      </div>`;
    } else if (isDone) {
      panelHtml = `<div class="cs-status-panel">
        <div class="cs-status-panel-row">
          <div class="cs-status-panel-text">
            <p class="cs-status-panel-title">Done</p>
            <p class="cs-status-panel-meta">Off the active board. All tracked time is kept.</p>
          </div>
          <button type="button" class="btn small" data-cs="bring-back">Bring back</button>
        </div>
      </div>`;
    }

    const removeLink = (!isHeld && !isDone && p.in_lane)
      ? '<div class="cs-status-bar"><button type="button" class="cs-text-link" data-cs="remove-lane">Remove from board</button></div>'
      : '';

    return `<section class="cs-section" data-cs-section="status" aria-labelledby="csStatusH">
      <div class="cs-section-head">
        <h3 class="cs-label" id="csStatusH">Column</h3>
      </div>
      <div class="cs-segmented" role="group" aria-label="Column or status">
        ${laneButtons}${holdBtn}${doneBtn}
      </div>
      ${removeLink}
      ${panelHtml}
    </section>`;
  }

  // 3. Next step & Checklist
  function renderTasksSection(p, todos) {
>>>>>>> Stashed changes
    const openTodos = todos.filter(t => !t.done);
    const doneTodos = todos.filter(t => t.done);
    const today = localIso(new Date());
    const nextText = String(p.next_task || '').trim();
    const canCheckNext = Boolean(p.on_deck || openTodos.length > 0);

    let nextHtml;
    if (state.editingNextStep) {
      nextHtml = `<form class="cs-next-form" data-cs-form="next-step" autocomplete="off">
        <input class="text-input" id="csNextStepInput" type="text" maxlength="200" placeholder="The one next thing to do" aria-label="Next step" value="${esc(nextText)}">
        <button type="submit" class="btn small is-primary">Save</button>
        <button type="button" class="btn small subtle" data-cs="next-cancel">Cancel</button>
      </form>`;
    } else if (nextText) {
      nextHtml = `<div class="cs-next-card" data-cs-next-step>
        ${canCheckNext
          ? `<button type="button" class="cs-next-check" data-cs="next-done" aria-label="Mark next step done: ${esc(nextText)}" title="Mark done">${ICONS.check}</button>`
          : ''}
        <button type="button" class="cs-next-text-btn" data-cs="next-edit" title="Edit next step">${esc(nextText)}</button>
      </div>`;
    } else {
      nextHtml = `<div class="cs-next-card is-empty" data-cs-next-step>
        <button type="button" class="cs-next-text-btn" data-cs="next-edit">+ Set the next step</button>
      </div>`;
    }

    const renderTodoRow = (t, done) => {
      const overdue = !done && Boolean(t.due_date && t.due_date < today);
      return `<li class="cs-todo-item${done ? ' is-done' : ''}" data-todo-id="${t.id}">
        <input type="checkbox" class="cs-todo-check" data-cs-todo-toggle="${t.id}" ${done ? 'checked' : ''} aria-label="${done ? 'Reopen' : 'Mark done'}: ${esc(t.text)}">
        <span class="cs-todo-text">${esc(t.text)}</span>
        ${t.due_date ? `<span class="cs-todo-due${overdue ? ' is-overdue' : ''}">${esc(fmtShortDate(t.due_date))}</span>` : ''}
        <button type="button" class="cs-icon-btn" data-cs="todo-delete" data-todo-id="${t.id}" aria-label="Delete task: ${esc(t.text)}" title="Delete">${ICONS.close}</button>
      </li>`;
    };

    const openListHtml = openTodos.length
      ? `<ul class="cs-todo-list" data-cs-checklist>${openTodos.map(t => renderTodoRow(t, false)).join('')}</ul>`
      : '<ul class="cs-todo-list" data-cs-checklist></ul>';

    const doneDisclosure = doneTodos.length
      ? `<details class="cs-done-details" data-cs-done-details ${state.doneTasksOpen ? 'open' : ''}>
          <summary>${ICONS.chevron}<span>Done (${doneTodos.length})</span></summary>
          <ul class="cs-todo-list">${doneTodos.map(t => renderTodoRow(t, true)).join('')}</ul>
        </details>`
      : '';

<<<<<<< Updated upstream
    return `<section class="pp-card" data-cs-section="tasks" aria-labelledby="csNextH">
      <div class="cs-section-head">
        <h3 class="cs-label" id="csNextH">Next step</h3>
        <span class="cs-hint">Synced with top open checklist item · shown on card &amp; menu bar</span>
=======
    return `<section class="cs-section" data-cs-section="tasks" aria-labelledby="csNextH">
      <div class="cs-section-head">
        <h3 class="cs-label" id="csNextH">Next step</h3>
        <span class="cs-hint">Shown on card &amp; menu bar</span>
>>>>>>> Stashed changes
      </div>
      ${nextHtml}
      <div class="cs-checklist-head">
        <span class="cs-label">Checklist</span>
        ${openTodos.length ? `<span class="cs-hint cs-mono">${openTodos.length} open</span>` : ''}
      </div>
      ${openListHtml}
      <form class="cs-todo-add" data-cs-form="todo-add" autocomplete="off">
        <input class="text-input cs-todo-input" id="csTodoText" type="text" maxlength="200" placeholder="+ Add task" aria-label="Add task" value="${esc(state.drafts.todoText)}">
        <input class="text-input cs-date-input" id="csTodoDate" type="date" aria-label="Task due date" value="${esc(state.drafts.todoDate)}">
        <button type="submit" class="btn small">Add</button>
      </form>
      ${doneDisclosure}
    </section>`;
  }

<<<<<<< Updated upstream
  // 6. Project Notes Card
  function renderNotesCard(p) {
    const statusText = state.notesStatus === 'saving'
      ? 'Saving…'
      : state.notesStatus === 'saved'
        ? 'Saved'
        : state.notesStatus === 'error'
          ? 'Not saved'
          : '';
    const notesVal = state.notesDirty ? state.drafts.notes : String(p.notes ?? state.drafts.notes ?? '');
    return `<section class="pp-card" data-pp-section="notes" aria-labelledby="ppNotesH">
      <div class="cs-section-head">
        <h3 class="cs-label" id="ppNotesH">Project notes</h3>
        <span class="pp-notes-status" id="ppNotesStatus" data-status="${esc(state.notesStatus)}" role="status" aria-live="polite">${esc(statusText)}</span>
      </div>
      <textarea class="text-input pp-notes-textarea" id="ppNotesInput" maxlength="5000" rows="6" placeholder="Arrangement ideas, mix reminders, references…" aria-label="Project notes">${esc(notesVal)}</textarea>
    </section>`;
  }

  // 7. Target Date Card
  function renderDueCard(p) {
    const hasDue = Boolean(p.due_value);
    const isSuggested = hasDue && p.due_kind === 'suggested';
    const isOverdue = hasDue && !isSuggested && Boolean(p.overdue);

    let dueDisplay;
    if (!hasDue) {
      dueDisplay = 'No target date';
    } else if (isSuggested) {
      dueDisplay = `Suggested: ${fmtShortDate(p.due_value)}`;
    } else {
      dueDisplay = (p.due && p.due !== 'No due date') ? p.due : fmtShortDate(p.due_value);
    }

    const valueClass = [
      'cs-due-value',
      isOverdue ? 'is-overdue' : '',
      isSuggested ? 'is-suggested' : '',
      !hasDue ? 'is-empty' : '',
    ].filter(Boolean).join(' ');

    return `<section class="pp-card" data-cs-section="due" aria-labelledby="csDueH">
      <div class="cs-section-head">
        <h3 class="cs-label" id="csDueH">Target date <span class="pp-optional-tag">Optional</span></h3>
        ${!hasDue && p.due_hint ? `<span class="cs-hint cs-mono">${esc(p.due_hint)}</span>` : ''}
      </div>
      <div class="cs-due-row">
        <span class="${valueClass}" data-cs-due-display>${esc(dueDisplay)}</span>
        <div class="cs-due-chips">
          ${isSuggested ? '<button type="button" class="cs-chip-btn is-keep" data-pp="due-keep">Keep it</button>' : ''}
=======
  // 4. Due date
  function renderDueSection(p) {
    const hasDue = Boolean(p.due_value);
    const dueDisplay = hasDue
      ? (p.due && p.due !== 'No due date' ? p.due : fmtShortDate(p.due_value))
      : 'No due date';

    return `<section class="cs-section" data-cs-section="due" aria-labelledby="csDueH">
      <div class="cs-section-head">
        <h3 class="cs-label" id="csDueH">Due date</h3>
        ${!hasDue && p.due_hint ? `<span class="cs-hint cs-mono">${esc(p.due_hint)}</span>` : ''}
      </div>
      <div class="cs-due-row">
        <span class="cs-due-value${p.overdue ? ' is-overdue' : ''}${!hasDue ? ' is-empty' : ''}" data-cs-due-display>${esc(dueDisplay)}</span>
        <div class="cs-due-chips">
>>>>>>> Stashed changes
          <button type="button" class="cs-chip-btn" data-cs="due-preset" data-date="${esc(daysFromToday(1))}">Tomorrow</button>
          <button type="button" class="cs-chip-btn" data-cs="due-preset" data-date="${esc(daysFromToday(7))}">Next week</button>
          <span class="cs-due-picker-wrap">
            <button type="button" class="cs-chip-btn" data-cs="due-pick">Pick date</button>
<<<<<<< Updated upstream
            <input class="cs-due-date-input" id="csDueInput" type="date" value="${esc(p.due_value || '')}" aria-label="Pick target date">
=======
            <input class="cs-due-date-input" id="csDueInput" type="date" value="${esc(p.due_value || '')}" aria-label="Pick due date">
>>>>>>> Stashed changes
          </span>
          ${hasDue ? '<button type="button" class="cs-chip-btn" data-cs="due-clear">Clear</button>' : ''}
        </div>
      </div>
    </section>`;
  }

<<<<<<< Updated upstream
  // 8. Collapsed Disclosures
  function renderDisclosuresSection(p) {
    const files = Array.isArray(p.files) ? p.files : [];

=======
  // 5. Collapsed Disclosures
  function renderDisclosuresSection(p) {
    const files = Array.isArray(p.files) ? p.files : [];

    // Ableton files (n)
>>>>>>> Stashed changes
    const filesRows = files.length
      ? `<ul class="cs-files-list">${files.map(f => `<li class="cs-file-row">
          <div class="cs-file-main">
            <span class="cs-file-name" title="${esc(f.name)}">${esc(f.name)}</span>
            ${f.aliased ? '<span class="cs-pill-sm">Merged</span>' : ''}
          </div>
          <div class="cs-file-actions">
            <span class="cs-hint cs-mono">${esc(fmtDur(f.seconds))}</span>
            <button type="button" class="btn small subtle" data-cs="open-file" data-file-name="${esc(f.name)}">Open</button>
            ${f.aliased
              ? `<button type="button" class="btn small subtle" data-cs="unalias" data-file-name="${esc(f.name)}">Remove</button>`
              : ''}
          </div>
        </li>`).join('')}</ul>`
<<<<<<< Updated upstream
      : '<p class="cs-hint">No Live sets linked yet.</p>';
=======
      : '<p class="cs-hint">No Ableton files recorded yet.</p>';
>>>>>>> Stashed changes

    let mergeBox = '';
    if (state.mergeOpen) {
      const q = state.mergeQuery.trim().toLowerCase();
      const candidates = (state.mergeProjects || []).filter(other => {
        if (other.key === p.key) return false;
        if (!q) return true;
        return `${other.title || ''} ${other.full_title || ''} ${other.key || ''}`.toLowerCase().includes(q);
      });

      let listHtml = '';
      if (state.mergeLoading) {
<<<<<<< Updated upstream
        listHtml = '<p class="cs-hint">Loading Live sets…</p>';
      } else if (state.mergeError) {
        listHtml = `<p class="cs-hint">${esc(state.mergeError)}</p>`;
      } else if (!candidates.length) {
        listHtml = '<p class="cs-hint">No matching Live sets to link.</p>';
      } else {
        listHtml = `<ul class="cs-merge-list" id="csMergeList" role="listbox" aria-label="Live sets to link">
=======
        listHtml = '<p class="cs-hint">Loading projects…</p>';
      } else if (state.mergeError) {
        listHtml = `<p class="cs-hint">${esc(state.mergeError)}</p>`;
      } else if (!candidates.length) {
        listHtml = '<p class="cs-hint">No matching projects to add.</p>';
      } else {
        listHtml = `<ul class="cs-merge-list" id="csMergeList" role="listbox" aria-label="Projects to add to this card">
>>>>>>> Stashed changes
          ${candidates.slice(0, 50).map(other => `<li>
            <button type="button" class="cs-merge-item" role="option" data-cs="merge-pick" data-source-key="${esc(other.key)}" data-source-title="${esc(other.title || other.full_title || other.key)}">
              <span class="cs-merge-item-title">${esc(other.title || other.full_title)}</span>
              <span class="cs-merge-item-meta">${esc(fmtDur(other.seconds || 0))}</span>
            </button>
          </li>`).join('')}
        </ul>`;
      }

      mergeBox = `<div class="cs-merge-box" id="csMergePicker">
        <div class="cs-merge-head">
<<<<<<< Updated upstream
          <span class="cs-label">Link a Live set to this project</span>
          <button type="button" class="cs-icon-btn" data-cs="merge-close" aria-label="Close Live set picker">${ICONS.close}</button>
        </div>
        <input class="text-input" id="csMergeSearch" type="search" placeholder="Search Live sets…" aria-label="Search Live sets to link" value="${esc(state.mergeQuery)}" autocomplete="off">
        ${listHtml}
      </div>`;
    } else {
      const linkBtnLabel = p.planned ? '+ Link a Live set' : '+ Link another Live set';
      mergeBox = `<div><button type="button" class="btn small" data-cs="merge-open">${linkBtnLabel}</button></div>`;
    }

    const totalSeconds = Number(p.seconds || 0);
    const loadedCounts = files.map(f => state.reports[f.name]?.data?.session_count).filter(n => typeof n === 'number');
    const allReportsLoaded = files.length > 0 && loadedCounts.length === files.length;
    const sessionCountSum = loadedCounts.reduce((a, b) => a + b, 0);
    const sessionSummaryText = allReportsLoaded
      ? `${sessionCountSum} session${sessionCountSum === 1 ? '' : 's'}`
=======
          <span class="cs-label">Combine another project into this card</span>
          <button type="button" class="cs-icon-btn" data-cs="merge-close" aria-label="Close project picker">${ICONS.close}</button>
        </div>
        <input class="text-input" id="csMergeSearch" type="search" placeholder="Search projects…" aria-label="Search projects to combine" value="${esc(state.mergeQuery)}" autocomplete="off">
        ${listHtml}
      </div>`;
    } else {
      mergeBox = '<div><button type="button" class="btn small" data-cs="merge-open">+ Add another project to this card</button></div>';
    }

    // Time & sessions
    const totalSeconds = Number(p.seconds || 0);
    const loadedCounts = files.map(f => state.reports[f.name]?.data?.session_count).filter(n => typeof n === 'number');
    const allReportsLoaded = files.length > 0 && loadedCounts.length === files.length;
    const sessionSummaryText = allReportsLoaded
      ? `${loadedCounts.reduce((a, b) => a + b, 0)} session${loadedCounts.reduce((a, b) => a + b, 0) === 1 ? '' : 's'}`
>>>>>>> Stashed changes
      : '';

    const reportsHtml = files.length
      ? files.map(f => renderFileReportBlock(f)).join('')
      : '<p class="cs-hint">No recorded sessions yet.</p>';

<<<<<<< Updated upstream
    return `<section class="pp-disclosures" data-cs-section="disclosures">
      <details class="cs-disclosure" data-cs-files ${state.filesOpen ? 'open' : ''}>
        <summary>
          <span class="cs-summary-left">${ICONS.chevron}<span>Live sets (${files.length})</span></span>
=======
    return `<section class="cs-disclosures" data-cs-section="disclosures">
      <details class="cs-disclosure" data-cs-files ${state.filesOpen ? 'open' : ''}>
        <summary>
          <span class="cs-summary-left">${ICONS.chevron}<span>Ableton files (${files.length})</span></span>
>>>>>>> Stashed changes
          <span class="cs-summary-meta">${files.length}</span>
        </summary>
        <div class="cs-disclosure-body">
          ${filesRows}
          ${mergeBox}
        </div>
      </details>

      <details class="cs-disclosure" data-cs-sessions ${state.sessionsOpen ? 'open' : ''}>
        <summary>
          <span class="cs-summary-left">${ICONS.chevron}<span>Time &amp; sessions</span></span>
          <span class="cs-summary-meta">${esc(fmtDur(totalSeconds))}${sessionSummaryText ? ` · ${esc(sessionSummaryText)}` : ''}</span>
        </summary>
        <div class="cs-disclosure-body">
          <div class="cs-sessions-summary">
            <span>Total tracked: <strong class="cs-mono">${esc(fmtDur(totalSeconds))}</strong></span>
            ${sessionSummaryText ? `<span class="cs-mono">${esc(sessionSummaryText)}</span>` : ''}
          </div>
          ${reportsHtml}
        </div>
      </details>
    </section>`;
  }

  function renderFileReportBlock(f) {
    const rec = state.reports[f.name] || { loading: false, error: '', data: null, open: false };
    const isOpen = Boolean(rec.open);
    const csvUrl = `/api/project-report/download?project=${encodeURIComponent(f.name)}&format=csv`;
    const countLabel = rec.data
      ? `${rec.data.session_count} session${rec.data.session_count === 1 ? '' : 's'}`
      : fmtDur(f.seconds);

    let bodyHtml = '';
    if (isOpen) {
      if (rec.loading) {
        bodyHtml = '<div class="cs-report-body"><p class="cs-hint">Loading sessions…</p></div>';
      } else if (rec.error) {
        bodyHtml = `<div class="cs-report-body">
          <p class="cs-hint">${esc(rec.error)}</p>
          <div><button type="button" class="btn small" data-cs="file-report-retry" data-file-name="${esc(f.name)}">Retry</button></div>
        </div>`;
      } else if (rec.data) {
        const sessions = [...(rec.data.sessions || [])].reverse().slice(0, 20);
        const rowsHtml = sessions.length
          ? `<ul class="cs-session-list">${sessions.map((s, idx) => `<li class="cs-session-row">
              <div class="cs-session-top">
                <span><strong>${esc(s.date)}</strong> · ${esc(s.start_time)}–${esc(s.end_time)} · ${esc(s.duration)}</span>
                <button type="button" class="btn small subtle" data-cs="session-notes" data-file-name="${esc(f.name)}" data-session-index="${idx}">${s.notes ? 'Edit notes' : 'Notes'}</button>
              </div>
              ${s.notes ? `<p class="cs-session-notes">${esc(s.notes)}</p>` : ''}
            </li>`).join('')}</ul>`
          : '<p class="cs-hint">No sessions recorded for this file.</p>';

        bodyHtml = `<div class="cs-report-body">
          <div class="cs-report-toolbar">
            <span class="cs-hint cs-mono">${esc(rec.data.session_count)} total · ${esc(rec.data.total_duration || '00:00:00')}</span>
            <a class="btn small subtle" href="${csvUrl}" download>Export CSV</a>
          </div>
          ${rowsHtml}
        </div>`;
      }
    }

    return `<div class="cs-report-file">
      <button type="button" class="cs-report-trigger" data-cs="file-report" data-file-name="${esc(f.name)}" aria-expanded="${isOpen}">
        <span class="cs-summary-left">${ICONS.chevron}<span class="cs-file-name">${esc(f.name)}</span></span>
        <span class="cs-summary-meta">${esc(countLabel)}</span>
      </button>
      ${bodyHtml}
    </div>`;
  }

<<<<<<< Updated upstream
  // 9. Release Dialog
  function renderReleaseDialog() {
    const p = state.detail?.project;
    if (!p) return '';
    const isEdit = Boolean(p.recap);
    const title = isEdit ? `Update release details` : `Release “${p.title}”`;
    return `<div class="pp-modal-backdrop" id="ppReleaseBackdrop" data-pp="release-backdrop">
      <div class="pp-modal" id="ppReleaseDialog" role="dialog" aria-modal="true" aria-labelledby="ppReleaseTitle">
        <div class="pp-modal-head">
          <h3 id="ppReleaseTitle">${esc(title)}</h3>
          <button type="button" class="cs-icon-btn" data-pp="release-cancel" aria-label="Close release dialog">${ICONS.close}</button>
        </div>
        <form class="pp-release-form" data-cs-form="release" autocomplete="off">
          <label class="cs-field">
            <span>Release date</span>
            <input class="text-input cs-date-input" id="ppReleaseDate" type="date" required value="${esc(state.drafts.releaseDate)}">
          </label>
          <label class="cs-field">
            <span>Release note (optional)</span>
            <textarea class="text-input pp-release-note" id="ppReleaseNote" maxlength="500" rows="3" placeholder="Credits, mastering notes, how it feels…">${esc(state.drafts.releaseNote)}</textarea>
          </label>
          <label class="cs-field">
            <span>Link (optional)</span>
            <input class="text-input" id="ppReleaseLink" type="url" maxlength="500" placeholder="https://…" value="${esc(state.drafts.releaseLink)}">
          </label>
          ${state.releaseError ? `<p class="pp-form-error" id="ppReleaseError" role="alert">${esc(state.releaseError)}</p>` : ''}
          <div class="pp-modal-actions">
            <button type="button" class="btn small subtle" data-pp="release-cancel" ${state.releaseSubmitting ? 'disabled' : ''}>Cancel</button>
            <button type="submit" class="btn small is-primary" ${state.releaseSubmitting ? 'disabled' : ''}>${isEdit ? 'Save release' : 'Mark released'}</button>
          </div>
        </form>
      </div>
    </div>`;
  }

=======
>>>>>>> Stashed changes
  // ---- Mutation actions ----------------------------------------------------

  async function runPlannerAction(payload, { silentError = false } = {}) {
    try {
      const data = await apiPost('/api/planner', payload);
      if (data.view === 'project' && data.project) {
        state.detail = {
          project: data.project,
          todos: data.todos,
          people: data.people,
          contacts_all: data.contacts_all,
        };
<<<<<<< Updated upstream
        syncNotesDraftFromDetail(data.project);
=======
>>>>>>> Stashed changes
      }
      emitBoardChanged();
      return data;
    } catch (error) {
      if (!silentError) notify(error.message);
      return null;
    }
  }

<<<<<<< Updated upstream
  async function moveToColumn(column) {
    const p = state.detail?.project;
    if (!p || state.busy) return;
    if (column === 'released') {
      openReleaseDialog();
      return;
    }
    const flags = projectFlags(p);
    if (!flags.isHeld && !flags.isDone && p.column === column) return;
    const wasPinned = flags.isPinned;
    state.busy = true;
    try {
      if (flags.isHeld) {
        await apiPost('/api/planner', { action: 'resume', key: p.key });
      }
      if (p.list_override === 'archive') {
        await apiPost('/api/planner', { action: 'list', key: p.key, value: '' });
      }
      const res = await runPlannerAction({ action: 'move', key: p.key, column });
      if (res) {
        state.holdFormOpen = false;
        const label = COLUMN_LABELS[column] || column;
        if (column === 'idea' && wasPinned) {
          notify('Unpinned — moved to Idea');
        } else {
          notify(`Moved to ${label}`);
        }
      }
=======
  async function placeInLane(lane) {
    const p = state.detail?.project;
    if (!p || state.busy) return;
    state.busy = true;
    try {
      const { isHeld, isDone, nonReleasedStage } = projectFlags(p);
      if (p.status === 'on_hold' || isHeld) {
        await apiPost('/api/planner', { action: 'resume', key: p.key });
      }
      if (isDone) {
        if (p.list_override === 'archive') {
          await apiPost('/api/planner', { action: 'list', key: p.key, value: '' });
        }
        if (p.stage === 'released') {
          await apiPost('/api/planner', { action: 'stage', key: p.key, stage: nonReleasedStage });
        }
      }
      await apiPost('/api/lanes', { action: 'place', key: p.key, lane });
      state.holdFormOpen = false;
      await refreshProject({ quiet: true });
      emitBoardChanged();
>>>>>>> Stashed changes
    } catch (error) {
      notify(error.message);
    } finally {
      state.busy = false;
      render();
    }
  }

<<<<<<< Updated upstream
  async function advanceForward() {
    const p = state.detail?.project;
    if (!p || state.busy) return;
    if (p.column === 'master' || p.forward?.column === 'released') {
      openReleaseDialog();
      return;
    }
    state.busy = true;
    try {
      const res = await runPlannerAction({ action: 'advance', key: p.key });
      if (res?.project) {
        const label = COLUMN_LABELS[res.project.column] || res.project.column;
        notify(`Moved to ${label}`);
      }
=======
  async function removeFromBoard() {
    const p = state.detail?.project;
    if (!p || !p.in_lane || state.busy) return;
    const prevLane = p.in_lane;
    const wasToday = Boolean(p.on_deck);
    state.busy = true;
    try {
      await apiPost('/api/lanes', { action: 'place', key: p.key, lane: null });
      await refreshProject({ quiet: true });
      emitBoardChanged();
      notify('Removed from board', {
        label: 'Undo',
        onClick: async () => {
          await apiPost('/api/lanes', { action: 'place', key: p.key, lane: prevLane }).catch(e => notify(e.message));
          if (wasToday) {
            await apiPost('/api/on-deck', { action: 'pick', key: p.key }).catch(() => {});
          }
          if (state.open && state.key === p.key) await refreshProject({ quiet: true });
          emitBoardChanged();
        },
      });
    } catch (error) {
      notify(error.message);
    } finally {
      state.busy = false;
      render();
    }
  }

  async function markDone() {
    const p = state.detail?.project;
    if (!p || state.busy || higherModalOpen()) return;
    const { isDone, nonReleasedStage } = projectFlags(p);
    if (isDone) return;

    const ok = await confirmAction({
      title: `Mark ${esc(p.title)} as done?`,
      body: '<p>It will leave the active board. All tracked time and history are kept.</p>',
      confirmLabel: 'Mark done',
    });
    if (!ok || !state.open || state.key !== p.key) return;

    const prevStage = p.stage && p.stage !== 'released' ? p.stage : nonReleasedStage;
    const prevLane = p.in_lane || '';
    state.busy = true;
    try {
      const res = await runPlannerAction({ action: 'stage', key: p.key, stage: 'released' });
      if (!res) return;
      state.holdFormOpen = false;
      render();
      notify(`Marked ${p.title} as done`, {
        label: 'Undo',
        onClick: async () => {
          try {
            await apiPost('/api/planner', { action: 'stage', key: p.key, stage: prevStage });
            if (prevLane) {
              await apiPost('/api/lanes', { action: 'place', key: p.key, lane: prevLane });
            }
            if (state.open && state.key === p.key) await refreshProject({ quiet: true });
            emitBoardChanged();
          } catch (err) {
            notify(err.message);
          }
        },
      });
>>>>>>> Stashed changes
    } finally {
      state.busy = false;
      render();
    }
  }

  async function bringBack() {
    const p = state.detail?.project;
    if (!p || state.busy) return;
<<<<<<< Updated upstream
=======
    const { nonReleasedStage } = projectFlags(p);
>>>>>>> Stashed changes
    state.busy = true;
    try {
      if (p.list_override === 'archive') {
        await apiPost('/api/planner', { action: 'list', key: p.key, value: '' });
      }
<<<<<<< Updated upstream
      const res = await runPlannerAction({ action: 'move', key: p.key, column: 'produce' });
      if (res) {
        notify(`Brought ${p.title} back to Produce`);
      }
=======
      if (p.stage === 'released') {
        await apiPost('/api/planner', { action: 'stage', key: p.key, stage: nonReleasedStage });
      }
      await apiPost('/api/lanes', { action: 'place', key: p.key, lane: 'produce' });
      await refreshProject({ quiet: true });
      emitBoardChanged();
      notify(`Brought ${p.title} back to Produce`);
>>>>>>> Stashed changes
    } catch (error) {
      notify(error.message);
    } finally {
      state.busy = false;
      render();
    }
  }

  async function resumeFromHold() {
    const p = state.detail?.project;
    if (!p || state.busy) return;
    state.busy = true;
    try {
      const res = await runPlannerAction({ action: 'resume', key: p.key });
      if (res) {
        state.holdFormOpen = false;
<<<<<<< Updated upstream
=======
        render();
>>>>>>> Stashed changes
        notify(`Resumed ${p.title}`);
      }
    } finally {
      state.busy = false;
      render();
    }
  }

<<<<<<< Updated upstream
  async function pinForToday() {
    const p = state.detail?.project;
    if (!p || state.busy) return;
    const wasIdea = p.column === 'idea';
=======
  async function workOnToday() {
    const p = state.detail?.project;
    if (!p || state.busy) return;
>>>>>>> Stashed changes
    state.busy = true;
    try {
      await apiPost('/api/on-deck', { action: 'pick', key: p.key });
      await refreshProject({ quiet: true });
      emitBoardChanged();
<<<<<<< Updated upstream
      notify(wasIdea ? 'Pinned for today — moved to Produce' : 'Pinned for today');
=======
      notify(`${p.title} set for today`);
>>>>>>> Stashed changes
    } catch (error) {
      notify(error.message);
    } finally {
      state.busy = false;
      render();
    }
  }

<<<<<<< Updated upstream
  async function unpinFromToday() {
    const p = state.detail?.project;
    if (!p || state.busy) return;
    state.busy = true;
    try {
      const res = await runPlannerAction({ action: 'unpin', key: p.key });
      if (res) notify('Unpinned from Today');
    } finally {
      state.busy = false;
      render();
    }
  }

=======
>>>>>>> Stashed changes
  async function openInLive(payload, label) {
    try {
      await apiPost('/api/open-project', payload);
      notify(`Opening ${label} in Live`);
    } catch (error) {
      notify(error.message);
    }
  }

  async function completeNextStep() {
    const p = state.detail?.project;
    const todos = state.detail?.todos || [];
    const openTodos = todos.filter(t => !t.done);
    if (!p || state.busy) return;
    const prevText = p.next_task || '';
    const topOpen = openTodos[0] || null;
    state.busy = true;
    try {
      if (p.on_deck) {
        try {
          await apiPost('/api/on-deck', { action: 'task_done', key: p.key });
        } catch (err) {
          if (err.status === 409) {
            notify(err.message);
            await refreshProject({ quiet: true });
            emitBoardChanged();
            return;
          }
          throw err;
        }
        await refreshProject({ quiet: true });
        emitBoardChanged();
      } else if (topOpen) {
        const res = await runPlannerAction({ action: 'todo_update', key: p.key, id: topOpen.id, done: true });
        if (!res) return;
      } else {
        return;
      }
      notify(`Completed: ${prevText}`, {
        label: 'Undo',
        onClick: async () => {
          try {
            if (topOpen) {
              await apiPost('/api/planner', { action: 'todo_update', key: p.key, id: topOpen.id, done: false });
            } else if (prevText) {
              await apiPost('/api/on-deck', { action: 'task', key: p.key, text: prevText });
            }
            if (state.open && state.key === p.key) await refreshProject({ quiet: true });
            emitBoardChanged();
          } catch (err) {
            notify(err.message);
          }
        },
      });
    } catch (error) {
      notify(error.message);
    } finally {
      state.busy = false;
      render();
    }
  }

  async function saveNextStep(rawText) {
    const p = state.detail?.project;
    const todos = state.detail?.todos || [];
    const openTodos = todos.filter(t => !t.done);
    if (!p || state.busy) return;
    const clean = String(rawText || '').replace(/\s+/g, ' ').trim();
    state.busy = true;
    try {
      if (p.on_deck) {
        try {
          await apiPost('/api/on-deck', { action: 'task', key: p.key, text: clean });
        } catch (err) {
          if (err.status === 409) {
            notify(err.message);
            state.editingNextStep = false;
            await refreshProject({ quiet: true });
            emitBoardChanged();
            return;
          }
          throw err;
        }
        state.editingNextStep = false;
        await refreshProject({ quiet: true });
        emitBoardChanged();
      } else if (!clean) {
        state.editingNextStep = false;
      } else if (openTodos.length > 0) {
        const res = await runPlannerAction({ action: 'todo_update', key: p.key, id: openTodos[0].id, text: clean });
        if (res) state.editingNextStep = false;
      } else {
        const res = await runPlannerAction({ action: 'todo_add', key: p.key, text: clean, due_date: '' });
        if (res) state.editingNextStep = false;
      }
    } catch (error) {
      notify(error.message);
    } finally {
      state.busy = false;
      render();
    }
  }

<<<<<<< Updated upstream
  async function setDue(dateStr, { kept = false } = {}) {
=======
  async function setDue(dateStr) {
>>>>>>> Stashed changes
    const p = state.detail?.project;
    if (!p || state.busy) return;
    state.busy = true;
    try {
      const res = await runPlannerAction({ action: 'due', key: p.key, date: dateStr || '' });
      if (res) {
<<<<<<< Updated upstream
        if (!dateStr) notify('Target date cleared');
        else if (kept) notify(`Kept target date: ${fmtShortDate(dateStr)}`);
        else notify(`Target date: ${fmtShortDate(dateStr)}`);
=======
        notify(dateStr ? `Due ${fmtShortDate(dateStr)}` : 'Due date cleared');
>>>>>>> Stashed changes
      }
    } finally {
      state.busy = false;
      render();
    }
  }

<<<<<<< Updated upstream
  async function linkProjectByKey(sourceKey, sourceTitle) {
    const p = state.detail?.project;
    if (!p || !sourceKey || state.busy) return;
    state.busy = true;
    const res = await runPlannerAction({ action: 'merge', key: sourceKey, target_key: p.key });
    state.busy = false;
    if (res) {
      state.mergeOpen = false;
      state.mergeProjects = null;
      state.reports = {};
      render();
      notify(`Linked ${sourceTitle || sourceKey} to this project`);
    } else {
      render();
    }
  }

=======
>>>>>>> Stashed changes
  function openSessionNotes(fileName, sessionIndex) {
    const rec = state.reports[fileName];
    const report = rec?.data;
    if (!report) return;
    const sessions = [...(report.sessions || [])].reverse();
    const session = sessions[sessionIndex];
    if (!session) return;
    if (typeof window.openNotesPopup !== 'function') {
      notify('Session notes popup is unavailable.');
      return;
    }

    const activeSeconds = Object.fromEntries(
      (session.session_entries || []).map(entry => [String(entry.id), entry.active_seconds || 0])
    );

    window.openNotesPopup({
      sessionIds: session.session_ids,
      projectName: fileName,
      notes: report.notes || {},
      todos: report.todos || {},
      startTimes: report.start_times || {},
      endTimes: report.end_times || {},
      lastSeenTimes: report.last_seen_times || {},
      activeSeconds,
    });

    const notesModal = document.getElementById('notesModal');
    if (notesModal) {
      notesObserver?.disconnect();
      notesObserver = new MutationObserver(() => {
        if (!notesModal.classList.contains('show')) {
          notesObserver?.disconnect();
          notesObserver = null;
          if (state.open) {
            loadFileReport(fileName, { force: true });
            emitBoardChanged();
          }
        }
      });
      notesObserver.observe(notesModal, { attributes: true, attributeFilter: ['class'] });
    }
  }

  // ---- Event handlers ------------------------------------------------------

<<<<<<< Updated upstream
  async function onPageClick(event) {
    const backdropHit = event.target.closest('[data-pp="release-backdrop"]');
    if (backdropHit && event.target === backdropHit) {
      closeReleaseDialog();
      return;
    }

    const ppBtn = event.target.closest('[data-pp]');
    if (ppBtn) {
      const ppAction = ppBtn.dataset.pp;
      const p = state.detail?.project;
      switch (ppAction) {
        case 'back':
          close();
          return;
        case 'forward':
          await advanceForward();
          return;
        case 'pin':
          await pinForToday();
          return;
        case 'unpin':
          await unpinFromToday();
          return;
        case 'rail-step':
          if (ppBtn.dataset.column) await moveToColumn(ppBtn.dataset.column);
          return;
        case 'open-release':
          openReleaseDialog();
          return;
        case 'release-cancel':
          closeReleaseDialog();
          return;
        case 'due-keep':
          if (p?.due_value) await setDue(p.due_value, { kept: true });
          return;
        case 'link-candidate':
          await linkProjectByKey(ppBtn.dataset.candidateKey, ppBtn.dataset.candidateTitle);
          return;
        default:
          break;
      }
    }

=======
  function onBackdropClick(event) {
    if (event.target === backdropEl) close();
  }

  async function onSheetClick(event) {
>>>>>>> Stashed changes
    const btn = event.target.closest('[data-cs]');
    if (!btn) return;
    const action = btn.dataset.cs;
    const p = state.detail?.project;

    switch (action) {
      case 'close':
        close();
        break;

      case 'retry':
        refreshProject({ quiet: false });
        break;

      case 'open-fallback':
        if (state.fallbackProjectName) {
          btn.disabled = true;
          await openInLive({ project_name: state.fallbackProjectName }, state.fallbackProjectName);
          if (btn.isConnected) btn.disabled = false;
        }
        break;

      case 'open-live':
        if (p) {
          btn.disabled = true;
          await openInLive({ song_key: p.key }, p.title);
          if (btn.isConnected) btn.disabled = false;
        }
        break;

<<<<<<< Updated upstream
=======
      case 'work-today':
        await workOnToday();
        break;

>>>>>>> Stashed changes
      case 'rename-start':
        if (!p) break;
        state.renaming = true;
        render();
        {
<<<<<<< Updated upstream
          const input = mountEl.querySelector('#csRenameInput');
=======
          const input = sheetEl.querySelector('#csRenameInput');
>>>>>>> Stashed changes
          input?.focus();
          input?.select();
        }
        break;

      case 'rename-cancel':
        state.renaming = false;
        render();
<<<<<<< Updated upstream
        mountEl.querySelector('[data-cs="rename-start"]')?.focus();
=======
        sheetEl.querySelector('[data-cs="rename-start"]')?.focus();
        break;

      case 'lane':
        await placeInLane(btn.dataset.lane);
        break;

      case 'remove-lane':
        await removeFromBoard();
>>>>>>> Stashed changes
        break;

      case 'hold-open':
        if (!p) break;
        if (projectFlags(p).isHeld) {
          state.holdFormOpen = false;
          render();
          break;
        }
<<<<<<< Updated upstream
        state.holdFormOpen = !state.holdFormOpen;
        if (state.holdFormOpen) {
          state.drafts.holdReason = p.hold_reason || '';
          state.drafts.holdUntil = p.hold_expired ? '' : (p.hold_until || '');
        }
        render();
        if (state.holdFormOpen) mountEl.querySelector('#csHoldReason')?.focus();
=======
        state.holdFormOpen = true;
        state.drafts.holdReason = p.hold_reason || '';
        state.drafts.holdUntil = p.hold_expired ? '' : (p.hold_until || '');
        render();
        sheetEl.querySelector('#csHoldReason')?.focus();
>>>>>>> Stashed changes
        break;

      case 'hold-cancel':
        state.holdFormOpen = false;
        render();
<<<<<<< Updated upstream
        mountEl.querySelector('[data-cs="hold-open"]')?.focus();
=======
        sheetEl.querySelector('[data-cs="hold-open"]')?.focus();
>>>>>>> Stashed changes
        break;

      case 'resume':
        await resumeFromHold();
        break;

<<<<<<< Updated upstream
=======
      case 'done':
        await markDone();
        break;

>>>>>>> Stashed changes
      case 'bring-back':
        await bringBack();
        break;

      case 'next-edit':
        if (!p) break;
        state.editingNextStep = true;
        render();
        {
<<<<<<< Updated upstream
          const input = mountEl.querySelector('#csNextStepInput');
=======
          const input = sheetEl.querySelector('#csNextStepInput');
>>>>>>> Stashed changes
          input?.focus();
          input?.select();
        }
        break;

      case 'next-cancel':
        state.editingNextStep = false;
        render();
<<<<<<< Updated upstream
        mountEl.querySelector('[data-cs="next-edit"]')?.focus();
=======
        sheetEl.querySelector('[data-cs="next-edit"]')?.focus();
>>>>>>> Stashed changes
        break;

      case 'next-done':
        await completeNextStep();
        break;

      case 'todo-delete': {
        if (!p || state.busy) break;
        const id = Number(btn.dataset.todoId);
        const todo = (state.detail?.todos || []).find(t => t.id === id);
        if (!todo) break;
        state.busy = true;
        const res = await runPlannerAction({ action: 'todo_delete', key: p.key, id });
        state.busy = false;
        render();
        if (res) {
          notify(`Deleted: ${todo.text}`, {
            label: 'Undo',
            onClick: async () => {
              await runPlannerAction({ action: 'todo_add', key: p.key, text: todo.text, due_date: todo.due_date || '' });
              render();
            },
          });
        }
        break;
      }

      case 'due-preset':
        await setDue(btn.dataset.date || '');
        break;

      case 'due-pick': {
<<<<<<< Updated upstream
        const input = mountEl.querySelector('#csDueInput');
=======
        const input = sheetEl.querySelector('#csDueInput');
>>>>>>> Stashed changes
        if (input) {
          input.focus();
          try { input.showPicker?.(); } catch { /* ignore unsupported showPicker */ }
        }
        break;
      }

      case 'due-clear':
        await setDue('');
        break;

      case 'open-file': {
        const fileName = btn.dataset.fileName;
        if (!fileName) break;
        btn.disabled = true;
        await openInLive({ project_name: fileName }, fileName);
        if (btn.isConnected) btn.disabled = false;
        break;
      }

      case 'unalias': {
        const fileName = btn.dataset.fileName;
        if (!p || !fileName || state.busy) break;
        state.busy = true;
        const res = await runPlannerAction({ action: 'unalias', key: p.key, file_name: fileName });
        state.busy = false;
        if (!res) { render(); break; }
        state.reports = {};
        if (res.view === 'overview') {
          notify(`Removed ${fileName}`);
          close();
        } else {
          render();
<<<<<<< Updated upstream
          notify(`Removed ${fileName} from this project`);
=======
          notify(`Removed ${fileName} from this card`);
>>>>>>> Stashed changes
        }
        break;
      }

      case 'merge-open':
        state.mergeOpen = true;
        state.mergeQuery = '';
        if (state.mergeProjects) {
          render();
<<<<<<< Updated upstream
          mountEl.querySelector('#csMergeSearch')?.focus();
=======
          sheetEl.querySelector('#csMergeSearch')?.focus();
>>>>>>> Stashed changes
        } else {
          loadMergeProjects();
        }
        break;

      case 'merge-close':
        state.mergeOpen = false;
        render();
<<<<<<< Updated upstream
        mountEl.querySelector('[data-cs="merge-open"]')?.focus();
        break;

      case 'merge-pick':
        await linkProjectByKey(btn.dataset.sourceKey, btn.dataset.sourceTitle);
        break;
=======
        sheetEl.querySelector('[data-cs="merge-open"]')?.focus();
        break;

      case 'merge-pick': {
        const sourceKey = btn.dataset.sourceKey;
        const sourceTitle = btn.dataset.sourceTitle || sourceKey;
        if (!p || !sourceKey || state.busy) break;
        state.busy = true;
        const res = await runPlannerAction({ action: 'merge', key: sourceKey, target_key: p.key });
        state.busy = false;
        if (res) {
          state.mergeOpen = false;
          state.mergeProjects = null;
          state.reports = {};
          render();
          notify(`Added ${sourceTitle} to this card`);
        } else {
          render();
        }
        break;
      }
>>>>>>> Stashed changes

      case 'file-report': {
        const fileName = btn.dataset.fileName;
        if (!fileName) break;
        const cur = state.reports[fileName];
        if (cur?.open) {
          state.reports[fileName] = { ...cur, open: false };
          render();
        } else if (cur?.data) {
          state.reports[fileName] = { ...cur, open: true };
          render();
        } else {
          loadFileReport(fileName);
        }
        break;
      }

      case 'file-report-retry':
        loadFileReport(btn.dataset.fileName, { force: true });
        break;

      case 'session-notes':
        openSessionNotes(btn.dataset.fileName, Number(btn.dataset.sessionIndex));
        break;

      default:
        break;
    }
  }

<<<<<<< Updated upstream
  async function onPageSubmit(event) {
=======
  async function onSheetSubmit(event) {
>>>>>>> Stashed changes
    const form = event.target.closest('[data-cs-form]');
    if (!form) return;
    event.preventDefault();
    const kind = form.dataset.csForm;
    const p = state.detail?.project;
<<<<<<< Updated upstream
    if (!p || state.busy || state.releaseSubmitting) return;
=======
    if (!p || state.busy) return;
>>>>>>> Stashed changes

    if (kind === 'rename') {
      const input = form.querySelector('#csRenameInput');
      const normalized = String(input?.value || '').replace(/\s+/g, ' ').trim();
      if (normalized === p.title) {
        state.renaming = false;
        render();
<<<<<<< Updated upstream
        mountEl.querySelector('[data-cs="rename-start"]')?.focus();
=======
        sheetEl.querySelector('[data-cs="rename-start"]')?.focus();
>>>>>>> Stashed changes
        return;
      }
      state.busy = true;
      const res = await runPlannerAction({ action: 'rename', key: p.key, name: input?.value || '' });
      state.busy = false;
      if (res) {
        state.renaming = false;
        render();
<<<<<<< Updated upstream
        mountEl.querySelector('[data-cs="rename-start"]')?.focus();
=======
        sheetEl.querySelector('[data-cs="rename-start"]')?.focus();
>>>>>>> Stashed changes
        notify(res.project?.renamed ? `Renamed to ${res.project.title}` : 'Reset to Live set name');
      } else {
        render();
      }
    } else if (kind === 'hold') {
      const reason = form.querySelector('#csHoldReason')?.value.trim() || '';
      const until = form.querySelector('#csHoldUntil')?.value || '';
<<<<<<< Updated upstream
      const prevCol = p.column && p.column !== 'released' ? p.column : 'produce';
      const wasToday = Boolean(p.on_deck || p.pinned);
=======
      const prevLane = p.in_lane || '';
      const wasToday = Boolean(p.on_deck);
>>>>>>> Stashed changes
      state.busy = true;
      const res = await runPlannerAction({ action: 'hold_card', key: p.key, reason, until });
      state.busy = false;
      if (res) {
        state.holdFormOpen = false;
        state.drafts.holdReason = '';
        state.drafts.holdUntil = '';
        render();
<<<<<<< Updated upstream
        notify(`Paused ${p.title}`, {
=======
        notify(`Put ${p.title} on hold`, {
>>>>>>> Stashed changes
          label: 'Undo',
          onClick: async () => {
            try {
              await apiPost('/api/planner', { action: 'resume', key: p.key });
<<<<<<< Updated upstream
              if (prevCol && prevCol !== 'idea') {
                await apiPost('/api/planner', { action: 'move', key: p.key, column: prevCol });
=======
              if (prevLane) {
                await apiPost('/api/lanes', { action: 'place', key: p.key, lane: prevLane });
>>>>>>> Stashed changes
              }
              if (wasToday) {
                await apiPost('/api/on-deck', { action: 'pick', key: p.key }).catch(() => {});
              }
              if (state.open && state.key === p.key) await refreshProject({ quiet: true });
              emitBoardChanged();
            } catch (err) {
              notify(err.message);
            }
          },
        });
      } else {
        render();
      }
    } else if (kind === 'next-step') {
      const input = form.querySelector('#csNextStepInput');
      await saveNextStep(input?.value || '');
    } else if (kind === 'todo-add') {
      const textInput = form.querySelector('#csTodoText');
      const dateInput = form.querySelector('#csTodoDate');
      const text = String(textInput?.value || '').trim();
      const due = dateInput?.value || '';
      if (!text) {
        textInput?.focus();
        return;
      }
      state.busy = true;
      const res = await runPlannerAction({ action: 'todo_add', key: p.key, text, due_date: due });
      state.busy = false;
      if (res) {
        state.drafts.todoText = '';
        state.drafts.todoDate = '';
        render();
<<<<<<< Updated upstream
        mountEl.querySelector('#csTodoText')?.focus();
      } else {
        render();
      }
    } else if (kind === 'release') {
      const dateVal = form.querySelector('#ppReleaseDate')?.value || localIso(new Date());
      const noteVal = form.querySelector('#ppReleaseNote')?.value || '';
      const linkVal = (form.querySelector('#ppReleaseLink')?.value || '').trim();
      state.drafts.releaseDate = dateVal;
      state.drafts.releaseNote = noteVal;
      state.drafts.releaseLink = linkVal;
      if (linkVal && !isSafeHttpUrl(linkVal)) {
        state.releaseError = 'Link must start with http:// or https://';
        render();
        mountEl.querySelector('#ppReleaseLink')?.focus();
        return;
      }
      state.releaseSubmitting = true;
      state.releaseError = '';
      render();
      try {
        const data = await apiPost('/api/planner', {
          action: 'release',
          key: p.key,
          date: dateVal,
          note: noteVal,
          link: linkVal,
        });
        if (data.view === 'project' && data.project) {
          state.detail = {
            project: data.project,
            todos: data.todos,
            people: data.people,
            contacts_all: data.contacts_all,
          };
          syncNotesDraftFromDetail(data.project);
        }
        state.releaseOpen = false;
        state.releaseSubmitting = false;
        emitBoardChanged();
        render();
        notify(`Marked ${p.title} as released`, {
          label: 'Undo',
          onClick: async () => {
            try {
              await apiPost('/api/planner', { action: 'move', key: p.key, column: 'master' });
              if (state.open && state.key === p.key) await refreshProject({ quiet: true });
              emitBoardChanged();
            } catch (err) {
              notify(err.message);
            }
          },
        });
      } catch (error) {
        state.releaseSubmitting = false;
        state.releaseError = error.message || 'Could not mark released.';
        render();
      }
    }
  }

  async function onPageChange(event) {
=======
        sheetEl.querySelector('#csTodoText')?.focus();
      } else {
        render();
      }
    }
  }

  async function onSheetChange(event) {
>>>>>>> Stashed changes
    const t = event.target;
    const p = state.detail?.project;
    if (!p) return;

    if (t.matches('[data-cs-todo-toggle]')) {
      if (state.busy) {
        t.checked = !t.checked;
        return;
      }
      const id = Number(t.dataset.csTodoToggle);
      const todo = (state.detail?.todos || []).find(item => item.id === id);
      const done = Boolean(t.checked);
      state.busy = true;
      const res = await runPlannerAction({ action: 'todo_update', key: p.key, id, done });
      state.busy = false;
      render();
      if (res && todo) {
        notify(done ? `Done: ${todo.text}` : `Reopened: ${todo.text}`, {
          label: 'Undo',
          onClick: async () => {
            await runPlannerAction({ action: 'todo_update', key: p.key, id, done: !done });
            render();
          },
        });
      }
    } else if (t.id === 'csDueInput') {
      await setDue(t.value || '');
    }
  }

<<<<<<< Updated upstream
  function onPageInput(event) {
=======
  function onSheetInput(event) {
>>>>>>> Stashed changes
    const t = event.target;
    if (t.id === 'csTodoText') state.drafts.todoText = t.value;
    else if (t.id === 'csTodoDate') state.drafts.todoDate = t.value;
    else if (t.id === 'csHoldReason') state.drafts.holdReason = t.value;
    else if (t.id === 'csHoldUntil') state.drafts.holdUntil = t.value;
<<<<<<< Updated upstream
    else if (t.id === 'ppReleaseDate') state.drafts.releaseDate = t.value;
    else if (t.id === 'ppReleaseNote') state.drafts.releaseNote = t.value;
    else if (t.id === 'ppReleaseLink') state.drafts.releaseLink = t.value;
    else if (t.id === 'ppNotesInput') {
      state.drafts.notes = t.value;
      state.notesDirty = true;
      scheduleNotesSave();
    } else if (t.id === 'csMergeSearch') {
=======
    else if (t.id === 'csMergeSearch') {
>>>>>>> Stashed changes
      state.mergeQuery = t.value;
      render();
    }
  }

<<<<<<< Updated upstream
  function onPageFocusOut(event) {
    if (event.target?.id === 'ppNotesInput') {
      flushPendingNotes();
    }
  }

  function onPageToggle(event) {
=======
  function onSheetToggle(event) {
>>>>>>> Stashed changes
    const details = event.target;
    if (!(details instanceof HTMLDetailsElement)) return;
    if (details.matches('[data-cs-done-details]')) {
      state.doneTasksOpen = details.open;
    } else if (details.matches('[data-cs-files]')) {
      state.filesOpen = details.open;
    } else if (details.matches('[data-cs-sessions]')) {
      state.sessionsOpen = details.open;
      if (details.open) loadAllFileReportsIfNeeded();
    }
  }

<<<<<<< Updated upstream
  function onPageKeydown(event) {
    if (event.key !== 'Escape' || higherModalOpen()) return;
    if (state.releaseOpen) {
      event.preventDefault();
      event.stopPropagation();
      closeReleaseDialog();
    } else if (state.renaming) {
=======
  function onSheetKeydown(event) {
    if (event.key !== 'Escape' || higherModalOpen()) return;
    if (state.renaming) {
>>>>>>> Stashed changes
      event.preventDefault();
      event.stopPropagation();
      state.renaming = false;
      render();
<<<<<<< Updated upstream
      mountEl.querySelector('[data-cs="rename-start"]')?.focus();
=======
      sheetEl.querySelector('[data-cs="rename-start"]')?.focus();
>>>>>>> Stashed changes
    } else if (state.mergeOpen) {
      event.preventDefault();
      event.stopPropagation();
      state.mergeOpen = false;
      render();
<<<<<<< Updated upstream
      mountEl.querySelector('[data-cs="merge-open"]')?.focus();
=======
      sheetEl.querySelector('[data-cs="merge-open"]')?.focus();
>>>>>>> Stashed changes
    } else if (state.editingNextStep) {
      event.preventDefault();
      event.stopPropagation();
      state.editingNextStep = false;
      render();
<<<<<<< Updated upstream
      mountEl.querySelector('[data-cs="next-edit"]')?.focus();
=======
      sheetEl.querySelector('[data-cs="next-edit"]')?.focus();
>>>>>>> Stashed changes
    } else if (state.holdFormOpen) {
      event.preventDefault();
      event.stopPropagation();
      state.holdFormOpen = false;
      render();
<<<<<<< Updated upstream
      mountEl.querySelector('[data-cs="hold-open"]')?.focus();
=======
      sheetEl.querySelector('[data-cs="hold-open"]')?.focus();
>>>>>>> Stashed changes
    }
  }

  function onDocumentKeydown(event) {
<<<<<<< Updated upstream
    if (!isOpen() || higherModalOpen()) return;
    if (event.key !== 'Escape') return;

    event.preventDefault();
    event.stopImmediatePropagation();

    if (state.releaseOpen || state.renaming || state.mergeOpen || state.editingNextStep || state.holdFormOpen) {
      onPageKeydown(event);
      return;
    }

    const active = document.activeElement;
    if (active && mountEl?.contains(active) && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName)) {
      if (active.id === 'ppNotesInput') flushPendingNotes();
      active.blur();
      return;
    }

    close();
  }

  return { open, close, isOpen };
})();

window.CardSheet = {
  open(key, fallbackName = '') {
    const isActivity = window.activeView === 'dashboard'
      || Boolean(document.getElementById('appDashboard') && !document.getElementById('appDashboard').hidden);
    window.ProjectPage.open(key, {
      from: isActivity ? 'activity' : 'board',
      fallbackName,
    });
  },
  close() {
    window.ProjectPage.close();
  },
};
=======
    if (!state.open || higherModalOpen()) return;

    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (state.renaming || state.mergeOpen || state.editingNextStep || state.holdFormOpen) {
        onSheetKeydown(event);
      } else {
        close();
      }
      return;
    }

    if (event.key === 'Tab') {
      const items = focusableInsideSheet();
      if (!items.length) {
        event.preventDefault();
        sheetEl?.focus();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      if (!sheetEl?.contains(active)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
        return;
      }
      if (event.shiftKey && (active === first || active === sheetEl)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    }
  }

  return { open, close };
})();
>>>>>>> Stashed changes
