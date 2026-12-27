#!/usr/bin/env bash
set -euo pipefail

# Publishes docs/wiki/*.md to the GitHub Wiki repository.
# Note: GitHub lazily initializes the .wiki.git repo after you save the first page once
# in the web UI: https://github.com/QuanBlue/infraplot/wiki/_new
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WIKI_URL="${1:-https://github.com/QuanBlue/infraplot.wiki.git}"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

git clone "$WIKI_URL" "$TMP_DIR/wiki"
cp "$SCRIPT_DIR"/*.md "$TMP_DIR/wiki/"
cd "$TMP_DIR/wiki"
git add -A
if git diff --cached --quiet; then
  echo "Wiki is already up to date."
  exit 0
fi
git commit -m "docs(wiki): sync InfraPlot wiki pages"
git push origin HEAD
echo "Published wiki pages to $WIKI_URL"
