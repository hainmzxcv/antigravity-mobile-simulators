<div align="center">

# Antigravity Mobile Simulators

**Bộ plugin iOS Simulator & Android Emulator 60/120fps tích hợp trực tiếp vào Google Antigravity và Orca Desktop.**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Platform](https://img.shields.io/badge/Platform-macOS%20%7C%20Linux-1f2328.svg)](#tính-năng-nổi-bật)
[![Hosts](https://img.shields.io/badge/Hosts-Antigravity%20%7C%20Orca-6366f1.svg)](#tích-hợp-trên-orca-desktop)
[![Streaming](https://img.shields.io/badge/Streaming-60%20%2F%20120%20FPS%20H.264-22c55e.svg)](#tính-năng-nổi-bật)
[![MCP Tools](https://img.shields.io/badge/MCP%20Tools-31%20Tools-f59e0b.svg)](#danh-sách-28-mcp-tools)

[English](./README.md) · **Tiếng Việt** · [Hướng dẫn cài đặt](./docs/INSTALL.vi.md) · [Prompt cho AI](./docs/AI_INSTALL_PROMPTS.md)

</div>

<p align="center">
  <img src="./assets/hero-showcase.png" alt="Antigravity Mobile Simulators — iOS Simulator & Android Emulator chạy trực tiếp trong Antigravity" width="100%" />
</p>

---

## Giới thiệu

**Antigravity Mobile Simulators** mang cả **iOS Simulator** và **Android Emulator** vào trực tiếp **Side Pane** và **Global Sidebar** của Google Antigravity — giúp bạn lập trình, kiểm thử và để AI tương tác trực tiếp với ứng dụng mobile trên cùng một cửa sổ mà không cần chuyển qua lại với Simulator.app hay Android Studio.

- **Không cửa sổ nổi (Embedded / Headless)** — Chạy iOS Simulator ngay cả khi tắt `Simulator.app` và khởi động Android AVD ở chế độ nhúng (`-no-window`) ngay trong giao diện Antigravity.
- **Mượt 60/120fps chuẩn native** — Stream phần cứng H.264 bằng VideoToolbox trên iOS (`sim-streamer`) và `scrcpy-server` trên Android, giải mã trực tiếp bằng GPU qua WebCodecs (`VideoDecoder` + `<canvas>`).
- **UI Inspector → Đính kèm thẳng vào Chat** — Di chuột soi từng thành phần giao diện (`AXLabel`/`AXUniqueId` trên iOS, `resource-id`/`content-desc` trên Android) và gửi ảnh cắt kèm metadata component vào khung chat để AI sửa code chính xác.
- **Network Inspector chuyên debug app (Không cần tool ngoài)** — Hỗ trợ 2 chế độ tách biệt cho app của bạn: **(1) Direct App CDP** cho React Native / Expo (Metro Fusebox/Hermes) & Android WebView (**0 Proxy, 0 Root CA, không cần sửa `network_security_config.xml`**); và **(2) MITM Proxy với Focus Domains** (`*.myapp.com`) + tự bỏ qua âm thầm mọi app khác (Facebook, Zalo, ngân hàng, hệ thống) mà không làm lỗi app nào. Trang bị **bộ lọc chuẩn Chrome DevTools** (11 nhóm Resource Type chọn nhiều bằng `⌘/Ctrl+Click`, cú pháp `status:`/`domain:`/`larger-than:`/`slower-than:`/`is:`, Regex & Invert, dropdown Method/Status/Sort), **tô màu JSON trực quan** (`Pretty | Tree | Raw`), **xem trước trực tiếp ảnh PNG/JPEG/WebP/SVG/Audio/Video** (nền Caro/Tối/Sáng, zoom, tải về), WebSocket, `+ Focus`, `Bypass Host`, xuất `cURL` và **Attach vào Chat**.
- **Bảng DevTools neo liền mạch (`Side ↔ Bottom`)** — Toàn bộ Logs, Network Inspector, Apps và Extended Controls được gom vào một khu vực chia màn hình liền mạch (không che khuất điện thoại), có thanh kéo giãn, nút đổi nhanh **Chia ngang ↔ Chia dọc**, tự thu gọn Action Rail và tự động dời xuống dưới khi khung hẹp (`< 740px`).
- **Đồng bộ đa cửa sổ theo thời gian thực** — Mở đồng thời ở Global Sidebar và Side Pane trong cuộc hội thoại, tự động đồng bộ trạng thái boot, tắt máy, đổi thiết bị và cài đặt ngay lập tức.
- **28 MCP Tools cho AI tự động hóa** — Kèm sẵn `SKILL.md` và `AGENTS.md` để AI Agent trong Antigravity tự chụp màn hình, đọc cây giao diện, bấm, cuộn, nhập liệu, giả lập GPS/Pin/Mạng, bắt request API và đọc Logcat/iOS Logs.

---

## Tính năng nổi bật

| Tính năng | iOS Simulator (`plugins/ios-simulator`) | Android Emulator (`plugins/android-emulator`) |
| :--- | :--- | :--- |
| **Hệ điều hành** | macOS (Apple Silicon & Intel, yêu cầu Xcode) | macOS & Linux (Android SDK + Emulator hoặc máy thật USB) |
| **Stream màn hình** | **60 / 120 FPS H.264** qua native VideoToolbox `sim-streamer` (`FBSimulatorControl`) + tự fallback | **60 / 120 FPS H.264** qua `scrcpy-server` + WebCodecs GPU canvas + tự fallback `adb screencap` |
| **Thao tác chuột & phím** | Chạm, nhấn giữ, kéo vuốt, cuộn chuột/trackpad, zoom 2 ngón (`⌥`+kéo), gõ phím trực tiếp + hỗ trợ tiếng Việt/Unicode | Chạm, nhấn giữ, kéo vuốt, cuộn chuột, zoom đa điểm (`⌥`+kéo / trackpad), gõ phím + hỗ trợ tiếng Việt/Unicode |
| **Phím cứng & Thiết bị** | Home, Khóa/Mở, Xoay màn hình, Dark/Light Mode, Tăng/Giảm âm lượng, Rung/Im lặng, Status Bar `9:41` | Nguồn, Tăng/Giảm/Tắt âm lượng, Xoay trái/phải, Back/Home/Recents, Thông báo, Dark Mode, Chụp ảnh, Quay video |
| **Bảng DevTools (`Side ↔ Bottom`)** | Thanh tab chung (**Logs · Network · Apps**) chia màn hình kéo giãn được, 1-click đổi ngang/dọc, tự thu gọn rail & tự dời xuống dưới khi khung hẹp | Thanh tab chung (**Logcat · Network · Apps · Controls**) chia màn hình kéo giãn được, 1-click đổi ngang/dọc, tự thu gọn rail & tự dời xuống dưới khi khung hẹp |
| **Thanh công cụ kéo giãn** | Thu gọn icon ↔ Kéo mở rộng hiện đầy đủ nhãn & phím tắt (AGY Minimal UI) | Thu gọn icon ↔ Kéo mở rộng hiện đầy đủ nhãn (chuẩn Android Studio Running Devices) |
| **UI Inspector → Chat** | Soi cây Accessibility trực tiếp trên màn hình + **Attach to Chat** | Soi Android View Hierarchy trực tiếp trên màn hình + **Attach to Chat** |
| **Extended Controls** | Trình quản lý Apps & Deep Links, giả lập GPS, quyền riêng tư, clipboard, gửi Push APNs | Đầy đủ **Extended Controls**: **GPS (Quick + Custom Presets)**, Pin, Mạng di động, Cuộc gọi/SMS, Vân tay, Snapshots, Dev Toggles |
| **Log & Chẩn đoán** | Trình xem **iOS Logs trực quan** (lọc theo app/process, khung `15s`–`5m`, lọc cấp độ chính xác/tối thiểu, `Live`, ẩn daemon hệ thống, `Clear`, Attach vào Chat) + `read_logs` | Trình xem **Logcat trực quan** (lọc theo app & `Foreground app`, lọc cấp độ chính xác/tối thiểu, `Live`, lọc nhiễu HAL/máy thật, tìm kiếm, Attach vào Chat) + `read_logs` |
| **Bắt Network (App CDP + Focus Proxy)** | **Direct App CDP** (Metro RN/Expo — **0 Proxy, 0 CA**) + **MITM Proxy Focus Domains** (`*.myapp.com`, bỏ qua âm thầm app khác), 1-click tin cậy CA qua `simctl keychain`, tự khôi phục proxy macOS an toàn, JSON, `cURL`, `+ Focus`, `Bypass`, Attach Chat + `read_network` | **Direct App CDP** (Metro RN/Expo & Android WebView — **0 Proxy, 0 CA, không sửa manifest**) + **MITM Proxy Focus Domains** (`*.myapp.com`, bỏ qua âm thầm app khác) qua `adb reverse` + tự dọn `http_proxy`, 1-click đẩy CA, JSON, `cURL`, `+ Focus`, `Bypass`, Attach Chat + `read_network` |
| **Chế độ khởi động** | Chạy ngầm không cần mở cửa sổ `Simulator.app` | **Boot Embedded** (`-no-window`), Cold Boot, Windowed Boot, Wipe Data, Stop AVD |
| **Đồng bộ giao diện** | Tự động đồng bộ giữa Side Pane & Global Sidebar | WebSocket Event Sync Bus đồng bộ tức thời giữa mọi phiên đang mở |

---

## Hình ảnh thực tế

### Giao diện iOS Simulator & Android Emulator (AGY Minimal UI)

<table>
  <tr>
    <td width="50%">
      <img src="./assets/ios-simulator-preview.png" alt="Plugin iOS Simulator với thanh công cụ kéo mở rộng chuẩn AGY Minimal" />
      <p align="center"><sub><b>iOS Simulator</b> — Khung viền bo tròn Dynamic Island, stream H.264 60/120fps, thanh công cụ mở rộng đầy đủ nút âm lượng & phím cứng.</sub></p>
    </td>
    <td width="50%">
      <img src="./assets/android-emulator-preview.png" alt="Plugin Android Emulator với thanh công cụ kéo mở rộng chuẩn AGY Minimal" />
      <p align="center"><sub><b>Android Emulator</b> — Khung Pixel nhúng trực tiếp, stream scrcpy H.264 60/120fps, đầy đủ tính năng như Android Studio.</sub></p>
    </td>
  </tr>
</table>

### Trình xem Log trực tiếp (iOS & Android) & Extended Controls

<table>
  <tr>
    <td width="50%">
      <img src="./assets/ios-logs.png" alt="Trình xem iOS Simulator Logs với bộ lọc app và cấp độ trực quan" />
      <p align="center"><sub><b>iOS Simulator Logs</b> — Lọc theo App/Process, chọn khung thời gian, lọc chính xác &amp; tối thiểu (E/Df/I/D), ẩn daemon hệ thống, tự làm mới Live &amp; đính kèm Chat.</sub></p>
    </td>
    <td width="50%">
      <img src="./assets/android-logcat.png" alt="Trình xem Android Logcat với bộ lọc App và lọc cấp độ chính xác" />
      <p align="center"><sub><b>Android Logcat</b> — Lọc PID theo App &amp; Foreground app, lọc cấp độ chính xác/tối thiểu (E/W/I/D/V), chế độ Clean ẩn log rác thiết bị &amp; đính kèm Chat.</sub></p>
    </td>
  </tr>
</table>

### Network Inspector chuyên debug App (Direct App CDP & Focus Proxy) & Extended Controls

<table>
  <tr>
    <td width="50%">
      <img src="./assets/network-inspector.png" alt="Network Inspector chuyên debug app hỗ trợ Focus Domains, Direct App CDP và xem JSON" />
      <p align="center"><sub><b>Network Inspector (Android &amp; iOS)</b> — <b>App CDP</b> &amp; <b>Proxy Focus Domains</b>, bộ lọc Resource Type &amp; query token chuẩn Chrome DevTools, tô màu JSON <b>Pretty / Tree / Raw</b>, xem trước trực tiếp <b>Ảnh / SVG / Media</b>, <code>Copy cURL</code> &amp; đính kèm Chat.</sub></p>
    </td>
    <td width="50%">
      <img src="./assets/android-extended-controls.png" alt="Extended Controls trên Android Emulator — GPS Quick Presets và Custom Locations" />
      <p align="center"><sub><b>Android Extended Controls</b> — Giả lập GPS (Quick Presets &amp; Custom Presets lưu riêng), Pin, Mạng, Cuộc gọi/SMS, Vân tay, Snapshots &amp; Dev Toggles.</sub></p>
    </td>
  </tr>
</table>

---

## Cài đặt nhanh trong 30 giây

### Yêu cầu môi trường

- **Node.js 20+** và **npm**
- Đã cài đặt **Google Antigravity**
- **Cho iOS Simulator (macOS)**: Xcode + iOS Simulator runtime (`xcrun simctl`) và [AXe](https://github.com/cameroncooke/axe) (`brew install cameroncooke/axe/axe`)
- **Cho Android Emulator (macOS / Linux)**: Android SDK (`adb`, `emulator`) + ít nhất 1 AVD (hoặc điện thoại cắm cáp USB), và [scrcpy](https://github.com/Genymobile/scrcpy) (`brew install scrcpy` hoặc `sudo apt install scrcpy`)

### Cách 1 — Cài đặt tự động bằng Script (Khuyên dùng)

```bash
git clone https://github.com/hainmzxcv/antigravity-mobile-simulators.git
cd antigravity-mobile-simulators

# Cài cả 2 plugin + tự cài dependency qua Homebrew (axe, scrcpy) + build UI & native streamer
./scripts/install.sh --all --install-deps -y

# Kiểm tra sức khỏe môi trường & xác nhận cài đặt thành công
./scripts/doctor.sh
```

Chỉ muốn cài riêng từng nền tảng?

```bash
./scripts/install.sh --ios --install-deps -y      # Chỉ cài iOS Simulator (macOS)
./scripts/install.sh --android --install-deps -y  # Chỉ cài Android Emulator (macOS / Linux)
```

Sau khi script hoàn tất, khởi động lại **Antigravity** (nếu cần) — **iOS Simulator** và **Android Emulator** sẽ tự động xuất hiện ở thanh Sidebar bên trái.

### Cách 2 — Giao cho AI Agent tự cài đặt (1 Prompt)

Sao chép và dán đoạn prompt sau trực tiếp vào **Antigravity**:

```text
Hãy clone repo https://github.com/hainmzxcv/antigravity-mobile-simulators.git về ~/workspace/antigravity-mobile-simulators, chạy `./scripts/install.sh --all --install-deps -y` (hoặc `--android` nếu không phải macOS), chạy `./scripts/doctor.sh` để kiểm tra và xử lý mọi cảnh báo, sau đó mở thử Side Pane của simulator cho tôi kiểm tra.
```

> Xem thêm bộ prompt đầy đủ (cài riêng từng nền tảng, cập nhật, tự chẩn đoán lỗi, và các prompt kiểm thử mobile với AI) tại **[docs/AI_INSTALL_PROMPTS.md](./docs/AI_INSTALL_PROMPTS.md)**.
> Xem hướng dẫn cài đặt thủ công, nâng cấp, gỡ cài đặt và xử lý lỗi chi tiết tại **[docs/INSTALL.vi.md](./docs/INSTALL.vi.md)**.

---

## Tích hợp trên Orca Desktop

Cả hai plugin đều đi kèm **Orca Plugin Manifest v2** chính thức (`orca-plugin.json`, `execution: "trusted-worker"`, `engines.orca: ">=1.4.291"`) và worker đóng gói sẵn không cần `node_modules` (`orca/worker.mjs`) — tái sử dụng toàn bộ giao diện AGY Minimal, stream H.264, Hardware Monitor, Perfetto Automation và Network Inspector mà không nhân bản mã nguồn.

### Tính năng khi chạy trong Orca

- **Sidebar Panel giữ trạng thái (`whenHidden: "keep"`)** — Icon riêng cho Android & iOS trên thanh sidebar phải, tự động đồng bộ theme Dark/Light theo `--orca-*`, stream video H.264 60fps theo batch và gộp thao tác chạm/phím hoàn toàn qua IPC chuẩn của Orca (tuân thủ 100% cơ chế chặn mạng cô lập của Orca isolated frame).
- **Thanh trạng thái (Status Bar) & Command Palette** — Hiển thị thiết bị đang chạy ngay trên thanh status bar của Orca cùng các lệnh nhanh: làm mới trạng thái, chụp ảnh màn hình, và chạy benchmark Cold Startup Perfetto.
- **1-Click Attach thẳng vào Agent Terminal đang mở** — Khi bấm **Attach** trên UI Inspector, Network, Log hay Profiler, plugin tự lưu ảnh cắt vào `~/.orca-mobile-simulators/<plugin>/attachments/`, copy vào clipboard và điền sẵn vào terminal của AI agent đang chạy trong Orca (Claude Code, Codex, Gemini, Cursor) với `enter: false` (không tự gửi).
- **Tích hợp sẵn MCP Server nội bộ (`From plugins`)** — Mỗi worker mở sẵn Streamable HTTP MCP server chỉ lắng nghe `127.0.0.1` (`http://127.0.0.1:47921/mcp` cho Android, `http://127.0.0.1:47922/mcp` cho iOS), dùng chung trạng thái trực tiếp với panel. Bật trong **Orca → Settings → MCP servers → From plugins**.
- **Orca Settings & Thông báo Desktop** — Tuỳ chỉnh thư mục lưu ảnh/video, bật/tắt tự điền terminal và bật/tắt MCP server ngay trong phần Cài đặt của Orca; nhận thông báo desktop khi Perfetto Automation hoặc Flight Recorder hoàn tất.

### Cài đặt vào Orca

```bash
# Cách 1: Cài trực tiếp từ GitHub qua Orca CLI
orca plugin install https://github.com/hainmzxcv/antigravity-mobile-simulators/tree/main/plugins/android-emulator
orca plugin install https://github.com/hainmzxcv/antigravity-mobile-simulators/tree/main/plugins/ios-simulator

# Cách 2: Cài từ thư mục clone (tự build UI + Orca worker + kiểm tra manifest)
./scripts/install.sh --all --orca

# Cách 3: Cài đồng thời cho cả Antigravity và Orca
./scripts/install.sh --all --host all --install-deps -y

# Cách 4: Chế độ dev live-reload trong Orca
orca plugin dev load ./plugins/android-emulator
orca plugin dev load ./plugins/ios-simulator
```

> Orca sẽ hiển thị đầy đủ danh sách quyền (`workspace:read`, `agent:read`, `terminal:send`, `notifications:show`, `storage:own`, `settings:own`) để bạn xác nhận trước khi kích hoạt.
> Mọi dữ liệu runtime và binary native iOS tự biên dịch đều được lưu bên ngoài thư mục plugin tại `~/.orca-mobile-simulators/` để đảm bảo toàn vẹn chữ ký nội dung của Orca.

---

## Kiến trúc hệ thống

Mỗi plugin hoạt động độc lập theo chuẩn **Antigravity MCP Plugin** (`plugin.json`, `mcp_config.json`, `skills/`, `rules/AGENTS.md`), kết hợp MCP Server qua `stdio` và kênh stream nhị phân H.264 nội bộ qua `127.0.0.1` cho độ trễ tối thiểu:

```mermaid
flowchart LR
    subgraph AGY["Google Antigravity"]
        Agent["AI Agent\n(28 MCP Tools + Skills + Rules)"]
        Pane["Side Pane & Global Sidebar\n(AGY Minimal · WebCodecs Canvas)"]
    end

    subgraph IOS["Plugin ios-simulator (macOS)"]
        IosMcp["MCP Server + MITM Proxy\n(Node.js · stdio · 127.0.0.1)"]
        SimStream["sim-streamer\n(ObjC · VideoToolbox H.264)"]
        SimCtl["AXe CLI + xcrun simctl\n(HID Touch · Accessibility · Keychain)"]
    end

    subgraph AND["Plugin android-emulator (macOS / Linux)"]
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

## Danh sách 28 MCP Tools

Cả hai plugin cung cấp bộ **14 MCP Tools mỗi nền tảng (tổng 28 tools)** có cấu trúc đối xứng giúp AI Agent dễ dàng thao tác đa nền tảng:

| Nhóm công cụ | iOS Simulator (`ios-simulator_sim`) | Android Emulator (`android-emulator_emu`) | Chức năng chính |
| :--- | :--- | :--- | :--- |
| **Giao diện trực tiếp** | `open_simulator` | `open_emulator` | Mở màn hình tương tác trực tiếp ở Side Pane / Sidebar |
| **Vòng đời máy ảo** | `list_simulators`<br>`boot_simulator`<br>`shutdown_simulator` | `list_emulators`<br>`boot_emulator`<br>`shutdown_emulator` | Liệt kê máy ảo/AVD, khởi động nhúng/headless, cold boot, wipe data, tắt máy |
| **Hình ảnh & Soi UI** | `screenshot`<br>`describe_ui` | `screenshot`<br>`describe_ui` | Chụp ảnh màn hình PNG; trích xuất cây Accessibility / Android View XML |
| **Chạm & Cử chỉ** | `tap`<br>`swipe` | `tap`<br>`swipe` | Chạm theo tọa độ hoặc theo `label`/`id`/`text`; vuốt, cuộn đến phần tử đích |
| **Nhập liệu & Phím cứng** | `type_text`<br>`press_button` | `type_text`<br>`press_button` | Gõ văn bản nhanh (ASCII & tiếng Việt), Home/Back/Recents/Lock/Power/Âm lượng/Xoay |
| **Quản lý Ứng dụng** | `app_control` | `app_control` | Liệt kê, cài đặt (`.app`/`.apk`), gỡ cài đặt, mở/tắt app, mở deep link (`open_url`) |
| **Cài đặt & Giả lập** | `device_settings` | `device_settings` | Dark/Light mode, GPS giả lập, pin, mạng, SMS/cuộc gọi, vân tay, clipboard, push, snapshots |
| **Nhật ký hệ thống** | `read_logs` | `read_logs` | Đọc unified logs (iOS) và Logcat (Android) có lọc theo tag, process hoặc mức độ |
| **Bắt Network API** | `read_network` | `read_network` | Bật/tắt **Direct App CDP** (Metro RN/Expo & Android WebView — 0 Proxy, 0 CA) hoặc **Focus Domains MITM Proxy** (chỉ giải mã domain app mình), đọc headers/body & cURL, bypass SSL Pinning |

---

## Cấu trúc thư mục

```text
antigravity-mobile-simulators/
├── assets/                          # Ảnh chụp giao diện 2x Retina
├── docs/
│   ├── INSTALL.md                   # Hướng dẫn cài đặt & xử lý lỗi (Tiếng Anh)
│   ├── INSTALL.vi.md                # Hướng dẫn cài đặt & xử lý lỗi (Tiếng Việt)
│   └── AI_INSTALL_PROMPTS.md        # Bộ prompt mẫu cho AI cài đặt & test (Anh + Việt)
├── plugins/
│   ├── ios-simulator/               # Plugin iOS Simulator độc lập
│   │   ├── bin/                     # Wrapper tự tìm Node 20+ (sim-streamer được build tại máy)
│   │   ├── native/                  # Mã nguồn Objective-C VideoToolbox H.264 (sim_streamer.m)
│   │   ├── rules/                   # Quy tắc hướng dẫn agent (AGENTS.md)
│   │   ├── scripts/                 # build-native.sh tự tìm framework của AXe
│   │   ├── server/                  # MCP server, wrapper AXe/simctl, WS streamer
│   │   ├── skills/                  # Định nghĩa Antigravity Skill (SKILL.md)
│   │   ├── ui/                      # Giao diện AGY Minimal (WebCodecs)
│   │   └── plugin.json              # Manifest chuẩn Antigravity
│   └── android-emulator/            # Plugin Android Emulator độc lập
│       ├── bin/                     # Wrapper tự tìm Node 20+ & ANDROID_HOME
│       ├── rules/                   # Quy tắc hướng dẫn agent (AGENTS.md)
│       ├── server/                  # MCP server, adb/emulator/scrcpy bridge, WS Sync Bus
│       ├── skills/                  # Định nghĩa Antigravity Skill (SKILL.md)
│       ├── ui/                      # Giao diện AGY Minimal (WebCodecs)
│       └── plugin.json              # Manifest chuẩn Antigravity
├── scripts/
│   ├── install.sh                   # Script cài đặt (--all, --ios, --android, --symlink, --install-deps)
│   ├── doctor.sh                    # Script kiểm tra môi trường & chẩn đoán lỗi
│   └── uninstall.sh                 # Script gỡ cài đặt gọn gàng
├── LICENSE                          # Giấy phép MIT
├── README.md                        # Tài liệu tiếng Anh
└── README.vi.md                     # Tài liệu tiếng Việt
```

---

## Phát triển & Đóng góp

Sử dụng chế độ `--symlink` khi phát triển để mọi chỉnh sửa trong repo phản ánh ngay vào Antigravity mà không cần copy lại:

```bash
./scripts/install.sh --all --symlink -y
```

### Build lại giao diện & native streamer

```bash
# Build lại UI & native VideoToolbox streamer cho iOS Simulator
cd plugins/ios-simulator
npm run build:ui
npm run build:native

# Build lại UI cho Android Emulator
cd ../android-emulator
npm run build:ui
```

Mọi đóng góp, báo lỗi (Issue) và Pull Request đều luôn được chào đón!

---

## Ghi nhận & Giấy phép

- Tương tác HID & CoreSimulator trên iOS sử dụng [AXe](https://github.com/cameroncooke/axe) / [idb / FBSimulatorControl](https://github.com/facebook/idb).
- Stream H.264 phần cứng trên Android sử dụng [scrcpy](https://github.com/Genymobile/scrcpy).
- Giao diện thiết kế theo ngôn ngữ **AGY Minimal** dành cho [Google Antigravity](https://antigravity.google).
- Phát hành theo giấy phép **[MIT License](./LICENSE)**.
