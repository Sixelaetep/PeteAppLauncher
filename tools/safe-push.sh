#!/usr/bin/env bash
# Safe push to main for parallel threads. Never force-pushes, never overwrites shared files.
# Usage: commit only YOUR files first, then run tools/safe-push.sh
set -eu
cd "$(dirname "$0")/.."
for i in 1 2 3 4 5; do
  git fetch -q origin main
  # replay my commits on top of the newest main (changelog/index edits merge by line, not by file)
  git rebase origin/main || { echo "Rebase conflict (likely the changelog or index.html): resolve by keeping BOTH sides, then git rebase --continue and rerun."; exit 1; }
  tools/make-versions.sh
  if ! git diff --quiet -- versions.json 2>/dev/null || [ -n "$(git ls-files --others --exclude-standard versions.json)" ]; then git add versions.json; git commit -qm "Update versions.json"; fi
  tools/check-release.sh || { echo "Fix the failure above, amend your commit, rerun."; exit 1; }
  if git push origin HEAD:main; then echo "pushed"; exit 0; fi
  echo "main moved, retrying ($i/5)"; sleep 2
done
exit 1
