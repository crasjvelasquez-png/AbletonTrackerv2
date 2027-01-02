/* Ableton Tracker — Settings module
 *
 * Exposes window.Settings with:
 *   init()            — wire up the partial after it has been injected into the DOM.
 *   render(data)      — repaint dynamic regions from a /api/data response.
 *   refreshGoals()    — re-fetch daily + weekly target endpoints and repaint goal cards.
 *
 * Depends on globals from dashboard.html:
 *   toast, confirmDialog, postJson, postAction, escapeHtml, load,
 *   bindColorField, renderColorField, normalizeHexColor,
 *   THEME_STORAGE_KEY, WEEKLY_GOAL_STORAGE_KEY, applyStoredTheme,
 *   UI_SCALE_STORAGE_KEY, applyUiScale, localDateKey
 */
(function () {
  'use strict';

  const CUSTOM_CATEGORY_LIMIT_FALLBACK = 12;
  const DEFAULT_NEW_COLOR = '#7C5CFF';
  const WEEK_DAYS = [
    { name: 'Monday',    abbrev: 'Mon', jsDay: 0 },
    { name: 'Tuesday',   abbrev: 'Tue', jsDay: 1 },
    { name: 'Wednesday', abbrev: 'Wed', jsDay: 2 },
    { name: 'Thursday',  abbrev: 'Thu', jsDay: 3 },
    { name: 'Friday',    abbrev: 'Fri', jsDay: 4 },
    { name: 'Saturday',  abbrev: 'Sat', jsDay: 5 },
    { name: 'Sunday',    abbrev: 'Sun', jsDay: 6 },
  ];
  let currentWeekStartDay = null;

  let inited = false;
  let lastData = null;
  let mountedAt = 0;
  let themeObserver = null;

  // ── helpers ─────────────────────────────────────────────────────────
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $all(sel, root) { return Array.from((root || document).querySelectorAll(sel)); }

  function fmtHours(seconds) {
    const h = (seconds || 0) / 3600;
    if (h >= 10) return `${h.toFixed(0)}h`;
    return `${h.toFixed(1)}h`;
  }

  function todayIso() {
    if (typeof window.localDateKey === 'function') {
      return window.localDateKey(new Date());
    }
    const d = new Date();
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  }

  function setFeedback(el, message, kind /* 'success' | 'error' */) {
    if (!el) return;
    if (!message) {
      el.hidden = true;
      el.textContent = '';
      el.removeAttribute('data-kind');
      return;
    }
    el.textContent = message;
    el.dataset.kind = kind || 'success';
    el.hidden = false;
  }

  // ── categories ──────────────────────────────────────────────────────
  function renderCategories(data) {
    const root = $('[data-settings-root]');
    if (!root) return;

    const options = (data && data.category_options) || [];
    const limit = (data && data.custom_category_limit) || CUSTOM_CATEGORY_LIMIT_FALLBACK;
    const count = (data && data.custom_category_count) || 0;
    const remaining = Math.max(limit - count, 0);

    // Header / KPI numbers
    const meta = $('[data-categories-meta]', root);
    if (meta) meta.textContent = `${count}/${limit} used`;

    const copy = $('[data-categories-copy]', root);
    if (copy) {
      copy.innerHTML =
        `Create up to ${limit} personal categories with your own color palette. ` +
        `Anything you add here becomes available in the project category picker right away.`;
    }

    const createMeta = $('[data-create-meta]', root);
    if (createMeta) createMeta.textContent = `${remaining} slot${remaining === 1 ? '' : 's'} left`;

    const kpiCat = $('[data-kpi-categories]', root);
    const kpiAvail = $('[data-kpi-available]', root);
    const kpiLimit = $('[data-kpi-limit]', root);
    if (kpiCat) kpiCat.textContent = String(count);
    if (kpiAvail) kpiAvail.textContent = String(remaining);
    if (kpiLimit) kpiLimit.textContent = String(limit);

    // Create form: enable/disable based on remaining slots
    const createForm = $('[data-category-create-form]', root);
    const nameInput = $('[data-category-name-input]', root);
    const submitBtn = $('[data-category-submit]', root);
    const colorMount = $('[data-category-color-mount]', root);

    if (colorMount && colorMount.dataset.bound !== 'true') {
      colorMount.innerHTML = window.renderColorField({
        inputId: 'categorySettingsColorInput',
        value: DEFAULT_NEW_COLOR,
        disabled: remaining === 0,
      });
      window.bindColorField(colorMount);
      colorMount.dataset.bound = 'true';
    } else if (colorMount) {
      const colorInput = colorMount.querySelector('input[name="color"]');
      if (colorInput) colorInput.disabled = remaining === 0;
      colorMount.querySelectorAll('[data-color-preset]').forEach(b => { b.disabled = remaining === 0; });
    }

    if (nameInput) nameInput.disabled = remaining === 0;
    if (submitBtn) submitBtn.disabled = remaining === 0;
    createForm?.classList.toggle('is-disabled', remaining === 0);

    // Library grid
    const grid = $('[data-category-library-grid]', root);
    const libMeta = $('[data-library-meta]', root);
    if (libMeta) libMeta.textContent = `${options.length} total`;
    if (!grid) return;

    if (options.length === 0) {
      grid.innerHTML = `<div class="empty-mini">No categories yet. Create one above.</div>`;
      return;
    }

    grid.innerHTML = options.map(option => {
      const labelEsc = window.escapeHtml(option.label);
      const assignments = option.assignment_count || 0;
      return `
        <div class="category-library-card" data-category-card="${option.key}">
          <div class="category-library-head">
            <div class="category-library-title">
              <span class="category-library-swatch" style="--category-color:${option.color}"></span>
              <span class="category-library-name">${labelEsc}</span>
            </div>
          </div>
          <div class="category-library-meta">
            <span>${assignments} assigned project${assignments === 1 ? '' : 's'}</span>
            <div class="category-library-actions">
              <button class="btn subtle small" type="button" data-category-edit="${option.key}">Edit</button>
              <button class="btn danger small" type="button"
                      data-category-delete="${option.key}"
                      data-category-label="${labelEsc}"
                      data-category-assignments="${assignments}">Delete</button>
            </div>
          </div>
          <form class="category-editor" data-category-editor="${option.key}" hidden>
            <div class="category-editor-head">
              <span class="category-editor-title">Edit category</span>
              <button class="btn subtle small" type="button" data-category-cancel="${option.key}">Cancel</button>
            </div>
            <div class="field-grid">
              <label class="field">
                <span class="field-label">Category name</span>
                <input class="text-input" name="label" type="text" maxlength="32"
                       value="${labelEsc}" required>
              </label>
              <label class="field">
                <span class="field-label">Color</span>
                ${window.renderColorField({ value: option.color, showPresets: false })}
              </label>
            </div>
            <div class="category-editor-actions">
              <button class="btn small" type="submit">Save changes</button>
            </div>
          </form>
        </div>
      `;
    }).join('');

    // Bind color fields inside editors
    $all('[data-category-editor]', grid).forEach(editor => window.bindColorField(editor));
  }


  function renderWeekStartPicker() {
    const root = $('[data-settings-root]');
    const picker = $('[data-weekday-picker]', root);
    if (!picker) return;

    picker.innerHTML = WEEK_DAYS.map(day => {
      const active = currentWeekStartDay === String(day.jsDay);
      return `
        <button class="weekday-option${active ? ' is-active' : ''}"
                type="button" role="radio"
                data-weekday-value="${day.jsDay}"
                aria-checked="${active}">
          <span class="weekday-option-abbrev">${day.abbrev}</span>
          <span class="weekday-option-day">${day.name}</span>
        </button>
      `;
    }).join('');

    picker.querySelectorAll('[data-weekday-value]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const value = btn.dataset.weekdayValue;
        try {
          await window.postJson('/api/app-settings', {
            key: 'week_start_weekday',
            value: value,
          });
          currentWeekStartDay = String(value);
          syncWeekStartPicker();
          syncWeekRefreshMeta();
          window.toast(`Week starts on ${WEEK_DAYS.find(d => String(d.jsDay) === String(value)).name}`);
          window.load?.();
        } catch (e) {
          window.toast('Failed to save week start day');
        }
      });
    });
  }

  function syncWeekStartPicker() {
    const root = $('[data-settings-root]');
    if (!root) return;
    $all('[data-weekday-value]', root).forEach(btn => {
      const active = btn.dataset.weekdayValue === currentWeekStartDay;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-checked', String(active));
    });
  }

  function syncWeekRefreshMeta() {
    const root = $('[data-settings-root]');
    const meta = $('[data-week-refresh-meta]', root);
    if (!meta) return;
    const day = WEEK_DAYS.find(d => String(d.jsDay) === currentWeekStartDay);
    if (day) {
      meta.textContent = `resets ${day.name} morning`;
    } else {
      meta.textContent = 'not set';
    }
  }

  async function loadWeekStartDay(appSettingsPromise) {
    try {
      const data = await (appSettingsPromise || fetch('/api/app-settings').then(r => r.json()));
      currentWeekStartDay = (data && data.week_start_weekday != null) ? String(data.week_start_weekday) : '4'; // Python weekday: Friday=4
    } catch (_) {
      currentWeekStartDay = '4';
    }
    renderWeekStartPicker();
    syncWeekRefreshMeta();
  }

  let currentCondenseGap = 15;

  async function loadCondenseGap(appSettingsPromise) {
    try {
      const data = await (appSettingsPromise || fetch('/api/app-settings').then(r => r.json()));
      if (data && data.session_condense_gap_minutes != null) {
        currentCondenseGap = parseInt(data.session_condense_gap_minutes, 10);
      }
    } catch (_) {
      currentCondenseGap = 15;
    }
    syncCondenseGapUI();
  }

  function syncCondenseGapUI() {
    const root = $('[data-settings-root]');
    if (!root) return;
    const slider = $('[data-gap-slider]', root);
    const display = $('[data-gap-value-display]', root);
    const saveBtn = $('[data-gap-save]', root);
    if (slider) slider.value = currentCondenseGap;
    if (display) display.textContent = `${currentCondenseGap} mins`;
    if (saveBtn) saveBtn.disabled = true;
  }

  function bindCondenseGap(root) {
    const slider = $('[data-gap-slider]', root);
    const display = $('[data-gap-value-display]', root);
    const saveBtn = $('[data-gap-save]', root);
    const feedback = $('[data-gap-feedback]', root);
    if (!slider || !saveBtn) return;
    let feedbackTimer = null;

    slider.addEventListener('input', () => {
      display.textContent = `${slider.value} mins`;
      saveBtn.disabled = parseInt(slider.value, 10) === currentCondenseGap;
    });

    saveBtn.addEventListener('click', async () => {
      saveBtn.disabled = true;
      window.clearTimeout(feedbackTimer);
      const val = parseInt(slider.value, 10);
      try {
        await window.postJson('/api/app-settings', {
          key: 'session_condense_gap_minutes',
          value: val.toString()
        });
        currentCondenseGap = val;
        setFeedback(feedback, 'Saved', 'success');
        feedbackTimer = window.setTimeout(() => setFeedback(feedback, ''), 2000);
      } catch (e) {
        setFeedback(feedback, 'Failed to save', 'error');
        saveBtn.disabled = false;
        feedbackTimer = window.setTimeout(() => setFeedback(feedback, ''), 3000);
      }
    });
  }

  function bindCategoryDelegation(root) {
    // Create-form submit
    root.addEventListener('submit', async event => {
      const target = event.target;
      if (target.matches('[data-category-create-form]')) {
        event.preventDefault();
        await handleCreateSubmit(target);
        return;
      }
      if (target.matches('[data-category-editor]')) {
        event.preventDefault();
        await handleEditorSubmit(target);
        return;
      }
      if (target.matches('[data-goal-form]')) {
        event.preventDefault();
        await handleGoalSubmit(target);
        return;
      }
    });

    // Click delegation: edit / cancel / delete / cleanup actions / theme
    root.addEventListener('click', async event => {

      const editBtn = event.target.closest('[data-category-edit]');
      if (editBtn) {
        const key = editBtn.dataset.categoryEdit;
        const editor = root.querySelector(`[data-category-editor="${CSS.escape(key)}"]`);
        const shouldOpen = !editor || editor.hidden;
        toggleEditor(root, key, shouldOpen);
        if (shouldOpen) editor?.querySelector('input[name="label"]')?.focus();
        return;
      }
      const cancelBtn = event.target.closest('[data-category-cancel]');
      if (cancelBtn) {
        toggleEditor(root, cancelBtn.dataset.categoryCancel, false);
        return;
      }
      const deleteBtn = event.target.closest('[data-category-delete]');
      if (deleteBtn) {
        await handleDelete(deleteBtn);
        return;
      }
      const actionBtn = event.target.closest('[data-action]');
      if (actionBtn) {
        await handleDataAction(actionBtn);
        return;
      }
      const themeBtn = event.target.closest('[data-theme-option]');
      if (themeBtn) {
        applyTheme(themeBtn.dataset.themeOption);
        return;
      }
      const guideBtn = event.target.closest('[data-settings-open-guide]');
      if (guideBtn) {
        window.Guide?.open?.(guideBtn);
        return;
      }
    });
  }

  function toggleEditor(root, key, open) {
    $all('[data-category-editor]', root).forEach(editor => {
      const isOpen = editor.dataset.categoryEditor === key && open;
      editor.hidden = !isOpen;
      editor.closest('[data-category-card]')?.classList.toggle('is-editing', isOpen);
    });
    $all('[data-category-edit]', root).forEach(button => {
      const isOpen = button.dataset.categoryEdit === key && open;
      button.setAttribute('aria-expanded', String(isOpen));
      button.textContent = isOpen ? 'Close' : 'Edit';
    });
  }

  async function handleCreateSubmit(form) {
    const nameInput = form.querySelector('[data-category-name-input]');
    const colorInput = form.querySelector('input[name="color"]');
    const submitBtn = form.querySelector('[data-category-submit]');
    const label = (nameInput?.value || '').trim();
    const color = colorInput?.value || DEFAULT_NEW_COLOR;
    if (!label) {
      window.toast('Add a category name first');
      nameInput?.focus();
      return;
    }
    submitBtn.disabled = true;
    try {
      const result = await window.postJson('/api/category-options', { label, color });
      window.toast(`Created ${result.category.label}`);
      if (nameInput) nameInput.value = '';
      if (colorInput) {
        colorInput.value = DEFAULT_NEW_COLOR;
        // re-sync color preview
        colorInput.dispatchEvent(new Event('input', { bubbles: true }));
      }
      await window.load();
    } catch (error) {
      window.toast(error.message || 'Failed to create category');
      submitBtn.disabled = false;
    }
    // Note: re-enable handled by next render() based on fresh data.
  }

  async function handleEditorSubmit(editor) {
    const key = editor.dataset.categoryEditor;
    const submitBtn = editor.querySelector('button[type="submit"]');
    const label = editor.querySelector('input[name="label"]').value.trim();
    const color = editor.querySelector('input[name="color"]').value;
    if (!label) {
      window.toast('Category name cannot be empty');
      return;
    }
    submitBtn.disabled = true;
    try {
      const result = await window.postJson('/api/category-options/update', { key, label, color });
      window.toast(`Updated ${result.category.label}`);
      await window.load();
    } catch (error) {
      window.toast(error.message || 'Failed to update category');
      submitBtn.disabled = false;
    }
  }

  async function handleDelete(button) {
    const key = button.dataset.categoryDelete;
    const label = button.dataset.categoryLabel || 'this category';
    const assignments = Number(button.dataset.categoryAssignments || '0');
    const ok = await window.confirmDialog({
      title: 'Delete custom <em>category</em>?',
      body: assignments > 0
        ? `Deletes <code>${label}</code> and clears it from ${assignments} assigned project${assignments === 1 ? '' : 's'}.`
        : `Deletes <code>${label}</code> from your category library.`,
      confirmLabel: 'Delete category',
    });
    if (!ok) return;
    button.disabled = true;
    try {
      const result = await window.postJson('/api/category-options/delete', { key });
      window.toast(
        result.cleared_assignments > 0
          ? `Deleted ${result.category.label} and cleared ${result.cleared_assignments} project${result.cleared_assignments === 1 ? '' : 's'}`
          : `Deleted ${result.category.label}`
      );
      await window.load();
    } catch (error) {
      window.toast(error.message || 'Failed to delete category');
      button.disabled = false;
    }
  }


  function formatWeekRange(startIso, endIso) {
    if (!startIso || !endIso) return 'this week';
    const start = new Date(startIso + 'T00:00:00');
    const end = new Date(endIso + 'T00:00:00');
    const opts = { month: 'short', day: 'numeric' };
    return `${start.toLocaleDateString(undefined, opts)} – ${end.toLocaleDateString(undefined, opts)}`;
  }

  async function refreshGoal(kind) {
    const root = $('[data-settings-root]');
    if (!root) return;
    const input = $(`[data-${kind}-input]`, root);
    const progress = $(`[data-${kind}-progress]`, root);
    try {
      const res = await fetch(`/api/${kind}-target${kind === 'daily' ? `?date=${todayIso()}` : ''}`);
      const data = await res.json();
      if (!res.ok || data.error) throw new Error(data.error || 'Could not load goals');
      if (input && document.activeElement !== input && !input.dataset.dirty) {
        input.value = data.goal_hours || '';
      }
      if (progress) progress.textContent = `${fmtHours(data.progress_seconds)} recorded`;
    } catch (error) {
      setFeedback($(`[data-${kind}-feedback]`, root), error.message, 'error');
    }
  }
  function refreshDaily() { return refreshGoal('daily'); }
  function refreshWeekly() { return refreshGoal('weekly'); }
  async function refreshGoals() {
    await Promise.all([refreshDaily(), refreshWeekly()]);
    updateGoalsMeta();
  }

  function updateGoalsMeta() {
    const root = $('[data-settings-root]');
    const meta = $('[data-goals-meta]', root);
    if (!meta) return;
    const dailyInput = $('[data-daily-input]', root);
    const weeklyInput = $('[data-weekly-input]', root);
    const hasDaily = dailyInput?.value && Number(dailyInput.value) > 0;
    const hasWeekly = weeklyInput?.value && Number(weeklyInput.value) > 0;
    if (hasDaily && hasWeekly) meta.textContent = 'daily & weekly set';
    else if (hasDaily) meta.textContent = 'daily set';
    else if (hasWeekly) meta.textContent = 'weekly set';
    else meta.textContent = 'no targets set';
  }

  async function handleGoalSubmit(form) {
    const kind = form.dataset.goalForm;
    if (kind === 'daily') return handleDailySubmit(form);
    if (kind === 'weekly') return handleWeeklySubmit(form);
  }

  async function handleDailySubmit(form) {
    const input = form.querySelector('[data-daily-input]');
    const feedback = form.querySelector('[data-daily-feedback]');
    const submit = form.querySelector('button[type="submit"]');
    const value = Number(input.value);
    if (!Number.isFinite(value) || value <= 0 || value > 100) {
      setFeedback(feedback, 'Enter a number between 0.1 and 100.', 'error');
      input.focus();
      return;
    }
    submit.disabled = true;
    setFeedback(feedback, '');
    try {
      const result = await window.postJson('/api/daily-target', {
        date: todayIso(),
        goal_hours: value,
      });
      setFeedback(feedback, `Saved · ${fmtHours(result.progress_seconds)} of ${result.goal_hours}h today`, 'success');
      delete input.dataset.dirty;
      await refreshDaily();
      updateGoalsMeta();
      window.load?.();
    } catch (error) {
      setFeedback(feedback, error.message || 'Failed to save daily target', 'error');
    } finally {
      submit.disabled = false;
    }
  }

  async function handleWeeklySubmit(form) {
    const input = form.querySelector('[data-weekly-input]');
    const feedback = form.querySelector('[data-weekly-feedback]');
    const submit = form.querySelector('button[type="submit"]');
    const value = Number(input.value);
    if (!Number.isFinite(value) || value <= 0 || value > 168) {
      setFeedback(feedback, 'Enter a number between 0.5 and 168.', 'error');
      input.focus();
      return;
    }
    submit.disabled = true;
    setFeedback(feedback, '');
    try {
      const normalized = Math.round(value * 10) / 10;
      await window.postJson('/api/weekly-target', { goal_hours: normalized });
      setFeedback(feedback, `Saved · target is ${normalized}h per week`, 'success');
      delete input.dataset.dirty;
      await refreshWeekly();
      updateGoalsMeta();
      window.load?.();
    } catch (error) {
      setFeedback(feedback, error.message || 'Failed to save weekly target', 'error');
    } finally {
      submit.disabled = false;
    }
  }

  // ── data management ────────────────────────────────────────────────
  const ACTIONS = {
    'clear-recent': {
      title: 'Clear <em>all logs?</em>',
      body: 'Permanently deletes closed sessions from your history. If Ableton is recording right now, the live session is preserved. This cannot be undone.',
      confirmLabel: 'Clear logs',
      endpoint: '/api/clear-recent',
      success: r => `Cleared ${r.deleted} closed session${r.deleted === 1 ? '' : 's'}`,
      empty: 'No sessions to clear',
      failure: 'Failed to clear logs',
    },
    'clear-unsaved': {
      title: 'Remove <em>unsaved</em> projects?',
      body: 'Deletes closed sessions logged against <code>Untitled</code> or <code>Untitled Project</code>.',
      confirmLabel: 'Remove drafts',
      endpoint: '/api/clear-unsaved',
      success: r => `Removed ${r.deleted} unsaved session${r.deleted === 1 ? '' : 's'}`,
      empty: 'No unsaved sessions found',
      failure: 'Failed to remove drafts',
    },
    'clear-phantoms': {
      title: 'Remove phantom <em>sessions</em>?',
      body: 'Deletes closed rows that were captured from export dialogs or plugin windows instead of real Live sets.',
      confirmLabel: 'Clean phantoms',
      endpoint: '/api/clear-phantoms',
      success: r => `Removed ${r.deleted} phantom session${r.deleted === 1 ? '' : 's'}`,
      empty: 'No phantom sessions found',
      failure: 'Failed to clean phantom sessions',
    },
    'clear-notes': {
      title: 'Clear <em>notes & to-dos?</em>',
      body: 'Permanently deletes written notes and to-dos from your history without deleting tracking sessions. This cannot be undone.',
      confirmLabel: 'Clear notes',
      endpoint: '/api/clear-notes',
      success: r => `Cleared notes from ${r.updated} session${r.updated === 1 ? '' : 's'}`,
      empty: 'No notes or to-dos to clear',
      failure: 'Failed to clear notes',
    },
    'consolidate-sessions': {
      title: 'Consolidate <em>sessions?</em>',
      body: 'Merges same-day fragments of the same project when separated by idle breaks (≤ 90 min) or brief visits to other projects.\n\nVibe-check interruptions must be ≤ 15 min each (≤ 20 min total), and you must return to the project within 30 min.\n\nNotes, to-dos, and total active time are preserved. Active sessions are never touched.',
      confirmLabel: 'Consolidate',
      endpoint: '/api/consolidate-sessions',
      success: r => `Merged ${r.merged} fragment${r.merged === 1 ? '' : 's'} into ${r.deleted ? r.deleted : 0} row${r.deleted === 1 ? '' : 's'} removed`,
      empty: 'No fragments to consolidate',
      failure: 'Failed to consolidate sessions',
    },
  };

  async function handleDataAction(button) {
    const key = button.dataset.action;
    const spec = ACTIONS[key];
    if (!spec) return;
    const ok = await window.confirmDialog({
      title: spec.title,
      body: spec.body,
      confirmLabel: spec.confirmLabel,
    });
    if (!ok) return;
    button.disabled = true;
    try {
      const r = await window.postAction(spec.endpoint);
      window.toast(r && r.deleted === 0 ? spec.empty : spec.success(r));
      await window.load();
    } catch (e) {
      window.toast(spec.failure);
    } finally {
      button.disabled = false;
    }
  }


  // ── appearance ─────────────────────────────────────────────────────
  function currentThemeChoice() {
    const stored = localStorage.getItem(window.THEME_STORAGE_KEY);
    if (stored === 'light' || stored === 'system') return stored;
    return 'dark';
  }

  function syncThemePicker() {
    const root = $('[data-settings-root]');
    if (!root) return;
    const choice = currentThemeChoice();
    $all('[data-theme-option]', root).forEach(btn => {
      const isActive = btn.dataset.themeOption === choice;
      btn.classList.toggle('is-active', isActive);
      btn.setAttribute('aria-checked', String(isActive));
    });
    const meta = $('[data-theme-meta]', root);
    if (meta) meta.textContent = choice;
  }

  function applyTheme(choice) {
    if (choice === 'light' || choice === 'dark' || choice === 'system') {
      localStorage.setItem(window.THEME_STORAGE_KEY, choice);
    } else {
      localStorage.setItem(window.THEME_STORAGE_KEY, 'dark');
    }
    if (typeof window.applyStoredTheme === 'function') window.applyStoredTheme();
    syncThemePicker();
  }

  function currentUiScale() {
    try {
      const stored = localStorage.getItem(window.UI_SCALE_STORAGE_KEY);
      return typeof window.applyUiScale === 'function'
        ? window.applyUiScale(stored || 100)
        : Number(stored || 100);
    } catch (_) {
      return 100;
    }
  }

  function syncScaleControl(value) {
    const root = $('[data-settings-root]');
    if (!root) return;
    const scale = Math.round(Number(value || currentUiScale()));
    const input = $('[data-ui-scale-input]', root);
    const output = $('[data-ui-scale-output]', root);
    if (input) {
      input.value = String(scale);
      const ratio = (Number(input.value) - input.min) / (input.max - input.min);
      input.style.setProperty('--scale-fill', (100 * ratio) + '%');
    }
    if (output) output.textContent = `${scale}%`;
  }

  async function loadUiScale(appSettingsPromise) {
    let scale = currentUiScale();
    try {
      const data = await (appSettingsPromise || fetch('/api/app-settings').then(r => r.json()));
      if (data && data.ui_scale != null && typeof window.applyUiScale === 'function') {
        scale = window.applyUiScale(data.ui_scale);
      }
    } catch (_) {}
    syncScaleControl(scale);
  }

  function bindScaleControl(root) {
    const input = $('[data-ui-scale-input]', root);
    if (!input) return;
    let saveTimer = null;
    input.addEventListener('input', () => {
      const scale = typeof window.applyUiScale === 'function'
        ? window.applyUiScale(input.value)
        : Number(input.value);
      syncScaleControl(scale);
      window.clearTimeout(saveTimer);
      saveTimer = window.setTimeout(async () => {
        try {
          await window.postJson('/api/app-settings', {
            key: 'ui_scale',
            value: String(scale),
          });
        } catch (_) {
          window.toast('Failed to save scale');
        }
      }, 220);
    });
  }

  // Folder edits are a draft until Save; dashboard polling never replaces them.
  function bindProjectFolders(root, appSettingsPromise) {
    const form = $('[data-project-folders-form]', root);
    const list = $('[data-project-folders-list]', root);
    const feedback = $('[data-project-folders-feedback]', root);
    const pathInput = $('[data-project-folder-path]', root);
    const labelInput = $('[data-project-folder-label]', root);
    const add = $('[data-project-folder-add]', root);
    const save = $('[data-project-folders-save]', root);
    let folders = [];
    let ready = false;
    let busy = false;
    let dirty = false;
    function changed() {
      dirty = true;
      save.disabled = !ready || busy;
      setFeedback(feedback, 'Unsaved folder changes.');
    }
    function render() {
      list.replaceChildren();
      if (!folders.length) {
        const empty = document.createElement('p');
        empty.className = 'settings-copy';
        empty.textContent = 'No pinned folders yet. Add a folder path below.';
        list.append(empty);
      }
      folders.forEach((folder, index) => {
        const row = document.createElement('div');
        row.className = 'action-row project-folder-row';
        const field = document.createElement('label');
        field.className = 'field';
        field.style.minWidth = '0';
        const caption = document.createElement('span');
        caption.className = 'field-label';
        caption.textContent = 'Menu label';
        const input = document.createElement('input');
        input.className = 'text-input';
        input.maxLength = 80;
        input.value = folder.label;
        input.disabled = busy;
        input.addEventListener('input', () => { folder.label = input.value; changed(); });
        const path = document.createElement('span');
        path.className = 'field-note';
        path.style.overflowWrap = 'anywhere';
        path.textContent = folder.path;
        field.append(caption, input, path);
        row.append(field);
        const actions = document.createElement('div');
        actions.className = 'project-folder-actions';
        [['Up', -1], ['Down', 1], ['Remove', 0]].forEach(([text, offset]) => {
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'btn subtle small';
          button.textContent = text;
          button.setAttribute('aria-label', `${text} folder ${folder.label || index + 1}`);
          button.disabled = busy || (offset !== 0 && (index + offset < 0 || index + offset >= folders.length));
          button.addEventListener('click', () => {
            const next = offset ? index + offset : Math.min(index, folders.length - 2);
            if (offset) [folders[index], folders[next]] = [folders[next], folders[index]];
            else folders.splice(index, 1);
            changed();
            render();
            list.querySelectorAll('input')[Math.max(next, 0)]?.focus();
          });
          actions.append(button);
        });
        row.append(actions);
        list.append(row);
      });
      add.disabled = !ready || busy || folders.length >= 20;
      save.disabled = !ready || busy || !dirty;
    }
    function addDraft() {
      const path = pathInput.value.trim();
      if (!path) {
        setFeedback(feedback, 'Enter a folder path first.', 'error');
        pathInput.focus();
        return false;
      }
      if (folders.length >= 20) {
        setFeedback(feedback, 'Choose up to 20 folders.', 'error');
        return false;
      }
      folders.push({path, label: labelInput.value.trim()});
      pathInput.value = '';
      labelInput.value = '';
      changed();
      render();
      return true;
    }
    add.addEventListener('click', addDraft);
    pathInput.addEventListener('input', changed);
    labelInput.addEventListener('input', changed);
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (!ready || busy) return;
      if (pathInput.value.trim() && !addDraft()) return;
      busy = true;
      pathInput.disabled = labelInput.disabled = true;
      render();
      setFeedback(feedback, 'Saving folders…');
      try {
        await window.postJson('/api/app-settings', {key: 'pinned_project_folders', value: JSON.stringify(folders)});
        dirty = false;
        setFeedback(feedback, 'Folders saved. The menu updates within 30 seconds.');
      } catch (error) {
        setFeedback(feedback, error.message || 'Could not save folders. Try again.', 'error');
      } finally {
        busy = false;
        pathInput.disabled = labelInput.disabled = false;
        render();
      }
    });
    (appSettingsPromise || fetch('/api/app-settings').then(async response => {
      if (!response.ok) throw new Error('Could not load pinned folders. Reopen Settings to try again.');
      return response.json();
    })).then(data => {
      let parsed;
      try {
        parsed = JSON.parse((data && data.pinned_project_folders) || '[]');
        if (!Array.isArray(parsed) || parsed.some(folder => !folder || typeof folder.path !== 'string' || typeof folder.label !== 'string')) throw new Error();
      } catch (_) {
        parsed = [];
        dirty = true;
        setFeedback(feedback, 'Saved folder settings are invalid. Add folders and save to replace them.', 'error');
      }
      folders = parsed;
      ready = true;
      render();
    }).catch(() => {
      setFeedback(feedback, 'Could not load pinned folders. Reopen Settings to try again.', 'error');
    });
  }

  // Template choices are a draft until Save; missing selected files stay listed so they can be cleared.
  function bindProjectTemplates(root, appSettingsPromise) {
    const form = $('[data-project-templates-form]', root);
    const list = $('[data-project-templates-list]', root);
    const feedback = $('[data-project-templates-feedback]', root);
    const save = $('[data-project-templates-save]', root);
    if (!form) return;
    let selected = new Set();
    let available = [];
    let busy = false;
    function render() {
      list.replaceChildren();
      const names = [...new Set([...available, ...selected])].sort((a, b) => a.localeCompare(b, undefined, {sensitivity: 'base'}));
      if (!names.length) {
        const empty = document.createElement('p');
        empty.className = 'settings-copy';
        empty.textContent = 'No templates found. Save a Live set as a template in Live, then reopen Settings.';
        list.append(empty);
      }
      names.forEach(name => {
        const row = document.createElement('label');
        row.className = 'action-row short-session-toggle';
        const box = document.createElement('input');
        box.type = 'checkbox';
        box.checked = selected.has(name);
        box.disabled = busy;
        box.addEventListener('change', () => {
          box.checked ? selected.add(name) : selected.delete(name);
          save.disabled = busy;
          setFeedback(feedback, 'Unsaved template changes.');
        });
        const text = document.createElement('span');
        text.textContent = name.replace(/\.als$/i, '') + (available.includes(name) ? '' : ' (missing)');
        row.append(box, text);
        list.append(row);
      });
    }
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (busy) return;
      busy = save.disabled = true;
      render();
      setFeedback(feedback, 'Saving templates…');
      try {
        const ordered = [...selected].sort((a, b) => a.localeCompare(b, undefined, {sensitivity: 'base'}));
        await window.postJson('/api/app-settings', {key: 'project_templates', value: JSON.stringify(ordered)});
        setFeedback(feedback, 'Templates saved. The menu updates within 30 seconds.');
      } catch (error) {
        save.disabled = false;
        setFeedback(feedback, error.message || 'Could not save templates. Try again.', 'error');
      } finally {
        busy = false;
        render();
      }
    });
    const settingsFetch = appSettingsPromise || fetch('/api/app-settings').then(async r => {
      if (!r.ok) throw new Error('Could not load templates. Reopen Settings to try again.');
      return r.json();
    });
    Promise.all([
      fetch('/api/project-templates').then(async r => {
        if (!r.ok) throw new Error('Could not load templates. Reopen Settings to try again.');
        return r.json();
      }),
      settingsFetch,
    ]).then(([templatesData, settingsData]) => {
      available = templatesData.available || [];
      try {
        const parsed = JSON.parse((settingsData && settingsData.project_templates) || '[]');
        if (!Array.isArray(parsed) || parsed.some(name => typeof name !== 'string')) throw new Error();
        selected = new Set(parsed);
      } catch (_) {
        save.disabled = false;
        setFeedback(feedback, 'Saved template settings are invalid. Choose templates and save to replace them.', 'error');
      }
      render();
    }).catch(() => setFeedback(feedback, 'Could not load templates. Reopen Settings to try again.', 'error'));
  }

  let currentNewLiveSetsMode = 'tray';
  let currentMenubarTimeFormat = 'plain';
  let radioSettingsBusy = { new_live_sets_mode: false, menubar_time_format: false };

  function syncRadioSettingUI(root, { groupSelector, optionAttr, value, metaSelector, metaLabels }) {
    if (!root) return;
    const group = $(groupSelector, root);
    if (!group) return;
    $all(`[${optionAttr}]`, group).forEach(btn => {
      const val = btn.getAttribute(optionAttr);
      const active = val === value;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-checked', String(active));
    });
    const meta = $(metaSelector, root);
    if (meta) meta.textContent = (metaLabels && metaLabels[value]) || value;
  }

  function bindRadioSetting(root, config) {
    const group = $(config.groupSelector, root);
    if (!group) return;
    const feedback = $(config.feedbackSelector, root);
    let feedbackTimer = null;

    const selectOption = async value => {
      if (!config.validValues.includes(value) || radioSettingsBusy[config.settingKey]) return;
      const prev = config.getValue();
      if (prev === value) return;
      radioSettingsBusy[config.settingKey] = true;
      config.setValue(value);
      syncRadioSettingUI(root, { ...config, value });
      window.clearTimeout(feedbackTimer);
      setFeedback(feedback, '');
      try {
        await window.postJson('/api/app-settings', { key: config.settingKey, value });
        setFeedback(feedback, 'Saved', 'success');
        feedbackTimer = window.setTimeout(() => setFeedback(feedback, ''), 2000);
        config.onSaved?.(value);
      } catch (error) {
        config.setValue(prev);
        syncRadioSettingUI(root, { ...config, value: prev });
        setFeedback(feedback, error.message || 'Could not save setting.', 'error');
        feedbackTimer = window.setTimeout(() => setFeedback(feedback, ''), 3000);
      } finally {
        radioSettingsBusy[config.settingKey] = false;
      }
    };

    const options = $all(`[${config.optionAttr}]`, group);
    options.forEach((btn, idx) => {
      btn.addEventListener('click', () => {
        selectOption(btn.getAttribute(config.optionAttr));
      });
      btn.addEventListener('keydown', event => {
        if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
        event.preventDefault();
        const delta = (event.key === 'ArrowRight' || event.key === 'ArrowDown') ? 1 : -1;
        const next = options[(idx + delta + options.length) % options.length];
        next?.focus();
        if (next) selectOption(next.getAttribute(config.optionAttr));
      });
    });
  }

  const NEW_LIVE_SETS_CONFIG = {
    groupSelector: '[data-new-live-sets-mode]',
    optionAttr: 'data-new-live-sets-option',
    settingKey: 'new_live_sets_mode',
    defaultValue: 'tray',
    validValues: ['tray', 'auto'],
    metaSelector: '[data-new-live-sets-meta]',
    metaLabels: { tray: 'ask me', auto: 'automatic' },
    feedbackSelector: '[data-new-live-sets-feedback]',
    getValue: () => currentNewLiveSetsMode,
    setValue: v => { currentNewLiveSetsMode = v; },
    onSaved: v => {
      window.toast?.(v === 'auto' ? 'New Live sets will be added to Idea automatically' : 'New Live sets will appear in the tray');
      window.Board?.refresh?.();
    },
  };

  const MENUBAR_TIME_CONFIG = {
    groupSelector: '[data-menubar-time-format]',
    optionAttr: 'data-menubar-time-option',
    settingKey: 'menubar_time_format',
    defaultValue: 'plain',
    validValues: ['plain', 'quarter'],
    metaSelector: '[data-menubar-time-meta]',
    metaLabels: { plain: 'plain', quarter: 'quarter hours' },
    feedbackSelector: '[data-menubar-time-feedback]',
    getValue: () => currentMenubarTimeFormat,
    setValue: v => { currentMenubarTimeFormat = v; },
    onSaved: v => {
      window.toast?.(v === 'quarter' ? 'Menu bar time set to quarter hours' : 'Menu bar time set to plain time');
    },
  };

  async function hydrateAppSettingsRadios(appSettingsPromise) {
    const root = $('[data-settings-root]');
    if (!root) return;
    try {
      const data = await (appSettingsPromise || fetch('/api/app-settings', { cache: 'no-store' }).then(r => r.json()));
      if (!radioSettingsBusy.new_live_sets_mode) {
        const mode = (data && NEW_LIVE_SETS_CONFIG.validValues.includes(data.new_live_sets_mode))
          ? data.new_live_sets_mode
          : NEW_LIVE_SETS_CONFIG.defaultValue;
        currentNewLiveSetsMode = mode;
        syncRadioSettingUI(root, { ...NEW_LIVE_SETS_CONFIG, value: mode });
      }
      if (!radioSettingsBusy.menubar_time_format) {
        const fmtVal = (data && MENUBAR_TIME_CONFIG.validValues.includes(data.menubar_time_format))
          ? data.menubar_time_format
          : MENUBAR_TIME_CONFIG.defaultValue;
        currentMenubarTimeFormat = fmtVal;
        syncRadioSettingUI(root, { ...MENUBAR_TIME_CONFIG, value: fmtVal });
      }
    } catch (_) {
      syncRadioSettingUI(root, { ...NEW_LIVE_SETS_CONFIG, value: currentNewLiveSetsMode });
      syncRadioSettingUI(root, { ...MENUBAR_TIME_CONFIG, value: currentMenubarTimeFormat });
    }
  }

  // ── lifecycle ──────────────────────────────────────────────────────

  function bindTabNavigation(root) {
    const tabs = $all('.settings-nav-tab', root);
    const panes = $all('.settings-pane', root);
    const activateTab = tab => {
      const target = tab.dataset.tabTarget;
      tabs.forEach(t => {
        const active = t === tab;
        t.classList.toggle('is-active', active);
        t.setAttribute('aria-selected', String(active));
        t.tabIndex = active ? 0 : -1;
      });
      panes.forEach(p => p.classList.toggle('is-active', p.dataset.tabPane === target));
    };
    tabs.forEach((tab, index) => {
      tab.addEventListener('click', () => activateTab(tab));
      tab.addEventListener('keydown', event => {
        let nextIndex;
        if (event.key === 'ArrowDown' || event.key === 'ArrowRight') nextIndex = (index + 1) % tabs.length;
        else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') nextIndex = (index - 1 + tabs.length) % tabs.length;
        else if (event.key === 'Home') nextIndex = 0;
        else if (event.key === 'End') nextIndex = tabs.length - 1;
        else return;
        event.preventDefault();
        const next = tabs[nextIndex];
        activateTab(next);
        next?.focus();
      });
    });
  }

  function init() {
    if (inited) return;
    const root = $('[data-settings-root]');
    if (!root) return;
    inited = true;
    mountedAt = Date.now();
    root.querySelectorAll('[data-daily-input], [data-weekly-input]').forEach(input => {
      input.addEventListener('input', () => { input.dataset.dirty = 'true'; });
    });
    const appSettingsPromise = fetch('/api/app-settings').then(async res => {
      if (!res.ok) throw new Error('Could not load settings.');
      return res.json();
    });
    bindTabNavigation(root);
    bindProjectFolders(root, appSettingsPromise);
    bindProjectTemplates(root, appSettingsPromise);
    bindCategoryDelegation(root);
    bindScaleControl(root);
    syncThemePicker();
    if (!themeObserver && typeof MutationObserver === 'function') {
      themeObserver = new MutationObserver(() => syncThemePicker());
      themeObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['data-theme'],
      });
    }
    loadUiScale(appSettingsPromise);
    refreshGoals();
    loadWeekStartDay(appSettingsPromise);
    loadCondenseGap(appSettingsPromise);
    bindCondenseGap(root);
    bindRadioSetting(root, NEW_LIVE_SETS_CONFIG);
    bindRadioSetting(root, MENUBAR_TIME_CONFIG);
    hydrateAppSettingsRadios(appSettingsPromise);
  }

  function render(data) {
    if (data) lastData = data;
    const root = $('[data-settings-root]');
    if (!root) return;
    if (!inited) init();
    else hydrateAppSettingsRadios();
    if (lastData && !root.querySelector('.category-editor:not([hidden])') && !document.activeElement?.closest('[data-category-create-form]')) {
      renderCategories(lastData);
    }
    syncThemePicker();
    // Don't refetch goals on every dashboard data change — they update when the user
    // saves a target or when settings is first opened. We do refresh meta in case the
    // dashboard updated daily progress.
    refreshDaily();
    refreshWeekly().then(updateGoalsMeta);
  }

  window.Settings = { init, render, refreshGoals };
})();
