#!/bin/bash
# Starts the coil-winder simulator web server (viewer + build/run controls) on all interfaces.
#   ./start.sh [port=8731]        COIL_TOKEN=secret ./start.sh   (require a token for run/stop/config)
cd "$(dirname "$0")"; PORT=${1:-8731}
echo "Open one of:"
echo "  http://localhost:$PORT/"
for ip in $(hostname -I 2>/dev/null); do echo "  http://$ip:$PORT/"; done
command -v tailscale >/dev/null && for ip in $(tailscale ip -4 2>/dev/null); do echo "  http://$ip:$PORT/   (tailnet)"; done
[ -z "$COIL_TOKEN" ] && echo "NOTE: anyone who can reach this port can start builds/runs (fixed firmware, validated numeric settings only). Set COIL_TOKEN=... to require a token."
exec node bridge/server.mjs "" "$PORT"
