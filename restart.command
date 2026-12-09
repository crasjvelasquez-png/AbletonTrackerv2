#!/bin/bash
# Restart Ableton Tracker so code changes take effect.
set -e

DIR="$(cd "$(dirname "$0")" && pwd)"
PLIST_ID="com.abletontracker.menubar"
PLIST_PATH="$HOME/Library/LaunchAgents/$PLIST_ID.plist"
DATA_DIR="$HOME/.ableton_tracker"
TRACKER_LOG="$DATA_DIR/tracker.log"
DASHBOARD_LOG="$DATA_DIR/dashboard.log"
PID_FILE="$DATA_DIR/tracker.pid"
PYTHON="$(command -v python3)"

mkdir -p "$DATA_DIR"
LOG_MARK="$(wc -l < "$TRACKER_LOG" 2>/dev/null || echo 0)"

echo "Restarting Ableton Tracker..."
echo ""

# Stop the dashboard server if it's running so the next open uses fresh code.
pkill -f "dashboard.py" 2>/dev/null || true

# Wipe cached bytecode so Python re-reads source on next launch.
rm -rf "$DIR/__pycache__"

if [ -f "$PLIST_PATH" ]; then
    echo "Mode: LaunchAgent / menu bar"
    launchctl unload "$PLIST_PATH" 2>/dev/null || true
    pkill -f "menubar.py" 2>/dev/null || true
    sleep 1
    "$PYTHON" "$DIR/build_app.py"
    launchctl load "$PLIST_PATH"
    echo "Relaunched menu bar tracker."
    echo ""
    echo "Menu bar log:  $DATA_DIR/menubar.log"
else
    echo "Mode: standalone Tracker.app / menu bar"
    if [ -f "$PID_FILE" ]; then
        PID="$(cat "$PID_FILE")"
        kill "$PID" 2>/dev/null || true
        rm -f "$PID_FILE"
    fi
    pkill -f "menubar.py" 2>/dev/null || true
    sleep 1
    "$PYTHON" "$DIR/build_app.py"
    "$DIR/dist/Tracker.app/Contents/MacOS/launcher" --background &
    echo "Relaunched Tracker.app menu bar."
    echo ""
    echo "Tracker log:   $TRACKER_LOG"
fi

# A rebuild must never silently cost the Accessibility grant (that stops tracking).
echo "Checking macOS permissions..."
sleep 2
PERM_OK=1
AX_CHECK_PY='import ctypes, sys; lib = ctypes.CDLL("/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices"); lib.AXIsProcessTrusted.restype = ctypes.c_bool; sys.exit(0 if lib.AXIsProcessTrusted() else 1)'
AX_RUNNER="$DIR/dist/Tracker.app/Contents/MacOS/launcher"
AX_TRUSTED=0
if [ -x "$AX_RUNNER" ]; then
    "$AX_RUNNER" -c "$AX_CHECK_PY" 2>/dev/null || AX_TRUSTED=$?
else
    "$PYTHON" -c "$AX_CHECK_PY" 2>/dev/null || AX_TRUSTED=$?
fi
if [ "$AX_TRUSTED" -ne 0 ] || tail -n +"$((LOG_MARK + 1))" "$TRACKER_LOG" 2>/dev/null | grep -q "Accessibility permission is unavailable"; then
    PERM_OK=0
    echo ""
    echo "!!! TRACKING IS NOT WORKING: Tracker does not have Accessibility permission. !!!"
    echo "    Without it, Tracker cannot read which Ableton Live project is open."
    echo "    To fix it:"
    echo "      1. Open System Settings > Privacy & Security > Accessibility."
    echo "      2. If Tracker is already listed, select it and click (-), then click (+) and add:"
    echo "         $DIR/dist/Tracker.app"
    echo "      3. Turn the switch next to Tracker ON."
    echo ""
fi
NOTIFY_BIN="$DIR/dist/Tracker.app/Contents/Resources/Tracker Notifications.app/Contents/MacOS/tracker-notify"
if [ -x "$NOTIFY_BIN" ]; then
    NOTIFY_STATUS="$("$NOTIFY_BIN" --status 2>/dev/null || true)"
    if echo "$NOTIFY_STATUS" | grep -q "authorization=1"; then
        PERM_OK=0
        echo ""
        echo "Notifications are turned off for Tracker."
        echo "    To turn them on: open System Settings > Notifications > Tracker"
        echo "    and turn on Allow Notifications."
        echo ""
    elif echo "$NOTIFY_STATUS" | grep -q "authorization=0"; then
        echo "Notifications: not yet authorized (macOS will ask on first reminder)."
    elif ! echo "$NOTIFY_STATUS" | grep -Eq "authorization=(2|3|4)"; then
        PERM_OK=0
        echo ""
        echo "Could not verify notification permission (${NOTIFY_STATUS:-no output})."
        echo "    Check System Settings > Notifications > Tracker."
        echo ""
    fi
fi
if [ "$PERM_OK" -eq 1 ]; then
    echo "Permissions OK."
fi
echo ""
echo "Dashboard log: $DASHBOARD_LOG"
echo ""
echo "If your dashboard was open, reopen it so it starts with fresh code."
echo ""
read -rp "Press Enter to close..."
