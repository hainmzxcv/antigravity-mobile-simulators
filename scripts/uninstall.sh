#!/usr/bin/env bash
set -euo pipefail

TARGET_DIR="${HOME}/.gemini/config/plugins"
REMOVE_IOS=false
REMOVE_ANDROID=false
SELECTION_EXPLICIT=false
AUTO_YES=false

if [ -t 1 ]; then
  C_RESET="\033[0m" C_BOLD="\033[1m" C_GREEN="\033[32m" C_YELLOW="\033[33m" C_RED="\033[31m"
else
  C_RESET="" C_BOLD="" C_GREEN="" C_YELLOW="" C_RED=""
fi

usage() {
  cat <<EOF
Antigravity Mobile Simulators — Uninstaller

Usage:
  ./scripts/uninstall.sh [OPTIONS]

Options:
  --all            Remove both iOS Simulator & Android Emulator plugins (default)
  --ios            Remove only the iOS Simulator plugin
  --android        Remove only the Android Emulator plugin
  --target <dir>   Override Antigravity plugins directory (default: ~/.gemini/config/plugins)
  -y, --yes        Skip confirmation prompt
  -h, --help       Show this help message
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --all)      REMOVE_IOS=true; REMOVE_ANDROID=true; SELECTION_EXPLICIT=true ;;
    --ios)      REMOVE_IOS=true; SELECTION_EXPLICIT=true ;;
    --android)  REMOVE_ANDROID=true; SELECTION_EXPLICIT=true ;;
    --target)   shift; TARGET_DIR="${1:?Missing path after --target}" ;;
    -y|--yes)   AUTO_YES=true ;;
    -h|--help)  usage; exit 0 ;;
    *)          printf "${C_RED}✗${C_RESET} Unknown option: %s\n" "$1" >&2; exit 1 ;;
  esac
  shift
done

if [ "$SELECTION_EXPLICIT" = false ]; then
  REMOVE_IOS=true
  REMOVE_ANDROID=true
fi

TARGETS=()
[ "$REMOVE_IOS" = true ] && TARGETS+=("ios-simulator")
[ "$REMOVE_ANDROID" = true ] && TARGETS+=("android-emulator")

printf "${C_BOLD}Will remove from %s:${C_RESET}\n" "$TARGET_DIR"
for name in "${TARGETS[@]}"; do
  printf "  - %s\n" "${TARGET_DIR}/${name}"
done

if [ "$AUTO_YES" = false ]; then
  printf "\nContinue? [y/N] "
  read -r reply
  case "$reply" in
    y|Y|yes|YES) ;;
    *) echo "Cancelled."; exit 0 ;;
  esac
fi

for name in "${TARGETS[@]}"; do
  p="${TARGET_DIR}/${name}"
  if [ -L "$p" ] || [ -e "$p" ]; then
    rm -rf "$p"
    printf "${C_GREEN}✓${C_RESET} Removed %s\n" "$p"
  else
    printf "${C_YELLOW}⚠${C_RESET} Not installed: %s\n" "$p"
  fi
done

printf "\n${C_GREEN}Done.${C_RESET} Restart Antigravity if removed plugins still appear in the sidebar.\n"
