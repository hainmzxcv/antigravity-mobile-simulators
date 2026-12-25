#!/usr/bin/env bash
set -euo pipefail

TARGET_DIR="${HOME}/.gemini/config/plugins"
ISSUES=0
WARNINGS=0

if [ -t 1 ]; then
  C_RESET="\033[0m" C_BOLD="\033[1m" C_DIM="\033[2m"
  C_GREEN="\033[32m" C_YELLOW="\033[33m" C_RED="\033[31m" C_CYAN="\033[36m"
else
  C_RESET="" C_BOLD="" C_DIM="" C_GREEN="" C_YELLOW="" C_RED="" C_CYAN=""
fi

ok()   { printf "  ${C_GREEN}✓${C_RESET} %s\n" "$*"; }
warn() { WARNINGS=$((WARNINGS + 1)); printf "  ${C_YELLOW}⚠${C_RESET} %s\n" "$*"; }
bad()  { ISSUES=$((ISSUES + 1)); printf "  ${C_RED}✗${C_RESET} %s\n" "$*"; }

while [ $# -gt 0 ]; do
  case "$1" in
    --target)
      shift
      TARGET_DIR="${1:-$TARGET_DIR}"
      ;;
    -h|--help)
      echo "Usage: ./scripts/doctor.sh [--target <antigravity-plugins-dir>]"
      exit 0
      ;;
  esac
  shift
done

OS_NAME="$(uname -s)"
ARCH="$(uname -m)"

printf "${C_BOLD}Antigravity Mobile Simulators — Environment Doctor${C_RESET}\n"
printf "${C_DIM}OS: %s (%s) · Plugins dir: %s${C_RESET}\n\n" "$OS_NAME" "$ARCH" "$TARGET_DIR"

# 1. Core runtime
printf "${C_BOLD}1. Core Runtime${C_RESET}\n"
if command -v node >/dev/null 2>&1; then
  NODE_VER="$(node -v | sed 's/^v//')"
  NODE_MAJOR="${NODE_VER%%.*}"
  if [ "$NODE_MAJOR" -ge 20 ]; then
    ok "Node.js v${NODE_VER} ($(command -v node))"
  else
    bad "Node.js v${NODE_VER} is too old (Node.js 20+ required)"
  fi
else
  bad "Node.js not found in PATH"
fi

if command -v npm >/dev/null 2>&1; then
  ok "npm $(npm -v)"
else
  bad "npm not found in PATH"
fi

# 2. iOS Simulator environment
printf "\n${C_BOLD}2. iOS Simulator Plugin (macOS)${C_RESET}\n"
if [ "$OS_NAME" != "Darwin" ]; then
  warn "Skipped — iOS Simulator is only available on macOS"
else
  if command -v xcrun >/dev/null 2>&1 && xcrun simctl help >/dev/null 2>&1; then
    XCODE_VER="$(xcodebuild -version 2>/dev/null | sed -n '1p' || true)"
    [ -z "$XCODE_VER" ] && XCODE_VER="Xcode CLI"
    BOOTED_IOS="$(xcrun simctl list devices booted 2>/dev/null | grep -c "(Booted)" || true)"
    ok "xcrun simctl available (${XCODE_VER}, ${BOOTED_IOS} booted)"
  else
    bad "Xcode / xcrun simctl not available (install Xcode from App Store)"
  fi

  if command -v axe >/dev/null 2>&1; then
    ok "AXe CLI found ($(command -v axe))"
  else
    warn "AXe CLI not found — install via: brew install cameroncooke/axe/axe"
  fi

  AXE_FW=""
  if command -v brew >/dev/null 2>&1; then
    BREW_AXE="$(brew --prefix axe 2>/dev/null || true)"
    [ -n "$BREW_AXE" ] && [ -d "${BREW_AXE}/libexec/Frameworks/FBSimulatorControl.framework" ] && AXE_FW="${BREW_AXE}/libexec/Frameworks"
  fi
  if [ -n "$AXE_FW" ]; then
    ok "AXe FBSimulatorControl frameworks found (${AXE_FW})"
  else
    warn "AXe frameworks not found — required to build 60/120fps sim-streamer"
  fi

  IOS_DIR="${TARGET_DIR}/ios-simulator"
  if [ -d "$IOS_DIR" ]; then
    ok "Plugin installed at ${IOS_DIR}"
    [ -d "${IOS_DIR}/node_modules" ] && ok "ios-simulator node_modules installed" || bad "Missing node_modules in ${IOS_DIR}"
    [ -f "${IOS_DIR}/ui/app.html" ] && ok "ios-simulator UI bundle built (ui/app.html)" || bad "Missing ui/app.html (run npm run build:ui)"
    if [ -x "${IOS_DIR}/bin/sim-streamer" ]; then
      ok "Native H.264 streamer compiled ($(file -b "${IOS_DIR}/bin/sim-streamer"))"
    else
      warn "bin/sim-streamer not compiled — run: (cd ${IOS_DIR} && npm run build:native)"
    fi
    if [ -x "${IOS_DIR}/bin/sim-profiler" ]; then
      ok "Native Mach profiler helper compiled ($(file -b "${IOS_DIR}/bin/sim-profiler"))"
    else
      warn "bin/sim-profiler not compiled — run: (cd ${IOS_DIR} && npm run build:native)"
    fi
    if xcrun xctrace version >/dev/null 2>&1; then
      ok "Xcode Instruments CLI ready ($(xcrun xctrace version 2>&1 | head -n 1))"
    else
      warn "xcrun xctrace not available — Xcode Instruments deep tracing disabled"
    fi
  else
    warn "ios-simulator plugin is not installed in ${TARGET_DIR}"
  fi
fi

# 3. Android Emulator environment
printf "\n${C_BOLD}3. Android Emulator Plugin${C_RESET}\n"
ANDROID_SDK="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Library/Android/sdk}}"
[ ! -d "$ANDROID_SDK" ] && [ -d "$HOME/Android/Sdk" ] && ANDROID_SDK="$HOME/Android/Sdk"

ADB_BIN=""
if [ -x "${ANDROID_SDK}/platform-tools/adb" ]; then
  ADB_BIN="${ANDROID_SDK}/platform-tools/adb"
elif command -v adb >/dev/null 2>&1; then
  ADB_BIN="$(command -v adb)"
fi

if [ -n "$ADB_BIN" ]; then
  ADB_COUNT="$("$ADB_BIN" devices 2>/dev/null | grep -cE '[[:space:]]+(device|offline)$' || true)"
  ok "ADB found (${ADB_BIN}, ${ADB_COUNT} connected device(s))"
else
  bad "ADB not found — install Android SDK Platform-Tools and set ANDROID_HOME"
fi

EMU_BIN=""
if [ -x "${ANDROID_SDK}/emulator/emulator" ]; then
  EMU_BIN="${ANDROID_SDK}/emulator/emulator"
elif command -v emulator >/dev/null 2>&1; then
  EMU_BIN="$(command -v emulator)"
fi

if [ -n "$EMU_BIN" ]; then
  AVD_COUNT="$("$EMU_BIN" -list-avds 2>/dev/null | grep -c . || true)"
  ok "Android Emulator binary found (${AVD_COUNT} AVD(s) configured)"
else
  warn "Android Emulator binary not found — physical USB devices still work via ADB"
fi

SCRCPY_SERVER=""
for p in \
  "${SCRCPY_SERVER_PATH:-}" \
  "/opt/homebrew/share/scrcpy/scrcpy-server" \
  "/usr/local/share/scrcpy/scrcpy-server" \
  "/usr/share/scrcpy/scrcpy-server"
do
  if [ -n "$p" ] && [ -f "$p" ]; then
    SCRCPY_SERVER="$p"
    break
  fi
done
if [ -n "$SCRCPY_SERVER" ]; then
  ok "scrcpy-server found (${SCRCPY_SERVER}) — 60/120fps H.264 ready"
else
  warn "scrcpy-server not found — install via: brew install scrcpy (fallback screencap still works)"
fi

AND_DIR="${TARGET_DIR}/android-emulator"
if [ -d "$AND_DIR" ]; then
  ok "Plugin installed at ${AND_DIR}"
  [ -d "${AND_DIR}/node_modules" ] && ok "android-emulator node_modules installed" || bad "Missing node_modules in ${AND_DIR}"
  [ -f "${AND_DIR}/ui/app.html" ] && ok "android-emulator UI bundle built (ui/app.html)" || bad "Missing ui/app.html (run npm run build:ui)"
else
  warn "android-emulator plugin is not installed in ${TARGET_DIR}"
fi

# 4. Orca Desktop integration (optional)
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
printf "\n${C_BOLD}4. Orca Desktop Integration (Optional)${C_RESET}\n"
if command -v orca >/dev/null 2>&1; then
  ORCA_VER="$(orca --version 2>/dev/null | head -n 1 || echo "detected")"
  ok "Orca CLI found (${ORCA_VER})"
  for p in android-emulator ios-simulator; do
    pdir="${REPO_ROOT}/plugins/${p}"
    if [ -f "${pdir}/orca-plugin.json" ]; then
      if [ -f "${pdir}/orca/worker.mjs" ] && orca plugin validate "${pdir}" --json >/dev/null 2>&1; then
        ok "Orca manifest & worker valid for ${p}"
      else
        warn "Orca bundle missing or invalid for ${p} (run: npm run build)"
      fi
    fi
  done
  if orca status --json >/dev/null 2>&1; then
    ok "Orca Desktop daemon reachable"
  else
    printf "  ${C_DIM}• Orca Desktop is not currently running (start Orca to load plugins)${C_RESET}\n"
  fi
else
  printf "  ${C_DIM}• Orca CLI not detected (optional — only needed if using Orca Desktop)${C_RESET}\n"
fi

printf "\n${C_BOLD}Summary:${C_RESET} %d error(s), %d warning(s)\n" "$ISSUES" "$WARNINGS"
if [ "$ISSUES" -gt 0 ]; then
  exit 1
fi
