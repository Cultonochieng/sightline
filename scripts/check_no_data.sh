#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

PATTERN='\.(zst|jsonl|parquet|sqlite|duckdb|map)$|stl-hackathon-2026-grid-starter|web/public/data/real|/\.env|^\.env|AGENTS\.md|CLAUDE\.md|\.junie/|\.air/'

if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  TRACKED_HITS="$(git ls-files | grep -Ei "$PATTERN" || true)"
  if [ -n "$TRACKED_HITS" ]; then
    echo "FAIL: Forbidden tracked files found:"
    echo "$TRACKED_HITS"
    exit 1
  fi

  if git rev-parse --verify HEAD >/dev/null 2>&1; then
    HISTORY_HITS="$(git log --all --pretty=format: --name-only | grep -Ei "$PATTERN" | sort -u || true)"
    if [ -n "$HISTORY_HITS" ]; then
      echo "FAIL: Forbidden files found in git history:"
      echo "$HISTORY_HITS"
      exit 1
    fi
  fi
fi

STAGED_OR_LOCAL="$(find . -maxdepth 4 -not -path './.git/*' -not -path './target/*' -not -path './web/node_modules/*' -not -path './out/*' -not -path './.venv/*' | grep -Ei '\.(zst|jsonl|parquet|sqlite|duckdb)$|stl-hackathon-2026-grid-starter|/\.env' || true)"
if [ -n "$STAGED_OR_LOCAL" ]; then
  echo "FAIL: Raw data or secret files inside repo tree:"
  echo "$STAGED_OR_LOCAL"
  exit 1
fi

echo "OK: Zero GRID raw data files, secrets, sourcemaps, or forbidden artifacts found."
