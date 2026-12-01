# Если что-то не работает

Каждый пункт взят из реальных поломок этого проекта: симптом → причина → что делать.

## Сайт не открывается с других устройств, хотя на самой машине работает

**Причина:** фаервол. Чаще всего правило с профилем Private не применилось к сети, которая числится Private (Windows так умеет), либо источник ограничен не той подсетью.

**Решение:** смотреть лог фаервола, он назовёт точную причину.

```powershell
netsh advfirewall set allprofiles logging droppedconnections enable
# повторите запрос с другого устройства
Get-Content C:\Windows\System32\LogFiles\Firewall\pfirewall.log -Tail 20
```

Строка `DROP TCP 192.168.1.104 -> ... 8090` → правило не работает. В проекте правила создаются с `-Profile Any -RemoteAddress LocalSubnet` именно из-за этого. Пересоздайте их по `scripts/install-autostart-system.ps1` или вручную командами из [SETUP-WINDOWS.md](SETUP-WINDOWS.md#шаг-8-фаервол).

## Ghostscript не запускается: «Can't load DLL, error code 126»

**Причина:** на чистой Windows нет `vcruntime140_1.dll`.

**Решение:** установить VC++ Redistributable 2015-2022 x64:

```powershell
Invoke-WebRequest -UseBasicParsing -Uri 'https://aka.ms/vs/17/release/vc_redist.x64.exe' -OutFile C:\PrintWeb\vc_redist.x64.exe
Start-Process C:\PrintWeb\vc_redist.x64.exe -ArgumentList '/install','/quiet','/norestart' -Wait
C:\PrintWeb\app\tools\gs\bin\gswin64c.exe --version
```

## LibreOffice падает с кодом 0xC0000409 на первом документе

**Причина:** параллельный прогрев профиля конфликтует с первой конвертацией (в старых версиях сервис прогревал профиль на старте).

**Решение:** обновите сервис, прогрев убран. Сам профиль живёт в `data/lo-profile`; если он побился, остановите сервис, удалите папку `data/lo-profile`, запустите заново.

## Задание зависло навсегда на «конвертация»

**Причина:** LibreOffice завис на битом файле.

**Решение:** у сервиса таймаут 180 с, после него сервис убивает дерево `soffice.bin`, и задание получает ошибку. Если ждёт дольше, проверьте `logs/server.log`. Отправить файл заново можно кнопкой «Повторить» или повторной загрузкой.

## После обновления сервис не поднимается

**Причина:** старый процесс держит порт 8090 (и файлы `node_modules`).

**Решение:** остановить правильно и запустить:

```powershell
powershell -ExecutionPolicy Bypass -File C:\PrintWeb\app\scripts\stop-printweb.ps1
powershell -ExecutionPolicy Bypass -File C:\PrintWeb\app\scripts\restart-printweb.ps1
```

`Stop-ScheduledTask` не убивает дочерний node, поэтому есть отдельный скрипт. Если сервис падает сразу после старта, запустите вручную с выводом, чтобы увидеть ошибку:

```powershell
cd C:\PrintWeb\app
node server.js
```

## iPhone не видит принтер в меню печати

Проверяйте по порядку:

1. **Сервис на Wi-Fi-машине?** mDNS-мультикаст обычно не проходит между Ethernet и Wi-Fi через домашний роутер. Сервис на проводном ПК iPhone не увидит, хотя сайт с телефона открывается (unicast работает, multicast нет).
2. **IPv6 на Wi-Fi включён?** `Get-NetAdapterBinding -ComponentID ms_tcpip6`. Современный iOS ищет по IPv6 link-local; сервис публикует отдельный IPv6-анонс.
3. **Порт 5353 открыт?** Правило `PrintWeb mDNS 5353` должно быть UDP, без ограничения источника (multicast не входит в LocalSubnet).
4. **iOS закэшировал?** Перезагрузите iPhone полностью.

Проверить анонс с самой машины:

```powershell
node -e "const {Bonjour}=require('bonjour-service');const b=new Bonjour();b.find({type:'ipp'},s=>console.log(s.name,s.host,s.port,s.txt&&s.txt.pdl));setTimeout(()=>process.exit(0),5000)"
```

## В меню печати iPhone принтер с «замком», печать не отправляется

**Причина:** iPhone нашёл сервис по mDNS, но не может подключиться к порту 631: фаервол дропает входящие. iOS рисует замок вместо ошибки.

**Решение:** проверить `Test-NetConnection <ip> -Port 631` с другого устройства. Если `False`, чинить фаервол (см. первый пункт). После починки перезагрузить iPhone.

## iPhone делает Validate-Job, но задание не уходит (нет Print-Job в логе)

**Причина:** iOS не может сопоставить адрес принтера или недоволен характеристиками. В логе видно `IPP операция 4`, но нет `операция 2`.

**Решение:**

- убедиться, что в ответе `Get-Printer-Attributes` `printer-uri` содержит имя в зоне `.local` (`ipp://host.local:631/ipp/print`): с голым хостом iOS не резолвит адрес;
- обновить сервис: нужны полный набор AirPrint-атрибутов (URF, media, marker, job-creation-attributes) и отключённая группа `unsupported-attributes`;
- перезагрузить iPhone (кэш).

Подробнее в [AIRPRINT.md](AIRPRINT.md).

## Задание ушло, но принтер молчит

1. **Релей жив?** `Test-NetConnection <ip> -Port 9100`; в `C:\ProgramData\PrintRelay\relay.log` должна появиться строка `job from ... -> OK <bytes>`. Если лог показывает `ERR ...`, проблема на стороне хоста (спулер, имя принтера).
2. **Очередь забита?** На машине с принтером: `Get-PrintJob -PrinterName '<имя>'`. Снять зависшие: `Get-PrintJob ... | Remove-PrintJob` и при необходимости перезапустить службу `Spooler`.
3. **«Принтер недоступен» в журнале сайта** значит, что релей не отвечает (машина выключена, задача релея не запущена). Задание можно повторить кнопкой «Повторить», когда релей поднимется.

## Word/PDF печатается мелко, поля шире оригинала

**Причина:** старая версия перевёрстывала все страницы с добавлением полей (~8.5 мм), даже если страница уже A4.

**Решение:** обновить `lib/convert.js`: в текущей версии страницы A4 печатаются 1:1. Проверить можно dry-run'ом: размер шрифта и координаты в выходном PDF должны совпадать с исходным.

## Пропали заполненные формы, штампы или подписи в PDF

**Причина:** pdf-lib не переносит `/Annots`.

**Решение:** обновить сервис: PDF с аннотациями теперь сразу уходит в Ghostscript, который их рисует.

## Многостраничный TIFF напечатался одной страницей

**Причина:** старый вариант обрабатывал только первый кадр.

**Решение:** обновить сервис: многостраничные TIFF печатаются постранично.

## Текст из .txt напечатался «яю…»

**Причина:** файл в UTF-16 (например, старый «Блокнот → Unicode»), а сервис знал только UTF-8/CP1251.

**Решение:** обновить сервис: UTF-16 (с BOM и без) определяется и перекодируется.

## `npm ci` падает: «operation was rejected by your operating system»

**Причина:** сервис запущен и держит файлы `node_modules` (особенно native-модуль sharp).

**Решение:** остановить сервис (`stop-printweb.ps1`), выполнить `npm ci`, запустить заново.

## Логи выглядят кракозябрами в PowerShell

**Причина:** лог в UTF-8, а PS 5.1 читает как ANSI.

**Решение:** `Get-Content ... -Encoding UTF8`.

## Полезные команды

```powershell
# состояние сервиса
curl http://127.0.0.1:8090/api/status

# последние задания
curl "http://127.0.0.1:8090/api/jobs?limit=10"

# проверка без печати
curl -F "files=@file.pdf" -F "dryRun=1" http://127.0.0.1:8090/api/print

# лог сервиса
Get-Content C:\PrintWeb\app\logs\server.log -Tail 30 -Encoding UTF8

# задача автозапуска
Get-ScheduledTask -TaskName PrintWeb | Select-Object State
Get-ScheduledTaskInfo -TaskName PrintWeb

# перезапуск
powershell -ExecutionPolicy Bypass -File C:\PrintWeb\app\scripts\restart-printweb.ps1
```
