# AirPrint-мост

Машина с принтером притворяется сетевым AirPrint-принтером: iPhone находит её в меню печати, отправляет задание, сервер конвертирует и печатает. Принтер при этом может быть любым, хоть из 2008 года.

## Как работает

1. **Анонс.** При старте сервис публикует Bonjour-сервис `_ipp._tcp` (и подтип `_universal._sub._ipp._tcp`, который ищет iOS) с набором TXT-атрибутов:

   | Атрибут | Значение | Зачем |
   |---|---|---|
   | `txtvers` | `1` | версия TXT |
   | `qtotal` | `1` | одна очередь |
   | `rp` | `ipp/print` | путь очереди |
   | `ty` | `HP LaserJet P2015` | имя в меню печати |
   | `pdl` | `application/pdf,image/urf,image/jpeg` | форматы заданий |
   | `URF` | `W8,SRGB24,CP1,RS300-600` | растровый формат (iOS требует его у AirPrint-принтеров) |
   | `kind` | `document,envelope,photo` | типы печати |
   | `usb_MFG` / `usb_MDL` | `HP` / `LaserJet P2015` | модель |
   | `UUID` | стабильный UUID | идентификатор принтера |
   | `air` | `username,password` | стандартный ключ AirPrint |

   Анонс идёт по **IPv4** (сокет 0.0.0.0:5353) и по **IPv6** link-local (udp6, `ff02::fb`), потому что современный iOS часто ищет именно по IPv6.

2. **Знакомство.** iPhone забирает характеристики через `Get-Printer-Attributes` (IPP 2.0) и, перед отправкой, делает `Validate-Job`. На этой стадии принтер уже виден в меню и инфо-экран заполнен.

3. **Задание.** iPhone отправляет `Print-Job` с PDF (потому что в `pdl` заявлен PDF). Сервер собирает поток в память, сохраняет и создаёт обычное задание. Дальше идёт тот же конвейер, что и у сайта: PDF → Ghostscript → PCL5 → RAW-релей.

## Что пришлось починить в ipp-printer

Старая библиотека (2016) не годится для современного iOS. Правки в `lib/vendor/ipp-printer`:

- принимаются запросы **IPP 2.0** (раньше всё, кроме 1.x, отклонялось), ответ отправляется той же версией;
- в `Get-Printer-Attributes` добавлен полный набор AirPrint-полей: состояние и сообщение, лоток A4 (`media-*`), картридж (`marker-*`), `color-supported`, `sides-*`, `print-color-mode-*`, `job-creation-attributes-supported`, `printer-device-id`, `printer-kind`;
- **`printer-uri` в зоне `.local`** (`ipp://host.local:631/ipp/print`): с голым именем хоста iPhone не резолвит адрес и молча не отправляет задание;
- из ответов убрана группа `unsupported-attributes`: на неё iOS зацикливался, переспрашивая характеристики;
- встроенный Bonjour отключён: анонсом занимается `bonjour-service` с полным TXT.

## Требования и ограничения

- **Одна подсеть и, главное, один сегмент сети.** mDNS-мультикаст часто не проходит между Ethernet и Wi-Fi через домашний роутер. Сервис должен работать на машине в той же Wi-Fi-сети, что и телефон. Это проверено на практике: с проводного ПК iPhone принтер не видит.
- **IPv6 на Wi-Fi-адаптере включён** (хватает link-local). iOS предпочитает IPv6, и для него нужен отдельный ответчик.
- **Порты 631/TCP и 5353/UDP открыты** в фаерволе (см. `scripts/install-autostart-system.ps1`).
- **iOS кэширует состояние принтера.** После ошибок принтер может остаться с «замком», перезагрузка iPhone сбрасывает это.
- Уровень тонера iOS покажет «неизвестно»: принтер на USB не отдаёт расход. Остальные поля инфо-экрана заполняются.
- Цвет и двусторонняя печать не поддерживаются: принтер монохромный и односторонний, это заявлено в атрибутах честно.

## Другие устройства

- **Android**: встроенный Mopria/Default Print Service ищет IPP-принтеры по mDNS и находит наш сервис (в тестовой сети Android-устройство само опрашивало `_universal._sub._ipp._tcp`). Печать идёт тем же Print-Job.
- **Linux**: CUPS + avahi найдут принтер автоматически.
- **Windows**: добавляется как IPP-принтер по адресу `http://<ip>:631/ipp/print`.
- Универсальный путь без mDNS: сайт на порту 8090.

## Диагностика

Проверить, что сервис вообще виден в сети:

```powershell
node -e "const {Bonjour}=require('bonjour-service');const b=new Bonjour();b.find({type:'ipp'},s=>console.log(s.name,s.host,s.port,s.txt&&s.txt.pdl));setTimeout(()=>process.exit(0),5000)"
```

Проверить, что IPP отвечает:

```powershell
Test-NetConnection <ip> -Port 631      # True
curl http://<ip>:631/                  # HTTP 405 — сервер жив, GET не поддерживает
```

Что происходит при нажатии «Печать» на iPhone, смотрите в `logs/server.log`:

```
airprint: TCP-подключение от fe80::...
airprint: HTTP POST /ipp/print (application/ipp)
airprint: IPP операция 11 (v2.0)      # Get-Printer-Attributes
airprint: IPP операция 4 (v2.0)       # Validate-Job
airprint: IPP операция 2 (v2.0)       # Print-Job — задание пошло
airprint: задание <id> принято (pdf, N байт)
```

Если после `Validate-Job` нет `Print-Job`, iOS не может резолвить адрес или не хватает атрибутов; проверьте, что `printer-uri` в ответе содержит имя в зоне `.local`, и перезагрузите телефон.

Поймать mDNS-трафик (диагностика «телефон вообще ищет?»):

```powershell
pktmon filter remove
pktmon filter add mdns -t UDP -p 5353
pktmon start --capture --pkt-size 512 --file C:\temp\mdns.etl
# откройте меню печати на телефоне, подождите 20 секунд
pktmon stop
pktmon etl2pcap C:\temp\mdns.etl --out C:\temp\mdns.pcap
# откройте pcap в Wireshark: ищите запросы _ipp._tcp.local и ответы вашей машины
```
