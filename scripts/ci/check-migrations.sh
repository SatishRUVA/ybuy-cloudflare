#!/usr/bin/env bash
# Fails if a pull request edits, renames or deletes an existing migration, or adds a migration
# whose version is not newer than the newest migration on the base branch.
set -euo pipefail
base="${1:?base ref, e.g. origin/main}"
dir="supabase/migrations"

changed=$(git diff --name-status "$base"...HEAD -- "$dir" || true)
bad=$(echo "$changed" | awk '$1 !~ /^A/ && NF' || true)
if [ -n "$bad" ]; then
  echo "Existing migrations must never change. Add a new migration instead:"
  echo "$bad"
  exit 1
fi

latest_base=$(git ls-tree --name-only "$base" "$dir/" | sed -n 's#.*/\([0-9]\{14\}\)_.*#\1#p' | sort | tail -1)
added=$(echo "$changed" | awk '$1 ~ /^A/ {print $2}' | sed -n 's#.*/\([0-9]\{14\}\)_.*#\1#p' | sort)
for v in $added; do
  if [ -n "$latest_base" ] && [ "$v" -le "$latest_base" ]; then
    echo "Migration $v is not newer than the latest on $base ($latest_base). Rename it to a later timestamp."
    exit 1
  fi
done
echo "Migration rules OK (latest on base: ${latest_base:-none}; added: ${added:-none})."
