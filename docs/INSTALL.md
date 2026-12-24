# Installation & Troubleshooting Guide

[English](./INSTALL.md) · [Tiếng Việt](./INSTALL.vi.md) · [Back to README](../README.md) · [AI Install Prompts](./AI_INSTALL_PROMPTS.md)

This guide covers prerequisites, automated and manual installation, upgrades, uninstallation, and common troubleshooting for **Antigravity Mobile Simulators** (`ios-simulator` and `android-emulator`).

---

## 1. Prerequisites

### Core Requirements (Both Plugins)

| Dependency | Minimum Version | Check Command |
| :--- | :--- | :--- |
| **Google Antigravity** | Latest | Installed on your machine |
| **Node.js** | `20.0+` | `node -v` |
| **npm** | `9.0+` | `npm -v` |

> **Version Managers Supported**: Both plugin launchers (`bin/ios-simulator-mcp` and `bin/android-emulator-mcp`) automatically discover Node 20+ from `PATH`, `volta`, `mise`, `asdf`, Homebrew (`/opt/homebrew/bin`, `/usr/local/bin`), `nvm`, and `fnm` — even when Antigravity runs with a minimal GUI `PATH`.

### iOS Simulator Plugin (macOS Only)

1. **Xcode & iOS Simulator Runtimes**:
   - Install **Xcode** from the Mac App Store.
   - Install at least one iOS Simulator runtime in **Xcode → Settings → Components / Platforms**.
   - Verify:
     ```bash
     xcrun simctl list devices
     ```
2. **AXe CLI & CoreSimulator Frameworks** (required for native touch, typing, UI inspection, and 60/120fps VideoToolbox `sim-streamer`):
   ```bash
   brew install cameroncooke/axe/axe
   ```

### Android Emulator Plugin (macOS & Linux)

1. **Android SDK (`adb` & `emulator`)**:
   - Install **Android Studio** or the standalone Android SDK Command-Line Tools with **Platform-Tools** and **Android Emulator** components.
   - Create at least one AVD in Android Studio's **Device Manager** (or connect a physical Android device with USB Debugging enabled).
   - Default SDK paths (`~/Library/Android/sdk` on macOS, `~/Android/Sdk` on Linux) are auto-detected; if installed elsewhere, export `ANDROID_HOME`.
   - Verify:
     ```bash
     adb version
     emulator -list-avds
     ```
2. **scrcpy** (recommended for 60/120fps H.264 streaming — without it, the plugin automatically falls back to `adb screencap`):
   - **macOS**:
     ```bash
     brew install scrcpy
     ```
   - **Ubuntu / Debian**:
     ```bash
     sudo apt update && sudo apt install -y scrcpy
     ```

---

## 2. Automated Installation (Recommended)

Clone the repository and run `scripts/install.sh`:

```bash
git clone https://github.com/hainmzxcv/antigravity-mobile-simulators.git
cd antigravity-mobile-simulators
./scripts/install.sh --all --install-deps -y
```

### Installer Flags

| Flag | Description |
| :--- | :--- |
| `--all` | Install both `ios-simulator` and `android-emulator` (default on macOS; on Linux, defaults to `--android`) |
| `--ios` | Install only `ios-simulator` (macOS + Xcode required) |
| `--android` | Install only `android-emulator` (macOS / Linux) |
| `--copy` | Copy standalone plugin directories into `~/.gemini/config/plugins/` (default) |
| `--symlink` | Symlink plugin directories from this git clone (best for plugin developers/contributors) |
| `--install-deps` | Automatically run `brew install` for missing `axe` / `scrcpy` on macOS |
| `--skip-native` | Skip compiling macOS `bin/sim-streamer` (falls back to slower polling stream) |
| `--target <dir>` | Override target Antigravity plugins directory (default: `~/.gemini/config/plugins`) |
| `-y`, `--yes` | Non-interactive mode — ideal for AI agents and scripts |

### What `install.sh` Does Automatically

1. Checks Node.js 20+, Xcode/`simctl`, `axe`, `adb`/`emulator`, and `scrcpy`.
2. Copies (or symlinks) selected plugins into `~/.gemini/config/plugins/<plugin-name>/`.
3. Preserves your saved custom Android GPS presets (`data/gps-presets.json`) during upgrades.
4. Installs npm dependencies (`npm ci --omit=dev`) and builds the AGY Minimal UI bundles (`ui/app.html`).
5. On macOS, compiles `plugins/ios-simulator/native/sim_streamer.m` into `bin/sim-streamer` linked against your local AXe `FBSimulatorControl.framework` for 60/120fps VideoToolbox H.264 streaming.
6. Triggers Antigravity's `RefreshMcpServers` RPC automatically if invoked inside an active Antigravity session.

---

## 3. Verify Installation with `doctor.sh`

Run the built-in environment checker anytime:

```bash
./scripts/doctor.sh
```

A healthy macOS installation outputs `0 error(s), 0 warning(s)`:

```text
Antigravity Mobile Simulators — Environment Doctor
OS: Darwin (arm64) · Plugins dir: /Users/<you>/.gemini/config/plugins

1. Core Runtime
  ✓ Node.js v24.x.x (...)
  ✓ npm 11.x.x

2. iOS Simulator Plugin (macOS)
  ✓ xcrun simctl available (Xcode ..., 0 booted)
  ✓ AXe CLI found (/opt/homebrew/bin/axe)
  ✓ AXe FBSimulatorControl frameworks found (...)
  ✓ Plugin installed at ~/.gemini/config/plugins/ios-simulator
  ✓ ios-simulator node_modules installed
  ✓ ios-simulator UI bundle built (ui/app.html)
  ✓ Native H.264 streamer compiled (Mach-O 64-bit executable arm64)

3. Android Emulator Plugin (macOS / Linux)
  ✓ adb found (...)
  ✓ Android Emulator found (... AVD(s) configured)
  ✓ scrcpy found (... — 60/120fps H.264 enabled)
  ✓ Plugin installed at ~/.gemini/config/plugins/android-emulator
  ✓ android-emulator node_modules installed
  ✓ android-emulator UI bundle built (ui/app.html)

Summary: 0 error(s), 0 warning(s)
```

---

## 4. Activating & Using in Antigravity

1. **Restart Antigravity** (or reload plugins in the Plugins Manager) after first-time installation so Antigravity discovers the new entries in `~/.gemini/config/plugins/`.
2. **Global Sidebar**: Click **iOS Simulator** or **Android Emulator** in Antigravity's left sidebar for a dedicated full-height view.
3. **Conversation Side Pane**: Simply ask Antigravity in any chat:
   - *"Open the iOS Simulator"* → calls `open_simulator`
   - *"Boot Pixel 8 in the Android Emulator side pane"* → calls `open_emulator` / `boot_emulator`

---

## 5. Manual Installation (Without `install.sh`)

If you prefer installing manually:

```bash
mkdir -p ~/.gemini/config/plugins

# --- iOS Simulator (macOS) ---
cp -R plugins/ios-simulator ~/.gemini/config/plugins/ios-simulator
cd ~/.gemini/config/plugins/ios-simulator
npm ci --omit=dev
npm run build:ui
npm run build:native
chmod +x bin/ios-simulator-mcp

# --- Android Emulator (macOS / Linux) ---
cp -R plugins/android-emulator ~/.gemini/config/plugins/android-emulator
cd ~/.gemini/config/plugins/android-emulator
npm ci --omit=dev
npm run build:ui
chmod +x bin/android-emulator-mcp
```

---

## 6. Upgrading & Uninstalling

### Upgrading

```bash
cd antigravity-mobile-simulators
git pull --ff-only
./scripts/install.sh --all -y
```

Your custom Android GPS locations (`~/.gemini/config/plugins/android-emulator/data/gps-presets.json`) are backed up and restored automatically.

### Uninstalling

```bash
./scripts/uninstall.sh --all        # Remove both plugins (interactive confirmation)
./scripts/uninstall.sh --ios -y     # Remove only iOS Simulator
./scripts/uninstall.sh --android -y # Remove only Android Emulator
```

---

## 7. Troubleshooting

### `sim-streamer` fails to compile on macOS
- Make sure Xcode Command Line Tools are installed: `xcode-select --install`
- Make sure AXe was installed via Homebrew: `brew install cameroncooke/axe/axe`
- Re-run manually to see detailed clang output:
  ```bash
  cd ~/.gemini/config/plugins/ios-simulator
  npm run build:native
  ```

### Android Emulator streams at low FPS instead of 60/120 FPS
- Check whether `scrcpy` is installed (`./scripts/doctor.sh`). Without `scrcpy`, the plugin falls back gracefully to `adb screencap`.
- Install `scrcpy` (`brew install scrcpy` on macOS, `sudo apt install scrcpy` on Ubuntu/Debian) and restart the Android Emulator plugin.

### `adb` or `emulator` not found inside Antigravity
- Verify your Android SDK directory exists (`~/Library/Android/sdk` on macOS or `~/Android/Sdk` on Linux).
- If your SDK is in a custom directory, set `export ANDROID_HOME=/path/to/sdk` in your shell profile (`~/.zshrc` or `~/.bashrc`) and restart Antigravity.

### Android AVD takes long to boot or shows black screen on first Embedded Boot
- On first launch after creating an AVD or upgrading system images, click **Cold Boot** once to regenerate a clean Quick Boot snapshot (`default_boot`), then subsequent **Boot Embedded** launches start in seconds.

### Plugin does not appear in Antigravity after installation
- Verify directories exist directly under `~/.gemini/config/plugins/ios-simulator/plugin.json` and `~/.gemini/config/plugins/android-emulator/plugin.json`.
- Quit and reopen Antigravity completely so it rescans `~/.gemini/config/plugins/`.
