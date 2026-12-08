#!/usr/bin/env bash
set -euo pipefail

portal=${1%/}
bundle=$2
attempt_limit=${ARKS_VERIFY_ATTEMPTS:-12}
pause=${ARKS_VERIFY_DELAY:-5}
tmp=$(mktemp -d)
trap 'rm -f "$tmp/page" "$tmp/config" "$tmp/bootstrap"; rmdir "$tmp"' EXIT

for ((attempt=1; attempt<=attempt_limit; attempt++)); do
  nonce=$(date +%s)-$attempt
  page_code=$(curl -sS --max-time 8 -o "$tmp/page" -w '%{http_code}' "$portal/?release_check=$nonce") || page_code=000
  config_code=$(curl -sS --max-time 8 -o "$tmp/config" -w '%{http_code}' "$portal/api/auth/config?release_check=$nonce") || config_code=000
  bootstrap_code=$(curl -sS --max-time 8 -o "$tmp/bootstrap" -w '%{http_code}' "$portal/api/bootstrap?release_check=$nonce") || bootstrap_code=000
  if [[ "$page_code" == 200 && "$config_code" == 200 && "$bootstrap_code" == 401 ]] &&
     grep -Fq "$bundle" "$tmp/page" &&
     jq -e '.google_ready == true' "$tmp/config" > /dev/null 2>&1 &&
     jq -e '.error | type == "string"' "$tmp/bootstrap" > /dev/null 2>&1; then
    printf 'Verified %s: frontend %s, Google sign-in configured, unauthenticated bootstrap returns JSON 401.\n' "$portal" "$bundle"
    exit 0
  fi
  printf 'Waiting for %s: homepage %s, auth config %s, bootstrap %s\n' "$portal" "$page_code" "$config_code" "$bootstrap_code"
  if (( attempt < attempt_limit )); then sleep "$pause"; fi
done

printf 'Release API verification failed for %s. Check the Static Web App managed API logs.\n' "$portal" >&2
exit 1
