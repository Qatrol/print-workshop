# Установка на Windows с нуля

Пошаговая инструкция для чистой машины. В примере та же схема, на которой проект проверялся: принтер подключён по USB к одному компьютеру (релей), сервис работает на нём же.

## Что понадобится

| Компонент | Зачем | Где взять |
|---|---|---|
| Node.js 20+ | сам сервис | nodejs.org (MSI или portable zip) |
| Ghostscript 10.x | PDF/PS → PCL5 | ghostscript.com/releases |
| VC++ Redistributable 2015–2022 x64 | без него Ghostscript не запускается | aka.ms/vs/17/release/vc_redist.x64.exe |
| LibreOffice | docx/xlsx/pptx | libreoffice.org |
| Принтер с PCL | печатать | — |

Портативная установка (без прав администратора) тоже работает: Node распаковывается из zip-архива, Ghostscript из exe-инсталлера (7-Zip открывает), LibreOffice ставится MSI с правами администратора.

## Шаг 1. Node.js

MSI: скачать и установить, `node` появится в PATH.

Portable (как на боевой машине):

```powershell
Invoke-WebRequest -UseBasicParsing -Uri 'https://nodejs.org/dist/v24.21.0/node-v24.21.0-win-x64.zip' -OutFile C:\PrintWeb\node.zip
Expand-Archive C:\PrintWeb\node.zip -DestinationPath C:\PrintWeb\node
# получится C:\PrintWeb\node\node.exe и npm.cmd
```

Проверка: `C:\PrintWeb\node\node.exe -v` печатает версию.

## Шаг 2. Ghostscript

Если устанавливать системно, инсталлятор сам кладёт файлы в `C:\Program Files\gs\...`, сервис его найдёт. Портативно:

```powershell
Invoke-WebRequest -UseBasicParsing -Uri 'https://github.com/ArtifexSoftware/ghostpdl-downloads/releases/download/gs10080/gs10080w64.exe' -OutFile C:\PrintWeb\gs-setup.exe
# распаковать 7-Zip: 7z x gs-setup.exe -oC:\PrintWeb\gs\__
# внутри gs\bin\gswin64c.exe, gs\lib, gs\Resource — перенести так, чтобы был C:\PrintWeb\app\tools\gs\bin\gswin64c.exe
```

Обязательно поставьте **VC++ Redistributable**: на чистой Windows Ghostscript 10.08 падает с `Can't load Ghostscript DLL, error code 126` без `vcruntime140_1.dll`.

Проверка:

```powershell
C:\PrintWeb\app\tools\gs\bin\gswin64c.exe --version
# 10.08.0
```

## Шаг 3. LibreOffice

```powershell
Invoke-WebRequest -UseBasicParsing -Uri 'https://download.documentfoundation.org/libreoffice/stable/26.8.3/win/x86_64/LibreOffice_26.8.3_Win_x86-64.msi' -OutFile C:\PrintWeb\lo.msi
Start-Process msiexec.exe -ArgumentList '/i','C:\PrintWeb\lo.msi','/qn','/norestart' -Wait
Test-Path 'C:\Program Files\LibreOffice\program\soffice.exe'   # True
```

Без LibreOffice сервис всё равно работает, просто не принимает офисные файлы.

## Шаг 4. RAW-релей (на машине с USB-принтером)

В `deploy/relay-example.ps1` лежит проверенный релей: TCP 9100 → `WritePrinter` в спулер с datatype RAW. Драйвер при этом не участвует, поэтому и не валится.

1. Скопируйте скрипт на машину с принтером, например в `C:\ProgramData\PrintRelay\relay.ps1`.
2. Узнайте точное имя принтера:

```powershell
(Get-Printer).Name
# например: Hewlett-Packard HP LaserJet P2015 Series UPD PCL 6
```

3. Пропишите его в параметре `$PrinterName` (или передавайте при запуске) и запустите для проверки:

```powershell
powershell -ExecutionPolicy Bypass -File C:\ProgramData\PrintRelay\relay.ps1 -PrinterName "HP LaserJet P2015"
```

4. Проверка порта с другой машины: `Test-NetConnection <ip> -Port 9100` → `True`.
5. Задача на автозапуск (PowerShell от администратора):

```powershell
$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument '-NoProfile -ExecutionPolicy Bypass -File C:\ProgramData\PrintRelay\relay.ps1 -PrinterName "HP LaserJet P2015"'
$trigger = New-ScheduledTaskTrigger -AtStartup
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
$principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
Register-ScheduledTask -TaskName 'PrintRelay' -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force
Start-ScheduledTask -TaskName 'PrintRelay'
```

Файл скрипта пишите **только в ASCII** (PS 5.1 читает UTF-8 без BOM как ANSI). Лог пишется в `C:\ProgramData\PrintRelay\relay.log`.

## Шаг 5. Проект

Быстрый путь из склонированного репозитория, PowerShell от администратора:

```powershell
git clone https://github.com/Qatrol/print-workshop.git
powershell -ExecutionPolicy Bypass -File print-workshop\scripts\install.ps1 -TargetDir C:\PrintWeb
```

Скрипт копирует файлы, выполнит `npm ci` и сразу настроит автозапуск. Повторный запуск обновляет установку: сервис останавливается до копирования, иначе `npm ci` не заменит загруженные native-модули. Папка и порт любые:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\install.ps1 -TargetDir D:\Services\PrintWeb -Port 8080
```

Вручную:

```powershell
git clone https://github.com/Qatrol/print-workshop.git C:\PrintWeb\app
cd C:\PrintWeb\app
npm ci
```

Настройки хранятся в `data\settings.json` (создастся при первом сохранении из UI) или задаются сразу файлом:

```json
{
  "printerHost": "192.168.1.102",
  "printerPort": 9100,
  "paper": "A4",
  "dpi": 300
}
```

`printerHost`: адрес машины с релеем. Если релей на этой же машине, укажите `127.0.0.1`.

## Шаг 6. Первый запуск и проверки

```powershell
node server.js
```

1. Откройте `http://<ip>:8090`, должен открыться сайт, «HP LaserJet P2015 · на связи».
2. Проверка без печати:

```powershell
curl -F "files=@C:\Windows\Web\Wallpaper\Windows\img0.jpg" -F "dryRun=1" http://<ip>:8090/api/print
```

3. Реальная печать: загрузите PDF или картинку с сайта. В `relay.log` появится `job from ... -> OK <bytes>`.

## Шаг 7. Автозапуск сервиса

Запустите от администратора (папку подставьте свою, если она не `C:\PrintWeb\app`):

```powershell
powershell -ExecutionPolicy Bypass -File C:\PrintWeb\app\scripts\install-autostart-system.ps1 -ServiceDir C:\PrintWeb\app
```

Пути в скрипте править не нужно: node он ищет в папке сервиса, в `C:\PrintWeb\node` или в PATH. Имя задачи и порт задаются через `-TaskName` и `-Port` (по умолчанию `PrintWeb` и 8090).

Скрипт создаёт задачу `PrintWeb` (SYSTEM, AtStartup, скрытый VBS-супервизор, лимит времени снят, 3 рестарта) и правила фаервола для выбранного порта/TCP, 631/TCP и 5353/UDP. Порт и имя задачи сохраняются в `data\service.json`, остальные скрипты читают их оттуда.

Заодно скрипт закрывает папку сервиса: на запись остаются SYSTEM и Administrators, остальным только чтение и запуск. Задача работает от SYSTEM, и подменить её код из-под обычного пользователя не должно быть можно.

Проверка:

```powershell
Get-ScheduledTask -TaskName PrintWeb | Select-Object State
Get-Content C:\PrintWeb\app\logs\supervisor.log -Tail 5 -Encoding UTF8
```

Перезапуск после обновления кода выполняется только через `scripts\restart-printweb.ps1`: `Stop-ScheduledTask` не убивает дочерний node.

## Шаг 8. Фаервол

Правила создаёт установочный скрипт. Вручную:

```powershell
New-NetFirewallRule -DisplayName 'PrintWeb 8090' -Direction Inbound -Protocol TCP -LocalPort 8090 -Action Allow -Profile Any -RemoteAddress LocalSubnet
New-NetFirewallRule -DisplayName 'PrintWeb AirPrint 631' -Direction Inbound -Protocol TCP -LocalPort 631 -Action Allow -Profile Any -RemoteAddress LocalSubnet
New-NetFirewallRule -DisplayName 'PrintWeb mDNS 5353' -Direction Inbound -Protocol UDP -LocalPort 5353 -Action Allow -Profile Any
```

Если сайт не открывается с других устройств, а локально работает, включите лог фаервола и повторите запрос:

```powershell
netsh advfirewall set allprofiles logging droppedconnections enable
Get-Content C:\Windows\System32\LogFiles\Firewall\pfirewall.log -Tail 20
```

Строка `DROP TCP 192.168.1.104 -> ... 8090` означает, что нужное правило не применилось (Windows иногда не применяет Private-правила к сети, числящейся Private, поэтому в проекте профиль Any, а от чужих сетей защищает `LocalSubnet`).

## Шаг 9. AirPrint

Требования и объяснение есть в [AIRPRINT.md](AIRPRINT.md). Коротко:

1. Сервис должен работать на машине в той же Wi-Fi-сети, что и iPhone (mDNS-мультикаст часто не проходит между Ethernet и Wi-Fi).
2. На Wi-Fi-адаптере должен быть включён IPv6 (link-local достаточно):

```powershell
Get-NetAdapterBinding -ComponentID ms_tcpip6 | Select-Object Name,Enabled
Get-NetAdapter -InterfaceDescription '*Wireless*' | Enable-NetAdapterBinding -ComponentID ms_tcpip6
```

3. Порт 631 и mDNS 5353 открыты (шаг 8).
4. iPhone: выключить/включить Wi-Fi или перезагрузить телефон, открыть меню печати.

## Шаг 10. Обновление

Остановите сервис, скопируйте изменённые файлы, при изменении зависимостей переустановите пакеты, запустите заново:

```powershell
powershell -ExecutionPolicy Bypass -File C:\PrintWeb\app\scripts\stop-printweb.ps1
# scp/git pull
cd C:\PrintWeb\app
npm ci --omit=dev
powershell -ExecutionPolicy Bypass -File C:\PrintWeb\app\scripts\restart-printweb.ps1
```

`npm ci` не пройдёт, пока сервис запущен: node держит файлы `node_modules` (в первую очередь native-модуль sharp). Если установка шла с другим портом, передавать его в `stop-printweb.ps1` и `restart-printweb.ps1` не нужно: они читают `data\service.json`.

## Удаление

```powershell
powershell -ExecutionPolicy Bypass -File C:\PrintWeb\app\scripts\uninstall-autostart.ps1
Unregister-ScheduledTask -TaskName PrintRelay -Confirm:$false
```

Скрипт останавливает сервис, удаляет задачу и правила фаервола (порт и имя задачи берёт из `data\service.json`). Данные (`data\`, `logs\`) не трогает. Затем удалите папки `C:\PrintWeb` и `C:\ProgramData\PrintRelay`.

## Чек-лист готовности

- [ ] `http://<ip>:8090` открывается с телефона и ПК
- [ ] `Test-NetConnection <ip> -Port 9100` с машины сервиса → True
- [ ] dry-run PDF проходит, реальная печать выходит из принтера
- [ ] `Get-ScheduledTask PrintWeb` показывает Running и триггер AtStartup
- [ ] после перезагрузки сайт поднимается без входа в систему
- [ ] iPhone видит «HP LaserJet P2015» и печатает
