/* Monthly Studio Rewind dialog and shareable PNG generator. */
(() => {
  'use strict';

  const NOISE_NAMES = new Set([
    '', 'untitled', 'untitled project', 'save', 'menu',
    'message manager_popup', 'input config', 'save synplant patch', 'bounce...',
  ]);

  const GRADIENTS = [
    ['#83d6ea', '#5a1fd6'],
    ['#fff6c9', '#bdb585'],
    ['#ffe03a', '#ff2a12'],
    ['#2fe59a', '#0b8f86'],
    ['#ffb7cf', '#c2255c'],
    ['#c7d2e0', '#3f4d63'],
    ['#ffc48a', '#7a3b1e'],
    ['#a5f0c5', '#2456c7'],
  ];

  const state = {
    dialog: null,
    history: [],
    studio: null,
    monthKey: '',
    months: [],
    posterTone: 'dark',
    loading: false,
    error: '',
    requestToken: 0,
    previousFocus: null,
    coverCache: new Map(),
  };

  function esc(value) {
    if (typeof window.escapeHtml === 'function') return window.escapeHtml(value);
    return String(value ?? '').replace(/[&<>"']/g, ch => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[ch]));
  }

  function notify(msg) {
    if (typeof window.toast === 'function') window.toast(msg);
  }

  function localMonthKey(tsSec) {
    const d = new Date(tsSec * 1000);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  }

  function localDateKey(tsSec) {
    const d = new Date(tsSec * 1000);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function currentMonthKey() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  }

  function formatMonthLabel(monthKey) {
    const [year, month] = String(monthKey).split('-').map(Number);
    return new Date(year, (month || 1) - 1, 1, 12).toLocaleDateString('en-US', {
      month: 'long',
      year: 'numeric',
    });
  }

  function formatDuration(seconds) {
    const s = Math.max(0, Number(seconds) || 0);
    if (!s) return '0m';
    if (s < 60) return '<1m';
    const totalMins = Math.floor(s / 60);
    const h = Math.floor(totalMins / 60);
    const m = totalMins % 60;
    return h > 0 ? `${h}h ${m}m` : `${m}m`;
  }

  function formatHourLabel(hour) {
    const h12 = hour % 12 === 0 ? 12 : hour % 12;
    const next = (hour + 1) % 24;
    const n12 = next % 12 === 0 ? 12 : next % 12;
    const a1 = hour < 12 ? 'AM' : 'PM';
    const a2 = next < 12 ? 'AM' : 'PM';
    return a1 === a2 ? `${h12}–${n12} ${a1}` : `${h12} ${a1}–${n12} ${a2}`;
  }

  function formatSessionStamp(tsSec) {
    const d = new Date(tsSec * 1000);
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) +
      ' · ' +
      d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  }

  function isNoiseRow(row) {
    const name = String(row?.title || '').trim().toLowerCase();
    const file = String(row?.file || '').trim().toLowerCase();
    return NOISE_NAMES.has(name) || NOISE_NAMES.has(file) || name.startsWith('untitled');
  }

  function listMonths(history) {
    const nowMonth = currentMonthKey();
    let minMonth = nowMonth;
    for (const row of history) {
      if (!row?.start) continue;
      const m = localMonthKey(row.start);
      if (m < minMonth) minMonth = m;
    }
    const [minY, minM] = minMonth.split('-').map(Number);
    const [maxY, maxM] = nowMonth.split('-').map(Number);
    const months = [];
    let y = minY;
    let m = minM;
    while (y < maxY || (y === maxY && m <= maxM)) {
      months.push(`${y}-${String(m).padStart(2, '0')}`);
      m += 1;
      if (m > 12) { m = 1; y += 1; }
    }
    return months;
  }

  function allocateHourBuckets(row, monthStartMs, monthEndMs, hourTotals) {
    const activeSec = Number(row.seconds) || 0;
    if (activeSec <= 0 || !row.start) return;
    const startMs = row.start * 1000;
    let endMs = row.end && row.end > row.start ? row.end * 1000 : startMs + activeSec * 1000;
    if (endMs <= startMs) endMs = startMs + 1000;
    const spanMs = endMs - startMs;

    let cursor = Math.max(startMs, monthStartMs);
    const stop = Math.min(endMs, monthEndMs);
    while (cursor < stop) {
      const dt = new Date(cursor);
      const nextHour = new Date(
        dt.getFullYear(), dt.getMonth(), dt.getDate(), dt.getHours() + 1, 0, 0, 0
      ).getTime();
      const sliceEnd = Math.min(stop, nextHour);
      const sliceSec = activeSec * ((sliceEnd - cursor) / spanMs);
      hourTotals[dt.getHours()] += sliceSec;
      cursor = sliceEnd;
    }
  }

  function computeRewind(monthKey) {
    const history = state.history || [];
    const studioProjects = state.studio?.projects || [];
    const studioToday = state.studio?.today || localDateKey(Date.now() / 1000);
    const studioByKey = new Map(studioProjects.map(p => [p.key, p]));

    const [year, month] = monthKey.split('-').map(Number);
    const monthStartMs = new Date(year, month - 1, 1, 0, 0, 0, 0).getTime();
    const monthEndMs = new Date(year, month, 1, 0, 0, 0, 0).getTime();

    const monthRows = [];
    const earliestByKey = new Map();
    let earliestHistoryMonth = '';
    let lastActiveMonth = '';

    for (const row of history) {
      if (!row?.start) continue;
      const rowMonth = localMonthKey(row.start);
      const sec = Number(row.seconds) || 0;
      if (sec > 0 && (!lastActiveMonth || rowMonth > lastActiveMonth)) {
        lastActiveMonth = rowMonth;
      }
      if (!isNoiseRow(row)) {
        if (!earliestHistoryMonth || rowMonth < earliestHistoryMonth) {
          earliestHistoryMonth = rowMonth;
        }
        const prev = earliestByKey.get(row.key);
        if (prev === undefined || row.start < prev) {
          earliestByKey.set(row.key, row.start);
        }
      }
      if (rowMonth === monthKey) {
        monthRows.push(row);
      }
    }

    const activeDays = new Set();
    const hourTotals = new Array(24).fill(0);
    const songMap = new Map();
    let totalSeconds = 0;
    let sessionCount = 0;
    let longestSession = null;

    for (const row of monthRows) {
      const sec = Number(row.seconds) || 0;
      totalSeconds += sec;
      if (sec > 0) {
        sessionCount += 1;
        activeDays.add(localDateKey(row.start));
        allocateHourBuckets(row, monthStartMs, monthEndMs, hourTotals);
        if (!longestSession || sec > longestSession.seconds) {
          const proj = studioByKey.get(row.key);
          longestSession = {
            seconds: sec,
            start: row.start,
            title: proj?.title || row.title || 'Untitled',
          };
        }
      }
      const key = row.key || ('raw:' + (row.file || ''));
      const proj = studioByKey.get(key);
      const existing = songMap.get(key) || {
        key,
        title: proj?.title || row.title || 'Untitled',
        seconds: 0,
        sessions: 0,
        noise: isNoiseRow(row),
        project: proj || null,
      };
      existing.seconds += sec;
      if (sec > 0) existing.sessions += 1;
      songMap.set(key, existing);
    }

    const allSongs = [...songMap.values()].filter(s => s.seconds > 0).sort((a, b) => b.seconds - a.seconds);
    const namedSongs = allSongs.filter(s => !s.noise);
    const rankedSongs = namedSongs.length ? namedSongs : allSongs;
    const topSong = rankedSongs[0] || null;
    const topSongs = rankedSongs.slice(0, 3);

    let peakHour = null;
    let peakHourSeconds = 0;
    hourTotals.forEach((sec, hr) => {
      if (sec > peakHourSeconds) {
        peakHourSeconds = sec;
        peakHour = hr;
      }
    });

    // Milestones: only include started / finished when the underlying evidence is reliable.
    const startedReliable = Boolean(earliestHistoryMonth && earliestHistoryMonth < monthKey);
    const startedSongs = [];
    if (startedReliable) {
      for (const [key, firstStart] of earliestByKey.entries()) {
        if (localMonthKey(firstStart) !== monthKey) continue;
        const proj = studioByKey.get(key);
        if (proj?.kind === 'Sample pack') continue;
        startedSongs.push({ key, title: proj?.title || songMap.get(key)?.title || key });
      }
      for (const proj of studioProjects) {
        if (!proj.planned || !proj.planned_at || proj.kind === 'Sample pack') continue;
        if (!earliestByKey.has(proj.key) && localMonthKey(proj.planned_at) === monthKey) {
          startedSongs.push({ key: proj.key, title: proj.title });
        }
      }
    }

    const finishedProjects = studioProjects.filter(
      p => (p.stage === 'released' || p.shelf === 'Finished') && p.kind !== 'Sample pack'
    );
    const undatedFinished = finishedProjects.filter(p => !p.release_info?.release_date);
    const finishedInMonth = finishedProjects.filter(p => {
      const rd = p.release_info?.release_date || '';
      return rd.startsWith(`${monthKey}-`) && (p.stage === 'released' || rd <= studioToday);
    });
    const finishedReliable = finishedInMonth.length > 0 || (finishedProjects.length > 0 && undatedFinished.length === 0);

    return {
      monthKey,
      monthLabel: formatMonthLabel(monthKey),
      totalSeconds,
      sessionCount,
      activeDays: activeDays.size,
      topSong,
      topSongs,
      peakHour,
      peakHourSeconds,
      longestSession,
      lastActiveMonth,
      milestones: {
        startedReliable,
        startedCount: startedSongs.length,
        startedSample: startedSongs[0]?.title || '',
        finishedReliable,
        finishedCount: finishedInMonth.length,
        finishedSample: finishedInMonth[0]?.title || '',
      },
    };
  }

  function coverGradientColors(key) {
    let hash = 0;
    for (const ch of String(key ?? '')) hash = (hash * 31 + ch.codePointAt(0)) >>> 0;
    return GRADIENTS[hash % GRADIENTS.length];
  }

  function loadCoverImage(song) {
    const coverVer = song?.project?.release_info?.cover;
    if (!song?.key || !coverVer) return Promise.resolve(null);
    const url = `/api/cover?key=${encodeURIComponent(song.key)}&v=${encodeURIComponent(coverVer)}`;
    if (state.coverCache.has(url)) return state.coverCache.get(url);
    const promise = new Promise(resolve => {
      const img = new Image();
      const timer = setTimeout(() => resolve(null), 2000);
      img.onload = () => { clearTimeout(timer); resolve(img); };
      img.onerror = () => { clearTimeout(timer); resolve(null); };
      img.src = url;
    });
    state.coverCache.set(url, promise);
    return promise;
  }

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    if (typeof ctx.roundRect === 'function') {
      ctx.roundRect(x, y, w, h, r);
      return;
    }
    const radius = Math.min(r, w / 2, h / 2);
    ctx.moveTo(x + radius, y);
    ctx.arcTo(x + w, y, x + w, y + h, radius);
    ctx.arcTo(x + w, y + h, x, y + h, radius);
    ctx.arcTo(x, y + h, x, y, radius);
    ctx.arcTo(x, y, x + w, y, radius);
    ctx.closePath();
  }

  function fitText(ctx, text, maxWidth) {
    const str = String(text ?? '');
    if (ctx.measureText(str).width <= maxWidth) return str;
    let out = str;
    while (out.length > 1 && ctx.measureText(out + '…').width > maxWidth) {
      out = out.slice(0, -1);
    }
    return out + '…';
  }

  function drawPoster(canvas, data, coverImg) {
    const W = 1080;
    const H = 1350;
    if (canvas.width !== W) canvas.width = W;
    if (canvas.height !== H) canvas.height = H;
    const ctx = canvas.getContext('2d');
    const isDark = state.posterTone === 'dark';

    const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() ||
      (isDark ? '#82b4ff' : '#2563b8');
    const palette = isDark ? {
      bg: '#16181c',
      card: '#21242a',
      border: '#343942',
      ink: '#f3f5f8',
      ink2: '#b8c0cc',
      ink3: '#8892a0',
      track: '#2e333c',
    } : {
      bg: '#f3f4f6',
      card: '#ffffff',
      border: '#dce0e6',
      ink: '#25282d',
      ink2: '#454c57',
      ink3: '#606874',
      track: '#e5e8ed',
    };

    const fontSans = '-apple-system, BlinkMacSystemFont, "SF Pro Display", "Segoe UI", sans-serif';
    const fontMono = '"SF Mono", SFMono-Regular, ui-monospace, Menlo, monospace';

    ctx.fillStyle = palette.bg;
    ctx.fillRect(0, 0, W, H);

    // Subtle top accent wash
    const wash = ctx.createRadialGradient(W * 0.85, 90, 20, W * 0.85, 90, 620);
    wash.addColorStop(0, isDark ? 'rgba(130, 180, 255, 0.16)' : 'rgba(37, 99, 184, 0.10)');
    wash.addColorStop(1, 'transparent');
    ctx.fillStyle = wash;
    ctx.fillRect(0, 0, W, H);

    const pad = 72;
    const innerW = W - pad * 2;

    // Top eyebrow + month title + waveform icon
    ctx.fillStyle = accent;
    ctx.font = `700 24px ${fontSans}`;
    ctx.fillText('STUDIO REWIND', pad, 108);

    const barHeights = [14, 28, 42, 28, 14];
    barHeights.forEach((bh, i) => {
      ctx.fillStyle = accent;
      roundRect(ctx, W - pad - 52 + i * 11, 98 - bh / 2, 6, bh, 3);
      ctx.fill();
    });

    ctx.fillStyle = palette.ink;
    ctx.font = `700 58px ${fontSans}`;
    ctx.fillText(data.monthLabel, pad, 178);

    // Hero card: Total active time
    const heroY = 224;
    const heroH = 244;
    ctx.fillStyle = palette.card;
    ctx.strokeStyle = palette.border;
    ctx.lineWidth = 2;
    roundRect(ctx, pad, heroY, innerW, heroH, 28);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = palette.ink3;
    ctx.font = `700 22px ${fontSans}`;
    ctx.fillText('TOTAL ACTIVE TIME', pad + 40, heroY + 58);

    ctx.fillStyle = palette.ink;
    ctx.font = `700 96px ${fontSans}`;
    ctx.fillText(formatDuration(data.totalSeconds), pad + 40, heroY + 162);

    ctx.fillStyle = palette.ink2;
    ctx.font = `500 26px ${fontSans}`;
    const daysText = `${data.activeDays} active ${data.activeDays === 1 ? 'day' : 'days'}`;
    const sessText = `${data.sessionCount} ${data.sessionCount === 1 ? 'session' : 'sessions'}`;
    ctx.fillText(`${sessText}  ·  ${daysText}`, pad + 40, heroY + 208);

    // Most worked song card
    const songY = heroY + heroH + 26;
    const songH = 216;
    ctx.fillStyle = palette.card;
    roundRect(ctx, pad, songY, innerW, songH, 28);
    ctx.fill();
    ctx.stroke();

    const artSize = 144;
    const artX = pad + 36;
    const artY = songY + 36;
    ctx.save();
    roundRect(ctx, artX, artY, artSize, artSize, 20);
    ctx.clip();
    if (coverImg && coverImg.naturalWidth && coverImg.naturalHeight) {
      const side = Math.min(coverImg.naturalWidth, coverImg.naturalHeight);
      const sx = (coverImg.naturalWidth - side) / 2;
      const sy = (coverImg.naturalHeight - side) / 2;
      ctx.drawImage(coverImg, sx, sy, side, side, artX, artY, artSize, artSize);
    } else {
      const [c1, c2] = coverGradientColors(data.topSong?.key || data.monthKey);
      const grad = ctx.createLinearGradient(artX, artY, artX + artSize, artY + artSize);
      grad.addColorStop(0, c1);
      grad.addColorStop(1, c2);
      ctx.fillStyle = grad;
      ctx.fillRect(artX, artY, artSize, artSize);
      if (data.topSong) {
        ctx.fillStyle = 'rgba(255,255,255,0.92)';
        ctx.font = `700 58px ${fontSans}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(data.topSong.title.slice(0, 1).toUpperCase(), artX + artSize / 2, artY + artSize / 2 + 2);
        ctx.textAlign = 'left';
        ctx.textBaseline = 'alphabetic';
      }
    }
    ctx.restore();

    const textX = artX + artSize + 34;
    const textMaxW = pad + innerW - 36 - textX;
    ctx.fillStyle = palette.ink3;
    ctx.font = `700 20px ${fontSans}`;
    ctx.fillText('MOST WORKED SONG', textX, songY + 66);

    ctx.fillStyle = palette.ink;
    ctx.font = `700 42px ${fontSans}`;
    ctx.fillText(fitText(ctx, data.topSong ? data.topSong.title : '—', textMaxW), textX, songY + 124);

    ctx.fillStyle = palette.ink2;
    ctx.font = `500 25px ${fontSans}`;
    if (data.topSong && data.totalSeconds > 0) {
      const pct = Math.max(1, Math.round((data.topSong.seconds / data.totalSeconds) * 100));
      ctx.fillText(`${formatDuration(data.topSong.seconds)}  ·  ${pct}% of month`, textX, songY + 168);
    } else {
      ctx.fillText('No named songs logged', textX, songY + 168);
    }

    // Two stat cards: Peak hour + Longest session
    const rowY = songY + songH + 26;
    const gap = 24;
    const colW = (innerW - gap) / 2;
    const statH = 204;

    const drawMiniCard = (x, label, value, sub) => {
      ctx.fillStyle = palette.card;
      ctx.strokeStyle = palette.border;
      roundRect(ctx, x, rowY, colW, statH, 24);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = palette.ink3;
      ctx.font = `700 20px ${fontSans}`;
      ctx.fillText(label, x + 32, rowY + 52);

      ctx.fillStyle = palette.ink;
      ctx.font = `700 38px ${fontSans}`;
      ctx.fillText(fitText(ctx, value, colW - 64), x + 32, rowY + 114);

      ctx.fillStyle = palette.ink2;
      ctx.font = `500 22px ${fontSans}`;
      ctx.fillText(fitText(ctx, sub, colW - 64), x + 32, rowY + 160);
    };

    drawMiniCard(
      pad,
      'PEAK HOUR',
      data.peakHour !== null ? formatHourLabel(data.peakHour) : '—',
      data.peakHour !== null ? `${formatDuration(data.peakHourSeconds)} in this hour` : 'No hourly data'
    );

    drawMiniCard(
      pad + colW + gap,
      'LONGEST SESSION',
      data.longestSession ? formatDuration(data.longestSession.seconds) : '—',
      data.longestSession ? data.longestSession.title : 'No sessions'
    );

    // Bottom section: Top tracks or Milestones
    let cursorY = rowY + statH + 26;
    const hasMilestones =
      (data.milestones.startedReliable && data.milestones.startedCount > 0) ||
      (data.milestones.finishedReliable && data.milestones.finishedCount > 0);

    if (data.topSongs.length > 0) {
      const listH = hasMilestones ? 246 : 318;
      ctx.fillStyle = palette.card;
      ctx.strokeStyle = palette.border;
      roundRect(ctx, pad, cursorY, innerW, listH, 24);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = palette.ink3;
      ctx.font = `700 20px ${fontSans}`;
      ctx.fillText('TOP PROJECTS', pad + 32, cursorY + 48);

      const maxSongSec = data.topSongs[0].seconds || 1;
      const rowStep = hasMilestones ? 56 : 74;
      data.topSongs.forEach((song, idx) => {
        const y = cursorY + 96 + idx * rowStep;
        ctx.fillStyle = palette.ink3;
        ctx.font = `600 22px ${fontMono}`;
        ctx.fillText(`0${idx + 1}`, pad + 32, y);

        ctx.fillStyle = palette.ink;
        ctx.font = `600 25px ${fontSans}`;
        ctx.fillText(fitText(ctx, song.title, innerW - 240), pad + 82, y);

        ctx.fillStyle = palette.ink2;
        ctx.font = `600 23px ${fontMono}`;
        ctx.textAlign = 'right';
        ctx.fillText(formatDuration(song.seconds), pad + innerW - 32, y);
        ctx.textAlign = 'left';

        const barY = y + 14;
        const barW = innerW - 114;
        ctx.fillStyle = palette.track;
        roundRect(ctx, pad + 82, barY, barW, 7, 4);
        ctx.fill();
        ctx.fillStyle = accent;
        roundRect(ctx, pad + 82, barY, Math.max(10, barW * (song.seconds / maxSongSec)), 7, 4);
        ctx.fill();
      });
      cursorY += listH + 22;
    }

    if (hasMilestones) {
      const parts = [];
      if (data.milestones.startedReliable && data.milestones.startedCount > 0) {
        parts.push(`${data.milestones.startedCount} started`);
      }
      if (data.milestones.finishedReliable && data.milestones.finishedCount > 0) {
        parts.push(`${data.milestones.finishedCount} finished`);
      }
      ctx.fillStyle = palette.ink2;
      ctx.font = `600 24px ${fontSans}`;
      ctx.fillText(`Milestones: ${parts.join('  ·  ')}`, pad, cursorY + 30);
    }

    // Footer
    ctx.fillStyle = palette.ink3;
    ctx.font = `500 22px ${fontSans}`;
    ctx.fillText('AbletonTracker', pad, H - 52);
    ctx.textAlign = 'right';
    ctx.fillText(data.monthKey, W - pad, H - 52);
    ctx.textAlign = 'left';
  }

  async function renderPoster(data) {
    const canvas = state.dialog?.querySelector('#rewindCanvas');
    if (!canvas) return;
    drawPoster(canvas, data, null);
    if (!data.topSong) return;
    const token = state.requestToken;
    const activeMonth = state.monthKey;
    const img = await loadCoverImage(data.topSong);
    if (img && token === state.requestToken && state.monthKey === activeMonth && state.dialog?.open) {
      drawPoster(canvas, data, img);
    }
  }

  function renderDialog() {
    const body = state.dialog?.querySelector('#rewindBody');
    if (!body) return;

    if (state.loading) {
      body.innerHTML = '<div class="rewind-status" role="status">Building Studio Rewind…</div>';
      return;
    }
    if (state.error) {
      body.innerHTML = `<div class="rewind-status" role="alert"><p>${esc(state.error)}</p><button class="btn small" type="button" id="rewindRetry">Try again</button></div>`;
      body.querySelector('#rewindRetry').onclick = () => loadAndRender();
      return;
    }

    const data = computeRewind(state.monthKey);
    const monthIndex = state.months.indexOf(state.monthKey);
    const canPrev = monthIndex > 0;
    const canNext = monthIndex >= 0 && monthIndex < state.months.length - 1;
    const hasData = data.totalSeconds > 0;
    const canCopy = Boolean(navigator.clipboard?.write && window.ClipboardItem);

    const milestoneItems = [];
    if (data.milestones.startedReliable && data.milestones.startedCount > 0) {
      milestoneItems.push({
        label: 'Songs started',
        value: String(data.milestones.startedCount),
        sub: data.milestones.startedCount === 1 ? data.milestones.startedSample : 'First tracked this month',
      });
    }
    if (data.milestones.finishedReliable && data.milestones.finishedCount > 0) {
      milestoneItems.push({
        label: 'Songs finished',
        value: String(data.milestones.finishedCount),
        sub: data.milestones.finishedCount === 1 ? data.milestones.finishedSample : 'Dated releases in month',
      });
    }

    body.innerHTML = `
      <div class="rewind-toolbar">
        <div class="rewind-month-nav">
          <button class="btn small" type="button" id="rewindPrevMonth" aria-label="Previous month" ${canPrev ? '' : 'disabled'}>‹</button>
          <select class="rewind-month-select" id="rewindMonthSelect" aria-label="Select month">
            ${state.months.map(m => `<option value="${esc(m)}" ${m === state.monthKey ? 'selected' : ''}>${esc(formatMonthLabel(m))}</option>`).join('')}
          </select>
          <button class="btn small" type="button" id="rewindNextMonth" aria-label="Next month" ${canNext ? '' : 'disabled'}>›</button>
        </div>
        <div class="rewind-actions">
          <div class="rewind-tone-group" role="group" aria-label="Card theme">
            <button class="rewind-tone-btn ${state.posterTone === 'dark' ? 'is-active' : ''}" type="button" data-rewind-tone="dark">Dark</button>
            <button class="rewind-tone-btn ${state.posterTone === 'light' ? 'is-active' : ''}" type="button" data-rewind-tone="light">Light</button>
          </div>
          ${canCopy ? `<button class="btn small" type="button" id="rewindCopy" ${hasData ? '' : 'disabled'}>Copy image</button>` : ''}
          <button class="btn small is-primary" type="button" id="rewindDownload" ${hasData ? '' : 'disabled'}>Download PNG</button>
        </div>
      </div>
      ${hasData ? `
        <div class="rewind-layout">
          <div class="rewind-summary">
            <div class="rewind-hero">
              <div class="rewind-kicker">${esc(data.monthLabel)}</div>
              <div class="rewind-hero-value">${esc(formatDuration(data.totalSeconds))}</div>
              <div class="rewind-hero-meta">${data.sessionCount} ${data.sessionCount === 1 ? 'session' : 'sessions'} · ${data.activeDays} active ${data.activeDays === 1 ? 'day' : 'days'}</div>
            </div>
            <div class="rewind-stats">
              <div class="rewind-stat rewind-stat--wide">
                <div class="rewind-stat-label">Most worked song</div>
                <div class="rewind-stat-value">${esc(data.topSong ? data.topSong.title : '—')}</div>
                <div class="rewind-stat-sub">${data.topSong ? `${formatDuration(data.topSong.seconds)} · ${Math.max(1, Math.round((data.topSong.seconds / data.totalSeconds) * 100))}% of month` : 'No named songs recorded'}</div>
              </div>
              <div class="rewind-stat">
                <div class="rewind-stat-label">Peak hour</div>
                <div class="rewind-stat-value">${data.peakHour !== null ? esc(formatHourLabel(data.peakHour)) : '—'}</div>
                <div class="rewind-stat-sub">${data.peakHour !== null ? `${formatDuration(data.peakHourSeconds)} logged` : 'No hourly data'}</div>
              </div>
              <div class="rewind-stat">
                <div class="rewind-stat-label">Longest session</div>
                <div class="rewind-stat-value">${data.longestSession ? esc(formatDuration(data.longestSession.seconds)) : '—'}</div>
                <div class="rewind-stat-sub">${data.longestSession ? esc(`${data.longestSession.title} · ${formatSessionStamp(data.longestSession.start)}`) : 'No sessions'}</div>
              </div>
              ${milestoneItems.map(item => `
                <div class="rewind-stat">
                  <div class="rewind-stat-label">${esc(item.label)}</div>
                  <div class="rewind-stat-value">${esc(item.value)}</div>
                  <div class="rewind-stat-sub">${esc(item.sub)}</div>
                </div>
              `).join('')}
            </div>
            ${data.topSongs.length > 1 ? `
              <div class="rewind-top-songs">
                <div class="rewind-stat-label">Top projects</div>
                ${data.topSongs.map((song, i) => `
                  <div class="rewind-song-row">
                    <span class="rewind-song-rank">0${i + 1}</span>
                    <span class="rewind-song-title">${esc(song.title)}</span>
                    <span class="rewind-song-time">${esc(formatDuration(song.seconds))}</span>
                  </div>
                `).join('')}
              </div>
            ` : ''}
          </div>
          <div class="rewind-preview-col">
            <canvas class="rewind-canvas" id="rewindCanvas" width="1080" height="1350" aria-label="Shareable Studio Rewind card for ${esc(data.monthLabel)}"></canvas>
            <span class="rewind-preview-caption">1080 × 1350 shareable card</span>
          </div>
        </div>
      ` : `
        <div class="rewind-empty">
          <strong>No active studio time in ${esc(data.monthLabel)}</strong>
          <span>Open Ableton Live to track sessions, or pick another month above.</span>
          ${data.lastActiveMonth && data.lastActiveMonth !== state.monthKey
            ? `<button class="btn small" type="button" id="rewindJumpLast">Jump to ${esc(formatMonthLabel(data.lastActiveMonth))}</button>`
            : ''}
        </div>
      `}
    `;

    body.querySelector('#rewindPrevMonth')?.addEventListener('click', () => {
      if (canPrev) { state.monthKey = state.months[monthIndex - 1]; renderDialog(); }
    });
    body.querySelector('#rewindNextMonth')?.addEventListener('click', () => {
      if (canNext) { state.monthKey = state.months[monthIndex + 1]; renderDialog(); }
    });
    body.querySelector('#rewindMonthSelect')?.addEventListener('change', event => {
      state.monthKey = event.target.value;
      renderDialog();
    });
    body.querySelector('#rewindJumpLast')?.addEventListener('click', () => {
      state.monthKey = data.lastActiveMonth;
      renderDialog();
    });
    body.querySelectorAll('[data-rewind-tone]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.posterTone = btn.dataset.rewindTone === 'light' ? 'light' : 'dark';
        renderDialog();
      });
    });

    if (hasData) {
      renderPoster(data);
      body.querySelector('#rewindDownload')?.addEventListener('click', () => downloadPoster(data));
      body.querySelector('#rewindCopy')?.addEventListener('click', copyPoster);
    }
  }

  async function downloadPoster(data) {
    const canvas = state.dialog?.querySelector('#rewindCanvas');
    if (!canvas) return;
    if(window.pywebview){
      const button=state.dialog.querySelector('#rewindDownload');
      button.disabled=true;
      try {
        const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
        const response=await fetch('/api/rewind-image',{method:'POST',body:blob,headers:{'X-Rewind-Month':data.monthKey}});
        if(!response.ok)throw Error();
        button.textContent='Saved in Downloads';
      }catch{button.textContent='Save failed · retry'}
      finally{button.disabled=false}
      return;
    }
    const link = document.createElement('a');
    link.download = `studio-rewind-${data.monthKey}.png`;
    link.href = canvas.toDataURL('image/png');
    document.body.appendChild(link);
    link.click();
    link.remove();
    notify(`Saved studio-rewind-${data.monthKey}.png`);
  }

  async function copyPoster() {
    const canvas = state.dialog?.querySelector('#rewindCanvas');
    if (!canvas || !navigator.clipboard?.write || !window.ClipboardItem) return;
    try {
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
      if (!blob) throw new Error('Image unavailable');
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      notify('Studio Rewind image copied');
    } catch {
      notify('Could not copy image — use Download PNG');
    }
  }

  function ensureDialog() {
    if (state.dialog) return state.dialog;
    const dialog = document.createElement('dialog');
    dialog.id = 'rewindDialog';
    dialog.className = 'warm-dialog rewind-dialog';
    dialog.setAttribute('aria-labelledby', 'rewindTitle');
    dialog.innerHTML = `
      <div class="warm-dialog-head">
        <div>
          <h3 id="rewindTitle">Studio Rewind</h3>
          <p class="project-hint">Monthly studio summary &amp; shareable card</p>
        </div>
        <button class="btn small subtle warm-dialog-close" type="button" id="rewindClose" aria-label="Close Studio Rewind">
          <svg viewBox="0 0 14 14" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true">
            <path d="M3.5 3.5l7 7M10.5 3.5l-7 7"/>
          </svg>
        </button>
      </div>
      <div class="warm-dialog-content" id="rewindBody"></div>
    `;
    document.body.appendChild(dialog);
    dialog.querySelector('#rewindClose').addEventListener('click', () => dialog.close());
    dialog.addEventListener('click', event => {
      if (event.target !== dialog) return;
      const rect = dialog.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) {
        dialog.close();
      }
    });
    dialog.addEventListener('close', () => {
      const target = state.previousFocus;
      state.previousFocus = null;
      if (target?.isConnected && !target.closest('[hidden]')) target.focus();
    });
    state.dialog = dialog;
    return dialog;
  }

  async function loadAndRender(preferredMonth = '') {
    const token = ++state.requestToken;
    state.loading = true;
    state.error = '';
    renderDialog();
    try {
      const [histRes, studioRes] = await Promise.all([
        fetch('/api/history', { cache: 'no-store' }),
        fetch('/api/studio', { cache: 'no-store' }),
      ]);
      if (!histRes.ok) throw new Error('Could not load session history.');
      const [history, studio] = await Promise.all([
        histRes.json(),
        studioRes.ok ? studioRes.json() : Promise.resolve({ projects: [] }),
      ]);
      if (token !== state.requestToken) return;
      state.history = Array.isArray(history) ? history : [];
      state.studio = studio && Array.isArray(studio.projects) ? studio : { projects: [] };
      state.months = listMonths(state.history);
      const fallbackMonth = state.months.at(-1) || currentMonthKey();
      const candidate = preferredMonth && state.months.includes(preferredMonth)
        ? preferredMonth
        : (state.monthKey && state.months.includes(state.monthKey) ? state.monthKey : fallbackMonth);
      state.monthKey = candidate;
      state.loading = false;
      renderDialog();
    } catch (err) {
      if (token !== state.requestToken) return;
      state.loading = false;
      state.error = err?.message || 'Studio Rewind could not load.';
      renderDialog();
    }
  }

  window.openRewind = function openRewind(monthKey = '') {
    const dialog = ensureDialog();
    if (!dialog.open) state.previousFocus = document.activeElement;
    state.posterTone = document.documentElement.dataset.theme === 'dark' ||
      (!document.documentElement.dataset.theme && window.matchMedia?.('(prefers-color-scheme: dark)').matches)
      ? 'dark' : 'light';
    if (!dialog.open) dialog.showModal();
    loadAndRender(typeof monthKey === 'string' ? monthKey.trim() : '');
  };
})();
