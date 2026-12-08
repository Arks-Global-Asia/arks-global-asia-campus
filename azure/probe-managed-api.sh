#!/usr/bin/env bash
set -euo pipefail
set +x

rg=rg-arks-student-portal
app=arks-studentportal
subscription=a23b413f-dbe1-4a62-a9f9-62a6327fae00
expected=yellow-tree-0ceb4a400.3.azurestaticapps.net
env_name=apiprobe
host=$(az staticwebapp show -g "$rg" -n "$app" --subscription "$subscription" --query defaultHostname -o tsv)
if [[ "$host" != "$expected" ]]; then
  echo "The selected Azure app does not match the campus hostname." >&2
  exit 1
fi

az staticwebapp show -g "$rg" -n "$app" --subscription "$subscription" \
  --query '{name:name,region:location,plan:sku.name}' -o json
az staticwebapp environment show -g "$rg" -n "$app" --subscription "$subscription" \
  --environment-name default --query '{name:name,status:status,hostname:hostname,lastUpdated:lastUpdatedOn}' -o json

probe=$(mktemp -d)
mkdir -p "$probe/site" "$probe/api/status"
printf '%s\n' '<!doctype html><title>Managed API probe</title><p>Managed API probe</p>' > "$probe/site/index.html"
printf '%s\n' '{"platform":{"apiRuntime":"node:22"}}' > "$probe/site/staticwebapp.config.json"
printf '%s\n' '{"version":"2.0"}' > "$probe/api/host.json"
printf '%s\n' '{"name":"arks-managed-api-probe","version":"1.0.0","private":true}' > "$probe/api/package.json"
cat > "$probe/api/status/function.json" <<'JSON'
{"bindings":[{"authLevel":"anonymous","type":"httpTrigger","direction":"in","name":"req","methods":["get"],"route":"status"},{"type":"http","direction":"out","name":"res"}]}
JSON
cat > "$probe/api/status/index.js" <<'JS'
module.exports = async function (context) {
  context.res = { status: 200, headers: { "Content-Type": "application/json" }, body: '{"managed_api_probe":true}' };
};
JS

(
  cd "$probe"
  export SWA_CLI_DEPLOYMENT_TOKEN
  SWA_CLI_DEPLOYMENT_TOKEN=$(az staticwebapp secrets list -g "$rg" -n "$app" \
    --subscription "$subscription" --query properties.apiKey -o tsv)
  test -n "$SWA_CLI_DEPLOYMENT_TOKEN"
  npx --yes --package @azure/static-web-apps-cli@2.1.0 swa deploy ./site \
    --api-location ./api --api-language node --api-version 22 --env "$env_name"
)

preview_host=$(az staticwebapp environment show -g "$rg" -n "$app" --subscription "$subscription" \
  --environment-name "$env_name" --query hostname -o tsv)
if [[ ! "$preview_host" =~ ^[a-z0-9.-]+\.azurestaticapps\.net$ || "$preview_host" == "$host" ]]; then
  echo "Expected a preview hostname distinct from production." >&2
  exit 1
fi
for (( attempt=1; attempt<=10; attempt++ )); do
  if body=$(curl -fsS --max-time 8 "https://$preview_host/api/status") &&
     jq -e '.managed_api_probe == true' <<< "$body" >/dev/null 2>&1; then
    printf 'Managed API preview is healthy: %s\n' "$preview_host"
    exit 0
  fi
  if (( attempt < 10 )); then sleep 5; fi
done
echo "Preview deployed but the managed API probe did not respond successfully." >&2
exit 1
