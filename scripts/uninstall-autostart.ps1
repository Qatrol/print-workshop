# PrintWeb: remove hidden autostart.
$ErrorActionPreference = 'Stop'
Stop-ScheduledTask -TaskName 'PrintWeb' -ErrorAction SilentlyContinue
Unregister-ScheduledTask -TaskName 'PrintWeb' -Confirm:$false
Write-Output 'Scheduled task PrintWeb removed.'
