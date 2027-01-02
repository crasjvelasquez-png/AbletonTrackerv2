# Ableton Tracker | Window and navigation review

January 2, 2027 · Current working copy · Design recommendations only

**Fix repeat saving first, then Back.** A second session note edit can get stuck on “Saving...” in the same window. I opened the last card in a sample collection, went back and landed at the very top. I opened a song from Stage board and returned to Gallery. Both trips interrupt the simple act of auditioning several songs in a row.

Keep the three main destinations. A producer should be able to answer three questions quickly.

- **Projects** — What should I work on next?
- **Activity** — What did I work on, and when?
- **Settings** — How should Tracker work for me?

## 1. Every entry point

Tracker has one main dashboard window, a menu bar panel and several smaller views inside them. The player, Focus mode, Rewind and project details are parts of the dashboard. They do not each need their own Mac window.

### Mac menu bar and desktop

| Where you click | What opens today | Recommended change |
|---|---|---|
| Menu bar time or status | Compact panel with tracking status, current work, progress and Open Tracker. Content changes with Live and permission status. | Lead with the current set and recorded time. Give any interruption a short reason and one action. |
| Produce, Mix or Master in the panel | Changes the work lane and its suggested project. An empty lane points back to Tracker. | Keep all three in place. Make the selected lane unmistakable even without color. |
| On Deck title | Opens the set in Live. A planned song without a set opens its Tracker page instead. | Label the destination directly as Open in Ableton or View plan. |
| Step text, checkmark, or active project note | Edit the next action in place or mark it done. Return saves an edit, Escape cancels. A separate active project can appear while another is on deck. | Name the project next to the edit field so a quick note goes to the right song. |
| Forward action or More (…) | Advance a stage, mark released, snooze for 7 or 30 days, or choose from suggested projects. Available choices depend on the song. | Separate changing a stage from launching a set. Show the destination stage in the button. |
| More → Put On Deck | Picking a suggestion can also open the song. | Call this “Choose and open” or make opening a separate action. Avoid unexpectedly switching away from a mix. |
| More → Open Project | New from Template, Recent, Pinned Folders and Customize. Pinned folders expand to the newest 25 sets. Missing folders and empty lists have their own messages. | Put Recent first for returning users. Keep the folder name visible for duplicate set names. |
| Customize | Opens Settings → Projects & Categories. | Jump directly to the matching folder or template section and highlight it briefly. |
| Open Ableton, Open Tracker, Quit | Launch Live when available, open the dashboard, or exit Tracker. | Keep Quit apart from opening commands. Clarify that quitting stops tracking. |
| Accessibility warning or launch failure | Opens macOS Accessibility settings or shows an error alert. | On return, show whether Tracker can see Live again. Give missing files a Locate action. |
| Basic menu fallback | If the richer panel is unavailable, a plain menu offers status, today, week, streak, project shortcuts, Tracker and Quit. | Retain the fallback. Match the same names and ordering. |
| Dock, running window or browser fallback | Opens or brings forward Tracker. A project, release form or Settings section can be requested directly. | Reuse the same destination and Back behavior from every entry point. |
| Mac notifications | Invitations offer Open Ableton, Later and Skip today. Project reminders offer Open project or Snooze 1 hour. Goal and paused notices are informational. | Show the next step in the reminder. Make Open project land on that step. Keep goal notices quiet. |

### Main window and shortcuts

| Surface | Current navigation | Recommended change |
|---|---|---|
| Header | Projects, Activity and Settings. Left and Right switch focused tabs. Tracking status and recorded time appear when available. | Keep the three destinations stationary. Let the live project name open its details without launching Live. |
| Mac sidebar | Starts collapsed. A sidebar button reveals the same three destinations. The page also keeps its top tabs in the Mac layout I simulated. | Show only one set of navigation controls at a time. Keep the top tabs when the sidebar is closed. |
| Tracker logo | Opens a small menu with global search and theme switching. | Put a visible search button beside the status. Keep theme in Appearance and as a search action. |
| Search projects and actions | Search projects, open a project page or launch Live separately. Jump to the main pages, guide, year view, session edits or theme switch. Arrow keys and Enter choose results. | Add Command-K and show the shortcut. Include Rewind, Board and Add sets. Group results under Projects, Actions and Pages. |
| Local search | The slash key focuses Projects search when available. Board and Activity have separate search fields. | Label each by scope. Show the number of matches and a visible clear button. |
| Guide | Stage board has a first-visit welcome card, Dismiss, Read 1-minute guide and How it works. Settings and global search can reopen the guide. | Start the guide on the default Gallery. Explain Board as an optional view. Use the same names the user sees. |

## 2. Projects

### Collection and inbox

| Surface | What you can do now | Recommended change |
|---|---|---|
| Projects home | Search titles, types, stages, set names and steps. Create a project by entering its name and saving. Undo a recent file link when available. | Keep New project visible. Add Cancel and a clear choice to attach a set later. |
| Up next | Open the featured project, complete its first step, see its due date, enter Focus mode or open Ableton if a set exists. | Keep this compact. Give Open in Ableton the strongest emphasis. For a plan, show Add a set in the same spot. |
| Last session | A recent project with no next step can prompt you to add one. | Open the text field immediately and leave the session context visible. |
| Active, Potential, Waiting, Finished, Archived | Switch between five groups. Typing searches across groups. Clicking a group clears the query. | Show “Searching all projects” and a status beside each match. Preserve text when narrowing to a group. |
| Gallery | Cover or title opens details. Play requests the latest export. The circle completes a step. Task text opens the project. Dots open options. Stage bars, time and dates give context. | Make the card background clickable. Keep Play, Done and More independent. Show Play only when audio is available or clearly indicate it is being checked. |
| List | Scan project, stage, next step and due date in rows. Gallery/List preference is saved. | Use the same quick actions in both layouts. Align dates and durations so they scan vertically. |
| Project tools (…) beside layout buttons | Opens Stage board or Studio Rewind. | Make Board the third layout. Put Rewind in Activity and retain a shortcut here. |
| New from Live | Review newly tracked sets, expand More sets, save as potential, link to an existing project or keep only in Activity. | Put a counted inbox beside the groups. Explain “Keep in Activity” as “Hide from Projects, keep recorded time.” |
| Possible file matches | Expand similar names. Add a set to the suggested project or review sets. | Preview source, destination and recorded time before linking. Show Undo beside the result. |
| Overdue & upcoming | Expand dated tasks, deadlines and follow-ups. Click the project name for details. | Open the exact dated item. Distinguish a task date from the project deadline. |
| Session notes & edits | Expand below Projects or reach it through global search. Show short entries, load older entries, assign categories, edit notes and delete closed entries. Live entries are protected. | Make Activity its main home. Keep a project-specific shortcut on each song. |

### Project page and smaller editors

| Surface | What you can do now | Recommended change |
|---|---|---|
| Standard project page | All projects returns to the collection. Change status, project type, production stage and deadline. See total time, cover, Focus mode and Open in Ableton. | Return to the original list position. Give tracked time a link to filtered Activity. |
| Project type and stage | Choose Song, Mix, Master, combinations or Sample pack. Available stages change with the work. | Keep status and production stage visually distinct. Explain a disabled or unavailable stage in place. |
| Project options (…) | Depending on context, access project details, release details, finishing, rescheduling, priority, Focus mode, cover tools and Live. | Group by Work, Organize and Appearance. Keep finishing separate from marking a release. |
| Edit cover | The pencil opens the options menu. Choose gradient opens two colors, preview, Shuffle and Save. Restore default is conditional. | Open the gradient editor directly from the pencil. Retain the menu entry. |
| Next steps | Add, edit or complete a task. The first-step editor has date, Tomorrow, Friday, Next week, Clear, reminder, Save and Cancel. Additional steps use a shorter form. | Use the same inline editor for every step. Open it where the user clicked. |
| Deadline and reminders | A separate project date, expandable reminder preview, edit/remove controls and Reschedule can affect different dates. | Label the exact date being changed, for example “Reschedule mix review” or “Change project deadline.” |
| Project notes | The pencil opens a text area higher on the page with Save and Cancel. | Replace the note in place. Preserve unfinished text when the user checks another page. |
| Linked Ableton sets | Click a filename to launch it. More offers Open, Link and, where applicable, Split out. Multiple matches can open a folder-choice list. | Put the set name above the folder path. Mark the default clearly. Keep file actions next to that row. |
| Add sets | Search other projects and sets, check several, then Add selected. The app explains that history moves while files stay on disk. | Show how many sets and how much time will move. Keep this explanation and confirm the result. |
| Link destination | Suggested matches appear first with name, set and duration. Undo file link may become available. | Preview both projects and preserve the origin after Undo. |

### Playback and Focus mode

| Surface | Current behavior | Recommended change |
|---|---|---|
| Latest bounce | Finds exported audio. Shows a player, export instructions or offline files with previous notes. Missing folders can lead to Settings. | Use “Latest export” with the filename and date. Keep Refresh visible when nothing is found. |
| Player on a card or inside a project | Play, pause, choose a version, seek on the waveform, read time and close. Space toggles playback when the player has keyboard control available. | Keep the song and version visible while browsing. Make the active card reflect playback. |
| Timed notes | Add a note at the playhead, double-click the seek control, jump to a marker or note, or confirm removal. | Use a visible “Add note at 1:24” action and larger invisible click areas around thin markers. |
| Bounce options | Refresh, inspect ZIP contents, save exports and stems to Downloads or inspect disconnected files. | Show the file count before saving and a Show in Finder action afterward. |
| Focus mode | A dedicated overlay with cover, set picker, Open in Ableton, possible folder choices, session and daily progress, next step, Done and Quick note. Close or Escape exits. | Keep only the immediate step and recording status prominent. Protect unsaved notes on exit. Label the priority action “Pin up next” to distinguish it from entering Focus mode. |

A less obvious player shortcut works when no player is open. Rest the mouse over the Gallery Play button for about two-thirds of a second to preview. Move away to stop or click to keep playing. Give the button a “Previewing” state and a hint so audio never seems to start at random.

## 3. Stage board and release planning

| Surface | Current behavior | Recommended change |
|---|---|---|
| Projects → layout dots → Stage board | Opens a second workspace with its own Projects return button, guide, Today area, filters and New project form. | Put Gallery, List and Board together. Keep the same search, selection and project across layouts. |
| Today and due work | Choose a suggested song, search or switch, edit or complete its first task, open Live, and review due items. A paused or finished choice offers recovery actions. | Explain how Today relates to Up next and On Deck. Use one name wherever they refer to the same selection. |
| Active → Board or List | Produce, Mix and Master columns, plus an expandable Onboarding area for ideas. Filter, drag cards, use a move menu or advance a song. | Keep a click alternative to dragging. Give each card one obvious way to open it and one menu for changes. |
| Column Add, Move and Add to board | Search candidate projects, choose a lane, move, pause or set aside as available. Some changes offer Undo. | Show the destination in the action, such as “Move to Mix.” Keep Undo visible until it is easy to reach. |
| New project and New from Live | Board creation offers name, optional due date and Cancel. The tray lets you expand, adopt, merge or dismiss sets. | Use one creation form and one inbox across layouts. Explain exactly what dismissing retains. |
| Paused | Review held or set-aside work and resume or bring it back. | Show the reason and return date first. Explain whether it also appears in Waiting. |
| Released | Review releases, open details or bring work back. | Keep release date and link prominent. Preserve the distinction between finished work and publicly released work. |
| Alternate project page | Board cards without a work type, global results, direct links and Release & details can open this page. Some typed Board cards open the standard page instead. | Keep one project identity, player and Back button. Put the additional tools below a Release section. |
| Name, stage and pause controls | Rename, pin for today, advance, open Live, pause with optional reason and return date, resume or bring back. A planned song can link a set. | Let people rename from the main title. Keep Pause project distinct from tracking status. |
| Tasks, project notes and target date | Edit the next step, reveal completed tasks, manage notes, pick or clear dates and accept a suggested date. | Reuse the same task and date controls as the standard page. Mark suggested dates until accepted. |
| Live sets and Time & sessions | Expand files, link or separate sets, inspect individual file reports, retry failures, open session notes and export CSV. The on-screen report shows up to 20 recent sessions per file. | Give the main project page a History section with these controls. Clearly label the on-screen limit. |
| Release details and recap | Enter release date, style, artist, musical key and BPM. Review the release recap when available. | Keep optional metadata folded until requested. Show a short saved indicator for automatic changes. |
| Mark released or Edit release | Separate form with required date, optional note and link, Save or Mark released, Cancel and Close. | Keep keyboard navigation inside the form. On success return to the same song with a release summary. |
| Loading, missing project and connection error | Progress, fallback actions, Retry or Back appear instead of normal details. | Preserve the requested song name and return path. Distinguish a disconnected drive from a missing project. |

## 4. Activity and session editing

| Surface | Current behavior | Recommended change |
|---|---|---|
| Activity overview | Search by project, file, date or session number. Select All time, This month, Last 7 days or Custom with From and To dates. See total time, sessions and active days. | Keep the selected range beside the total. Add Today and This week. Clearly mark lower sections that use their own dates. |
| Timeline | Daily or grouped bars depending on the period. Hover or use arrows, Home and End for values. | Click a bar to show sessions for that period. Add a clear return to the previous range. |
| Time by project | Top five projects, expandable remainder, then project → set → individual sessions, times and duration. | Keep the arrow for expansion. Add Open project and Notes beside the appropriate rows. Preserve expanded rows on return. |
| Weekly pace | Previous, next and current week controls, weekly goal editing, daily bars and a clickable Weekly pace heading for details. | Label the heading action “View week.” Give the goal a separate Edit action. |
| Run | Opens details about consecutive qualifying days and today’s progress. | Call it “Studio streak” and show how much recorded time qualifies a day. Keep the rule unchanged. |
| Monthly project ranking | Expand the current month to see rank, project, category, duration and share. | Link the name to its project. Show the month explicitly when the top filter is different. |
| Year activity | Expand a rolling calendar. Point, focus or click a day to read the date and time. Arrow keys move between dates. | Let a second explicit action open that day’s sessions. Keep the date selected when coming back. |
| Activity by hour | Opens from Year activity or a day in Weekly pace. Dates outside the rolling year show an availability message. | Use one day view with hours above the session list. Explain older dates without hiding older daily totals. |
| Session editor, currently under Projects | Open Notes for an entry, move between sessions, edit notes and to-dos, save, exit or confirm discarding changes. | Fix repeat saving first. Keep the date and project visible and show Saved only after success. |
| Set category | Pick a category or clear the assignment. Category definitions live in Settings. | Include Manage categories and return to the same row after editing. |
| Confirmation and feedback | Deleting an entry, discarding edits and cleaning history use confirmation prompts. Removing a timed audio note uses a separate browser prompt. Brief messages report results. | Use one confirmation style with the item name and action. Position messages clear of the player. |
| Fallback project history dialog | The code includes a date-filtered report with reset, session notes, open-in-Live and retry actions. Normal searches use the project page first. | Keep the useful date filters in the main project’s History section. This fallback was not seen in normal navigation. |
| Studio Rewind, currently under Projects → layout dots | Choose previous, next or a specific month. Review time, sessions, days, most worked song, peak hour, longest session, milestones and rankings. Empty months can jump to recent activity. | Put a visible Monthly Rewind button beside Activity’s date controls. Start with the selected month when applicable. |
| Rewind image preview | Choose light or dark, copy where supported or download a 1080 × 1350 PNG. Errors can be retried. | Keep Download available after success. Show a separate Saved message and where the image landed. |

## 5. Settings

| Tab and section | Current behavior | Recommended change |
|---|---|---|
| General → Goals | Daily and weekly hours, current progress, individual Save actions and feedback. | Keep the unit next to the value and preview what the menu bar will show. |
| General → Week start | Select a weekday. | Show the resulting date range. Indicate when the change is saved. |
| General → Tracking behavior | Group nearby sessions for the same project using a 5–120 minute slider and Save. Recorded minutes do not change. | Show an example using two session times. Describe this as history grouping so it cannot be mistaken for recording extra time. |
| General → How Tracker works | Reopens the guide. | Link directly to the relevant screen from each step. |
| Appearance → Theme and Zoom | Light, Dark or System previews. Scale from 85% to 120%. | Include Reset to 100%. Keep labels and controls readable with the sidebar open at maximum zoom. |
| Appearance → Menu bar time | Plain time or quarter hours. | Preview both using the same example duration. |
| Projects & Categories → New Live sets | Choose whether qualifying sets wait for review or go automatically to Idea. The screen explains the 15-minute threshold. | Show which Projects group the set will actually appear in. |
| Projects & Categories → Open Project | Enter a folder path and optional label, add the folder and save the list. Covers scanning, disconnected drives and backups. | Add Choose folder using the Mac picker. Put technical details behind “How scanning works.” |
| Projects & Categories → New from Template | Select discovered Live templates and save. Empty state explains how to create a template in Live. | Add Refresh and preview the resulting menu order. |
| Projects & Categories → Categories and Library | Create a name, choose a color, save, edit existing custom categories or confirm deletion. | Keep a live sample label beside the color choice. Show how many projects are affected by deletion. |
| Advanced → Data | Clear logs, remove untitled drafts, clean accidental window entries, clear notes and to-dos, or consolidate sessions. | Separate cleanup from deletion. Preview counts, affected dates and what survives. Replace “phantoms” with “accidental entries.” |

## 6. What to fix first

Neon reviewed the source independently. Astra traced the routes and tested the dashboard with sample data. The table separates reproduced problems from source findings. Locations below refer to the reviewed working copy.

### Saving and navigation

| Severity | Location | Before | After | Why |
|---|---|---|---|---|
| HIGH | Session notes · [templates/dashboard.html:4458](../templates/dashboard.html#L4458) | After saving, a second edit leaves Save disabled on “Saving...” | Restore Save after the request. Enable it again on edits. | Reproduced. A second note cannot be saved in the same open editor. |
| HIGH | Projects · [static/js/studio.js:313–315](../static/js/studio.js#L313) and [static/js/card_sheet.js:520–529](../static/js/card_sheet.js#L520) | Back resets scroll or returns from Board to Gallery. Projects can leave the same detail open. | Remember layout, group, search, scroll and selected card. Let Projects return to the collection. | Reproduced. Comparing several songs repeatedly loses your place. |
| HIGH | Project views · [static/js/board.js:314](../static/js/board.js#L314) and [static/js/dashboard.js:80](../static/js/dashboard.js#L80) | The route determines which project tools appear. | Open one project page with optional Release and History sections. | The same song should have predictable controls from every entrance. |
| MEDIUM | Forms · [static/js/studio.js:355–379](../static/js/studio.js#L355) | New project, extra step and rescheduling have Save without a matching Cancel. | Use Save, Cancel, Enter and Escape consistently. | People need a clear way out without losing other work. |
| MEDIUM | Menu bar · [menubar.py:480](../menubar.py#L480) and [menubar_panel.py:512](../menubar_panel.py#L512) | General tracker failures can point to Accessibility. | Offer permission settings only for a permission problem. | The wrong instruction sends users elsewhere without fixing tracking. |

### Discoverability and finish

| Severity | Location | Before | After | Why |
|---|---|---|---|---|
| MEDIUM | Header · [static/css/collection.css:22–36](../static/css/collection.css#L22) | Search is behind the logo. The Mac layout keeps duplicate tabs available when the sidebar opens. | Visible Search and Command-K. Hide duplicate tabs while the sidebar is expanded. | Search should be obvious and navigation should occupy one place. |
| MEDIUM | Projects · [static/js/studio.js:170–172](../static/js/studio.js#L170) and [templates/dashboard.html:2582](../templates/dashboard.html#L2582) | Board, Rewind and session tools are far from where their purpose suggests. | Put Board beside List, Rewind and session edits in Activity. | Reduces hunting and scrolling. |
| MEDIUM | Guide · [static/js/guide.js:11](../static/js/guide.js#L11) and [static/js/studio.js:168](../static/js/studio.js#L168) | The guide teaches Today and Onboarding while home shows Up next and New from Live. | Teach the default page first. Use consistent labels for the same action. | New users should be able to follow the guide literally. |
| MEDIUM | Settings · [templates/settings.html:25–249](../templates/settings.html#L25) | Some controls save immediately. Others require one or two extra clicks. | Show Saved after instant changes. Keep Save and Cancel beside unfinished forms. | Users can leave with confidence. |
| LOW | Player · [static/js/library.js:115](../static/js/library.js#L115) and [static/css/library.css:7](../static/css/library.css#L7) | Timed notes have their own confirmation style. Messages and the player share the lower edge. | Reuse the app’s confirmation style and reserve room above the player. | Makes audio work feel part of Tracker. |

**Check before changing playback.** Neon found a possible route where switching from the release page to Activity could hide the controls while audio continues. The player watches the collection for changes, while the release page lives elsewhere. Test with a real export before calling this confirmed.

## 7. Make it feel more professional

1. **Keep the covers.** They help identify songs quickly. Leave generous color on the artwork and use the existing mint accent for selected controls and progress. Give Open in Ableton one consistent primary button style across both project views.
2. **Give every click one meaning.** Cover or title opens details. Play previews audio. Open in Ableton launches Live. A chevron expands. Three dots show secondary actions.
3. **Keep tools near the thing they edit.** Notes replace the note text while editing. Reschedule appears beside the date. A successful action returns the keyboard to that item.
4. **Make the busy screens quieter.** Use the same heading sizes, row heights, spacing and icon weights across Board, Gallery and Settings. Keep times aligned and reserve warning colors for actual problems.
5. **Make the app comfortable during a session.** Keep playback controls reachable, show current tracking status in words, avoid repeated entrance animations and respect reduced motion.

## 8. Verification and verdict

**Local checks.** Astra used WebKit, the browser engine used by Safari, at 980 × 760 with 14 synthetic sessions and 12 active project cards. The dashboard ran on a temporary local address with a separate database. Reviewed Gallery, standard details, Stage board, alternate project details, Activity and Projects & Categories. Confirmed that the header tabs remain visible with the Mac layout style enabled.

**Repeatable checks for the next version**

1. Open the last card in a long Gallery. Return. The same card should still be in view. The test moved from 861 pixels down to the top.
2. Open an untyped song from Stage board. Press Back. The same column should remain visible. The test returned to Gallery.
3. Open a Gallery project. Click Projects in the header. The collection should appear. The test stayed on details.
4. Search for a name, then select Waiting. The query should remain visible if switching groups is meant to narrow results. The current version clears it.
5. Open Session notes & edits on sample data. Save a note, type a second change and save again. Reopen and verify the second text. The current version blocked the second save.
6. Before shipping, play a real export, visit Activity and return. Check Pause, the selected version and any draft note. Repeat with the Mac sidebar open and closed, light and dark themes, maximum zoom, keyboard-only use and reduced motion.

**Limits.** The installed Mac panel, notifications, real Ableton launches, audio, export downloads and live recording were reviewed from source only. No slow-motion animation inspection or production validation was performed. No app behavior, settings or real sessions were changed.

**Verdict — Block release on the repeat-save issue.** Then fix return navigation before making broad visual changes.
