#!/usr/bin/env python3
"""E2E: real NSWindow + collapsible glass sidebar. Writes report.json + screenshots.

Failure modes covered: rows missing or wrong labels or section headings present,
selection not reaching the callback, sidebar remaining open after a pick,
programmatic select echoing back, detail view overlapping behind the sidebar
when open or not filling full width when hidden, toolbar toggle not flipping
shown (232px) <-> hidden, window resize across 1100px not auto-switching or
clobbering manual toggle within the same side of the breakpoint, and pywebview
white background / opaque titlebar / glass height overshoot regressions.
Usage: verify_native_sidebar.py [out_dir]
"""
import json, sys, time
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import AppKit as AK, Foundation as FN, Quartz
import native_sidebar as ns

out = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/native_sidebar_verify"); out.mkdir(parents=True, exist_ok=True)
app = AK.NSApplication.sharedApplication(); app.setActivationPolicy_(AK.NSApplicationActivationPolicyRegular)
mask = AK.NSWindowStyleMaskTitled | AK.NSWindowStyleMaskClosable | AK.NSWindowStyleMaskResizable
win = AK.NSWindow.alloc().initWithContentRect_styleMask_backing_defer_(FN.NSMakeRect(120, 120, 1280, 680), mask, AK.NSBackingStoreBuffered, False)
detail = AK.NSView.alloc().initWithFrame_(FN.NSMakeRect(0, 0, 600, 400))
detail.setWantsLayer_(True); detail.layer().setBackgroundColor_(AK.NSColor.systemTealColor().CGColor())
picked = []
sb = ns.NativeSidebar(win, detail, picked.append); sb.install(); win.makeKeyAndOrderFront_(None); app.activateIgnoringOtherApps_(True)

def pump(t=0.4):
    end = time.time() + t
    while time.time() < end:
        AK.NSRunLoop.currentRunLoop().runUntilDate_(FN.NSDate.dateWithTimeIntervalSinceNow_(0.05))

def shot(name):
    img = Quartz.CGWindowListCreateImage(Quartz.CGRectNull, Quartz.kCGWindowListOptionIncludingWindow, win.windowNumber(), Quartz.kCGWindowImageBoundsIgnoreFraming)
    if img:
        rep = AK.NSBitmapImageRep.alloc().initWithCGImage_(img)
        (out / name).write_bytes(bytes(rep.representationUsingType_properties_(AK.NSBitmapImageFileTypePNG, {})))

def detail_matches(sidebar, hidden=False):
    cw = sidebar.container.bounds().size.width
    df = sidebar.detail_view.frame()
    expected_x = 0.0 if hidden else (ns.EXPANDED_WIDTH + 2 * ns.MARGIN)
    return abs(df.origin.x - expected_x) < 1.0 and abs(df.size.width - (cw - expected_x)) < 1.0

pump(0.6)
ov = sb.controller.outline
r = {}
titles = [ov.itemAtRow_(i).title for i in range(ov.numberOfRows())]
r["rows"] = titles
r["rows_exact_no_headings"] = titles == ["Projects", "Activity", "Settings"]
r["rows_have_icons"] = all(ov.viewAtColumn_row_makeIfNecessary_(0, i, True).imageView().image() is not None for i in range(3))
r["pill_rows_custom"] = isinstance(ov.rowViewAtRow_makeIfNecessary_(0, True), ns.PillRowView)
r["row_height_large"] = ov.rowHeight() >= 38
r["starts_closed_by_default"] = (
    sb.collapsed
    and sb.glass.isHidden()
    and sb.glass.alphaValue() == 0.0
    and detail_matches(sb, hidden=True)
)
r["initial_selection_silent"] = picked == [] and ov.itemAtRow_(ov.selectedRow()).view_id == "board"
shot("initial_closed.png")

# toolbar toggle path: send toggleSidebar: through the responder chain to open the sidebar
win.makeFirstResponder_(detail)
r["toggle_reaches_sidebar"] = bool(detail.tryToPerform_with_(b"toggleSidebar:", None)); pump(0.5)
r["expanded_via_responder_chain"] = (
    not sb.collapsed
    and not sb.glass.isHidden()
    and sb.glass.alphaValue() == 1.0
    and sb.glass.frame().origin.x == ns.MARGIN
    and abs(sb.glass.frame().size.width - ns.EXPANDED_WIDTH) < 1.0
)
r["detail_beside_expanded"] = detail_matches(sb, hidden=False)

for name in ("Settings", "Activity", "Projects"):
    ov.selectRowIndexes_byExtendingSelection_(FN.NSIndexSet.indexSetWithIndex_(titles.index(name)), False)
    pump()
    r["closed_after_" + name] = sb.collapsed and sb.glass.isHidden() and detail_matches(sb, hidden=True)
    sb.toggle()
    pump()
r["callback_sequence_ok"] = picked == ["settings", "dashboard", "board"]

# Exercise the action sent when clicking the already highlighted row.
class RepeatClick:
    def clickedRow(self):
        return ov.selectedRow()

sb.controller.outlineClicked_(RepeatClick())
pump()
r["reselect_closes_once"] = picked == ["settings", "dashboard", "board", "board"] and sb.glass.isHidden()
shot("after_pick.png")
sb.toggle()
pump()

n = len(picked); sb.select("settings"); pump(0.1)
r["programmatic_select_silent"] = len(picked) == n
r["programmatic_select_keeps_expanded"] = not sb.collapsed
sb.select("board"); pump(0.2)
shot("expanded.png")

sb.toggle(); pump(0.5)
r["hidden_after_toggle"] = (
    sb.collapsed
    and sb.glass.isHidden()
    and sb.glass.alphaValue() == 0.0
)
r["detail_full_width_when_hidden"] = detail_matches(sb, hidden=True)
shot("hidden.png")

sb.toggle(); pump(0.5)
r["expanded_after_toggle"] = (
    not sb.collapsed
    and not sb.glass.isHidden()
    and sb.glass.alphaValue() == 1.0
    and sb.glass.frame().origin.x == ns.MARGIN
    and abs(sb.glass.frame().size.width - ns.EXPANDED_WIDTH) < 1.0
)
r["detail_restored_beside_expanded"] = detail_matches(sb, hidden=False)

# Resize below AUTO_BREAKPOINT (1100px) -> auto-hide
f = win.frame()
win.setFrame_display_(FN.NSMakeRect(f.origin.x, f.origin.y, 1000, f.size.height), True); pump(0.5)
r["auto_hide_below_1100"] = (
    sb.collapsed
    and sb.glass.isHidden()
    and detail_matches(sb, hidden=True)
)
# Manual toggle below 1100 stays expanded when resizing within <1100
sb.toggle(); pump(0.4)
win.setFrame_display_(FN.NSMakeRect(f.origin.x, f.origin.y, 960, f.size.height), True); pump(0.3)
r["manual_toggle_preserved_within_side"] = (not sb.collapsed) and (not sb.glass.isHidden()) and abs(sb.glass.frame().size.width - ns.EXPANDED_WIDTH) < 1.0

# Widening above 1100 does not unexpectedly pop a closed sidebar open
sb.set_collapsed(True, animate=False); pump(0.2)
win.setFrame_display_(FN.NSMakeRect(f.origin.x, f.origin.y, 1220, f.size.height), True); pump(0.4)
r["stays_closed_when_widened"] = sb.collapsed and sb.glass.isHidden() and detail_matches(sb, hidden=True)

# Fresh install on a window narrower than 1100 starts hidden automatically
win2 = AK.NSWindow.alloc().initWithContentRect_styleMask_backing_defer_(FN.NSMakeRect(160, 160, 1000, 640), mask, AK.NSBackingStoreBuffered, False)
detail2 = AK.NSView.alloc().initWithFrame_(FN.NSMakeRect(0, 0, 600, 400))
sb2 = ns.NativeSidebar(win2, detail2, lambda _: None); sb2.install(); pump(0.2)
r["glass_height_fits_container"] = abs(sb2.glass.frame().size.height - (sb2.container.bounds().size.height - 2 * ns.MARGIN)) < 1.0

# Theme sync updates window background color and appearance (no white strip in dark mode)
sb2.set_theme("dark"); pump(0.1)
dark_bg = win2.backgroundColor().colorUsingColorSpace_(AK.NSColorSpace.sRGBColorSpace())
r["dark_theme_backdrop_matches_app"] = (
    abs(dark_bg.redComponent() - ns.THEME_BG["dark"][0]) < 0.02
    and abs(dark_bg.greenComponent() - ns.THEME_BG["dark"][1]) < 0.02
    and abs(dark_bg.blueComponent() - ns.THEME_BG["dark"][2]) < 0.02
)
sb2.set_theme("light"); pump(0.1)
light_bg = win2.backgroundColor().colorUsingColorSpace_(AK.NSColorSpace.sRGBColorSpace())
r["light_theme_backdrop_matches_app"] = (
    abs(light_bg.redComponent() - ns.THEME_BG["light"][0]) < 0.02
    and abs(light_bg.greenComponent() - ns.THEME_BG["light"][1]) < 0.02
    and abs(light_bg.blueComponent() - ns.THEME_BG["light"][2]) < 0.02
)
r["fresh_install_below_1100_hidden"] = sb2.collapsed and sb2.glass.isHidden() and detail_matches(sb2, hidden=True)

# pywebview-style window (white background + opaque titlebar container + shown before install)
win3 = AK.NSWindow.alloc().initWithContentRect_styleMask_backing_defer_(FN.NSMakeRect(180, 180, 1000, 650), mask, AK.NSBackingStoreBuffered, False)
win3.setBackgroundColor_(AK.NSColor.whiteColor())
tb3 = win3.contentView().superview().subviews().lastObject()
if hasattr(tb3, "setBackgroundColor_"):
    tb3.setBackgroundColor_(AK.NSColor.windowBackgroundColor())
win3.makeKeyAndOrderFront_(None); pump(0.2)
detail3 = AK.NSView.alloc().initWithFrame_(FN.NSMakeRect(0, 0, 600, 400))
sb3 = ns.NativeSidebar(win3, detail3, lambda _: None); sb3.install(collapsed=False); pump(0.3)
row0_win = sb3.controller.outline.convertRect_toView_(sb3.controller.outline.rectOfRow_(0), None)
titlebars3 = [v for v in win3.contentView().superview().subviews() if v is not sb3.container and hasattr(v, "backgroundColor")]
r["pywebview_window_bg_reset"] = win3.backgroundColor() != AK.NSColor.whiteColor()
r["pywebview_titlebar_bg_cleared"] = all(v.backgroundColor() is None or v.backgroundColor().alphaComponent() == 0 for v in titlebars3)
r["pywebview_glass_fits_container"] = (
    abs(sb3.glass.frame().origin.y - ns.MARGIN) < 1.0
    and abs(sb3.glass.frame().size.height - (sb3.container.bounds().size.height - 2 * ns.MARGIN)) < 1.0
)
r["pywebview_first_row_below_titlebar"] = (row0_win.origin.y + row0_win.size.height) <= (win3.frame().size.height - ns.TOP_INSET + 1.0)

checks = {k: v for k, v in r.items() if isinstance(v, bool)}
r["passed"] = all(checks.values())
(out / "report.json").write_text(json.dumps(r, indent=2))
print(json.dumps(r, indent=2)); sys.exit(0 if r["passed"] else 1)
