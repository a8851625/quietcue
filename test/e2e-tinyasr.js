'use strict';
// Real Electron main/renderer + deterministic protocol Worker and generated audio. No model-quality claim.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const http = require('node:http');
const { gzipSync } = require('node:zlib');
const { createHash } = require('node:crypto');
const { WebSocketServer } = require('ws');
const ROOT = path.join(__dirname, '..');
const OUT = path.resolve(process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'qc-e2e-tiny-')));
fs.mkdirSync(OUT, { recursive: true });
const wait = ms => new Promise(r => setTimeout(r, ms));
let failures = 0;
const check = (name, ok) => { console.log(`${ok ? '✔' : '✘'} ${name}`); if (!ok) failures++; };
async function main() {
  process.exitCode = 1;
  const watchdog = setTimeout(() => { console.error('E2E watchdog: incomplete execution'); process.exit(1); }, 90000);
  console.log('tinyasr E2E: starting real Electron host');
  const dir = path.join(OUT, 'fixtures'); fs.mkdirSync(dir, { recursive: true });
  const lock = { modelRevision: '1'.repeat(40), files: {} }, rows = [];
  for (const [id, archive, languages] of [['zh', 'zh.tzf.gz', ['zh-Hans', 'zh-Hant']], ['silero-vad', 'silero_vad.onnx.gz', ['silero-vad']], ['tinylid', 'tinylid.bin.gz', ['tinylid']], ['en', 'en-ru-uk.tzf.gz', ['en']]]) {
    const raw = Buffer.from(`test-only ${id} model protocol fixture`.repeat(20)), gz = gzipSync(raw);
    fs.writeFileSync(path.join(dir, archive), gz);
    lock.files[id] = { archive, bytes: gz.length, sha256: createHash('sha256').update(gz).digest('hex') };
    rows.push({ languages, version: 10, model: `https://huggingface.co/TelegramMessenger/TinyASR/resolve/main/models/${archive}` });
  }
  const fixturePath = path.join(OUT, 'fixture.json'); fs.writeFileSync(fixturePath, JSON.stringify({ lock, rows, dir }));
  const userData = path.join(OUT, 'userData'); fs.mkdirSync(userData, { recursive: true });
  fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ onboarded: true, asrProvider: 'tinyasr', asrAdapter: 'tinyasr', saveSessions: false, checkUpdates: false, captureSystem: false, deepseekKey: '', autoAnswer: false, profiles: [{ id: 'test', name: 'Test', context: '张明 tinyasr', customPrompt: '' }], activeProfile: 'test' }));
  const wav = path.join(dir, 'tone.wav'); require('./audio-fixture').writeSynthWav(wav, 2, 48000);
  const port = 21000 + Math.floor(Math.random() * 19000);
  const env = { ...process.env, QC_USER_DATA: userData, QC_TINY_FIXTURE: fixturePath }; delete env.ELECTRON_RUN_AS_NODE;
  const apiRequests = () => {
    const file = path.join(dir, 'api-requests.jsonl');
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : [];
  };
  const child = spawn(require('electron'), [...(process.env.QC_NO_SANDBOX === '1' ? ['--no-sandbox'] : []), 'test/tinyasr-host.js', `--remote-debugging-port=${port}`, '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=${wav}`], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let logs = ''; child.stdout.on('data', d => logs += d); child.stderr.on('data', d => logs += d);
  let ws, server, wss;
  try {
    let page;
    for (let i = 0; i < 100; i++) { try { page = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(p => p.type === 'page' && /index.html/.test(p.url)); if (page) break; } catch (_) {} if (child.exitCode !== null) throw new Error(`Electron exited ${child.exitCode}`); await wait(150); }
    if (!page) throw new Error('Electron/CDP startup timed out');
    console.log('tinyasr E2E: CDP target located');
    ws = new WebSocket(page.webSocketDebuggerUrl); const requests = new Map(); let seq = 0;
    ws.onmessage = e => { const msg = JSON.parse(e.data); if (requests.has(msg.id)) { const [resolve, reject] = requests.get(msg.id); requests.delete(msg.id); msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result); } };
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
    console.log('tinyasr E2E: CDP connected');
    const run = async expression => {
      const id = ++seq; const pending = new Promise((resolve, reject) => { const timeout = setTimeout(() => { requests.delete(id); reject(new Error('CDP response timeout; renderer unavailable')); }, 8000); requests.set(id, [value => { clearTimeout(timeout); resolve(value); }, error => { clearTimeout(timeout); reject(error); }]); });
      ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true, userGesture: true } }));
      const result = await pending; if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails)); return result.result.value;
    };
    async function until(expr) { for (let i = 0; i < 150; i++) { const v = await run(expr); if (v) return v; await wait(40); } throw new Error(`Timeout: ${expr}`); }
    await until('window.qc && document.querySelector("[name=asrProvider]")');
    const initial = await run('window.qc.modelStatus()'); check('model status clearly reports missing', initial.models.every(m => m.status === 'missing'));
    const missing = await run('window.qc.localStreamStart("them")'); check('missing models prevent startup with recovery message', !missing.ok && /缺失|导入/.test(missing.error));
    const invalid = await run('window.qc.downloadModel("../escape")'); check('restricted model IPC rejects traversal IDs', !invalid.ok);
    for (const id of ['silero-vad', 'tinylid', 'zh']) {
      fs.writeFileSync(path.join(dir, 'selected'), lock.files[id].archive);
      const imported = await run(`window.qc.importModel(${JSON.stringify(id)})`); check(`offline import ${id} via native picker and main`, imported.ok);
    }
    const state = await run('window.qc.modelStatus()'); check('installed versions and disk usage shown', state.diskBytes > 0 && state.models.filter(m => !m.optional).every(m => m.status === 'installed'));
    await run('window.tinyEvents=[]; window.qc.onAsrEvent(ev=>tinyEvents.push(ev)); true');
    const a = await run('window.qc.localStreamStart("them")'), b = await run('window.qc.localStreamStart("me")'); check('two main-process channels enable without URL or Key', a.ok && b.ok && a.id !== b.id);
    await until(`tinyEvents.filter(e=>e.type==='started' && [${a.id},${b.id}].includes(e.id)).length === 2`);
    await run(`window.qc.localStreamPush(${a.id},Float32Array.from({length:1600},(_,i)=>Math.sin(i)*.1),true); window.qc.localStreamPush(${b.id},new Float32Array(1600).fill(.1),true);true`);
    await until(`tinyEvents.some(e=>e.id===${a.id} && e.type==='text' && !e.final)`);
    check('partial arrives before finish', await run(`!tinyEvents.some(e=>e.id===${a.id} && e.type==='text' && e.final)`));
    await run(`window.qc.localStreamStop(${a.id})`); await until(`tinyEvents.some(e=>e.id===${a.id} && e.type==='closed')`);
    check('final, full correction, EOU and word alignment cross real IPC', await run(`tinyEvents.some(e=>e.id===${a.id}&&e.final&&!e.replace)&&tinyEvents.some(e=>e.id===${a.id}&&e.replace&&e.text==='你们团队有几个人？'&&e.words[0].end===.7)&&tinyEvents.some(e=>e.id===${a.id}&&e.type==='eou')`));
    check('stopping one channel leaves the other running', await run(`!tinyEvents.some(e=>e.id===${b.id}&&e.type==='closed')`));
    const inUse = await run('window.qc.removeModel("zh")'); check('model deletion protects running channel', !inUse.ok && /正在使用/.test(inUse.error));
    await run(`window.qc.localStreamStop(${b.id})`); await until(`tinyEvents.some(e=>e.id===${b.id}&&e.type==='closed')`);
    // Corruption is detected by the same real manager before the protocol Worker is created.
    const installed = JSON.parse(fs.readFileSync(path.join(userData, 'tinyasr-models/zh/installed.json')));
    fs.writeFileSync(path.join(userData, 'tinyasr-models/zh', installed.rawSha256, 'zh.tzf'), Buffer.alloc(installed.bytes));
    const damaged = await run('window.qc.modelStatus()'); check('corrupt model is visible', damaged.models.find(m => m.id === 'zh').status === 'corrupt');
    const broken = await run('window.qc.localStreamStart("them")'); check('corrupt startup stops with repair message', !broken.ok && /损坏/.test(broken.error));
    const calls = [];
    server = http.createServer((req, res) => { calls.push(req.url); req.resume(); res.setHeader('Content-Type', 'application/json'); res.end('{"text":"你好"}'); }); await new Promise(r => server.listen(0, '127.0.0.1', r));
    await run(`window.qc.setSettings({tinyasrFallback:'qwen',asrBaseUrl:'http://127.0.0.1:${server.address().port}/v1',asrModel:'qwen3-asr'})`);
    const fallback = await run('window.qc.localStreamStart("them")'); await until(`tinyEvents.some(e=>e.id===${fallback.id}&&e.type==='started')`);
    await run(`window.qc.localStreamPush(${fallback.id},Float32Array.from({length:16000},(_,i)=>Math.sin(i/10)*.4),true); window.qc.localStreamStop(${fallback.id});true`);
    await until(`tinyEvents.some(e=>e.id===${fallback.id}&&e.type==='closed')`);
    check('Qwen fallback is explicit and actual remote transcript observed', calls.length > 0 && await run(`tinyEvents.some(e=>e.id===${fallback.id}&&e.degraded&&e.adapter==='qwen')`));
    wss = new WebSocketServer({ host: '127.0.0.1', port: 0 }); await new Promise(r => wss.once('listening', r));
    wss.on('connection', socket => socket.on('message', (data, binary) => { if (!binary && JSON.parse(String(data)).is_speaking === false) socket.send(JSON.stringify({ mode: '2pass-offline', text: '你好', timestamp: [[0, 1000]] })); }));
    await run(`window.qc.setSettings({tinyasrFallback:'funasr',asrEngineUrl:'ws://127.0.0.1:${wss.address().port}'})`);
    const fun = await run('window.qc.localStreamStart("them")'); await until(`tinyEvents.some(e=>e.id===${fun.id}&&e.type==='started')`);
    await run(`window.qc.localStreamPush(${fun.id},new Float32Array(1600).fill(.1),true);window.qc.localStreamStop(${fun.id});true`); await until(`tinyEvents.some(e=>e.id===${fun.id}&&e.type==='closed')`);
    check('FunASR fallback is explicit and reaches real WebSocket host', await run(`tinyEvents.some(e=>e.id===${fun.id}&&e.degraded&&e.adapter==='funasr')&&tinyEvents.some(e=>e.id===${fun.id}&&e.final&&e.text==='你好')`));
    fs.writeFileSync(path.join(dir, 'selected'), 'zh.tzf.gz'); check('offline re-import repairs corruption', (await run('window.qc.importModel("zh")')).ok);
    await run("window.qc.setSettings({tinyasrFallback:''})");
    const before = calls.length; const offline = await run('window.qc.localStreamStart("follow")'); await until(`tinyEvents.some(e=>e.id===${offline.id}&&e.type==='started')`);
    await run(`window.qc.localStreamPush(${offline.id},new Float32Array(1600).fill(.1),true);window.qc.localStreamStop(${offline.id});true`); await until(`tinyEvents.some(e=>e.id===${offline.id}&&e.type==='closed')`);
    check('follow channel uses offline entry with no remote ASR requests', calls.length === before && await run(`tinyEvents.some(e=>e.id===${offline.id}&&e.who==='follow'&&e.words)`));
    const configuration = await run('window.qc.getSettings()');
    check('offline case uses default remote LLM URL, empty Key and disabled auto-answer', configuration.deepseekBaseUrl === 'https://api.deepseek.com' && !configuration.deepseekKey && !configuration.autoAnswer);
    const apiBefore = apiRequests().length;
    const listenBefore = await run('tinyEvents.length');
    await run("document.getElementById('btnListen').click(); true");
    await until("document.getElementById('transcriptBody').textContent.includes('你们团队')");
    check('real renderer shows provisional text while listening', await run("document.getElementById('btnListenText').textContent==='停止监听' && !document.getElementById('transcriptBody').textContent.includes('几个人')"));
    await run("document.getElementById('btnListen').click(); true");
    await until("document.getElementById('transcriptBody').textContent.includes('你们团队有几个人')");
    check('real renderer settles corrected final once and stops capture', await run("document.getElementById('btnListenText').textContent==='开始监听' && document.getElementById('transcriptBody').textContent.split('你们团队有几个人').length===2"));
    await until(`tinyEvents.slice(${listenBefore}).some(e=>e.who==='me'&&e.type==='closed')`);
    check('offline listening releases its main-process channel', await run(`tinyEvents.slice(${listenBefore}).some(e=>e.who==='me'&&e.type==='started'&&e.adapter==='tinyasr')`));
    // Follow never asks AI, even when automatic answers are enabled in the assistant.
    await run("document.getElementById('autoAnswer').checked=true; document.getElementById('autoAnswer').dispatchEvent(new Event('change')); true");
    await until('(async()=> (await window.qc.getSettings()).autoAnswer)()');
    await run("document.getElementById('btnListen').click(); true");
    check('auto-answer listening still asks for the remote LLM Key', await run("document.getElementById('btnListenText').textContent==='开始监听' && !document.getElementById('statusbar').hidden && document.getElementById('statusbar').textContent.includes('还没填 DeepSeek API Key')"));
    await run("document.querySelector('[data-tab=prompter]').click(); document.getElementById('btnPrompterEdit').click(); document.getElementById('prompterEdit').value='你们团队有几个人？'; document.getElementById('prompterEdit').dispatchEvent(new Event('input')); document.getElementById('btnPrompterEdit').click(); document.getElementById('prompterFollow').click(); true");
    const followBefore = await run('tinyEvents.length');
    await run("document.getElementById('btnPrompterPlay').click(); true");
    const followId = await until(`tinyEvents.slice(${followBefore}).find(e=>e.who==='follow'&&e.type==='started')?.id`);
    await until(`tinyEvents.some(e=>e.id===${followId}&&e.type==='text'&&!e.final)`);
    check('real renderer starts offline follow without an LLM Key and aligns text', await run("document.getElementById('btnPrompterPlay').textContent==='暂停' && Array.from(CSS.highlights.get('qc-read')||[]).some(r=>r.toString().includes('你们团队'))"));
    await run("document.getElementById('btnPrompterPlay').click(); true");
    await until(`tinyEvents.some(e=>e.id===${followId}&&e.type==='closed')`);
    check('stopping follow releases its channel and capture', await run("document.getElementById('btnPrompterPlay').textContent==='开始跟随'"));
    // Manual AI requests retain the main-process authentication check.
    await run("document.querySelector('[data-tab=assist]').click(); document.getElementById('askInput').value='请解释方案'; document.getElementById('askInput').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true})); true");
    await until("document.getElementById('answerBody').textContent.includes('还没填 DeepSeek API Key')");
    check('manual AI still reports missing LLM authentication', await run("document.getElementById('answerBody').textContent.includes('还没填 DeepSeek API Key')"));
    check('offline listening/follow and rejected AI issue no ASR or LLM API requests', apiRequests().length === apiBefore && calls.length === before);
    check('security boundary remains isolated', await run("typeof require === 'undefined' && typeof window.qc.modelStatus === 'function'"));
    run('window.qc.quit()').catch(() => {});
  } finally {
    ws?.close(); if (child.exitCode === null) { await Promise.race([new Promise(r => child.once('exit', r)), wait(3000)]); if (child.exitCode === null) child.kill(); }
    if (wss) { for (const socket of wss.clients) socket.terminate(); await new Promise(r => wss.close(r)); }
    if (server) await new Promise(r => server.close(r));
    fs.writeFileSync(path.join(OUT, 'process.log'), logs);
  }
  clearTimeout(watchdog);
  console.log(`tinyasr E2E: ${failures ? 'FAIL' : 'PASS'}; protocol fixtures only`); process.exitCode = failures ? 1 : 0;
}
main().catch(err => { console.error(err); process.exit(1); });
