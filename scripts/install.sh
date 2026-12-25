#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

TARGET_DIR="${HOME}/.gemini/config/plugins"
HOST="antigravity" # antigravity | orca | all
MODE="copy" # copy | symlink
INSTALL_IOS=false
INSTALL_ANDROID=false
SELECTION_EXPLICIT=false
INSTALL_DEPS=false
SKIP_NATIVE=false
AUTO_YES=false

# Colors (disabled when piped/non-tty)
if [ -t 1 ]; then
  C_RESET="\033[0m"
  C_BOLD="\033[1m"
  C_DIM="\033[2m"
  C_GREEN="\033[32m"
  C_YELLOW="\033[33m"
  C_RED="\033[31m"
  C_CYAN="\033[36m"
else
  C_RESET="" C_BOLD="" C_DIM="" C_GREEN="" C_YELLOW="" C_RED="" C_CYAN=""
fi

info()    { printf "${C_CYAN}▸${C_RESET} %s\n" "$*"; }
success() { printf "${C_GREEN}✓${C_RESET} %s\n" "$*"; }
warn()    { printf "${C_YELLOW}⚠${C_RESET} %s\n" "$*"; }
fail()    { printf "${C_RED}✗${C_RESET} %s\n" "$*" >&2; exit 1; }

usage() {
  cat <<EOF
Antigravity Mobile Simulators — Installer

Usage:
  ./scripts/install.sh [OPTIONS]

Plugin selection:
  --all            Install both iOS Simulator & Android Emulator (default on macOS)
  --ios            Install only the iOS Simulator plugin (macOS + Xcode required)
  --android        Install only the Android Emulator plugin (macOS / Linux)

Host selection:
  --host <target>  Target host: antigravity (default), orca, or all
  --orca           Shorthand for --host orca (install into Orca Desktop)

Install options:
  --copy           Copy standalone plugin bundles into Antigravity (default)
  --symlink        Symlink plugins from this repo (recommended for contributors)
  --install-deps   Auto-install missing Homebrew dependencies (axe, scrcpy)
  --skip-native    Skip compiling macOS sim-streamer native H.264 helper
  --target <dir>   Override Antigravity plugins directory (default: ~/.gemini/config/plugins)
  -y, --yes        Non-interactive mode (recommended for AI agents & CI)
  -h, --help       Show this help message

Examples:
  ./scripts/install.sh --all --install-deps -y
  ./scripts/install.sh --all --orca
  ./scripts/install.sh --all --host all --install-deps -y
  ./scripts/install.sh --android -y
  ./scripts/install.sh --all --symlink
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --all)
      INSTALL_IOS=true
      INSTALL_ANDROID=true
      SELECTION_EXPLICIT=true
      ;;
    --ios)
      INSTALL_IOS=true
      SELECTION_EXPLICIT=true
      ;;
    --android)
      INSTALL_ANDROID=true
      SELECTION_EXPLICIT=true
      ;;
    --orca)
      HOST="orca"
      ;;
    --host)
      shift
      [ $# -gt 0 ] || fail "Missing host after --host (expected: antigravity, orca, or all)"
      case "$1" in
        antigravity|orca|all) HOST="$1" ;;
        *) fail "Invalid --host value '$1' (expected: antigravity, orca, or all)" ;;
      esac
      ;;
    --symlink)
      MODE="symlink"
      ;;
    --copy)
      MODE="copy"
      ;;
    --install-deps)
      INSTALL_DEPS=true
      ;;
    --skip-native)
      SKIP_NATIVE=true
      ;;
    --target)
      shift
      [ $# -gt 0 ] || fail "Missing path after --target"
      TARGET_DIR="$1"
      ;;
    -y|--yes)
      AUTO_YES=true
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      fail "Unknown option: $1 (run with --help for usage)"
      ;;
  esac
  shift
done

OS_NAME="$(uname -s)"
if [ "$SELECTION_EXPLICIT" = false ]; then
  if [ "$OS_NAME" = "Darwin" ]; then
    INSTALL_IOS=true
    INSTALL_ANDROID=true
  else
    INSTALL_IOS=false
    INSTALL_ANDROID=true
  fi
fi

if [ "$INSTALL_IOS" = true ] && [ "$OS_NAME" != "Darwin" ]; then
  warn "iOS Simulator plugin requires macOS with Xcode. Skipping iOS Simulator on ${OS_NAME}."
  INSTALL_IOS=false
fi

if [ "$INSTALL_IOS" = false ] && [ "$INSTALL_ANDROID" = false ]; then
  fail "No plugins selected for this platform."
fi

# Check Node.js >= 20
check_node() {
  if ! command -v node >/dev/null 2>&1; then
    fail "Node.js 20+ is required but 'node' was not found in PATH."
  fi
  local ver major
  ver="$(node -v | sed 's/^v//')"
  major="${ver%%.*}"
  if [ "$major" -lt 20 ]; then
    fail "Node.js 20+ is required (found v${ver}). Please upgrade Node.js."
  fi
  success "Node.js v${ver} detected"
}

install_npm_and_ui() {
  local dir="$1"
  info "Installing Node dependencies in ${dir}..."
  if [ -f "${dir}/package-lock.json" ]; then
    (cd "$dir" && npm ci --no-audit --no-fund >/dev/null 2>&1 || npm install --no-audit --no-fund >/dev/null)
  else
    (cd "$dir" && npm install --no-audit --no-fund >/dev/null)
  fi
  info "Building single-file MCP App UI in ${dir}..."
  (cd "$dir" && npm run build:ui >/dev/null)
  success "Dependencies & UI bundle ready"
}

refresh_mcp_server() {
  local server_name="$1"
  if [ -n "${ANTIGRAVITY_CSRF_TOKEN:-}" ]; then
    local addr="${ANTIGRAVITY_LS_ADDRESS:-localhost:5387}"
    if curl -sf -H "Content-Type: application/json" \
      -H "x-codeium-csrf-token: ${ANTIGRAVITY_CSRF_TOKEN}" \
      -d "{\"serverName\": \"${server_name}\"}" \
      "http://${addr}/exa.language_server_pb.LanguageServerService/RefreshMcpServers" >/dev/null 2>&1; then
      success "Hot-reloaded MCP server '${server_name}' in Antigravity"
    fi
  fi
}

install_ios_plugin() {
  printf "\n${C_BOLD}━━━ Installing iOS Simulator Plugin ━━━${C_RESET}\n"

  if ! command -v xcrun >/dev/null 2>&1 || ! xcrun simctl help >/dev/null 2>&1; then
    warn "Xcode Command Line Tools / simctl not detected. Install Xcode from the App Store to boot iOS Simulators."
  else
    success "Xcode simctl detected"
  fi

  if ! command -v axe >/dev/null 2>&1; then
    if [ "$INSTALL_DEPS" = true ] && command -v brew >/dev/null 2>&1; then
      info "Installing AXe via Homebrew (cameroncooke/axe/axe)..."
      brew install cameroncooke/axe/axe
      success "Installed AXe"
    else
      warn "AXe CLI not found. For 60/120fps streaming & touch automation, run:"
      printf "  ${C_DIM}brew install cameroncooke/axe/axe${C_RESET}\n"
    fi
  else
    success "AXe detected ($(command -v axe))"
  fi

  local src="${REPO_ROOT}/plugins/ios-simulator"
  local dst="${TARGET_DIR}/ios-simulator"
  mkdir -p "$TARGET_DIR"

  if [ "$MODE" = "symlink" ]; then
    if [ -L "$dst" ] || [ -e "$dst" ]; then
      rm -rf "$dst"
    fi
    ln -s "$src" "$dst"
    success "Symlinked ${dst} → ${src}"
  else
    mkdir -p "$dst"
    rsync -a --delete \
      --exclude='node_modules' \
      --exclude='data' \
      --exclude='.orca' \
      --exclude='bin/sim-streamer' \
      --exclude='bin/sim-profiler' \
      --exclude='.DS_Store' \
      "${src}/" "${dst}/"
    success "Copied bundle to ${dst} (preserved custom data/)"
  fi

  chmod +x "${dst}/bin/ios-simulator-mcp" "${dst}/scripts/build-native.sh"
  install_npm_and_ui "$dst"

  if [ "$SKIP_NATIVE" = false ]; then
    if bash "${dst}/scripts/build-native.sh"; then
      success "Compiled native 60/120fps VideoToolbox helper (bin/sim-streamer)"
    else
      warn "Could not compile bin/sim-streamer (install AXe via 'brew install cameroncooke/axe/axe', then re-run 'npm run build:native')."
      warn "Plugin will still work using fallback streaming until compiled."
    fi
  fi

  refresh_mcp_server "ios-simulator_sim"
}

install_android_plugin() {
  printf "\n${C_BOLD}━━━ Installing Android Emulator Plugin ━━━${C_RESET}\n"

  local sdk="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Library/Android/sdk}}"
  if [ ! -d "$sdk" ] && [ -d "$HOME/Android/Sdk" ]; then
    sdk="$HOME/Android/Sdk"
  fi
  if [ -x "${sdk}/platform-tools/adb" ] || command -v adb >/dev/null 2>&1; then
    success "Android ADB detected"
  else
    warn "Android SDK / adb not found. Install Android Studio & SDK Platform-Tools (set ANDROID_HOME)."
  fi

  local scrcpy_found=false
  if command -v scrcpy >/dev/null 2>&1 || \
     [ -f "/opt/homebrew/share/scrcpy/scrcpy-server" ] || \
     [ -f "/usr/local/share/scrcpy/scrcpy-server" ] || \
     [ -f "/usr/share/scrcpy/scrcpy-server" ]; then
    scrcpy_found=true
    success "scrcpy-server detected (60/120fps H.264 streaming enabled)"
  else
    if [ "$INSTALL_DEPS" = true ] && command -v brew >/dev/null 2>&1; then
      info "Installing scrcpy via Homebrew..."
      brew install scrcpy
      scrcpy_found=true
      success "Installed scrcpy"
    else
      warn "scrcpy not found. For 60/120fps H.264 streaming, run:"
      printf "  ${C_DIM}brew install scrcpy${C_RESET}  (macOS) or  ${C_DIM}sudo apt install scrcpy${C_RESET}  (Ubuntu/Debian)\n"
      warn "Plugin will automatically fall back to adb screencap until scrcpy is installed."
    fi
  fi

  local src="${REPO_ROOT}/plugins/android-emulator"
  local dst="${TARGET_DIR}/android-emulator"
  mkdir -p "$TARGET_DIR"

  if [ "$MODE" = "symlink" ]; then
    if [ -L "$dst" ] || [ -e "$dst" ]; then
      rm -rf "$dst"
    fi
    ln -s "$src" "$dst"
    success "Symlinked ${dst} → ${src}"
  else
    mkdir -p "$dst"
    # Preserve user's saved Custom GPS presets across upgrades!
    rsync -a --delete \
      --exclude='node_modules' \
      --exclude='data' \
      --exclude='.orca' \
      --exclude='.DS_Store' \
      "${src}/" "${dst}/"
    success "Copied bundle to ${dst} (preserved custom data/)"
  fi

  chmod +x "${dst}/bin/android-emulator-mcp"
  install_npm_and_ui "$dst"
  refresh_mcp_server "android-emulator_emu"
}

install_orca_plugins() {
  printf "\n${C_BOLD}━━━ Installing for Orca Desktop ━━━${C_RESET}\n"

  if ! command -v orca >/dev/null 2>&1; then
    fail "Orca CLI ('orca') not found in PATH. Install Orca Desktop first (https://orca.dev)."
  fi
  success "Orca CLI detected ($(command -v orca))"

  # Build UI & bundled Orca trusted-worker from repo root (keeps plugins/* free of node_modules symlinks)
  if [ ! -d "${REPO_ROOT}/node_modules" ]; then
    info "Installing build dependencies at repository root..."
    (cd "$REPO_ROOT" && npm install --no-audit --no-fund >/dev/null)
  fi

  local plugins_to_install=()
  if [ "$INSTALL_ANDROID" = true ]; then
    info "Building Android Emulator UI + Orca worker..."
    (cd "$REPO_ROOT" && npm run build:android >/dev/null)
    orca plugin validate "${REPO_ROOT}/plugins/android-emulator" --json >/dev/null
    success "Android Emulator Orca bundle validated"
    plugins_to_install+=("${REPO_ROOT}/plugins/android-emulator")
  fi

  if [ "$INSTALL_IOS" = true ]; then
    info "Building iOS Simulator UI + Orca worker..."
    (cd "$REPO_ROOT" && npm run build:ios >/dev/null)
    orca plugin validate "${REPO_ROOT}/plugins/ios-simulator" --json >/dev/null
    success "iOS Simulator Orca bundle validated"
    if [ "$SKIP_NATIVE" = false ] && [ "$OS_NAME" = "Darwin" ]; then
      info "Ensuring native iOS helpers in ~/.orca-mobile-simulators/ios-simulator/bin (outside plugin dir)..."
      node -e "import('${REPO_ROOT}/plugins/ios-simulator/server/native_bins.mjs').then(m => m.ensureNativeHelpers())" >/dev/null 2>&1 || true
    fi
    plugins_to_install+=("${REPO_ROOT}/plugins/ios-simulator")
  fi

  for plugin_dir in "${plugins_to_install[@]}"; do
    local pname
    pname="$(basename "$plugin_dir")"
    info "Loading '${pname}' into Orca (orca plugin dev load)..."
    if orca plugin dev load "$plugin_dir"; then
      success "Loaded '${pname}' into Orca"
    else
      local rc=$?
      if [ "$rc" -eq 3 ]; then
        warn "Orca requires your explicit approval to grant capabilities for '${pname}'."
        warn "Review the capabilities printed above, then approve in Orca → Settings → Plugins or re-run with --approve <fingerprint>."
      else
        warn "orca plugin dev load exited with code ${rc} for '${pname}'."
      fi
    fi
  done
}

printf "${C_BOLD}Antigravity Mobile Simulators — Installer${C_RESET}\n"
printf "${C_DIM}Host: %s · Target directory: %s (%s mode)${C_RESET}\n\n" "$HOST" "$TARGET_DIR" "$MODE"

check_node

if [ "$HOST" = "antigravity" ] || [ "$HOST" = "all" ]; then
  if [ "$INSTALL_IOS" = true ]; then
    install_ios_plugin
  fi

  if [ "$INSTALL_ANDROID" = true ]; then
    install_android_plugin
  fi
fi

if [ "$HOST" = "orca" ] || [ "$HOST" = "all" ]; then
  install_orca_plugins
fi

printf "\n${C_GREEN}${C_BOLD}Done! Installation complete.${C_RESET}\n"
if [ "$HOST" = "antigravity" ] || [ "$HOST" = "all" ]; then
cat <<EOF

Next steps inside Antigravity:
  1. Open Antigravity → Plugins (Customizations) and make sure the installed plugin(s) are enabled.
     (If Antigravity was already open before first install, restart Antigravity once to discover new plugins.)
  2. Open the live pane from the left sidebar ("iOS Simulator" / "Android Emulator"), the side pane "+" menu,
     or simply ask Antigravity: "Open iOS Simulator" / "Open Android Emulator".
EOF
fi
if [ "$HOST" = "orca" ] || [ "$HOST" = "all" ]; then
cat <<EOF

Next steps inside Orca:
  1. Open the right sidebar in Orca and click the "Android Emulator" or "iOS Simulator" icon.
  2. Enable the bundled MCP server(s) in Orca → Settings → MCP servers → From plugins
     (http://127.0.0.1:47921/mcp for Android, http://127.0.0.1:47922/mcp for iOS) so Claude Code, Codex,
     Gemini, or Cursor can drive your emulators directly.
EOF
fi
cat <<EOF
  • Run diagnostics anytime:
    ./scripts/doctor.sh
EOF
