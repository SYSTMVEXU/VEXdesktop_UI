# SYSTM VEXU — Desktop Telemetry Dashboard

A standalone React/Vite dashboard for the **VEX Robotics VS Code extension WebSocket server**. The existing VEXlink connection carries pose; updated sender/receiver firmware adds EKF and hardware diagnostics. No Python or direct COM-port access is required.

The dashboard does **not** connect directly to the robot or replace VEXlink. It connects to the local VEX extension, which relays the **USB User-port output** of the V5 Brain selected in VS Code.

## Features

- Top-down 2026–27 Override field with approximate tiles, markings, and goal locations
- Live X/Y/heading, 18-inch robot outline, heading indicator, and movement trail
- WebSocket status, last pose age, recent update rate, malformed record count
- Pose-derived speed/turn rate graphs and distance traveled
- EKF, wall sensors, battery, motors, trackers and controller metadata via schema-1 JSON
- CSV export and pause/resume capture (up to 25,000 samples per session)
- Local demo feed so you can test the UI without a Brain
- In-app setup guide, WebSocket URL editing, and event log

## Prerequisites

- Windows 10/11; Node.js 20.19+ or 22.12+ recommended (compatible with modern Vite)
- VS Code with the official **VEX Robotics** extension installed and running
- A robot or viewer V5 Brain connected to the **Windows PC over USB**
- The viewer Brain running the updated `IanLib-T-Viewer` firmware
- The actual robot transmitting VEXlink pose and diagnostic messages to that viewer Brain

## Start the React dashboard

From PowerShell **inside this extracted project folder**:

```powershell
npm install
npm run dev
```

Open <http://127.0.0.1:5173>. The app starts in **Demo mode**. Click **Live mode**, verify or edit the WebSocket URL, and click **Connect to VEX**.

For a production build:

```powershell
npm run build
npm run preview
```

For parser tests:

```powershell
npm test
```

## Configure the VEX extension

1. VS Code → Settings → Extensions → **VEX** (or search Settings for `VEX Websocket`).
2. `Websocket Server: Enable` → **Enable**.
3. `Websocket Server: Host Address` → **127.0.0.1** (keeps the server local-only).
4. `Websocket Server: Port` → **7071**.
5. `General: Enable User Terminal` → **Enable**.
6. Plug in the **viewer Brain** over USB and select it in the VEX extension's VEX DEVICE INFO area.
7. Download/run the viewer project. In VS Code's **Interactive Terminal**, verify newline-delimited `group:"pose"` JSON and diagnostic groups.
8. In the dashboard, connect to:

    `ws://localhost:7071/vexrobotics.vexcode/device`

Some extension versions support or require an instance-specific suffix such as `?id=21836` where the ID relates to the VS Code process; use it only if the plain URL does not work and your extension requires it.

## Forward viewer telemetry to the USB User port

The updated `src/main.cpp` already prints and flushes JSON pose and schema-1 diagnostic lines decoded from compact radio frames (or paired E1/W1 in legacy mode). No manual
`printf` patch is needed with this firmware. See [the Brain patch](docs/VEX_VIEWER_PATCH.md)
for older receiver versions, and [radio setup](../docs/RADIO_TELEMETRY.md) for both Brains.

## Rich telemetry and heading

See [the protocol](docs/PROTOCOL.md) for schema-1 JSON and every supported field.
For wireless EKF/debug data, download the updated IanLib sender and receiver
firmware, connect the receiver Brain over USB, and select it in the VEX extension.
The sender uses small binary pose and diagnostic frames; the receiver converts
them to newline-delimited schema-1 JSON. Download both matching Brain programs
and keep robot `IANLIB_RADIO_COMPACT=1` / receiver `IANLIB_VIEWER_COMPACT_RADIO=1`. `IANLIB_RADIO_TELEMETRY=1`
is the default in the existing practice program. See [radio setup](../docs/RADIO_TELEMETRY.md).

Direct robot USB still works with `IANLIB_CONSOLE_TELEMETRY=1`. P1-only senders
require receiver legacy mode (`IANLIB_VIEWER_COMPACT_RADIO=0`) and remain pose-only; richer panels show unavailable until data is actually supplied.
No receiver-local readings are substituted for the robot's devices.

The field-first dashboard follows a warm charcoal/sage instrument-panel theme.
It includes active and raw-odom trails, heading, EKF state/counters/uncertainty,
wall readings and rejection reasons, battery and drive summaries, individual
motor records, tracker/controller inputs, raw record inspection and CSV capture.
Unreported fields show —. Common readings expire after 2 seconds; motor expiry follows its reported refresh cycle.

Display 0° points along **+X (right)**; +Y is up and heading increases CCW.
Native binary/P1 radio pose is converted once by the receiver as `(x,y,h) = (native y,-native x,-native h)`;
JSON tagged `field_x_ccw` is already converted. Motion/EKF APIs remain native.
The WebSocket URL, read-only behavior, newline framing and byte decoding remain
unchanged. Existing connection instructions above still apply.

## Troubleshooting

| Dashboard state | Meaning | Next check |
|---|---|---|
| Connection refused / failed | VS Code WebSocket server not accepting clients | Enable server, verify port and URL; restart VS Code |
| Connected + Waiting for data | WebSocket upgrade succeeded; no valid pose lines | Is the viewer selected over USB? Do lines appear in Interactive Terminal? |
| Data stale | Socket connected, but recent valid pose messages stopped | Robot VEXlink radio, sender loop, viewer's `printf`, connection status |
| Invalid record count rises | Unexpected or malformed `P1`/JSON records | Confirm decimal numbers, commas and trailing newline |
| Demo stream | Animated synthetic pose | Switch to Live mode to display real hardware |

If the extension refuses WebSocket traffic despite a valid Interactive Terminal, note that VEX acknowledged a broken **device socket endpoint** in a March 26, 2026 forum post, with a fix planned for a later release. Verify your installed extension version and any follow-up patch. This app cannot repair an extension-side issue.

To verify the TCP listener on Windows (not proof that the WebSocket route works):

```powershell
Test-NetConnection 127.0.0.1 -Port 7071
```

See [full troubleshooting](docs/TROUBLESHOOTING.md).

## Limits and safety

- This app **only reads** the WebSocket stream. It does not send commands to the robot.
- The extension offers a nominal two-way data pipe, but its write direction has had documented version-specific issues; verify before relying on it.
- Updates are only as fast and accurate as the sender (compact pose targets 20 Hz), radio link, serial bridge, and host.
- Speed and angular rate are estimates derived from rounded pose samples and browser arrival times; do not treat them as calibrated sensors.
- The viewer Brain must remain connected to the desktop via USB; the app is not an independent Wi-Fi connection to a V5 Brain.
- Browser records are in RAM, capped; export CSV before closing or refreshing.
- Intended for **pit/practice debugging**, not automatically legal for match-day communication.

The dashboard enforces a localhost-only URL by default. Do not open the VEX extension's WebSocket server to untrusted networks.

No GitHub operations or repository commits are required to run this zip.

## Sensor rays and pose updates

Download both updated firmwares and refresh this app. Enable **Wall sensor rays**
to see green accepted readings and yellow uncertain/gated/missing readings, labelled
by port/side/range. Mount offsets come from robot configuration; older senders use
an uncertain center-origin fallback. The receiver now outputs fast JSON poses,
drains queued messages before drawing, and avoids printing a second pose format.
Drive readings, battery volts/amps, inputs, EKF details, and wall observations target two updates per second. Charge, temperatures, the auton slot, and sensor mounts refresh every 5 seconds. One motor reports every 500 ms, so the table refreshes each of ten motors about every 5 seconds and shows its sample age. See the
[radio contract](../docs/RADIO_TELEMETRY.md) for compatibility and settings.
