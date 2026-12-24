---
name: android-emulator
description: Control and interact with Android Emulators (AVDs) and connected Android devices directly inside Antigravity (live 60/120fps H.264 side pane, touch/swipe/pinch/keyboard, Android Studio Extended Controls including GPS, Battery, Cellular/Network, Phone/SMS, Fingerprint, Snapshots, UI Layout Inspector with chat attachment, App Manager, Logcat, and HTTP/HTTPS Network Inspector). Use whenever the user wants to open, boot, inspect, test, control, or debug an Android app or Android Emulator.
---

# Android Emulator Control

This plugin gives you full programmatic control over Android Emulators (AVDs) and connected Android devices alongside a live interactive side pane mirroring Android Studio's Running Devices & Extended Controls.

## Recommended Workflow

1. **Open the live side pane** with `open_emulator` (`{}` for active device, or `{ avd: "Pixel_8", boot: true }` to boot an AVD embedded headless).
2. **Inspect the screen** with `describe_ui` (parses Android `uiautomator` view hierarchy into compact nodes with `resourceId`, `text`, `contentDesc`, `class`, `bounds`, and center `cx, cy`) and/or `screenshot`.
3. **Interact directly**:
   - `tap`: tap by coordinates `(x, y)` or by `id` (`resource-id`), `text`, or `desc` (`content-desc`), with optional `hold` (long-press) or `count` (double-tap).
   - `swipe`: drag between `(startX, startY)` and `(endX, endY)` or use presets (`up`, `down`, `left`, `right`, `back-edge`, `home-bar`, `notifications`).
   - `type_text`: type ASCII or Unicode/Vietnamese text (via clipboard+paste when needed), send Android key names (`enter`, `backspace`, `tab`, `escape`, `up`, `down`, `left`, `right`, `search`), or raw Android `KEYCODE_*`.
   - `press_button`: `back`, `home`, `recents`, `power`, `volume-up`, `volume-down`, `mute`, `camera`, `notifications`, `quick-settings`, or `rotate` (`left`, `right`, `portrait`, `landscape`).
4. **Manage apps** with `app_control`: `list`, `install` (APK), `uninstall`, `launch` (package or `package/activity`), `force-stop`, `clear-data`, `open_url` (deep link), `grant-permission`, `revoke-permission`.
5. **Android Studio Extended Controls** via `device_settings`:
   - `appearance`: `dark` / `light`
   - `location`: `{ lat, lng, altitude?, speed? }`
   - `battery`: `{ level?, status?, ac? }`
   - `network`: `{ speed?, delay?, signal?, data?, voice?, airplane? }`
   - `phone`: `{ action: "call" | "accept" | "cancel" | "hold", number }`
   - `sms`: `{ number, message }`
   - `fingerprint`: `{ fingerId }`
   - `snapshot`: `{ action: "list" | "save" | "load" | "delete", name? }`
   - `layoutBounds`: `true` / `false` (Show Layout Bounds)
   - `demoStatusBar`: `"demo"` / `"clear"` (clean 12:00 / 100% status bar)
   - `clipboardText`: set device clipboard
   - `animationScale`: `0` (disable animations for crisp testing) to `2`
6. **Debug logs** with `read_logs` (filter by `packageName`, `tag`, `level`, `exactLevel`, `grep`, `lines`, or `clear: true`).
7. **Inspect network traffic** with `read_network` (`action: "start" | "stop" | "status" | "list" | "detail" | "clear" | "install_ca" | "bypass_host" | "unbypass_host" | "set_mitm"`): captures HTTP & HTTPS traffic isolated via `adb reverse` + global `http_proxy` with automatic cleanup on stop/exit.
