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
  const QUARTER_GLYPHS = { 0: '', 1: '¼', 2: '½', 3: '¾' };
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
  let weekStartBusy = false;
  let currentCondenseGap = 15;
  let currentNewLiveSetsMode = 'tray';
  let currentMenubarTimeFormat = 'plain';
  let radioSettingsBusy = { new_live_sets_mode: false, menubar_time_format: false };

  const savedGoalValues = { daily: '', weekly: '' };
  let dailyProgressSeconds = 0;

  let inited = false;
  let lastData = null;
  let themeObserver = null;
  let themeFeedbackTimer = null;

  // ── helpers ─────────────────────────────────────────────────────────
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $all(sel, root) { return Array.from((root || document).querySelectorAll(sel)); }

  function fmtHours(seconds) {
    const h = (seconds || 0) / 3600;
    if (h >= 10) return `${h.toFixed(0)}h`;
    return `${h.toFixed(1)}h`;
  }

  function fmtPlainMenubar(seconds) {
    const s = Math.max(0, Math.floor(seconds || 0));
    if (s < 60) return '0m';
    const totalMins = Math.floor(s / 60);
    const h = Math.floor(totalMins / 60);
    const m = totalMins % 60;
    if (h && m) return `${h}h ${m}m`;
    if (h) return `${h}h`;
    return `${m}m`;
  }

  function fmtQuarterMenubar(seconds) {
    // Match the Mac menu's rounding to the nearest even quarter at exact ties.
    const units = Math.max(0, seconds || 0) / 900;
    const quarters = units % 2 === 0.5 ? Math.floor(units) : Math.round(units);
    if (quarters === 0) return '';
    const whole = Math.floor(quarters / 4);
    const frac = quarters % 4;
    if (whole && frac) return `${whole}${QUARTER_GLYPHS[frac]}`;
    if (whole) return String(whole);
    return QUARTER_GLYPHS[frac];
  }

  function fmtGoalTime(seconds, goalHours, style) {
    const prefix = style === 'quarter'
      ? (fmtQuarterMenubar(seconds) || '0m')
      : fmtPlainMenubar(seconds);
    if (Number.isFinite(goalHours) && goalHours > 0) {
      const rounded = Math.round(goalHours * 10) / 10;
      const g = Number.isInteger(rounded) ? `${rounded}h` : `${rounded}h`;
      return `${prefix}/${g}`;
    }
    return prefix;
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

  function setFeedback(el, message, kind /* 'success' | 'error' | 'info' */) {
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

  function computeWeekRangeDates(pythonWeekday) {
    const today = new Date();
    today.setHours(12, 0, 0, 0);
    const jsStartDay = (Number(pythonWeekday) + 1) % 7; // Python 0=Mon -> JS 1=Mon, 6=Sun -> JS 0=Sun
    const offset = (today.getDay() - jsStartDay + 7) % 7;
    const start = new Date(today);
    start.setDate(today.getDate() - offset);
    const end = new Date(start);
    end.setDate(start.getDate() + 6);
    const opts = { weekday: 'short', month: 'short', day: 'numeric' };
    return `${start.toLocaleDateString(undefined, opts)} – ${end.toLocaleDateString(undefined, opts)}`;
  }

  function formatGapExample(minutes) {
    const val = Math.max(5, Number(minutes) || 15);
    const breakMins = val === 5 ? 4 : Math.max(5, Math.floor((val * 2) / 3));
    const resumeTotal = 14 * 60 + breakMins; // 2:00 PM + breakMins
    const h24 = Math.floor(resumeTotal / 60);
    const m = resumeTotal % 60;
    const h12 = h24 > 12 ? h24 - 12 : h24;
    const resumeTime = `${h12}:${String(m).padStart(2, '0')} PM`;
    return `Example: Sessions ending at 2:00 PM and resuming at ${resumeTime} (${breakMins} min break, within ${val} min) appear as one entry. Recorded time is unchanged.`;
  }

  function syncLiveCategoryPill(container, pillSel, labelSel, nameInput, fallbackName) {
    const pill = $(pillSel, container);
    const labelEl = $(labelSel, container);
    if (!pill || !labelEl) return;
    const update = () => {
      const colorInput = $('input[name="color"]', container);
      const color = (colorInput && window.normalizeHexColor?.(colorInput.value)) || DEFAULT_NEW_COLOR;
      const text = (nameInput?.value || '').trim() || fallbackName;
      pill.style.setProperty('--category-color', color);
      labelEl.textContent = text;
    };
    nameInput?.addEventListener('input', update);
    const colorValueEl = $('[data-color-value]', container);
    if (colorValueEl && typeof MutationObserver === 'function') {
      const obs = new MutationObserver(update);
      obs.observe(colorValueEl, { childList: true, characterData: true, subtree: true });
    }
    container.addEventListener('click', event => {
      if (event.target.closest('[data-color-preset], .color-picker-button')) {
        window.requestAnimationFrame(update);
      }
    });
    update();
    return update;
  }

  // ── categories ──────────────────────────────────────────────────────
  let updateCreateCategoryPreview = null;

  function syncCreateCategoryDirty(root) {
    const form = $('[data-category-create-form]', root);
    if (!form) return;
    const nameInput = $('[data-category-name-input]', form);
    const colorInput = $('input[name="color"]', form);
    const cancelBtn = $('[data-category-create-cancel]', form);
    const hasName = Boolean((nameInput?.value || '').trim());
    const colorChanged = Boolean(colorInput && colorInput.value.toUpperCase() !== DEFAULT_NEW_COLOR);
    if (cancelBtn) cancelBtn.hidden = !(hasName || colorChanged);
  }

  function renderCategories(data) {
    const root = $('[data-settings-root]');
    if (!root) return;

    const options = (data && data.category_options) || [];
    const limit = (data && data.custom_category_limit) || CUSTOM_CATEGORY_LIMIT_FALLBACK;
    const count = (data && data.custom_category_count) || 0;
    const remaining = Math.max(limit - count, 0);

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
      if (createForm) {
        updateCreateCategoryPreview = syncLiveCategoryPill(
          createForm,
          '[data-category-create-preview]',
          '[data-category-create-preview-label]',
          nameInput,
          'Sound Design'
        );
        const colorValueEl = $('[data-color-value]', createForm);
        if (colorValueEl && typeof MutationObserver === 'function') {
          new MutationObserver(() => syncCreateCategoryDirty(root)).observe(colorValueEl, {
            childList: true,
            characterData: true,
            subtree: true,
          });
        }
      }
    } else if (colorMount) {
      const colorInput = colorMount.querySelector('input[name="color"]');
      if (colorInput) colorInput.disabled = remaining === 0;
      colorMount.querySelectorAll('[data-color-preset]').forEach(b => { b.disabled = remaining === 0; });
    }

    if (nameInput) nameInput.disabled = remaining === 0;
    if (submitBtn) submitBtn.disabled = remaining === 0;
    createForm?.classList.toggle('is-disabled', remaining === 0);
    syncCreateCategoryDirty(root);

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
      const usageText = assignments > 0
        ? `Used by ${assignments} project${assignments === 1 ? '' : 's'}`
        : 'Not used by any projects yet';
      return `
        <div class="category-library-card" data-category-card="${option.key}">
          <div class="category-library-head">
            <div class="category-library-title">
              <span class="category-library-swatch" style="--category-color:${option.color}"></span>
              <span class="category-library-name">${labelEsc}</span>
            </div>
          </div>
          <div class="category-library-meta">
            <span>${usageText}</span>
            <div class="category-library-actions">
              <button class="btn subtle small" type="button" aria-expanded="false" data-category-edit="${option.key}">Edit</button>
              <button class="btn danger small" type="button"
                      data-category-delete="${option.key}"
                      data-category-label="${labelEsc}"
                      data-category-assignments="${assignments}">Delete</button>
            </div>
          </div>
          <form class="category-editor" data-category-editor="${option.key}" hidden>
            <div class="category-editor-head">
              <span class="category-editor-title">Edit category</span>
              <span class="category-sample-pill" data-category-edit-preview style="--category-color:${option.color}">
                <span class="category-sample-swatch" aria-hidden="true"></span>
                <span data-category-edit-preview-label>${labelEsc}</span>
              </span>
            </div>
            <div class="field-grid">
              <label class="field">
                <span class="field-label">Category name</span>
                <input class="text-input" name="label" type="text" maxlength="32"
                       value="${labelEsc}" data-initial-label="${labelEsc}" required>
              </label>
              <label class="field">
                <span class="field-label">Color</span>
                ${window.renderColorField({ value: option.color, showPresets: false })}
              </label>
            </div>
            <div class="category-editor-actions">
              <button class="btn small" type="submit">Save changes</button>
              <button class="btn subtle small" type="button" data-category-cancel="${option.key}">Cancel</button>
            </div>
          </form>
        </div>
      `;
    }).join('');

    // Bind color fields & live previews inside editors
    $all('[data-category-editor]', grid).forEach(editor => {
      window.bindColorField(editor);
      const editNameInput = editor.querySelector('input[name="label"]');
      syncLiveCategoryPill(
        editor,
        '[data-category-edit-preview]',
        '[data-category-edit-preview-label]',
        editNameInput,
        editNameInput?.value || 'Category'
      );
      editor.addEventListener('keydown', event => {
        if (event.key !== 'Escape') return;
        const openPopover = editor.querySelector('.color-popover:not([hidden])');
        if (openPopover) return; // Let bindColorField close its own popover first.
        event.preventDefault();
        event.stopPropagation();
        const key = editor.dataset.categoryEditor;
        toggleEditor(root, key, false, { restoreFocus: true });
      });
    });
  }

  // ── week start ──────────────────────────────────────────────────────
  let weekFeedbackTimer = null;

  function renderWeekStartPicker() {
    const root = $('[data-settings-root]');
    const picker = $('[data-weekday-picker]', root);
    if (!picker) return;

    picker.innerHTML = WEEK_DAYS.map(day => {
      const active = currentWeekStartDay === String(day.jsDay);
      return `
        <button class="weekday-option${active ? ' is-active' : ''}"
                type="button" role="radio"
                tabindex="${active ? '0' : '-1'}"
                data-weekday-value="${day.jsDay}"
                aria-checked="${active}">
          <span class="weekday-option-abbrev">${day.abbrev}</span>
          <span class="weekday-option-day">${day.name}</span>
        </button>
      `;
    }).join('');

    const options = $all('[data-weekday-value]', picker);

    const selectWeekday = async value => {
      if (weekStartBusy || String(value) === currentWeekStartDay) return;
      const prev = currentWeekStartDay;
      const feedback = $('[data-week-refresh-feedback]', root);
      weekStartBusy = true;
      currentWeekStartDay = String(value);
      syncWeekStartPicker();
      syncWeekRefreshMeta();
      window.clearTimeout(weekFeedbackTimer);
      setFeedback(feedback, '');
      try {
        await window.postJson('/api/app-settings', {
          key: 'week_start_weekday',
          value: String(value),
        });
        const dayName = WEEK_DAYS.find(d => String(d.jsDay) === String(value))?.name || '';
        setFeedback(feedback, `Saved · Week starts ${dayName}`, 'success');
        weekFeedbackTimer = window.setTimeout(() => setFeedback(feedback, ''), 2400);
        window.toast?.(`Week starts on ${dayName}`);
        window.load?.();
      } catch (e) {
        currentWeekStartDay = prev;
        syncWeekStartPicker();
        syncWeekRefreshMeta();
        setFeedback(feedback, 'Could not save week start day. Try again.', 'error');
        weekFeedbackTimer = window.setTimeout(() => setFeedback(feedback, ''), 3200);
        window.toast?.('Failed to save week start day');
      } finally {
        weekStartBusy = false;
      }
    };

    options.forEach((btn, idx) => {
      btn.addEventListener('click', () => selectWeekday(btn.dataset.weekdayValue));
      btn.addEventListener('keydown', event => {
        let nextIndex;
        if (event.key === 'ArrowRight' || event.key === 'ArrowDown') nextIndex = (idx + 1) % options.length;
        else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') nextIndex = (idx - 1 + options.length) % options.length;
        else if (event.key === 'Home') nextIndex = 0;
        else if (event.key === 'End') nextIndex = options.length - 1;
        else return;
        event.preventDefault();
        const next = options[nextIndex];
        next?.focus();
        if (next) selectWeekday(next.dataset.weekdayValue);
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
      btn.tabIndex = active ? 0 : -1;
    });
  }

  function syncWeekRefreshMeta() {
    const root = $('[data-settings-root]');
    const meta = $('[data-week-refresh-meta]', root);
    const rangeEl = $('[data-week-refresh-range]', root);
    const day = WEEK_DAYS.find(d => String(d.jsDay) === currentWeekStartDay);
    if (meta) {
      meta.textContent = day ? `resets ${day.name}` : 'not set';
    }
    if (rangeEl) {
      rangeEl.textContent = day
        ? `Current week: ${computeWeekRangeDates(day.jsDay)}`
        : 'Current week: —';
    }
  }

  async function loadWeekStartDay(appSettingsPromise) {
    try {
      const data = await (appSettingsPromise || fetch('/api/app-settings').then(r => r.json()));
      currentWeekStartDay = (data && data.week_start_weekday != null) ? String(data.week_start_weekday) : '4';
    } catch (_) {
      currentWeekStartDay = '4';
    }
    renderWeekStartPicker();
    syncWeekRefreshMeta();
  }

  // ── history grouping (condense gap) ─────────────────────────────────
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
    const example = $('[data-gap-example]', root);
    const saveBtn = $('[data-gap-save]', root);
    const cancelBtn = $('[data-gap-cancel]', root);
    if (slider) {
      slider.value = currentCondenseGap;
      const ratio = (Number(slider.value) - Number(slider.min)) / (Number(slider.max) - Number(slider.min));
      slider.style.setProperty('--scale-fill', `${100 * ratio}%`);
    }
    if (display) display.textContent = `${currentCondenseGap} mins`;
    if (example) example.textContent = formatGapExample(currentCondenseGap);
    if (saveBtn) saveBtn.disabled = true;
    if (cancelBtn) cancelBtn.hidden = true;
  }

  function bindCondenseGap(root) {
    const slider = $('[data-gap-slider]', root);
    const display = $('[data-gap-value-display]', root);
    const example = $('[data-gap-example]', root);
    const saveBtn = $('[data-gap-save]', root);
    const cancelBtn = $('[data-gap-cancel]', root);
    const feedback = $('[data-gap-feedback]', root);
    if (!slider || !saveBtn) return;
    let feedbackTimer = null;

    const paintSlider = val => {
      const ratio = (val - Number(slider.min)) / (Number(slider.max) - Number(slider.min));
      slider.style.setProperty('--scale-fill', `${100 * ratio}%`);
      if (display) display.textContent = `${val} mins`;
      if (example) example.textContent = formatGapExample(val);
    };

    const revert = () => {
      window.clearTimeout(feedbackTimer);
      slider.value = String(currentCondenseGap);
      paintSlider(currentCondenseGap);
      saveBtn.disabled = true;
      if (cancelBtn) cancelBtn.hidden = true;
      setFeedback(feedback, '');
    };

    slider.addEventListener('input', () => {
      const val = parseInt(slider.value, 10);
      const isDirty = val !== currentCondenseGap;
      paintSlider(val);
      saveBtn.disabled = !isDirty;
      if (cancelBtn) cancelBtn.hidden = !isDirty;
      window.clearTimeout(feedbackTimer);
      setFeedback(feedback, isDirty ? 'Unsaved change.' : '', 'info');
    });

    slider.addEventListener('keydown', event => {
      if (event.key === 'Escape' && parseInt(slider.value, 10) !== currentCondenseGap) {
        event.preventDefault();
        revert();
      }
    });

    cancelBtn?.addEventListener('click', () => {
      revert();
      slider.focus();
    });

    saveBtn.addEventListener('click', async () => {
      saveBtn.disabled = true;
      if (cancelBtn) cancelBtn.disabled = true;
      window.clearTimeout(feedbackTimer);
      const val = parseInt(slider.value, 10);
      setFeedback(feedback, 'Saving…', 'info');
      try {
        await window.postJson('/api/app-settings', {
          key: 'session_condense_gap_minutes',
          value: val.toString(),
        });
        currentCondenseGap = val;
        if (cancelBtn) {
          cancelBtn.hidden = true;
          cancelBtn.disabled = false;
        }
        setFeedback(feedback, 'Saved', 'success');
        feedbackTimer = window.setTimeout(() => setFeedback(feedback, ''), 2200);
      } catch (e) {
        setFeedback(feedback, 'Could not save. Try again.', 'error');
        saveBtn.disabled = false;
        if (cancelBtn) cancelBtn.disabled = false;
        feedbackTimer = window.setTimeout(() => setFeedback(feedback, ''), 3200);
      }
    });
  }

  // ── delegation ──────────────────────────────────────────────────────
  function bindCategoryDelegation(root) {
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

    root.addEventListener('input', event => {
      if (event.target.matches('[data-category-name-input]')) {
        syncCreateCategoryDirty(root);
        setFeedback($('[data-category-create-feedback]', root), '');
      }
    });

    root.addEventListener('click', async event => {
      const createCancel = event.target.closest('[data-category-create-cancel]');
      if (createCancel) {
        resetCategoryCreateForm(root);
        $('[data-category-name-input]', root)?.focus();
        return;
      }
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
        toggleEditor(root, cancelBtn.dataset.categoryCancel, false, { restoreFocus: true });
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
        applyTheme(themeBtn.dataset.themeOption, { userInitiated: true });
        return;
      }
      const guideBtn = event.target.closest('[data-settings-open-guide]');
      if (guideBtn) {
        window.Guide?.open?.(guideBtn);
        return;
      }
    });
  }

  function resetCategoryCreateForm(root) {
    const form = $('[data-category-create-form]', root);
    if (!form) return;
    const nameInput = $('[data-category-name-input]', form);
    const defaultPreset = form.querySelector(`[data-color-preset="${DEFAULT_NEW_COLOR}"]`);
    if (nameInput) nameInput.value = '';
    if (defaultPreset) {
      defaultPreset.click();
    } else {
      const colorInput = $('input[name="color"]', form);
      if (colorInput) colorInput.value = DEFAULT_NEW_COLOR;
    }
    updateCreateCategoryPreview?.();
    syncCreateCategoryDirty(root);
    setFeedback($('[data-category-create-feedback]', root), '');
  }

  function toggleEditor(root, key, open, { restoreFocus = false } = {}) {
    $all('[data-category-editor]', root).forEach(editor => {
      const isOpen = editor.dataset.categoryEditor === key && open;
      editor.hidden = !isOpen;
      editor.closest('[data-category-card]')?.classList.toggle('is-editing', isOpen);
      if (!isOpen && editor.dataset.categoryEditor === key) {
        const input = editor.querySelector('input[name="label"]');
        if (input && input.dataset.initialLabel != null) {
          input.value = input.dataset.initialLabel;
          input.dispatchEvent(new Event('input', { bubbles: true }));
        }
      }
    });
    let targetEditBtn = null;
    $all('[data-category-edit]', root).forEach(button => {
      const isOpen = button.dataset.categoryEdit === key && open;
      button.setAttribute('aria-expanded', String(isOpen));
      button.textContent = isOpen ? 'Close' : 'Edit';
      if (button.dataset.categoryEdit === key) targetEditBtn = button;
    });
    if (!open && restoreFocus) targetEditBtn?.focus();
  }

  async function handleCreateSubmit(form) {
    const root = form.closest('[data-settings-root]');
    const nameInput = form.querySelector('[data-category-name-input]');
    const colorInput = form.querySelector('input[name="color"]');
    const submitBtn = form.querySelector('[data-category-submit]');
    const feedback = $('[data-category-create-feedback]', form);
    const label = (nameInput?.value || '').trim();
    const color = colorInput?.value || DEFAULT_NEW_COLOR;
    if (!label) {
      setFeedback(feedback, 'Enter a category name first.', 'error');
      window.toast?.('Add a category name first');
      nameInput?.focus();
      return;
    }
    submitBtn.disabled = true;
    setFeedback(feedback, 'Saving…', 'info');
    try {
      const result = await window.postJson('/api/category-options', { label, color });
      window.toast?.(`Created ${result.category.label}`);
      resetCategoryCreateForm(root);
      setFeedback(feedback, `Saved · ${result.category.label}`, 'success');
      window.setTimeout(() => setFeedback(feedback, ''), 2400);
      await window.load();
    } catch (error) {
      setFeedback(feedback, error.message || 'Failed to create category.', 'error');
      window.toast?.(error.message || 'Failed to create category');
      submitBtn.disabled = false;
    }
  }

  async function handleEditorSubmit(editor) {
    const key = editor.dataset.categoryEditor;
    const submitBtn = editor.querySelector('button[type="submit"]');
    const label = editor.querySelector('input[name="label"]').value.trim();
    const color = editor.querySelector('input[name="color"]').value;
    if (!label) {
      window.toast?.('Category name cannot be empty');
      editor.querySelector('input[name="label"]')?.focus();
      return;
    }
    submitBtn.disabled = true;
    try {
      const result = await window.postJson('/api/category-options/update', { key, label, color });
      window.toast?.(`Updated ${result.category.label}`);
      toggleEditor(editor.closest('[data-settings-root]'), key, false, { restoreFocus: true });
      await window.load();
    } catch (error) {
      window.toast?.(error.message || 'Failed to update category');
    } finally {
      submitBtn.disabled = false;
    }
  }

  async function handleDelete(button) {
    const key = button.dataset.categoryDelete;
    const label = button.dataset.categoryLabel || 'this category';
    const labelEsc = window.escapeHtml(label);
    const assignments = Number(button.dataset.categoryAssignments || '0');
    const ok = await window.confirmDialog({
      title: 'Delete <em>category</em>?',
      body: assignments > 0
        ? `Deletes <code>${labelEsc}</code> and clears it from ${assignments} assigned project${assignments === 1 ? '' : 's'}. Your projects and recorded time are kept.`
        : `Deletes <code>${labelEsc}</code> from your category library. No projects are affected.`,
      confirmLabel: 'Delete category',
    });
    if (!ok) return;
    button.disabled = true;
    try {
      const result = await window.postJson('/api/category-options/delete', { key });
      window.toast?.(
        result.cleared_assignments > 0
          ? `Deleted ${result.category.label} and cleared ${result.cleared_assignments} project${result.cleared_assignments === 1 ? '' : 's'}`
          : `Deleted ${result.category.label}`
      );
      await window.load();
    } catch (error) {
      window.toast?.(error.message || 'Failed to delete category');
      button.disabled = false;
    }
  }

  // ── goals ───────────────────────────────────────────────────────────
  function syncGoalControls(kind) {
    const root = $('[data-settings-root]');
    if (!root) return;
    const input = $(`[data-${kind}-input]`, root);
    const saveBtn = $(`[data-${kind}-save]`, root);
    const cancelBtn = $(`[data-${kind}-cancel]`, root);
    if (!input) return;
    const isDirty = String(input.value).trim() !== String(savedGoalValues[kind]).trim();
    if (isDirty) input.dataset.dirty = 'true';
    else delete input.dataset.dirty;
    if (saveBtn) saveBtn.disabled = !isDirty;
    if (cancelBtn) cancelBtn.hidden = !isDirty;
    if (kind === 'daily') updateGoalsMenubarPreview();
  }

  function updateGoalsMenubarPreview() {
    const root = $('[data-settings-root]');
    const previewEl = $('[data-goals-menubar-preview]', root);
    if (!previewEl) return;
    const dailyInput = $('[data-daily-input]', root);
    const raw = Number(dailyInput?.value);
    const goalHours = (Number.isFinite(raw) && raw > 0) ? raw : null;
    const todayFormatted = fmtGoalTime(dailyProgressSeconds, goalHours, currentMenubarTimeFormat);
    if (dailyProgressSeconds >= 60) {
      previewEl.textContent = `Menu bar shows: ${todayFormatted}`;
    } else {
      const sampleFormatted = fmtGoalTime(6300, goalHours, currentMenubarTimeFormat); // 1h 45m example
      previewEl.textContent = `Menu bar shows: ${todayFormatted} (after 1h 45m: ${sampleFormatted})`;
    }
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
      const serverVal = data.goal_hours ? String(data.goal_hours) : '';
      savedGoalValues[kind] = serverVal;
      if (kind === 'daily') dailyProgressSeconds = Number(data.progress_seconds) || 0;
      if (input && document.activeElement !== input && !input.dataset.dirty) {
        input.value = serverVal;
        syncGoalControls(kind);
      }
      if (progress) progress.textContent = `${fmtHours(data.progress_seconds)} recorded`;
      if (kind === 'daily') updateGoalsMenubarPreview();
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
    const dailyVal = Number(savedGoalValues.daily);
    const weeklyVal = Number(savedGoalValues.weekly);
    const hasDaily = Number.isFinite(dailyVal) && dailyVal > 0;
    const hasWeekly = Number.isFinite(weeklyVal) && weeklyVal > 0;
    if (hasDaily && hasWeekly) meta.textContent = `${dailyVal}h/day · ${weeklyVal}h/wk`;
    else if (hasDaily) meta.textContent = `${dailyVal}h/day`;
    else if (hasWeekly) meta.textContent = `${weeklyVal}h/wk`;
    else meta.textContent = 'no targets set';
  }

  function bindGoalInputs(root) {
    ['daily', 'weekly'].forEach(kind => {
      const input = $(`[data-${kind}-input]`, root);
      const cancelBtn = $(`[data-${kind}-cancel]`, root);
      const feedback = $(`[data-${kind}-feedback]`, root);
      if (!input) return;

      const revert = () => {
        input.value = savedGoalValues[kind];
        delete input.dataset.dirty;
        syncGoalControls(kind);
        setFeedback(feedback, '');
      };

      input.addEventListener('input', () => {
        syncGoalControls(kind);
        const isDirty = Boolean(input.dataset.dirty);
        setFeedback(feedback, isDirty ? 'Unsaved change.' : '', 'info');
      });

      input.addEventListener('keydown', event => {
        if (event.key === 'Escape' && input.dataset.dirty) {
          event.preventDefault();
          revert();
        }
      });

      cancelBtn?.addEventListener('click', () => {
        revert();
        input.focus();
      });
    });
  }

  async function handleGoalSubmit(form) {
    const kind = form.dataset.goalForm;
    if (kind === 'daily') return handleDailySubmit(form);
    if (kind === 'weekly') return handleWeeklySubmit(form);
  }

  async function handleDailySubmit(form) {
    const input = form.querySelector('[data-daily-input]');
    const feedback = form.querySelector('[data-daily-feedback]');
    const submit = form.querySelector('[data-daily-save]') || form.querySelector('button[type="submit"]');
    const cancelBtn = form.querySelector('[data-daily-cancel]');
    const value = Number(input.value);
    if (!Number.isFinite(value) || value <= 0 || value > 100) {
      setFeedback(feedback, 'Enter a number between 0.1 and 100.', 'error');
      input.focus();
      return;
    }
    submit.disabled = true;
    if (cancelBtn) cancelBtn.disabled = true;
    setFeedback(feedback, 'Saving…', 'info');
    try {
      const result = await window.postJson('/api/daily-target', {
        date: todayIso(),
        goal_hours: value,
      });
      savedGoalValues.daily = String(result.goal_hours);
      dailyProgressSeconds = Number(result.progress_seconds) || 0;
      input.value = savedGoalValues.daily;
      delete input.dataset.dirty;
      syncGoalControls('daily');
      setFeedback(feedback, `Saved · ${fmtHours(result.progress_seconds)} of ${result.goal_hours}h today`, 'success');
      await refreshDaily();
      updateGoalsMeta();
      window.load?.();
    } catch (error) {
      setFeedback(feedback, error.message || 'Failed to save daily target.', 'error');
      submit.disabled = false;
    } finally {
      if (cancelBtn) cancelBtn.disabled = false;
    }
  }

  async function handleWeeklySubmit(form) {
    const input = form.querySelector('[data-weekly-input]');
    const feedback = form.querySelector('[data-weekly-feedback]');
    const submit = form.querySelector('[data-weekly-save]') || form.querySelector('button[type="submit"]');
    const cancelBtn = form.querySelector('[data-weekly-cancel]');
    const value = Number(input.value);
    if (!Number.isFinite(value) || value <= 0 || value > 168) {
      setFeedback(feedback, 'Enter a number between 0.5 and 168.', 'error');
      input.focus();
      return;
    }
    submit.disabled = true;
    if (cancelBtn) cancelBtn.disabled = true;
    setFeedback(feedback, 'Saving…', 'info');
    try {
      const normalized = Math.round(value * 10) / 10;
      await window.postJson('/api/weekly-target', { goal_hours: normalized });
      savedGoalValues.weekly = String(normalized);
      input.value = savedGoalValues.weekly;
      delete input.dataset.dirty;
      syncGoalControls('weekly');
      setFeedback(feedback, `Saved · target is ${normalized}h per week`, 'success');
      await refreshWeekly();
      updateGoalsMeta();
      window.load?.();
    } catch (error) {
      setFeedback(feedback, error.message || 'Failed to save weekly target.', 'error');
      submit.disabled = false;
    } finally {
      if (cancelBtn) cancelBtn.disabled = false;
    }
  }

  // ── data management ────────────────────────────────────────────────
  const ACTIONS = {
    'clear-recent': {
      title: 'Clear <em>all logs?</em>',
      body: 'Permanently deletes all closed sessions from your history. Any live session currently recording stays untouched, and your settings and categories are kept. This cannot be undone.',
      confirmLabel: 'Clear logs',
      endpoint: '/api/clear-recent',
      success: r => `Cleared ${r.deleted} closed session${r.deleted === 1 ? '' : 's'}`,
      empty: 'No sessions to clear',
      failure: 'Failed to clear logs',
    },
    'clear-unsaved': {
      title: 'Remove <em>untitled drafts</em>?',
      body: 'Removes closed sessions saved as <code>Untitled</code> or <code>Untitled Project</code>. All named projects and any live session stay untouched.',
      confirmLabel: 'Remove drafts',
      endpoint: '/api/clear-unsaved',
      success: r => `Removed ${r.deleted} untitled session${r.deleted === 1 ? '' : 's'}`,
      empty: 'No untitled sessions found',
      failure: 'Failed to remove drafts',
    },
    'clear-phantoms': {
      title: 'Remove accidental <em>entries</em>?',
      body: 'Removes closed rows captured from export dialogs or plugin windows instead of real Live sets. All real Live sets and any live session stay untouched.',
      confirmLabel: 'Remove entries',
      endpoint: '/api/clear-phantoms',
      success: r => `Removed ${r.deleted} accidental entr${r.deleted === 1 ? 'y' : 'ies'}`,
      empty: 'No accidental entries found',
      failure: 'Failed to remove accidental entries',
    },
    'clear-notes': {
      title: 'Clear <em>notes &amp; to-dos?</em>',
      body: 'Permanently deletes all written session notes and to-dos. Your recorded time, sessions, and projects stay untouched. This cannot be undone.',
      confirmLabel: 'Clear notes',
      endpoint: '/api/clear-notes',
      success: r => `Cleared notes from ${r.updated} session${r.updated === 1 ? '' : 's'}`,
      empty: 'No notes or to-dos to clear',
      failure: 'Failed to clear notes',
    },
    'consolidate-sessions': {
      title: 'Consolidate <em>sessions?</em>',
      body: 'Merges same-day fragments of the same project separated by idle breaks (≤ 90 min) or brief visits to other projects (≤ 15 min each, ≤ 20 min total, returning within 30 min).\n\nNotes, to-dos, total recorded time, and any active session are kept intact.',
      confirmLabel: 'Consolidate',
      endpoint: '/api/consolidate-sessions',
      success: r => `Merged ${r.merged} fragment${r.merged === 1 ? '' : 's'} (${r.deleted ? r.deleted : 0} row${r.deleted === 1 ? '' : 's'} combined)`,
      empty: 'No fragments to consolidate',
      failure: 'Failed to consolidate sessions',
    },
  };

  function renderDataPreviews(data) {
    const root = $('[data-settings-root]');
    if (!root || !data) return;
    const projects = Array.isArray(data.projects) ? data.projects : [];
    const untitledNames = new Set(['untitled', 'untitled project', '']);
    const untitledSessions = projects
      .filter(p => untitledNames.has(String(p.project_name || '').trim().toLowerCase()))
      .reduce((sum, p) => sum + (Number(p.session_count) || 0), 0);
    const unsavedEl = $('[data-unsaved-count]', root);
    if (unsavedEl) {
      if (untitledSessions > 0) {
        unsavedEl.textContent = `Currently ${untitledSessions} untitled session${untitledSessions === 1 ? '' : 's'} in history.`;
        unsavedEl.hidden = false;
      } else {
        unsavedEl.hidden = true;
      }
    }
    const allLogsEl = $('[data-all-logs-count]', root);
    const totalSessions = Number(data.summary?.total_sessions) || projects.reduce((sum, p) => sum + (Number(p.session_count) || 0), 0);
    if (allLogsEl) {
      if (totalSessions > 0) {
        allLogsEl.textContent = `Currently ${totalSessions} recorded session${totalSessions === 1 ? '' : 's'} across ${projects.length} project${projects.length === 1 ? '' : 's'}.`;
        allLogsEl.hidden = false;
      } else {
        allLogsEl.hidden = true;
      }
    }
  }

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
      const count = r ? (r.deleted ?? r.updated) : undefined;
      window.toast?.(count === 0 ? spec.empty : spec.success(r));
      await window.load();
    } catch (e) {
      window.toast?.(spec.failure);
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
      btn.tabIndex = isActive ? 0 : -1;
    });
    const meta = $('[data-theme-meta]', root);
    if (meta) meta.textContent = choice;
  }

  function applyTheme(choice, { userInitiated = false } = {}) {
    const normalized = (choice === 'light' || choice === 'dark' || choice === 'system') ? choice : 'dark';
    const prev = currentThemeChoice();
    localStorage.setItem(window.THEME_STORAGE_KEY, normalized);
    if (typeof window.applyStoredTheme === 'function') window.applyStoredTheme();
    syncThemePicker();
    if (userInitiated && prev !== normalized) {
      const root = $('[data-settings-root]');
      const feedback = $('[data-theme-feedback]', root);
      const labels = { light: 'Light', dark: 'Dark', system: 'System' };
      window.clearTimeout(themeFeedbackTimer);
      setFeedback(feedback, `Saved · ${labels[normalized]} theme`, 'success');
      themeFeedbackTimer = window.setTimeout(() => setFeedback(feedback, ''), 2000);
    }
  }

  function bindThemeKeyboard(root) {
    const options = $all('[data-theme-option]', root);
    options.forEach((btn, idx) => {
      btn.addEventListener('keydown', event => {
        let nextIndex;
        if (event.key === 'ArrowRight' || event.key === 'ArrowDown') nextIndex = (idx + 1) % options.length;
        else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') nextIndex = (idx - 1 + options.length) % options.length;
        else if (event.key === 'Home') nextIndex = 0;
        else if (event.key === 'End') nextIndex = options.length - 1;
        else return;
        event.preventDefault();
        const next = options[nextIndex];
        next?.focus();
        if (next) applyTheme(next.dataset.themeOption, { userInitiated: true });
      });
    });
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
    const resetBtn = $('[data-ui-scale-reset]', root);
    if (input) {
      input.value = String(scale);
      const ratio = (Number(input.value) - Number(input.min)) / (Number(input.max) - Number(input.min));
      input.style.setProperty('--scale-fill', (100 * ratio) + '%');
    }
    if (output) output.textContent = `${scale}%`;
    if (resetBtn) resetBtn.disabled = scale === 100;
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
    const resetBtn = $('[data-ui-scale-reset]', root);
    const feedback = $('[data-ui-scale-feedback]', root);
    if (!input) return;
    let saveTimer = null;
    let feedbackTimer = null;

    const persistScale = async scale => {
      window.clearTimeout(feedbackTimer);
      try {
        await window.postJson('/api/app-settings', {
          key: 'ui_scale',
          value: String(scale),
        });
        setFeedback(feedback, `Saved · ${scale}%`, 'success');
        feedbackTimer = window.setTimeout(() => setFeedback(feedback, ''), 2000);
      } catch (_) {
        setFeedback(feedback, 'Could not save zoom. Try again.', 'error');
        feedbackTimer = window.setTimeout(() => setFeedback(feedback, ''), 3000);
        window.toast?.('Failed to save scale');
      }
    };

    input.addEventListener('input', () => {
      const scale = typeof window.applyUiScale === 'function'
        ? window.applyUiScale(input.value)
        : Number(input.value);
      syncScaleControl(scale);
      window.clearTimeout(saveTimer);
      saveTimer = window.setTimeout(() => persistScale(scale), 220);
    });

    resetBtn?.addEventListener('click', () => {
      window.clearTimeout(saveTimer);
      const scale = typeof window.applyUiScale === 'function'
        ? window.applyUiScale(100)
        : 100;
      syncScaleControl(scale);
      persistScale(scale);
      input.focus();
    });
  }

  // ── pinned project folders ─────────────────────────────────────────
  // Folder edits are a draft until Save; dashboard polling never replaces them.
  function bindProjectFolders(root, appSettingsPromise) {
    const form = $('[data-project-folders-form]', root);
    const list = $('[data-project-folders-list]', root);
    const feedback = $('[data-project-folders-feedback]', root);
    const pathInput = $('[data-project-folder-path]', root);
    const labelInput = $('[data-project-folder-label]', root);
    const add = $('[data-project-folder-add]', root);
    const save = $('[data-project-folders-save]', root);
    const cancel = $('[data-project-folders-cancel]', root);
    if (!form) return;

    let folders = [];
    let savedFolders = [];
    let ready = false;
    let busy = false;
    let dirty = false;

    const cloneFolders = arr => arr.map(f => ({ path: f.path, label: f.label }));
    const hasDraftInput = () => Boolean(pathInput.value.trim() || labelInput.value.trim());
    const hasListChanges = () => JSON.stringify(folders) !== JSON.stringify(savedFolders);

    function syncActionButtons() {
      const hasInputPath = Boolean(pathInput.value.trim());
      add.disabled = !ready || busy || folders.length >= 20 || !hasInputPath;
      save.disabled = !ready || busy || !dirty;
      if (cancel) {
        cancel.hidden = !dirty;
        cancel.disabled = busy;
      }
    }

    function syncDirtyState() {
      dirty = hasListChanges() || hasDraftInput();
      syncActionButtons();
      setFeedback(feedback, dirty ? 'Unsaved folder changes.' : '', 'info');
    }

    function changed() {
      dirty = true;
      syncActionButtons();
      setFeedback(feedback, 'Unsaved folder changes.', 'info');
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
      syncActionButtons();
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
      folders.push({ path, label: labelInput.value.trim() });
      pathInput.value = '';
      labelInput.value = '';
      changed();
      render();
      pathInput.focus();
      return true;
    }

    add.addEventListener('click', addDraft);
    const choose = $('[data-choose-project-folder]', root);
    const showChooser = () => { choose.hidden = !window.pywebview?.api?.choose_project_folder; };
    showChooser();
    window.addEventListener('tracker-native-ready', showChooser, {once:true});
    choose.onclick = async () => {
      if (busy || !ready) return;
      choose.disabled = true;
      try {
        const path = await window.pywebview.api.choose_project_folder();
        if (path) {
          pathInput.value = path;
          syncDirtyState();
          labelInput.focus();
        }
      } catch {
        setFeedback(feedback, 'Could not open the folder picker. Enter the folder path instead.', 'error');
      } finally { choose.disabled = false; }
    };
    pathInput.addEventListener('input', syncDirtyState);
    labelInput.addEventListener('input', syncDirtyState);
    cancel?.addEventListener('click', () => {
      folders = cloneFolders(savedFolders);
      pathInput.value = '';
      labelInput.value = '';
      dirty = false;
      setFeedback(feedback, '');
      render();
      pathInput.focus();
    });

    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (!ready || busy) return;
      if (pathInput.value.trim() && !addDraft()) return;
      busy = true;
      pathInput.disabled = labelInput.disabled = true;
      render();
      setFeedback(feedback, 'Saving folders…', 'info');
      try {
        await window.postJson('/api/app-settings', { key: 'pinned_project_folders', value: JSON.stringify(folders) });
        savedFolders = cloneFolders(folders);
        dirty = false;
        setFeedback(feedback, 'Saved · Menu updates within 30 seconds.', 'success');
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
      savedFolders = cloneFolders(parsed);
      ready = true;
      render();
    }).catch(() => {
      setFeedback(feedback, 'Could not load pinned folders. Reopen Settings to try again.', 'error');
    });
  }

  // ── project templates ──────────────────────────────────────────────
  // Template choices are a draft until Save; missing selected files stay listed so they can be cleared.
  function bindProjectTemplates(root, appSettingsPromise) {
    const form = $('[data-project-templates-form]', root);
    const list = $('[data-project-templates-list]', root);
    const preview = $('[data-project-templates-preview]', root);
    const feedback = $('[data-project-templates-feedback]', root);
    const save = $('[data-project-templates-save]', root);
    const cancel = $('[data-project-templates-cancel]', root);
    const refreshBtn = $('[data-project-templates-refresh]', root);
    if (!form) return;

    let selected = new Set();
    let savedSelected = new Set();
    let available = [];
    let busy = false;
    let invalidSaved = false;

    function isDirty() {
      if (invalidSaved) return true;
      if (selected.size !== savedSelected.size) return true;
      for (const item of selected) {
        if (!savedSelected.has(item)) return true;
      }
      return false;
    }

    function orderedSelectedNames() {
      return [...selected].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
    }

    function renderPreview() {
      if (!preview) return;
      const ordered = orderedSelectedNames();
      if (!ordered.length) {
        preview.hidden = true;
        preview.textContent = '';
        return;
      }
      const labels = ordered.map(name => name.replace(/\.als$/i, '') + (available.includes(name) ? '' : ' (missing)'));
      preview.textContent = `Menu order: ${labels.join(' · ')}`;
      preview.hidden = false;
    }

    function syncButtons() {
      const dirty = isDirty();
      save.disabled = busy || !dirty;
      if (cancel) {
        cancel.hidden = !dirty || invalidSaved;
        cancel.disabled = busy;
      }
      if (refreshBtn) refreshBtn.disabled = busy;
    }

    function render() {
      list.replaceChildren();
      const names = [...new Set([...available, ...selected])].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
      if (!names.length) {
        const empty = document.createElement('p');
        empty.className = 'settings-copy';
        empty.textContent = 'No templates found. Save a Live set as a template in Live, then click Refresh list.';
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
          const dirty = isDirty();
          syncButtons();
          renderPreview();
          setFeedback(feedback, dirty ? 'Unsaved template changes.' : '', 'info');
        });
        const text = document.createElement('span');
        text.textContent = name.replace(/\.als$/i, '') + (available.includes(name) ? '' : ' (missing)');
        row.append(box, text);
        list.append(row);
      });
      renderPreview();
      syncButtons();
    }

    cancel?.addEventListener('click', () => {
      selected = new Set(savedSelected);
      setFeedback(feedback, '');
      render();
    });

    refreshBtn?.addEventListener('click', async () => {
      if (busy) return;
      busy = true;
      syncButtons();
      setFeedback(feedback, 'Checking templates folder…', 'info');
      try {
        const r = await fetch('/api/project-templates', { cache: 'no-store' });
        if (!r.ok) throw new Error('Could not load templates. Try again.');
        const templatesData = await r.json();
        available = templatesData.available || [];
        const count = available.length;
        setFeedback(
          feedback,
          count > 0
            ? `Found ${count} template${count === 1 ? '' : 's'}.`
            : 'No templates found in User Library/Templates.',
          'success'
        );
      } catch (error) {
        setFeedback(feedback, error.message || 'Could not refresh templates.', 'error');
      } finally {
        busy = false;
        render();
      }
    });

    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (busy) return;
      busy = true;
      render();
      setFeedback(feedback, 'Saving templates…', 'info');
      try {
        const ordered = orderedSelectedNames();
        await window.postJson('/api/app-settings', { key: 'project_templates', value: JSON.stringify(ordered) });
        savedSelected = new Set(ordered);
        invalidSaved = false;
        setFeedback(feedback, 'Saved · Menu updates within 30 seconds.', 'success');
      } catch (error) {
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
        savedSelected = new Set(parsed);
      } catch (_) {
        invalidSaved = true;
        setFeedback(feedback, 'Saved template settings are invalid. Choose templates and save to replace them.', 'error');
      }
      render();
    }).catch(() => setFeedback(feedback, 'Could not load templates. Reopen Settings to try again.', 'error'));
  }

  // ── instant radio settings ─────────────────────────────────────────
  function syncNewLiveSetsDetail(root, mode) {
    const detail = $('[data-new-live-sets-detail]', root);
    if (!detail) return;
    detail.textContent = mode === 'auto'
      ? 'Qualifying sets appear in Active on Gallery and List, and in Onboarding (Idea) on Board.'
      : 'Qualifying sets wait in New from Live on Projects until you save them to Potential, link them to an existing project, or keep them only in Activity.';
  }

  function syncRadioSettingUI(root, { groupSelector, optionAttr, value, metaSelector, metaLabels, onSync }) {
    if (!root) return;
    const group = $(groupSelector, root);
    if (!group) return;
    $all(`[${optionAttr}]`, group).forEach(btn => {
      const val = btn.getAttribute(optionAttr);
      const active = val === value;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-checked', String(active));
      btn.tabIndex = active ? 0 : -1;
    });
    const meta = $(metaSelector, root);
    if (meta) meta.textContent = (metaLabels && metaLabels[value]) || value;
    onSync?.(root, value);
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
        let nextIndex;
        if (event.key === 'ArrowRight' || event.key === 'ArrowDown') nextIndex = (idx + 1) % options.length;
        else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') nextIndex = (idx - 1 + options.length) % options.length;
        else if (event.key === 'Home') nextIndex = 0;
        else if (event.key === 'End') nextIndex = options.length - 1;
        else return;
        event.preventDefault();
        const next = options[nextIndex];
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
    onSync: (root, v) => syncNewLiveSetsDetail(root, v),
    onSaved: v => {
      window.toast?.(v === 'auto' ? 'New Live sets will be added to Active automatically' : 'New Live sets will wait in New from Live');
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
    onSync: () => updateGoalsMenubarPreview(),
    onSaved: v => {
      updateGoalsMenubarPreview();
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

    const appSettingsPromise = fetch('/api/app-settings').then(async res => {
      if (!res.ok) throw new Error('Could not load settings.');
      return res.json();
    });

    bindTabNavigation(root);
    bindGoalInputs(root);
    bindProjectFolders(root, appSettingsPromise);
    bindProjectTemplates(root, appSettingsPromise);
    bindCategoryDelegation(root);
    bindThemeKeyboard(root);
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
    if (lastData) renderDataPreviews(lastData);
    syncThemePicker();
    refreshDaily();
    refreshWeekly().then(updateGoalsMeta);
  }

  window.Settings = { init, render, refreshGoals };
})();
