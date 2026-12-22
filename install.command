#!/bin/bash
# Build and open the standalone Tracker app.
set -e

DIR="$(cd "$(dirname "$0")" && pwd)"
PLIST_ID="com.abletontracker.menubar"
PLIST_PATH="$HOME/Library/LaunchAgents/$PLIST_ID.plist"
LOG_DIR="$HOME/.ableton_tracker"
PYTHON="$(command -v python3)"

mkdir -p "$LOG_DIR"

echo "Installing Ableton Tracker..."
echo "  Python:    $PYTHON"
echo "  App dir:   $DIR"
echo ""

# Ensure runtime packages are installed
if ! "$PYTHON" -c "import rumps" 2>/dev/null; then
    echo "Installing required package: rumps"
    "$PYTHON" -m pip install --user rumps
fi

if ! "$PYTHON" -c "import webview" 2>/dev/null; then
    echo "Installing required package: pywebview"
    "$PYTHON" -m pip install --user pywebview
fi

# Have launchd run Tracker's persistent bundle launcher directly.  `/usr/bin/open`
# can return successfully before LaunchServices has actually started an
# LSUIElement app, which leaves the login job exited and no menu-bar tracker.
launchctl unload "$PLIST_PATH" 2>/dev/null || true
rm -f "$PLIST_PATH"
# Clean up legacy background tracker started by start_tracker.command
if [ -f "$LOG_DIR/tracker.pid" ]; then
    kill "$(cat "$LOG_DIR/tracker.pid")" 2>/dev/null || true
    rm -f "$LOG_DIR/tracker.pid"
fi

"$PYTHON" "$DIR/build_app.py"

cat > "$PLIST_PATH" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
    <key>Label</key><string>$PLIST_ID</string>
    <key>ProgramArguments</key><array>
        <string>$DIR/dist/Tracker.app/Contents/MacOS/launcher</string>
        <string>--background</string>
    </array>
    <key>RunAtLoad</key><true/>
    <key>KeepAlive</key><true/>
    <key>ThrottleInterval</key><integer>10</integer>
    <key>StandardOutPath</key><string>$LOG_DIR/menubar.log</string>
    <key>StandardErrorPath</key><string>$LOG_DIR/menubar.log</string>
</dict></plist>
EOF

pkill -f "menubar.py" 2>/dev/null || true
launchctl load "$PLIST_PATH"

echo "Built Tracker.app. Tracker is now open and will start at login."
echo ""
echo "Checking macOS permissions..."
PERM_OK=1
AX_CHECK_PY='import ctypes, sys; lib = ctypes.CDLL("/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices"); lib.AXIsProcessTrusted.restype = ctypes.c_bool; sys.exit(0 if lib.AXIsProcessTrusted() else 1)'
AX_RUNNER="$DIR/dist/Tracker.app/Contents/MacOS/launcher"
AX_TRUSTED=0
if [ -x "$AX_RUNNER" ]; then
    "$AX_RUNNER" -c "$AX_CHECK_PY" 2>/dev/null || AX_TRUSTED=$?
else
    "$PYTHON" -c "$AX_CHECK_PY" 2>/dev/null || AX_TRUSTED=$?
fi
if [ "$AX_TRUSTED" -ne 0 ]; then
    PERM_OK=0
    echo ""
    echo "!!! TRACKING NEEDS ACCESSIBILITY PERMISSION !!!"
    echo "    Without it, Tracker cannot read which Ableton Live project is open."
    echo "    To allow it:"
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
echo "Apps: $DIR/dist"
echo "Log:  $LOG_DIR/tracker.log"
echo ""
read -rp "Press Enter to close..."
