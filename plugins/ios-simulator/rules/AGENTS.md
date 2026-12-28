# iOS Simulator Plugin Rules

- When the user asks to open, view, test, or control an iOS Simulator, prefer the `ios-simulator` MCP tools (`open_simulator`, `describe_ui`, `screenshot`, `tap`, `swipe`, `type_text`, `press_button`, `app_control`, `device_settings`, `read_logs`, `read_network`, `read_profiler`, `inspect_sqlite`, `inspect_storage`) instead of ad-hoc `xcrun simctl` shell commands or desktop mouse automation.
- Always use logical points (as reported by `describe_ui` and `screenshot`) for tap/swipe coordinates, never Retina pixel coordinates.
- Call `open_simulator` when starting an interactive session so the user can see the live simulator screen inside Antigravity's side pane.
