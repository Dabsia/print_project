#!/bin/sh
# Opens the printer screen full-screen on the Pi's touchscreen.
# Started when the Pi's desktop starts (install.sh sets this up).
set -eu

CONFIG="${YSP_AGENT_CONFIG:-/etc/yoursmartprint/agent.json}"

# The screen page gets the printer key after the # in its address. That part
# never leaves the Pi; the page stores it and takes it off the address.
URL=$(node -e '
  const c = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
  process.stdout.write(c.appUrl.replace(/\/+$/, "") + "/terminal#key=" + c.printerKey);
' "$CONFIG")

BROWSER=$(command -v chromium || command -v chromium-browser)

# Don't let the screen go dark.
xset s off -dpms 2>/dev/null || true

exec "$BROWSER" \
  --kiosk --incognito --noerrdialogs --disable-infobars --no-first-run \
  --disable-session-crashed-bubble --disable-pinch --overscroll-history-navigation=0 \
  --check-for-update-interval=31536000 --password-store=basic \
  "$URL"
