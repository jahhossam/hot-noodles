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

if [ ! -s "$FIXTURE_DIR/landscape-720p-audio-normalized.mp4" ]; then
  echo "Missing normalized MP4. Run npm run fixtures:media && npm run fixtures:normalize first." >&2
  exit 1
fi
for command in curl ffprobe ffmpeg node; do
  command -v "$command" >/dev/null 2>&1 || { echo "$command is required." >&2; exit 1; }
done

(
  cd "$ROOT"
  PORT="$PORT" MEDIA_FIXTURE_DIR="$FIXTURE_DIR" node src/server.js >"$TMP_DIR/server.log" 2>&1
) &
SERVER_PID=$!

ready=0
for _ in $(seq 1 100); do
  if curl -fsS "$BASE/health" >/dev/null 2>&1; then ready=1; break; fi
  sleep 0.1
done
[ "$ready" = "1" ] || { cat "$TMP_DIR/server.log" >&2; exit 1; }

SESSION_JSON="$(curl -fsS -c "$TMP_DIR/member-1.cookies" -X POST -H 'X-Demo-User: member-1' "$BASE/api/creators/owner-1/library/library-video-a/playback-sessions")"
PLAYBACK_PATH="$(node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.parse(s).playbackPath))' <<<"$SESSION_JSON")"

# Full file GET must produce a decodable H.264 MP4.
FULL_STATUS="$(curl -sS -o "$TMP_DIR/full.mp4" -D "$TMP_DIR/full.headers" -w '%{http_code}' -b "$TMP_DIR/member-1.cookies" "$BASE$PLAYBACK_PATH")"
[ "$FULL_STATUS" = "200" ]
grep -qi '^content-type: video/mp4' "$TMP_DIR/full.headers"
grep -qi '^cache-control: private, no-store' "$TMP_DIR/full.headers"
ffprobe -v error -select_streams v:0 -show_entries stream=codec_name,width,height -of csv=p=0 "$TMP_DIR/full.mp4" | grep -q '^h264,1280,720$'
ffmpeg -hide_banner -loglevel error -i "$TMP_DIR/full.mp4" -f null -

# Sustained delivery: throttle a complete 20-second synthetic MP4, then verify exact integrity.
SUSTAIN_START="$(date +%s%N)"
curl -fsS --limit-rate 512k --max-time 45 -o "$TMP_DIR/sustained.mp4" \
  -b "$TMP_DIR/member-1.cookies" "$BASE$PLAYBACK_PATH"
SUSTAIN_END="$(date +%s%N)"
SUSTAIN_MS="$(( (SUSTAIN_END - SUSTAIN_START) / 1000000 ))"
SOURCE_SHA="$(sha256sum "$FIXTURE_DIR/landscape-720p-audio-normalized.mp4" | awk '{print $1}')"
DELIVERED_SHA="$(sha256sum "$TMP_DIR/sustained.mp4" | awk '{print $1}')"
[ "$SOURCE_SHA" = "$DELIVERED_SHA" ]
echo "Sustained delivery: $(wc -c < "$TMP_DIR/sustained.mp4" | tr -d ' ') bytes delivered with SHA-256 integrity in ${SUSTAIN_MS} ms at a 512 KiB/s client cap."

# Eight independent member sessions each perform four non-linear seek/range reads.
FILE_SIZE="$(wc -c < "$TMP_DIR/full.mp4" | tr -d ' ')"
SEEK_LENGTH=65536
SEEK_0=0
SEEK_1="$(( FILE_SIZE / 2 / SEEK_LENGTH * SEEK_LENGTH ))"
SEEK_2="$(( FILE_SIZE / 4 / SEEK_LENGTH * SEEK_LENGTH ))"
SEEK_3="$(( FILE_SIZE * 3 / 4 / SEEK_LENGTH * SEEK_LENGTH ))"
for index in 0 1 2 3; do
  case "$index" in
    0) seek_start="$SEEK_0" ;;
    1) seek_start="$SEEK_1" ;;
    2) seek_start="$SEEK_2" ;;
    3) seek_start="$SEEK_3" ;;
  esac
  dd if="$TMP_DIR/full.mp4" of="$TMP_DIR/seek-expected-$index.bin" bs="$SEEK_LENGTH" skip="$((seek_start / SEEK_LENGTH))" count=1 status=none
done
SEEK_START_TIME="$(date +%s%N)"
pids=()
for index in 1 2 3 4 5 6 7 8; do
  (
    actor="member-load-$index"
    cookie_jar="$TMP_DIR/$actor.cookies"
    session_json="$(curl -fsS -c "$cookie_jar" -X POST -H "X-Demo-User: $actor" "$BASE/api/creators/owner-1/library/library-video-a/playback-sessions")"
    path="$(node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.parse(s).playbackPath))' <<<"$session_json")"
    for seek_index in 0 1 2 3; do
      case "$seek_index" in
        0) start="$SEEK_0" ;;
        1) start="$SEEK_1" ;;
        2) start="$SEEK_2" ;;
        3) start="$SEEK_3" ;;
      esac
      end="$((start + SEEK_LENGTH - 1))"
      status="$(curl -sS -o "$TMP_DIR/seek-$index-$seek_index.bin" -w '%{http_code}' \
        -b "$cookie_jar" -H "Range: bytes=$start-$end" "$BASE$path")"
      [ "$status" = "206" ]
      cmp "$TMP_DIR/seek-expected-$seek_index.bin" "$TMP_DIR/seek-$index-$seek_index.bin"
    done
  ) &
  pids+=("$!")
done
for pid in "${pids[@]}"; do wait "$pid"; done
SEEK_END_TIME="$(date +%s%N)"
SEEK_MS="$(( (SEEK_END_TIME - SEEK_START_TIME) / 1000000 ))"
echo "Multi-session seeking: 8 independent entitled sessions completed 32 non-linear 64 KiB Range reads in ${SEEK_MS} ms."

# Eight independent clients sustain full-file playback concurrently with per-client backpressure.
CONCURRENT_FULL_START="$(date +%s%N)"
pids=()
for index in 1 2 3 4 5 6 7 8; do
  (
    actor="member-load-$index"
    cookie_jar="$TMP_DIR/$actor-concurrent.cookies"
    session_json="$(curl -fsS -c "$cookie_jar" -X POST -H "X-Demo-User: $actor" "$BASE/api/creators/owner-1/library/library-video-a/playback-sessions")"
    path="$(node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.parse(s).playbackPath))' <<<"$session_json")"
    curl -fsS --limit-rate 512k --max-time 45 -o "$TMP_DIR/concurrent-full-$index.mp4" \
      -b "$cookie_jar" "$BASE$path"
    delivered_sha="$(sha256sum "$TMP_DIR/concurrent-full-$index.mp4" | awk '{print $1}')"
    [ "$delivered_sha" = "$SOURCE_SHA" ]
  ) &
  pids+=("$!")
done
for pid in "${pids[@]}"; do wait "$pid"; done
CONCURRENT_FULL_END="$(date +%s%N)"
CONCURRENT_FULL_MS="$(( (CONCURRENT_FULL_END - CONCURRENT_FULL_START) / 1000000 ))"
echo "Concurrent sustained delivery: 8 independent 4.8 MB full-file streams completed with SHA-256 integrity in ${CONCURRENT_FULL_MS} ms at 512 KiB/s per client."

# Four simultaneous independent Range requests must match the source MP4 byte-for-byte.
pids=()
for index in 0 1 2 3; do
  start=$((index * 4096))
  end=$((start + 4095))
  dd if="$TMP_DIR/full.mp4" of="$TMP_DIR/expected-$index.bin" bs=1 skip="$start" count=4096 status=none
  (
    status="$(curl -sS -o "$TMP_DIR/concurrent-$index.bin" -w '%{http_code}' \
      -b "$TMP_DIR/member-1.cookies" -H "Range: bytes=$start-$end" "$BASE$PLAYBACK_PATH")"
    [ "$status" = "206" ]
    [ "$(wc -c < "$TMP_DIR/concurrent-$index.bin" | tr -d ' ')" = "4096" ]
    cmp "$TMP_DIR/expected-$index.bin" "$TMP_DIR/concurrent-$index.bin"
  ) &
  pids+=("$!")
done
for pid in "${pids[@]}"; do wait "$pid"; done

# HEAD returns metadata without a body; a single byte range returns 206.
HEAD_STATUS="$(curl -sS -I -o "$TMP_DIR/head.headers" -w '%{http_code}' -b "$TMP_DIR/member-1.cookies" "$BASE$PLAYBACK_PATH")"
[ "$HEAD_STATUS" = "200" ]
grep -qi '^accept-ranges: bytes' "$TMP_DIR/head.headers"

RANGE_STATUS="$(curl -sS -o "$TMP_DIR/range.bin" -D "$TMP_DIR/range.headers" -w '%{http_code}' \
  -b "$TMP_DIR/member-1.cookies" -H 'Range: bytes=0-99' "$BASE$PLAYBACK_PATH")"
[ "$RANGE_STATUS" = "206" ]
[ "$(wc -c < "$TMP_DIR/range.bin" | tr -d ' ')" = "100" ]
grep -qi '^content-range: bytes 0-99/' "$TMP_DIR/range.headers"

# Abort a throttled response; the gateway must remain healthy afterwards.
ABORT_STATUS=0
curl --limit-rate 1k --max-time 0.15 -sS -o /dev/null \
  -b "$TMP_DIR/member-1.cookies" "$BASE$PLAYBACK_PATH" || ABORT_STATUS=$?
[ "$ABORT_STATUS" = "28" ]
curl -fsS "$BASE/health" >/dev/null

# Eight simultaneous 64 KiB ranges provide a small local concurrency observation.
LOAD_START="$(date +%s%N)"
pids=()
for index in 0 1 2 3 4 5 6 7; do
  start=$((index * 65536))
  end=$((start + 65535))
  (
    status="$(curl -sS -o "$TMP_DIR/load-$index.bin" -w '%{http_code}' \
      -b "$TMP_DIR/member-1.cookies" -H "Range: bytes=$start-$end" "$BASE$PLAYBACK_PATH")"
    [ "$status" = "206" ]
    [ "$(wc -c < "$TMP_DIR/load-$index.bin" | tr -d ' ')" = "65536" ]
  ) &
  pids+=("$!")
done
for pid in "${pids[@]}"; do wait "$pid"; done
LOAD_END="$(date +%s%N)"
LOAD_MS="$(( (LOAD_END - LOAD_START) / 1000000 ))"
echo "Local-only load observation: 8 concurrent 64 KiB Range requests completed in ${LOAD_MS} ms."

# Suspending the member revokes the playback session for subsequent requests.
curl -fsS -X POST -H 'X-Demo-User: owner-1' \
  "$BASE/api/creators/owner-1/memberships/member-1/suspend" >/dev/null
REVOKED_STATUS="$(curl -sS -o /dev/null -w '%{http_code}' -b "$TMP_DIR/member-1.cookies" "$BASE$PLAYBACK_PATH")"
[ "$REVOKED_STATUS" = "410" ]

echo "PASS: authenticated MP4 download decoded; four concurrent ranges matched exact source bytes; HEAD/206 and membership revocation passed."
