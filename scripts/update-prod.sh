#!/usr/bin/env bash
# DayDream production update: pull → install → build → (re)start server.
# The build and the server MUST share one seed so the cover identity baked
# into the artifacts matches the Server header the API advertises: both
# processes read the persisted `.ddx-seed` (resolveSeed), so no env is
# needed unless you want to force one (export DDX_BUILD_SEED before calling).
# Usage: PORT=8080 scripts/update-prod.sh
set -euo pipefail
cd "$(dirname "$0")/.."

PORT="${PORT:-8080}"
PIDFILE=".server.pid"
LOG="${SERVER_LOG:-server.log}"

echo "[update] pulling…"
git pull --ff-only origin main

echo "[update] installing…"
npm install --no-fund --no-audit

echo "[update] building (production)…"
npm run build

echo "[update] lightspeed audit gate…"
npx vitest run tests/build/lightspeed-evasion.test.ts --reporter=dot 2>&1 | tail -3

echo "[update] restarting server on :${PORT}…"
if [ -f "$PIDFILE" ] && kill -0 "$(cat "$PIDFILE")" 2>/dev/null; then
	kill "$(cat "$PIDFILE")" && sleep 1
fi
PORT="$PORT" nohup npx tsx index.ts > "$LOG" 2>&1 &
echo $! > "$PIDFILE"
sleep 4
kill -0 "$(cat "$PIDFILE")" && echo "[update] server up (pid $(cat "$PIDFILE"), log $LOG)"
curl -sf -o /dev/null "http://127.0.0.1:${PORT}/" && echo "[update] health check OK" || {
	echo "[update] WARNING: health check failed — see $LOG"; exit 1; }
