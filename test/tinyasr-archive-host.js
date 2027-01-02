'use strict';
// Test-only Electron host: use Node Worker to load the installed ASAR runtime path.
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const { app } = require('electron');
const archive = process.argv.at(-1);
app.setPath('userData', path.join(path.dirname(archive), 'tinyasr-smoke-userData'));
app.commandLine.appendSwitch('disable-gpu');
app.whenReady().then(() => {
  const worker = new Worker(path.join(archive, 'src/lib/tinyasr-worker.js'), { workerData: { smoke: true } });
  const timeout = setTimeout(() => { console.error('ASAR Worker timed out'); worker.terminate(); app.exit(1); }, 10000);
  worker.once('message', msg => { if (msg.type !== 'ready' || msg.runtimeVersion !== 10) { console.error(msg); app.exit(1); } else console.log('ASAR tinyasr Worker: PASS; API v10; recognition UNMEASURED'); });
  worker.once('error', err => { console.error(err); clearTimeout(timeout); app.exit(1); });
  worker.once('exit', code => { clearTimeout(timeout); app.exit(code); });
});
