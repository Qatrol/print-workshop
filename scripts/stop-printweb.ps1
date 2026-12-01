# PrintWeb: stop the service (task + the node process holding port 8090).
Stop-ScheduledTask -TaskName 'PrintWeb' -ErrorAction SilentlyContinue
$listener = Get-NetTCPConnection -LocalPort 8090 -State Listen -ErrorAction SilentlyContinue |
  Select-Object -First 1
if ($listener) {
  $proc = Get-Process -Id $listener.OwningProcess -ErrorAction SilentlyContinue
  if ($proc -and $proc.ProcessName -eq 'node') {
    Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
  }
}
Start-Sleep -Seconds 1
Write-Output 'PrintWeb stopped'
