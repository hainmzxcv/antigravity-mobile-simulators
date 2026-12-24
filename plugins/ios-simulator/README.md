# iOS Simulator Plugin for Antigravity

Control and view macOS iOS Simulators directly inside Google Antigravity — with hardware-accelerated **60/120fps VideoToolbox H.264** streaming, **AGY Minimal** UI, click-to-attach Accessibility UI Inspector, built-in **HTTP/HTTPS Network Inspector (MITM Proxy)**, and **14 agent-callable MCP tools**.

> Part of **[Antigravity Mobile Simulators](../../README.md)** · [Installation Guide](../../docs/INSTALL.md) · [Hướng dẫn cài đặt (VI)](../../docs/INSTALL.vi.md)

## Features

- **60/120fps Hardware H.264 Side Pane & Global Sidebar (`open_simulator`)**:
  - Real-time low-latency stream powered by our native Objective-C `sim-streamer` (`FBSimulatorControl` + VideoToolbox H.264) decoded on GPU via WebCodecs `<canvas>` — works even with `Simulator.app` closed or minimized.
  - Rounded authentic iPhone/iPad Dynamic Island bezel with clean `9:41` status bar toggle.
  - Direct pointer & keyboard interaction: tap, long-press, drag/swipe, trackpad/mouse wheel scroll, `⌥`+drag pinch-to-zoom, and instant keyboard typing (with Vietnamese/Unicode paste fallback).
  - **Resizable AGY Minimal Action Rail** (compact icons ↔ expanded labels + shortcuts): Home, Lock/Wake, Rotate, Dark/Light appearance, Volume Up/Down, Ring/Silent, Clean `9:41` Status Bar, Full-res PNG Snapshot.
  - **Live Accessibility UI Inspector**: Hover to inspect `AXLabel`, `AXUniqueId`, `AXValue`, and logical point bounds, and click **Attach to Chat** to send the cropped component + metadata directly into your Antigravity prompt.
  - **Apps & Deep Links Drawer**: Launch/terminate installed user apps and open `https://` or custom URL schemes in one click.
  - **Live Simulator Logs Drawer**: AGY Minimal unified log viewer with searchable App/Process filter, `15s`–`5m` lookback selector, exact & minimum level filters (`Default+`, `Info+`, `All`, `Error`, `Fault`, `Default`, `Info`, `Debug`), `Live` auto-refresh, system daemon `Clean` filter, timestamp `Clear`, and one-click **Attach to Chat**.
  - **Built-in HTTP/HTTPS Network Inspector (MITM Proxy)**: Pure-Node loopback proxy (`127.0.0.1`, zero external tools) with automatic 1-click Root CA trust via `xcrun simctl keychain add-root-cert`, safe macOS `networksetup` proxy toggle with atomic backup, crash recovery, and bypass list protecting Apple & Antigravity endpoints, JSON pretty-printer, `Copy cURL`, SSL Pinning `Bypass Host`, and **Attach to Chat**.
- **14 Agent-Callable MCP Tools**:
  - `open_simulator`, `list_simulators`, `boot_simulator`, `shutdown_simulator`
  - `screenshot`, `describe_ui` (`compact`, `full`, `point`, `agent` modes)
  - `tap` (logical point coordinates or accessibility `label`/`id`/`value`), `swipe` (coordinates, presets, or `untilLabel`/`untilId`)
  - `type_text`, `press_button` (Home, Lock, Volume Up/Down, Ringer, Rotate, Shake)
  - `app_control` (`list`, `install`, `uninstall`, `launch`, `terminate`, `open_url`)
  - `device_settings` (dark/light mode, simulated GPS, `9:41` status bar, clipboard, privacy grants, simulated APNs push)
  - `read_logs` (unified simulator logs filtered by process or predicate)
  - `read_network` (start/stop local HTTP/HTTPS MITM proxy, auto-trust Root CA in simulator keychain, filter requests, inspect full headers/bodies & cURL, bypass SSL-pinned hosts)

## Requirements

- macOS (Apple Silicon or Intel) with **Xcode** & iOS Simulator runtimes (`xcrun simctl`)
- [AXe](https://github.com/cameroncooke/axe) (`brew install cameroncooke/axe/axe`)
- Node.js 20+

## Quick Install

From the repository root:

```bash
./scripts/install.sh --ios --install-deps -y
./scripts/doctor.sh
```

To rebuild UI or native `sim-streamer` locally:

```bash
npm ci --omit=dev
npm run build:ui
npm run build:native
```
