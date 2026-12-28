# Android Emulator Plugin Rules

- When the user asks to open, view, test, debug, or control an Android Emulator or connected Android device, prefer the `android-emulator` MCP tools (`open_emulator`, `list_emulators`, `boot_emulator`, `shutdown_emulator`, `describe_ui`, `screenshot`, `tap`, `swipe`, `type_text`, `press_button`, `app_control`, `device_settings`, `read_logs`, `read_network`, `read_profiler`, `perfetto_automation`, `inspect_sqlite`, `inspect_storage`) instead of ad-hoc `adb` shell commands or desktop mouse automation.
- Always use pixel coordinates matching the reported display `width × height` from `describe_ui` and `screenshot` for `tap` and `swipe`.
- Call `open_emulator` when starting an interactive session so the user can see and interact with the live Android Emulator screen inside Antigravity's side pane.
