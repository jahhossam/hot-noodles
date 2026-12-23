#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
FIXTURE_DIR="${MEDIA_FIXTURE_DIR:-$ROOT/.normalized-media-fixtures}"
PORT="${PORT:-4188}"
BASE="http://127.0.0.1:$PORT"
TMP_DIR="$(mktemp -d)"
SERVER_PID=""

cleanup() {
  if [ -n "$SERVER_PID" ]; then kill "$SERVER_PID" 2>/dev/null || true; fi
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT

if [ ! -s "$FIXTURE_DIR/landscape-720p-audio.mp4" ]; then
  echo "Missing normalized MP4. Run npm run fixtures:media && npm run fixtures:normalize first." >&2
  exit 1
fi
command -v curl >/dev/null 2>&1 || { echo "curl is required." >&2; exit 1; }

(
  cd "$ROOT"
  PORT="$PORT" MEDIA_FIXTURE_DIR="$FIXTURE_DIR" node src/server.js >"$TMP_DIR/server.log" 2>&1
) &
SERVER_PID=$!

for _ in $(seq 1 80); do
  if curl -fsS "$BASE/health" >/dev/null 2>&1; then break; fi
  sleep 0.1
done
curl -fsS "$BASE/health" >/dev/null

SESSION_JSON="$(curl -fsS -X POST -H 'X-Demo-User: member-1' "$BASE/api/creators/owner-1/library/library-video-a/playback-sessions")"
PLAYBACK_PATH="$(node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.parse(s).playbackPath))' <<<"$SESSION_JSON")"

STATUS="$(curl -sS -o "$TMP_DIR/range.bin" -D "$TMP_DIR/range.headers" -w '%{http_code}' \
  -H 'X-Demo-User: member-1' -H 'Range: bytes=0-99' "$BASE$PLAYBACK_PATH")"
[ "$STATUS" = "206" ]
[ "$(wc -c < "$TMP_DIR/range.bin" | tr -d ' ')" = "100" ]
grep -qi '^content-range: bytes 0-99/' "$TMP_DIR/range.headers"
grep -qi '^cache-control: private, no-store' "$TMP_DIR/range.headers"

HEAD_STATUS="$(curl -sS -I -o "$TMP_DIR/head.headers" -w '%{http_code}' \
  -H 'X-Demo-User: member-1' "$BASE$PLAYBACK_PATH")"
[ "$HEAD_STATUS" = "200" ]
grep -qi '^accept-ranges: bytes' "$TMP_DIR/head.headers"

curl -fsS -X POST -H 'X-Demo-User: owner-1' \
  "$BASE/api/creators/owner-1/memberships/member-1/suspend" >/dev/null
REVOKED_STATUS="$(curl -sS -o /dev/null -w '%{http_code}' \
  -H 'X-Demo-User: member-1' "$BASE$PLAYBACK_PATH")"
[ "$REVOKED_STATUS" = "410" ]

echo "PASS: real MP4 file streamed with 206 Range and HEAD; membership suspension denied the next request (410)."
