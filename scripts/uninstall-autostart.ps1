# PrintWeb: remove the scheduled task and firewall rules created by the installer.
# Files and settings stay in place; delete the service folder manually.
# Task name and port are read from data\service.json written by the installer.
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
Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue

$managed = @(
  ('PrintWeb ' + $Port),
  'PrintWeb 8090',
  'PrintWeb AirPrint 631',
  'PrintWeb mDNS 5353',
  'PrintWeb LO outbound block (soffice.exe)',
  'PrintWeb LO outbound block (soffice.bin)'
)
Remove-NetFirewallRule -DisplayName $managed -ErrorAction SilentlyContinue

Write-Output ('Autostart removed: task ' + $TaskName + ', firewall rules for port ' + $Port)
