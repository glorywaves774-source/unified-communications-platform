# UCP local verification runner, candidate v13 (Windows PowerShell 5.1+ / PowerShell 7+).
# Requires Docker Desktop running. NOTE: this v13 script was written and reviewed but has
# not yet been executed on Windows; the identical command sequence was executed on Linux
# (see V13_VERIFICATION_REPORT.md).
# Run from the repository root in a disposable test checkout, never on production.
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$repoRoot = (Get-Location).Path
$packageJsonPath = Join-Path $repoRoot 'package.json'
if (-not (Test-Path $packageJsonPath)) {
    throw 'Run this script from the UCP repository root (package.json was not found).'
}
$evidenceDir = Join-Path $repoRoot 'tests/m11-final-gate/local-evidence'
New-Item -ItemType Directory -Force -Path $evidenceDir | Out-Null
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$logPath = Join-Path $evidenceDir "local-gates-$stamp.log"
$summaryPath = Join-Path $evidenceDir "local-gates-$stamp-summary.json"
$results = [System.Collections.Generic.List[object]]::new()
$transcriptStarted = $false

function Invoke-Gate([string]$Name, [string]$Command, [string[]]$Arguments) {
    Write-Host "`n===== $Name =====" -ForegroundColor Cyan
    $started = Get-Date
    $exitCode = 0
    try {
        & $Command @Arguments
        if ($null -ne $LASTEXITCODE) { $exitCode = [int]$LASTEXITCODE }
    }
    catch {
        $exitCode = 9009
        $results.Add([pscustomobject]@{
            gate = $Name; status = 'FAILED'; exitCode = $exitCode
            startedAt = $started.ToString('o'); finishedAt = (Get-Date).ToString('o')
            detail = $_.Exception.Message
        })
        throw
    }
    $status = if ($exitCode -eq 0) { 'PASSED' } else { 'FAILED' }
    $results.Add([pscustomobject]@{
        gate = $Name; status = $status; exitCode = $exitCode
        startedAt = $started.ToString('o'); finishedAt = (Get-Date).ToString('o')
        detail = ($Command + ' ' + ($Arguments -join ' '))
    })
    Write-Host "$Name exit code: $exitCode"
    if ($exitCode -ne 0) { throw "$Name failed with exit code $exitCode. See $logPath" }
}

try {
    Start-Transcript -Path $logPath -Force | Out-Null
    $transcriptStarted = $true
    Write-Host "Repository: $repoRoot"
    Write-Host "Evidence log: $logPath"
    Invoke-Gate 'Node version' 'node' @('--version')
    Invoke-Gate 'npm version' 'npm' @('--version')
    Invoke-Gate 'Docker available' 'docker' @('version','--format','{{.Server.Version}}')

    $envPath = Join-Path $repoRoot '.env'
    if (-not (Test-Path $envPath)) { Copy-Item (Join-Path $repoRoot '.env.example') $envPath; Write-Host 'Created .env from .env.example (local dev values).' }

    Invoke-Gate 'Start PostgreSQL and Redis (docker compose up -d)' 'docker' @('compose','up','-d')
    Write-Host 'Waiting for PostgreSQL health check...'
    $healthy = $false
    for ($i = 0; $i -lt 60; $i++) {
        $state = (& docker inspect --format '{{.State.Health.Status}}' ucp-postgres 2>$null)
        if ($state -eq 'healthy') { $healthy = $true; break }
        Start-Sleep -Seconds 2
    }
    if (-not $healthy) { throw 'PostgreSQL container did not become healthy within 120 seconds.' }
    $results.Add([pscustomobject]@{ gate = 'PostgreSQL healthy'; status = 'PASSED'; exitCode = 0
        startedAt = (Get-Date).ToString('o'); finishedAt = (Get-Date).ToString('o'); detail = 'ucp-postgres health=healthy' })

    # v13: the lockfile is committed. Verify it; never regenerate it here.
    $lockPath = Join-Path $repoRoot 'package-lock.json'
    if (-not (Test-Path $lockPath)) { throw 'package-lock.json is missing from the package. Do not regenerate it in a verification run.' }
    $lock = Get-Content -Raw $lockPath | ConvertFrom-Json
    if ($lock.lockfileVersion -lt 2) { throw "Unexpected lockfileVersion: $($lock.lockfileVersion)." }
    if (-not $lock.packages) { throw 'package-lock.json has no packages map; refusing to continue.' }
    $results.Add([pscustomobject]@{
        gate = 'Committed lockfile structure'; status = 'PASSED'; exitCode = 0
        startedAt = (Get-Date).ToString('o'); finishedAt = (Get-Date).ToString('o')
        detail = "lockfileVersion=$($lock.lockfileVersion); package entries=$($lock.packages.PSObject.Properties.Count)"
    })

    Invoke-Gate 'Clean install (npm ci)' 'npm' @('ci','--no-audit','--no-fund')
    Invoke-Gate 'Typecheck' 'npm' @('run','typecheck')
    Invoke-Gate 'Migrate + harden roles + database security checks (npm run db:setup)' 'npm' @('run','db:setup')
    Invoke-Gate 'Unit and integration tests' 'npm' @('test')
    Invoke-Gate 'Production build' 'npm' @('run','build')

    $finalStatus = 'PASSED'
    Write-Host "`nLocal gates completed (install, typecheck, database security, tests, build). Preserve the log and summary for review." -ForegroundColor Green
}
catch {
    $finalStatus = 'BLOCKED_OR_FAILED'
    Write-Error $_
    Write-Host "Gate sequence stopped. Later gates were not run. Log: $logPath" -ForegroundColor Red
}
finally {
    $summary = [pscustomobject]@{
        candidate = 'UCP M11 Candidate v13'
        overallStatus = $finalStatus
        repository = $repoRoot
        generatedAt = (Get-Date).ToString('o')
        results = @($results)
        note = 'A PASSED local run is local evidence only; it is not penetration-test, production disaster-recovery, regulatory, or production approval.'
    }
    $summary | ConvertTo-Json -Depth 8 | Set-Content -Encoding UTF8 $summaryPath
    if ($transcriptStarted) { Stop-Transcript | Out-Null }
    Write-Host "Summary: $summaryPath"
}
if ($finalStatus -ne 'PASSED') { exit 1 }
exit 0
