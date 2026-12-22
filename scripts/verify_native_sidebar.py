#!/usr/bin/env python3
"""E2E: real NSWindow + always-visible docked glass sidebar. Writes report.json + screenshots.

Failure modes covered: rows missing or wrong labels or section headings present,
selection not reaching the callback, sidebar hiding after a pick, programmatic
select echoing back, detail view overlapping behind the sidebar instead of sitting
beside it, toolbar toggle not flipping expanded (232px) <-> compact (56px),
compact cells missing tooltips/accessibility labels or showing clipped text,
window resize across 1100px not auto-switching or clobbering manual toggle within
the same side of the breakpoint.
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

def detail_matches(sidebar, width):
    cw = sidebar.container.bounds().size.width
    df = sidebar.detail_view.frame()
    expected_x = width + 2 * ns.MARGIN
    return abs(df.origin.x - expected_x) < 1.0 and abs(df.size.width - (cw - expected_x)) < 1.0

pump(0.6)
ov = sb.controller.outline
r = {}
titles = [ov.itemAtRow_(i).title for i in range(ov.numberOfRows())]
r["rows"] = titles
<<<<<<< Updated upstream
r["rows_exact_no_headings"] = titles == ["Projects", "Activity", "Settings"]
r["rows_have_icons"] = all(ov.viewAtColumn_row_makeIfNecessary_(0, i, True).imageView().image() is not None for i in range(3))
r["pill_rows_custom"] = isinstance(ov.rowViewAtRow_makeIfNecessary_(0, True), ns.PillRowView)
r["row_height_large"] = ov.rowHeight() >= 38
r["glass_always_visible_expanded"] = (
    not sb.collapsed
    and sb.glass.superview() is sb.container
    and sb.glass.alphaValue() == 1.0
    and sb.glass.frame().origin.x == ns.MARGIN
    and abs(sb.glass.frame().size.width - ns.EXPANDED_WIDTH) < 1.0
)
r["detail_beside_expanded"] = detail_matches(sb, ns.EXPANDED_WIDTH)
r["initial_selection_silent"] = picked == [] and ov.itemAtRow_(ov.selectedRow()).view_id == "board"

for name in ("Settings", "Activity", "Projects"):
    ov.selectRowIndexes_byExtendingSelection_(FN.NSIndexSet.indexSetWithIndex_(titles.index(name)), False); pump(0.1)
r["callback_sequence_ok"] = picked == ["settings", "dashboard", "board"]
pump(0.4)
r["never_hides_after_pick"] = (
    not sb.collapsed
    and sb.glass.frame().origin.x == ns.MARGIN
    and sb.glass.alphaValue() == 1.0
    and abs(sb.glass.frame().size.width - ns.EXPANDED_WIDTH) < 1.0
)
=======
r["rows_exact_no_headings"] = titles == ["Board", "Activity", "Settings"]
r["rows_have_icons"] = all(ov.viewAtColumn_row_makeIfNecessary_(0, i, True).imageView().image() is not None for i in range(3))
r["pill_rows_custom"] = isinstance(ov.rowViewAtRow_makeIfNecessary_(0, True), ns.PillRowView)
r["row_height_large"] = ov.rowHeight() >= 38
r["glass_floats_over_detail"] = sb.glass.superview() is sb.container and sb.container.subviews()[-1] is sb.glass
r["initial_selection_silent"] = picked == [] and ov.itemAtRow_(ov.selectedRow()).view_id == "board"
for name in ("Settings", "Activity", "Board"):
    ov.selectRowIndexes_byExtendingSelection_(FN.NSIndexSet.indexSetWithIndex_(titles.index(name)), False); pump(0.1)
r["callback_sequence_ok"] = picked == ["settings", "dashboard", "board"]
pump(0.5)
r["hides_after_user_pick"] = sb.collapsed and sb.glass.frame().origin.x < 0 and sb.glass.alphaValue() == 0
>>>>>>> Stashed changes
shot("after_pick.png")

n = len(picked); sb.select("settings"); pump(0.1)
r["programmatic_select_silent"] = len(picked) == n
<<<<<<< Updated upstream
r["programmatic_select_keeps_expanded"] = not sb.collapsed
sb.select("board"); pump(0.2)
shot("expanded.png")

=======
r["programmatic_select_keeps_open"] = not sb.collapsed
sb.select("board"); pump(0.2)
shot("open.png")
w_open = detail.frame().size.width
>>>>>>> Stashed changes
# toolbar toggle path: send toggleSidebar: through the responder chain like the toolbar button does
win.makeFirstResponder_(detail)
r["toggle_reaches_sidebar"] = bool(detail.tryToPerform_with_(b"toggleSidebar:", None)); pump(0.5)
r["compact_via_responder_chain"] = (
    sb.collapsed
    and sb.glass.frame().origin.x == ns.MARGIN
    and sb.glass.alphaValue() == 1.0
    and abs(sb.glass.frame().size.width - ns.COMPACT_WIDTH) < 1.0
)
r["detail_beside_compact"] = detail_matches(sb, ns.COMPACT_WIDTH)
compact_cells = [ov.viewAtColumn_row_makeIfNecessary_(0, i, True) for i in range(3)]
r["compact_cells_icon_only_accessible"] = all(
    c.textField().isHidden()
    and c.toolTip() == titles[i]
    and c.accessibilityLabel() == titles[i]
    for i, c in enumerate(compact_cells)
)
shot("compact.png")

sb.toggle(); pump(0.5)
r["expanded_after_toggle"] = (
    not sb.collapsed
    and sb.glass.frame().origin.x == ns.MARGIN
    and abs(sb.glass.frame().size.width - ns.EXPANDED_WIDTH) < 1.0
)
r["detail_restored_beside_expanded"] = detail_matches(sb, ns.EXPANDED_WIDTH)

# Resize below AUTO_BREAKPOINT (1100px) -> auto-compact
f = win.frame()
win.setFrame_display_(FN.NSMakeRect(f.origin.x, f.origin.y, 1000, f.size.height), True); pump(0.5)
r["auto_compact_below_1100"] = (
    sb.collapsed
    and abs(sb.glass.frame().size.width - ns.COMPACT_WIDTH) < 1.0
    and detail_matches(sb, ns.COMPACT_WIDTH)
)
# Manual toggle below 1100 stays expanded when resizing within <1100
sb.toggle(); pump(0.4)
win.setFrame_display_(FN.NSMakeRect(f.origin.x, f.origin.y, 960, f.size.height), True); pump(0.3)
r["manual_toggle_preserved_within_side"] = (not sb.collapsed) and abs(sb.glass.frame().size.width - ns.EXPANDED_WIDTH) < 1.0

# Cross above 1100 -> below 1100 -> above 1100 auto-expands
win.setFrame_display_(FN.NSMakeRect(f.origin.x, f.origin.y, 1200, f.size.height), True); pump(0.4)
win.setFrame_display_(FN.NSMakeRect(f.origin.x, f.origin.y, 1000, f.size.height), True); pump(0.4)
win.setFrame_display_(FN.NSMakeRect(f.origin.x, f.origin.y, 1220, f.size.height), True); pump(0.5)
r["auto_expand_above_1100"] = (
    not sb.collapsed
    and abs(sb.glass.frame().size.width - ns.EXPANDED_WIDTH) < 1.0
    and detail_matches(sb, ns.EXPANDED_WIDTH)
)

# Fresh install on a window narrower than 1100 starts compact automatically
win2 = AK.NSWindow.alloc().initWithContentRect_styleMask_backing_defer_(FN.NSMakeRect(160, 160, 1000, 640), mask, AK.NSBackingStoreBuffered, False)
detail2 = AK.NSView.alloc().initWithFrame_(FN.NSMakeRect(0, 0, 600, 400))
sb2 = ns.NativeSidebar(win2, detail2, lambda _: None); sb2.install(); pump(0.2)
r["fresh_install_below_1100_compact"] = sb2.collapsed and abs(sb2.glass.frame().size.width - ns.COMPACT_WIDTH) < 1.0 and detail_matches(sb2, ns.COMPACT_WIDTH)

checks = {k: v for k, v in r.items() if isinstance(v, bool)}
r["passed"] = all(checks.values())
(out / "report.json").write_text(json.dumps(r, indent=2))
print(json.dumps(r, indent=2)); sys.exit(0 if r["passed"] else 1)
