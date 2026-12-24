# AI Agent Installation & Automation Prompts

[English README](../README.md) · [Tiếng Việt README](../README.vi.md) · [Install Guide (EN)](./INSTALL.md) · [Hướng dẫn cài đặt (VI)](./INSTALL.vi.md)

Copy and paste any prompt below straight into **Google Antigravity** (or Claude Code, Cursor, Gemini CLI) to let your AI agent install, upgrade, diagnose, or operate the **iOS Simulator** and **Android Emulator** plugins autonomously.

---

## 1. One-Shot Full Installation (Both Plugins)

### English Prompt

```text
Install the Antigravity Mobile Simulators plugins (iOS Simulator and Android Emulator) on this machine:
1. Clone https://github.com/hainmzxcv/antigravity-mobile-simulators.git into ~/workspace/antigravity-mobile-simulators (or pull latest if it already exists).
2. Inspect my OS and prerequisites (`node -v`, `xcrun simctl`, `adb`, `emulator`, `axe`, `scrcpy`).
3. On macOS, run `./scripts/install.sh --all --install-deps -y`. On Linux, run `./scripts/install.sh --android -y`.
4. Run `./scripts/doctor.sh` and fix any missing dependencies or build warnings until it exits with 0 errors.
5. Summarize the installed plugins, confirm whether Antigravity needs a reload, and if the MCP tools are active, open the simulator side pane so I can verify it live.
```

### Prompt Tiếng Việt

```text
Hãy giúp tôi cài đặt trọn bộ plugin Antigravity Mobile Simulators (iOS Simulator và Android Emulator) trên máy này:
1. Clone repo https://github.com/hainmzxcv/antigravity-mobile-simulators.git về ~/workspace/antigravity-mobile-simulators (nếu đã có sẵn thì git pull bản mới nhất).
2. Kiểm tra hệ điều hành và các công cụ cần thiết (`node -v`, `xcrun simctl`, `adb`, `emulator`, `axe`, `scrcpy`).
3. Trên macOS, chạy `./scripts/install.sh --all --install-deps -y`. Trên Linux, chạy `./scripts/install.sh --android -y`.
4. Chạy `./scripts/doctor.sh` và tự xử lý các cảnh báo hoặc dependency còn thiếu cho đến khi báo 0 lỗi.
5. Tóm tắt kết quả cài đặt, báo tôi biết có cần khởi động lại Antigravity không, và nếu MCP tools đã sẵn sàng thì mở thử side pane để tôi kiểm tra trực tiếp.
```

---

## 2. Single-Platform Installation

### Install iOS Simulator Only (macOS)

```text
Install only the iOS Simulator plugin from https://github.com/hainmzxcv/antigravity-mobile-simulators.git:
- Clone/update into ~/workspace/antigravity-mobile-simulators
- Run `./scripts/install.sh --ios --install-deps -y`
- Verify `bin/sim-streamer` compiled cleanly for 60/120fps VideoToolbox streaming using `./scripts/doctor.sh`
- Report status and open `open_simulator` if already loaded.
```

### Chỉ cài Android Emulator (macOS / Linux)

```text
Hãy chỉ cài đặt plugin Android Emulator từ https://github.com/hainmzxcv/antigravity-mobile-simulators.git:
- Clone hoặc cập nhật về ~/workspace/antigravity-mobile-simulators
- Chạy `./scripts/install.sh --android --install-deps -y`
- Kiểm tra `adb`, danh sách AVD và `scrcpy` bằng `./scripts/doctor.sh`
- Nếu chưa có AVD nào, hướng dẫn tôi tạo nhanh 1 Pixel AVD trong Android Studio.
```

---

## 3. Contributor / Developer Symlink Mode

```text
Set up https://github.com/hainmzxcv/antigravity-mobile-simulators.git in developer symlink mode:
1. Clone it to ~/workspace/antigravity-mobile-simulators.
2. Run `./scripts/install.sh --all --symlink --install-deps -y` so `~/.gemini/config/plugins/ios-simulator` and `~/.gemini/config/plugins/android-emulator` point directly to my working tree.
3. Verify symlinks and builds with `./scripts/doctor.sh`.
```

---

## 4. Upgrade Existing Plugins (Keeps Custom GPS Presets)

### English

```text
Upgrade my Antigravity Mobile Simulators plugins to the latest commit:
1. Pull latest changes in ~/workspace/antigravity-mobile-simulators (`git pull --ff-only`).
2. Re-run `./scripts/install.sh --all -y` (keeping my saved custom GPS presets in `data/gps-presets.json`).
3. Verify with `./scripts/doctor.sh` and confirm both UI bundles and native binaries are up to date.
```

### Tiếng Việt

```text
Hãy cập nhật bộ plugin Antigravity Mobile Simulators lên phiên bản mới nhất:
1. Vào ~/workspace/antigravity-mobile-simulators và chạy `git pull --ff-only`.
2. Chạy lại `./scripts/install.sh --all -y` (đảm bảo giữ nguyên các tọa độ GPS tùy chỉnh trong `data/gps-presets.json`).
3. Chạy `./scripts/doctor.sh` để xác nhận cả 2 plugin hoạt động ổn định, không có lỗi.
```

---

## 5. Diagnose & Auto-Fix Environment Issues

```text
Run `./scripts/doctor.sh` from ~/workspace/antigravity-mobile-simulators and diagnose any errors or warnings.
- If `sim-streamer` is missing on macOS, verify Homebrew `axe` frameworks and re-run `npm run build:native` inside `~/.gemini/config/plugins/ios-simulator`.
- If `scrcpy` is missing, install it so Android runs at 60/120fps H.264 instead of screencap fallback.
- If `ANDROID_HOME` or `adb` is missing, locate the Android SDK on my machine and explain the exact shell export needed.
Re-run `./scripts/doctor.sh` until all checks are green.
```

---

## 6. Ready-to-Use Mobile QA & Debugging Prompts (After Install)

Once both plugins are active in Antigravity, try these workflows:

### A. Visual UI Inspection → Instant Code Fix

```text
Open the iOS Simulator (or Android Emulator) side pane. I'll click a component with the UI Inspector and attach it to this chat — inspect its layout hierarchy and props, locate the matching screen component in this workspace, and fix the spacing/alignment issue, then verify the updated screen visually with `screenshot`.
```

### B. Cross-Platform Smoke Test (iOS + Android)

```text
Run a smoke test of our login and checkout flow on both iOS Simulator and Android Emulator:
1. Open both side panes (`open_simulator` and `open_emulator`) and verify the latest app build is launched.
2. Navigate through Login → Home → Checkout using `describe_ui`, `tap`, `type_text`, and `swipe`.
3. Capture screenshots at each step and inspect `read_logs` for any runtime exceptions, HTTP 4xx/5xx responses, or dropped frames.
4. Report any visual or behavioral differences between iOS and Android.
```

### C. Edge-Case Sensor & Network Testing (Android Extended Controls + Logcat)

```text
Using the Android Emulator plugin:
1. Mock GPS location to Tokyo (`35.6762, 139.6503`), switch the device to Dark Mode, and drop battery to 10% discharging via `device_settings`.
2. Open our app and test how the map and low-battery banner behave.
3. Read filtered Error/Warning entries via `read_logs` and summarize any crashes or warnings with file/line references from this codebase.
```

### D. Live HTTP/HTTPS API Inspection & Debugging (App CDP & Focus Domains)

```text
Debug why checkout is failing on the iOS Simulator (or Android Emulator):
1. For React Native / Expo / Android WebView apps (Zero Proxy, Zero CA): call `read_network(action="start", source="cdp")` to attach directly to the app's Metro/WebView DevTools target.
   For Native Swift/Kotlin or Flutter apps: call `read_network(action="start", source="proxy", captureMode="focus", focusDomains=["*.myapp.com"], mitm=true)` so ONLY our backend domains are decrypted and every other app passes through untouched.
2. Trigger the checkout flow in the app using `tap`/`type_text`.
3. Filter failed API calls via `read_network(action="list", statusClass="4xx")` (and `"5xx"` / `"ERR"`), then inspect the exact request/response payloads and headers with `read_network(action="detail", id=...)`.
4. Stop capture cleanly with `read_network(action="stop")`, then fix the client payload or backend contract bug in this codebase.
```
