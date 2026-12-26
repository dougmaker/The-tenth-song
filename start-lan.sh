#!/usr/bin/env bash
# The Tenth Song: LAN server. Works on the same Wi-Fi or hotspot, without internet.
#   bash start-lan.sh            starts on port 8787
#   bash start-lan.sh 9000       starts on another port
cd "$(dirname "$0")" || exit 1
PORT="${1:-8787}"
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js is not installed yet. In Termux run this once, with internet:"
  echo "  pkg update && pkg install nodejs"
  exit 1
fi
# keeps the phone from pausing the server while the screen is off
command -v termux-wake-lock >/dev/null 2>&1 && termux-wake-lock
trap 'command -v termux-wake-unlock >/dev/null 2>&1 && termux-wake-unlock' EXIT
node server.js --port "$PORT"
