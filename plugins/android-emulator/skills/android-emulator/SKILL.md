---
name: android-emulator
description: Control and interact with Android Emulators (AVDs) and connected Android devices directly inside Antigravity (live 60/120fps H.264 side pane, touch/swipe/pinch/keyboard, Android Studio Extended Controls including GPS, Battery, Cellular/Network, Phone/SMS, Fingerprint, Snapshots, UI Layout Inspector with chat attachment, App Manager, multi-buffer Logcat, allowlisted dumpsys system inspector, E2E wait primitives, HTTP/HTTPS Network Inspector, and Hardware Monitor & Deep Profiler). Use whenever the user wants to open, boot, inspect, test, control, profile, or debug an Android app or Android Emulator.
---

# Android Emulator Control

This plugin gives you full programmatic control over Android Emulators (AVDs) and connected physical Android devices alongside a live interactive side pane mirroring Android Studio's Running Devices & Extended Controls.

## Recommended Workflow

1. **Open the live side pane & check device state**:
   - `open_emulator`: open side pane (`device`, `boot`, `headless`, `packageName`, `url`).
   - `list_emulators`: list AVDs and USB devices (`onlyRunning`, `includeState: true` returns a one-shot multi-device summary with `screenOn`, `keyguardLocked`, `foregroundPackage`, `foregroundActivity`).
   - `boot_emulator` (`avd`, `headless`, `coldBoot`, `wipeData`) / `shutdown_emulator` (`device`).
2. **Inspect the screen**:
   - `describe_ui`: inspects Native + WebView CDP hierarchy. Parameters: `device`, `mode` (`"compact"` | `"full"` | `"point"` | `"raw"`), `format` (`"tree"` default for compact — 1 concise line per node with empty wrappers & `false` booleans pruned, fits inline without file offload — or `"json"`), `interactiveOnly`, `query`, `maxNodes`, `x`, `y`, `fast` (`fast: true` returns instant ~50ms hybrid `dumpsys` + WebView CDP tree without waiting for `uiautomator`). Surfaces `EditText` `hint` / placeholder attributes and runtime state (`screenOn`, `keyguardLocked`, `foregroundActivity`).
   - `screenshot`: captures live screenshot inline (`device`, `format: "jpeg" | "png"`, `maxWidth` default `640` / `0` for full native resolution, `quality` default `70`, `savePath` saves full-resolution original) and always returns runtime metadata (`screenOn`, `keyguardLocked`, `wakefulness`, `foregroundPackage`, `foregroundActivity`).
3. **Interact accurately**:
   - `tap`: tap by coordinates `(x, y)` or selector (`id`, `text`, `desc`, `hint`, `exact`, `index`, `strict`, `count`, `hold`).
     - **Matching precedence**: case-sensitive exact → case-insensitive exact → `EditText` `hint`/placeholder exact fallback when `text` is passed → substring fallback (disabled when `exact: true`).
     - Always returns `matchCount` and full `matched` details (`id`, `shortId`, `role`, `text`, `desc`, `hint`, `bounds`, `x`, `y`, `matchedBy`), plus `candidates` when `matchCount > 1` (`strict: true` fails on ambiguity instead of tapping index 0) and `occludedBy` warnings if a higher z-order overlay covers the tap point.
   - `swipe`: drag between `(startX, startY)` and `(endX, endY)` with optional `duration`, or use `gesture` preset (`"up"`, `"down"`, `"left"`, `"right"`, `"back-edge"`, `"home-bar"`, `"notifications"`).
   - `type_text`: input `text`, `key` (`enter`, `backspace`, `tab`, `escape`, `space`, `up`, `down`, `left`, `right`, `search`, `back`, `home`), or `keycode`, with optional `clearFirst`, `pressEnter`, and `method` (`"auto"` | `"paste"` | `"keys"`).
     - **IME / Telex safety**: `method: "auto"` (default) uses deterministic IME-bypass clipboard paste (scrcpy control channel / `cmd clipboard`) for multi-character and Unicode/Vietnamese strings so active Telex/VNI IMEs never mangle ASCII text. Use `method: "keys"` only when raw key events are explicitly needed.
   - `press_button`: `button` (`back`, `home`, `recents`, `power`, `wake`, `sleep`, `unlock`, `volume-up`, `volume-down`, `mute`, `camera`, `menu`, `notifications`, `quick-settings`, `collapse`), `longPress`, or `rotate` (`left`, `right`, `portrait`, `landscape`). Use idempotent `wake` / `unlock` instead of toggle `power` when waking a sleeping device.
4. **E2E wait primitives** (server-side polling — single tool call, no retry loops):
   - `wait_for_ui`: wait until a selector (`id`, `text`, `desc`, `hint`, `exact`) reaches `state` (`"present"` | `"gone"`) within `timeoutMs` (polling every `intervalMs`, optional `fast: true`).
   - `wait_for_log`: wait on any logcat `buffer` (`main`, `events`, `system`, `crash`, `radio`, `all`) until `grep` / `tag` matches within `timeoutMs` (supports `packageName`, `level`, `exactLevel`, `regex`, `excludeTag`, `excludeGrep`, `sinceSeconds`, `fromNow`, `intervalMs`, `maxMatches`).
5. **Manage apps** with `app_control`:
   - `action`: `list` (`includeSystem`), `install` (`apkPath`), `uninstall` (`packageName`), `launch` (`packageName`, optional `activity`), `force-stop` (sets `STOPPED` state & cancels notifications), `kill` (`am kill` — kills background process while preserving notifications & FCM wakeability), `top_activity` (fast ~25ms foreground package/activity + screen/lock state), `clear-data`, `open_url` (`url`), `grant-permission` / `revoke-permission` (`packageName`, `permission`).
6. **Android Studio Extended Controls & Power** via `device_settings`:
   - `appearance`: `"dark"` / `"light"`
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
   - `animationScale`: `0` (disable animations) to `5`
   - `wake`: `true` (idempotent wakeup + dismiss keyguard)
   - `stayAwake`: `true` (`"usb"`) / `false` / `"usb"` / `"ac"` / `"wireless"` (`svc power stayon`)
7. **Debug logs** with `read_logs`:
   - Filters across the **entire** ring buffer BEFORE taking the last `lines` matches (up to 1000), preventing false negatives on high-volume OEM ROMs.
   - Parameters: `device`, `buffer` (`"main"` | `"events"` | `"system"` | `"crash"` | `"radio"` | `"all"`), `packageName` (uses UID filtering on `main`/`system`/`crash` so logs survive PID crashes/restarts/FCM wakeups, and text filtering on `events`), `tag`, `excludeTag`, `level` (`V`/`D`/`I`/`W`/`E`/`F`), `exactLevel`, `grep` (case-insensitive regex by default, e.g. `"FCM|firebase"`), `excludeGrep`, `regex` (`false` for literal substring), `sinceSeconds`, `since`, `lines`, `clear`.
   - Always reports `buffer`, `totalScanned`, `totalMatched`, `returned`, `truncated`, `resolvedUid`, `matchedPids`, and `pidChanged`.
8. **Inspect Android system state** with `inspect_system`:
   - Structured allowlisted `dumpsys` access with block-preserving `packageName` filtering and regex/context `grep`.
   - Parameters: `device`, `service` (`notification`, `systemui`, `activity`, `window`, `package`, `jobscheduler`, `alarm`, `connectivity`, `power`, `battery`, `input_method`, `deviceidle`, `usagestats`), `section` (e.g. `buffers`/`bubbles`/`notifications`/`keyguard` for `systemui`; `bubbles`/`channels`/`records` for `notification`; `activities`/`top`/`services`/`processes`/`service` for `activity`; `displays`/`windows`/`policy` for `window`), `component`, `noredact` (default `true` for `notification`), `packageName`, `grep`, `regex`, `contextLines`, `maxLines`, `tail`.
9. **Inspect network traffic** with `read_network`:
   - **Direct App CDP (`source: "cdp"`) — Zero Proxy, Zero Root CA, Zero `network_security_config.xml`**: best for React Native / Expo (Metro `:8081/:8082/:19000`) and debuggable Android WebViews (`@webview_devtools_remote_*`). Call `read_network(action="list_cdp_targets")`, then `read_network(action="start", source="cdp")`.
   - **App-Focused MITM Proxy (`source: "proxy"`)**: works for all mobile stacks (Native Kotlin/Java, Flutter, RN, WebView) via `adb reverse`. Use `captureMode: "focus"` + `focusDomains: ["*.myapp.com"]` (or `action: "add_focus"`). Actions: `status`, `start`, `stop`, `list`, `detail`, `clear`, `set_source`, `set_focus`, `add_focus`, `remove_focus`, `set_capture_mode`, `list_cdp_targets`, `install_ca`, `bypass_host`, `unbypass_host`, `set_mitm`.
10. **Hardware Monitor & Deep Profiler** with `read_profiler`:
    - `action="snapshot"` (default): real-time CPU, Memory, Frame Jank/FPS, GPU, Battery, Thermal, Network/Disk I/O, active threads (with React Native `mqt_js`/`hermes` spotlight), and anomaly detection.
    - Deep captures: `cpu_trace_start`/`cpu_trace_stop` (`engine: "simpleperf" | "art"`), `memory_snapshot` (`includeHeap`) & `force_gc`, `system_trace_start`/`system_trace_stop` (`preset`, `durationSec`).
11. **Perfetto Automation & SQL Analyzer** with `perfetto_automation`:
    - Actions: `list_scenarios`, `save_scenario`, `delete_scenario`, `run` (`scenarioId`, `scenario`, `packageName`, `iterations`, `warmup`, `budgets`, `label`, `compareToBaseline`), `cancel`, `analyze_trace` (`filePath`), `list_runs`, `get_run` (`runId`), `compare` (`baselineId`, `candidateId`), `set_baseline`, `delete_run`, `auto_trigger`.
12. **Zero-Code SQLite & Key-Value Storage Inspector** with `inspect_sqlite` & `inspect_storage`:
    - Auto-detects foreground app (or pass `packageName`) with zero SDK setup via `run-as` or root.
    - `inspect_sqlite`: `discover`, `inspect`, `structure`, `browse`, `query`, `update_row`, `insert_row`, `delete_row`, `drop_entity`, `drop_all`, `export` (`format: "json" | "csv"`).
    - `inspect_storage`: `discover`, `list`, `get`, `set`, `delete`, `clear`, `unlock`, `lock`, `export_snapshot`, `import_snapshot`.
