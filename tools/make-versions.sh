#!/usr/bin/env bash
# Writes versions.json from each page's <title> (the same source the launcher's old check read).
# The launcher fetches this ~1 KB file instead of every app's full HTML. Run by tools/safe-push.sh; checked by check-release.sh.
set -eu
cd "$(dirname "$0")/.."
out=${1:-versions.json}
{
  echo '{'
  first=1
  for f in index.html GigsAndTrips.html work-tools.html work-planner.html on-budget.html reading-tracker.html claim-tracker.html gym-tracker.html horizon.html fantasy-football-tracker.html media-app.html html-vault.html larder.html gigs.html petecal.html mandolin.html house.html trains.html; do
    [ -f "$f" ] || continue
    v=$(sed -n 's/.*<title>\([^<]*\)<\/title>.*/\1/p' "$f" | head -1 | grep -o 'v[0-9][0-9.]*' | head -1 | tr -d v)
    [ -n "$v" ] || { echo "no version in <title> of $f" >&2; exit 1; }
    [ $first = 1 ] || echo ','
    first=0
    printf '  "%s": "%s"' "$f" "$v"
  done
  echo
  echo '}'
} > "$out.tmp"
mv "$out.tmp" "$out"
