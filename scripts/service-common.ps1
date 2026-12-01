# Shared helpers for the PrintWeb scripts. Dot-source from a script in scripts\.
# ASCII-only on purpose: Windows PowerShell 5.1 reads UTF-8 without BOM as ANSI.

function Read-ServiceConfig {
  # Installer saves port and task name in data\service.json; the other scripts
  # pick them up so an install on -Port 8080 works without extra flags.
  param([string]$ServiceDir)
  $conf = Join-Path $ServiceDir 'data\service.json'
  if (Test-Path $conf) {
    try { return Get-Content $conf -Raw | ConvertFrom-Json } catch { return $null }
  }
  return $null
}

function Write-ServiceConfig {
  param([string]$ServiceDir, [int]$Port, [string]$TaskName)
  $dir = Join-Path $ServiceDir 'data'
  New-Item -ItemType Directory -Force $dir | Out-Null
  [pscustomobject]@{ port = $Port; taskName = $TaskName; serviceDir = $ServiceDir } |
    ConvertTo-Json | Set-Content -Path (Join-Path $dir 'service.json') -Encoding UTF8
}

function Stop-ServiceProcesses {
  # The child node process outlives Stop-ScheduledTask, so it is found by the
  # command line pointing at this service folder. A process that only happens
  # to hold the same port is not touched.
  param([string]$ServiceDir, [int]$Port)
  $procs = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue)
  $targets = @($procs | Where-Object {
    $_.CommandLine -and $_.CommandLine -like ('*' + $ServiceDir + '\server.js*')
  })
  if (-not $targets -and $Port -gt 0) {
    $listener = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue |
      Select-Object -First 1
    if ($listener) {
      $targets = @($procs | Where-Object {
        $_.ProcessId -eq $listener.OwningProcess -and $_.CommandLine -and $_.CommandLine -like '*server.js*'
      })
    }
  }
  foreach ($p in $targets) {
    Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
  }
  return $targets.Count
}

function Protect-ServiceDir {
  # The service runs as SYSTEM at boot and loads code from this folder. Only
  # SYSTEM and Administrators may write; Users get read and execute, so a
  # local non-admin user cannot swap server.js, the VBS or a portable binary.
  param([string]$ServiceDir)
  & icacls $ServiceDir '/inheritance:r' `
    '/grant:r' '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-32-545:(OI)(CI)RX' | Out-Null
  if ($LASTEXITCODE -ne 0) {
    Write-Warning "icacls failed with code $LASTEXITCODE for $ServiceDir"
  }
}
