"""Native macOS collapsible glass sidebar for the Tracker window.

The sidebar is a rounded glass panel (232px) docked on the left when open, with
the detail view sized beside it. Collapsing hides the sidebar completely so the
detail view fills the full window width.
"""
from __future__ import annotations

from typing import Callable

import AppKit as AK
import Foundation as FN
import objc

# (view id, label, SF Symbol). Flat list, no section headings.
ITEMS = [
    ("board", "Projects", "rectangle.split.3x1"),
    ("dashboard", "Activity", "chart.bar.xaxis"),
    ("settings", "Settings", "gearshape"),
]
DEFAULT_VIEW = "board"
EXPANDED_WIDTH = 232
COMPACT_WIDTH = 56
AUTO_BREAKPOINT = 1100
SIDEBAR_WIDTH = EXPANDED_WIDTH
MARGIN = 10            # gap between the glass panel and the window edges
TOP_INSET = 52         # rows start below the traffic lights / toolbar
ROW_HEIGHT = 40
PILL_RADIUS = 11
CORNER_RADIUS = 18
ANIM_SECONDS = 0.16
THEME_BG = {
    "dark": (0x18 / 255.0, 0x18 / 255.0, 0x1A / 255.0),
    "light": (0xF3 / 255.0, 0xF4 / 255.0, 0xF6 / 255.0),
}
THEME_ACCENT = {
    "dark": (0x65 / 255.0, 0xE8 / 255.0, 0xBB / 255.0),
    "light": (0x25 / 255.0, 0x63 / 255.0, 0xB8 / 255.0),
}


def _theme_accent(appearance):
    r, g, b = THEME_ACCENT["dark" if _is_dark_appearance(appearance) else "light"]
    return AK.NSColor.colorWithSRGBRed_green_blue_alpha_(r, g, b, 1.0)


def _is_dark_appearance(appearance) -> bool:
    if appearance is None:
        return True
    try:
        match = appearance.bestMatchFromAppearancesWithNames_(
            [AK.NSAppearanceNameDarkAqua, AK.NSAppearanceNameAqua]
        )
        return match == AK.NSAppearanceNameDarkAqua
    except Exception:
        return True


def _clear_titlebar_background(window) -> None:
    """Undo pywebview's opaque NSTitlebarContainerView background so full-size glass shows through."""
    try:
        content = window.contentView()
        frame_view = content.superview() if content is not None else None
        if frame_view is None:
            return
        for sub in frame_view.subviews():
            if "TitlebarContainer" in type(sub).__name__ and hasattr(sub, "setBackgroundColor_"):
                sub.setBackgroundColor_(AK.NSColor.clearColor())
    except Exception:
        pass


class _Row:
    def __init__(self, view_id, title, symbol):
        self.view_id, self.title, self.symbol = view_id, title, symbol
        self.is_group = False  # kept for callers/tests; there are no group rows
        self.children = []


def build_rows():
    return [_Row(v, label, sym) for v, label, sym in ITEMS]


def _reduce_motion():
    try:
        return bool(AK.NSWorkspace.sharedWorkspace().accessibilityDisplayShouldReduceMotion())
    except Exception:
        return False


class PillRowView(AK.NSTableRowView):
    """Selection pill: rounded, with Tracker's theme accent fill and border."""

    def drawSelectionInRect_(self, dirty):
        if self.selectionHighlightStyle() == AK.NSTableViewSelectionHighlightStyleNone:
            return
        rect = FN.NSInsetRect(self.bounds(), 8, 2)
        path = AK.NSBezierPath.bezierPathWithRoundedRect_xRadius_yRadius_(rect, PILL_RADIUS, PILL_RADIUS)
        dark = _is_dark_appearance(self.effectiveAppearance())
        accent = _theme_accent(self.effectiveAppearance())
        accent.colorWithAlphaComponent_(0.16 if dark else 0.12).setFill()
        path.fill()
        accent.colorWithAlphaComponent_(0.36 if dark else 0.30).setStroke()
        path.setLineWidth_(1.0)
        path.stroke()

    def isEmphasized(self):
        return False  # keep our own pill colors even when the list has focus


class SidebarCellView(AK.NSTableCellView):
    """Sidebar row cell supporting expanded (icon + label) and compact (icon-only) modes."""

    def initWithFrame_(self, frame):
        self = objc.super(SidebarCellView, self).initWithFrame_(frame)
        if self is None:
            return None
        self.setIdentifier_("SidebarCell")
        text = AK.NSTextField.labelWithString_("")
        text.setTranslatesAutoresizingMaskIntoConstraints_(False)
        image = AK.NSImageView.alloc().init()
        image.setTranslatesAutoresizingMaskIntoConstraints_(False)
        self.addSubview_(image)
        self.addSubview_(text)
        self.setTextField_(text)
        self.setImageView_(image)
        self._expanded_constraints = (
            image.leadingAnchor().constraintEqualToAnchor_constant_(self.leadingAnchor(), 20),
            text.leadingAnchor().constraintEqualToAnchor_constant_(image.trailingAnchor(), 10),
            text.trailingAnchor().constraintLessThanOrEqualToAnchor_constant_(self.trailingAnchor(), -12),
        )
        self._compact_constraints = (
            image.centerXAnchor().constraintEqualToAnchor_(self.centerXAnchor()),
        )
        for c in (
            image.widthAnchor().constraintEqualToConstant_(22),
            image.centerYAnchor().constraintEqualToAnchor_(self.centerYAnchor()),
            text.centerYAnchor().constraintEqualToAnchor_(self.centerYAnchor()),
        ):
            c.setActive_(True)
        for c in self._expanded_constraints:
            c.setActive_(True)
        self._compact = None
        return self

    @objc.python_method
    def apply_mode(self, compact: bool, title: str):
        self.setToolTip_(title if compact else None)
        self.setAccessibilityLabel_(title)
        if self._compact == compact:
            return
        self._compact = compact
        if compact:
            for c in self._expanded_constraints:
                c.setActive_(False)
            for c in self._compact_constraints:
                c.setActive_(True)
            self.textField().setHidden_(True)
        else:
            for c in self._compact_constraints:
                c.setActive_(False)
            for c in self._expanded_constraints:
                c.setActive_(True)
            self.textField().setHidden_(False)

    @objc.python_method
    def apply_selected(self, selected: bool, appearance=None):
        weight = AK.NSFontWeightSemibold if selected else AK.NSFontWeightMedium
        self.textField().setFont_(AK.NSFont.systemFontOfSize_weight_(14, weight))
        self.textField().setTextColor_(
            AK.NSColor.labelColor() if selected else AK.NSColor.secondaryLabelColor()
        )
        tint = _theme_accent(appearance or self.effectiveAppearance()) if selected else AK.NSColor.secondaryLabelColor()
        self.imageView().setContentTintColor_(tint)


class SidebarController(AK.NSObject):
    """Outline-view data source + delegate. Calls on_select(view_id) on user selection."""

    def initWithSelect_(self, on_select):
        self = objc.super(SidebarController, self).init()
        if self is None:
            return None
        self.on_select = on_select
        self.rows = build_rows()
        self.outline = None
        self._silent = False
        self._selection_changed = False
        self._selected_view_id = None
        self.compact = False
        return self

    # --- data source -------------------------------------------------
    def outlineView_numberOfChildrenOfItem_(self, ov, item):
        return len(self.rows) if item is None else 0

    def outlineView_child_ofItem_(self, ov, index, item):
        return self.rows[index]

    def outlineView_isItemExpandable_(self, ov, item):
        return False

    # --- delegate ----------------------------------------------------
    def outlineView_isGroupItem_(self, ov, item):
        return False

    def outlineView_shouldSelectItem_(self, ov, item):
        return True

    def outlineView_rowViewForItem_(self, ov, item):
        return PillRowView.alloc().init()

    def outlineView_viewForTableColumn_item_(self, ov, column, item):
        cell = ov.makeViewWithIdentifier_owner_("SidebarCell", self)
        if cell is None:
            cell = SidebarCellView.alloc().initWithFrame_(FN.NSMakeRect(0, 0, 200, ROW_HEIGHT))
        cell.textField().setStringValue_(item.title)
        cell.textField().setFont_(AK.NSFont.systemFontOfSize_weight_(14, AK.NSFontWeightMedium))
        cell.textField().setTextColor_(AK.NSColor.labelColor())
        img = AK.NSImage.imageWithSystemSymbolName_accessibilityDescription_(item.symbol, item.title)
        if img is not None:
            cfg = AK.NSImageSymbolConfiguration.configurationWithPointSize_weight_scale_(
                16, AK.NSFontWeightMedium, AK.NSImageSymbolScaleMedium)
            img = img.imageWithSymbolConfiguration_(cfg)
        cell.imageView().setImage_(img)
        cell.apply_mode(self.compact, item.title)
        cell.apply_selected(item.view_id == self._selected_view_id, ov.effectiveAppearance())
        return cell

    @objc.python_method
    def refresh_row_styles(self):
        if self.outline is None:
            return
        appearance = self.outline.effectiveAppearance()
        for row_idx, item in enumerate(self.rows):
            cell = self.outline.viewAtColumn_row_makeIfNecessary_(0, row_idx, False)
            if cell is not None and hasattr(cell, "apply_selected"):
                cell.apply_selected(item.view_id == self._selected_view_id, appearance)
            row_view = self.outline.rowViewAtRow_makeIfNecessary_(row_idx, False)
            if row_view is not None:
                row_view.setNeedsDisplay_(True)
        self.outline.setNeedsDisplay_(True)

    @objc.python_method
    def set_compact(self, compact: bool):
        self.compact = bool(compact)
        if self.outline is None:
            return
        for row_idx, item in enumerate(self.rows):
            cell = self.outline.viewAtColumn_row_makeIfNecessary_(0, row_idx, False)
            if cell is not None and hasattr(cell, "apply_mode"):
                cell.apply_mode(self.compact, item.title)
        self.outline.sizeLastColumnToFit()

    def outlineViewSelectionDidChange_(self, note):
        if self._silent:
            return
        row = self.outline.selectedRow()
        if row < 0:
            return
        item = self.outline.itemAtRow_(row)
        if item is not None:
            self._selected_view_id = item.view_id
            self.refresh_row_styles()
            self._selection_changed = True
            self.on_select(item.view_id)

    def outlineClicked_(self, sender):
        if self._silent:
            return
        if self._selection_changed:
            self._selection_changed = False
            return
        row = sender.clickedRow()
        if row < 0:
            return
        item = self.outline.itemAtRow_(row)
        if item is not None:
            self.on_select(item.view_id)

    # --- programmatic selection (no callback) ------------------------
    @objc.python_method
    def select(self, view_id, notify=False):
        self._silent = not notify
        try:
            for item in self.rows:
                if item.view_id == view_id:
                    self._selected_view_id = view_id
                    row = self.outline.rowForItem_(item)
                    self.outline.selectRowIndexes_byExtendingSelection_(
                        FN.NSIndexSet.indexSetWithIndex_(row), False)
                    self.refresh_row_styles()
                    return True
            return False
        finally:
            self._silent = False


class GlassContainerView(AK.NSView):
    """Window content: detail view underneath, glass sidebar on top.

    Sits in the responder chain above the web view, so the window's
    "Toggle Sidebar" button and View > Show/Hide Sidebar reach toggleSidebar_.
    """

    def toggleSidebar_(self, sender):
        owner = getattr(self, "owner", None)
        if owner is not None:
            owner.toggle()

    def validateMenuItem_(self, item):
        owner = getattr(self, "owner", None)
        if item.action() == b"toggleSidebar:" and owner is not None:
            item.setTitle_("Show Sidebar" if owner.collapsed else "Hide Sidebar")
        return True


class WindowResizeObserver(AK.NSObject):
    """Forwards window resize and close notifications to NativeSidebar."""

    def initWithOwner_(self, owner):
        self = objc.super(WindowResizeObserver, self).init()
        if self is None:
            return None
        self.owner = owner
        return self

    def windowDidResize_(self, note):
        owner = getattr(self, "owner", None)
        if owner is not None:
            owner._handle_window_resize()

    def windowWillClose_(self, note):
        FN.NSNotificationCenter.defaultCenter().removeObserver_(self)
        self.owner = None


def _rounded_mask(radius):
    size = radius * 2 + 1
    def _draw(rect):
        AK.NSColor.blackColor().setFill()
        AK.NSBezierPath.bezierPathWithRoundedRect_xRadius_yRadius_(rect, radius, radius).fill()
        return True
    img = AK.NSImage.imageWithSize_flipped_drawingHandler_(FN.NSMakeSize(size, size), False, _draw)
    img.setCapInsets_(AK.NSEdgeInsetsMake(radius, radius, radius, radius))
    img.setResizingMode_(AK.NSImageResizingModeStretch)
    return img


class BorderView(AK.NSView):
    """Hairline rounded outline drawn on top of the glass; never intercepts clicks."""

    def hitTest_(self, point):
        return None

    def isOpaque(self):
        return False

    def drawRect_(self, rect):
        path = AK.NSBezierPath.bezierPathWithRoundedRect_xRadius_yRadius_(
            FN.NSInsetRect(self.bounds(), 0.5, 0.5), CORNER_RADIUS - 0.5, CORNER_RADIUS - 0.5)
        path.setLineWidth_(1.0)
        if _is_dark_appearance(self.effectiveAppearance()):
            AK.NSColor.colorWithWhite_alpha_(1.0, 0.16).setStroke()
        else:
            AK.NSColor.colorWithWhite_alpha_(0.0, 0.10).setStroke()
        path.stroke()


def _make_glass(frame):
    """Real Liquid Glass on macOS 26+, frosted vibrancy fallback elsewhere."""
    glass_cls = getattr(AK, "NSGlassEffectView", None)
    if glass_cls is not None:
        glass = glass_cls.alloc().initWithFrame_(frame)
        if hasattr(glass, "setCornerRadius_"):
            glass.setCornerRadius_(CORNER_RADIUS)
        return glass, True
    glass = AK.NSVisualEffectView.alloc().initWithFrame_(frame)
    glass.setMaterial_(AK.NSVisualEffectMaterialHUDWindow)
    glass.setBlendingMode_(AK.NSVisualEffectBlendingModeWithinWindow)  # blur the dashboard behind
    glass.setState_(AK.NSVisualEffectStateActive)
    glass.setMaskImage_(_rounded_mask(CORNER_RADIUS))  # clips the blur to the rounded shape
    return glass, False


class NativeSidebar:
    """Collapsible glass sidebar (232px when open, hidden when collapsed) beside the detail view."""

    def __init__(
        self,
        window,
        detail_view,
        on_select: Callable[[str], None],
        on_collapse_change: Callable[[bool], None] | None = None,
    ):
        self.window = window
        self.detail_view = detail_view
        self._on_collapse_change = on_collapse_change
        self.toggle_button = None
        def _picked(view_id):
            on_select(view_id)
            self.set_collapsed(True)

        self.controller = SidebarController.alloc().initWithSelect_(_picked)
        self._collapsed = False
        self._last_below_breakpoint = None
        self._resize_observer = None

        outline = AK.NSOutlineView.alloc().init()
        outline.setHeaderView_(None)
        outline.setBackgroundColor_(AK.NSColor.clearColor())
        outline.setSelectionHighlightStyle_(AK.NSTableViewSelectionHighlightStyleRegular)
        if hasattr(outline, "setStyle_"):
            outline.setStyle_(AK.NSTableViewStylePlain)
        outline.setIndentationPerLevel_(0)
        outline.setRowSizeStyle_(AK.NSTableViewRowSizeStyleCustom)
        outline.setRowHeight_(ROW_HEIGHT)
        outline.setIntercellSpacing_(FN.NSMakeSize(0, 4))
        column = AK.NSTableColumn.alloc().initWithIdentifier_("main")
        outline.addTableColumn_(column)
        outline.setOutlineTableColumn_(column)
        outline.setDataSource_(self.controller)
        outline.setDelegate_(self.controller)
        outline.setTarget_(self.controller)
        outline.setAction_("outlineClicked:")
        self.controller.outline = outline

        self.scroll = AK.NSScrollView.alloc().init()
        self.scroll.setDocumentView_(outline)
        self.scroll.setDrawsBackground_(False)
        self.scroll.setHasVerticalScroller_(True)
        self.scroll.setAutohidesScrollers_(True)
        self.scroll.setAutomaticallyAdjustsContentInsets_(False)
        self.scroll.setContentInsets_(AK.NSEdgeInsetsMake(TOP_INSET - MARGIN, 0, 8, 0))

        self.glass, self.real_glass = _make_glass(FN.NSMakeRect(0, 0, EXPANDED_WIDTH, 400))
        if self.real_glass and hasattr(self.glass, "setContentView_"):
            self.glass.setContentView_(self.scroll)
        else:
            self.scroll.setFrame_(self.glass.bounds())
            self.scroll.setAutoresizingMask_(AK.NSViewWidthSizable | AK.NSViewHeightSizable)
            self.glass.addSubview_(self.scroll)
        border = BorderView.alloc().initWithFrame_(self.glass.bounds())
        border.setAutoresizingMask_(AK.NSViewWidthSizable | AK.NSViewHeightSizable)
        self.glass.addSubview_(border)
        self.border = border

        self.container = GlassContainerView.alloc().initWithFrame_(FN.NSMakeRect(0, 0, 900, 600))
        self.container.owner = self

    @staticmethod
    def _shadow():
        shadow = AK.NSShadow.alloc().init()
        shadow.setShadowBlurRadius_(18)
        shadow.setShadowOffset_(FN.NSMakeSize(0, -4))
        shadow.setShadowColor_(AK.NSColor.colorWithWhite_alpha_(0, 0.28))
        return shadow

    def _panel_frame(self, collapsed=None):
        if collapsed is None:
            collapsed = self._collapsed
        h = self.container.bounds().size.height
        x = -(SIDEBAR_WIDTH + MARGIN * 2) if collapsed else MARGIN
        return FN.NSMakeRect(x, MARGIN, SIDEBAR_WIDTH, max(h - MARGIN * 2, 0))

    def _detail_frame(self, collapsed=None):
        if collapsed is None:
            collapsed = self._collapsed
        bounds = self.container.bounds()
        if collapsed:
            return FN.NSMakeRect(0, 0, bounds.size.width, bounds.size.height)
        dx = SIDEBAR_WIDTH + 2 * MARGIN
        return FN.NSMakeRect(dx, 0, max(bounds.size.width - dx, 0), bounds.size.height)

    def _sync_frames(self, compact=None):
        self.detail_view.setFrame_(self._detail_frame(compact))
        self.glass.setFrame_(self._panel_frame(compact))
        self.controller.outline.sizeLastColumnToFit()

    def set_theme(self, theme: str | None = None):
        """Sync native window appearance and backdrop color with the web theme."""
        if theme not in THEME_BG:
            theme = "dark" if _is_dark_appearance(self.window.effectiveAppearance()) else "light"
        app_name = AK.NSAppearanceNameDarkAqua if theme == "dark" else AK.NSAppearanceNameAqua
        appearance = AK.NSAppearance.appearanceNamed_(app_name)
        if appearance is not None:
            self.window.setAppearance_(appearance)
        r, g, b = THEME_BG[theme]
        self.window.setBackgroundColor_(AK.NSColor.colorWithSRGBRed_green_blue_alpha_(r, g, b, 1.0))
        _clear_titlebar_background(self.window)
        self.controller.refresh_row_styles()
        self.border.setNeedsDisplay_(True)

    def _handle_window_resize(self):
        win_w = self.window.frame().size.width
        below = win_w < AUTO_BREAKPOINT
        if self._last_below_breakpoint is None:
            self._last_below_breakpoint = below
        elif below != self._last_below_breakpoint:
            self._last_below_breakpoint = below
            if below:
                self.set_collapsed(True, animate=True)
        else:
            self._sync_frames(self._collapsed)

    def install(self, initial=DEFAULT_VIEW, collapsed=True):
        frame = self.window.frame()
        self.window.setStyleMask_(self.window.styleMask() | AK.NSWindowStyleMaskFullSizeContentView)
        self.window.setTitlebarAppearsTransparent_(True)
        self.window.setTitleVisibility_(AK.NSWindowTitleHidden)
        if hasattr(self.window, "setTitlebarSeparatorStyle_"):
            self.window.setTitlebarSeparatorStyle_(AK.NSTitlebarSeparatorStyleNone)
        content = self.window.contentRectForFrameRect_(frame)
        self.container.setFrame_(FN.NSMakeRect(0, 0, content.size.width, content.size.height))
        self.container.setAutoresizingMask_(AK.NSViewWidthSizable | AK.NSViewHeightSizable)

        self._last_below_breakpoint = frame.size.width < AUTO_BREAKPOINT
        self._collapsed = bool(collapsed)
        self.controller.set_compact(False)

        # Keep the web navigation clickable across the transparent title bar.
        # A full-width NSToolbar consumes clicks even in its flexible space.
        self.window.setContentView_(self.container)
        self.window.setFrame_display_(frame, True)
        self.set_theme()

        # Detail view sits beside the sidebar so nothing is obscured behind the glass.
        self.detail_view.setFrame_(self._detail_frame(self._collapsed))
        self.detail_view.setAutoresizingMask_(AK.NSViewWidthSizable | AK.NSViewHeightSizable)
        self.container.addSubview_(self.detail_view)

        self.glass.setFrame_(self._panel_frame(self._collapsed))
        self.glass.setAlphaValue_(0.0 if self._collapsed else 1.0)
        self.glass.setHidden_(self._collapsed)
        self.glass.setAutoresizingMask_(AK.NSViewHeightSizable | AK.NSViewMaxXMargin)
        self.container.addSubview_positioned_relativeTo_(self.glass, AK.NSWindowAbove, self.detail_view)

        icon = AK.NSImage.imageWithSystemSymbolName_accessibilityDescription_(
            "sidebar.left", "Toggle sidebar")
        toggle = AK.NSButton.buttonWithImage_target_action_(icon, self.container, "toggleSidebar:")
        toggle.setBordered_(False)
        toggle.setContentTintColor_(AK.NSColor.secondaryLabelColor())
        toggle.setFrame_(FN.NSMakeRect(88, self.container.bounds().size.height - 47, 36, 32))
        toggle.setAutoresizingMask_(AK.NSViewMinYMargin | AK.NSViewMaxXMargin)
        self.container.addSubview_(toggle)
        self.toggle_button = toggle
        self._update_toggle_accessibility()

        self.controller.outline.reloadData()
        self.controller.select(initial)
        self._sync_frames(self._collapsed)

        if self._resize_observer is None:
            self._resize_observer = WindowResizeObserver.alloc().initWithOwner_(self)
            center = FN.NSNotificationCenter.defaultCenter()
            center.addObserver_selector_name_object_(
                self._resize_observer, "windowDidResize:", AK.NSWindowDidResizeNotification, self.window
            )
            center.addObserver_selector_name_object_(
                self._resize_observer, "windowWillClose:", AK.NSWindowWillCloseNotification, self.window
            )

    def _update_toggle_accessibility(self):
        if self.toggle_button is None:
            return
        label = "Show sidebar" if self._collapsed else "Hide sidebar"
        self.toggle_button.setToolTip_(label)
        self.toggle_button.setAccessibilityLabel_(label)

    def _notify_collapse_change(self):
        self._update_toggle_accessibility()
        if callable(self._on_collapse_change):
            try:
                self._on_collapse_change(self._collapsed)
            except Exception:
                pass

    def select(self, view_id):
        return self.controller.select(view_id)

    def set_collapsed(self, collapsed, animate=True):
        collapsed = bool(collapsed)
        if collapsed == self._collapsed:
            return
        self._collapsed = collapsed
        self._notify_collapse_change()
        glass_target = self._panel_frame(collapsed)
        detail_target = self._detail_frame(collapsed)
        alpha_target = 0.0 if collapsed else 1.0
        if not collapsed:
            # Keyboard selections may close the panel without a paired click.
            self.controller._selection_changed = False
            self.glass.setHidden_(False)
        if animate and not _reduce_motion():
            def _anim(ctx):
                ctx.setDuration_(ANIM_SECONDS)
                ctx.setAllowsImplicitAnimation_(True)
                self.glass.animator().setFrame_(glass_target)
                self.glass.animator().setAlphaValue_(alpha_target)
                self.detail_view.animator().setFrame_(detail_target)
            def _done():
                if self._collapsed:
                    self.glass.setHidden_(True)
                self.controller.outline.sizeLastColumnToFit()
            AK.NSAnimationContext.runAnimationGroup_completionHandler_(_anim, _done)
        else:
            self.glass.setFrame_(glass_target)
            self.glass.setAlphaValue_(alpha_target)
            self.glass.setHidden_(collapsed)
            self.detail_view.setFrame_(detail_target)
            self.controller.outline.sizeLastColumnToFit()

    def toggle(self):
        self.set_collapsed(not self._collapsed)

    @property
    def collapsed(self):
        return self._collapsed
