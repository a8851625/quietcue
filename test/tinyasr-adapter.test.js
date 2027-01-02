'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { Worker } = require('node:worker_threads');
const path = require('node:path');
const { createTinyAsrAdapter } = require('../src/lib/tinyasr-adapter');
const { instantiate } = require('../src/lib/tinyasr-runtime');
const { createAsrAdapter } = require('../src/lib/asr-adapter');
const { normalizeSettings } = require('../src/lib/settings');
const { createDefaults } = require('../src/lib/default-settings');
const { buildExport, parseImport } = require('../src/lib/settings-transfer');
const { transcribeTiny, compareEngines } = require('../src/lib/tinyasr-benchmark');
const { encodeWav } = require('../src/lib/wav');
const { aggregate } = require('../src/lib/asr-regression');
const { setTimeout: wait } = require('node:timers/promises');
const workerFactory = (_file, opts) => new Worker(path.join(__dirname, 'tinyasr-test-worker.js'), opts);
const models = { zh: { path: 'test-only' } };
async function until(fn) { for (let i = 0; i < 100; i++) { if (fn()) return; await wait(10); } throw new Error('test timeout'); }
test('tinyasr: pinned real WASM instance/API/null model/Worker lifecycle smoke (no recognition)', async () => {
  const x = instantiate(); assert.equal(x.tinyasr_version(), 10);
  assert.equal(x.tinyasr_session_push(0, 0, 0), 0); assert.equal(x.tinyasr_session_new(0, 0, 0, 1, 0, 0, 0), 0);
  for (const name of ['tinyasr_session_set_context', 'tinylid_detect', 'tinylid_set_vad']) assert.equal(typeof x[name], 'function');
  const w = new Worker(path.join(__dirname, '../src/lib/tinyasr-worker.js'), { workerData: { smoke: true } });
  const message = await new Promise((resolve, reject) => { w.once('message', resolve); w.once('error', reject); });
  assert.equal(message.runtimeVersion, 10); assert.ok(message.wasmMemoryBytes > 0); await new Promise(r => w.once('exit', r));
});
test('tinyasr: queued PCM, partial/final/full replacement/EOU/words, two isolated real Workers', async t => {
  const aEvents = [], bEvents = [];
  const a = createTinyAsrAdapter({ models, workerFactory, context: '人名术语', onEvent: e => aEvents.push(e) });
  const b = createTinyAsrAdapter({ models, workerFactory, onEvent: e => bEvents.push(e) });
  t.after(() => { a.cancel(); b.cancel(); });
  a.pushPcm16(Buffer.alloc(3200)); b.pushPcm16(Buffer.alloc(3200));
  const [loaded] = await Promise.all([a.ready, b.ready]); assert.equal(loaded.contextSeen, '人名术语');
  await until(() => aEvents.some(e => e.type === 'partial') && bEvents.some(e => e.type === 'partial'));
  a.cancel(); const before = aEvents.length; a.pushPcm16(Buffer.alloc(32)); await assert.rejects(a.finish());
  await b.finish(); assert.equal(aEvents.length, before);
  assert.deepEqual(bEvents.filter(e => ['partial', 'final', 'replace', 'eou'].includes(e.type)).map(e => e.type), ['partial', 'final', 'replace', 'eou']);
  const replace = bEvents.find(e => e.replace); assert.equal(replace.text, '你们团队有几个人？'); assert.equal(replace.words[0].end, .7);
});
test('tinyasr: language replay emits one replacement and reapplies bounded context', async () => {
  const events = []; const a = createTinyAsrAdapter({ models, workerFactory, onEvent: e => events.push(e) }); await a.ready;
  a.pushPcm16(Buffer.alloc(32)); await until(() => events.some(e => e.type === 'partial'));
  a.setOptions({ language: 'en', context: '术语'.repeat(5000) });
  await until(() => events.some(e => e.replace));
  assert.equal(events.find(e => e.replace).text, '切换语言'); assert.equal(a.stats().contextSeen.length, 6000);
  assert.equal(events.filter(e => e.type === 'final').length, 0); a.cancel();
});
class Host extends EventEmitter { postMessage(msg) { this.sent ||= []; this.sent.push(msg); } terminate() { this.terminated = true; } }
test('tinyasr: duplicated/late sequences and commits suppressed; finish/cancel timeout/backpressure', async () => {
  const host = new Host(), events = [];
  const a = createTinyAsrAdapter({ workerFactory: () => host, onEvent: e => events.push(e), timeoutMs: 100 });
  host.emit('message', { type: 'ready' }); await a.ready;
  const ev = { type: 'commit', words: [{ text: '好', start: 0, end: .1, join: true }] };
  a.pushPcm16(Buffer.alloc(32)); host.emit('message', { type: 'result', seq: 1, events: [ev, ev] }); host.emit('message', { type: 'result', seq: 1, events: [ev] });
  assert.equal(events.filter(e => e.type === 'final').length, 1);
  a.cancel(); host.emit('message', { type: 'result', seq: 2, events: [ev] }); assert.equal(events.filter(e => e.type === 'final').length, 1); assert.ok(host.terminated);
  const timeout = createTinyAsrAdapter({ workerFactory: () => new Host(), timeoutMs: 15 }); await assert.rejects(timeout.ready, /超时/);
  const bounded = createTinyAsrAdapter({ workerFactory: () => new Host(), maxQueueBytes: 2 }); bounded.pushPcm16(Buffer.alloc(4)); await assert.rejects(bounded.ready, /背压/);
  const odd = createTinyAsrAdapter({ workerFactory: () => new Host() }); odd.pushPcm16(Buffer.alloc(1)); await assert.rejects(odd.ready, /偶数/);
  const finishingHost = new Host(), finishing = createTinyAsrAdapter({ workerFactory: () => finishingHost, timeoutMs: 15 }); finishingHost.emit('message', { type: 'ready' }); await assert.rejects(finishing.finish(), /超时/);
});
test('tinyasr: missing/corrupt actual runtime model clearly stops; explicit Qwen fallback before text', async () => {
  const events = []; const a = createAsrAdapter({ adapter: 'tinyasr', models: {}, onEvent: e => events.push(e) }); await assert.rejects(a.ready, /模型|下载/);
  assert.ok(events.some(e => e.type === 'error' && /恢复|下载/.test(e.message)));
  const fallbackEvents = []; const b = createAsrAdapter({ adapter: 'tinyasr', models: {}, tinyFallback: 'qwen', endpoint: 'http://fixture', onEvent: e => fallbackEvents.push(e) });
  const info = await b.ready; assert.equal(info.streaming, false); assert.ok(fallbackEvents.some(e => e.degraded && e.adapter === 'qwen')); b.cancel();
});
test('tinyasr: no replay/fallback once any provisional text was emitted', async () => {
  const host = new Host(), events = [];
  const a = createAsrAdapter({ adapter: 'tinyasr', tinyFallback: 'qwen', endpoint: 'http://fixture', workerFactory: () => host, onEvent: e => events.push(e) }); host.emit('message', { type: 'ready' }); await a.ready;
  a.pushPcm16(Buffer.alloc(32)); host.emit('message', { type: 'result', seq: 1, events: [{ type: 'partial', open: [{ text: '你', start: 0, end: .1 }], tail: [] }] });
  host.emit('message', { type: 'error', message: 'worker crashed' }); assert.ok(events.some(e => /已输出文字/.test(e.message || ''))); assert.ok(!events.some(e => e.degraded));
});
test('tinyasr: settings normalization and transfer retain valid options and existing fallback', () => {
  const { DEFAULTS } = createDefaults();
  const raw = { asrProvider: 'tinyasr', asrAdapter: 'tinyasr', tinyasrLanguage: 'auto', tinyasrFallback: 'funasr', tinyasrParagraph: true, asrFallback: 'deepseek' };
  const settings = normalizeSettings(raw, DEFAULTS), imported = normalizeSettings(parseImport(JSON.stringify(buildExport(settings))).settings, DEFAULTS);
  for (const [key, value] of Object.entries(raw)) assert.equal(imported[key], value);
  const bad = normalizeSettings({ tinyasrLanguage: 'xx', tinyasrFallback: 'evil', tinyasrParagraph: 'yes', asrProvider: 'fake' }, DEFAULTS);
  assert.equal(bad.tinyasrLanguage, 'zh-Hans'); assert.equal(bad.tinyasrFallback, ''); assert.equal(bad.tinyasrParagraph, false); assert.equal(bad.asrProvider, DEFAULTS.asrProvider);
});
test('tinyasr benchmark: corrected full transcript, actual engine, resource metrics and comparison', async () => {
  const fileData = Buffer.from(encodeWav(Float32Array.from({ length: 1600 }, (_, i) => Math.sin(i) * .1), 16000));
  const openStream = async opts => {
    queueMicrotask(() => { opts.onStart({ adapter: 'tinyasr' }); opts.onMetrics({ firstDeltaMs: 5, finalLatencyMs: 7, wasmMemoryBytes: 100, workerHeapBytes: 50, loadMs: 2, cpu: { user: 1000, system: 200 } }); });
    return { push() { opts.onText({ final: false, text: '你' }); }, finish: async () => { opts.onText({ final: true, text: '你好' }); opts.onText({ final: true, replace: true, text: '您好' }); }, close() {} };
  };
  const r = await transcribeTiny({ fileData, modelDir: 'unused', openStream, realtime: false }); assert.equal(r.text, '您好'); assert.equal(r.actualAdapter, 'tinyasr'); assert.equal(r.workerCpuMs, 1.2); assert.equal(r.hotLoadMs, null);
  const summary = aggregate([{ ...r, status: 'success' }, { status: 'failure' }]); assert.equal(summary.failureRate, .5); assert.equal(summary.wasmMemoryBytes.avg, 100);
  const conditions = { corpusHash: 'x', runs: 3, hardware: { arch: 'arm64' }, realtime: true, chunkMs: 100, mode: 'balanced', language: 'zh', transport: 'stream', engine: 'tinyasr', engineVersion: '10', modelVersion: 'r1' };
  const other = { conditions: { ...conditions, engine: 'funasr', modelVersion: 'r2' }, summary: {} };
  assert.equal(compareEngines({ conditions, summary }, other).status, 'UNMEASURED'); // legacy report lacks timing/context/backend conditions
  assert.equal(compareEngines({ conditions, summary }, { ...other, conditions: { ...other.conditions, transport: 'rest' } }).status, 'INCOMPATIBLE');
  await assert.rejects(transcribeTiny({ fileData, manager: {}, openStream: async opts => { queueMicrotask(() => opts.onStart({ adapter: 'qwen' })); return { close() {} }; }, realtime: false }), /不一致/);
});
test('tinyasr CLI: real production entry with missing model records a failed attempt and nonzero exit', async t => {
  const fs = require('node:fs'), os = require('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qc-tiny-cli-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const data = Buffer.from(encodeWav(new Float32Array(1600).fill(.1), 16000)); fs.writeFileSync(path.join(dir, 'tone.wav'), data);
  const manifest = { files: [{ id: 'tone', path: 'tone.wav', reference: 'fixture', source: 'generated tone; no speech', license: 'test fixture', tags: ['mock'], sha256: require('../src/lib/asr-regression').hash(data) }] };
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest));
  const child = require('node:child_process').spawn(process.execPath, [path.join(__dirname, '../scripts/asr-benchmark.js'), '--engine', 'tinyasr', '--model-dir', path.join(dir, 'models'), '--manifest', path.join(dir, 'manifest.json'), '--no-realtime']);
  let out = '', err = ''; child.stdout.on('data', d => out += d); child.stderr.on('data', d => err += d);
  const code = await new Promise((resolve, reject) => { child.on('close', resolve); child.on('error', reject); });
  assert.equal(code, 1, err); const report = JSON.parse(out); assert.equal(report.conditions.engine, 'tinyasr'); assert.equal(report.conditions.engineVersion, '10'); assert.equal(report.summary.failureRate, 1); assert.match(report.rows[0].error, /缺失/);
});
