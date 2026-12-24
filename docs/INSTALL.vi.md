# Hướng dẫn Cài đặt & Xử lý lỗi

[English](./INSTALL.md) · **Tiếng Việt** · [Quay lại README](../README.vi.md) · [Bộ Prompt cho AI](./AI_INSTALL_PROMPTS.md)

Tài liệu này hướng dẫn chi tiết yêu cầu hệ thống, cài đặt tự động, cài đặt thủ công, nâng cấp, gỡ cài đặt và xử lý các lỗi thường gặp cho **Antigravity Mobile Simulators** (`ios-simulator` và `android-emulator`).

---

## 1. Yêu cầu môi trường

### Yêu cầu chung (Cho cả 2 plugin)

| Thành phần | Phiên bản tối thiểu | Lệnh kiểm tra |
| :--- | :--- | :--- |
| **Google Antigravity** | Bản mới nhất | Đã cài đặt trên máy |
| **Node.js** | `20.0+` | `node -v` |
| **npm** | `9.0+` | `npm -v` |

> **Hỗ trợ tự động nhận diện Node**: Cả 2 file khởi chạy (`bin/ios-simulator-mcp` và `bin/android-emulator-mcp`) tự động tìm Node 20+ từ `PATH`, `volta`, `mise`, `asdf`, Homebrew (`/opt/homebrew/bin`, `/usr/local/bin`), `nvm` và `fnm` — hoạt động ổn định ngay cả khi Antigravity khởi chạy với GUI `PATH` tối giản.

### Plugin iOS Simulator (Chỉ hỗ trợ macOS)

1. **Xcode & iOS Simulator Runtimes**:
   - Cài **Xcode** từ Mac App Store.
   - Tải ít nhất một iOS Simulator runtime trong **Xcode → Settings → Components / Platforms**.
   - Kiểm tra:
     ```bash
     xcrun simctl list devices
     ```
2. **AXe CLI & CoreSimulator Frameworks** (cần thiết để chạm/gõ phím, soi UI và biên dịch `sim-streamer` VideoToolbox 60/120fps):
   ```bash
   brew install cameroncooke/axe/axe
   ```

### Plugin Android Emulator (macOS & Linux)

1. **Android SDK (`adb` & `emulator`)**:
   - Cài **Android Studio** hoặc bộ Android SDK Command-Line Tools gồm **Platform-Tools** và **Android Emulator**.
   - Tạo ít nhất 1 AVD trong **Device Manager** của Android Studio (hoặc cắm thiết bị Android thật đã bật USB Debugging).
   - Thư mục SDK mặc định (`~/Library/Android/sdk` trên macOS, `~/Android/Sdk` trên Linux) được tự động phát hiện; nếu cài ở đường dẫn khác, hãy thiết lập biến môi trường `ANDROID_HOME`.
   - Kiểm tra:
     ```bash
     adb version
     emulator -list-avds
     ```
2. **scrcpy** (khuyên dùng để stream H.264 60/120fps — nếu không cài, plugin sẽ tự động dự phòng bằng `adb screencap`):
   - **macOS**:
     ```bash
     brew install scrcpy
     ```
   - **Ubuntu / Debian**:
     ```bash
     sudo apt update && sudo apt install -y scrcpy
     ```

---

## 2. Cài đặt tự động bằng Script (Khuyên dùng)

Clone repository và chạy `scripts/install.sh`:

```bash
git clone https://github.com/hainmzxcv/antigravity-mobile-simulators.git
cd antigravity-mobile-simulators
./scripts/install.sh --all --install-deps -y
```

### Các tùy chọn của `install.sh`

| Tùy chọn | Mô tả |
| :--- | :--- |
| `--all` | Cài đặt cả `ios-simulator` và `android-emulator` (mặc định trên macOS; trên Linux mặc định `--android`) |
| `--ios` | Chỉ cài đặt `ios-simulator` (yêu cầu macOS + Xcode) |
| `--android` | Chỉ cài đặt `android-emulator` (macOS / Linux) |
| `--copy` | Copy bản độc lập vào `~/.gemini/config/plugins/` (mặc định) |
| `--symlink` | Tạo symlink trỏ thẳng vào repo (phù hợp khi phát triển/chỉnh sửa plugin) |
| `--install-deps` | Tự động chạy `brew install` để cài bổ sung `axe` / `scrcpy` còn thiếu trên macOS |
| `--skip-native` | Bỏ qua bước biên dịch `bin/sim-streamer` trên macOS (dùng chế độ polling chậm hơn) |
| `--target <dir>` | Chỉ định thư mục plugin Antigravity khác (mặc định: `~/.gemini/config/plugins`) |
| `-y`, `--yes` | Chế độ không cần xác nhận thủ công — phù hợp cho AI Agent & script tự động |

### Những gì `install.sh` tự động thực hiện

1. Kiểm tra Node.js 20+, Xcode/`simctl`, `axe`, `adb`/`emulator` và `scrcpy`.
2. Copy (hoặc symlink) các plugin đã chọn vào `~/.gemini/config/plugins/<tên-plugin>/`.
3. Tự động giữ lại danh sách tọa độ GPS tùy chỉnh (`data/gps-presets.json`) của bạn khi cập nhật.
4. Cài đặt dependency (`npm ci --omit=dev`) và build giao diện AGY Minimal (`ui/app.html`).
5. Trên macOS, tự động biên dịch `plugins/ios-simulator/native/sim_streamer.m` thành `bin/sim-streamer` liên kết trực tiếp với `FBSimulatorControl.framework` của AXe để đạt 60/120fps VideoToolbox H.264.
6. Tự động gọi `RefreshMcpServers` nếu script được chạy trong một phiên Antigravity đang hoạt động.

---

## 3. Kiểm tra cài đặt bằng `doctor.sh`

Chạy công cụ kiểm tra sức khỏe môi trường bất cứ lúc nào:

```bash
./scripts/doctor.sh
```

Khi mọi thứ sẵn sàng trên macOS, kết quả sẽ báo `0 error(s), 0 warning(s)`:

```text
Antigravity Mobile Simulators — Environment Doctor
OS: Darwin (arm64) · Plugins dir: /Users/<bạn>/.gemini/config/plugins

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

## 4. Kích hoạt & Sử dụng trong Antigravity

1. **Khởi động lại Antigravity** sau lần cài đầu tiên để Antigravity quét các plugin mới trong `~/.gemini/config/plugins/`.
2. **Global Sidebar**: Nhấn vào biểu tượng **iOS Simulator** hoặc **Android Emulator** ở thanh bên trái để mở toàn màn hình quản lý máy ảo.
3. **Side Pane trong cuộc hội thoại**: Chỉ cần nhắn trực tiếp cho Antigravity:
   - *"Mở iOS Simulator giúp tôi"* → gọi `open_simulator`
   - *"Khởi động Pixel 8 trong Android Emulator side pane"* → gọi `open_emulator` / `boot_emulator`

---

## 5. Cài đặt thủ công (Không dùng `install.sh`)

Nếu bạn muốn tự thực hiện từng bước:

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

## 6. Nâng cấp & Gỡ cài đặt

### Nâng cấp lên bản mới nhất

```bash
cd antigravity-mobile-simulators
git pull --ff-only
./scripts/install.sh --all -y
```

Danh sách GPS tự lưu (`~/.gemini/config/plugins/android-emulator/data/gps-presets.json`) sẽ được sao lưu và khôi phục tự động.

### Gỡ cài đặt

```bash
./scripts/uninstall.sh --all        # Gỡ cả 2 plugin (có bước xác nhận)
./scripts/uninstall.sh --ios -y     # Chỉ gỡ iOS Simulator
./scripts/uninstall.sh --android -y # Chỉ gỡ Android Emulator
```

---

## 7. Xử lý các lỗi thường gặp

### Lỗi biên dịch `sim-streamer` trên macOS
- Đảm bảo đã cài Xcode Command Line Tools: `xcode-select --install`
- Đảm bảo đã cài AXe qua Homebrew: `brew install cameroncooke/axe/axe`
- Chạy biên dịch thủ công để xem chi tiết lỗi clang:
  ```bash
  cd ~/.gemini/config/plugins/ios-simulator
  npm run build:native
  ```

### Android Emulator có FPS thấp thay vì 60/120 FPS
- Kiểm tra xem máy đã có `scrcpy` chưa bằng `./scripts/doctor.sh`. Khi thiếu `scrcpy`, plugin sẽ tự chuyển sang chế độ dự phòng `adb screencap`.
- Cài thêm `scrcpy` (`brew install scrcpy` trên macOS, `sudo apt install scrcpy` trên Ubuntu/Debian) rồi reload lại plugin.

### Không tìm thấy `adb` hoặc `emulator` trong Antigravity
- Kiểm tra thư mục SDK mặc định (`~/Library/Android/sdk` trên macOS hoặc `~/Android/Sdk` trên Linux).
- Nếu Android SDK nằm ở đường dẫn khác, thêm `export ANDROID_HOME=/duong/dan/toi/sdk` vào `~/.zshrc` hoặc `~/.bashrc` rồi mở lại Antigravity.

### AVD khởi động lâu hoặc màn hình đen ở lần Boot Embedded đầu tiên
- Ở lần đầu tiên sau khi tạo AVD mới hoặc nâng cấp system image, hãy nhấn **Cold Boot** một lần để tạo lại snapshot `default_boot` sạch, sau đó các lần **Boot Embedded** tiếp theo sẽ lên màn hình trong vài giây.

### Cài xong nhưng chưa thấy plugin xuất hiện trong Antigravity
- Kiểm tra chắc chắn hai file manifest tồn tại đúng đường dẫn `~/.gemini/config/plugins/ios-simulator/plugin.json` và `~/.gemini/config/plugins/android-emulator/plugin.json`.
- Tắt hoàn toàn và mở lại Antigravity để nạp lại danh sách plugin.
