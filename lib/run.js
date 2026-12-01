'use strict';

const { spawn } = require('node:child_process');

/**
 * Запуск внешней утилиты без окна консоли, с таймаутом и сбором вывода.
 * @param {string} cmd
 * @param {string[]} args
 * @param {{cwd?: string, timeout?: number, env?: Record<string,string>}} [opts]
 * @returns {Promise<{stdout: string, stderr: string}>}
 */
function run(cmd, args, opts = {}) {
  const { cwd, timeout = 60000, env } = opts;
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd,
      windowsHide: true,
      env: env ? { ...process.env, ...env } : process.env,
    });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (fn) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };
    const timer = setTimeout(() => {
      finish(() => {
        const err = new Error(`Процесс ${cmd} не уложился в ${Math.round(timeout / 1000)} с`);
        // LibreOffice плодит дочерние soffice.bin — убиваем дерево, иначе оно останется висеть.
        const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
          windowsHide: true,
          stdio: 'ignore',
        });
        let done = false;
        const settle = () => {
          if (done) return;
          done = true;
          reject(err);
        };
        killer.on('error', () => {
          try { child.kill(); } catch { /* уже умер */ }
          settle();
        });
        killer.on('close', settle);
        setTimeout(settle, 5000).unref();
      });
    }, timeout);

    // Держим только хвост вывода: PostScript-цикл печати может залить память.
    const CAP = 64 * 1024;
    child.stdout.on('data', (d) => {
      if (stdout.length < CAP) stdout += d.toString('utf8').slice(0, CAP - stdout.length);
    });
    child.stderr.on('data', (d) => {
      if (stderr.length < CAP) stderr += d.toString('utf8').slice(0, CAP - stderr.length);
    });
    child.on('error', (err) => finish(() => reject(new Error(`Не удалось запустить ${cmd}: ${err.message}`))));
    child.on('close', (code) => {
      finish(() => {
        if (code === 0) {
          resolve({ stdout, stderr });
        } else {
          const tail = stderr.trim().split('\n').slice(-3).join(' | ');
          reject(new Error(`${cmd} завершился с кодом ${code}${tail ? ': ' + tail : ''}`));
        }
      });
    });
  });
}

module.exports = { run };
