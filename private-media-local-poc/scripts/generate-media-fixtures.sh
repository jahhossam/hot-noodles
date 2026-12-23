#!/usr/bin/env bash
set -euo pipefail

if ! command -v ffmpeg >/dev/null 2>&1 || ! command -v ffprobe >/dev/null 2>&1; then
  echo "ffmpeg and ffprobe are required. Install a current FFmpeg build first." >&2
  exit 1
fi

OUT_DIR="${1:-./.generated-media-fixtures}"
mkdir -p "$OUT_DIR"
OUT_DIR="$(cd "$OUT_DIR" && pwd)"

# Deterministic synthetic test patterns; no real people, user uploads or copyrighted footage.
ffmpeg -hide_banner -loglevel error -y \
  -f lavfi -i "testsrc2=size=1280x720:rate=30" \
  -f lavfi -i "sine=frequency=440:sample_rate=48000" \
  -t 20 -map 0:v:0 -map 1:a:0 \
  -c:v libx264 -preset ultrafast -profile:v main -pix_fmt yuv420p \
  -b:v 1800k -maxrate 2200k -bufsize 3600k -g 60 \
  -c:a aac -b:a 96k -ac 2 -ar 48000 -movflags +faststart \
  "$OUT_DIR/landscape-720p-audio.mp4"

ffmpeg -hide_banner -loglevel error -y \
  -f lavfi -i "testsrc2=size=720x1280:rate=30" \
  -f lavfi -i "sine=frequency=660:sample_rate=48000" \
  -t 4 -map 0:v:0 -map 1:a:0 \
  -c:v libx264 -preset ultrafast -profile:v main -pix_fmt yuv420p \
  -b:v 1400k -maxrate 1800k -bufsize 2800k -g 60 \
  -c:a aac -b:a 96k -ac 2 -ar 48000 -movflags +faststart \
  "$OUT_DIR/portrait-720p-audio.mp4"

ffmpeg -hide_banner -loglevel error -y \
  -f lavfi -i "testsrc2=size=640x360:rate=24" \
  -t 4 -map 0:v:0 -an \
  -c:v libx264 -preset ultrafast -profile:v main -pix_fmt yuv420p \
  -b:v 700k -maxrate 900k -bufsize 1400k -g 48 -movflags +faststart \
  "$OUT_DIR/landscape-360p-silent.mp4"

printf 'This is deliberately not a valid MP4 file.\n' > "$OUT_DIR/invalid-container.mp4"

{
  echo '{'
  echo '  "generated_by": "scripts/generate-media-fixtures.sh",'
  echo '  "synthetic_only": true,'
  echo '  "files": ['
  first=1
  for file in "$OUT_DIR"/*.mp4; do
    name="$(basename "$file")"
    bytes="$(wc -c < "$file" | tr -d ' ')"
    sha="$(sha256sum "$file" | awk '{print $1}')"
    if [ "$first" -eq 0 ]; then echo '    ,'; fi
    first=0
    printf '    {"name":"%s","bytes":%s,"sha256":"%s"' "$name" "$bytes" "$sha"
    if ffprobe -v error -show_entries format=duration,format_name -show_entries stream=codec_type,codec_name,width,height,r_frame_rate,pix_fmt -of json "$file" >/dev/null 2>&1; then
      printf ',"probe":"valid"}'
    else
      printf ',"probe":"invalid"}'
    fi
    echo
  done
  echo '  ]'
  echo '}'
} > "$OUT_DIR/manifest.json"

echo "Generated synthetic media fixtures in: $OUT_DIR"
echo "Manifest: $OUT_DIR/manifest.json"
