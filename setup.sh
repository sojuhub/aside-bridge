#!/bin/bash
set -eu
cd "$(dirname "$0")"
if ! command -v node >/dev/null; then
  echo 'Required: install Node.js 24 LTS from https://nodejs.org/en/download then reopen Terminal.'
  if ! command -v aside >/dev/null; then echo 'Required: install the CLI via Aside > Settings > Developers.'; fi
  exit 1
fi
exec node install.mjs "$@"
