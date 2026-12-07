/* Three Decks: Produce, Mix, and Master lanes with one active Now lane.
   Mounts inside #appDashboard right after #onDeck (or #songPlanner if present)
   and re-attaches across dashboard re-renders. */
window.Lanes = (() => {
  const esc = value => escapeHtml(String(value ?? ''));
  const STAGE_LABELS = {
    idea: 'Idea',
    production: 'Production',
    recording: 'Recording',
    mixing: 'Mixing',
    mastering: 'Mastering',
    released: 'Released',
  };
  const ICON_UP = '<svg viewBox="0 0 14 14" aria-hidden="true"><path d="M3 8.75L7 4.75l4 4"/></svg>';
  const ICON_DOWN = '<svg viewBox="0 0 14 14" aria-hidden="true"><path d="M3 5.25L7 9.25l4-4"/></svg>';
  const ICON_REMOVE = '<svg viewBox="0 0 14 14" aria-hidden="true"><path d="M3.5 3.5l7 7M10.5 3.5l-7 7"/></svg>';

  const state = { model: null, error: '', busy: false, liveKey: '' };
  let root = null;
  let observer = null;
  let observedHost = null;
  let fetchSeq = 0;

  const localIso = date => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  const liveSongKey = () => String(window.__liveSongKey || state.liveKey || '');

  function syncLiveSongKey(key) {
    const next = String(key || '');
    if (next === state.liveKey) return;
    state.liveKey = next;
    if (!isBusy() && state.model) draw();
  }

  function stageLabel(stage) {
    const raw = String(stage ?? '').trim();
    if (!raw) return '';
    return STAGE_LABELS[raw.toLowerCase()] || (raw.charAt(0).toUpperCase() + raw.slice(1));
  }

  function formatHours(seconds) {
    const secs = Math.max(0, Number(seconds) || 0);
    if (secs === 0) return '0h';
    const hrs = Math.round(secs / 360) / 10;
    return hrs === 0 ? '<0.1h' : `${hrs}h`;
  }

  function formatDue(iso) {
    const value = String(iso ?? '').trim();
    if (!value) return '';
    const parsed = new Date(`${value}T00:00`);
    if (Number.isNaN(parsed.getTime())) return value;
    return parsed.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }

  function isOverdue(iso) {
    const value = String(iso ?? '').trim();
    return Boolean(value) && value < localIso(new Date());
  }

  function place(host) {
    if (!root || !host) return;
    const songPlanner = document.getElementById('songPlanner');
    const onDeck = document.getElementById('onDeck');
    const anchor = (songPlanner && songPlanner.parentElement === host)
      ? songPlanner
      : (onDeck && onDeck.parentElement === host)
        ? onDeck
        : null;
    if (anchor) {
      if (anchor.nextElementSibling !== root) anchor.after(root);
    } else if (root.parentElement !== host || host.firstElementChild !== root) {
      host.prepend(root);
    }
  }

  function mount() {
    const host = document.getElementById('appDashboard');
    if (!host) return;
    if (!root) {
      root = document.createElement('section');
      root.className = 'chart-card chart-card-wide lanes-card';
      root.id = 'lanes';
      root.setAttribute('aria-labelledby', 'lanesHeading');
      root.addEventListener('click', onClick);
      root.addEventListener('change', onChange);
      draw();
      refresh();
    }
    if (observedHost !== host) {
      observer?.disconnect();
      observer = new MutationObserver(() => {
        if (document.getElementById('appDashboard') === host && root) {
          place(host);
        }
      });
      observer.observe(host, { childList: true });
      observedHost = host;
    }
    place(host);
  }

  function isBusy() {
    return state.busy || !!picker || (!!root?.contains(document.activeElement) && document.activeElement.tagName === 'SELECT');
  }

  async function refresh({ force = false } = {}) {
    if (!force && isBusy()) return;
    const seq = ++fetchSeq;
    try {
      const res = await fetch('/api/lanes', { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const model = await res.json();
      if (seq !== fetchSeq || (!force && isBusy())) return;
      state.model = model;
      state.error = '';
    } catch (error) {
      console.error(error);
      if (seq !== fetchSeq) return;
      if (!state.model) state.error = 'Three Decks could not load.';
    }
    draw();
  }

  async function act(body, { pending = null } = {}) {
    if (state.busy) return null;
    state.busy = true;
    fetchSeq++;
    if (pending) pending.disabled = true;
    root?.classList.add('is-busy');
    try {
      const res = await fetch('/api/lanes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (data.lanes) {
        state.model = data.lanes;
        state.error = '';
      }
      if (!res.ok || data.error || data.ok === false) {
        toast(data.error || 'That change did not save. Try again.');
        return null;
      }
      window.OnDeck?.refresh?.();
      window.Planner?.refresh?.();
      return data.lanes || state.model;
    } catch (error) {
      console.error(error);
      toast('The dashboard server is not responding. Your change was not saved.');
      return null;
    } finally {
      state.busy = false;
      root?.classList.remove('is-busy');
      if (pending?.isConnected) pending.disabled = false;
      draw();
    }
  }

  // ── Rendering ────────────────────────────────────────────────────────────────

  function captureFocus() {
    const active = root?.contains(document.activeElement) ? document.activeElement : null;
    if (!active) return null;
    const col = active.closest('[data-lane-col]');
    return {
      action: active.dataset.lanes || '',
      key: active.dataset.key || '',
      lane: active.dataset.lane || '',
      delta: active.dataset.delta || '',
      colKey: col?.dataset.laneCol || '',
      id: active.id || '',
    };
  }

  function restoreFocus(snapshot) {
    if (!snapshot || !root) return;
    if (snapshot.id) {
      const byId = root.querySelector(`#${CSS.escape(snapshot.id)}`);
      if (byId && !byId.disabled) {
        byId.focus({ preventScroll: true });
        return;
      }
    }
    if (snapshot.action) {
      const exactSelector = `[data-lanes="${CSS.escape(snapshot.action)}"]`
        + (snapshot.key ? `[data-key="${CSS.escape(snapshot.key)}"]` : '')
        + (snapshot.lane ? `[data-lane="${CSS.escape(snapshot.lane)}"]` : '')
        + (snapshot.delta ? `[data-delta="${CSS.escape(snapshot.delta)}"]` : '');
      const exact = root.querySelector(exactSelector);
      if (exact && !exact.disabled) {
        exact.focus({ preventScroll: true });
        return;
      }
      if (snapshot.action === 'move' && snapshot.key) {
        const oppDelta = snapshot.delta === '-1' ? '1' : '-1';
        const fallback = root.querySelector(`[data-lanes="move"][data-key="${CSS.escape(snapshot.key)}"][data-delta="${oppDelta}"]:not(:disabled)`)
          || root.querySelector(`[data-lanes="deck"][data-key="${CSS.escape(snapshot.key)}"]:not(:disabled)`);
        if (fallback) {
          fallback.focus({ preventScroll: true });
          return;
        }
      }
    }
    if (snapshot.colKey) {
      const col = root.querySelector(`[data-lane-col="${CSS.escape(snapshot.colKey)}"]`);
      const target = col?.querySelector('button:not(:disabled), select:not(:disabled)');
      target?.focus({ preventScroll: true });
    }
  }

  function draw() {
    if (!root) return;
    const focusSnapshot = captureFocus();
    const m = state.model;
    let body = '';
    if (!m) {
      body = state.error
        ? `<div class="lanes-status"><p class="deck-hint">${esc(state.error)}</p><button class="btn small" type="button" data-lanes="retry">Retry</button></div>`
        : '<p class="deck-hint">Loading Three Decks…</p>';
    } else {
      body = gridView(m);
    }
    root.innerHTML = `<div class="deck-head lanes-head"><h3 class="section-title" id="lanesHeading">Three Decks</h3></div>${body}`;
    restoreFocus(focusSnapshot);
  }

  function gridView(m) {
    const lanes = Array.isArray(m.lanes) ? m.lanes : [];
    if (!lanes.length) {
      return '<p class="deck-hint">No lanes configured.</p>';
    }
    const available = Array.isArray(m.available) ? m.available : [];
    return `<div class="lanes-grid">${lanes.map(lane => laneView(lane, m.now_lane, available)).join('')}</div>`;
  }

  function laneView(lane, nowLane, available) {
    const laneKey = String(lane?.key ?? '');
    const laneLabel = String(lane?.label || laneKey);
    const isNow = Boolean(laneKey) && nowLane === laneKey;
    const queue = Array.isArray(lane?.queue) ? lane.queue : [];

    return `<article class="lanes-col${isNow ? ' is-now' : ' is-muted'}" data-lane-col="${esc(laneKey)}" aria-label="${esc(laneLabel)} lane${isNow ? ' (Now)' : ''}">
      <header class="lanes-col-head">
        <h4 class="lanes-col-title">${esc(laneLabel)}</h4>
        ${isNow
          ? '<span class="lanes-now-badge">Now</span>'
          : `<button class="btn small lanes-focus-btn" type="button" data-lanes="focus" data-lane="${esc(laneKey)}" aria-label="Focus ${esc(laneLabel)} lane">Focus</button>`}
      </header>
      <div class="lanes-deck-slot">
        ${lane?.deck ? deckCardView(lane.deck, laneLabel) : '<div class="lanes-deck-empty"><p class="deck-hint">No song on deck yet.</p></div>'}
      </div>
      <div class="lanes-queue-section">
        <div class="lanes-subhead">
          <span>Up next</span>
          <span class="lanes-count">${esc(queue.length)}</span>
        </div>
        ${queueView(queue, laneLabel)}
      </div>
      <div class="lanes-add-wrap">
        <button class="lanes-add-btn" type="button" data-lanes="pick" data-lane="${esc(laneKey)}" data-label="${esc(laneLabel)}" aria-haspopup="listbox" aria-expanded="false" ${available.length ? '' : 'disabled'}>
          <span class="lanes-add-plus" aria-hidden="true">+</span>
          <span>${available.length ? 'Add song' : 'No available songs'}</span>
        </button>
      </div>
    </article>`;
  }

  function deckCardView(song, laneLabel) {
    const title = String(song.title ?? '');
    const stage = stageLabel(song.stage);
    const dueRaw = String(song.due_value ?? '').trim();
    const dueDisplay = formatDue(dueRaw);
    const overdue = isOverdue(dueRaw);
    const hours = formatHours(song.seconds);
    const nextTask = String(song.next_task ?? '').trim();
    const isLive = Boolean(song.key) && song.key === liveSongKey();

    return `<div class="lanes-deck-card">
      <div class="lanes-deck-top">
        <span class="lanes-deck-kicker">Deck</span>
        <div class="lanes-deck-tools">
          ${openButton(song.key, title)}
          <button class="lanes-icon-btn lanes-remove-btn" type="button" data-lanes="remove" data-key="${esc(song.key ?? '')}" aria-label="Remove ${esc(title)} from ${esc(laneLabel)}" title="Remove from ${esc(laneLabel)}">${ICON_REMOVE}</button>
        </div>
      </div>
      ${titleButton(song.key, title, 'lanes-deck-title')}
      <div class="lanes-deck-meta">
        ${isLive ? '<span class="live-song-badge">In Live</span>' : ''}
        ${stage ? `<span class="lanes-stage-pill">${esc(stage)}</span>` : ''}
        <span class="lanes-hours">${esc(hours)}</span>
        ${dueDisplay
          ? `<span class="lanes-due${overdue ? ' is-overdue' : ''}" title="${esc(dueRaw)}">Due ${esc(dueDisplay)}</span>`
          : '<span class="lanes-due is-empty">No due date</span>'}
      </div>
      ${nextTask
        ? `<p class="lanes-deck-task"><span class="lanes-task-label">Next:</span> ${esc(nextTask)}</p>`
        : '<p class="lanes-deck-task is-empty">No next task</p>'}
      <div class="lanes-deck-actions">
        <button class="btn small is-primary lanes-live-btn" type="button" data-lanes="open-live" data-key="${esc(song.key ?? '')}" data-title="${esc(title)}" aria-label="Open ${esc(title)} in Live">Open in Live</button>
      </div>
    </div>`;
  }

  // Both open the song's Planner page (notes and to-dos). Distinct data-lanes values keep focus restore exact.
  function titleButton(key, title, textClass) {
    return `<button class="lanes-title-link" type="button" data-lanes="open-title" data-key="${esc(key ?? '')}" title="Open ${esc(title)} in the Planner"><span class="${textClass}">${esc(title)}</span></button>`;
  }

  function openButton(key, title) {
    return `<button class="btn small lanes-open-btn" type="button" data-lanes="open" data-key="${esc(key ?? '')}" aria-label="Plan ${esc(title)} in Planner">Plan</button>`;
  }

  function queueView(queue, laneLabel) {
    if (!queue.length) {
      return '<p class="lanes-queue-empty">Nothing queued.</p>';
    }
    return `<ul class="lanes-queue" aria-label="Up next in ${esc(laneLabel)}">${queue.map((song, index) => {
      const key = String(song?.key ?? '');
      const title = String(song?.title ?? '');
      const stage = stageLabel(song?.stage);
      const hours = formatHours(song?.seconds);
      const dueDisplay = formatDue(song?.due_value);
      const meta = [stage, hours, dueDisplay ? `Due ${dueDisplay}` : ''].filter(Boolean);
      return `<li class="lanes-queue-item">
        <div class="lanes-queue-top">
          <div class="lanes-queue-info">
            ${titleButton(key, title, 'lanes-queue-title')}
            ${meta.length ? `<span class="lanes-queue-meta">${meta.map(esc).join(' · ')}</span>` : ''}
          </div>
          ${openButton(key, title)}
        </div>
        <div class="lanes-queue-actions">
          <button class="lanes-icon-btn" type="button" data-lanes="move" data-key="${esc(key)}" data-delta="-1" aria-label="Move ${esc(title)} up" title="Move up" ${index === 0 ? 'disabled' : ''}>${ICON_UP}</button>
          <button class="lanes-icon-btn" type="button" data-lanes="move" data-key="${esc(key)}" data-delta="1" aria-label="Move ${esc(title)} down" title="Move down" ${index === queue.length - 1 ? 'disabled' : ''}>${ICON_DOWN}</button>
          <button class="btn small lanes-make-deck-btn" type="button" data-lanes="deck" data-key="${esc(key)}" aria-label="Make ${esc(title)} deck in ${esc(laneLabel)}">Make deck</button>
          <button class="lanes-icon-btn lanes-remove-btn" type="button" data-lanes="remove" data-key="${esc(key)}" aria-label="Remove ${esc(title)} from ${esc(laneLabel)}" title="Remove">${ICON_REMOVE}</button>
        </div>
      </li>`;
    }).join('')}</ul>`;
  }

  // ── Events ───────────────────────────────────────────────────────────────────

  async function openInPlanner(key) {
    if (!key || !window.Planner?.open || typeof setActiveView !== 'function') return;
    closePicker();
    window.Planner.open(key);
    await setActiveView('planner');
    window.scrollTo({ top: 0 });
  }

  async function onClick(event) {
    const button = event.target.closest('button[data-lanes]');
    if (!button || button.disabled) return;
    const kind = button.dataset.lanes;
    if (kind === 'open' || kind === 'open-title') {
      await openInPlanner(button.dataset.key);
      return;
    }
    if (kind === 'open-live') {
      const key = button.dataset.key;
      const title = button.dataset.title || 'song';
      if (!key) return;
      const prevText = button.textContent;
      button.disabled = true;
      button.textContent = 'Opening…';
      try {
        const res = await fetch('/api/open-project', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ song_key: key }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data.error || data.ok === false) {
          toast(data.error || 'Could not open in Live');
          return;
        }
        toast(`Opening ${title} in Live`);
      } catch (error) {
        console.error(error);
        toast('The dashboard server is not responding.');
      } finally {
        if (button.isConnected) {
          button.disabled = false;
          button.textContent = prevText;
        }
      }
      return;
    }
    if (state.busy) return;
    if (kind === 'retry') {
      state.error = '';
      draw();
      await refresh({ force: true });
    } else if (kind === 'focus') {
      await act({ action: 'focus', lane: button.dataset.lane }, { pending: button });
    } else if (kind === 'deck') {
      await act({ action: 'deck', key: button.dataset.key }, { pending: button });
    } else if (kind === 'move') {
      await act({ action: 'move', key: button.dataset.key, delta: Number(button.dataset.delta) }, { pending: button });
    } else if (kind === 'pick') {
      togglePicker(button);
    } else if (kind === 'remove') {
      await act({ action: 'assign', key: button.dataset.key, lane: '' }, { pending: button });
    }
  }

  async function onChange(event) {
    const select = event.target.closest('select[data-lanes="add"]');
    if (!select) return;
    const key = select.value;
    const lane = select.dataset.lane;
    select.value = '';
    if (!key || !lane || state.busy) return;
    await act({ action: 'assign', key, lane }, { pending: select });
  }

  // ── Song picker ──────────────────────────────────────────────────────────────

  let picker = null;

  function closePicker({ returnFocus = false } = {}) {
    if (!picker) return;
    const { el, button } = picker;
    picker = null;
    el.remove();
    button.setAttribute('aria-expanded', 'false');
    document.removeEventListener('mousedown', onOutside, true);
    if (returnFocus && button.isConnected) button.focus();
  }

  function onOutside(event) {
    if (picker && !picker.el.contains(event.target) && !picker.button.contains(event.target)) closePicker();
  }

  function togglePicker(button) {
    if (picker && picker.button === button) { closePicker({ returnFocus: true }); return; }
    closePicker();
    const lane = button.dataset.lane;
    const available = Array.isArray(state.model?.available) ? state.model.available : [];
    const el = document.createElement('div');
    el.className = 'lanes-picker';
    el.innerHTML = `<div class="lanes-picker-search">
        <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><circle cx="11" cy="11" r="7" fill="none" stroke="currentColor" stroke-width="2"/><path d="M20 20l-3.5-3.5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
        <input type="text" class="lanes-picker-input" placeholder="Search songs" aria-label="Search songs to add to ${esc(button.dataset.label || lane)}" autocomplete="off" spellcheck="false">
      </div>
      <ul class="lanes-picker-list" role="listbox"></ul>`;
    button.after(el);
    button.setAttribute('aria-expanded', 'true');
    const input = el.querySelector('input');
    const list = el.querySelector('ul');
    let matches = [];
    let active = 0;

    function render() {
      const q = input.value.trim().toLowerCase();
      matches = available.filter(song => {
        if (!q) return true;
        return `${song?.title ?? ''} ${stageLabel(song?.stage)}`.toLowerCase().includes(q);
      });
      active = Math.min(active, Math.max(matches.length - 1, 0));
      list.innerHTML = matches.length
        ? matches.map((song, i) => {
            const st = stageLabel(song?.stage);
            return `<li role="option" class="lanes-picker-item${i === active ? ' is-active' : ''}" data-index="${i}" aria-selected="${i === active}">
              <span class="lanes-picker-title">${esc(song?.title ?? '')}</span>
              ${st ? `<span class="lanes-stage-pill">${esc(st)}</span>` : ''}
            </li>`;
          }).join('')
        : '<li class="lanes-picker-empty">No songs match.</li>';
    }

    function highlight(i) {
      active = i;
      list.querySelectorAll('.lanes-picker-item').forEach((li, n) => {
        li.classList.toggle('is-active', n === i);
        li.setAttribute('aria-selected', String(n === i));
        if (n === i) li.scrollIntoView({ block: 'nearest' });
      });
    }

    async function choose(i) {
      const song = matches[i];
      if (!song || state.busy) return;
      closePicker();
      await act({ action: 'assign', key: song.key, lane }, { pending: button });
    }

    input.addEventListener('input', () => { active = 0; render(); });
    input.addEventListener('keydown', event => {
      if (event.key === 'ArrowDown') { event.preventDefault(); if (matches.length) highlight((active + 1) % matches.length); }
      else if (event.key === 'ArrowUp') { event.preventDefault(); if (matches.length) highlight((active - 1 + matches.length) % matches.length); }
      else if (event.key === 'Enter') { event.preventDefault(); choose(active); }
      else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closePicker({ returnFocus: true }); }
      else if (event.key === 'Tab') { closePicker(); }
    });
    list.addEventListener('mousedown', event => event.preventDefault());
    list.addEventListener('mousemove', event => {
      const li = event.target.closest('.lanes-picker-item');
      if (li && Number(li.dataset.index) !== active) highlight(Number(li.dataset.index));
    });
    list.addEventListener('click', event => {
      const li = event.target.closest('.lanes-picker-item');
      if (li) choose(Number(li.dataset.index));
    });
    document.addEventListener('mousedown', onOutside, true);
    picker = { el, button };
    render();
    input.focus();
  }

  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
  window.addEventListener('focus', () => refresh());
  setInterval(() => { if (!document.hidden) refresh(); }, 30_000);

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mount, { once: true });
  } else {
    mount();
  }

  return { mount, refresh, syncLiveSongKey };
})();
