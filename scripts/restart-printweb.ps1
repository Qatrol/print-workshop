# PrintWeb: restart the service (kill current listener, start the scheduled task).
$listener = Get-NetTCPConnection -LocalPort 8090 -State Listen -ErrorAction SilentlyContinue |
  Select-Object -First 1
if ($listener) {
  Stop-Process -Id $listener.OwningProcess -Force -ErrorAction SilentlyContinue
  Start-Sleep -Seconds 1
}
Start-ScheduledTask -TaskName 'PrintWeb'

$ok = $false
for ($i = 0; $i -lt 10; $i++) {
  Start-Sleep -Seconds 1
  try {
    $status = Invoke-RestMethod 'http://127.0.0.1:8090/api/health' -TimeoutSec 2
    if ($status.ok) { $ok = $true; break }
  } catch { }
}
if ($ok) {
  Write-Output 'Health: OK'
} else {
  Write-Output 'Health check failed after 10 attempts'
}
