#!/bin/bash
# Sets up a Raspberry Pi as a YourSmartPrint printer station.
# Run on the Pi, from the agent folder:   sudo ./setup/install.sh
#
# It asks for four things, then:
#   - installs CUPS (the Pi's print system) and adds the printer to it
#   - copies the agent to /opt/yoursmartprint-agent and starts it (and on every boot)
#   - makes the touchscreen open the printer screen full-screen on every boot
# Running it again is safe: it updates everything.
set -euo pipefail

if [ "$(id -u)" -ne 0 ]; then
  echo "Run this with sudo:  sudo ./setup/install.sh" >&2
  exit 1
fi

HERE="$(cd "$(dirname "$0")/.." && pwd)"
PI_USER="${SUDO_USER:-}"
if [ -z "$PI_USER" ] || [ "$PI_USER" = root ]; then
  echo "Run this with sudo from the Pi's normal user, not as root." >&2
  exit 1
fi
PI_HOME="$(getent passwd "$PI_USER" | cut -d: -f6)"
CONFIG_DIR=/etc/yoursmartprint
CONFIG="$CONFIG_DIR/agent.json"
QUEUE=ysp

echo "== YourSmartPrint printer station setup =="
echo
read -rp "App address (where students use the app), e.g. https://yoursmartprint.com: " APP_URL
read -rp "API address, e.g. https://api.yoursmartprint.com: " API_URL
read -rp "Printer's IP address (printer menu: Setup > Network), e.g. 192.168.1.50: " PRINTER_IP
read -rsp "Printer key (from: npm run printer -- add ...), hidden as you paste: " PRINTER_KEY
echo
PRINTER_URI="ipp://$PRINTER_IP/ipp/print"

echo
echo "-- Installing CUPS and Node.js…"
apt-get update -qq
apt-get install -y -qq cups nodejs >/dev/null
if ! node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 18 ? 0 : 1)'; then
  echo "Node.js 18 or newer is needed. See agent/README.md." >&2
  exit 1
fi
usermod -aG lpadmin "$PI_USER"

echo "-- Adding the printer to CUPS as \"$QUEUE\"…"
if ! lpadmin -p "$QUEUE" -E -v "$PRINTER_URI" -m everywhere -o printer-error-policy=retry-job; then
  echo "Couldn't reach the printer at $PRINTER_IP. Is it on, and on the same network as the Pi?" >&2
  exit 1
fi
cupsenable "$QUEUE"
cupsaccept "$QUEUE"

echo "-- Saving settings to $CONFIG (only $PI_USER can read it)…"
mkdir -p "$CONFIG_DIR"
APP_URL="$APP_URL" API_URL="$API_URL" PRINTER_URI="$PRINTER_URI" PRINTER_KEY="$PRINTER_KEY" QUEUE="$QUEUE" \
  node -e '
    const e = process.env;
    const config = { apiUrl: e.API_URL, appUrl: e.APP_URL, printerUri: e.PRINTER_URI, printerKey: e.PRINTER_KEY, queue: e.QUEUE };
    require("fs").writeFileSync(process.argv[1], JSON.stringify(config, null, 2) + "\n", { mode: 0o600 });
  ' "$CONFIG"
chown "$PI_USER": "$CONFIG"
chmod 600 "$CONFIG"
# Check the settings the same way the agent will.
sudo -u "$PI_USER" node --input-type=module -e "
  import { loadConfig } from '$HERE/src/config.js';
  loadConfig('$CONFIG');
" || { echo "The settings aren't right (see the message above). Run this again." >&2; exit 1; }

echo "-- Installing the agent…"
mkdir -p /opt/yoursmartprint-agent /var/tmp/yoursmartprint
cp -r "$HERE/src" "$HERE/setup" "$HERE/package.json" /opt/yoursmartprint-agent/
chmod 755 /opt/yoursmartprint-agent/setup/kiosk.sh
chown "$PI_USER": /var/tmp/yoursmartprint
chmod 700 /var/tmp/yoursmartprint
sed "s/__USER__/$PI_USER/" "$HERE/setup/yoursmartprint-agent.service" > /etc/systemd/system/yoursmartprint-agent.service
systemctl daemon-reload
systemctl enable --now yoursmartprint-agent
systemctl restart yoursmartprint-agent

echo "-- Making the touchscreen open the printer screen at start-up…"
AUTOSTART_LINE="/opt/yoursmartprint-agent/setup/kiosk.sh &"
LABWC="$PI_HOME/.config/labwc/autostart"
sudo -u "$PI_USER" mkdir -p "$(dirname "$LABWC")"
sudo -u "$PI_USER" touch "$LABWC"
grep -qxF "$AUTOSTART_LINE" "$LABWC" || echo "$AUTOSTART_LINE" | sudo -u "$PI_USER" tee -a "$LABWC" >/dev/null
# Never blank the screen.
command -v raspi-config >/dev/null && raspi-config nonint do_blanking 1 || true

echo
echo "Done. Restart the Pi (sudo reboot): the printer screen opens by itself."
echo "Check the agent any time with:  journalctl -u yoursmartprint-agent -f"
