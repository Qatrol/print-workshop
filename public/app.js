(() => {
  'use strict';

  const $ = (sel) => document.querySelector(sel);

  const state = {
    files: [],
    copies: 1,
    paper: 'A4',
    orientation: 'auto',
    dpi: 300,
    uploading: false,
    jobs: [],
    status: null,
    lastJobsHash: '',
    toastTimer: null,
    defaultsApplied: false,
  };

  const STATUS_LABELS = {
    queued: 'в очереди',
    converting: 'конвертация',
    printing: 'печать',
    done: 'готово',
    error: 'ошибка',
  };

  const IMAGE_EXT = ['jpg', 'jpeg', 'png', 'webp', 'bmp', 'gif', 'tif', 'tiff', 'avif'];

  // ── Служебное ──────────────────────────────────────

  function plural(n, one, few, many) {
    const m10 = n % 10;
    const m100 = n % 100;
    if (m10 === 1 && m100 !== 11) return one;
    if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
    return many;
  }

  function fmtSize(bytes) {
    if (bytes >= 1048576) return (bytes / 1048576).toFixed(1) + ' МБ';
    if (bytes >= 1024) return Math.round(bytes / 1024) + ' КБ';
    return bytes + ' Б';
  }

  function fmtTime(iso) {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    const now = new Date();
    const hm = d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
    if (d.toDateString() === now.toDateString()) return hm;
    return d.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit' }) + ' ' + hm;
  }

  function toast(message, isError = false) {
    const el = $('#toast');
    el.textContent = message;
    el.classList.toggle('err', Boolean(isError));
    el.hidden = false;
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => { el.hidden = true; }, 4500);
  }

  async function api(path, opts) {
    const res = await fetch(path, { ...opts, signal: AbortSignal.timeout(30000) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'HTTP ' + res.status);
    return data;
  }

  // ── Вкладки ────────────────────────────────────────

  const tabs = [...document.querySelectorAll('.tab')];
  const PANELS = ['print', 'jobs', 'settings'];
  let currentTab = 'print';

  function selectTab(name) {
    const prev = currentTab;
    currentTab = name;
    for (const t of tabs) t.setAttribute('aria-selected', String(t.id === 'tab-' + name));
    for (const p of PANELS) $('#panel-' + p).hidden = p !== name;
    // Форму не перезагружаем при повторном клике по активной вкладке:
    // иначе потеряются несохранённые правки.
    if (name === 'settings' && prev !== 'settings') loadSettings();
    if (name === 'jobs') refreshJobs(true);
  }

  tabs.forEach((t) => t.addEventListener('click', () => selectTab(t.id.slice(4))));

  // ── Тема ───────────────────────────────────────────

  function syncThemeLabel() {
    const dark = document.documentElement.dataset.theme === 'dark';
    $('#theme-toggle').title = dark ? 'Светлая тема' : 'Тёмная тема';
  }

  syncThemeLabel();
  $('#theme-toggle').addEventListener('click', () => {
    const dark = document.documentElement.dataset.theme !== 'dark';
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    try { localStorage.setItem('pw-theme', dark ? 'dark' : 'light'); } catch { /* приватный режим */ }
    syncThemeLabel();
  });

  // ── Файлы ──────────────────────────────────────────

  const fileInput = $('#file-input');
  const dropzone = $('#dropzone');
  const fileListEl = $('#file-list');

  function fileKindBadge(file) {
    const name = String(file.name || '').toLowerCase();
    const ext = name.includes('.') ? name.split('.').pop() : '';
    if (ext === 'pdf') return 'PDF';
    if (IMAGE_EXT.includes(ext)) return 'ФОТО';
    if (['doc', 'docx', 'odt', 'rtf'].includes(ext)) return 'ДОК';
    if (['xls', 'xlsx', 'ods', 'csv'].includes(ext)) return 'ТАБЛ';
    if (['ppt', 'pptx', 'odp'].includes(ext)) return 'ПРЕЗ';
    if (['txt', 'md', 'html', 'htm'].includes(ext)) return 'ТЕКСТ';
    return 'ФАЙЛ';
  }

  function updatePrintBtn() {
    const btn = $('#print-btn');
    btn.disabled = state.uploading || state.files.length === 0;
    const total = state.files.reduce((sum, f) => sum + f.file.size, 0);
    $('#print-btn-meta').textContent = state.files.length
      ? state.files.length + ' ' + plural(state.files.length, 'файл', 'файла', 'файлов') + ' · ' + fmtSize(total)
      : '';
  }

  function renderFiles() {
    fileListEl.textContent = '';
    for (const item of state.files) {
      const li = document.createElement('li');
      li.className = 'file-item';

      const badge = document.createElement('span');
      badge.className = 'badge-kind';
      badge.textContent = fileKindBadge(item.file);

      const name = document.createElement('span');
      name.className = 'file-name';
      name.textContent = item.file.name;
      name.title = item.file.name;

      const size = document.createElement('span');
      size.className = 'file-size';
      size.textContent = fmtSize(item.file.size);

      const remove = document.createElement('button');
      remove.className = 'file-remove';
      remove.type = 'button';
      remove.textContent = '×';
      remove.setAttribute('aria-label', 'Убрать ' + item.file.name);
      remove.addEventListener('click', () => {
        state.files = state.files.filter((f) => f.id !== item.id);
        renderFiles();
      });

      li.append(badge, name, size, remove);
      fileListEl.append(li);
    }
    updatePrintBtn();
  }

  function addFiles(list) {
    for (const file of list) {
      if (state.files.length >= 100) {
        toast('Максимум 100 файлов за раз', true);
        break;
      }
      if (file.size > 60 * 1024 * 1024) {
        toast(file.name + ': больше 60 МБ', true);
        continue;
      }
      if (state.files.some((f) => f.file.name === file.name && f.file.size === file.size)) continue;
      state.files.push({ id: Math.random().toString(36).slice(2), file });
    }
    renderFiles();
  }

  dropzone.addEventListener('click', () => fileInput.click());
  dropzone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      fileInput.click();
    }
  });
  fileInput.addEventListener('change', () => {
    addFiles([...fileInput.files]);
    fileInput.value = '';
  });
  ['dragenter', 'dragover'].forEach((ev) => {
    dropzone.addEventListener(ev, (e) => {
      e.preventDefault();
      dropzone.classList.add('over');
    });
  });
  ['dragleave', 'drop'].forEach((ev) => {
    dropzone.addEventListener(ev, (e) => {
      e.preventDefault();
      dropzone.classList.remove('over');
    });
  });
  dropzone.addEventListener('drop', (e) => {
    if (e.dataTransfer && e.dataTransfer.files) addFiles([...e.dataTransfer.files]);
  });

  // ── Опции печати ───────────────────────────────────

  function setSegment(id, value) {
    const el = $('#' + id);
    [...el.querySelectorAll('button')].forEach((b) => {
      b.classList.toggle('on', b.dataset.value === String(value));
    });
  }

  let segmentsTouched = false;

  function bindSegmented(id, key, cast) {
    const el = $('#' + id);
    el.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-value]');
      if (!btn) return;
      [...el.querySelectorAll('button')].forEach((b) => b.classList.toggle('on', b === btn));
      state[key] = cast ? cast(btn.dataset.value) : btn.dataset.value;
      segmentsTouched = true;
    });
  }

  bindSegmented('seg-paper', 'paper');
  bindSegmented('seg-orientation', 'orientation');
  bindSegmented('seg-dpi', 'dpi', Number);

  function renderCopies() {
    $('#copies-value').textContent = String(state.copies);
    $('#copies-minus').disabled = state.copies <= 1;
    $('#copies-plus').disabled = state.copies >= 9;
  }

  $('#copies-minus').addEventListener('click', () => {
    state.copies = Math.max(1, state.copies - 1);
    renderCopies();
  });
  $('#copies-plus').addEventListener('click', () => {
    state.copies = Math.min(9, state.copies + 1);
    renderCopies();
  });
  renderCopies();

  // ── Отправка ───────────────────────────────────────

  function setProgress(value, indeterminate) {
    const box = $('#upload-progress');
    const bar = $('#upload-bar');
    box.hidden = false;
    bar.classList.toggle('indeterminate', Boolean(indeterminate));
    if (!indeterminate) bar.style.width = Math.max(2, Math.min(100, value)) + '%';
  }

  function resetProgress() {
    $('#upload-progress').hidden = true;
    $('#upload-bar').classList.remove('indeterminate');
    $('#upload-bar').style.width = '0';
  }

  $('#print-btn').addEventListener('click', () => {
    if (!state.files.length || state.uploading) return;
    const hint = $('#print-hint');
    hint.classList.remove('err');
    hint.textContent = '';

    const fd = new FormData();
    const sending = [...state.files];
    for (const item of sending) fd.append('files', item.file, item.file.name);
    fd.append('copies', String(state.copies));
    fd.append('paper', state.paper);
    fd.append('orientation', state.orientation);
    fd.append('dpi', String(state.dpi));

    state.uploading = true;
    updatePrintBtn();
    setProgress(0);

    const finishUpload = () => {
      state.uploading = false;
      resetProgress();
      updatePrintBtn();
    };

    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/print');
    xhr.responseType = 'json';
    xhr.timeout = 180000;
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) setProgress((e.loaded / e.total) * 100);
      else setProgress(0, true);
    };
    xhr.upload.onload = () => {
      setProgress(0, true);
      hint.textContent = 'Сервер готовит печать…';
    };
    xhr.onload = () => {
      finishUpload();
      const data = xhr.response || {};
      if (xhr.status >= 200 && xhr.status < 300) {
        const count = (data.jobs || []).length;
        const rejected = data.rejected || [];
        const rejectedNames = new Set(rejected.map((r) => r.fileName));
        // Убираем из списка только реально отправленные файлы;
        // отклонённые остаются, чтобы можно было заменить и отправить снова.
        state.files = state.files.filter(
          (f) => !sending.some((s) => s.id === f.id) || rejectedNames.has(f.file.name),
        );
        renderFiles();
        hint.textContent = '';
        if (rejected.length) {
          toast(
            rejected.length + ' ' + plural(rejected.length, 'файл', 'файла', 'файлов') +
            ' не принято: ' + rejected[0].fileName + ' — ' + rejected[0].error,
            true,
          );
        } else {
          toast('Отправлено на печать: ' + count + ' ' + plural(count, 'файл', 'файла', 'файлов'));
        }
        if (currentTab === 'print') selectTab('jobs');
      } else {
        const rejected = data.rejected || [];
        hint.textContent = rejected.length
          ? rejected.map((r) => r.fileName + ': ' + r.error).join('; ')
          : (data.error || 'Ошибка отправки');
        hint.classList.add('err');
      }
    };
    xhr.ontimeout = () => {
      finishUpload();
      hint.textContent = 'Сервер не ответил вовремя — задание могло уйти, проверьте журнал';
      hint.classList.add('err');
    };
    xhr.onerror = () => {
      finishUpload();
      hint.textContent = 'Нет связи с сервером печати';
      hint.classList.add('err');
    };
    xhr.send(fd);
  });

  // ── Журнал ─────────────────────────────────────────

  function updateTabBadge() {
    const active = state.jobs.filter((j) => ['queued', 'converting', 'printing'].includes(j.status)).length;
    const badge = $('#jobs-count');
    badge.hidden = active === 0;
    badge.textContent = active > 9 ? '9+' : String(active);
  }

  function renderJobs() {
    const list = $('#job-list');
    const empty = $('#jobs-empty');
    list.textContent = '';
    empty.hidden = state.jobs.length > 0;

    for (const job of state.jobs) {
      const opts = job.options || {};
      const li = document.createElement('li');
      li.className = 'job-item';

      const main = document.createElement('div');
      main.className = 'job-main';

      const name = document.createElement('span');
      name.className = 'job-name';
      name.textContent = job.fileName;
      name.title = job.fileName;

      const meta = document.createElement('span');
      meta.className = 'job-meta';
      const bits = [fmtTime(job.createdAt), opts.paper || 'A4'];
      if (job.pages) bits.push(job.pages + ' стр.');
      if (opts.copies > 1) bits.push('×' + opts.copies);
      bits.push(fmtSize(job.size));
      if (opts.dpi === 600) bits.push('600 dpi');
      meta.textContent = bits.join(' · ');

      main.append(name, meta);

      if (job.message && job.status !== 'queued' && job.status !== 'converting' && job.status !== 'printing') {
        const note = document.createElement('span');
        note.className = job.status === 'error' ? 'job-error' : 'job-note';
        note.textContent = job.message;
        main.append(note);
      }

      const stamp = document.createElement('span');
      stamp.className = 'stamp stamp--' + job.status;
      stamp.textContent = STATUS_LABELS[job.status] || job.status;

      li.append(main, stamp);

      if (job.canRetry) {
        const retry = document.createElement('button');
        retry.className = 'job-retry';
        retry.type = 'button';
        retry.title = 'Повторить печать';
        retry.setAttribute('aria-label', 'Повторить печать ' + job.fileName);
        retry.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 12a8 8 0 1 1-2.34-5.66"/><path d="M20 4v5h-5"/></svg>';
        retry.addEventListener('click', () => retryJob(job.id));
        li.append(retry);
      }

      const del = document.createElement('button');
      del.className = 'job-del';
      del.type = 'button';
      del.textContent = '×';
      del.setAttribute('aria-label', 'Удалить из журнала ' + job.fileName);
      del.addEventListener('click', () => deleteJob(job.id));
      li.append(del);

      list.append(li);
    }
  }

  let jobsSeq = 0;
  let jobsLoading = false;

  async function refreshJobs(force) {
    if (jobsLoading) return; // не копим параллельные запросы при подтормаживании сервера
    jobsLoading = true;
    const seq = ++jobsSeq;
    try {
      const data = await api('/api/jobs?limit=100');
      if (seq !== jobsSeq) return; // пришёл устаревший ответ — не перетираем свежий
      const hash = JSON.stringify(data.jobs);
      if (force || hash !== state.lastJobsHash) {
        try {
          state.jobs = data.jobs;
          renderJobs();
          state.lastJobsHash = hash;
          updateTabBadge();
        } catch {
          // Рендер сломался на битой записи: сбрасываем хэш, чтобы повторить
          state.lastJobsHash = '';
        }
      }
    } catch { /* сервер недоступен — статус покажет индикатор в шапке */ } finally {
      jobsLoading = false;
    }
  }

  async function retryJob(id) {
    try {
      await api('/api/jobs/' + id + '/retry', { method: 'POST' });
      toast('Повторно в очереди');
      refreshJobs(true);
    } catch (e) {
      toast(e.message, true);
    }
  }

  async function deleteJob(id) {
    if (!confirm('Удалить задание из журнала? Сохранённый поток для повтора тоже удалится.')) return;
    try {
      await api('/api/jobs/' + id, { method: 'DELETE' });
      refreshJobs(true);
    } catch (e) {
      toast(e.message, true);
    }
  }

  $('#clear-jobs').addEventListener('click', async () => {
    if (!confirm('Очистить всю историю и удалить сохранённые потоки для повтора?')) return;
    try {
      await api('/api/jobs', { method: 'DELETE' });
      state.lastJobsHash = '';
      refreshJobs(true);
    } catch (e) {
      toast(e.message, true);
    }
  });

  // ── Статус ─────────────────────────────────────────

  let statusSeq = 0;

  async function refreshStatus() {
    const seq = ++statusSeq;
    try {
      const data = await api('/api/status');
      if (seq !== statusSeq) return;
      state.status = data;
      const ok = data.printer.reachable;
      $('#printer-dot').classList.toggle('bad', !ok);
      $('#printer-state').textContent = 'HP LaserJet P2015 · ' + (ok ? 'на связи' : 'не отвечает');
      const badge = $('#net-badge');
      const primary = data.primary || (data.addresses && data.addresses[0]) || null;
      if (primary) {
        badge.textContent = primary.address + ':' + data.port;
        badge.hidden = false;
      } else {
        badge.hidden = true;
      }
      if (!$('#panel-settings').hidden) fillStatusBits();
    } catch {
      $('#printer-dot').classList.add('bad');
      $('#printer-state').textContent = 'сервер печати не отвечает';
    }
  }

  // ── Настройки ──────────────────────────────────────

  function fillStatusBits() {
    const data = state.status;
    if (!data) return;
    const primary = data.primary || (data.addresses && data.addresses[0]);
    $('#server-addr').textContent = primary ? 'http://' + primary.address + ':' + data.port + '/' : '—';
    $('#service-info').textContent =
      'Версия ' + data.version +
      ' · принтер ' + data.printer.host + ':' + data.printer.port +
      ' · ' + (data.printer.reachable ? 'релей доступен' : 'релей недоступен');
  }

  async function loadSettings() {
    try {
      const data = await api('/api/settings');
      const s = data.settings;
      const form = $('#settings-form');
      form.elements.printerHost.value = s.printerHost;
      form.elements.printerPort.value = s.printerPort;
      form.elements.paper.value = s.paper;
      form.elements.dpi.value = String(s.dpi);
      if (!state.defaultsApplied && !segmentsTouched) {
        state.defaultsApplied = true;
        state.paper = s.paper;
        state.dpi = s.dpi;
        setSegment('seg-paper', state.paper);
        setSegment('seg-dpi', state.dpi);
      }
    } catch { /* форма просто останется как есть */ }
    $('#qr').src = '/api/qr.svg?ts=' + Date.now();
    if (!$('#panel-settings').hidden) fillStatusBits();
  }

  $('#settings-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    const note = $('#settings-note');
    note.classList.remove('err');
    note.textContent = '';
    try {
      const data = await api('/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          printerHost: form.elements.printerHost.value.trim(),
          printerPort: Number(form.elements.printerPort.value),
          paper: form.elements.paper.value,
          dpi: Number(form.elements.dpi.value),
        }),
      });
      const saved = data.settings;
      if (!segmentsTouched) {
        state.paper = saved.paper;
        state.dpi = saved.dpi;
        setSegment('seg-paper', state.paper);
        setSegment('seg-dpi', state.dpi);
      }
      note.textContent = 'Сохранено';
      clearTimeout(state.noteTimer);
      state.noteTimer = setTimeout(() => { note.textContent = ''; }, 3000);
      refreshStatus();
    } catch (err) {
      note.classList.add('err');
      note.textContent = err.message;
    }
  });

  // ── Старт ──────────────────────────────────────────

  renderFiles();
  renderJobs();
  refreshStatus();
  refreshJobs(true);
  loadSettings();

  setInterval(() => { if (!document.hidden) refreshJobs(); }, 2500);
  setInterval(() => { if (!document.hidden) refreshStatus(); }, 15000);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      refreshJobs();
      refreshStatus();
    }
  });
})();
