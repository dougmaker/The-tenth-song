#!/usr/bin/env bash
# The Tenth Song: online server with a public address through a Cloudflare Quick Tunnel.
# Quick Tunnels are meant for development and testing: no uptime promise, and a new address every start.
#   bash start-online.sh         starts on port 8787
#   bash start-online.sh 9000    starts on another port
#   bash start-online.sh 8787 --turn "turn:host:3478 user password"    also uses your own relay for direct lines
cd "$(dirname "$0")" || exit 1
PORT="${1:-8787}"
[ $# -gt 0 ] && shift
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js is not installed yet. In Termux run this once:"
  echo "  pkg update && pkg install nodejs cloudflared"
  exit 1
fi
if ! command -v "${CLOUDFLARED:-cloudflared}" >/dev/null 2>&1; then
  echo "cloudflared is not installed yet. In Termux run this once:"
  echo "  pkg install cloudflared"
  exit 1
fi
# Termux sometimes has no DNS settings, and cloudflared then cannot reach Cloudflare
if [ -n "$PREFIX" ] && [ -d "$PREFIX/etc" ] && [ ! -s "$PREFIX/etc/resolv.conf" ]; then
  printf 'nameserver 1.1.1.1\nnameserver 8.8.8.8\n' > "$PREFIX/etc/resolv.conf" && echo "Added DNS servers for cloudflared."
fi
command -v termux-wake-lock >/dev/null 2>&1 && termux-wake-lock
trap 'command -v termux-wake-unlock >/dev/null 2>&1 && termux-wake-unlock' EXIT
node server.js --port "$PORT" --online "$@"
