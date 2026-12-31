'use strict';
// Observe the real main process before it creates its window. No renderer/IPC,
// theme, capture or permission mocks. An optional executable tests an app bundle.
// Usage: node test/e2e-first-frame.js <evidence directory> [packaged executable]
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const WebSocket = require('ws');

const ROOT = path.join(__dirname, '..');
const OUT = path.resolve(process.argv[2] || path.join(require('node:os').tmpdir(), `qc-first-frame-${process.pid}`));
const EXE = process.argv[3] ? path.resolve(process.argv[3]) : null;
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

async function connect(url) {
  const ws = new WebSocket(url);
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  let seq = 0;
  const pending = new Map();
  const events = new Map();
  ws.on('message', data => {
    const message = JSON.parse(String(data));
    if (message.id) {
      const entry = pending.get(message.id);
      if (!entry) return;
      pending.delete(message.id);
      clearTimeout(entry.timer);
      if (message.error) entry.reject(new Error(JSON.stringify(message.error)));
      else entry.resolve(message.result);
    } else {
      const handler = events.get(message.method);
      if (handler) handler(message.params);
    }
  });
  ws.on('close', () => {
    for (const entry of pending.values()) { clearTimeout(entry.timer); entry.reject(new Error('Inspector closed')); }
    pending.clear();
  });
  return {
    on: (name, handler) => events.set(name, handler),
    send: (method, params = {}) => new Promise((resolve, reject) => {
      const id = ++seq;
      const timer = setTimeout(() => { pending.delete(id); reject(new Error(`${method} timed out`)); }, 5000);
      pending.set(id, { resolve, reject, timer });
      ws.send(JSON.stringify({ id, method, params }));
    }),
    close: () => ws.close(),
  };
}

// Evaluated on the initial main-script debugger frame, where require is in scope.
// Register before BrowserWindow creation, then capture the first visible image
// without TCC access. Do not capture hidden content or subscribe to frames: those
// APIs change Chromium's capturer count and can affect the initial show event.
function observe(out) {
  const { app } = require('electron');
  const fs = require('node:fs');
  const path = require('node:path');
  globalThis.__qcFirstFrameQuit = () => app.quit();
  app.on('browser-window-created', (_event, win) => {
    const frames = [];
    let ready = false;
    let shown = false;
    let shownAt = 0;
    let loaded = false;
    let showCaptured = false;
    let settledCaptured = false;
    let finished = false;
    let error = '';
    function record(image, source) {
      if (finished || image.isEmpty()) return;
      const { width, height } = image.getSize();
      const bitmap = image.toBitmap();
      let light = 0;
      let samples = 0;
      for (let y = 8; y < height - 8; y += 4) {
        for (let x = 8; x < width - 8; x += 4) {
          const i = (y * width + x) * 4;
          if (bitmap[i] >= 180 && bitmap[i + 1] >= 180 && bitmap[i + 2] >= 180) light++;
          samples++;
        }
      }
      const frame = { source, visible: win.isVisible(), width, height, lightFraction: light / samples };
      frames.push(frame);
      if (frames.length === 1 || source !== 'compositor') fs.writeFileSync(path.join(out, `${source}-first.png`), image.toPNG());
    }
    function settle() {
      if (!shown || !loaded || !showCaptured || !settledCaptured || finished || Date.now() - shownAt < 1000) return;
      finished = true;
      globalThis.__qcFirstFrameResult = {
        packaged: app.isPackaged, appPath: app.getAppPath(), version: app.getVersion(),
        electron: process.versions.electron, platform: process.platform,
        readyToShow: ready, backgroundColor: win.getBackgroundColor(), url: win.webContents.getURL(), frames, error,
      };
      fs.writeFileSync(path.join(out, 'frames.json'), JSON.stringify(globalThis.__qcFirstFrameResult, null, 2));
    }
    win.webContents.once('did-finish-load', () => { loaded = true; });
    win.webContents.once('did-fail-load', (_e, code, description) => {
      globalThis.__qcFirstFrameResult = { error: `Load failed: ${code} ${description}` };
    });
    win.once('ready-to-show', () => {
      ready = true;
    });
    win.once('show', () => {
      shown = true;
      shownAt = Date.now();
      win.webContents.capturePage(undefined, { stayHidden: true }).then(image => {
        record(image, 'show');
        showCaptured = true;
      }).catch(err => { error = String(err); showCaptured = true; });
      setTimeout(() => {
        win.webContents.capturePage(undefined, { stayHidden: true }).then(image => {
          record(image, 'settled');
          settledCaptured = true;
        }).catch(err => { error = String(err); settledCaptured = true; });
      }, 1000);
      // Snapshots do not certify every intervening video frame.
      const timer = setInterval(() => { settle(); if (finished) clearInterval(timer); }, 50);
      setTimeout(() => { if (!finished) error = error || 'Visible frame capture did not settle'; }, 5000);
    });
    globalThis.__qcFirstFrameState = () => ({ ready, shown, loaded, showCaptured, settledCaptured, visible: win.isVisible(), frames });
  });
}

async function run(name, userData) {
  const out = path.join(OUT, name);
  fs.mkdirSync(out, { recursive: true });
  const env = { ...process.env, QC_USER_DATA: userData };
  delete env.ELECTRON_RUN_AS_NODE;
  // Exercise production startup without dev-only snapshot/theme/position switches.
  for (const key of Object.keys(env)) if (key.startsWith('QC_') && key !== 'QC_USER_DATA') delete env[key];
  const flags = process.env.QC_NO_SANDBOX === '1' ? ['--no-sandbox'] : [];
  const child = spawn(EXE || require('electron'), [...flags, '--inspect-brk=0', ...(!EXE ? [ROOT] : [])], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  let startupError;
  child.on('error', err => { startupError = err; });
  const exited = new Promise(resolve => child.once('exit', (code, signal) => resolve({ code, signal })));
  child.stdout.on('data', data => { output += data; });
  child.stderr.on('data', data => { output += data; });
  let client;
  let failure;
  try {
    const deadline = Date.now() + 20000;
    let inspector;
    while (!(inspector = output.match(/Debugger listening on (ws:\/\/[^\s]+)/))) {
      if (startupError) throw startupError;
      if (child.exitCode !== null || child.signalCode || Date.now() > deadline) throw new Error(`Main inspector unavailable: ${output}`);
      await delay(50);
    }
    client = await connect(inspector[1]);
    let paused;
    const scripts = new Map();
    client.on('Debugger.scriptParsed', value => scripts.set(value.scriptId, value.url));
    client.on('Debugger.paused', value => { paused = value; });
    await client.send('Debugger.enable');
    await client.send('Debugger.setBreakpointByUrl', { urlRegex: '/src/main\\.js$', lineNumber: 0 });
    await client.send('Runtime.runIfWaitingForDebugger');
    for (;;) {
      while (!paused) { if (Date.now() > deadline) throw new Error('Main script did not pause'); await delay(20); }
      const url = scripts.get(paused.callFrames[0].location.scriptId) || paused.callFrames[0].url;
      if (/\/src\/main\.js$/.test(url)) break;
      paused = null;
      await client.send('Debugger.resume');
    }
    const installed = await client.send('Debugger.evaluateOnCallFrame', {
      callFrameId: paused.callFrames[0].callFrameId,
      expression: `(${observe.toString()})(${JSON.stringify(out)})`,
    });
    assert.ok(!installed.exceptionDetails, JSON.stringify(installed.exceptionDetails));
    await client.send('Debugger.resume');
    let result;
    while (!result) {
      const response = await client.send('Runtime.evaluate', { expression: 'globalThis.__qcFirstFrameResult || null', returnByValue: true });
      assert.ok(!response.exceptionDetails, JSON.stringify(response.exceptionDetails));
      result = response.result.value;
      if (!result && Date.now() > deadline) {
        const state = await client.send('Runtime.evaluate', { expression: 'globalThis.__qcFirstFrameState?.()', returnByValue: true });
        throw new Error(`First frame observation timed out: ${JSON.stringify(state.result.value)}`);
      }
      if (!result) await delay(50);
    }
    assert.equal(result.error, '');
    assert.equal(result.packaged, Boolean(EXE));
    assert.equal(new URL(result.url).searchParams.get('theme'), 'light');
    assert.equal(result.backgroundColor.toLowerCase().slice(-6), 'f5f6f8');
    assert.equal(result.readyToShow, true);
    assert.ok(result.frames.some(frame => frame.source === 'show' && frame.visible), 'No visible show frame observed');
    assert.ok(result.frames.some(frame => frame.source === 'settled' && frame.visible), 'No settled image observed');
    for (const [i, frame] of result.frames.entries()) {
      assert.ok(frame.lightFraction >= 0.8, `${name} frame ${i} was dark: ${JSON.stringify(frame)}`);
    }
    console.log(`PASS ${name}: packaged=${result.packaged} observations=${result.frames.length} firstLight=${result.frames[0].lightFraction.toFixed(4)} background=${result.backgroundColor}`);
  } catch (err) {
    failure = err;
    throw err;
  } finally {
    if (client) {
      await client.send('Runtime.evaluate', { expression: 'globalThis.__qcFirstFrameQuit?.()' }).catch(() => {});
      client.close();
    }
    if (child.exitCode === null && !child.signalCode) {
      const stopped = await Promise.race([exited, delay(3000).then(() => null)]);
      if (!stopped) child.kill('SIGKILL');
    }
    const exit = startupError ? { error: startupError.message } : await exited;
    fs.writeFileSync(path.join(out, 'process.log'), output);
    fs.writeFileSync(path.join(out, 'exit.json'), JSON.stringify(exit));
    if (!failure) assert.equal(exit.code, 0, `App exit: ${JSON.stringify(exit)}\n${output}`);
  }
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const userData = fs.mkdtempSync(path.join(OUT, 'userdata-'));
  fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({
    theme: 'light', onboarded: true, checkUpdates: false, saveSessions: false,
    captureMic: false, captureSystem: false, opacity: 1, hideDockIcon: false,
  }));
  await run('cold', userData);
  assert.equal(JSON.parse(fs.readFileSync(path.join(userData, 'settings.json'), 'utf8')).theme, 'light');
  await run('restart', userData);
}

main().catch(err => { console.error(err); process.exitCode = 1; });
