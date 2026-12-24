---
name: ios-simulator
description: Control and interact with macOS iOS Simulators directly inside Antigravity (live streaming side pane, tap/swipe/type, accessibility tree inspection, app installation/launch, deep links, dark mode, GPS location, push notifications, live unified logs, and HTTP/HTTPS Network Inspector). Use whenever the user wants to open, inspect, test, control, or debug an iOS app or iOS Simulator.
---

# iOS Simulator Control Workflow

Use the bundled `ios-simulator` MCP tools (`sim`) to drive iOS Simulators natively — just like Claude Desktop's iOS Simulator integration — with an interactive live-streaming side pane inside Antigravity.

## Core Closed-Loop Workflow

1. **Ensure a simulator is booted & open the live pane:**
   - Call `open_simulator` first (or `boot_simulator` if no simulator is booted yet, then `open_simulator`).
   - Calling `open_simulator` opens/focuses the live interactive **iOS Simulator** side pane alongside the chat so the user can watch every action in real time and click/type directly too.
2. **Build & install (when working on an iOS / React Native / Flutter / Xcode project):**
   - Build for simulator (`xcodebuild -destination 'id=<UDID>' ...`).
   - Install with `app_control(action="install", appPath="/path/to/MyApp.app")` and launch with `app_control(action="launch", bundleId="...")`.
3. **Inspect before acting (Accessibility-first + Visual check):**
   - Call `describe_ui` (`mode="compact"` by default) to read the structured accessibility tree with exact `label`, `id`, `role`, `value`, and logical `frame` / center `(cx, cy)` coordinates.
   - Prefer `describe_ui` over guessing pixels — it is faster, deterministic, and token-light.
   - Call `screenshot` whenever visual verification (layout, colors, charts, images, animations, WebViews) matters.
4. **Interact reliably:**
   - Prefer semantic targeting: `tap(label="Sign In")` or `tap(id="login-btn")` with `waitTimeout` when waiting for UI transitions.
   - Fall back to `tap(x=..., y=...)` using logical points from `describe_ui` or `screenshot` dimensions (never physical retina pixels).
   - Use `type_text` after focusing a field (optionally `clearFirst=true` or `pressReturn=true`).
   - Use `swipe(gesture="scroll-down", untilLabel="...")` to scroll cleanly until a target appears.
   - Use `press_button(button="home" | "lock" | "siri")` or `rotate="left" | "right"` for hardware actions.
5. **Verify & debug:**
   - After state-changing actions, re-run `describe_ui` or `screenshot` to confirm the expected screen appeared.
   - If an app crashes or misbehaves, inspect `read_logs(processName="<AppName>", lastSeconds=30)` and check deep links via `app_control(action="open_url", url="...")`.
   - To debug API calls, call `read_network(action="start")` (auto-trusts the local Root CA in the booted simulator keychain and safely toggles & restores the macOS proxy on stop/exit), then `read_network(action="list")` and `read_network(action="detail", id=...)`. Always call `read_network(action="stop")` when finished.

## Tips & Guardrails

- **Logical points vs pixels:** All `tap` and `swipe` coordinates are iOS logical points in the current orientation (e.g., `402×874` on iPhone 17 Pro, NOT `1206×2622`). Always use `logicalWidth` / `logicalHeight` returned by `screenshot` or `describe_ui`.
- **Single-step efficiency:** When you know the exact app to open, pass `bundleId` or `url` directly to `open_simulator` or `app_control`.
- **Clean testing state:** Use `device_settings` to switch `appearance` (`dark`/`light`), set GPS `location`, set clean `status_bar` (`preset="screenshot"` for 9:41 + 100% battery), copy test strings to `clipboard`, grant `privacy` permissions, or simulate `push` notifications.
