#!/bin/bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PLUGIN_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
SRC="${PLUGIN_ROOT}/native/sim_streamer.m"
OUT="${PLUGIN_ROOT}/bin/sim-streamer"

if [ "$(uname -s)" != "Darwin" ]; then
  echo "Error: sim-streamer requires macOS with Xcode Command Line Tools." >&2
  exit 1
fi

if ! command -v clang >/dev/null 2>&1; then
  echo "Error: clang not found. Install Xcode Command Line Tools via: xcode-select --install" >&2
  exit 1
fi

# Locate AXe bundled FBControlCore / FBSimulatorControl frameworks
AXE_FW_DIR=""
if [ -n "${AXE_FRAMEWORKS_DIR:-}" ] && [ -d "${AXE_FRAMEWORKS_DIR}/FBSimulatorControl.framework" ]; then
  AXE_FW_DIR="$AXE_FRAMEWORKS_DIR"
else
  if command -v brew >/dev/null 2>&1; then
    BREW_AXE="$(brew --prefix axe 2>/dev/null || true)"
    if [ -n "$BREW_AXE" ] && [ -d "${BREW_AXE}/libexec/Frameworks/FBSimulatorControl.framework" ]; then
      AXE_FW_DIR="${BREW_AXE}/libexec/Frameworks"
    fi
  fi
  if [ -z "$AXE_FW_DIR" ]; then
    for dir in \
      "/opt/homebrew/opt/axe/libexec/Frameworks" \
      "/usr/local/opt/axe/libexec/Frameworks"
    do
      if [ -d "${dir}/FBSimulatorControl.framework" ]; then
        AXE_FW_DIR="$dir"
        break
      fi
    done
  fi
fi

if [ -z "$AXE_FW_DIR" ]; then
  echo "Error: Could not find AXe frameworks (FBControlCore / FBSimulatorControl)." >&2
  echo "Install AXe first: brew install cameroncooke/axe/axe" >&2
  exit 1
fi

mkdir -p "$(dirname "$OUT")"

echo "Building sim-streamer ($(uname -m)) against ${AXE_FW_DIR}..."
clang -fobjc-arc -O2 \
  -F"$AXE_FW_DIR" \
  -Wl,-rpath,"$AXE_FW_DIR" \
  -framework Foundation \
  -framework AVFoundation \
  -framework CoreMedia \
  -framework CoreVideo \
  -framework IOSurface \
  -framework VideoToolbox \
  -framework CoreGraphics \
  -framework FBControlCore \
  -framework FBSimulatorControl \
  "$SRC" -o "$OUT"

chmod +x "$OUT"
echo "Built ${OUT} successfully."
