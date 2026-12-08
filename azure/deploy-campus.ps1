#Requires -Version 7.0
param([Parameter(Mandatory)][string]$Release)

$ErrorActionPreference = 'Stop'
$subscription = '0d60d5f9-9819-4e47-a2fd-f3d2f11dc068'
$app = 'arks-studentportal-mig'
$azureHost = 'mango-river-0e1177300.3.azurestaticapps.net'
$domain = 'student-portal.arksglobalasia.cloud'
$target = @('-g', 'rg-arks-student-portal', '-n', $app, '--subscription', $subscription, '--only-show-errors')
$workerTarget = @('-g', 'rg-arks-drive-automation', '-n', 'arks-drive-d649a759ed-mig', '--subscription', $subscription, '--only-show-errors')
$releasePath = (Resolve-Path -LiteralPath $Release).Path

$site = az staticwebapp show @target --query '{hostname:defaultHostname,domains:customDomains}' -o json | ConvertFrom-Json
if ($LASTEXITCODE -ne 0 -or $site.hostname -ne $azureHost -or $domain -notin $site.domains) {
    throw 'Could not verify the production Static Web App and its custom domain.'
}
$workerResource = "/subscriptions/$subscription/resourceGroups/rg-arks-drive-automation/providers/Microsoft.Web/sites/arks-drive-d649a759ed-mig"
$worker = az rest --method get --url "https://management.azure.com${workerResource}?api-version=2025-05-01" --only-show-errors --query '{kind:kind,hostname:properties.defaultHostName}' -o json | ConvertFrom-Json
if ($LASTEXITCODE -ne 0 -or $worker.kind -notlike 'functionapp*' -or
    $worker.hostname -ne 'arks-drive-d649a759ed-mig.azurewebsites.net') {
    throw 'Could not verify the production assessment worker.'
}

$bundle = [regex]::Match((Get-Content -Raw (Join-Path $releasePath 'client/index.html')), '/assets/index-[\w-]+\.js').Value
if (-not $bundle) { throw 'The release is missing its frontend bundle.' }
$workerZip = Join-Path $releasePath 'worker.zip'
Compress-Archive -Path (Join-Path $releasePath 'worker/*') -DestinationPath $workerZip -Force

Push-Location $releasePath
try {
    $env:SWA_CLI_DEPLOYMENT_TOKEN = az staticwebapp secrets list @target --query properties.apiKey -o tsv
    if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($env:SWA_CLI_DEPLOYMENT_TOKEN)) {
        throw 'Could not retrieve the Static Web Apps deployment token.'
    }
    if ($env:GITHUB_ACTIONS -eq 'true') { Write-Output "::add-mask::$env:SWA_CLI_DEPLOYMENT_TOKEN" }
    npx.cmd --yes --package @azure/static-web-apps-cli@2.1.0 swa deploy ./client --api-location ./api --swa-config-location ./client --api-language node --api-version 22 --env production
    if ($LASTEXITCODE -ne 0) { throw 'Portal deployment failed before the assessment worker update.' }
} finally {
    Remove-Item Env:SWA_CLI_DEPLOYMENT_TOKEN -ErrorAction SilentlyContinue
    Pop-Location
}

function Confirm-Portal([string]$PortalHost) {
    for ($attempt = 1; $attempt -le 12; $attempt++) {
        try {
            $query = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
            $page = Invoke-WebRequest -SkipHttpErrorCheck -TimeoutSec 8 "https://$PortalHost/?release_check=$query"
            $auth = Invoke-WebRequest -SkipHttpErrorCheck -TimeoutSec 8 "https://$PortalHost/api/auth/config?release_check=$query"
            $bootstrap = Invoke-WebRequest -SkipHttpErrorCheck -TimeoutSec 8 "https://$PortalHost/api/bootstrap?release_check=$query"
            if ($page.StatusCode -eq 200 -and $page.Content.Contains($bundle) -and
                $auth.StatusCode -eq 200 -and ($auth.Content | ConvertFrom-Json).google_ready -eq $true -and
                $bootstrap.StatusCode -eq 401 -and ($bootstrap.Content | ConvertFrom-Json).error) {
                Write-Host "Verified the new portal bundle and sign-in API at $PortalHost."
                return
            }
        } catch {
            Write-Host "Health check is waiting for $PortalHost."
        }
        if ($attempt -lt 12) { Start-Sleep -Seconds 5 }
    }
    throw "The portal health check failed at $PortalHost. Review the deployment before updating the assessment worker."
}

Confirm-Portal $azureHost
Confirm-Portal $domain
az functionapp deployment source config-zip @workerTarget --src $workerZip --build-remote true -o none
if ($LASTEXITCODE -ne 0) { throw 'The portal passed its checks. Azure rejected the assessment worker deployment.' }
Write-Host 'Production portal and assessment worker deployment completed.'
