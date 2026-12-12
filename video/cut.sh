#!/bin/sh
# Cut one screen recording into the clip slots clips.json expects (public/clips/<slot>.mp4).
# Usage: ./cut.sh <recording.mov> <slot>=<start> [<slot>=<start> ...]
#   start is mm:ss or seconds; each clip runs for the slot's "seconds" in clips.json.
#   <slot>=<start>@<source seconds> speeds a longer stretch up to fit the slot (e.g. a 90s sweep into 19s).
# Example: ./cut.sh ~/Desktop/rehearsal.mov plugin=0:20 sweep=0:40@95 learn=2:30@60
set -e
src="$1"; shift
[ -f "$src" ] || { echo "no recording at $src" >&2; exit 1; }
cd "$(dirname "$0")"
mkdir -p public/clips
for pair in "$@"; do
  slot="${pair%%=*}"; rest="${pair#*=}"; start="${rest%@*}"; srcdur=""
  case "$rest" in *@*) srcdur="${rest#*@}";; esac
  secs=$(node -e 'const c=require("./clips.json").find(x=>x.slot===process.argv[1]);if(!c){process.exit(1)}console.log(c.seconds)' "$slot") \
    || { echo "unknown slot: $slot (see clips.json)" >&2; exit 1; }
  if [ -n "$srcdur" ]; then take="$srcdur"; speed="setpts=PTS*$secs/$srcdur,"; else take="$secs"; speed=""; fi
  ffmpeg -loglevel error -y -ss "$start" -t "$take" -i "$src" -an -vf "${speed}scale=1920:-2,fps=30" -t "$secs" -c:v libx264 -preset veryfast -crf 23 -pix_fmt yuv420p "public/clips/$slot.mp4"
  echo "$slot: ${secs}s from $start${srcdur:+ (${srcdur}s sped up)} -> public/clips/$slot.mp4"
done
