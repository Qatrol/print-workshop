# PrintWeb: stop the service (task + the node process holding port 8090).
Stop-ScheduledTask -TaskName 'PrintWeb' -ErrorAction SilentlyContinue
$listener = Get-NetTCPConnection -LocalPort 8090 -State Listen -ErrorAction SilentlyContinue |
  Select-Object -First 1
if ($listener) {
  Stop-Process -Id $listener.OwningProcess -Force -ErrorAction SilentlyContinue
}
Start-Sleep -Seconds 1
Write-Output 'PrintWeb stopped'
