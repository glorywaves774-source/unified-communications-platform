#!/usr/bin/env bash
set -euo pipefail
: "${UCP_BASE_URL:?Set UCP_BASE_URL, e.g. https://api.example.com}"
health="$(curl --fail --silent --show-error --max-time 10 "$UCP_BASE_URL/health")"
ready_file="$(mktemp)"
trap 'rm -f "$ready_file"' EXIT
ready_code="$(curl --silent --output "$ready_file" --write-out '%{http_code}' --max-time 10 "$UCP_BASE_URL/ready")"
cat "$ready_file"
if [[ "$ready_code" != "200" ]]; then echo "Readiness check failed (HTTP $ready_code)" >&2; exit 1; fi
printf '%s\n' "$health"
