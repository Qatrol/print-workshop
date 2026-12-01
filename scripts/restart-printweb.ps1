# PrintWeb: restart the service (kill current listener, start the scheduled task).
# Task name and port are read from data\service.json written by the installer;
# -TaskName and -Port override them.
# ASCII-only on purpose: Windows PowerShell 5.1 reads UTF-8 without BOM as ANSI.
param(
  [string]$TaskName = '',
  [int]$Port = 0,
  [string]$ServiceDir = ''
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'service-common.ps1')

if (-not $ServiceDir) {
  $ServiceDir = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
}
$svc = $ServiceDir.TrimEnd('\')
$conf = Read-ServiceConfig $svc
if (-not $TaskName) {
  if ($conf -and $conf.taskName) { $TaskName = [string]$conf.taskName } else { $TaskName = 'PrintWeb' }
}
if ($Port -le 0) {
  if ($conf -and $conf.port) { $Port = [int]$conf.port } else { $Port = 8090 }
}

Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
Stop-ServiceProcesses -ServiceDir $svc -Port $Port | Out-Null
Start-ScheduledTask -TaskName $TaskName

$ok = $false
for ($i = 0; $i -lt 20; $i++) {
  Start-Sleep -Seconds 1
  try {
    $status = Invoke-RestMethod ('http://127.0.0.1:' + $Port + '/api/health') -TimeoutSec 2
    if ($status.ok) { $ok = $true; break }
  } catch { }
}
if ($ok) {
  Write-Output 'Health: OK'
} else {
  Write-Output 'Health check failed after 20 attempts'
}
