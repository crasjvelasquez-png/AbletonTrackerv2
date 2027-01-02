# AbletonTracker · UI modernization plan

**Recommendation — make Projects feel like browsing a record collection.** Let artwork identify the song, the title tell you where you are, and one clear action get you back into Ableton. Use the same quiet controls everywhere. Give Activity the precision of a time log and Settings the familiarity of a Mac preferences window.

The first design test is simple. Open Tracker in the middle of a session. Within five seconds, can you tell whether tracking is running, which song is up next, and how to open it?

## 1. Keep what gives Tracker its character

- Keep the charcoal and light themes, system type, square covers, stage strips, waveform and compact menu bar. Keep the existing native sidebar material confined to navigation.
- Preserve Projects, Activity and Settings, their current order, keyboard shortcuts, saved preferences and all routes into secondary views.
- Keep every time value, stage definition, due date, category color and tracking state faithful to its source. A connected app and a running session are different facts.
- Use the available window width. Keep the gallery useful for browsing and the list useful for comparing. Do not add a dashboard above the library.
- Work locally with existing assets. No new font, icon pack, remote service or app dependency is needed.

The two saved design references are [Projects](gallery-refined.png) and [project detail](project-detail.png). They illustrate the direction. Capture fresh examples before implementation because those images do not establish what the installed app displays today.

## 2. What to fix first

These findings come from the current project files. Locations are starting points for implementation. Priorities reflect the impact on everyday use.

| Severity | Location | Before | After | Why |
|---|---|---|---|---|
| Medium | `static/css/library.css:49–50,66–67`, `static/js/studio.js:199–201` | Hover and selection share a background on shelves and view tools. Shelf buttons use a visual class for selection. | Give the active choice a persistent fill and heavier label or inset stroke. Hover gets a lighter tint. Expose the selected shelf to assistive software. | Moving the pointer should leave the current location obvious. |
| Medium | `static/js/studio.js:38–45,346` | Play appears based on linked files. A linked set alone does not establish that a playable export exists. | Use known availability when supplied. Provide local checking, missing and retry states when unknown. | A play symbol makes a specific promise. |
| Medium | `static/css/library.css:153–156`, `static/js/studio.js:215–224` | Project status and type look like text until hover or focus. | Put a small down arrow beside editable values. Keep tracked time plain. | Users can discover choices without sweeping the pointer over the page. |
| Medium | `static/css/library.css:73–95,142,233` | Full square art, a 10px stage strip and several lines of detail compete for height. Narrow stage names can shrink to 11px and break inside words. | Try a 5px gallery strip and preserve full stage names using a compact selector when necessary. | Make the next step easier to find on a short screen. |
| Medium | `static/css/dashboard.css:8,28–32`, `static/css/studio.css:103–107,120`, `static/css/library.css:44,161–162,249` | Theme colors, fixed blues, cover colors and inverted buttons have overlapping rules. | Assign each role one color source. Verify the final visible result before retiring older rules. | A selected control should feel familiar across views and themes. |
| Low | `static/css/library.css:75–81` | The 44px play button sits flush against the rounded cover edge. | Test an 8px inset and 9px button radius inside the 16px art corner. Keep the full click area. | Creates breathing room and keeps the symbol clear against busy artwork. |
| Low | `static/css/focus.css:59`, `static/css/rewind.css:100,143,189` | Some supporting labels use 11px. | Try 12–13px with normal spacing and check the exported recap separately. | Short labels should stay legible at the smallest saved scale. |

**Verdict — needs changes.** The biggest opportunity is clarity of selection, playback and editing. Visual measurements below are proposed starting points. Confirm them in the running app.

## 3. A shared visual language

| Element | Proposed rule | Check |
|---|---|---|
| Background | Keep graphite #18181A and light gray #F3F4F6. Raise grouped content one shade. | Borders and shadows never both compete around every group. |
| Primary action | Inverted neutral button for Open in Ableton. Use the same treatment for the main action in a dialog. | Only one action dominates a given task. |
| Color | Cover tint for musical identity and progress. Theme accent for focus, selection and Activity. Keep status colors paired with words. | Check black, white, saturated yellow and gray covers in both themes. |
| Type | System font. Page 28–32px, section 18–20, song 16–17, body 14, supporting text 12–13. Use regular and semibold first. | Long titles stay distinguishable. Notes use roughly 1.5 line spacing. |
| Numbers | Equal-width digits for changing times, player position and totals. Align comparable durations on the right. | Switching from 9 to 10 minutes does not push adjacent controls around. |
| Space | Use 4–8px within a small group, 12–16 between related controls, 24–32 between sections. Start with 32px page edges, 20px when narrow. | Titles, gallery, player and list share left and right edges. Respect saved zoom. |
| Shape | 8px controls, 12px menus, 16px covers and grouped panels. Reserve fully round shapes for circular actions and status dots. | Nested corners follow the same curve. |
| Icons | Use existing line icons at 16–18px. Center by eye. Keep 32px desktop targets where space permits, 44px for primary playback. | Labels appear on keyboard focus as well as hover when needed. |
| Depth | Flat library, subtle dividers for rows, shadow only where something floats above content. | A menu reads as temporary. Gallery items read as one collection. |

**Interaction rules**

1. Hover changes the surface. Press gives immediate feedback. Commit on release. Selected stays visible after the pointer moves. Keyboard focus has a separate 2px outline.
2. Keep small changes within 100–180ms. Follow the pointer directly while dragging or seeking. A second click can reverse a transition immediately.
3. Skip page entrance sequences, bouncing numbers and continuous status pulses. Reduced motion removes movement. Check increased contrast and reduced transparency in the native window.
4. Keep editable text selectable. Preserve typed content after a failed save. Put errors beside the control and explain the next available action.
5. Aim for at least 4.5 to 1 contrast for normal text and 3 to 1 for large text and essential control boundaries. Use a neutral fallback when artwork makes a label unreadable.

## 4. Rollout by screen

### Pass 1 — Projects, the first design checkpoint

**First row.** Keep Projects on the left and New project on the right. Try a search field capped near 440px on wider screens. Compare with the current expanding field. Retain the wider field if long set names are harder to search. At narrow widths, move search onto its own row before squeezing buttons.

**Up next.** Keep title and next step visually connected. Use a 56–64px cover, one line for the title when possible, then task and date. Keep Focus mode secondary. Preserve the existing recommendation logic. When a set is missing, show the existing linking path where relevant. Avoid a dead launch button.

**Shelf row.** Keep Active, Potential, Waiting, Finished and Archived readable. Separate gallery and list controls from the overflow menu with spacing. Keep Stage board and Studio Rewind reachable. Show which shelf is selected even when another shelf is hovered.

**Gallery.** Try this reading order on the existing Night Drive example.

| Line | Left | Right |
|---|---|---|
| Cover | Square art | Play inset at bottom right when available |
| Title | Night Drive | Project options |
| Context | Mixing · 4h 12m | 4/5 |
| Progress | Thin segmented strip across the width | |
| Action | Completion circle and Tighten the second verse | Today, if it fits |

- Keep the title and next step readable on two lines. Put the date below when the action needs the width. Do not reserve blank rows for absent dates.
- Keep the full name accessible by keyboard and in detail. Verify two long names that differ only at the end.
- Preserve stage count and stage names from each project. A stage position is not a completion percentage.
- Keep play, open details, complete task and options as separate targets. Clicking one must never trigger another.
- For several new Live sets, show the existing first choice clearly and keep the remaining count visible. Keep possible matches and upcoming dates secondary. Preserve review and undo.

**List.** Align project, stage, next step and due date with their headings. Use quiet separators and a thumbnail. Keep date width stable. Wrap the task before dropping useful information. Preserve the active search and shelf when switching views.

**Decision test.** Compare the baseline and proposal with the same five covers and the same data. At 1280 × 860, aim to show a whole first row including next steps at 100% scale. At 900 × 650, keep tracking state, Up next actions, shelf selection and the start of the collection visible. Reduce decorative space before reducing text. Reject a change that costs a common action an extra click.

### Pass 2 — Project detail and audio

1. Align All projects with the cover edge. Keep status and options at the far end. Make editable type, status and deadline visually distinct from read-only facts.
2. Keep cover, title, total and launch actions together. Test a 112px cover on short windows and 144px on larger ones. Let a long title wrap before hiding the launch action.
3. Keep the full labeled stage strip when it fits. Use a labeled stage picker on narrow widths if labels would split. Keep released projects read-only where currently required. Distinguish the current stage by weight and position as well as color.
4. Give Latest bounce the strongest grouping below the title. Align play, waveform and time. Keep version choice away from the overflow button. Keep the note entry aligned with the waveform.
5. Test no export, checking, ready, playing, paused, missing file and multiple versions. Never scan every project on every gallery refresh. Use already-known information first. Treat any new data requirement as a separate engineering decision.
6. Keep playback continuous when the player docks. Preserve the selected version, position and unsaved note. Leave enough bottom space to reach the last row. Make the current song identifiable from the dock.
7. Keep Next steps beside Notes and Linked Ableton sets when wide. Stack in that order when narrow. Preserve add, complete, edit, reminder and file-link actions. Return to the same project position after closing a menu.

**Pass when** a user can find the current stage, play a version, add a timed note, return to Projects and resume browsing without losing place or playback.

### Pass 3 — Activity

- Keep Recorded time as the largest number. Group sessions and active days beneath it. Preserve the existing date range, search and custom date inputs.
- Align the chart with the total. Use one theme-aware bar color and a distinct hovered or focused bar. Make dates and exact values available from the keyboard. Keep zero days distinguishable from missing data.
- Match the project meters to the chart. Preserve relative lengths, the first five projects, expansion into files and sessions, and access to the remaining projects.
- Keep totals, labels and expanded rows stable during background refresh. Restore focus to the same item where possible. Separate no history, no matches and a load failure. Provide a relevant reset or retry.
- Compare identical sample sessions before and after, including midnight, a running session and a custom range. Every displayed duration and count must agree.

### Pass 4 — Settings and window navigation

- Preserve the four Settings tabs. Align labels on the left and controls on the right. Use a second line for help. Group related settings with spacing and thin dividers.
- Start with General. Keep daily and weekly goals easy to compare. Put validation next to the affected field. Keep full weekday names available.
- In Appearance, preview the selected theme and scale using existing controls. Check 85%, 100% and 120%. Keep reset and the current value reachable at every size.
- In Projects & Categories, pair color with the category name. Test pale colors and duplicate-looking colors. In Advanced, separate destructive actions from everyday choices and retain safeguards.
- Keep one primary navigation surface per window mode. In the Mac app, respect traffic lights and sidebar collapse. In the browser, preserve the three header destinations. Match content alignment and tracking status between views.

### Pass 5 — Compact and occasional views

| Surface | Polish | Acceptance check |
|---|---|---|
| Menu bar and popover | Keep the compact title and chosen time format. Make status the first read, current project second, next action third. Use native colors. | Paused, unavailable, idle and recording states remain distinct. Long names leave actions reachable. Escape and keyboard navigation work. |
| Focus mode | Keep the song and current step prominent. Quiet secondary stats. Let long titles wrap. | Opening and closing returns focus correctly. The time display stays steady as digits change. |
| Stage board | Reuse title, date and selection styles. Highlight only the valid destination during drag. | A move, cancellation and existing non-drag route remain usable. Stage behavior stays intact. |
| Studio Rewind | Use the same number hierarchy and more legible supporting labels. Keep the share card visually separate from dialog controls. | Check the exported image at actual size with sparse and busy months. Keep sharing user-initiated. |
| Search, guide and dialogs | Match menu edges, close buttons, focus outlines and key hints. Anchor small menus by their trigger. | Escape closes only the top layer. Return focus to its opener. Check each window edge. |

## 5. Implementation sequence and proof

| Order | Deliverable | Gate before continuing |
|---|---|---|
| 0 | Fresh screenshots and a repeatable sample library using a temporary database. Record current click counts. | Capture the current working files, including pending Activity changes. Keep real sessions untouched. |
| 1 | Two Projects comparisons, starting with selection and gallery spacing. | Same data, same window, both themes. Prefer the version that makes resuming a song faster and keeps more titles readable. |
| 2 | Shared controls, colors, spacing and typography. Apply first to Projects only. | Check normal, hover, pressed, selected, keyboard focus, disabled, loading and error states. |
| 3 | Project detail, player and dock. | Complete the playback and note journey with local test audio. Check focus and scroll restoration. |
| 4 | Activity, Settings and window navigation. | Totals agree, filters survive refresh and saved settings still work on test data. |
| 5 | Menu bar, Focus, board, Rewind and dialogs. | Verify native Mac behavior separately from browser checks. |
| 6 | Final comparison and cleanup. | Remove redundant style rules only after proving both themes and all affected views still match. |

### Where the work belongs

- `templates/dashboard.html:2521–2528,2955–2962` loads multiple style layers and routes Projects and Activity through Studio. Trace the winning style in the running view before editing.
- `static/js/studio.js`, `static/css/library.css` and `static/css/studio.css` own the main collection, detail and history work. `static/js/library.js` owns player behavior. Keep the secondary board separate.
- `static/css/dashboard.css` holds shared colors and controls. `templates/settings.html` and `static/js/settings.js` own preferences. Preserve existing saved values.
- `native_sidebar.py`, `dashboard_window.py` and `menubar_panel.py` require native checks. Leave tracking, database structure, signing and packaging alone for this design work.

### Repeatable review checklist

1. Seed empty, one-project, five-project and 40-project libraries. Include long names, missing art, no linked set, a linked set without audio, multiple versions, a completed project, a waiting project and an overdue task.
2. Capture 900 × 650 and 1280 × 860 native windows plus a wide 1440 × 900 view. Test around the 1100px sidebar threshold. Check actual content width with sidebar open and closed. In browser mode include 700, 800 and 880px and one pixel either side of each layout change.
3. Check light, dark and system appearance. Repeat the tightest layout at maximum saved scale. Test keyboard only, VoiceOver, increased contrast, reduced transparency and reduced motion. Review transitions at one-tenth speed for jumps.
4. Run the existing dashboard tests and menu bar tests for affected work. Inspect `scripts/verify_studio_history.py` for the current Activity journey. The older board script expects a board-first landing screen, so establish fresh gallery coverage before relying on it.
5. Save matched before and after screenshots, a short recording of the player docking, the sample-data setup, exact commands, errors and pass/fail results. Record browser and native Mac findings separately. Keep temporary artifacts outside commits.
6. Reject changes that introduce lost focus, clipped controls, unintended side scrolling, ambiguous tracking status, altered time totals, lost edits, extra launch steps or interrupted playback.

## Review status

This is a design plan based on source inspection and two existing reference images. Live layout, contrast, interaction timing and native window behavior remain unverified. No app changes, settings changes or installation are part of this plan.
