# PrintWeb: install hidden autostart (scheduled task AtLogOn).
# ASCII-only on purpose: Windows PowerShell 5.1 reads UTF-8 without BOM as ANSI.
$ErrorActionPreference = 'Stop'

$svc = Split-Path -Parent $PSScriptRoot
$node = (Get-Command node.exe).Source
$task = 'PrintWeb'

# Hidden launcher with a small supervisor loop: restart node up to 5 times,
# then exit with node's code so Task Scheduler restart settings kick in.
$vbs = @'
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
svc = "__SVC__"
logf = svc & "\logs\supervisor.log"
cmd = """" & "__NODE__" & """ """ & svc & "\server.js"""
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

$vbs = $vbs.Replace('__SVC__', $svc).Replace('__NODE__', $node)
New-Item -ItemType Directory -Force (Join-Path $svc 'logs') | Out-Null
$vbsPath = Join-Path (Join-Path $svc 'scripts') 'start-hidden.vbs'
Set-Content -Path $vbsPath -Value $vbs -Encoding Unicode

$action = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\wscript.exe" `
  -Argument ('"' + $vbsPath + '"') -WorkingDirectory $svc
$trigger = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
  -StartWhenAvailable -ExecutionTimeLimit ([TimeSpan]::Zero) `
  -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) `
  -MultipleInstances IgnoreNew -Hidden
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" `
  -LogonType Interactive -RunLevel Limited

Register-ScheduledTask -TaskName $task -Action $action -Trigger $trigger `
  -Settings $settings -Principal $principal `
  -Description 'PrintWeb - local print service on port 8090' -Force | Out-Null

Write-Output "Installed scheduled task: $task"
Write-Output "Launcher: $vbsPath"
Write-Output "Node: $node"
