/* Focus mode modal for a single studio.js project.
   Exposes window.openFocus(project, refresh). */
(() => {
  'use strict';

  const MAX_NOTES = 5000;
  const DIALOG_ID = 'focusDialog';

  const state = {
    project: null,
    refresh: null,
    origin: null,
    busy: false,
    error: '',
    notice: '',
    paths: null,
    pathsFile: '',
    selectedFile: '',
    draftStepText: null,
    draftStepDate: null,
    draftNote: '',
    confirmingClose: false,
    queueOpen: false,
    savedNotesOpen: false,
    dailyTarget: null,
    dailySeq: 0,
    observer: null,
    timerId: null,
    noticeTimer: null,
  };

  function esc(value) {
    if (typeof window.escapeHtml === 'function') {
      return window.escapeHtml(String(value ?? ''));
    }
    return String(value ?? '').replace(/[&<>"']/g, ch => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    }[ch]));
  }

  function localTodayKey() {
    if (typeof window.localDateKey === 'function') {
      return window.localDateKey(new Date());
    }
    const d = new Date();
    return [
      d.getFullYear(),
      String(d.getMonth() + 1).padStart(2, '0'),
      String(d.getDate()).padStart(2, '0'),
    ].join('-');
  }

  function fmtDur(seconds) {
    const s = Math.max(0, Math.round(Number(seconds) || 0));
    if (!s) return '0m';
    if (s < 60) return `${s}s`;
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    return h > 0 ? `${h}h ${m}m` : `${m}m`;
  }

  function fmtHours(hours) {
    const n = Math.round(Number(hours) * 10) / 10;
    return Number.isInteger(n) ? `${n}h` : `${n.toFixed(1)}h`;
  }

  function fmtDate(iso) {
    if (!iso) return '';
    const today = localTodayKey();
    if (iso === today) return 'Today';
    const d = new Date(`${iso}T12:00:00`);
    if (Number.isNaN(d.getTime())) return String(iso);
    const opts = { month: 'short', day: 'numeric' };
    if (iso.slice(0, 4) !== today.slice(0, 4)) opts.year = 'numeric';
    return d.toLocaleDateString(undefined, opts);
  }

  function dashboardSummary() {
    try {
      if (typeof latestDashboardData !== 'undefined' && latestDashboardData?.summary) {
        return latestDashboardData.summary;
      }
    } catch (_) {
      // Ignore lexical access issues if dashboard script is not loaded.
    }
    return null;
  }

  function readExistingDailySeed() {
    const summary = dashboardSummary();
    const todaySeconds = Number(summary?.today_seconds ?? summary?.production_run?.today_seconds);
    const inputEl = document.getElementById('dailyGoalCardInput');
    const goalVal = inputEl ? Number(inputEl.value) : NaN;
    return {
      date: localTodayKey(),
      progress_seconds: Number.isFinite(todaySeconds) && todaySeconds >= 0 ? todaySeconds : 0,
      goal_hours: Number.isFinite(goalVal) && goalVal > 0 ? goalVal : null,
      has_target: Number.isFinite(goalVal) && goalVal > 0,
    };
  }

  function readLiveSessionDom() {
    const statusEl = document.getElementById('sessionStatus');
    const textEl = document.getElementById('sessionStatusText');
    const timerEl = document.getElementById('sessionTimer');

    const rawState = statusEl?.dataset?.state || 'off';
    const statusText = (textEl?.textContent || '').trim() || 'Status unavailable';
    const timerVisible = Boolean(timerEl && !timerEl.hidden && timerEl.textContent.trim());
    const rawTimer = timerVisible ? timerEl.textContent.trim() : '';
    const clockMatch = rawTimer.match(/\b\d{2}:\d{2}:\d{2}\b/);
    const clockText = clockMatch ? clockMatch[0] : '';
    const timerRest = clockMatch ? rawTimer.replace(clockMatch[0], '').trim() : rawTimer;

    const p = state.project;
    const liveKey = String(window.__liveSongKey || '');
    const isCurrentProject = Boolean(
      p && (
        (liveKey && liveKey === p.key) ||
        (rawState === 'live' && p.title && statusText.toLowerCase().includes(String(p.title).toLowerCase()))
      )
    );

    return {
      state: rawState,
      statusText,
      timerVisible,
      clockText,
      timerRest,
      rawTimer,
      isCurrentProject,
    };
  }

  function renderCover(project) {
    if (typeof window.Library?.art === 'function') {
      return String(window.Library.art(project) ?? '');
    }
    if (typeof window.CoverArt?.html === 'function') {
      return window.CoverArt.html(project.key, project.release_info);
    }
    const title = String(project?.title || '?');
    return `<span class="art" aria-hidden="true">${esc(title.slice(0, 1).toUpperCase() || '?')}</span>`;
  }

  async function studioPost(payload) {
    const res = await fetch('/api/studio', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.error) {
      throw new Error(data.error || 'Could not save changes.');
    }
    return data;
  }

  async function fetchFreshProject(key) {
    const res = await fetch('/api/studio', { cache: 'no-store' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !Array.isArray(data.projects)) return null;
    return data.projects.find(item => item.key === key) || null;
  }

  function ensureDialog() {
    let dialog = document.getElementById(DIALOG_ID);
    if (dialog) return dialog;

    dialog = document.createElement('dialog');
    dialog.id = DIALOG_ID;
    dialog.className = 'focus-dialog';
    dialog.setAttribute('aria-labelledby', 'focusTitle');

    dialog.addEventListener('cancel', event => {
      event.preventDefault();
      requestClose();
    });

    dialog.addEventListener('click', event => {
      if (event.target !== dialog) return;
      const rect = dialog.getBoundingClientRect();
      const outside =
        event.clientX < rect.left ||
        event.clientX > rect.right ||
        event.clientY < rect.top ||
        event.clientY > rect.bottom;
      if (outside) {
        requestClose();
      }
    });

    dialog.addEventListener('close', () => {
      teardownLiveSync();
      clearTimeout(state.noticeTimer);
      state.busy = false;
      state.error = '';
      state.notice = '';
      state.paths = null;
      state.pathsFile = '';
      state.draftStepText = null;
      state.draftStepDate = null;
      state.draftNote = '';
      state.confirmingClose = false;
      state.queueOpen = false;
      state.savedNotesOpen = false;
      const origin = state.origin;
      state.origin = null;
      if (origin?.isConnected && !origin.closest('[hidden]')) {
        origin.focus();
      }
    });

    document.body.appendChild(dialog);
    return dialog;
  }

  function teardownLiveSync() {
    if (state.observer) {
      state.observer.disconnect();
      state.observer = null;
    }
    if (state.timerId) {
      clearInterval(state.timerId);
      state.timerId = null;
    }
  }

  function startLiveSync() {
    teardownLiveSync();
    const targets = ['sessionStatus', 'sessionStatusText', 'sessionTimer']
      .map(id => document.getElementById(id))
      .filter(Boolean);

    if (targets.length && typeof MutationObserver !== 'undefined') {
      const observer = new MutationObserver(() => {
        updateSessionBlock();
        updateGoalBlock();
      });
      for (const el of targets) {
        observer.observe(el, {
          attributes: true,
          attributeFilter: ['data-state', 'hidden'],
          childList: true,
          characterData: true,
          subtree: true,
        });
      }
      state.observer = observer;
    }

    state.timerId = setInterval(() => {
      const dialog = document.getElementById(DIALOG_ID);
      if (!dialog?.open) {
        teardownLiveSync();
        return;
      }
      updateSessionBlock();
      updateGoalBlock();
    }, 1000);
  }

  async function loadDailyGoal() {
    const seq = ++state.dailySeq;
    const today = localTodayKey();
    state.dailyTarget = readExistingDailySeed();
    updateGoalBlock();

    try {
      const res = await fetch(`/api/daily-target?date=${encodeURIComponent(today)}`, { cache: 'no-store' });
      const data = await res.json().catch(() => ({}));
      if (seq !== state.dailySeq) return;
      if (!res.ok || data.error) return;
      state.dailyTarget = data;
      updateGoalBlock();
    } catch (_) {
      // Keep seeded daily data if fetch fails.
    }
  }

  function updateSessionBlock() {
    const dialog = document.getElementById(DIALOG_ID);
    if (!dialog?.open) return;
    const box = dialog.querySelector('#focusSessionStat');
    if (!box) return;

    const live = readLiveSessionDom();
    const stateTone = ['live', 'paused', 'idle', 'booting', 'unavailable'].includes(live.state)
      ? live.state
      : 'off';

    box.dataset.state = stateTone;
    const clockEl = box.querySelector('#focusSessionClock');
    const detailEl = box.querySelector('#focusSessionDetail');
    const pillEl = box.querySelector('#focusSessionProjectBadge');

    if (clockEl) {
      if (live.timerVisible && live.clockText) {
        clockEl.innerHTML = `<span class="focus-clock-digits">${esc(live.clockText)}</span>${live.timerRest ? ` <small>${esc(live.timerRest)}</small>` : ''}`;
        clockEl.classList.remove('is-empty');
      } else if (live.timerVisible && live.rawTimer) {
        clockEl.textContent = live.rawTimer;
        clockEl.classList.remove('is-empty');
      } else {
        clockEl.textContent = '00:00:00';
        clockEl.classList.add('is-empty');
      }
    }

    if (detailEl) {
      detailEl.textContent = live.statusText;
    }

    if (pillEl) {
      pillEl.hidden = !live.isCurrentProject;
    }
  }

  function updateGoalBlock() {
    const dialog = document.getElementById(DIALOG_ID);
    if (!dialog?.open) return;
    const box = dialog.querySelector('#focusGoalStat');
    if (!box) return;

    const target = state.dailyTarget || readExistingDailySeed();
    const summary = dashboardSummary();
    const summarySeconds = Number(summary?.today_seconds ?? summary?.production_run?.today_seconds);
    const apiSeconds = Number(target?.progress_seconds) || 0;
    const progressSeconds = Number.isFinite(summarySeconds)
      ? Math.max(apiSeconds, summarySeconds)
      : apiSeconds;

    const hasGoal = Number.isFinite(target?.goal_hours) && target.goal_hours > 0;
    const goalHours = hasGoal ? Math.round(target.goal_hours * 10) / 10 : null;
    const goalSeconds = hasGoal ? goalHours * 3600 : 0;

    const valueEl = box.querySelector('#focusGoalValue');
    const subEl = box.querySelector('#focusGoalSub');
    const barEl = box.querySelector('#focusGoalBar');
    const fillEl = box.querySelector('#focusGoalFill');

    if (hasGoal) {
      const ratio = goalSeconds > 0 ? progressSeconds / goalSeconds : 0;
      const pct = Math.max(0, Math.round(ratio * 100));
      const clampedPct = Math.min(100, Math.max(0, ratio * 100));
      const delta = Math.round(goalSeconds - progressSeconds);
      const met = delta <= 0;

      box.classList.toggle('is-met', met);
      if (valueEl) {
        valueEl.innerHTML = `<span class="focus-clock-digits">${esc(fmtDur(progressSeconds))}</span> <small>/ ${esc(fmtHours(goalHours))}</small>`;
      }
      if (subEl) {
        if (met) {
          const extra = Math.abs(delta);
          subEl.textContent = extra >= 60 ? `Goal met · ${fmtDur(extra)} extra` : 'Goal met';
        } else {
          subEl.textContent = `${fmtDur(delta)} left · ${pct}%`;
        }
      }
      if (barEl) {
        barEl.hidden = false;
        barEl.setAttribute('aria-valuenow', String(Math.min(100, pct)));
      }
      if (fillEl) {
        fillEl.style.width = `${clampedPct.toFixed(1)}%`;
      }
    } else {
      box.classList.remove('is-met');
      if (valueEl) {
        valueEl.innerHTML = `<span class="focus-clock-digits">${esc(fmtDur(progressSeconds))}</span> <small>today</small>`;
      }
      if (subEl) {
        subEl.textContent = 'No daily goal set';
      }
      if (barEl) {
        barEl.hidden = true;
      }
    }
  }

  function showNotice(message) {
    clearTimeout(state.noticeTimer);
    state.notice = message;
    const dialog = document.getElementById(DIALOG_ID);
    const el = dialog?.querySelector('#focusNotice');
    if (el) {
      el.textContent = message;
      el.hidden = !message;
    }
    if (message) {
      state.noticeTimer = setTimeout(() => {
        state.notice = '';
        const noticeEl = document.getElementById(DIALOG_ID)?.querySelector('#focusNotice');
        if (noticeEl) {
          noticeEl.textContent = '';
          noticeEl.hidden = true;
        }
      }, 2800);
    }
  }

  function captureDrafts() {
    const dialog = document.getElementById(DIALOG_ID);
    if (!dialog) return;
    const stepTextEl = dialog.querySelector('#focusStepText');
    const stepDateEl = dialog.querySelector('#focusStepDate');
    const noteEl = dialog.querySelector('#focusNoteInput');
    if (stepTextEl) state.draftStepText = stepTextEl.value;
    if (stepDateEl) state.draftStepDate = stepDateEl.value;
    if (noteEl) state.draftNote = noteEl.value;
    const queueEl = dialog.querySelector('#focusQueueDetails');
    const notesEl = dialog.querySelector('#focusNotesDetails');
    if (queueEl) state.queueOpen = queueEl.open;
    if (notesEl) state.savedNotesOpen = notesEl.open;
  }

  function getUnsavedSummary() {
    const p = state.project;
    const savedText = String(p?.steps?.[0]?.text || '');
    const savedDate = String(p ? currentStepDate(p) : '');
    const currentText = state.draftStepText !== null ? String(state.draftStepText) : savedText;
    const currentDate = state.draftStepDate !== null ? String(state.draftStepDate) : savedDate;
    const stepDirty = currentText.trim() !== savedText.trim() || currentDate !== savedDate;
    const noteDirty = String(state.draftNote || '').trim().length > 0;
    const dirty = stepDirty || noteDirty;
    let label = '';
    if (stepDirty && noteDirty) label = 'your next step and quick note';
    else if (noteDirty) label = 'your quick note';
    else if (stepDirty) label = 'your next step';
    return { dirty, stepDirty, noteDirty, label };
  }

  function updateDirtyIndicators() {
    const dialog = document.getElementById(DIALOG_ID);
    if (!dialog) return;
    const { stepDirty, noteDirty, dirty } = getUnsavedSummary();
    const stepBadge = dialog.querySelector('#focusStepDirty');
    const noteBadge = dialog.querySelector('#focusNoteDirty');
    if (stepBadge) stepBadge.hidden = !stepDirty;
    if (noteBadge) noteBadge.hidden = !noteDirty;
    if (!dirty && state.confirmingClose) {
      hideCloseGuard(false);
    }
  }

  function showCloseGuard() {
    const dialog = document.getElementById(DIALOG_ID);
    const guard = dialog?.querySelector('#focusDiscardGuard');
    const body = dialog?.querySelector('#focusDiscardBody');
    if (!guard || !body) {
      dialog?.close();
      return;
    }
    const { label } = getUnsavedSummary();
    const title = state.project?.title || 'this project';
    body.textContent = `You have unsaved changes in ${label} for ${title}.`;
    state.confirmingClose = true;
    guard.hidden = false;
    guard.scrollIntoView({ block: 'nearest' });
    dialog.querySelector('#focusKeepEditingBtn')?.focus();
  }

  function hideCloseGuard(restoreFocus = true) {
    const dialog = document.getElementById(DIALOG_ID);
    const guard = dialog?.querySelector('#focusDiscardGuard');
    state.confirmingClose = false;
    if (guard) guard.hidden = true;
    if (restoreFocus && dialog) {
      const { noteDirty } = getUnsavedSummary();
      const target = noteDirty ? dialog.querySelector('#focusNoteInput') : dialog.querySelector('#focusStepText');
      target?.focus();
    }
  }

  function forceClose() {
    const dialog = document.getElementById(DIALOG_ID);
    state.confirmingClose = false;
    state.draftStepText = null;
    state.draftStepDate = null;
    state.draftNote = '';
    dialog?.close();
  }

  function requestClose() {
    captureDrafts();
    if (state.confirmingClose) {
      hideCloseGuard(true);
      return;
    }
    if (getUnsavedSummary().dirty) {
      showCloseGuard();
      return;
    }
    forceClose();
  }

  function setError(message) {
    state.error = message || '';
    const dialog = document.getElementById(DIALOG_ID);
    const el = dialog?.querySelector('#focusError');
    if (el) {
      el.textContent = state.error;
      el.hidden = !state.error;
    }
  }

  function setBusy(busy) {
    state.busy = Boolean(busy);
    const dialog = document.getElementById(DIALOG_ID);
    if (!dialog) return;
    dialog.querySelectorAll('[data-focus-action]').forEach(btn => {
      if (btn.id !== 'focusCloseBtn') {
        btn.disabled = state.busy;
      }
    });
  }

  function currentStepDate(project) {
    const t = project.steps?.[0];
    return t?.date || project.remind || (project.shelf === 'Waiting' ? project.hold_until : '') || '';
  }

  function render() {
    const dialog = ensureDialog();
    const p = state.project;
    if (!p) return;

    const steps = Array.isArray(p.steps) ? p.steps : [];
    const topStep = steps[0] || null;
    const queuedSteps = steps.slice(1);
    const savedStepText = String(topStep?.text || '');
    const savedStepDate = currentStepDate(p);
    const stepTextValue = state.draftStepText !== null ? state.draftStepText : savedStepText;
    const stepDateValue = state.draftStepDate !== null ? state.draftStepDate : savedStepDate;
    const noteDraftValue = String(state.draftNote || '');
    const today = localTodayKey();
    const overdue = Boolean(stepDateValue && stepDateValue < today);
    const { stepDirty, noteDirty } = getUnsavedSummary();

    const files = Array.isArray(p.files) ? p.files : [];
    const defaultFile = files.some(f => f.name === state.selectedFile)
      ? state.selectedFile
      : (p.open_name || files[0]?.name || '');
    state.selectedFile = defaultFile;

    const metaParts = [
      p.shelf,
      p.stage_label || p.stage,
      p.kind,
      fmtDur(p.seconds),
    ].filter(Boolean);

    const lastWorked = files.length && p.last_seen
      ? `Last worked ${new Date(p.last_seen * 1000).toLocaleDateString()}`
      : '';

    const notesText = String(p.notes || '');

    dialog.innerHTML = `
      <div class="focus-shell">
        <header class="focus-head">
          <span class="focus-head-kicker">Focus mode</span>
          <button
            type="button"
            class="focus-close"
            id="focusCloseBtn"
            data-focus-action="close"
            aria-label="Close focus mode"
            title="Close (Esc)"
          >
            <svg viewBox="0 0 14 14" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true">
              <path d="M3.5 3.5l7 7M10.5 3.5l-7 7"/>
            </svg>
          </button>
        </header>

        <div class="focus-body">
          <section class="focus-discard-guard" id="focusDiscardGuard" role="alertdialog" aria-labelledby="focusDiscardTitle" aria-describedby="focusDiscardBody" ${state.confirmingClose ? '' : 'hidden'}>
            <div class="focus-discard-copy">
              <strong id="focusDiscardTitle">Discard unsaved changes?</strong>
              <p id="focusDiscardBody"></p>
            </div>
            <div class="focus-discard-actions">
              <button type="button" class="focus-btn focus-btn-primary" id="focusKeepEditingBtn">Keep editing</button>
              <button type="button" class="focus-btn focus-btn-danger" id="focusDiscardCloseBtn">Discard &amp; close</button>
            </div>
          </section>

          <p class="focus-alert focus-alert--error" id="focusError" role="alert" ${state.error ? '' : 'hidden'}>${esc(state.error)}</p>
          <p class="focus-alert focus-alert--notice" id="focusNotice" role="status" aria-live="polite" ${state.notice ? '' : 'hidden'}>${esc(state.notice)}</p>

          <section class="focus-hero">
            <div class="focus-cover" id="focusCover">${renderCover(p)}</div>
            <div class="focus-hero-main">
              <div class="focus-meta-row">
                <span class="focus-meta">${esc(metaParts.join(' · '))}</span>
                ${lastWorked ? `<span class="focus-meta-muted">${esc(lastWorked)}</span>` : ''}
              </div>
              <h2 class="focus-title" id="focusTitle">${esc(p.title || 'Untitled')}</h2>
              ${p.hold_reason ? `<p class="focus-hold-reason">${esc(p.hold_reason)}</p>` : ''}
            </div>
            <div class="focus-actions">
              ${files.length ? `
                ${files.length > 1 ? `
                  <select class="focus-select" id="focusFileSelect" aria-label="Choose Ableton set">
                    ${files.map(f => `<option value="${esc(f.name)}" ${f.name === defaultFile ? 'selected' : ''}>${esc(f.name)}</option>`).join('')}
                  </select>
                ` : ''}
                <button type="button" class="focus-btn focus-btn-primary" id="focusOpenLiveBtn" data-focus-action="open">
                  Open in Ableton
                </button>
              ` : `<span class="focus-planned-badge">Planned · No Ableton set linked</span>`}
            </div>
          </section>

          ${state.paths?.length ? `
            <section class="focus-paths" aria-label="Choose set location">
              <div class="focus-paths-label">Choose the exact folder for <strong>${esc(state.pathsFile)}</strong></div>
              <div class="focus-paths-list">
                ${state.paths.map(path => `
                  <button type="button" class="focus-btn focus-btn-subtle" data-focus-action="open-path" data-path="${esc(path)}">${esc(path)}</button>
                `).join('')}
              </div>
            </section>
          ` : ''}

          <section class="focus-metrics" aria-label="Recording status and daily progress">
            <div class="focus-stat focus-stat--primary" id="focusSessionStat" data-state="off">
              <div class="focus-stat-head">
                <span class="focus-stat-label"><span class="focus-dot" aria-hidden="true"></span>Recording status</span>
                <span class="focus-live-tag" id="focusSessionProjectBadge" hidden>Live</span>
              </div>
              <div class="focus-stat-value" id="focusSessionClock">00:00:00</div>
              <div class="focus-stat-sub" id="focusSessionDetail">Checking status…</div>
            </div>

            <div class="focus-stat focus-stat--quiet" id="focusGoalStat">
              <div class="focus-stat-head">
                <span class="focus-stat-label">Daily goal</span>
              </div>
              <div class="focus-stat-value" id="focusGoalValue">0m</div>
              <div class="focus-progress" id="focusGoalBar" role="progressbar" aria-label="Daily goal progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0">
                <span class="focus-progress-fill" id="focusGoalFill"></span>
              </div>
              <div class="focus-stat-sub" id="focusGoalSub">Loading daily goal…</div>
            </div>
          </section>

          <div class="focus-workspace">
            <section class="focus-card focus-card--primary" aria-labelledby="focusStepHeading">
              <div class="focus-card-head">
                <div class="focus-card-title-group">
                  <h3 id="focusStepHeading">Next step</h3>
                  <span class="focus-dirty-pill" id="focusStepDirty" ${stepDirty ? '' : 'hidden'}>Unsaved</span>
                </div>
                ${stepDateValue ? `<span class="focus-due ${overdue ? 'is-overdue' : ''}">${overdue ? 'Overdue · ' : ''}${esc(fmtDate(stepDateValue))}</span>` : ''}
              </div>
              <form id="focusStepForm" class="focus-form">
                <input
                  type="text"
                  id="focusStepText"
                  class="focus-input focus-input--step"
                  placeholder="Where should you pick up?"
                  aria-label="Next step"
                  value="${esc(stepTextValue)}"
                >
                <div class="focus-step-controls">
                  <label class="focus-date-label">
                    <span>${p.shelf === 'Waiting' ? 'Follow up' : 'Due'}</span>
                    <input type="date" id="focusStepDate" class="focus-input focus-date-input" value="${esc(stepDateValue)}">
                  </label>
                  <div class="focus-step-btns">
                    ${topStep ? `<button type="button" class="focus-btn" id="focusCompleteStepBtn" data-focus-action="complete">✓ Done</button>` : ''}
                    <button type="submit" class="focus-btn focus-btn-primary" id="focusSaveStepBtn" data-focus-action="save-step">Save step</button>
                  </div>
                </div>
              </form>
              ${queuedSteps.length ? `
                <details class="focus-disclosure focus-queue" id="focusQueueDetails" ${state.queueOpen ? 'open' : ''}>
                  <summary class="focus-disclosure-summary">More queued steps (${queuedSteps.length})</summary>
                  <ul>
                    ${queuedSteps.slice(0, 4).map(s => `
                      <li><span>${esc(s.text)}</span>${s.date ? `<small>${esc(fmtDate(s.date))}</small>` : ''}</li>
                    `).join('')}
                    ${queuedSteps.length > 4 ? `<li class="focus-queue-more">+${queuedSteps.length - 4} more preserved</li>` : ''}
                  </ul>
                </details>
              ` : ''}
            </section>

            <section class="focus-card focus-card--secondary" aria-labelledby="focusNoteHeading">
              <div class="focus-card-head">
                <div class="focus-card-title-group">
                  <h3 id="focusNoteHeading">Quick note</h3>
                  <span class="focus-dirty-pill" id="focusNoteDirty" ${noteDirty ? '' : 'hidden'}>Unsaved draft</span>
                </div>
                <span class="focus-card-hint">Appends to project notes</span>
              </div>
              <form id="focusNoteForm" class="focus-form">
                <textarea
                  id="focusNoteInput"
                  class="focus-textarea"
                  rows="2"
                  placeholder="Jot something down for next time…"
                  aria-label="Quick note"
                >${esc(noteDraftValue)}</textarea>
                <div class="focus-note-actions">
                  <span class="focus-note-hint">Protected on exit until saved</span>
                  <button type="submit" class="focus-btn" id="focusSaveNoteBtn" data-focus-action="save-note">Save note</button>
                </div>
              </form>
              ${notesText ? `
                <details class="focus-disclosure focus-existing-notes" id="focusNotesDetails" ${state.savedNotesOpen ? 'open' : ''}>
                  <summary class="focus-disclosure-summary">Saved notes</summary>
                  <div class="focus-existing-body" id="focusExistingNotes">${esc(notesText)}</div>
                </details>
              ` : ''}
            </section>
          </div>
        </div>
      </div>
    `;

    bindEvents(dialog);
    updateSessionBlock();
    updateGoalBlock();
  }

  async function syncAfterSave() {
    let updated = null;
    if (typeof state.refresh === 'function') {
      const res = await state.refresh();
      if (res && typeof res === 'object') {
        if (res.key === state.project?.key) {
          updated = res;
        } else if (Array.isArray(res.projects)) {
          updated = res.projects.find(item => item.key === state.project?.key) || null;
        }
      }
    }
    if (!updated && state.project?.key) {
      updated = await fetchFreshProject(state.project.key);
    }
    if (updated) {
      state.project = updated;
    }
  }

  async function handleOpenAbleton(specificPath = null) {
    const p = state.project;
    const files = Array.isArray(p?.files) ? p.files : [];
    if (!p || !files.length || state.busy) return;

    const dialog = document.getElementById(DIALOG_ID);
    const fileSelect = dialog?.querySelector('#focusFileSelect');
    const file = specificPath ? state.pathsFile : (fileSelect?.value || state.selectedFile || p.open_name || files[0].name);

    setError('');
    setBusy(true);
    const openBtn = dialog?.querySelector('#focusOpenLiveBtn');
    const prevLabel = openBtn?.textContent || 'Open in Ableton';
    if (openBtn) openBtn.textContent = 'Opening…';

    try {
      captureDrafts();
      const result = await studioPost({ action: 'open', key: p.key, file, path: specificPath });
      if (Array.isArray(result.paths) && result.paths.length) {
        state.paths = result.paths;
        state.pathsFile = file;
        render();
        return;
      }
      state.paths = null;
      state.pathsFile = '';
      render();
      showNotice(`Opening ${p.title} in Ableton`);
    } catch (err) {
      setError(err.message || 'Could not open in Ableton.');
    } finally {
      setBusy(false);
      const btn = document.getElementById(DIALOG_ID)?.querySelector('#focusOpenLiveBtn');
      if (btn) btn.textContent = prevLabel;
    }
  }

  async function handleSaveStep() {
    const p = state.project;
    const dialog = document.getElementById(DIALOG_ID);
    if (!p || !dialog || state.busy) return;

    const textEl = dialog.querySelector('#focusStepText');
    const dateEl = dialog.querySelector('#focusStepDate');
    const text = (textEl?.value || '').trim();
    const date = dateEl?.value || '';

    if (!text) {
      setError('Enter a next step before saving.');
      textEl?.focus();
      return;
    }

    const topStep = p.steps?.[0] || null;
    setError('');
    setBusy(true);

    try {
      if (topStep) {
        await studioPost({
          ...topStep,
          original: topStep.text,
          action: 'edit',
          key: p.key,
          text,
          date,
        });
      } else {
        await studioPost({
          action: 'add',
          key: p.key,
          text,
          date,
        });
      }

      if (p.shelf === 'Waiting' && p.hold_until && date !== p.hold_until) {
        await studioPost({ action: 'followup', key: p.key, date });
      }
      if (p.remind && date && date !== p.remind) {
        await studioPost({ action: 'remind', key: p.key, text, value: date });
      }
      if (['New from Live', 'Hidden'].includes(p.shelf)) {
        await studioPost({ action: 'shelf', key: p.key, value: 'Active' });
      }

      captureDrafts();
      state.draftStepText = null;
      state.draftStepDate = null;
      await syncAfterSave();
      render();
      showNotice('Next step saved');
    } catch (err) {
      setError(err.message || 'Could not save next step.');
    } finally {
      setBusy(false);
    }
  }

  async function handleCompleteStep() {
    const p = state.project;
    const topStep = p?.steps?.[0];
    if (!p || !topStep || state.busy) return;

    setError('');
    setBusy(true);
    try {
      captureDrafts();
      await studioPost({
        ...topStep,
        original: topStep.text,
        action: 'complete',
        key: p.key,
      });
      state.draftStepText = null;
      state.draftStepDate = null;
      await syncAfterSave();
      render();
      showNotice('Step completed');
    } catch (err) {
      setError(err.message || 'Could not complete step.');
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveNote() {
    const p = state.project;
    const dialog = document.getElementById(DIALOG_ID);
    if (!p || !dialog || state.busy) return;

    const inputEl = dialog.querySelector('#focusNoteInput');
    const addition = (inputEl?.value || '').trim();
    if (!addition) {
      setError('Enter a note to add.');
      inputEl?.focus();
      return;
    }

    const existing = String(p.notes || '').replace(/\s+$/, '');
    const combined = existing ? `${existing}\n${addition}` : addition;
    if (combined.length > MAX_NOTES) {
      setError(`Combined notes cannot exceed ${MAX_NOTES.toLocaleString()} characters.`);
      inputEl?.focus();
      return;
    }

    setError('');
    setBusy(true);
    try {
      captureDrafts();
      await studioPost({
        action: 'notes',
        key: p.key,
        text: combined,
      });
      p.notes = combined;
      state.draftNote = '';
      await syncAfterSave();
      render();
      showNotice('Note saved');
    } catch (err) {
      setError(err.message || 'Could not save note.');
    } finally {
      setBusy(false);
    }
  }

  function bindEvents(dialog) {
    dialog.querySelector('#focusCloseBtn')?.addEventListener('click', () => requestClose());
    dialog.querySelector('#focusKeepEditingBtn')?.addEventListener('click', () => hideCloseGuard(true));
    dialog.querySelector('#focusDiscardCloseBtn')?.addEventListener('click', () => forceClose());

    dialog.querySelector('#focusFileSelect')?.addEventListener('change', event => {
      state.selectedFile = event.target.value;
    });

    dialog.querySelector('#focusOpenLiveBtn')?.addEventListener('click', () => handleOpenAbleton(null));

    dialog.querySelectorAll('[data-focus-action="open-path"]').forEach(btn => {
      btn.addEventListener('click', () => handleOpenAbleton(btn.dataset.path || ''));
    });

    dialog.querySelector('#focusStepText')?.addEventListener('input', event => {
      state.draftStepText = event.target.value;
      updateDirtyIndicators();
    });

    dialog.querySelector('#focusStepDate')?.addEventListener('change', event => {
      state.draftStepDate = event.target.value;
      updateDirtyIndicators();
    });

    dialog.querySelector('#focusNoteInput')?.addEventListener('input', event => {
      state.draftNote = event.target.value;
      updateDirtyIndicators();
    });

    dialog.querySelector('#focusQueueDetails')?.addEventListener('toggle', event => {
      state.queueOpen = event.target.open;
    });

    dialog.querySelector('#focusNotesDetails')?.addEventListener('toggle', event => {
      state.savedNotesOpen = event.target.open;
    });

    dialog.querySelector('#focusStepForm')?.addEventListener('submit', event => {
      event.preventDefault();
      handleSaveStep();
    });

    dialog.querySelector('#focusCompleteStepBtn')?.addEventListener('click', () => handleCompleteStep());

    dialog.querySelector('#focusNoteForm')?.addEventListener('submit', event => {
      event.preventDefault();
      handleSaveNote();
    });

    dialog.querySelector('#focusNoteInput')?.addEventListener('keydown', event => {
      if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
        event.preventDefault();
        handleSaveNote();
      }
    });
  }

  function openFocus(project, refresh) {
    if (!project || !project.key) return;
    state.origin = document.activeElement;
    state.project = {
      ...project,
      files: Array.isArray(project.files) ? [...project.files] : [],
      steps: Array.isArray(project.steps) ? project.steps.map(s => ({ ...s })) : [],
    };
    state.refresh = typeof refresh === 'function' ? refresh : null;
    state.busy = false;
    state.error = '';
    state.notice = '';
    state.paths = null;
    state.pathsFile = '';
    state.draftStepText = null;
    state.draftStepDate = null;
    state.draftNote = '';
    state.confirmingClose = false;
    state.queueOpen = false;
    state.savedNotesOpen = false;
    state.selectedFile = project.open_name || project.files?.[0]?.name || '';

    const dialog = ensureDialog();
    render();
    if (!dialog.open) {
      dialog.showModal();
    }
    startLiveSync();
    loadDailyGoal();
    (dialog.querySelector('#focusStepText') || dialog.querySelector('#focusCloseBtn'))?.focus();
  }

  window.openFocus = openFocus;
})();
