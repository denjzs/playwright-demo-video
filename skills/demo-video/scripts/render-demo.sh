#!/usr/bin/env bash
# Turn Playwright's raw .webm captures into shippable assets.
#   MP4  → docs, landing pages, LinkedIn/X (<video autoplay muted loop playsinline>)
#   GIF  → GitHub READMEs, email, Slack, wherever <video> isn't allowed  (--gif)
#
# Usage: render-demo.sh [--gif] [--only <name>]
# Env:   DEMO_RAW_DIR (default demo-out/raw, the captures), DEMO_MEDIA_DIR (default demo-out/media), DEMO_OUT_WIDTH (1280, max width; never upscales),
#        DEMO_FPS (60, output frame rate), GIF_WIDTH (960), GIF_FPS (15)
#
# Slow-motion capture: a clip recorded with DEMO_SLOWMO=S (cue() writes S to
# demo-out/trim/<name>.slowmo.txt) is played back S times faster, so 25 fps from Playwright's
# recorder become 25*S real frames per second; the MP4 is written at DEMO_FPS.
set -euo pipefail

RAW_DIR="${DEMO_RAW_DIR:-demo-out/raw}"
OUT_DIR="${DEMO_MEDIA_DIR:-demo-out/media}"
WANT_GIF=false
ONLY=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --gif) WANT_GIF=true ;;
    --only) ONLY="$2"; shift ;;
    *) echo "unknown flag: $1"; exit 1 ;;
  esac
  shift
done

command -v ffmpeg >/dev/null || { echo "ffmpeg not found (macOS: brew install ffmpeg)"; exit 1; }
[[ -d "$RAW_DIR" ]] || { echo "No captures in $RAW_DIR. Record first: npx playwright test --config playwright.demo.config.ts"; exit 1; }
mkdir -p "$OUT_DIR"
found=0

while IFS= read -r -d '' webm; do
  # Playwright names the folder "<file>.(demo|public|desktop).ts-<test-title>-<hash>[-<project>]". Keep the title.
  name=$(basename "$(dirname "$webm")" \
    | sed -E 's/^.*\.(demo|public|desktop)\.ts-//; s/-(demos|public|desktop)$//; s/-[a-f0-9]{5,}$//; s/-(demos|public|desktop)$//' \
    | tr '[:upper:] ' '[:lower:]-')
  [[ -z "$name" ]] && name="demo"
  [[ -n "$ONLY" && "$name" != "$ONLY" ]] && continue
  found=1

  # Cut the app booting, and cut the cleanup after the demo: see cue()/cut() in timeline.ts.
  args=()
  start=0
  if [[ -f "demo-out/trim/$name.txt" ]]; then
    start=$(cat "demo-out/trim/$name.txt"); args=(-ss "$start")
    echo "→ $name  (trimming ${start}s of loading)"
  else
    echo "→ $name  (no cue() mark, so the clip starts with the page loading)"
  fi
  # The video clock starts a little before the test's t0, so the first frames after the cue
  # mark can still be the blank page before its first paint. Skip a blank (white or black) run
  # at the very start: it would be the poster frame.
  for neg in "negate," ""; do
    blank=$(ffmpeg -hide_banner -ss "$start" -t 3 -i "$webm" -vf "${neg}blackdetect=d=0:pix_th=0.05:pic_th=0.995" -an -f null - 2>&1 \
      | sed -nE 's/.*black_start:0(\.0[0-9]*)? black_end:([0-9.]+).*/\2/p' | head -1 || true)
    if [[ -n "$blank" ]]; then
      start=$(printf '%.3f' "$(echo "$start + $blank + 0.02" | bc)"); args=(-ss "$start")  # bc prints .34
      echo "   skipping ${blank}s of blank page at the start"
    fi
  done
  if [[ -f "demo-out/trim/$name.end.txt" ]]; then
    len=$(echo "$(cat "demo-out/trim/$name.end.txt") - $start" | bc)
    args+=(-t "$len")
  fi

  slowmo=1
  [[ -f "demo-out/trim/$name.slowmo.txt" ]] && slowmo=$(cat "demo-out/trim/$name.slowmo.txt")
  fps="${DEMO_FPS:-60}"
  # Playwright writes a constant 25 fps. When 25*S equals the output rate, captured frame n is
  # output frame n (exact timestamps, nothing dropped or repeated). Otherwise the fps filter
  # resamples: S=3 (75 -> 60) drops every 5th frame, so a pan jumps double every 4th frame.
  if [[ $(echo "$slowmo * 25 == $fps" | bc) == 1 ]]; then
    timing="setpts=N/($fps*TB)"
    [[ "$slowmo" != 1 ]] && echo "   slow-motion capture x$slowmo -> $fps captured fps = $fps output fps, frame for frame"
  else
    timing="setpts=(PTS-STARTPTS)/$slowmo,fps=$fps"
    if [[ "$slowmo" != 1 ]]; then
      echo "   slow-motion capture x$slowmo -> $(echo "$slowmo * 25" | bc) captured fps, resampled to $fps fps"
      if (( $(echo "$slowmo * 25 < $fps" | bc) )); then
        echo "   warning: DEMO_SLOWMO=$slowmo gives fewer than $fps real frames per second; frames will repeat"
      else
        echo "   warning: DEMO_SLOWMO=$slowmo drops frames unevenly (judder on pans); use $(echo "scale=2; $fps / 25" | bc) for frame-for-frame"
      fi
    fi
  fi

  # yuv420p + faststart: the two flags people forget, and then "it won't play in Safari".
  ffmpeg -y -loglevel error "${args[@]}" -i "$webm" \
    -vf "$timing,scale='min(iw,${DEMO_OUT_WIDTH:-1280})':-2" \
    -r "$fps" -c:v libx264 -profile:v high -pix_fmt yuv420p -crf 23 -preset slow \
    -movflags +faststart -an "$OUT_DIR/$name.mp4"
  echo "   $OUT_DIR/$name.mp4  ($(du -h "$OUT_DIR/$name.mp4" | cut -f1))"

  if $WANT_GIF; then
    # Two-pass palette. stats_mode=diff weights colours toward what moves (a screencast is
    # mostly static UI); diff_mode=rectangle stops the static background shimmering.
    f="fps=${GIF_FPS:-15},scale=${GIF_WIDTH:-960}:-1:flags=lanczos"
    ffmpeg -y -loglevel error -i "$OUT_DIR/$name.mp4" -vf "$f,palettegen=stats_mode=diff" "$OUT_DIR/.palette.png"
    ffmpeg -y -loglevel error -i "$OUT_DIR/$name.mp4" -i "$OUT_DIR/.palette.png" \
      -lavfi "$f [x]; [x][1:v] paletteuse=dither=sierra2_4a:diff_mode=rectangle" "$OUT_DIR/$name.gif"
    rm -f "$OUT_DIR/.palette.png"
    echo "   $OUT_DIR/$name.gif  ($(du -h "$OUT_DIR/$name.gif" | cut -f1))"
  fi
done < <(find "$RAW_DIR" -name '*.webm' -print0)

[[ $found -eq 1 ]] || { echo "No matching .webm under $RAW_DIR"; exit 1; }
echo "Done."
