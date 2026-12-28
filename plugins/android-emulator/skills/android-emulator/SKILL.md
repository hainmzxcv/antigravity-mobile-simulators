---
name: android-emulator
description: Control and interact with Android Emulators (AVDs) and connected Android devices directly inside Antigravity (live 60/120fps H.264 side pane, touch/swipe/pinch/keyboard, Android Studio Extended Controls including GPS, Battery, Cellular/Network, Phone/SMS, Fingerprint, Snapshots, UI Layout Inspector with chat attachment, App Manager, Logcat, HTTP/HTTPS Network Inspector, and Hardware Monitor & Deep Profiler). Use whenever the user wants to open, boot, inspect, test, control, profile, or debug an Android app or Android Emulator.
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
7. **Inspect network traffic** with `read_network`:
   - **Direct App CDP (`source: "cdp"`) — Zero Proxy, Zero Root CA, Zero `network_security_config.xml`**: best for React Native / Expo (Metro `:8081/:8082/:19000`) and debuggable Android WebViews (`@webview_devtools_remote_*`). Call `read_network(action="list_cdp_targets")`, then `read_network(action="start", source="cdp")` (100% isolated to that single app process, works even with SSL pinning).
   - **App-Focused MITM Proxy (`source: "proxy"`)**: works for all mobile stacks (Native Kotlin/Java, Flutter, RN, WebView) via `adb reverse`. Use `captureMode: "focus"` + `focusDomains: ["*.myapp.com"]` (or `action: "add_focus"`) so ONLY your app's API domains are decrypted & recorded while Facebook, Instagram, Zalo, Xiaomi/OS, and banking apps pass through silently untouched. Actions: `status`, `start`, `stop`, `list`, `detail`, `clear`, `set_source`, `set_focus`, `add_focus`, `remove_focus`, `set_capture_mode`, `list_cdp_targets`, `install_ca`, `bypass_host`, `unbypass_host`, `set_mitm`.
8. **Hardware Monitor & Deep Profiler** with `read_profiler`:
   - `action="snapshot"` (default): real-time CPU (total, per-core %, real USB MHz), Memory (`dumpsys meminfo` PSS/Java/Native/Graphics/Views/Activities), Frame Jank & FPS (`dumpsys gfxinfo framestats` P50/P90/P95/P99 & jank causes), GPU busy %, Battery current/power (mA/mW), Thermal zones, Network & Disk I/O, active threads (with React Native `mqt_js`/`hermes` spotlight), and automatic anomaly detection.
   - Deep captures: `cpu_trace_start`/`cpu_trace_stop` (`simpleperf` Flame Graph or ART method trace), `memory_snapshot` (`am dumpheap` HPROF parser + leak suspects) & `force_gc`, and `system_trace_start`/`system_trace_stop` (`perfetto` `.perfetto-trace` with automatic PerfettoSQL analysis). Works on both Emulators and real physical USB Android devices.
9. **Perfetto Automation & SQL Analyzer** with `perfetto_automation`:
   - Run repeatable multi-iteration benchmarks (`action="run"` with built-in `cold_startup`, `scroll_jank`, `tab_nav_churn`, `full_system_soak`, saved Macro Recorder flows, or ad-hoc Scenario Schema v1 JSON steps).
   - Auto-analyze any `.perfetto-trace` via Google PerfettoSQL `TraceProcessor` (`action="analyze_trace"`): extracts Cold Startup TTID & opinionated phases, FrameTimeline Jank & P50/P90/P95/P99, Top 5 worst janky frames correlated to exact Main/Render/RN JS culprit slices, sync Binder IPC on Main Thread, ART lock contention, GC pauses, CPU scheduling starvation, Process Memory RSS/Swap, ranked Bottlenecks, and Performance Budgets (`PASS`/`WARN`/`FAIL`).
   - Regression Diffs: `set_baseline` + `compare` (or automatic baseline diff during `run`) to prove Before vs After performance wins.
   - Anomaly Auto-Trigger (`action="auto_trigger"`): arm the Flight Recorder to auto-capture Perfetto traces on live Jank, P95, or RN JS stalls.
10. **Zero-Code SQLite & Key-Value Storage Inspector** with `inspect_sqlite` & `inspect_storage`:
   - Auto-detects the foreground app (or pass `packageName`) with zero SDK/code setup via `run-as` (debuggable builds) or root.
   - `inspect_sqlite`: `discover` databases (`databases/`, Expo SQLite, Room, WatermelonDB, RKStorage, WebView — WAL-safe), `inspect` schemas/tables/views/counts, `structure` (columns, PK/FK, indexes, DDL), `browse` (paginated/sorted/filtered rows), `query` (multi-statement SQL scripts), `update_row` / `insert_row` / `delete_row`, `drop_entity` / `drop_all`, and `export` (`json` | `csv`).
   - `inspect_storage`: `discover` and inspect `AsyncStorage` (`RKStorage`), `MMKV` binary (plus optional in-memory AES `unlock`), `SharedPreferences` XML, `Jetpack Preferences DataStore` (`.preferences_pb`), and `SecureStore` metadata — with paginated `list`, full `get`, typed `set`/`delete`/`clear`, and Rozenite Snapshot V1 `export_snapshot` / `import_snapshot`.
