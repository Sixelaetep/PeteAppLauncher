#!/usr/bin/env bash
# Release guard for PeteAppLauncher. Run before every push (tools/safe-push.sh does it) and by CI.
# Fails if the shared changelog was emptied/shrunk, or an app's version is missing from it.
set -u
cd "$(dirname "$0")/.."
fail=0
say() { echo "CHECK FAILED: $*"; fail=1; }

# 1. Changelog must exist, be large, and not shrink against the last commit (history is append-only).
cl=PeteAppsChangeLog.md
size=$(wc -c < "$cl" 2>/dev/null || echo 0)
[ "$size" -gt 500000 ] || say "$cl is only $size bytes (expected > 500000). Was it overwritten?"
if git rev-parse -q --verify HEAD >/dev/null; then
  prev=$(git show HEAD:"$cl" 2>/dev/null | wc -c)
  # allow 1% slack; a normal release only grows it
  [ "$size" -ge $((prev - prev / 100)) ] || say "$cl shrank from $prev to $size bytes. Re-apply your entry on a fresh copy of main."
fi
grep -q '^<<<<<<<\|^>>>>>>>' "$cl" && say "$cl contains merge conflict markers"

# 2. Every app's APP_VERSION must appear in the changelog.
for f in *.html; do
  v=$(grep -o "APP_VERSION *= *'[0-9.]*'" "$f" | head -1 | grep -o "[0-9][0-9.]*")
  [ -z "$v" ] && continue
  grep -q "v$v" "$cl" || say "$f is v$v but v$v is not in $cl"
done

# 3. Launcher version in the page must be in the changelog.
lv=$(grep -o "const LAUNCHER_VERSION = 'v[0-9.]*'" index.html | grep -o "[0-9][0-9.]*")
grep -q "v$lv" "$cl" || say "index.html is v$lv but v$lv is not in $cl"

# 4. versions.json must match the page titles (the launcher's update check reads it).
if [ ! -f versions.json ]; then say "versions.json is missing (run tools/make-versions.sh)"
else
  tools/make-versions.sh /tmp/versions.expected || fail=1
  cmp -s versions.json /tmp/versions.expected || say "versions.json is out of date (run tools/make-versions.sh and commit it)"
fi

# 4b. Version text shown on screen (for example >v3.168< beside the app name) must equal the page title's version.
#     A missed label made Read and Media look like an old build on 2 Jan 2027. (The launcher sets its own at run time.)
for f in *.html; do
  [ "$f" = index.html ] && continue
  tv=$(grep -o -m1 "<title>[^<]*" "$f" | grep -o "v[0-9][0-9.]*" | head -1 | tr -d v)
  [ -z "$tv" ] && continue
  perl -0pe 's/<!--.*?-->//gs; s#/\*.*?\*/##gs' "$f" | grep -E "^[[:space:]]*<" | sed -E "s#<!--.*-->##g; s#/\*.*\*/##g; s#//[^\"]*\$##" | grep -vE "function|=>|var |let |const " | grep -oE "(^|[^?=A-Za-z0-9.])v[0-9]+\.[0-9]+([^0-9.]|$)" | grep -oE "[0-9]+\.[0-9]+" | sort -u | while read -r sv; do
    [ "$sv" = "$tv" ] || echo "CHECK FAILED: $f shows v$sv in its page text but its title is v$tv"
  done
done | grep . && fail=1

# 4c. Each app's page title version must equal its PAL_APP_VERSION, and pal-shared.js's own VERSION must equal the newest version named in its comments.
for f in *.html; do
  tv=$(grep -o -m1 "<title>[^<]*" "$f" | grep -o "v[0-9][0-9.]*" | head -1 | tr -d v)
  av=$(grep -o "PAL_APP_VERSION *= *'[0-9.]*'" "$f" | head -1 | grep -o "[0-9][0-9.]*")
  if [ -n "$tv" ] && [ -n "$av" ] && [ "$tv" != "$av" ]; then say "$f title is v$tv but PAL_APP_VERSION is $av"; fi
done
sv=$(grep -o "api.VERSION = '[0-9.]*'" pal-shared.js | grep -o "[0-9][0-9.]*")
nv=$(grep -oE "(//|/\*) [0-9]+\.[0-9]+\.[0-9]+" pal-shared.js | grep -oE "[0-9.]+$" | sort -V | tail -1)
[ "$sv" = "$nv" ] || say "pal-shared.js VERSION is $sv but its comments name $nv as the newest"

# 5. No conflict markers in any shipped file.
grep -l '^<<<<<<< \|^>>>>>>> ' *.html *.js 2>/dev/null | while read -r f; do echo "CHECK FAILED: conflict markers in $f"; done | grep . && fail=1

[ "$fail" = 0 ] && echo "release checks passed (launcher v$lv, changelog $size bytes)"
exit $fail
