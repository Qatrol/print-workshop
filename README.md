# Печатный цех

Локальный веб-сервис печати для старого сетевого принтера, который не умеет ничего современного. Открываешь сайт с любого устройства в сети — телефона или ПК — кидаешь файл, сервер сам его конвертирует и отдаёт принтеру сырым потоком PCL5. iPhone/iPad при этом видят принтер в стандартном меню печати (AirPrint).

Проект написан под HP LaserJet P2015, но конвейер «файл → PDF → PCL5 → RAW 9100» работает с любым принтером, понимающим PCL.

## Скриншоты

| Вкладка «Печать» | Журнал | Телефон |
|---|---|---|
| ![Печать](screenshots/print.png) | ![Журнал](screenshots/jobs.png) | ![Мобильный](screenshots/mobile.png) |

## Что умеет

- **Любой файл из браузера**: PDF, картинки (JPEG/PNG/WebP/BMP/GIF/TIFF), Word, Excel, PowerPoint, txt/md/csv/html — до 100 файлов по 60 МБ за раз.
- **Сам конвертирует**: PDF и картинки — через pdf-lib и Ghostscript, офисные — через LibreOffice headless.
- **Печатает надёжно**: PCL5 через Ghostscript (`-sDEVICE=ljet4`) отдаётся в RAW-релей принтера по TCP 9100. Штатный PCL6-драйвер HP валился на тяжёлых растрах — этот путь проверен на 40-страничных сканах.
- **AirPrint**: сервис анонсируется в Bonjour и принимает IPP (1.1 и 2.0) на порту 631 — iPhone видит «HP LaserJet P2015» в меню печати и печатает напрямую.
- **Страницы 1:1**: Word/PDF A4 печатается без масштабирования и без добавления полей; чужие форматы (A3, Letter) вписываются в лист.
- **Формы и подписи не теряются**: PDF с аннотациями (заполненные формы, штампы, подписи) уходит в Ghostscript, который их рисует.
- **Веб-интерфейс**: вкладки «Печать», «Журнал», «Настройки», светлая/тёмная тема, QR на адрес, работает с телефона.
- **Автозапуск**: задача планировщика Windows от SYSTEM при старте машины, скрытый супервизор с автоперезапуском.

## Как это устроено

```
браузер ──► Node/Express :8090 ──► конвейер ──► PCL5 ──► TCP 9100 ──► принтер
iPhone  ──► IPP :631 (Bonjour)  ──┘
```

| Компонент | Что делает |
|---|---|
| `server.js` | Express: API, статика, Host-allowlist, CSP |
| `lib/convert.js` | pdf-lib (перевёрстка, формы), sharp (картинки), LibreOffice (офис), Ghostscript (PCL5) |
| `lib/jobs.js` | последовательная очередь, история, повторы, очистка |
| `lib/printer.js` | RAW-отправка PCL на релей |
| `lib/airprint.js` | IPP-сервер и Bonjour-анонс для iPhone |
| `lib/vendor/ipp-printer` | форк [ipp-printer](https://github.com/watson/ipp-printer) с поддержкой IPP 2.0 |
| `public/` | ванильный фронт без сборщика |
| `scripts/` | установка/перезапуск/остановка автозапуска |

## Требования

- Windows 10/11 (сервис использует задачи планировщика и RAW-печать; на Linux понадобится замена автозапуска).
- Node.js 20+ (проверено на 24).
- [Ghostscript](https://ghostscript.com/releases/gsdnld.html) 10.x — положить в `tools/gs` или установить системно (сервис ищет `tools/gs/bin/gswin64c.exe`, `C:\Program Files\gs\*`).
- [LibreOffice](https://libreoffice.org) — если нужны docx/xlsx/pptx.
- На чистой Windows Ghostscript 10.08 требует **VC++ Redistributable 2015–2022 x64** (иначе ошибка `Can't load DLL, error code 126`).
- RAW-релей: TCP-порт 9100 на машине, где принтер подключён по USB. В этой инсталляции — небольшой PowerShell-релей, который принимает TCP-поток и отдаёт его в спулер через `WritePrinter` (datatype RAW); подойдёт любой raw-принт-сервер.

## Установка

```bash
git clone https://github.com/Qatrol/print-web.git
cd print-web
npm ci
```

Скачать Ghostscript и положить в `tools/gs` (или установить системно):

```bash
# портативно: скачайте gs*win64.zip, распакуйте так, чтобы был tools/gs/bin/gswin64c.exe
```

Запуск вручную:

```bash
node server.js
```

Сайт: `http://<ip-машины>:8090`.

Настройки (адрес релея, бумага, dpi) — вкладка «Настройки» или `data/settings.json`:

```json
{
  "printerHost": "127.0.0.1",
  "printerPort": 9100,
  "paper": "A4",
  "dpi": 300
}
```

### Автозапуск (Windows)

1. Поправьте пути в `scripts/install-autostart-system.ps1` (по умолчанию `C:\PrintWeb\app` и `C:\PrintWeb\node\node.exe`).
2. Запустите от администратора:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\install-autostart-system.ps1
```

Скрипт создаёт задачу `PrintWeb` (SYSTEM, AtStartup, скрытый VBS-супервизор, 3 рестарта), правила фаервола для 8090/TCP, 631/TCP и 5353/UDP (Private/Domain, LocalSubnet).

Обслуживание:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\restart-printweb.ps1  # перезапуск после обновления
powershell -ExecutionPolicy Bypass -File scripts\stop-printweb.ps1     # остановить
```

Удалить автозапуск: `Unregister-ScheduledTask -TaskName PrintWeb`.

> Домашняя сеть должна быть помечена как Private (`Set-NetConnectionProfile -Name '<SSID>' -NetworkCategory Private`), иначе в профиле Public сервис намеренно недоступен.

## API

| Метод | Что делает |
|---|---|
| `POST /api/print` | multipart `files[]` + `copies`, `paper`, `orientation`, `dpi`, `dryRun=1` (конвертировать без печати) |
| `GET /api/jobs?limit=100` | история заданий |
| `POST /api/jobs/:id/retry` | повторить печать сохранённого потока |
| `DELETE /api/jobs` / `DELETE /api/jobs/:id` | очистить историю |
| `GET/PUT /api/settings` | настройки |
| `GET /api/status` | состояние принтера, адреса, очередь |
| `GET /api/health` | `{"ok":true}` |

Проверка без печати:

```bash
curl -F "files=@file.pdf" -F "dryRun=1" http://<ip>:8090/api/print
```

## Ограничения и безопасность

- Аутентификации нет — сеть считается доверенной (осознанно). От чужих сайтов закрывают Host-allowlist (DNS rebinding), проверка Origin и CSP.
- Firewall пускает порты только в Private/Domain и только из локальной подсети.
- 60 МБ на файл, 500 страниц, PCL-поток до 150 МБ.
- Очередь последовательная: одно тяжёлое задание задерживает остальные (так и задумано — LibreOffice и Ghostscript не любят параллельность).
- Сервис работает только когда включена машина с релеем; после сна — продолжает.

## Грабли, на которые уже наступали

- **Ghostscript error 126** на чистой Windows — нет `vcruntime140_1.dll`; ставится VC++ Redistributable.
- **LibreOffice 0xC0000409 при первом документе** — параллельный «прогрев профиля» конфликтует с конвертацией; прогрев не нужен, профиль создаётся первым документом.
- **Задача SYSTEM не перезапускает node** через Stop/Start планировщика — дочерний процесс переживает остановку; гасите через `scripts\stop-printweb.ps1` (kill процесса на 8090).
- **ipp-encoder 5.x** несовместим с вендорным ipp-printer — закреплена версия 4.0.2.
- Логи в UTF-8; в PowerShell 5.1 читать с `-Encoding UTF8`.

## Лицензия

MIT — см. [LICENSE](LICENSE).

Вендорный `lib/vendor/ipp-printer` — MIT, Thomas Watson ([ipp-printer](https://github.com/watson/ipp-printer)), с локальными правками: поддержка IPP 2.0, AirPrint-атрибуты, отключён встроенный Bonjour.
