# Android Emulator Plugin for Antigravity

Live interactive **Android Emulator** & physical USB device side pane for Google Antigravity — with **60/120fps `scrcpy` H.264** streaming, **AGY Minimal** UI, Android Studio Extended Controls parity, Structured Logcat, **App-Focused HTTP/HTTPS Network Inspector (Direct App CDP + Focus Domains Proxy)**, Real-Time Multi-Pane Sync, and **14 agent-callable MCP tools**.

> Part of **[Antigravity Mobile Simulators](../../README.md)** · [Installation Guide](../../docs/INSTALL.md) · [Hướng dẫn cài đặt (VI)](../../docs/INSTALL.vi.md)

## Features

- **60/120fps Hardware H.264 Streaming** via `scrcpy-server` + WebCodecs (`VideoDecoder` + GPU `<canvas>`), with automatic `adb screencap` fallback when `scrcpy` is unavailable.
- **Embedded Headless AVD Boot (`-no-window`)** directly inside Antigravity (no floating QEMU window), plus Cold Boot, Windowed Boot, Wipe Data, and Stop controls.
- **Real-Time Multi-Pane Event Sync Bus**: Open the Global Sidebar and any Conversation Side Pane simultaneously — boot, stop, switch device, rotation, and settings stay instantaneously synchronized across all panes.
- **Native Touch, Multi-Touch Pinch (`⌥` + drag / trackpad), Scroll Wheel & Keyboard** (including Unicode / Vietnamese paste).
- **Resizable AGY Minimal Running Devices Rail**: Power, Volume Up/Down/Mute, Rotate Left/Right, Back, Home, Recents, Notifications/Quick Settings, Dark Mode, Screenshot, Screen Recording, Layout Inspector, Apps, Logcat, Extended Controls.
- **Extended Controls Drawer**:
  - **GPS Location**: Built-in Quick Presets + persistent **Custom Saved Locations** (`data/gps-presets.json`) + manual lat/lng/altitude.
  - **Battery, Cellular/Network, Phone Call & SMS, Fingerprint Touch, AVD Snapshots, Developer Toggles** (Layout Bounds, Demo Mode, Animation Scale).
- **Structured Logcat Viewer**: Searchable **App Filter** (All apps, auto-detected `Foreground app`, running & installed user apps via PID filtering), unified minimum & exact priority filtering (`Info+`, `Debug+`, `Warn+`, `All`, plus exact `Error`, `Warn`, `Info`, `Debug`, `Verbose` synced with pill counters), automatic HAL/device noise suppressor (`Clean` mode), `Live` auto-refresh, search, clear, and one-click **Attach to Chat**.
- **App-Focused HTTP/HTTPS Network Inspector (Direct App CDP + Focus Domains Proxy)**:
  - **Direct App CDP (`source: "cdp"`) — Zero Proxy, Zero Root CA, Zero `network_security_config.xml`**: Auto-discovers **React Native / Expo (Metro Fusebox/Hermes on `:8081`–`:19001`)** and **Android WebView / Chrome DevTools sockets** (`@webview_devtools_remote_<pid>` via ephemeral `adb forward`), capturing full decrypted HTTPS JSON strictly from your app process without touching system proxy settings or breaking other apps.
  - **MITM Proxy with Focus Domains (`source: "proxy"`, `captureMode: "focus"`)**: Pure-Node loopback proxy (`127.0.0.1`) wired via `adb reverse` + auto-cleaned `http_proxy`. Only allowlisted app domains (e.g. `*.myapp.com`, saved in `~/.gemini/antigravity-mobile-ca/network-focus.json`) are MITM-decrypted & recorded — every other app (Facebook, Zalo, banking, OEM/Google) passes through silently untouched. Includes 1-click CA push, `+ Focus`, `Bypass Host`, JSON pretty-printer, `Copy cURL`, and **Attach to Chat**.
- **UI Layout Inspector**: Hover bounding-box overlay with **Attach Component to Chat** (cropped PNG + Android view hierarchy metadata).
- **14 Agent-Callable MCP Tools**:
  - `open_emulator`, `list_emulators`, `boot_emulator`, `shutdown_emulator`
  - `screenshot`, `describe_ui`
  - `tap`, `swipe`, `type_text`, `press_button`
  - `app_control`, `device_settings`, `read_logs`, `read_network`

## Requirements

- macOS or Linux
- Android SDK (`adb`, `emulator`) with at least one AVD or a USB-connected Android device
- [scrcpy](https://github.com/Genymobile/scrcpy) (`brew install scrcpy` on macOS, `sudo apt install scrcpy` on Ubuntu/Debian) for 60/120fps H.264 streaming
- Node.js 20+

## Quick Install

From the repository root:

```bash
./scripts/install.sh --android --install-deps -y
./scripts/doctor.sh
```

To rebuild the UI bundle locally:

```bash
npm ci --omit=dev
npm run build:ui
```
