/* Progressive dashboard features; recorded activity remains owned by the tracker. */
window.DashboardExtras = (() => {
  const escape = value => escapeHtml(String(value ?? ''));
  const state = { data: null, openSections: new Set(), projectRequest: null, commands: [], selection: 0, lastSuccess: Date.now(), unavailable: false, trigger: null };
  const $ = id => document.getElementById(id);
  const clock = seconds => {
    const value = Math.max(0, Math.floor(Number(seconds) || 0));
    return `${String(Math.floor(value / 3600)).padStart(2, '0')}:${String(Math.floor(value / 60) % 60).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`;
  };
  const isEditing = () => !!document.querySelector('dialog[open],#ppReleaseBackdrop,.modal-backdrop.show,.detail-modal-backdrop.is-open,#weeklyGoalEdit:not([hidden]),#cardSheetBackdrop:not([hidden]),#cardSheetBackdrop.is-open,#guideBackdrop.is-open,#guideBackdrop:not([hidden])') || /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '');
  const isDashboardInteracting = () => {
    if (isEditing()) return true;
    const active = document.activeElement;
    const dash = $('appDashboard');
    if (!active || !dash || !dash.contains(active)) return false;
    return !!active.closest('#yearActivity, .weekly-quest, details, button, a, summary, input, select, textarea, [tabindex]');
  };

  document.body.insertAdjacentHTML('beforeend', `
    <dialog class="warm-dialog command-dialog" id="commandDialog" aria-labelledby="commandTitle">
      <div class="warm-dialog-head"><h3 id="commandTitle">Go to…</h3><button class="btn small subtle warm-dialog-close" type="button" id="commandClose" aria-label="Close command palette"><svg viewBox="0 0 14 14" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M3.5 3.5l7 7M10.5 3.5l-7 7"/></svg></button></div>
      <div class="warm-dialog-content"><input id="commandSearch" class="command-search" type="search" placeholder="Search projects and actions" aria-label="Search projects and actions" role="combobox" aria-expanded="false" aria-controls="commandResults" aria-autocomplete="list" autocomplete="off"><div class="command-results" id="commandResults" role="listbox" aria-label="Projects and actions"></div></div>
    </dialog>
    <dialog class="warm-dialog" id="projectDialog" aria-labelledby="projectTitle"><div class="warm-dialog-head"><div><h3 id="projectTitle">Project details</h3><p class="project-hint">Recorded activity · all time</p></div><button class="btn small subtle warm-dialog-close" type="button" id="projectClose" aria-label="Close project details"><svg viewBox="0 0 14 14" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M3.5 3.5l7 7M10.5 3.5l-7 7"/></svg></button></div><div class="warm-dialog-content" id="projectContent"></div></dialog>
    <dialog class="warm-dialog" id="activityDialog" aria-labelledby="activityTitle"><div class="warm-dialog-head"><h3 id="activityTitle">Activity by hour</h3><button class="btn small subtle warm-dialog-close" type="button" id="activityClose" aria-label="Close activity detail"><svg viewBox="0 0 14 14" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M3.5 3.5l7 7M10.5 3.5l-7 7"/></svg></button></div><div class="warm-dialog-content" id="activityContent"></div></dialog>
  `);

  function addRevealButton(container, name) {
    if (!name || !window.pywebview?.api?.reveal_download) return;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn small';
    button.textContent = 'Show in Finder';
    button.onclick = async () => {
      try {
        if (await window.pywebview.api.reveal_download(name)) return;
      } catch {}
      button.textContent = 'Check Downloads';
    };
    container.append(' ', button);
  }

  function focusBack(element) {
    if (element?.isConnected && !element.closest('[hidden]')) element.focus();
    else $('commandTrigger')?.focus();
  }
  function wireDialog(id, closeId) {
    const dialog = $(id);
    let origin = null;
    dialog.addEventListener('close', () => { if (!document.querySelector('dialog[open]')) focusBack(origin); lastETag = null; });
    $(closeId).onclick = () => dialog.close();
    dialog.addEventListener('click', event => {
      if (event.target !== dialog) return;
      const rect = dialog.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) dialog.close();
    });
    return () => { origin = document.activeElement; if (!dialog.open) dialog.showModal(); };
  }
  const showProject = wireDialog('projectDialog', 'projectClose');
  const showActivity = wireDialog('activityDialog', 'activityClose');
  const showCommands = wireDialog('commandDialog', 'commandClose');
  $('commandDialog').addEventListener('close', () => $('commandSearch').setAttribute('aria-expanded','false'));

  async function openInLive({ songKey = '', projectName = '', button = null, label = '' } = {}) {
    const prev = button ? button.textContent : '';
    if (button) { button.disabled = true; button.textContent = 'Opening…'; }
    try {
      const payload = songKey && !(typeof isUntitled === 'function' && isUntitled(projectName))
        ? { song_key: songKey }
        : { project_name: projectName };
      const res = await fetch('/api/open-project', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.error || data.ok === false) {
        toast(data.error || 'Could not open in Live');
        return false;
      }
      toast(`Opening ${label || projectName || 'project'} in Live`);
      return true;
    } catch (error) {
      console.error(error);
      toast('The dashboard server is not responding.');
      return false;
    } finally {
      if (button?.isConnected) {
        button.disabled = false;
        button.textContent = prev;
      }
    }
  }

  function openProjectPageFromActivity(songKey, name) {
    const origin = (typeof activeView !== 'undefined' && activeView === 'dashboard') ? 'activity' : 'board';
    if (window.ProjectPage?.open) {
      window.ProjectPage.open(songKey || name, { from: origin, fallbackName: name, fileName:true });
    } else if (window.CardSheet?.open) {
      window.CardSheet.open(songKey || name, name);
    } else {
      openProject(name);
    }
  }

  function openProjectCard(name) {
    if (!name) return;
    const projects = (typeof latestDashboardData !== 'undefined' && latestDashboardData?.projects) || state.data?.projects || [];
    const match = projects.find(p => p.project_name === name);
    const songKey = match?.song_key || '';
    openProjectPageFromActivity(songKey, name);
  }

  function commands() {
    const projects=window.Studio?.projects()||[];
    const known=new Set(projects.flatMap(p=>p.files.map(file=>file.name)));
    const actions = [
      ...($('studio')?.querySelector('.project-identity') && !$('appBoard').hidden ? [
        {name:'Add sets',type:'Action',run:()=>$('studio').querySelector('[data-do=pick]')?.click()},
      ]:[]),
      { name: 'Projects', type: 'Page', run: () => setActiveView('board') },
      { name: 'Activity', type: 'Page', run: () => setActiveView('dashboard') },
      { name: 'Settings', type: 'Page', run: () => setActiveView('settings') },
      { name: 'Stage board', type: 'View', run: () => Studio.board() },
      { name: 'Studio Rewind', type: 'View', run: () => window.openRewind() },
      { name: 'How it works', type: 'Action', run: () => window.Guide?.open?.() },
      { name: 'Year activity', type: 'View', run: () => reveal('yearActivity') },
      { name: 'Session notes & edits', type: 'View', run: async () => { await setActiveView('dashboard'); const d = document.querySelector('.history-card details'); if (d) { d.open = true; d.querySelector('summary').focus(); d.scrollIntoView({ block: 'center' }); } } },
      { name: 'Switch theme', type: 'Action', run: toggleTheme },
    ];
    return [
      ...projects.map(p=>({
        name:[p.title,...p.files.map(f=>f.name)].join(' '),displayName:p.title,type:'Project',
        run:()=>openProjectPageFromActivity(p.key,''),
        openLive:p.files.length?()=>openInLive({songKey:p.key,projectName:p.open_name,label:p.title}):null,
      })),
      ...(state.data?.projects || []).filter(p=>!known.has(p.project_name)).map(project => ({
        name: project.project_name,
        displayName: project.display_name || project.project_name,
        songKey: project.song_key || '',
        type: 'Project',
        run: () => openProjectPageFromActivity(project.song_key || '', project.project_name),
        openLive: () => openInLive({
          songKey: project.song_key || '',
          projectName: project.project_name,
          label: project.display_name || project.project_name,
        }),
      })),
      ...actions,
    ];
  }
  function renderCommands() {
    const query = $('commandSearch').value.trim().toLocaleLowerCase();
    state.commands = commands().filter(command => `${command.name} ${command.displayName || ''}`.toLocaleLowerCase().includes(query));
    state.selection = Math.min(Math.max(state.selection, 0), Math.max(0, state.commands.length - 1));
    $('commandResults').innerHTML = state.commands.length ? state.commands.map((command, i) => {
      const selected = i === state.selection;
      if (command.type === 'Project') {
        return `<div class="command-result-row${selected ? ' is-selected' : ''}">
          <button type="button" class="command-result" id="commandOption${i}" role="option" tabindex="-1" aria-selected="${selected}" data-command-index="${i}"><span>${escape(command.displayName || command.name)}</span><small>${command.type}</small></button>
          ${command.openLive?`<button type="button" class="btn small command-live-btn" tabindex="-1" data-command-live="${i}" aria-label="Open ${escape(command.displayName || command.name)} in Live">Open in Ableton</button>`:''}
        </div>`;
      }
      return `<button type="button" class="command-result" id="commandOption${i}" role="option" tabindex="-1" aria-selected="${selected}" data-command-index="${i}"><span>${escape(command.name)}</span><small>${command.type}</small></button>`;
    }).join('') : '<p class="project-hint" role="status">No results. Try another project or action.</p>';
    const input = $('commandSearch');
    input.setAttribute('aria-expanded', 'true');
    if (state.commands.length) input.setAttribute('aria-activedescendant', `commandOption${state.selection}`);
    else input.removeAttribute('aria-activedescendant');
  }
  function openCommands() {
    if (document.querySelector('dialog[open],#ppReleaseBackdrop,.modal-backdrop.show,.detail-modal-backdrop.is-open,#cardSheetBackdrop.is-open,#cardSheetBackdrop:not([hidden]),#guideBackdrop.is-open,#guideBackdrop:not([hidden])')) return;
    showCommands(); $('commandSearch').value = ''; state.selection = 0; renderCommands(); $('commandSearch').focus();
  }
  function runCommand(index) {
    const command = state.commands[index];
    if (!command) return;
    $('commandDialog').close();
    // Wait for native dialog focus restoration before focusing the destination.
    setTimeout(() => Promise.resolve(command.run()).catch(error => toast(error.message)),0);
  }
  $('commandSearch').oninput = () => { state.selection = 0; renderCommands(); };
  $('commandSearch').onkeydown = event => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault(); const count = state.commands.length;
      if (count) { state.selection = (state.selection + (event.key === 'ArrowDown' ? 1 : -1) + count) % count; renderCommands(); $(`commandOption${state.selection}`)?.scrollIntoView({ block: 'nearest' }); }
    } else if (event.key === 'Enter') { event.preventDefault(); runCommand(state.selection); }
  };
  $('commandResults').onclick = event => {
    const liveBtn = event.target.closest('[data-command-live]');
    if (liveBtn) {
      const command = state.commands[Number(liveBtn.dataset.commandLive)];
      if (command?.openLive) {
        $('commandDialog').close();
        setTimeout(() => command.openLive().catch(error => toast(error.message)), 0);
      }
      return;
    }
    const option = event.target.closest('[data-command-index]');
    if (option) runCommand(Number(option.dataset.commandIndex));
  };
  $('commandTrigger').onclick = openCommands;
  document.addEventListener('keydown', event => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      if (!document.querySelector('dialog[open],.modal-backdrop.show,.detail-modal-backdrop.is-open,#guideBackdrop.is-open,#ppReleaseBackdrop')) openCommands();
      return;
    }
    if (event.key === 'Escape' && $('commandDialog').open) { event.preventDefault(); $('commandDialog').close(); return; }
  });

  async function reveal(id) {
    await setActiveView('dashboard');
    const section = $(id);
    if (!section) return;
    // An explicit navigation request also reveals a widget hidden in Appearance.
    if (id === 'yearActivity') document.documentElement.removeAttribute('data-hide-heatmap');
    section.open = true; section.querySelector('summary').focus(); section.scrollIntoView({ block: 'start' });
  }

  async function openProject(name) {
    state.projectRequest?.abort();
    const request = new AbortController(); state.projectRequest = request;
    $('projectTitle').textContent = name; $('projectContent').innerHTML = '<p role="status">Loading project history…</p>'; showProject();
    try {
      const response = await fetch(`/api/project-report?project=${encodeURIComponent(name)}`, { signal: request.signal });
      const report = await response.json();
      if (!response.ok || report.error) throw new Error(report.error || 'Project history could not load.');
      if (request.signal.aborted || !$('projectDialog').open) return;
      const sessions = [...report.sessions].reverse();
      const project = state.data?.projects.find(p => p.project_name === name);
      const songKey = project?.song_key || '';
      const displayLabel = project?.display_name || name;
      const first = sessions.at(-1)?.date;
      const last = sessions[0]?.date;
      const url = `/api/project-report/download?project=${encodeURIComponent(name)}`;
      $('projectContent').innerHTML = `
        <dl class="project-metrics"><div><dt>Total recorded</dt><dd>${fmt.dur(report.total_duration_seconds)}</dd></div><div><dt>Session entries</dt><dd>${report.session_count}</dd></div><div><dt>Category</dt><dd>${escape(project?.category_label || 'Uncategorized')}</dd></div></dl>
        <p class="project-hint">${first ? `${escape(first)} to ${escape(last)} · nearby sessions grouped using your tracking settings.` : 'No recorded sessions for this project.'}</p>
        <div class="project-controls"><button class="btn small is-primary" id="projectOpenLive" type="button">Open in Live</button>${songKey && (window.ProjectPage || window.CardSheet) ? '<button class="btn small" id="projectViewCard" type="button">Open project</button>' : ''}<a class="btn small subtle" href="${url}&format=csv" download>Export CSV</a><a class="btn small subtle" href="${url}&format=text" download>Export text</a></div>
        <div class="project-controls"><label>From date<input id="projectFrom" type="date" aria-label="Project history from date"></label><label>To date<input id="projectTo" type="date" aria-label="Project history to date"></label><button class="btn small" id="projectReset" type="button">Reset dates</button></div>
        <p class="project-hint" id="projectHistoryCount" role="status"></p><ol class="project-history" id="projectHistory"></ol>`;
      $('projectOpenLive').onclick = () => openInLive({ songKey, projectName: name, button: $('projectOpenLive'), label: displayLabel });
      const cardBtn = $('projectViewCard');
      if (cardBtn) {
        cardBtn.onclick = () => {
          $('projectDialog').close();
          setTimeout(() => { openProjectPageFromActivity(songKey, name); }, 0);
        };
      }
      function history() {
        const from = $('projectFrom').value; const to = $('projectTo').value;
        const visible = sessions.filter(session => (!from || session.date >= from) && (!to || session.date <= to));
        $('projectHistoryCount').textContent = from && to && from > to ? 'Choose a to date on or after the from date.' : `${visible.length} of ${sessions.length} entries · ${fmt.dur(visible.reduce((sum,s) => sum + s.duration_seconds,0))} shown`;
        $('projectHistory').innerHTML = visible.length ? visible.map(session => `<li><div class="project-session-head"><strong>${escape(session.date)}</strong><span>${escape(session.start_time)}–${escape(session.end_time)} · ${escape(session.duration)}</span></div><p class="project-session-notes">${escape(session.notes || 'No notes yet.')}</p><button type="button" class="btn small" data-project-notes="${sessions.indexOf(session)}">${session.notes ? 'Edit notes' : 'Add notes'}</button></li>`).join('') : '<li class="project-hint">No sessions in this date range.</li>';
      }
      $('projectFrom').onchange = history; $('projectTo').onchange = history;
      $('projectReset').onclick = () => { $('projectFrom').value = ''; $('projectTo').value = ''; history(); };
      $('projectHistory').onclick = event => {
        const button = event.target.closest('[data-project-notes]');
        if (!button) return;
        const session = sessions[Number(button.dataset.projectNotes)];
        $('projectDialog').close();
        setTimeout(() => {
          const activeSeconds = Object.fromEntries((session.session_entries || []).map(entry => [String(entry.id),entry.active_seconds || 0]));
          openNotesPopup({ sessionIds: session.session_ids, projectName: name, notes: report.notes || {}, todos: report.todos || {}, startTimes: report.start_times || {}, endTimes: report.end_times || {}, lastSeenTimes: report.last_seen_times || {}, activeSeconds });
          const observer = new MutationObserver(() => {
            if (!$('notesModal').classList.contains('show')) { observer.disconnect(); openProject(name); }
          });
          observer.observe($('notesModal'), { attributes:true, attributeFilter:['class'] });
        },0);
      };
      history();
    } catch (error) {
      if (error.name === 'AbortError') return;
      $('projectContent').innerHTML = '<p class="project-error" role="alert">Project history could not load. Check the dashboard connection.</p><button class="btn" id="projectRetry">Try again</button>';
      $('projectRetry').onclick = () => openProject(name);
    }
  }
  $('projectDialog').addEventListener('close', () => state.projectRequest?.abort());

  function yearHtml(data) {
    const today = new Date(); today.setHours(12,0,0,0);
    const start = addDays(today,-364); const padded = startOfWeek(start);
    const daily = dailySecondsByKey(data.year_daily || []);
    const max = Math.max(1,...daily.values());
    let cells = '';
    for (let day = new Date(padded); day <= today; day = addDays(day,1)) {
      const key = localDateKey(day); const seconds = daily.get(key) || 0;
      if (day < start) { cells += '<span aria-hidden="true"></span>'; continue; }
      const label = day.toLocaleDateString('en-US',{weekday:'long',month:'long',day:'numeric',year:'numeric'});
      cells += `<button class="year-cell" ${day.getTime() === today.getTime() ? 'aria-current="date"' : ''} type="button" data-year-date="${key}" title="${escape(label)} · ${fmt.dur(seconds)}" aria-label="${escape(label)}, ${fmt.dur(seconds)} recorded" style="--intensity:${100*seconds/max}%"></button>`;
    }
    const dateLabel = day => day.toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric'});
    return `<p class="project-hint">${escape(dateLabel(start))} – ${escape(dateLabel(today))} · rolling year</p><div class="year-legend"><span>${[...daily.values()].filter(v=>v>0).length} active days</span><span>Daily time · stronger accent means more · peak ${fmt.dur(max === 1 ? 0 : max)}</span></div><div class="year-scroll" tabindex="0" aria-label="Year activity, scroll horizontally"><div class="year-grid">${cells}</div></div><p class="project-hint" id="yearSelection" role="status">Hover or select a day to see its date and recorded time. Arrow keys move between days.</p><button class="btn small year-detail" id="hourlyActivity">Activity by hour</button> <button class="btn small" id="daySessions" hidden>View sessions</button>`;
  }
  function activityDetail(dateKey = '') {
    showActivity();
    const today = localDateKey(new Date());
    const oldest = localDateKey(addDays(dateFromKey(today),-364));
    if (dateKey && (dateKey < oldest || dateKey > today)) {
      $('activityContent').innerHTML = `<p class="project-hint">Hourly detail is available from ${escape(oldest)} through ${escape(today)}. The weekly totals and daily bars use the full recorded history.</p>`;
      return;
    }
    $('activityContent').innerHTML = dateKey ? `<p class="project-hint">${escape(dateKey)} · ${fmt.dur(dailySecondsByKey(state.data.year_daily).get(dateKey) || 0)} recorded</p><div id="hourlyMount"></div>` : '<div id="hourlyMount"></div>';
    renderActivityHeatmap(state.data.year_daily || [],state.data.year_hourly || [],$('hourlyMount'),dateKey);
  }

  function refreshStatus() {
    const summary = state.data?.summary;
    const status = $('sessionStatus'); const label = $('sessionStatusText'); const timer = $('sessionTimer');
    if (!summary) {
      if (state.unavailable) { status.dataset.state = 'unavailable'; label.textContent = 'Tracking status unavailable'; timer.hidden = true; }
      return;
    }
    if (state.unavailable || Date.now() - state.lastSuccess > 95000) {
      status.dataset.state = 'unavailable'; label.textContent = 'Tracking status unavailable';
    } else if (summary.tracking_paused) {
      status.dataset.state = 'paused'; label.textContent = 'Paused';
    } else if (summary.tracking_active && summary.live_session_last_seen_time && Date.now()/1000 - summary.live_session_last_seen_time <= 90) {
      status.dataset.state = 'live'; label.textContent = summary.live_project ? `Working on: ${summary.live_project}` : 'Tracking';
    } else if (summary.ableton_has_project || summary.ableton_running) {
      status.dataset.state = 'idle'; label.textContent = summary.ableton_has_project ? 'Idle' : 'Ableton open (no project)';
    } else { status.dataset.state = 'off'; label.textContent = 'Ableton not running'; }
    const decision = summary.tracking_status;
    if (decision?.message) {
      const fresh = decision.state !== 'tracking' || Date.now()/1000 <= decision.verified_until;
      label.textContent = fresh ? decision.message : 'Paused: cannot verify activity';
      status.dataset.state = fresh && summary.tracking_active ? 'live' : 'paused';
      status.title = [summary.tracking_policy, decision.source_error, summary.historical_precision].filter(Boolean).join(' ');
      status.setAttribute('aria-description',status.title);
    }
    const liveKey = summary.tracking_active && summary.live_song_key;
    label.onclick = liveKey ? () => openProjectPageFromActivity(liveKey, summary.live_project) : null;
    if (liveKey) { label.tabIndex=0; label.setAttribute('role','button'); }
    else { label.removeAttribute('tabindex'); label.removeAttribute('role'); }
    label.onkeydown = e => { if (liveKey && ['Enter',' '].includes(e.key)) { e.preventDefault(); label.click(); } };
    timer.hidden = !summary.live_project || !Number.isFinite(summary.live_session_recorded_seconds);
    timer.textContent = `${clock(summary.live_session_recorded_seconds)} recorded`;
    timer.title = 'Recorded active time in the current session. Updates when the tracker records activity; pauses and idle time are excluded.';
  }
  function acceptData(data) {
    if (!data?.summary) { state.unavailable = true; refreshStatus(); return; }
    state.data = data; state.lastSuccess = Date.now(); state.unavailable = false; refreshStatus();
    if (data.summary.live_song_key !== undefined) {
      window.__liveSongKey = data.summary.live_song_key || '';
      window.Board?.syncLiveSongKey?.(window.__liveSongKey);
    }
  }
  function render(data) {
    acceptData(data);
    const root = $('appDashboard');
    root.querySelectorAll('.overview-disclosure').forEach((section,index) => {
      const key = section.id || `existing-${index}`;
      if (state.openSections.has(key)) section.open = true;
      section.addEventListener('toggle', () => section.open ? state.openSections.add(key) : state.openSections.delete(key));
    });
    const container = document.createElement('div');
    container.innerHTML = `<details class="optional-section" id="yearActivity" ${state.openSections.has('yearActivity') ? 'open' : ''}><summary>Year activity <small>Recorded time by day</small></summary>${yearHtml(data)}</details>`;
    root.insertBefore(container, $('detailModal'));
    container.querySelectorAll('details').forEach(section => section.addEventListener('toggle', () => {
      if (section.open) state.openSections.add(section.id); else state.openSections.delete(section.id);
      if (section.open && section.id === 'yearActivity') { const scroll = section.querySelector('.year-scroll'); scroll.scrollLeft = scroll.scrollWidth; }
    }));
    $('hourlyActivity').onclick = () => activityDetail();
    const yearButtons = [...container.querySelectorAll('[data-year-date]')];
    yearButtons.forEach((button,index) => {
      button.tabIndex = index === yearButtons.length-1 ? 0 : -1;
      const describe=()=>{ $('yearSelection').textContent = button.getAttribute('aria-label'); };
      button.onpointerenter=button.onfocus=describe;
      button.onclick=()=>{
        describe();
        const day=button.dataset.yearDate;
        $('daySessions').hidden=false;
        $('daySessions').textContent='Sessions · '+day;
        $('daySessions').onclick=()=>Studio.selectPeriod(day,day);
      };
      button.onkeydown = event => {
        const direction = {ArrowLeft:-7,ArrowRight:7,ArrowUp:-1,ArrowDown:1,Home:-index,End:yearButtons.length-1-index}[event.key];
        if (direction === undefined) return;
        event.preventDefault(); const next = yearButtons[Math.min(Math.max(index+direction,0),yearButtons.length-1)];
        button.tabIndex = -1; next.tabIndex = 0; next.focus(); next.click();
      };
    });
    root.querySelectorAll('[data-activity-date]').forEach(button => button.onclick = event => { event.stopPropagation(); activityDetail(button.dataset.activityDate); });
  }
  document.addEventListener('click', event => {
    const project = event.target.closest('[data-open-project]');
    if (project) { openProjectCard(decodeURIComponent(project.dataset.openProject)); return; }
    const disclosureLink = event.target.closest('details .project-link[data-project-name]');
    if (disclosureLink) openProjectCard(decodeURIComponent(disclosureLink.dataset.projectName));
  });

  // Existing dialogs share the same keyboard containment and restore their trigger.
  let legacyOrigin = null; let activeLegacyEl = null;
  document.addEventListener('click', event => { if (!legacy()) state.trigger = event.target.closest('button,a,summary,[tabindex="0"]') || document.activeElement; }, true);
  document.addEventListener('keydown', event => { if (!legacy() && (event.key === 'Enter' || event.key === ' ')) state.trigger = document.activeElement; }, true);
  const legacy = () => document.querySelector("#modal.show") || [...document.querySelectorAll('.modal-backdrop.show,.detail-modal-backdrop.is-open')].at(-1) || null;
  const observer = new MutationObserver(records => {
    if (!records.some(record => record.type === 'childList' || record.attributeName === 'class')) return;
    const current = legacy();
    if (current === activeLegacyEl) return;
    if (!activeLegacyEl && current) legacyOrigin = state.trigger;
    const pageEl = document.querySelector('.page');
    const subEls = document.querySelectorAll('.intro,.mark,#appSettings,#appBoard,#appProject,#historyView,#sessionTools,#appDashboard > :not(.detail-modal-backdrop)');
    if (current && pageEl && current.closest('.page')) {
      [...document.body.children].forEach(el => { el.inert = el !== pageEl; });
      pageEl.inert = false;
      subEls.forEach(el => { el.inert = true; });
    } else if (current) {
      [...document.body.children].forEach(el => { el.inert = el !== current; });
      current.inert = false;
      subEls.forEach(el => { el.inert = false; });
    } else {
      [...document.body.children].forEach(el => { el.inert = false; });
      subEls.forEach(el => { el.inert = false; });
    }
    const wasOpen = Boolean(activeLegacyEl);
    activeLegacyEl = current;
    if (wasOpen && !current) { focusBack(legacyOrigin); lastETag = null; }
  });
  observer.observe(document.body,{subtree:true,attributes:true,attributeFilter:['class'],childList:true});
  document.addEventListener('keydown', event => {
    if (event.key !== 'Tab' || !legacy()) return;
    const elements = [...legacy().querySelectorAll('button:not(:disabled),input:not(:disabled),textarea:not(:disabled),select:not(:disabled),a[href],[tabindex="0"]')].filter(el=>el.getClientRects().length);
    if (!elements.length) return;
    const first = elements[0]; const last = elements.at(-1);
    if (event.shiftKey && (document.activeElement === first || !legacy().contains(document.activeElement))) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && (document.activeElement === last || !legacy().contains(document.activeElement))) { event.preventDefault(); first.focus(); }
  });
  setInterval(refreshStatus,1000);
  return {addRevealButton,render,acceptData,isEditing,isDashboardInteracting,refreshStatus,openProject,openInLive,activityDetail,connectionFailed:()=>{state.unavailable=true;refreshStatus();}};
})();
