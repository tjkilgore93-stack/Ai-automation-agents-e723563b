# Hyperfya Windows development-environment audit
# Read-only host inspection plus one JSON report write. No provisioning/remediation.
[CmdletBinding()]
param(
  [switch]$Watch,
  [ValidateRange(15, 3600)][int]$IntervalSeconds = 300,
  [string]$ReportPath = (Join-Path $env:LOCALAPPDATA "Hyperfya\dev-environment-audit.json")
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

function Get-MajorVersion {
  param([AllowNull()][string]$VersionText)
  if ($VersionText -match "^v?(\d+)\.") { return [int]$Matches[1] }
  return $null
}

function Invoke-WslAppCheck {
  param([string]$WslPath, [string]$RelativePath, [int]$MinimumNodeMajor)
  $appPath = $WslPath.TrimEnd("/") + "/" + $RelativePath
  $quotedPath = "'" + $appPath.Replace("'", "'\''") + "'"
  $command = "cd $quotedPath || exit 31; node --version 2>/dev/null || echo MISSING_NODE; npm --version 2>/dev/null || echo MISSING_NPM"
  $output = @(& $script:WslExecutable --exec sh -lc $command 2>$null)
  $lines = @($output | ForEach-Object { "$_".Trim() } | Where-Object { $_ })
  $nodeVersion = $lines | Where-Object { $_ -match "^v?\d+\.\d+\.\d+$" } | Select-Object -First 1
  $npmVersion = $lines | Where-Object { $_ -match "^\d+\.\d+\.\d+$" } | Select-Object -First 1
  $nodeMajor = Get-MajorVersion -VersionText $nodeVersion
  $nodeOk = $null -ne $nodeMajor -and $nodeMajor -ge $MinimumNodeMajor
  $npmOk = $null -ne $npmVersion
  [pscustomobject]@{
    name = $RelativePath
    path = $appPath
    nodeVersion = if ($nodeVersion) { $nodeVersion } else { $null }
    nodeMinimumMajor = $MinimumNodeMajor
    nodeOk = $nodeOk
    npmVersion = if ($npmVersion) { $npmVersion } else { $null }
    npmAvailable = $npmOk
    ok = $nodeOk -and $npmOk
    detail = if (-not $nodeVersion) { "Node.js not found or app path unavailable" } elseif (-not $nodeOk) { "Node.js $MinimumNodeMajor or newer required" } elseif (-not $npmOk) { "npm not found" } else { "Node.js and npm detected" }
  }
}

function Invoke-HyperfyaEnvironmentAudit {
  $os = Get-CimInstance -ClassName Win32_OperatingSystem
  $cpu = Get-CimInstance -ClassName Win32_Processor | Select-Object -First 1
  $architectureValue = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
  $architecture = switch -Regex ($architectureValue) {
    "^(AMD64|x86_64)$" { "X64"; break }
    "^(ARM64|AARCH64)$" { "Arm64"; break }
    default { $architectureValue }
  }
  $architectureOk = $architecture -in @("X64", "Arm64")
  $architectureHint = switch ($architecture) {
    "Arm64" { "Use Windows ARM64-compatible tools and packages." }
    "X64" { "Use Windows x64-compatible tools and packages; do not use ARM64-only archives." }
    default { "Unknown or unsupported architecture: $architecture. Do not guess package architecture." }
  }

  $terminalPath = $null
  $terminalCommand = Get-Command WindowsTerminal.exe -ErrorAction SilentlyContinue
  if (-not $terminalCommand) { $terminalCommand = Get-Command wt.exe -ErrorAction SilentlyContinue }
  if ($terminalCommand) {
    $terminalPath = $terminalCommand.Source
  } else {
    $portableRoot = Join-Path $env:LOCALAPPDATA "Hyperfya\Tools\WindowsTerminal"
    if (Test-Path -LiteralPath $portableRoot) {
      $portableExecutable = Get-ChildItem -LiteralPath $portableRoot -Filter "WindowsTerminal.exe" -File -Recurse | Select-Object -First 1
      if ($portableExecutable) { $terminalPath = $portableExecutable.FullName }
    }
  }

  $wslCommand = Get-Command wsl.exe -ErrorAction SilentlyContinue
  $script:WslExecutable = if ($wslCommand) { $wslCommand.Source } else { $null }
  $wslAvailable = [bool]$script:WslExecutable
  $wslStatus = "wsl.exe not found"
  $distributionNames = @()
  $appChecks = @()
  $repoPathReachable = $false

  if ($wslAvailable) {
    $wslStatus = (& $script:WslExecutable --status 2>&1 | Out-String).Trim()
    $distributionOutput = @(& $script:WslExecutable --list --quiet 2>$null)
    $distributionNames = @($distributionOutput | ForEach-Object { ("$_" -replace [char]0, "").Trim() } | Where-Object { $_ })
    $repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "../..")).Path
    $linuxRepoPath = (& $script:WslExecutable --exec wslpath -u $repoRoot 2>$null | Out-String).Trim()
    if ($linuxRepoPath) {
      $quotedRepoPath = "'" + $linuxRepoPath.Replace("'", "'\''") + "'"
      $null = & $script:WslExecutable --exec sh -lc "test -d $quotedRepoPath" 2>$null
      $repoPathReachable = ($LASTEXITCODE -eq 0)
      if ($repoPathReachable) {
        $appChecks += Invoke-WslAppCheck -WslPath $linuxRepoPath -RelativePath "." -MinimumNodeMajor 20
        $appChecks += Invoke-WslAppCheck -WslPath $linuxRepoPath -RelativePath "apps/auth" -MinimumNodeMajor 22
      }
    }
  }

  $checks = @(
    [pscustomobject]@{ name = "Windows architecture"; ok = $architectureOk; detail = "$architecture; $architectureHint" },
    [pscustomobject]@{ name = "Windows Terminal"; ok = [bool]$terminalPath; detail = if ($terminalPath) { $terminalPath } else { "Not found in PATH or Hyperfya portable tools directory" } },
    [pscustomobject]@{ name = "WSL"; ok = $wslAvailable; detail = $wslStatus },
    [pscustomobject]@{ name = "WSL distribution"; ok = ($distributionNames.Count -gt 0); detail = if ($distributionNames.Count) { $distributionNames -join ", " } else { "No installed WSL distributions detected" } },
    [pscustomobject]@{ name = "Repository path in WSL"; ok = $repoPathReachable; detail = if ($repoPathReachable) { "This checkout is reachable from the default WSL distribution" } else { "Could not access this checkout from the default WSL distribution" } }
  )
  foreach ($app in $appChecks) {
    $checks += [pscustomobject]@{ name = "$($app.name) Node/npm"; ok = $app.ok; detail = "$($app.detail); node=$($app.nodeVersion); npm=$($app.npmVersion); minimumNodeMajor=$($app.nodeMinimumMajor)" }
  }

  $result = [pscustomobject]@{
    schemaVersion = 1
    checkedAtUtc = [DateTime]::UtcNow.ToString("o")
    machine = $env:COMPUTERNAME
    os = $os.Caption
    osVersion = $os.Version
    osBuild = $os.BuildNumber
    osArchitecture = $architecture
    processor = $cpu.Name
    processorArchitecture = $cpu.Architecture
    terminalArchitectureHint = $architectureHint
    wslDistributions = $distributionNames
    applications = $appChecks
    checks = $checks
    passed = @($checks | Where-Object ok).Count
    failed = @($checks | Where-Object { -not $_.ok }).Count
  }

  # The JSON report is the audit's only intended filesystem change.
  $directory = Split-Path -Parent $ReportPath
  if ($directory -and -not (Test-Path -LiteralPath $directory)) { New-Item -ItemType Directory -Path $directory -Force | Out-Null }
  $result | ConvertTo-Json -Depth 7 | Set-Content -LiteralPath $ReportPath -Encoding UTF8

  Write-Host ""
  Write-Host "Hyperfya development-environment audit: $($result.checkedAtUtc)" -ForegroundColor Cyan
  foreach ($check in $checks) {
    $symbol = if ($check.ok) { "[PASS]" } else { "[ACTION]" }
    $color = if ($check.ok) { "Green" } else { "Yellow" }
    Write-Host "$symbol $($check.name): $($check.detail)" -ForegroundColor $color
  }
  Write-Host "Summary: $($result.passed) passed, $($result.failed) need attention."
  Write-Host "Report: $ReportPath"
}

do {
  Invoke-HyperfyaEnvironmentAudit
  if ($Watch) {
    Write-Host "Next audit in $IntervalSeconds seconds. Press Ctrl+C to stop." -ForegroundColor DarkGray
    Start-Sleep -Seconds $IntervalSeconds
  }
} while ($Watch)
