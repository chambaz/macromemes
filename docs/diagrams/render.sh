#!/usr/bin/env bash
# Renders each diagram's HTML to a PNG at 2x in docs/, with a transparent background.
# Needs Chromium or Chrome (CHROME=/path/to/chrome to choose) and network access for the fonts.
set -euo pipefail
cd "$(dirname "$0")"
CHROME="${CHROME:-$(command -v chromium || command -v google-chrome-stable || command -v google-chrome)}"

render() {
  local name=$1 height=$2
  "$CHROME" --headless=new --disable-gpu --hide-scrollbars \
    --force-device-scale-factor=2 --window-size="1600,$height" \
    --default-background-color=00000000 --virtual-time-budget=10000 \
    --screenshot="$PWD/../$name.png" "file://$PWD/$name.html" 2>/dev/null
  echo "docs/$name.png"
}

render architecture 900
render mint 900
