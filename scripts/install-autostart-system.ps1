# PrintWeb: install hidden system-wide autostart for the print service.
# Task runs as SYSTEM at boot, before any user signs in, console hidden.
# Any install folder: -ServiceDir points at the folder with server.js.
# ASCII-only on purpose: Windows PowerShell 5.1 reads UTF-8 without BOM as ANSI.
param(
  [string]$ServiceDir = '',
  [string]$NodeExe = '',
  [string]$TaskName = 'PrintWeb',
  [int]$Port = 8090
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'service-common.ps1')

if (-not $ServiceDir) {
  $ServiceDir = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
}
$svc = $ServiceDir.TrimEnd('\')
if (-not (Test-Path (Join-Path $svc 'server.js'))) {
  throw "No server.js in $svc - pass the service folder with -ServiceDir"
}
if ($Port -lt 1 -or $Port -gt 65535) {
  throw "Bad -Port: $Port"
}

# SYSTEM loads code from this folder: keep it writable for admins only.
Protect-ServiceDir $svc

$oldConf = Read-ServiceConfig $svc
$oldPort = 0
$oldTask = ''
if ($oldConf) {
  if ($oldConf.port) { $oldPort = [int]$oldConf.port }
  if ($oldConf.taskName) { $oldTask = [string]$oldConf.taskName }
}

function Get-NodeMajor {
  param([string]$Exe)
  try {
    $v = (& $Exe -v).Trim()
    if ($v -match '^v(\d+)\.') { return [int]$Matches[1] }
  } catch { }
  return 0
}

# Node: explicit path, portable copy inside the service folder, or PATH.
if (-not $NodeExe) {
  $candidates = @(
    (Join-Path $svc 'node\node.exe'),
    'C:\PrintWeb\node\node.exe'
  )
  $cmd = Get-Command node.exe -ErrorAction SilentlyContinue
  if ($cmd) { $candidates += $cmd.Source }
  foreach ($c in $candidates) {
    if ($c -and (Test-Path $c) -and (Get-NodeMajor $c) -ge 20) { $NodeExe = $c; break }
  }
  if (-not $NodeExe) {
    throw 'Node.js 20+ not found. Install Node.js 20+ or pass -NodeExe'
  }
}
if (-not (Test-Path $NodeExe)) {
  throw "Node.exe not found: $NodeExe"
}
if ((Get-NodeMajor $NodeExe) -lt 20) {
  throw "Node.js 20+ is required: $NodeExe"
}

$task = $TaskName

$vbsTemplate = @'
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
svc = "@SVC@"
nodeExe = "@NODE@"
logf = svc & "\logs\supervisor.log"
sh.Environment("Process").Item("PRINTWEB_PORT") = "@PORT@"
cmd = """" & nodeExe & """ """ & svc & "\server.js"""
attempts = 0
Do
  WriteLog "start node"
  rc = sh.Run(cmd, 0, True)
  WriteLog "node exited, code=" & rc
  If rc = 0 Then Exit Do
  attempts = attempts + 1
  If attempts >= 5 Then Exit Do
  WScript.Sleep 10000
Loop
WScript.Quit rc

Sub WriteLog(s)
  On Error Resume Next
  Dim f
  Set f = fso.OpenTextFile(logf, 8, True)
  f.WriteLine Now & " " & s
  f.Close
End Sub
'@

$vbs = $vbsTemplate.Replace('@SVC@', $svc).Replace('@NODE@', $NodeExe).Replace('@PORT@', [string]$Port)

New-Item -ItemType Directory -Force (Join-Path $svc 'logs') | Out-Null
$vbsPath = Join-Path (Join-Path $svc 'scripts') 'start-hidden.vbs'
Set-Content -Path $vbsPath -Value $vbs -Encoding Unicode

$action = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\wscript.exe" `
  -Argument ('"' + $vbsPath + '"') -WorkingDirectory $svc
$trigger = New-ScheduledTaskTrigger -AtStartup
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
  -StartWhenAvailable -ExecutionTimeLimit ([TimeSpan]::Zero) `
  -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) `
  -MultipleInstances IgnoreNew -Hidden
$principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest

# Stop the previous instance before registering: a node started from this
# folder on an old port would otherwise keep running on the same data folder.
Stop-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue
if ($oldTask -and $oldTask -ne $task) {
  Stop-ScheduledTask -TaskName $oldTask -ErrorAction SilentlyContinue
}
$killed = Stop-ServiceProcesses -ServiceDir $svc -Port $Port
if ($killed -gt 0) {
  Write-Output ('Stopped ' + $killed + ' running node process(es)')
}

Register-ScheduledTask -TaskName $task -Action $action -Trigger $trigger `
  -Settings $settings -Principal $principal `
  -Description ('PrintWeb - print service on port ' + $Port + ' (runs at boot)') -Force | Out-Null

# Windows on some machines ignores Private-profile rules on the home network
# (packets were dropped while the Private profile was active), so the profile
# is Any and RemoteAddress LocalSubnet keeps access to local neighbours only.
# Exact rule names are removed, not a wildcard: another tool can own a rule
# with a similar name.
$managed = @(
  ('PrintWeb ' + $Port),
  'PrintWeb 8090',
  'PrintWeb AirPrint 631',
  'PrintWeb mDNS 5353',
  'PrintWeb LO outbound block (soffice.exe)',
  'PrintWeb LO outbound block (soffice.bin)'
)
if ($oldPort -gt 0 -and $oldPort -ne $Port) { $managed += ('PrintWeb ' + $oldPort) }
Remove-NetFirewallRule -DisplayName $managed -ErrorAction SilentlyContinue

New-NetFirewallRule -DisplayName ('PrintWeb ' + $Port) -Direction Inbound -Protocol TCP `
  -LocalPort $Port -Action Allow -Profile Any -RemoteAddress LocalSubnet | Out-Null
New-NetFirewallRule -DisplayName 'PrintWeb AirPrint 631' -Direction Inbound -Protocol TCP `
  -LocalPort 631 -Action Allow -Profile Any -RemoteAddress LocalSubnet | Out-Null
New-NetFirewallRule -DisplayName 'PrintWeb mDNS 5353' -Direction Inbound -Protocol UDP `
  -LocalPort 5353 -Program $NodeExe -Action Allow -Profile Any | Out-Null

# LibreOffice must not reach the network while converting: external links in
# documents otherwise become SSRF and NTLM hash leaks. Network I/O happens in
# soffice.bin, the soffice.exe launcher alone does not cover it.
foreach ($dir in @('C:\Program Files\LibreOffice\program', 'C:\Program Files (x86)\LibreOffice\program')) {
  foreach ($exe in @('soffice.exe', 'soffice.bin')) {
    $path = Join-Path $dir $exe
    if (Test-Path $path) {
      New-NetFirewallRule -DisplayName ('PrintWeb LO outbound block (' + $exe + ')') -Direction Outbound `
        -Program $path -Action Block -Profile Any | Out-Null
    }
  }
}

# Remember the settings for restart/stop/uninstall scripts.
Write-ServiceConfig -ServiceDir $svc -Port $Port -TaskName $task

Start-ScheduledTask -TaskName $task
Write-Output ('Task installed and started: ' + $task + ' (SYSTEM, AtStartup)')
Write-Output ('Service: ' + $svc)
Write-Output ('Node: ' + $NodeExe)
Write-Output ('Port: ' + $Port + '; firewall: ' + $Port + '/TCP, 631/TCP, 5353/UDP; LibreOffice outbound blocked')
