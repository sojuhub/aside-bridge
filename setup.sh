#!/bin/bash
set +x
set -euo pipefail
cd "$(dirname "$0")"
command -v node >/dev/null && node -e 'process.exit(Number(process.versions.node.split(".")[0])>=24?0:1)' || { echo 'Install Node.js 24+ first.'; exit 1; }
binary=$(command -v aside) || { echo 'Install the Aside CLI from Settings > Developers and add it to PATH.'; exit 1; }
read -r -p 'Local Aside account (e.g. u0, verify first): ' account
read -r -s -p 'Dedicated BotFather token (hidden): ' secret
echo
printf '%s' "$secret" | node bridge.mjs setup "$binary" "$account"
unset secret
