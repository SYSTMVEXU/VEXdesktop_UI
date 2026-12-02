# Troubleshooting live VEX WebSocket telemetry

## Checkpoints (isolate the failing hop)

1. **Robot → viewer Brain.** The viewer Brain should show a live robot pose and `LIVE`, not `WAITING FOR LINK` or `SIGNAL LOST`.
2. **Viewer Brain → USB User Port.** VS Code's VEX Interactive Terminal should print complete `group:"pose"` JSON lines (or native `P1,` in legacy USB mode) at roughly the robot's transmit rate.
3. **VS Code extension → WebSocket listener.** Confirm the WebSocket server is enabled on localhost, configured to port `7071`, and the viewer Brain is the selected device. `Test-NetConnection 127.0.0.1 -Port 7071` proves only that some service listens on that TCP port; not that the device endpoint works.
4. **WebSocket → dashboard.** Connect to `ws://localhost:7071/vexrobotics.vexcode/device`. A successful socket without parsed records displays `WAITING FOR DATA` (or `DATA STALE` if it previously received pose).

## Failure cases

- **Radios linked, no data:** Match robot `IANLIB_RADIO_COMPACT` and receiver `IANLIB_VIEWER_COMPACT_RADIO` (both 1 for compact, both 0 for legacy), then rebuild/download both.

- **Connection refused:** No listener, wrong URL or port, extension disabled, another program using the port, or VS Code not running. Restart VS Code after changing settings.
- **Socket opens but nothing arrives:** Confirm the VEX Interactive Terminal prints lines with `\n`. Ensure the **viewer**, not the remote robot, is the USB-selected Brain. If both are correct, suspect extension-side relay behavior.
- **Pose never changes:** `printf` may be running, but sender is not providing updated samples. Confirm VEXlink connection status and that the IanLib odometry sender is running.
- **Random text in Event Stream:** Any User-port stdout is forwarded; keep pose records prefixed with `P1,` and terminate with a newline.
- **Incorrect field movement:** Verify the frame tag: legacy P1 uses native +Y-zero/CW and is converted; schema-1 JSON with field_x_ccw uses +X-zero/CCW directly. Also confirm native robot odometry initialization.
- **No optional battery/motor fields:** Download both matching compact firmware versions, enable robot diagnostics, and look for `drive` (battery volts/amps), `robot_status` (charge/temperatures), and `motor` groups. Legacy P1/E1/W1 lacks those fields.
- **Device WebSocket broken:** On March 26, 2026 a VEX extension developer publicly confirmed the device WebSocket route was broken and intended to fix it in the next release. If all upstream steps succeed but this step fails, consult your installed version/release notes or report the issue to VEX rather than modifying the app or IanLib blindly.

## Security and operational notes

Bind to `127.0.0.1` unless you knowingly need a remote PC. Default `0.0.0.0` exposes a listening socket to other network interfaces; do not do so on an untrusted network. The dashboard restricts its WebSocket URL to localhost and uses no outbound server services.

The dashboard's client deliberately does **not** send motor or autonomous commands over WebSocket. The VEX extension documents a two-way pipe, but successful robot command handling also requires an implemented Brain-side command parser and safe operating rules; versions have had write-path bugs.
