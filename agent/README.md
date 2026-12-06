# YourSmartPrint printer station (Raspberry Pi)

The Raspberry Pi sits on the printer with its 7" touchscreen. It does two jobs:

1. **The screen.** It shows the printer screen page (`/terminal`) full-screen: the
   QR code that changes every 30 seconds, the keypad for the 6-digit code, and
   after sign-in the student's jobs and the **Print** button.
2. **The agent** (this folder). A small program that runs in the background. It
   asks the printer how it is (paper jam, no paper, low toner, off), tells the
   server, picks up jobs the student released on the screen, prints them, and
   reports "done" or "failed". A failed job is refunded to the student's wallet
   automatically.

```
Student's phone ──scan QR──▶ Server ◀──── Pi screen (shows jobs, Print button)
                               ▲
                               └──── Pi agent ──▶ CUPS ──▶ HP M476dn
```

## What you need

- HP Color LaserJet Pro MFP M476dn, plugged into the same network as the Pi
  (cable or Wi-Fi), with A4 paper loaded.
- Raspberry Pi 5 with Raspberry Pi OS (desktop version), the 7" Touch Display 2,
  and internet.

## Set it up (about 15 minutes)

**1. Add the printer on the server** (on your computer, in `server/`):

```bash
npm run printer -- add --code LAG-001 --name "Unilag library, ground floor"
```

It shows a key that starts with `ysp_prn_`. Copy it; it is shown only once. (Lost
it? `npm run printer -- new-key LAG-001` makes a new one.)

**2. Find the printer's IP address.** On the printer's screen: Setup → Network
Setup → (Wired or Wireless) → the address looks like `192.168.1.50`.

**3. Copy this `agent` folder to the Pi** (USB stick, or `scp -r agent pi@<pi-ip>:`).

**4. On the Pi, in the agent folder, run:**

```bash
sudo ./setup/install.sh
```

It asks for the app address, API address, printer IP and the key, then sets
everything up.

**5. Restart the Pi** (`sudo reboot`). The printer screen opens by itself.

## Checking it works

- Phone: open the app → Printer Terminals. The printer should say **ONLINE**.
- Watch what the agent is doing: `journalctl -u yoursmartprint-agent -f`
- Pull out the paper tray: within about 10 seconds the screen shows a warning.
- Print a test job: upload, pay, then at the printer scan the QR code or type the code.

## If something goes wrong

| What you see | What to do |
| --- | --- |
| Screen says "This screen isn't set up yet" | The key in `/etc/yoursmartprint/agent.json` is wrong. Run `install.sh` again. |
| App says the printer is OFFLINE | The agent isn't running or has no internet: `systemctl status yoursmartprint-agent`. |
| Screen says "The printer is offline" | The Pi can't reach the printer. Check its IP hasn't changed (give it a fixed IP in the router). |
| Job fails with "Printing took too long" | It waited 15 minutes (jam or no paper). The student was refunded. |
| Colour prints in black and white | Check `lpoptions -p ysp -l` lists `print-color-mode`. If not, install HP's driver: `sudo apt install hplip` then `sudo hp-setup -i`. |

## Settings file

`/etc/yoursmartprint/agent.json` (only the Pi user can read it, because it holds the key):

| Setting | Meaning |
| --- | --- |
| `apiUrl` | The server, e.g. `https://api.yoursmartprint.com` |
| `appUrl` | The app; the screen opens `appUrl/terminal` |
| `printerUri` | The printer, `ipp://<printer IP>/ipp/print` |
| `printerKey` | The key from `npm run printer -- add` |
| `queue` | The CUPS name for the printer (`ysp`) |
| `heartbeatSeconds`, `pollSeconds`, `jobTimeoutMinutes` | Optional: 10, 2 and 15 by default |

## For developers

- No dependencies; Node 18 or newer. Tests: `npm test`.
- `src/agent.js` main loops, `src/printer.js` CUPS and printer status, `src/ipp.js`
  a tiny IPP client, `src/api.js` the server's `/api/v1/agent` routes.
- On start the agent cancels anything left in CUPS and calls `/agent/recover`, so a
  job cut off by a restart is refunded rather than printed later.
- "Done" means CUPS finished and the printer went back to idle.
