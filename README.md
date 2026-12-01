# Печатный цех · print-workshop

[![check](https://github.com/Qatrol/print-workshop/actions/workflows/check.yml/badge.svg)](https://github.com/Qatrol/print-workshop/actions/workflows/check.yml)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![node](https://img.shields.io/badge/node-%3E%3D20-brightgreen.svg)](package.json)

Сервис печати для старого принтера. Открываешь сайт с телефона или компьютера, выбираешь файл, и принтер печатает. iPhone и iPad при этом видят его в штатном меню печати, как обычный сетевой AirPrint-принтер.

Проект сделан под HP LaserJet P2015, но конвейер «файл → PDF → PCL5 → RAW 9100» подходит любому принтеру с PCL.

*Web printing and an AirPrint bridge for a legacy PCL printer: upload a file from any device, print from an iPhone without extra apps.*

## Скриншоты

| Вкладка «Печать» | Журнал | Настройки | Телефон |
|---|---|---|---|
| ![Печать](screenshots/print.png) | ![Журнал](screenshots/jobs.png) | ![Настройки](screenshots/settings.png) | ![Мобильный](screenshots/mobile.png) |

AirPrint в меню печати iPhone:

| Принтер найден | Параметры печати |
|:---:|:---:|
| <img src="screenshots/airprint-ios-printer.png" width="200" alt="AirPrint: список принтеров"> | <img src="screenshots/airprint-ios-options.png" width="200" alt="AirPrint: параметры"> |

## Содержание

- [Возможности](#возможности)
- [Быстрый старт](#быстрый-старт)
- [Документация](#документация)
- [Как устроено](#как-устроено)
- [Другие принтеры](#другие-принтеры)
- [API](#api)
- [Ограничения и безопасность](#ограничения-и-безопасность)
- [Грабли](#грабли-на-которые-уже-наступали)
- [Разработка](#разработка)
- [Лицензия](#лицензия)

## Возможности

- Печать из браузера: PDF, JPEG/PNG/WebP/BMP/GIF/TIFF, Word, Excel, PowerPoint, txt/md/csv/html. До 100 файлов по 60 МБ за один раз.
- Сервер сам конвертирует офисные документы через LibreOffice, картинки и PDF через pdf-lib и sharp.
- Итоговый PCL5 генерирует Ghostscript и отправляет сырым потоком в RAW-релей принтера по TCP 9100. Этот путь надёжнее штатного PCL6-драйвера HP, который падал на тяжёлых растрах: проверено на 40-страничных сканах.
- AirPrint встроен: Bonjour-анонс, IPP 2.0 на порту 631. iPhone видит «HP LaserJet P2015», печатает из любого приложения, инфо-экран показывает состояние, лоток и картридж.
- Страницы A4 печатаются 1:1, без масштабирования и лишних полей. Другие форматы вписываются в лист.
- PDF с заполненными формами, штампами и подписями уходит в Ghostscript, который рисует аннотации. pdf-lib их не переносит.
- Веб-интерфейс с вкладками, журналом, повтором печати, тёмной темой и QR на адрес.
- Задача планировщика Windows от SYSTEM поднимает сервис при загрузке машины, скрытый VBS-супервизор перезапускает его при падении.

## Быстрый старт

Windows, одной командой из папки репозитория (PowerShell от администратора):

```powershell
powershell -ExecutionPolicy Bypass -File scripts\install.ps1 -TargetDir C:\PrintWeb
```

Скрипт копирует проект, ставит зависимости и настраивает автозапуск. Порт задаётся `-Port`, папка `-TargetDir`. Проверить, что нужные программы на месте, он тоже умеет.

Запуск без установки:

```bash
git clone https://github.com/Qatrol/print-workshop.git
cd print-workshop
npm ci
node server.js
```

Нужен Ghostscript в `tools/gs/bin/gswin64c.exe` (или установленный системно), LibreOffice для офисных файлов и RAW-релей на порту 9100 машины с принтером. Полная инструкция с проверками на каждом шаге: [SETUP-WINDOWS.md](docs/SETUP-WINDOWS.md).

## Документация

- [ARCHITECTURE.md](docs/ARCHITECTURE.md): конвейер, очередь, AirPrint-мост, автозапуск, формат данных.
- [SETUP-WINDOWS.md](docs/SETUP-WINDOWS.md): установка с нуля, включая релей и задачу автозапуска.
- [AIRPRINT.md](docs/AIRPRINT.md): как устроен AirPrint, требования к сети, диагностика.
- [TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md): реальные поломки, от симптома до решения.

## Как устроено

```
браузер ──► Express :8090 ──► конвейер ──► PCL5 ──► TCP 9100 ──► принтер
iPhone  ──► IPP 2.0 :631 (Bonjour) ──┘
```

Весь сервис держится на трёх решениях:

1. PDF и документы конвертируются в PCL5 через Ghostscript `-sDEVICE=ljet4`, а не через драйверы HP. PCL6 на этом принтере валится на больших растрах.
2. Задания обрабатываются по одному. LibreOffice не любит параллельные запуски на одном профиле, Ghostscript на 600 dpi загружает процессор, принтер один.
3. AirPrint принимает Print-Job с PDF и передаёт его в тот же конвейер. Что это работает с iOS, обеспечивают форк ipp-printer с IPP 2.0 и полным набором AirPrint-атрибутов, а также анонс по IPv4 и IPv6.

## Другие принтеры

Конвейер не привязан к P2015. Уже настраиваются адрес принтера (сетевой с JetDirect указывается как `ip:9100`), бумага и DPI.

Совместимость определяет язык принтера:

| Язык | Статус |
|---|---|
| PCL5 (HP и совместимые лазерники) | работает из коробки |
| PostScript | добавить `-sDEVICE=ps2write` в Ghostscript |
| PCL XL / цветной PCL | `pxlmono` / `cljet5` в Ghostscript |
| GDI/host-based (некоторые Canon, Brother) | нужен вывод через драйвер Windows в спулер вместо raw-потока |

Для последних двух случаев сервис остаётся основой: меняется последний шаг «PCL5 → TCP 9100», оба входа и конвейер не трогаются.

## API

| Метод | Что делает |
|---|---|
| `POST /api/print` | multipart `files[]` плюс `copies`, `paper`, `orientation`, `dpi`, `dryRun=1` для конвертации без печати |
| `GET /api/jobs?limit=100` | история заданий |
| `POST /api/jobs/:id/retry` | повторить печать сохранённого потока |
| `DELETE /api/jobs` и `DELETE /api/jobs/:id` | очистить историю |
| `GET/PUT /api/settings` | настройки |
| `GET /api/status` | состояние принтера, адреса, очередь |
| `GET /api/health` | `{"ok":true}` |

Проверка без печати:

```bash
curl -F "files=@file.pdf" -F "dryRun=1" http://<ip>:8090/api/print
```

## Ограничения и безопасность

- Аутентификации нет: сеть считается доверенной. От чужих сайтов закрывают Host-allowlist (защита от DNS rebinding), проверка Origin и CSP.
- Firewall пускает 8090 и 631 только из локальной подсети. Профиль правил Any это обход бага Windows, который дропал пакеты при Private-правилах на сети, числящейся Private.
- 60 МБ на файл, 500 страниц, PCL-поток до 150 МБ.
- Очередь последовательная: тяжёлое задание задерживает остальные.
- Сервис работает, пока включена машина с релеем. После сна продолжает.

## Грабли, на которые уже наступали

- Ghostscript error 126: нет `vcruntime140_1.dll`, нужен VC++ Redistributable.
- LibreOffice 0xC0000409 на первом документе: параллельный прогрев профиля конфликтует с конвертацией. Прогрев не нужен.
- Stop/Start задачи планировщика не перезапускает node: дочерний процесс переживает остановку. Используйте `restart-printweb.ps1`.
- ipp-encoder 5.x несовместим с вендорным ipp-printer, закреплена версия 4.0.2.
- iOS не отправлял Print-Job, пока сервер не начал отдавать полный набор AirPrint-атрибутов и `printer-uri` в зоне `.local`. Без `.local` iPhone не резолвит хост.
- iOS кэширует состояние принтера: после ошибок перезагрузите телефон.
- Логи в UTF-8. В PowerShell 5.1 читайте с `-Encoding UTF8`.

## Разработка

```bash
npm run check   # синтаксис всех JS-файлов
npm test        # юнит- и интеграционные тесты (node:test)
npm start       # локальный запуск
```

Тесты поднимают сервер на случайном порту, проверяют конвейер на настоящем Ghostscript (если он установлен) и отправляют задания на фейковый RAW-релей. CI гоняет `npm run check` и `npm test` на каждый push и pull request.

Перед коммитом: [CONTRIBUTING.md](CONTRIBUTING.md). Уязвимости: [SECURITY.md](SECURITY.md).

## Лицензия

MIT, см. [LICENSE](LICENSE).

`lib/vendor/ipp-printer` это форк [ipp-printer](https://github.com/watson/ipp-printer) Томаса Уотсона (MIT) с локальными правками: IPP 2.0, AirPrint-атрибуты и информационные поля, `printer-uri` в зоне `.local`, встроенный Bonjour отключён.
