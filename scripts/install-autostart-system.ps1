# PrintWeb: install hidden system-wide autostart on the print laptop.
# Task runs as SYSTEM at boot, before any user signs in, console hidden.
# ASCII-only on purpose: Windows PowerShell 5.1 reads UTF-8 without BOM as ANSI.
$ErrorActionPreference = 'Stop'

$svc = 'C:\PrintWeb\app'
$node = 'C:\PrintWeb\node\node.exe'
$task = 'PrintWeb'

$vbs = @'
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
svc = "C:\PrintWeb\app"
logf = svc & "\logs\supervisor.log"
cmd = """" & "C:\PrintWeb\node\node.exe" & """ """ & svc & "\server.js"""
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

Register-ScheduledTask -TaskName $task -Action $action -Trigger $trigger `
  -Settings $settings -Principal $principal `
  -Description 'PrintWeb - print service on port 8090 (runs at boot)' -Force | Out-Null

$rule = 'PrintWeb 8090'
if (-not (Get-NetFirewallRule -DisplayName $rule -ErrorAction SilentlyContinue)) {
  # Только доверенные сети: в чужом Wi-Fi (Public) сервис не должен быть виден.
  New-NetFirewallRule -DisplayName $rule -Direction Inbound -Protocol TCP `
    -LocalPort 8090 -Action Allow -Profile Domain,Private -RemoteAddress LocalSubnet | Out-Null
}

# AirPrint: IPP 631/TCP и mDNS 5353/UDP для анонса в Bonjour.
$ippRule = 'PrintWeb AirPrint 631'
if (-not (Get-NetFirewallRule -DisplayName $ippRule -ErrorAction SilentlyContinue)) {
  New-NetFirewallRule -DisplayName $ippRule -Direction Inbound -Protocol TCP `
    -LocalPort 631 -Action Allow -Profile Domain,Private -RemoteAddress LocalSubnet | Out-Null
}
$mdnsRule = 'PrintWeb mDNS 5353'
if (-not (Get-NetFirewallRule -DisplayName $mdnsRule -ErrorAction SilentlyContinue)) {
  New-NetFirewallRule -DisplayName $mdnsRule -Direction Inbound -Protocol UDP `
    -LocalPort 5353 -Program $node -Action Allow -Profile Domain,Private -RemoteAddress LocalSubnet | Out-Null
}

# Остановить прежний экземпляр (дочерний node переживает остановку задачи).
$listener = Get-NetTCPConnection -LocalPort 8090 -State Listen -ErrorAction SilentlyContinue |
  Select-Object -First 1
if ($listener) {
  Stop-Process -Id $listener.OwningProcess -Force -ErrorAction SilentlyContinue
  Start-Sleep -Seconds 1
}

Start-ScheduledTask -TaskName $task
Write-Output "Task installed and started: $task (SYSTEM, AtStartup)"
Write-Output "Firewall rule: $rule"
