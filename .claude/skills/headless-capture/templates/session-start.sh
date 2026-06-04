#!/bin/bash
# SessionStart hook for headless-capture skill.
# Installs the capture toolchain in remote agent sessions running on Linux
# containers (Claude Code on the web, Cursor Cloud Agent).
# Local developers should install these manually - see README.md.
#
# Note: Cursor Cloud Agent does NOT run SessionStart hooks. To use this there,
# call the script explicitly (e.g. from a build/test step) with CURSOR_AGENT=1.
set -euo pipefail

# Only run in remote agent sessions
if [ "${CLAUDE_CODE_REMOTE:-}" != "true" ] && [ "${CURSOR_AGENT:-}" != "1" ]; then
  echo "[headless-capture] Not a remote session, skipping toolchain install"
  exit 0
fi

needed=()

# Core capture tools
command -v ffmpeg   >/dev/null 2>&1 || needed+=(ffmpeg)
command -v import   >/dev/null 2>&1 || needed+=(imagemagick)
command -v xdotool  >/dev/null 2>&1 || needed+=(xdotool)
command -v xdpyinfo >/dev/null 2>&1 || needed+=(x11-utils)
command -v Xvfb     >/dev/null 2>&1 || needed+=(xvfb)

if [ "${#needed[@]}" -eq 0 ]; then
  echo "[headless-capture] All tools already installed"
  exit 0
fi

echo "[headless-capture] Installing: ${needed[*]}"
export DEBIAN_FRONTEND=noninteractive
# Some remote containers (e.g. Cursor Cloud Agent) run as non-root with
# passwordless sudo; fall back to sudo when we aren't already root.
if command -v sudo >/dev/null 2>&1 && [ "$(id -u)" -ne 0 ]; then
  sudo apt-get update -qq
  sudo apt-get install -y --no-install-recommends "${needed[@]}"
else
  apt-get update -qq
  apt-get install -y --no-install-recommends "${needed[@]}"
fi
echo "[headless-capture] Toolchain installed successfully"
