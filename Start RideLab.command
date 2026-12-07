#!/bin/bash
# Double-click to start RideLab. Leave this window open while you ride.
cd "$(dirname "$0")" || exit 1
URL="http://localhost:8765"

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js was not found. Install the LTS version from https://nodejs.org, then double-click this file again."
  read -n 1 -s -r -p "Press any key to close"
  exit 1
fi

open_browser() { open -a "Google Chrome" "$URL" 2>/dev/null || open "$URL"; }

# Already running? Just open the page.
if curl -s -o /dev/null "$URL/api/settings"; then open_browser; exit 0; fi

( sleep 1.2; open_browser ) &
exec node server.js
