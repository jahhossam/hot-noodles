#!/usr/bin/env bash
set -euo pipefail

if compgen -G 'supabase/migrations/*_view_once_state_machine.sql' >/dev/null; then
  echo "View Once migration already exists; nothing to generate."
  exit 0
fi

: "${GITHUB_REF_NAME:?This generator must run from a branch push event}"
: "${GITHUB_TOKEN:?GITHUB_TOKEN is required to commit the generated migration}"

supabase --version
supabase migration --help >/dev/null
supabase migration new view_once_state_machine

migration_file="$(find supabase/migrations -maxdepth 1 -type f -name '*_view_once_state_machine.sql' -print -quit)"
if [[ -z "$migration_file" ]]; then
  echo "Supabase CLI did not create the expected migration file." >&2
  exit 1
fi

cp private-media-local-poc/sql/view_once_state_machine.sql "$migration_file"
test -s "$migration_file"

git config user.name "github-actions[bot]"
git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
git add "$migration_file"
git commit -m "Add durable View Once state migration"
git push origin "HEAD:${GITHUB_REF_NAME}"

echo "Generated and committed $migration_file using supabase migration new."
