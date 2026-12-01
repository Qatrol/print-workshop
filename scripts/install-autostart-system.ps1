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

# Windows на этой машине не применял Private-правила к домашней сети (пакеты
# дропались при активном профиле Private), поэтому профиль Any, а от чужих сетей
# защищает RemoteAddress LocalSubnet: доступ только соседям по подсети.
# Правила пересоздаются при каждом запуске, чтобы исправить старые версии.
Remove-NetFirewallRule -DisplayName 'PrintWeb 8090','PrintWeb AirPrint 631','PrintWeb mDNS 5353' -ErrorAction SilentlyContinue
New-NetFirewallRule -DisplayName 'PrintWeb 8090' -Direction Inbound -Protocol TCP `
  -LocalPort 8090 -Action Allow -Profile Any -RemoteAddress LocalSubnet | Out-Null
New-NetFirewallRule -DisplayName 'PrintWeb AirPrint 631' -Direction Inbound -Protocol TCP `
  -LocalPort 631 -Action Allow -Profile Any -RemoteAddress LocalSubnet | Out-Null
New-NetFirewallRule -DisplayName 'PrintWeb mDNS 5353' -Direction Inbound -Protocol UDP `
  -LocalPort 5353 -Program $node -Action Allow -Profile Any | Out-Null

# LibreOffice не должен ходить в сеть при конвертации: внешние ссылки в
# документах иначе превращаются в SSRF и утечку NTLM-хэша. Работу с сетью
# делает soffice.bin, лаунчер soffice.exe один не покрывает.
Remove-NetFirewallRule -DisplayName 'PrintWeb LO outbound block*' -ErrorAction SilentlyContinue
foreach ($dir in @('C:\Program Files\LibreOffice\program', 'C:\Program Files (x86)\LibreOffice\program')) {
  foreach ($exe in @('soffice.exe', 'soffice.bin')) {
    $path = Join-Path $dir $exe
    if (Test-Path $path) {
      New-NetFirewallRule -DisplayName ('PrintWeb LO outbound block (' + $exe + ')') -Direction Outbound `
        -Program $path -Action Block -Profile Any | Out-Null
    }
  }
}

# Остановить прежний экземпляр (дочерний node переживает остановку задачи).
# Убиваем только node: порт 8090 мог занять другой процесс.
$listener = Get-NetTCPConnection -LocalPort 8090 -State Listen -ErrorAction SilentlyContinue |
  Select-Object -First 1
if ($listener) {
  $proc = Get-Process -Id $listener.OwningProcess -ErrorAction SilentlyContinue
  if ($proc -and $proc.ProcessName -eq 'node') {
    Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
    Start-Sleep -Seconds 1
  } else {
    Write-Output ('Port 8090 is held by another process (' + $proc.ProcessName + '), not killing it')
  }
}

Start-ScheduledTask -TaskName $task
Write-Output "Task installed and started: $task (SYSTEM, AtStartup)"
Write-Output 'Firewall: 8090/TCP, 631/TCP, 5353/UDP; LibreOffice outbound blocked'
