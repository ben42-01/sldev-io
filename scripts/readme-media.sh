#!/usr/bin/env bash
# Cuts the README's animated clips (docs/media/*.webp) from the rendered promo.
# Render the promo first (marketing/promo, `out/` is git-ignored), then run this from the repo root.
# Animated WebP, not GIF: the promo's camera moves made each GIF 20-25 MB; these are about 2 MB.
# The still screenshot docs/media/mission-control.png is a real app capture from `npm run e2e -- mission-control`
# (7-wide-columns.png), cropped above the status bar (it shows the e2e temp path).
set -euo pipefail

video="${1:-marketing/promo/out/sldev-io-promo-web.mp4}"
out="docs/media"
mkdir -p "$out"

# name:start:seconds, read off the rendered video (it runs a little behind marketing/promo/src/timeline.json)
for clip in plan-board:19.5:11.5 build-missions:33:10.5 build-lead:45:10.5 build-factory:56.5:13 review-cockpit:79.5:10; do
  IFS=: read -r name start seconds <<<"$clip"
  ffmpeg -v error -y -ss "$start" -t "$seconds" -i "$video" \
    -vf "fps=15,scale=960:-1:flags=lanczos" \
    -c:v libwebp -lossless 0 -q:v 60 -compression_level 6 -loop 0 -an "$out/$name.webp"
  echo "$out/$name.webp"
done
