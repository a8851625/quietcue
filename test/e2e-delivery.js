'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const WebSocket = require('ws');
const assert = require('node:assert/strict');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const root = path.resolve(__dirname, '..');
const out = path.resolve(process.argv[2] || path.join(root, 'out', 'delivery'));
async function main() {
  fs.mkdirSync(out, { recursive: true });
  const userData = fs.mkdtempSync(path.join(out, 'user-')), picker = path.join(userData, 'picker.json'), target = path.join(userData, 'diagnostic.json');
  fs.writeFileSync(picker, JSON.stringify({ filePath: target }));
  fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ onboarded: true, checkUpdates: false, deepseekKey: 'raw:SYNTHETIC_PRIVATE_KEY', context: 'PRIVATE_DOCUMENT_BODY', asrBaseUrl: 'https://user:SYNTHETIC_PRIVATE_KEY@host/?token=SYNTHETIC_PRIVATE_KEY' }));
  const env = { ...process.env, QC_USER_DATA: userData, QC_DELIVERY_PICKER: picker }; delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(require('electron'), [...(process.env.QC_NO_SANDBOX === '1' ? ['--no-sandbox'] : []), '--remote-debugging-port=0', path.join(__dirname, 'delivery-host.js')], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let logs = '', socket;
  for (const stream of [child.stdout, child.stderr]) stream.on('data', d => { logs = (logs + d).slice(-20000); });
  try {
    let port;
    for (let i = 0; i < 200; i++) {
      const found = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/.exec(logs);
      if (found) { port = found[1]; break; }
      if (child.exitCode !== null || child.signalCode !== null) throw new Error(`Electron exited ${child.exitCode}/${child.signalCode}: ${logs}`);
      await wait(50);
    }
    if (!port) throw new Error('Electron debugging endpoint timeout: ' + logs);
    let page;
    for (let i = 0; i < 100; i++) {
      page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(p => p.type === 'page' && p.url.includes('index.html'));
      if (page) break; await wait(50);
    }
    if (!page) throw new Error('real renderer did not load');
    socket = new WebSocket(page.webSocketDebuggerUrl); await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
    let sequence = 0; const pending = new Map();
    socket.on('message', data => { const message = JSON.parse(String(data)); const callback = pending.get(message.id); if (callback) { pending.delete(message.id); callback(message); } });
    socket.on('close', () => { for (const resolve of pending.values()) resolve({ error: { message: 'debugging connection closed' } }); pending.clear(); });
    async function evaluate(expression) {
      const id = ++sequence;
      const response = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => { pending.delete(id); reject(new Error('IPC evaluation timed out')); }, 10000);
        pending.set(id, message => { clearTimeout(timer); resolve(message); });
        socket.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
      });
      if (response.error || response.result?.exceptionDetails) throw new Error(JSON.stringify(response.error || response.result.exceptionDetails));
      return response.result.result.value;
    }
    for (let i = 0; i < 100 && !await evaluate('Boolean(window.qc && document.getElementById("btnExportDiagnostics"))'); i++) await wait(50);
    assert.equal(await evaluate('typeof window.qc.exportDiagnostics'), 'function');
    assert.deepEqual(await evaluate('window.qc.exportDiagnostics()'), { ok: true });
    const text = fs.readFileSync(target, 'utf8'), bundle = JSON.parse(text);
    assert.doesNotMatch(text, /SYNTHETIC_PRIVATE_KEY|PRIVATE_DOCUMENT_BODY|token|https:\/\/|settings/);
    assert.equal(bundle.application, 'QuietCue'); assert.equal(bundle.recognition, 'UNMEASURED');
    assert.ok(bundle.events.some(e => e.scope === 'startup' && e.category === 'ready'));
    console.log('PASS real main/preload/IPC: bounded diagnostic export excludes synthetic credentials/documents');
    fs.writeFileSync(picker, JSON.stringify({ filePath: path.join(userData, 'missing', 'diagnostics.json') }));
    const failure = await evaluate('window.qc.exportDiagnostics()'); assert.equal(failure.ok, false); assert.match(failure.error, /导出失败/);
    fs.writeFileSync(picker, JSON.stringify({ canceled: true })); assert.deepEqual(await evaluate('window.qc.exportDiagnostics()'), { ok: true, canceled: true });
    const stopped = await evaluate('window.qc.disableUpdates()'); assert.equal(stopped.status, 'disabled');
    assert.equal((await evaluate('window.qc.checkUpdate()')).update.status, 'disabled');
    await evaluate('window.qc.applyUpdate()'); assert.equal((await evaluate('window.qc.checkUpdate()')).update.status, 'disabled');
    console.log('PASS real IPC: write failure, picker cancellation and session update stop');
  } catch (error) {
    throw new Error(`${error.message}; Electron exit=${child.exitCode}/${child.signalCode}; ${logs.replace(/SYNTHETIC_PRIVATE_KEY|PRIVATE_DOCUMENT_BODY/g, '[REDACTED]')}`);
  } finally {
    socket?.close();
    if (child.exitCode === null && child.signalCode === null) { child.kill(); await Promise.race([new Promise(resolve => child.once('exit', resolve)), wait(2000)]); if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); }
  }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
