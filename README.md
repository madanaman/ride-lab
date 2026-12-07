# RideLab

Personal indoor-cycling app for FTMS trainers and the ThinkRider X2 Max, running in Chrome on your Mac.
Everything you record is stored as plain files in the `data/` folder next to this README.

## Start it
1. Double-click **Start RideLab.command** (first time: right-click > Open if macOS asks).
2. Chrome opens at http://localhost:8765. Leave the Terminal window open while you ride.
3. macOS: System Settings > Privacy & Security > Bluetooth > allow **Google Chrome**.

Needs Node.js (already installed on this Mac) and Google Chrome (Safari has no Web Bluetooth).

## First ride checklist
1. Plug the Mac in. Wake the trainer by pedalling. Close Zwift/phone apps that may hold the trainer.
2. **Connect trainer**, pick the X2 Max. (If it is not listed, tick "Show all Bluetooth devices".)
3. **Connect HR strap**.
4. Pedal and check live watts. Try a low ERG target. Grade is available for FTMS trainers and demo mode.
5. Start the **Ramp Test** (FTP), or **Reintroduction 15** for an easy first spin.

No hardware handy? Tick **Demo mode** to try everything with a simulated trainer and HR strap.

## ThinkRider X2 Max
Disconnect the trainer in Chrome Bluetooth Internals and close other cycling apps first. After upgrading, use **Connect trainer** once (even if Reconnect appears). Pick your Think X2 device so Chrome grants access to the additional services.

RideLab prefers FTMS. If that service is absent, it subscribes to Cycling Power and checks for FE-C over Bluetooth. Cadence requires crank revolutions or trainer cadence data. Speed requires FE-C speed data. Missing values stay blank.

FE-C resistance is experimental. Test a low target while pedalling before starting a workout. A Bluetooth write alone does not confirm that resistance changed. FE-C targets are limited to 50–2000 W, so pauses, recovery and completion request 50 W. Grade is disabled. If control is unavailable, the app labels the connection as readings only. Follow workout targets manually in this mode. If control fails during a ride, check resistance before resuming.

Packet references: [Bluetooth assigned numbers](https://www.bluetooth.com/wp-content/uploads/Files/Specification/HTML/Assigned_Numbers/out/en/index-en.html) and [ThinkRider FE-C frame examples](https://github.com/JigenDaisuke66/RideLab/blob/main/docs/FEC_EXPERIMENT.md).

## Reconnect your trainer
After choosing a trainer once, use **Reconnect** next to its name to skip the picker. RideLab keeps the selected device in the open tab and saves its Bluetooth ID in this browser. After a refresh, the shortcut returns only if Chrome can restore access on the same site. Otherwise use **Connect trainer** again. That button also lets you switch trainers.

Keep the Chrome picker open until you select the device. RideLab tries up to three times for temporary startup failures and shows the current step. **Disconnect** cancels retries. If the link drops during a workout, RideLab pauses and retries. Check live readings and press **Resume** when ready.

## Where your data lives
- `data/settings.json`   FTP, weight, max HR
- `data/rides/*.json`    each finished ride (1-second samples + summary); `*.meta.json` is the light index
- `data/journal/current.jsonl`  the ride in progress, written every ~3 seconds.
  If Chrome or the Mac dies mid-ride, the next launch offers to save the unfinished ride.

Back up by copying the `data/` folder.

## Tests
`npm test` (Node 20+): unit tests for Bluetooth packet parsing, workouts and metrics, plus server tests.
