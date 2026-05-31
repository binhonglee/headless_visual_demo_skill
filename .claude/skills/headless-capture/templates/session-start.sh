#!/bin/bash
# SessionStart hook for headless-capture skill.
# Installs the capture toolchain in Claude Code on the web sessions (Linux containers).
# Local developers should install these manually - see README.md.
set -euo pipefail

# Only run in Claude Code on the web sessions
if [ "${CLAUDE_CODE_REMOTE:-}" != "true" ]; then
  echo "[headless-capture] Not a remote session, skipping toolchain install"
  exit 0
fi

echo "[headless-capture] Installing capture toolchain..."

needed=()

# Core capture tools
command -v ffmpeg   >/dev/null 2>&1 || needed+=(ffmpeg)
command -v import   >/dev/null 2>&1 || needed+=(imagemagick)
command -v xdotool  >/dev/null 2>&1 || needed+=(xdotool)
command -v xdpyinfo >/dev/null 2>&1 || needed+=(x11-utils)
command -v Xvfb     >/dev/null 2>&1 || needed+=(xvfb)

if [ "${#needed[@]}" -gt 0 ]; then
  echo "[headless-capture] Installing: ${needed[*]}"
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq
  apt-get install -y --no-install-recommends "${needed[@]}"
  echo "[headless-capture] Toolchain installed successfully"
else
  echo "[headless-capture] All tools already installed"
fi
