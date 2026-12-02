# Brain-side USB forwarding

The current receiver already decodes compact binary radio into JSON pose and diagnostic records
with explicit flushing. `IANLIB_VIEWER_POSE_JSON=0` restores native P1 USB output. Download it without applying the manual patch below. For
EKF/hardware readings, follow [radio setup](../../docs/RADIO_TELEMETRY.md).

The following pose-only instructions are retained for **older receiver versions**
whose `src/main.cpp` already:

- receives `P1, x, y, heading` strings using a VEXlink `message_link`;
- calls `parse_pose()` and sets `got_pose`;
- displays the accepted pose on the V5 Brain.

For those older versions, make these two changes in the existing file.

## 1. Include C standard I/O

Add beside the existing includes:

```cpp
#include <cstdio>
```

## 2. Forward each accepted pose via USB

Locate the existing block in `main()`:

```cpp
if (got_pose) {
  has_pose = true;
  received_since_link = true;
  last_pose_ms = timer::system();
}
```

Change it to:

```cpp
if (got_pose) {
  has_pose = true;
  received_since_link = true;
  last_pose_ms = timer::system();
  std::printf("P1,%.1f,%.1f,%.1f\n", pose.x_in, pose.y_in, pose.heading_deg);
}
```

The newline is essential. The React app treats the User port as a byte stream and waits for the end of each line before parsing.

## 3. Verify

1. Build and download to the **viewer Brain**, not the moving robot.
2. Keep its USB cable connected to your Windows PC and select that VEX Brain in VS Code.
3. Verify the viewer is linked to the moving robot and pose updates appear on its screen.
4. Open the **VEX Interactive Terminal** in VS Code. Confirm you see lines such as `P1,-12.2,7.0,180.0`.
5. Open the React app and click **Live mode → Connect to VEX**.

If needed, add `std::fflush(stdout);` after `std::printf(...)` for an explicit flush, but don't add it until you verify that output is being buffered.

If you later remove the extra viewer Brain and plug the **robot Brain** directly into the PC, the robot Brain can print the same newline-delimited messages; the app does not need to change.

## Full EKF / power records

The updated receiver converts compact robot-origin packets to JSON. Explicit
legacy radio mode translates matched E1/W1 records into basic EKF JSON.
Binary/P1 radio coordinates remain native; the default USB pose print is tagged display-frame JSON. Download both firmwares, select the
receiver over USB, and use the existing VEX extension WebSocket connection.
Direct robot USB export remains an alternative. Never fill missing robot fields
with the receiver's own battery or sensors. See [radio setup](../../docs/RADIO_TELEMETRY.md)
and [desktop protocol](PROTOCOL.md).
