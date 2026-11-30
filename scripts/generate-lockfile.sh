#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

if ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
  echo "Node.js and npm are required." >&2
  exit 1
fi

node -e 'const [a,b]=process.versions.node.split(".").map(Number); if (a < 20) { console.error("Node.js 20 or newer is required."); process.exit(1); }'

if [[ -f package-lock.json ]]; then
  echo "package-lock.json already exists; refusing to overwrite it." >&2
  exit 1
fi

# Resolve the full workspace dependency graph against the configured npm registry.
# This must run in an environment with registry access; never synthesize lock data.
npm install --package-lock-only --ignore-scripts --no-audit --no-fund

if [[ ! -s package-lock.json ]]; then
  echo "npm did not create a valid package-lock.json." >&2
  exit 1
fi

node -e 'const p=require("./package-lock.json"); if (p.lockfileVersion < 2 || !p.packages || !p.packages[""]) process.exit(1); console.log(`Generated lockfile v${p.lockfileVersion} for ${Object.keys(p.packages).length} package entries.`)'
echo "Next: inspect and commit package-lock.json, then run npm ci, npm run typecheck, npm test, and npm run build."
