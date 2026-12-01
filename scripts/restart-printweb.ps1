# PrintWeb: restart the service (kill current listener, start the scheduled task).
# Останавливаем задачу целиком: живой VBS-супервизор иначе ждёт 10 секунд
# и поднимает node уже после нашего health-опроса.
Stop-ScheduledTask -TaskName 'PrintWeb' -ErrorAction SilentlyContinue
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
Start-ScheduledTask -TaskName 'PrintWeb'

$ok = $false
for ($i = 0; $i -lt 20; $i++) {
  Start-Sleep -Seconds 1
  try {
    $status = Invoke-RestMethod 'http://127.0.0.1:8090/api/health' -TimeoutSec 2
    if ($status.ok) { $ok = $true; break }
  } catch { }
}
if ($ok) {
  Write-Output 'Health: OK'
} else {
  Write-Output 'Health check failed after 20 attempts'
}
