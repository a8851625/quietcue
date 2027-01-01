'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { WebSocketServer } = require('ws');
const { encodeWav } = require('../src/lib/wav');
const { hash, pcmWav, runRegression, transcribeWs, assess } = require('../src/lib/asr-regression');
const { prepare } = require('../scripts/asr-corpus');
const { startServer } = require('../scripts/asr-stream-server');

function corpus(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qc-corpus-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const samples = Float32Array.from({ length: 1600 }, (_, i) => Math.sin(i / 10) * 0.1);
  const data = Buffer.from(encodeWav(samples, 16000)); fs.writeFileSync(path.join(dir, 'tone.wav'), data);
  const file = { id: 'zh', path: 'tone.wav', sha256: hash(data), reference: '你好', tags: ['zh', 'mock'], source: 'generated test tone, no speech', license: 'test fixture' };
  return { dir, data, file, manifest: { files: [file] } };
}
const conditions = { engine: 'mock', engineVersion: 'fixture-v1', modelVersion: 'protocol-only', hardware: 'test' };

test('corpus: reproducible hashes, per-file weighted CER, attempts/groups, null missing metrics', async t => {
  const { dir, file } = corpus(t);
  const manifest = { files: [file, { ...file, id: 'en', reference: 'abc', tags: ['en', 'mock'] }] };
  const report = await runRegression({ manifest, baseDir: dir, runs: 2, conditions,
    recognize: async ({ file }) => ({ text: file.id === 'zh' ? '你好' : 'abd', latencyMs: 50, firstDeltaMs: 10, finalLatencyMs: 20 }) });
  assert.equal(report.summary.attempts, 4); assert.equal(report.summary.cer, 0.2);
  assert.equal(report.groups.zh.cer, 0); assert.equal(report.files.en.cer, 1 / 3);
  assert.equal(report.summary.rtf.avg, 0.5); assert.equal(report.summary.firstDeltaMs.p95, 10);
  assert.equal(report.corpusHash, hash(JSON.stringify(manifest))); assert.match(report.headSha, /^[a-f0-9]{40}$/);
  assert.equal(report.assessment.status, 'UNMEASURED'); assert.equal(report.assessment.comparison.status, 'UNMEASURED');
  const missing = await runRegression({ manifest: { files: [file] }, baseDir: dir, recognize: async () => ({ text: '你好' }), thresholds: { 'firstDeltaMs.p95': 100 } });
  assert.equal(missing.summary.firstDeltaMs, null); assert.equal(missing.summary.rtf, null); assert.equal(missing.exitCode, 1);
  assert.equal(missing.assessment.checks[0].status, 'UNMEASURED');
});
test('corpus: missing audio, hash mismatch, empty and failed recognitions count every attempt', async t => {
  const { dir, file } = corpus(t);
  const manifest = { files: [
    { ...file, id: 'missing', path: 'missing.wav' }, { ...file, id: 'hash', sha256: '0'.repeat(64) },
    { ...file, id: 'empty' }, { ...file, id: 'error' }, file,
  ] };
  const report = await runRegression({ manifest, baseDir: dir, runs: 2, recognize: async ({ file }) => {
    if (file.id === 'error') throw new Error('model unavailable');
    return { text: file.id === 'empty' ? '' : '你好', latencyMs: 10 };
  } });
  assert.equal(report.summary.attempts, 10); assert.equal(report.summary.failures, 8); assert.equal(report.summary.failureRate, 0.8);
  assert.equal(report.groups.mock.failures, 8); assert.equal(report.exitCode, 1);
  assert.equal(report.summary.finalLatencyMs, null);
  await assert.rejects(runRegression({ manifest: { files: [file, { ...file }] }, baseDir: dir, recognize: async () => ({ text: '你好' }) }), /唯一 id/);
});
test('baseline: comparable identities/conditions, absolute and delta limits, incompatible and unmeasured', () => {
  const report = { conditions, summary: { cer: 0.2, failureRate: 0, firstDeltaMs: { p95: 20 } } };
  const baseline = { conditions: { hardware: 'test', modelVersion: 'protocol-only', engineVersion: 'fixture-v1', engine: 'mock' }, summary: { cer: 0.1 } };
  const result = assess(report, { cer: 0.3, 'delta.cer': 0.05 }, baseline);
  assert.equal(result.comparison.status, 'MEASURED'); assert.equal(result.comparison.deltas.cer, 0.1); assert.equal(result.status, 'FAIL');
  assert.equal(assess(report, { cer: 0.3 }, baseline).status, 'PASS');
  assert.equal(assess(report, {}, { ...baseline, conditions: { ...conditions, runs: 9 } }).comparison.status, 'INCOMPATIBLE');
  assert.equal(assess({ ...report, conditions: {} }, {}, { ...baseline, conditions: {} }).comparison.status, 'UNMEASURED');
  assert.equal(assess(report, { 'delta.cer': 1 }).status, 'FAIL');
});
test('corpus preparation: hashes local authorized PCM WAV and rejects incomplete format/metadata', t => {
  const { dir, file, data } = corpus(t);
  const input = path.join(dir, 'input.json'), output = path.join(dir, 'manifest.json');
  fs.writeFileSync(input, JSON.stringify({ files: [{ ...file, sha256: undefined }] })); prepare(input, output);
  assert.equal(JSON.parse(fs.readFileSync(output)).files[0].sha256, hash(data));
  assert.throws(() => pcmWav(data.subarray(0, data.length - 2)), /不完整/);
  const stereo = Buffer.from(data); stereo.writeUInt16LE(2, 22); assert.throws(() => pcmWav(stereo), /单声道/);
  fs.writeFileSync(input, JSON.stringify({ files: [{ ...file, license: '' }] })); assert.throws(() => prepare(input, output), /授权/);
});
test('WS benchmark: paced PCM, first text/final/RTF measurements, final protocol completion', async t => {
  const { data } = corpus(t);
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 }); await new Promise(r => wss.once('listening', r));
  const chunks = []; let last = 0;
  wss.on('connection', ws => ws.on('message', (data, binary) => {
    if (binary) { chunks.push(performance.now()); last += data.length / 32; ws.send(JSON.stringify({ mode: '2pass-online', text: '你' })); }
    else if (JSON.parse(String(data)).is_speaking === false) ws.send(JSON.stringify({ mode: '2pass-offline', text: '你好', timestamp: [[0, last]], is_final: false }));
  }));
  t.after(() => new Promise(r => { for (const ws of wss.clients) ws.terminate(); wss.close(r); }));
  const server = await startServer({ port: 0, adapter: 'funasr', engineUrl: `ws://127.0.0.1:${wss.address().port}` }); t.after(() => server.close());
  const result = await transcribeWs({ url: `ws://127.0.0.1:${server.port}/v1/asr/stream`, fileData: data, chunkMs: 50, expectAdapter: 'funasr', timeoutMs: 3000 });
  assert.equal(result.text, '你好'); assert.equal(result.actualAdapter, 'funasr');
  assert.equal(chunks.length, 2); assert.ok(chunks[1] - chunks[0] >= 25);
  assert.ok(result.firstDeltaMs >= 0); assert.ok(result.finalLatencyMs >= 0); assert.ok(result.latencyMs >= 100);
});
async function cli(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(__dirname, '../scripts/asr-benchmark.js'), ...args]);
    let stdout = '', stderr = ''; child.stdout.on('data', d => stdout += d); child.stderr.on('data', d => stderr += d);
    child.on('error', reject); child.on('close', code => resolve({ code, stdout, stderr }));
  });
}
test('CLI: REST per-file reference report, threshold nonzero exit and key redaction', async t => {
  const { dir, manifest } = corpus(t);
  const server = http.createServer((req, res) => { req.resume(); res.setHeader('Content-Type', 'application/json'); res.end('{"text":"你错"}'); });
  await new Promise(r => server.listen(0, '127.0.0.1', r)); t.after(() => new Promise(r => server.close(r)));
  const input = path.join(dir, 'manifest.json'), limits = path.join(dir, 'limits.json'), output = path.join(dir, 'report.json');
  fs.writeFileSync(input, JSON.stringify(manifest)); fs.writeFileSync(limits, '{"cer":0}');
  const result = await cli(['--manifest', input, '--url', `http://127.0.0.1:${server.address().port}`, '--key', 'fixture-only-key', '--thresholds', limits, '--output', output]);
  assert.equal(result.code, 1); const report = JSON.parse(result.stdout);
  assert.equal(report.summary.cer, 0.5); assert.equal(report.assessment.status, 'FAIL'); assert.equal(report.summary.firstDeltaMs, null);
  assert.ok(!result.stdout.includes('fixture-only-key')); assert.ok(report.command.includes('[REDACTED]'));
  assert.equal(fs.readFileSync(output, 'utf8').trim(), result.stdout.trim());
  const pass = await cli(['--manifest', input, '--url', `http://127.0.0.1:${server.address().port}`]); assert.equal(pass.code, 0);
});
