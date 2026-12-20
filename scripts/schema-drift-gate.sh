#!/usr/bin/env bash
# Deploy gate: schema-drift-gate.sh before|after <env-file>. Read-only; see check-schema-drift.ts.
# Reads only DATABASE_URL from the env file and never prints it.
set -Eeuo pipefail
cd "$(dirname "$0")/.."
DATABASE_URL="$(node -e 'const r=require("dotenv").parse(require("fs").readFileSync(process.argv[1]));process.stdout.write(r.DATABASE_URL||"")' "$2")"
export DATABASE_URL
exec node_modules/.bin/tsx scripts/check-schema-drift.ts "--phase=$1"
