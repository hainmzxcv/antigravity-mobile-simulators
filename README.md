<div align="center">

# Antigravity Mobile Simulators

**Live 60/120fps iOS Simulator & Android Emulator plugins built natively for Google Antigravity and Orca Desktop.**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Platform](https://img.shields.io/badge/Platform-macOS%20%7C%20Linux-1f2328.svg)](#platform-support)
[![Hosts](https://img.shields.io/badge/Hosts-Antigravity%20%7C%20Orca-6366f1.svg)](#orca-desktop-integration)
[![Streaming](https://img.shields.io/badge/Streaming-60%20%2F%20120%20FPS%20H.264-22c55e.svg)](#highlights)
[![MCP Tools](https://img.shields.io/badge/MCP%20Tools-31%20Tools-f59e0b.svg)](#mcp-tools-reference)

**English** · [Tiếng Việt](./README.vi.md) · [Installation Guide](./docs/INSTALL.md) · [AI Install Prompts](./docs/AI_INSTALL_PROMPTS.md)

</div>

<p align="center">
  <img src="./assets/hero-showcase.png" alt="Antigravity Mobile Simulators — iOS Simulator & Android Emulator live inside Antigravity" width="100%" />
</p>

---

## Why Antigravity Mobile Simulators?

Switch less. Ship mobile apps faster. **Antigravity Mobile Simulators** brings both **iOS Simulator** and **Android Emulator** directly into Antigravity's **Side Pane** and **Global Sidebar** — with a unified **AGY Minimal** dark interface, hardware-accelerated **60/120fps H.264** streaming, click-to-attach **UI Inspectors**, a built-in **HTTP/HTTPS Network Inspector (MITM Proxy)**, and **28 agent-callable MCP tools** so your AI coding agent can see, tap, type, inspect UI & API traffic, mock sensors, and debug mobile apps right alongside your code.

- **Zero floating windows** — Boot iOS Simulators headless via CoreSimulator or Android AVDs embedded (`-no-window`), rendered natively inside Antigravity.
- **Native-feeling 60/120fps interactivity** — Hardware VideoToolbox H.264 on iOS (`sim-streamer`) and `scrcpy-server` H.264 on Android, decoded directly on GPU via WebCodecs (`VideoDecoder` + `<canvas>`).
- **Point & Attach UI Inspector** — Hover over any UI element, inspect its accessibility/view hierarchy, and attach a cropped screenshot + component metadata straight into your Antigravity chat prompt.
- **App-Focused HTTP/HTTPS Network Inspector (Zero External Deps)** — Two dedicated app-debugging modes: **(1) Direct App CDP** for React Native / Expo (Metro Fusebox/Hermes) & Android WebView with **zero proxy, zero Root CA, and zero `network_security_config.xml`**; and **(2) MITM Proxy with Focus Domains** (`*.myapp.com`) + smart silent passthrough so other apps (social, banking, OS) are never intercepted or broken. Includes a **Chrome DevTools-style filter bar** (11 multi-select Resource Type pills, `status:`/`domain:`/`larger-than:`/`slower-than:`/`is:` query tokens, Regex & Invert, Method/Status/Sort dropdowns), **syntax-highlighted JSON** (`Pretty | Tree | Raw`), **inline Image/SVG/Audio/Video preview** (`Grid/Dark/Light` stage, zoom, Save), WebSocket capture, `+ Focus`, `Bypass Host`, `Copy cURL`, and **Attach to Chat**.
- **Unified Docked DevTools Split Panel (`Side ↔ Bottom`)** — Logs, Network Inspector, Apps, and Extended Controls dock cleanly beside or below the device with a draggable splitter, 1-click **Side ↔ Bottom** toggle, auto-compact Action Rail, and automatic bottom-docking on narrow panes (`< 740px`) so the phone screen is never obscured.
- **Synchronized Multi-Pane Sessions** — Open simulators simultaneously in the Global Sidebar and any conversation Side Pane with instant real-time state sync (boot, stop, switch device, rotate, settings).
- **Hardware Monitor & Deep Profiler (`⌘⇧O`)** — Real-time hardware & app telemetry with synced 60fps `uPlot` Canvas charts (CPU total/per-core/MHz, Memory PSS/Footprint/Heap, Frame FPS/Jank P50–P99, GPU busy %, Battery current/power mW, Thermal zones, Network & Disk I/O, React Native JS/Hermes thread spotlight, automatic anomaly alerts, toggleable Topbar Mini HUD, and 1-click **Attach to Chat**), plus deep captures: **CPU Flame Graph** (`simpleperf` / ART / `/usr/bin/sample`), **Memory Snapshot & A → B Leak Diff** (`am dumpheap` HPROF parser / `vmmap` + `leaks` + `heap`), and **Perfetto** / **Xcode Instruments (`xctrace`)** system traces. Works on Emulators, Simulators, and physical USB Android devices.
- **Autonomous AI QA & Debugging** — 15 iOS MCP tools + 15 Android MCP tools with companion `SKILL.md` guides and `AGENTS.md` rules so Antigravity agents operate simulators, profile performance, and diagnose API failures accurately out of the box.

---

## Highlights & Feature Matrix

| Capability | iOS Simulator (`plugins/ios-simulator`) | Android Emulator (`plugins/android-emulator`) |
| :--- | :--- | :--- |
| **Platform Support** | macOS (Apple Silicon & Intel, Xcode required) | macOS & Linux (Android SDK + Emulator or USB device) |
| **Video Streaming** | **60 / 120 FPS H.264** via native VideoToolbox `sim-streamer` (`FBSimulatorControl`) + auto fallback | **60 / 120 FPS H.264** via `scrcpy-server` + WebCodecs GPU canvas + automatic `adb screencap` fallback |
| **Direct Input** | Click/tap, long-press, drag/swipe, mouse/trackpad scroll, `⌥`+drag pinch, full keyboard + Vietnamese/Unicode paste | Click/tap, long-press, drag/swipe, scroll wheel, multi-touch pinch (`⌥`+drag / trackpad), keyboard + Unicode paste |
| **Device Controls** | Home, Lock/Wake, Rotate, Dark/Light Mode, Volume Up/Down, Ring/Silent, Clean `9:41` Status Bar | Power, Volume Up/Down/Mute, Rotate L/R, Back/Home/Recents, Notifications, Dark Mode, Screenshot, Screen Record |
| **Docked DevTools Split Panel** | Unified tab dock (**Logs · Network · Apps**) with draggable **Side ↔ Bottom** splitter, auto-compact rail & narrow-pane auto-bottom fallback | Unified tab dock (**Logcat · Network · Apps · Controls**) with draggable **Side ↔ Bottom** splitter, auto-compact rail & narrow-pane auto-bottom fallback |
| **Resizable Action Rail** | Compact icon bar ↔ expandable labeled toolbar with keyboard shortcuts | Compact icon bar ↔ expandable labeled toolbar (Android Studio Running Devices parity) |
| **UI Inspector → Chat** | Live Accessibility overlay (`AXLabel`, `AXUniqueId`, `AXValue`, logical pt) + **Attach to Chat** | Live Android View Hierarchy overlay (`resource-id`, `content-desc`, `text`, px bounds) + **Attach to Chat** |
| **Extended Controls** | Apps & Deep Links drawer, simulated GPS, privacy grants, clipboard, simulated APNs push | Full **Extended Controls** drawer: **GPS (Quick + Custom Presets)**, Battery, Cellular/Network, Phone/SMS, Fingerprint, Snapshots, Dev Toggles |
| **Logs & Diagnostics** | Interactive **iOS Logs Viewer** (app/process filter, `15s`–`5m` window, exact/min level filter, `Live` mode, daemon `Clean`, `Clear`, Attach to Chat) + `read_logs` | Interactive **Logcat Viewer** (app & `Foreground app` filter, exact/min level filter, `Live` mode, HAL `Clean`, search, Attach to Chat) + `read_logs` |
| **Network Inspector (App CDP + Focus Proxy)** | **Direct App CDP** (Metro RN/Expo — **0 Proxy, 0 CA**) + Pure-Node **MITM Proxy with Focus Domains** (`*.myapp.com`, smart silent passthrough), 1-click `simctl keychain` CA trust, safe macOS proxy auto-restore, JSON viewer, `cURL`, `+ Focus`, `Bypass`, Attach to Chat + `read_network` | **Direct App CDP** (Metro RN/Expo & Android WebView — **0 Proxy, 0 CA, 0 manifest edit**) + Pure-Node **MITM Proxy with Focus Domains** (`*.myapp.com`, smart silent passthrough) via `adb reverse` + auto-cleaned `http_proxy`, 1-click CA push, JSON viewer, `cURL`, `+ Focus`, `Bypass`, Attach to Chat + `read_network` |
| **Hardware Monitor & Deep Profiler** | Native Mach/`libproc` `sim-profiler` (CPU %, per-thread + RN JS spotlight, Xcode Memory Gauge `ri_phys_footprint`, Disk & Network I/O, Energy Wakeups/s), **Flame Graph** (`/usr/bin/sample` & `xctrace`), **Memory Snapshot & Diff** (`vmmap` + `leaks` + `heap`), **Xcode Instruments `.trace`** + `read_profiler` | Persistent single-shell stream (CPU/per-core/MHz, real USB GPU %, `meminfo` PSS/Java/Native/Gfx, `gfxinfo` FPS/Jank P50–P99, real USB Battery mA/mW & Thermal, RN JS spotlight), **Flame Graph** (`simpleperf` / ART), **HPROF Heap Dump & A → B Diff**, **Perfetto `.perfetto-trace`** + `read_profiler` |
| **Headless / Embedded Boot** | Works even with `Simulator.app` closed or minimized | **Boot Embedded** (`-no-window`), Cold Boot, Windowed Boot, Wipe Data, Stop AVD |
| **Multi-Pane Sync** | Seamless Side Pane & Global Sidebar state updates | Real-time WebSocket Event Sync Bus across Side Pane & Global Sidebar |

---

## Visual Tour

### iOS Simulator & Android Emulator Side Panes (AGY Minimal UI)

<table>
  <tr>
    <td width="50%">
      <img src="./assets/ios-simulator-preview.png" alt="iOS Simulator Plugin with expanded AGY Minimal action rail" />
      <p align="center"><sub><b>iOS Simulator</b> — Rounded Dynamic Island bezel, 60/120fps VideoToolbox H.264, expandable toolbar with audio & hardware controls.</sub></p>
    </td>
    <td width="50%">
      <img src="./assets/android-emulator-preview.png" alt="Android Emulator Plugin with expanded AGY Minimal action rail" />
      <p align="center"><sub><b>Android Emulator</b> — Embedded Pixel bezel, 60/120fps scrcpy H.264, full Android Studio Running Devices controls.</sub></p>
    </td>
  </tr>
</table>

### Live Log Viewers & Android Extended Controls

<table>
  <tr>
    <td width="50%">
      <img src="./assets/ios-logs.png" alt="iOS Simulator Live Logs Viewer with App/Process filter and exact level badges" />
      <p align="center"><sub><b>iOS Simulator Logs</b> — App/process filter, time window selector, exact &amp; minimum level pills (E/Df/I/D), system daemon Clean filter, Live refresh &amp; Attach to Chat.</sub></p>
    </td>
    <td width="50%">
      <img src="./assets/android-logcat.png" alt="Android Logcat Viewer with App filter, exact level pills and noise suppression" />
      <p align="center"><sub><b>Android Logcat</b> — App &amp; Foreground app PID filter, exact &amp; minimum level filters (E/W/I/D/V), automatic HAL/device noise Clean mode &amp; Attach to Chat.</sub></p>
    </td>
  </tr>
</table>

### App-Focused Network Inspector (Direct App CDP & Focus Proxy) & Extended Controls

<table>
  <tr>
    <td width="50%">
      <img src="./assets/network-inspector.png" alt="App-Focused HTTP/HTTPS Network Inspector with Proxy Focus Domains, Direct App CDP, and JSON viewer" />
      <p align="center"><sub><b>Network Inspector (Android &amp; iOS)</b> — <b>App CDP</b> &amp; <b>Proxy Focus Domains</b>, Chrome DevTools Resource Type &amp; query token filters, syntax-highlighted <b>Pretty / Tree / Raw</b> JSON, inline <b>Image / SVG / Media preview</b>, <code>Copy cURL</code> &amp; Attach to Chat.</sub></p>
    </td>
    <td width="50%">
      <img src="./assets/android-extended-controls.png" alt="Android Extended Controls Drawer — GPS Quick Presets and Custom Locations" />
      <p align="center"><sub><b>Android Extended Controls</b> — GPS Quick &amp; Custom Saved Presets, Battery, Network, Phone/SMS, Fingerprint, Snapshots &amp; Dev Toggles.</sub></p>
    </td>
  </tr>
</table>

---

## 30-Second Quick Start

### Prerequisites

- **Node.js 20+** and **npm**
- **Google Antigravity** installed
- **For iOS Simulator (macOS)**: Xcode + at least one iOS Simulator runtime (`xcrun simctl`), and [AXe](https://github.com/cameroncooke/axe) (`brew install cameroncooke/axe/axe`)
- **For Android Emulator (macOS / Linux)**: Android SDK (`adb`, `emulator`) with at least one AVD (or a connected USB device), and [scrcpy](https://github.com/Genymobile/scrcpy) (`brew install scrcpy` or `sudo apt install scrcpy`)

### Option A — One-Command Install (Recommended)

```bash
git clone https://github.com/hainmzxcv/antigravity-mobile-simulators.git
cd antigravity-mobile-simulators

# Install both plugins + auto-install Homebrew deps (axe, scrcpy) + build UI & native streamer
./scripts/install.sh --all --install-deps -y

# Verify your environment and plugin installation
./scripts/doctor.sh
```

Want to install only one platform?

```bash
./scripts/install.sh --ios --install-deps -y      # macOS iOS Simulator only
./scripts/install.sh --android --install-deps -y  # macOS / Linux Android Emulator only
```

After installation, reload or restart **Antigravity** — both **iOS Simulator** and **Android Emulator** will appear automatically in your sidebar and plugin list.

### Option B — Let Your AI Agent Install It (1-Prompt Setup)

Copy and paste this prompt directly into **Antigravity**:

```text
Clone https://github.com/hainmzxcv/antigravity-mobile-simulators.git into ~/workspace/antigravity-mobile-simulators, run `./scripts/install.sh --all --install-deps -y` (or `--android` if not on macOS), verify everything passes with `./scripts/doctor.sh`, fix any warnings, and open the simulator side pane once ready.
```

> See **[docs/AI_INSTALL_PROMPTS.md](./docs/AI_INSTALL_PROMPTS.md)** for ready-to-use English & Vietnamese prompts covering single-platform installs, upgrades, diagnostics, and AI-driven mobile QA workflows.
> See **[docs/INSTALL.md](./docs/INSTALL.md)** for full manual installation, upgrade, uninstall, and troubleshooting instructions.

---

## Orca Desktop Integration

Both plugins ship with official **Orca Plugin Manifest v2** (`orca-plugin.json`, `execution: "trusted-worker"`, `engines.orca: ">=1.4.291"`) and zero-dependency bundled workers (`orca/worker.mjs`) — sharing the exact same AGY Minimal UI, streaming engine, profiler, and network inspector with zero code duplication.

### What You Get in Orca

- **Right-Sidebar Live Panels (`whenHidden: "keep"`)** — Custom Android & iOS sidebar icons, automatic Dark/Light `--orca-*` theme synchronization, and batched 60fps H.264 video + touch/keyboard control routed strictly over Orca's isolated-frame IPC bridge (100% compliant with Orca's session network fence).
- **Live Status Bar & Command Palette** — Real-time active device status indicator in Orca's status bar plus commands for Refresh Status, Capture Screenshot, and Android Perfetto Cold Startup Benchmark.
- **1-Click Attach to Active Agent Terminal** — Clicking **Attach** on any UI component, network request, log snippet, or profiler snapshot saves cropped images to `~/.orca-mobile-simulators/<plugin>/attachments/`, copies full context to clipboard, and stages it directly into your active Orca coding agent terminal (Claude Code, Codex, Gemini, Cursor) without pressing Enter.
- **Bundled Local MCP Servers (`From plugins`)** — Each worker exposes a local Streamable HTTP MCP endpoint (`http://127.0.0.1:47921/mcp` for Android, `http://127.0.0.1:47922/mcp` for iOS) sharing live memory state with the sidebar panel. Enable them in **Orca → Settings → MCP servers → From plugins**.
- **Native Orca Settings & Notifications** — Configure screenshot/video save folders, agent terminal staging, and MCP server toggle in Orca Settings, and receive desktop notifications when Perfetto Automation benchmarks or Flight Recorder auto-captures finish.

### Installing into Orca

```bash
# Option 1: Install directly from GitHub via Orca CLI
orca plugin install https://github.com/hainmzxcv/antigravity-mobile-simulators/tree/main/plugins/android-emulator
orca plugin install https://github.com/hainmzxcv/antigravity-mobile-simulators/tree/main/plugins/ios-simulator

# Option 2: Install from a local clone (builds UI + Orca workers + validates)
./scripts/install.sh --all --orca

# Option 3: Install for BOTH Antigravity and Orca at once
./scripts/install.sh --all --host all --install-deps -y

# Option 4: Contributor live-reload dev mode in Orca
orca plugin dev load ./plugins/android-emulator
orca plugin dev load ./plugins/ios-simulator
```

> Orca will display the exact requested capabilities (`workspace:read`, `agent:read`, `terminal:send`, `notifications:show`, `storage:own`, `settings:own`) for your explicit approval before activating the plugins.
> All runtime state and auto-compiled iOS native helpers are stored outside the plugin directory in `~/.orca-mobile-simulators/` so Orca's plugin integrity verification is never affected.

---

## Architecture

Each plugin runs as an independent, self-contained **Antigravity MCP Plugin** (`plugin.json` + `mcp_config.json` + `skills/` + `rules/AGENTS.md`) pairing a stdio MCP Server with a local loopback streaming bridge (`127.0.0.1`) for zero-copy binary H.264 delivery:

```mermaid
flowchart LR
    subgraph AGY["Google Antigravity"]
        Agent["AI Agent\n(28 MCP Tools + Skills + Rules)"]
        Pane["Side Pane & Global Sidebar\n(AGY Minimal · WebCodecs Canvas)"]
    end

    subgraph IOS["ios-simulator Plugin (macOS)"]
        IosMcp["MCP Server + MITM Proxy\n(Node.js · stdio · 127.0.0.1)"]
        SimStream["sim-streamer\n(ObjC · VideoToolbox H.264)"]
        SimCtl["AXe CLI + xcrun simctl\n(HID Touch · Accessibility · Keychain)"]
    end

    subgraph AND["android-emulator Plugin (macOS / Linux)"]
        AndMcp["MCP Server + MITM Proxy\n(Node.js · stdio + Sync Bus)"]
        Scrcpy["scrcpy-server\n(H.264 Stream + Control)"]
        Adb["adb + Emulator Console\n(AVD · Extended Controls · Logcat)"]
    end

    Agent <-->|"JSON-RPC (stdio)"| IosMcp
    Agent <-->|"JSON-RPC (stdio)"| AndMcp
    Pane <-->|"MCP App + Local WS (H.264)"| IosMcp
    Pane <-->|"MCP App + Local WS (H.264 + Sync)"| AndMcp
    IosMcp --> SimStream
    IosMcp --> SimCtl
    AndMcp --> Scrcpy
    AndMcp --> Adb
```

---

## MCP Tools Reference

Both plugins expose a clean, symmetric set of **15 agent-callable MCP tools each (30 tools total)** so AI agents can drive iOS and Android using consistent mental models:

| Tool Category | iOS Simulator (`ios-simulator_sim`) | Android Emulator (`android-emulator_emu`) | Key Capabilities |
| :--- | :--- | :--- | :--- |
| **Interactive Pane** | `open_simulator` | `open_emulator` | Opens live interactive side pane / sidebar view |
| **Lifecycle** | `list_simulators`<br>`boot_simulator`<br>`shutdown_simulator` | `list_emulators`<br>`boot_emulator`<br>`shutdown_emulator` | Discover runtimes/AVDs, headless/embedded boot, cold boot, wipe data, stop |
| **Vision & Inspect** | `screenshot`<br>`describe_ui` | `screenshot`<br>`describe_ui` | Capture crisp PNGs; query full/compact/point accessibility & Android view trees |
| **Touch & Gestures** | `tap`<br>`swipe` | `tap`<br>`swipe` | Tap by coordinates or semantic `label`/`id`/`text`; swipe, scroll, `untilLabel`/`untilText` |
| **Input & Hardware** | `type_text`<br>`press_button` | `type_text`<br>`press_button` | Fast keyboard input (ASCII + Unicode), Home/Back/Recents/Lock/Power/Volume/Rotate |
| **Apps & Links** | `app_control` | `app_control` | List, install (`.app`/`.apk`), uninstall, launch, terminate, deep links (`open_url`) |
| **Environment** | `device_settings` | `device_settings` | Dark/light mode, mock GPS, battery, cellular, SMS/call, fingerprint, clipboard, push, snapshots, status bar |
| **Diagnostics** | `read_logs` | `read_logs` | Filtered iOS unified logs & Android Logcat by tag, process, priority, or pattern |
| **Network Traffic** | `read_network` | `read_network` | Start/stop **Direct App CDP** (Metro RN/Expo & Android WebView — 0 Proxy, 0 CA) or **Focus Domains MITM Proxy** (`captureMode: "focus"` allowlist + silent passthrough), inspect headers/bodies & cURL, bypass pinned hosts |
| **Hardware Profiler** | `read_profiler` | `read_profiler` | Live CPU/Memory/FPS/GPU/Thermal/Battery/Disk/Network/RN JS telemetry, anomaly detection, CPU Flame Graph, Memory Heap/Leak Snapshot, and Perfetto / Xcode Instruments `.trace` captures |

---

## Repository Structure

```text
antigravity-mobile-simulators/
├── assets/                          # 2x Retina screenshots for documentation
├── docs/
│   ├── INSTALL.md                   # Detailed installation & troubleshooting guide (EN)
│   ├── INSTALL.vi.md                # Hướng dẫn cài đặt & xử lý lỗi chi tiết (VI)
│   └── AI_INSTALL_PROMPTS.md        # Copy-paste AI agent install & QA prompts (EN + VI)
├── plugins/
│   ├── ios-simulator/               # Standalone iOS Simulator Antigravity plugin
│   │   ├── bin/                     # Portable Node launcher (sim-streamer built locally)
│   │   ├── native/                  # Objective-C VideoToolbox H.264 streamer (sim_streamer.m)
│   │   ├── rules/                   # AGENTS.md behavioral guidance
│   │   ├── scripts/                 # build-native.sh (auto-detects AXe frameworks)
│   │   ├── server/                  # MCP server, AXe/simctl wrappers, WS streamer
│   │   ├── skills/                  # Antigravity skill definition (SKILL.md)
│   │   ├── ui/                      # AGY Minimal WebCodecs single-file bundle + sources
│   │   └── plugin.json              # Antigravity plugin manifest
│   └── android-emulator/            # Standalone Android Emulator Antigravity plugin
│       ├── bin/                     # Portable Node + ANDROID_HOME auto-detect launcher
│       ├── rules/                   # AGENTS.md behavioral guidance
│       ├── server/                  # MCP server, adb/emulator/scrcpy bridge, WS Sync Bus
│       ├── skills/                  # Antigravity skill definition (SKILL.md)
│       ├── ui/                      # AGY Minimal WebCodecs single-file bundle + sources
│       └── plugin.json              # Antigravity plugin manifest
├── scripts/
│   ├── install.sh                   # Unified installer (--all, --ios, --android, --symlink, --install-deps)
│   ├── doctor.sh                    # Environment & installation health checker
│   └── uninstall.sh                 # Clean uninstaller
├── LICENSE                          # MIT License
├── README.md                        # English README
└── README.vi.md                     # Vietnamese README
```

---

## Development & Contributing

Use `--symlink` mode so edits in this repository take effect immediately inside Antigravity without re-copying files:

```bash
./scripts/install.sh --all --symlink -y
```

### Rebuilding Plugin Bundles

```bash
# Rebuild iOS Simulator UI bundle & native VideoToolbox H.264 streamer
cd plugins/ios-simulator
npm run build:ui
npm run build:native

# Rebuild Android Emulator UI bundle
cd ../android-emulator
npm run build:ui
```

Contributions, bug reports, and pull requests are welcome! Before opening a PR, please run `./scripts/doctor.sh` and ensure neither plugin contains hardcoded user paths or machine-specific binaries.

---

## Credits & License

- iOS HID interaction & CoreSimulator frameworks powered by [AXe](https://github.com/cameroncooke/axe) / [idb / FBSimulatorControl](https://github.com/facebook/idb).
- Android hardware H.264 screen streaming powered by [scrcpy](https://github.com/Genymobile/scrcpy).
- Built with the **AGY Minimal** UI design system for [Google Antigravity](https://antigravity.google).
- Released under the **[MIT License](./LICENSE)**.
