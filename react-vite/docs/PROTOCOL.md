# Telemetry wire and display contract

Transport is unchanged: raw UTF-8 User-port bytes from the selected USB Brain,
through the VEX extension's existing local WebSocket endpoint. Every record ends
with an actual newline. Frames may split or batch records; the existing line
decoder and serialized Blob/ArrayBuffer/string handling remain in use.
The app sends no messages or commands back to the robot.

## Legacy P1

```text
P1,48.0,-48.0,0.0
```

P1 keeps **native IanLib** coordinates: +Y zero, clockwise heading. The parser
presents this as display `(-48,-48,0°)`. A P1 contains pose only. EKF state,
battery and motor values are unavailable until sent explicitly.

## Schema-1 JSON / full robot data

Connect the robot Brain itself over USB and enable `IANLIB_CONSOLE_TELEMETRY`
in IanLib's `include/brain_display_config.h`. The optional exporter defaults to
one JSON line every 200 ms, with explicit schema and coordinate frame:

```json
{"type":"telemetry","schema":1,"frame":"field_x_ccw","seq":1,"time_ms":200,"pose_valid":true,"x_in":-48,"y_in":-48,"heading_deg":0,"using_ekf":true,"ekf_enabled":true,"localization_state":"correcting","odom_x_in":-47.8,"odom_y_in":-48.1,"sigma_x_in":0.8,"sigma_y_in":1.1,"sigma_heading_deg":1.4,"battery_pct":85,"battery_v":12.3,"battery_a":1.7,"battery_c":29,"sensors":[{"port":5,"side":"R","distance_in":17.3,"result":"accepted"}]}
```

Example numbers are illustrative. The actual exporter reads the robot devices.

| Group | Fields |
| --- | --- |
| Envelope | `type:telemetry`, `schema:1`, `frame:field_x_ccw`, `seq`, `time_ms` (robot uptime ms) |
| Display pose | `pose_valid`, `x_in`, `y_in`, `heading_deg` (inches, degrees) |
| Raw comparison | `odom_x_in`, `odom_y_in` in display frame; optional `native_x_in`, `native_y_in`, `native_heading_deg` |
| EKF | `ekf_enabled`, `using_ekf`, `inputs_valid`, `filter_valid`, `localization_state`, `sigma_x_in`, `sigma_y_in`, `sigma_heading_deg` |
| Counters / ages | `predictions`, `prediction_age_ms`, `wall_accepted`, `wall_rejected`, `correction_age_ms` |
| Wall sensors | `configured_sensors`, `connected_sensors`, `readable_sensors`, `used_sensors`; `sensors[]` of one-based port, F/R/B/L side, `distance_in`, acceptance/rejection `result` |
| Battery | `battery_pct`, `battery_v`, `battery_a`, `battery_c` |
| Drive sides | `left_*`, `right_*`: `state`, `rpm`, `voltage_v`, `current_a`, `temperature_c`, `position_in` |
| Motors | Up to 10 `motors[]`: `name`, `port`, `state`, `rpm`, `voltage_v`, `current_a`, `temperature_c`, `position_in` |
| Other debug | `imu_raw_deg`, `forward_in`, `sideways_in`, `forward_state`, `sideways_state`, `controller_connected`, `stick_forward`, `stick_turn`, `phase`, `auton_slot` |

Unavailable values are `null`. Real zero remains zero. Health-only records may
set `pose_valid:false` with null pose fields; they update status without making
up a position. The exporter drops an oversized record whole instead of printing
partial JSON. The desktop accepts partial optional records and ages each field
independently after 2 seconds, with longer windows for compact slow status and individual motors (below). Pose freshness remains 500 ms. Last pose is held
and dimmed when stale; metadata arrivals do not pretend to refresh pose.
Unknown schema versions/invalid pose frames are rejected. Non-telemetry console
lines go to the event log. The latest raw received line can be inspected intact
(up to 8192 characters); recording is bounded and can be exported as CSV.

## Coordinate frames

All displayed pose and raw-odom overlays use **+X right, +Y up, 0° along +X,
positive counterclockwise**, centered at `(0,0)`. For legacy native input:

```text
x_display = y_native
y_display = -x_native
heading_display = wrap(-heading_native)
```

Tagged `field_x_ccw` JSON is already converted and is never rotated again.
Untagged old pose JSON is treated as native for backward compatibility. Its
odom/target/lookahead coordinates and uncertainty axes are converted too.
Native IMU readings are shown separately and retain their original convention.
The Brain renderer uses the same adapter. Radio P1 remains native; receiver USB
uses tagged display-frame JSON by default. Motion resets still take native coordinates.

The browser does not run an EKF. It visualizes the on-robot filter's results.
Delta from odometry is not ground-truth error; sigma is not measured error.
The axis-aligned ±2σ guide does not encode covariance correlation. Battery
status is a charge/thermal indication, not measured cell state-of-health.
Speed/turn-rate and session distance are browser-arrival estimates, not motor
sensor measurements. Demo data is visibly labeled and cleared on entering Live.

## Wireless EKF / hardware route

The robot sends compact binary v1 over VEXlink; the receiver emits the JSON
contract above over USB. The browser never receives binary radio bytes. Keep
robot `IANLIB_RADIO_COMPACT=1` and receiver `IANLIB_VIEWER_COMPACT_RADIO=1`, and
download both matching firmware versions. Select the receiver in the VEX extension.
The existing WebSocket endpoint carries both pose and metadata.

See [the radio contract](../../docs/RADIO_TELEMETRY.md) for packet sizes, framing,
CRC, numeric precision, scheduling and compatibility settings. Pose targets
20 Hz (19-byte radio frames). EKF diagnostics, batched walls, drive, battery volts/amps, and inputs target 2 Hz. Charge, temperatures, the auton slot, and sensor mounts are due on connection and every 5 seconds. Motors rotate one slot every 500 ms. The sender caps traffic with an 800 B/s budget and
reserves capacity for pose. No application queue accumulates old diagnostics.
These are targets, not measured delivery/latency guarantees.

## Pose JSON and independent diagnostics

A compact pose becomes one `group:"pose"` record, including display X/Y/heading,
native values, `pose_valid`, basic EKF flags/state, `seq`, `pose_seq`, `time_ms`
and `receiver_time_ms`. An invalid pose contains null coordinates and clears
validity immediately. The receiver forwards only the newest pose per drain pass.
Slow groups never contain active-pose fields and cannot replace it with an old
position. `IANLIB_VIEWER_POSE_JSON=0` restores native P1 USB output only.

`seq` identifies each attempted radio packet, not a shared snapshot; `pose_seq`
is the pose packet's sequence. Compact sequences wrap at 256. `time_ms` is the
robot's capture uptime, while `receiver_time_ms` is a separate Brain's receipt
clock. Do not subtract those values to infer latency. Hardware groups may refer
to an older cached sample. Ages/counters describe the sample, not current ground truth.

`group:"ekf"` carries filter flags/state, odometry, uncertainty, accepted/rejected wall counts, update ages, and sensor counts. The lifetime prediction count is available over direct USB. `drive` carries drive-side state, travel, RPM, volts/amps, battery volts/amps, and phase. `inputs` carries the controller, trackers, and raw IMU. `robot_status` supplies charge, battery and drive-side temperatures, and the auton slot. Unavailable/out-of-range wire values become
JSON null. Compact positions are quantized to 0.01 inches/degrees, RPM to whole
RPM, electrical readings to 0.01 V/A and temperature to 0.1 °C.

A `walls` record replaces the full list of configured wall observations. Each entry has slot 0–3, physical port, side, range, and result. The receiver joins `right_offset_in` and `forward_offset_in` from the latest matching mount configuration. It sends null offsets when the slot, port, or side differs or the configuration is at least 12 s old. With zero configured sensors, the EKF count clears the display. Earlier compact senders emit one `partial_sensors:true` entry at a time. The UI still merges these by slot, or by port for older records without a slot.

Green rays require an accepted recent (<750 ms) range, known mount, fresh pose
and EKF not reported off. Other rays are yellow/dashed. No measured range uses
a nominal-wall guide labelled **no range**, never a synthetic observation.

A motor record has `partial_motors:true` and exactly one motor slot 0–9. The
browser merges by slot, shows arrival age, and expires it after 1.5× the declared
`motor_refresh_ms` (normally 5000 ms cycle / 7500 ms expiry, bounded to 2–60 s).
The receiver supplies the known 5000 ms cycle in USB JSON. Current compact motor records carry slot, port, state, RPM, volts, amps, and temperature. Per-motor encoder travel remains available by direct robot USB. The browser expires `robot_status` fields after 12 s and other optional scalar fields after 2 s. Full USB motor arrays keep replacement behavior. Slot labels mirror the robot's ten named drive motors;
update the receiver's label table if those names/order change.

## Legacy radio compatibility

Set both transport flags to `0` and rebuild/download both Brains to use older
message-link P1/E1/W1 senders. P1-only gives pose; matched E1/W1 becomes basic
`legacy_ekf` JSON. It has no battery, motor, mount or uncertainty fields. Compact
and legacy radio formats cannot be mixed on one pair. The browser accepts both
native P1 USB lines and tagged schema-1 JSON without connection changes.
