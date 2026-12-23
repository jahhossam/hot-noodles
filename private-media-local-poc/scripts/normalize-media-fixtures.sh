#!/usr/bin/env bash
set -euo pipefail

ROOT="${1:-./.generated-media-fixtures}"
OUT_DIR="${2:-./.normalized-media-fixtures}"

for command in ffmpeg ffprobe awk; do
  command -v "$command" >/dev/null 2>&1 || { echo "Missing required command: $command" >&2; exit 1; }
done

ROOT="$(cd "$ROOT" && pwd)"
mkdir -p "$OUT_DIR"
OUT_DIR="$(cd "$OUT_DIR" && pwd)"

max_source_bytes=$((300 * 1024 * 1024))
max_output_bytes=$((220 * 1024 * 1024))

probe() {
  ffprobe -v error "$@"
}

for name in landscape-720p-audio.mp4 portrait-720p-audio.mp4 landscape-360p-silent.mp4; do
  src="$ROOT/$name"
  [ -f "$src" ] || { echo "Missing fixture: $src" >&2; exit 1; }

  source_bytes="$(wc -c < "$src" | tr -d ' ')"
  [ "$source_bytes" -le "$max_source_bytes" ] || { echo "Reject $name: source exceeds 300 MiB"; exit 1; }

  duration="$(probe -show_entries format=duration -of csv=p=0 "$src")"
  awk -v d="$duration" 'BEGIN { exit !(d > 0 && d <= 900) }' || { echo "Reject $name: duration exceeds 900 seconds"; exit 1; }

  dimensions="$(probe -select_streams v:0 -show_entries stream=width,height -of csv=s=x:p=0 "$src")"
  width="${dimensions%x*}"
  height="${dimensions#*x}"
  long_side=$(( width > height ? width : height ))
  short_side=$(( width > height ? height : width ))
  [ "$long_side" -le 1920 ] && [ "$short_side" -le 1080 ] || { echo "Reject $name: source dimensions exceed 1920x1080 orientation-aware limit"; exit 1; }

  fps="$(probe -select_streams v:0 -show_entries stream=avg_frame_rate -of csv=p=0 "$src")"
  awk -F/ -v f="$fps" 'BEGIN { split(f,a,"/"); rate=(a[2] ? a[1]/a[2] : a[1]); exit !(rate > 0 && rate <= 60) }' || { echo "Reject $name: source frame rate exceeds 60 fps"; exit 1; }

  output="$OUT_DIR/${name%.mp4}-normalized.mp4"
  ffmpeg -hide_banner -loglevel error -y -i "$src" \
    -map 0:v:0 -map 0:a:0? \
    -vf "scale=w='min(1280,iw)':h='min(1280,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,fps=30,setsar=1" \
    -c:v libx264 -preset veryfast -profile:v main -pix_fmt yuv420p \
    -b:v 1800k -maxrate 2200k -bufsize 3600k -g 60 -fps_mode cfr \
    -c:a aac -b:a 96k -ac 2 -ar 48000 \
    -map_metadata -1 -map_chapters -1 -movflags +faststart "$output"

  output_bytes="$(wc -c < "$output" | tr -d ' ')"
  [ "$output_bytes" -le "$max_output_bytes" ] || { echo "Reject output $output: exceeds 220 MiB"; exit 1; }

  video_codec="$(probe -select_streams v:0 -show_entries stream=codec_name -of csv=p=0 "$output")"
  pixel_format="$(probe -select_streams v:0 -show_entries stream=pix_fmt -of csv=p=0 "$output")"
  output_fps="$(probe -select_streams v:0 -show_entries stream=avg_frame_rate -of csv=p=0 "$output")"
  [ "$video_codec" = "h264" ] || { echo "Invalid output codec: $video_codec"; exit 1; }
  [ "$pixel_format" = "yuv420p" ] || { echo "Invalid output pixel format: $pixel_format"; exit 1; }
  [ "$output_fps" = "30/1" ] || { echo "Invalid output frame rate: $output_fps"; exit 1; }

  echo "PASS $name -> $(basename "$output") | ${width}x${height} -> $(probe -select_streams v:0 -show_entries stream=width,height -of csv=s=x:p=0 "$output") | $output_bytes bytes"
done

invalid="$ROOT/invalid-container.mp4"
if probe -show_entries format=format_name -of csv=p=0 "$invalid" >/dev/null 2>&1; then
  echo "FAIL invalid-container.mp4 was unexpectedly accepted" >&2
  exit 1
fi
echo "PASS invalid-container.mp4 rejected by FFprobe"
echo "Normalized outputs: $OUT_DIR"
