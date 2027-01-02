'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { GROUPS, digest, evaluateEvidence, compareEngines, decideDefault, publicSummary } = require('../src/lib/asr-evidence');
const { runRegression, hash } = require('../src/lib/asr-regression');
const { encodeWav } = require('../src/lib/wav');
const { plan, parseArgs, validateLocal } = require('../scripts/local-validation');
const thresholds = require('../docs/tinyasr-thresholds.json');

// Policy-only data, never produced by a recognizer or exported as real results.
function policyFixture(engine = 'tinyasr') {
  const summary = { attempts: 6, successes: 6, failures: 0, failureRate: 0, cer: .1, cerAttempts: 6,
    ...Object.fromEntries(['firstDeltaMs', 'finalLatencyMs', 'rtf', 'wasmMemoryBytes', 'processCpuMs', 'processRssBytes'].map(k => [k, { count: 6, avg: .5, p50: 1, p95: 1 }])) };
  const report = { headSha: 'a'.repeat(40), sourceDirty: false, startedAt: '2027-01-02T01:00:00Z', provenance: { kind: 'real', authorized: true },
    corpusHash: 'b'.repeat(64), conditions: { engine, engineVersion: '10', modelVersion: 'c'.repeat(40), corpusHash: 'b'.repeat(64), runs: 3, mode: 'balanced', stream: false, transport: engine === 'tinyasr' ? 'stream' : 'ws', languagePolicy: ['zh', 'en', 'auto'], contextHash: digest(''), hardware: { arch: 'arm64', nested: { cores: 8, cpu: 'policy fixture' } }, backendHardware: { arch: 'arm64' }, realtime: true, chunkMs: 100, timing: 'first-voiced-chunk/audio-delivery-end', responseLoadBoundary: 'after-ready', loadPolicy: 'policy-fixture', cacheState: 'policy-fixture', resourceScope: 'policy-fixture', resourceSampling: 'policy-fixture' },
    rows: Array.from({ length: 6 }, () => ({ status: 'success', actualAdapter: engine })), corpus: [0, 1].map(i => ({ sha256: String(i).repeat(64), tags: ['zh', 'en', 'mixed', 'noise', 'terminology'], durationMs: 5000, speakers: ['speaker-' + i] })), summary,
    scenarioGroups: Object.fromEntries(GROUPS.map(g => [g, summary])), thresholds,
    confirmation: { schemaVersion: 1, accepted: true, thresholdsHash: digest(thresholds), confirmedAt: '2027-01-02T00:00:00Z', coverage: { minFilesPerGroup: 2, minSpeakersPerGroup: 2, minDurationMsPerGroup: 10000, minRuns: 3 } } };
  report.evidence = evaluateEvidence(report, thresholds, report.confirmation);
  return report;
}

test('policy fixtures exercise fixed targets, complete metrics and group limits without running a model', () => {
  const r = policyFixture(); assert.equal(r.evidence.status, 'PASS');
  const bad = structuredClone(r); bad.summary.cer = .21;
  assert.equal(evaluateEvidence(bad, thresholds, bad.confirmation).status, 'FAIL');
  const group = structuredClone(r); group.scenarioGroups.en.cer = .9;
  assert.ok(evaluateEvidence(group, thresholds, group.confirmation).reasons.includes('THRESHOLD_FAILED'));
  const partial = structuredClone(r); partial.summary.firstDeltaMs.count = 5;
  assert.equal(evaluateEvidence(partial, thresholds, partial.confirmation).checks.find(c => c.name === 'firstDeltaMs.p95').status, 'UNMEASURED');
  const missing = structuredClone(r); delete missing.summary.wasmMemoryBytes;
  assert.equal(evaluateEvidence(missing, thresholds, missing.confirmation).status, 'MANUAL_PENDING');
  const relaxed = { ...thresholds, cer: .9 };
  assert.ok(evaluateEvidence(r, relaxed, { ...r.confirmation, thresholdsHash: digest(relaxed) }).reasons.includes('TARGETS_RELAXED'));
});
test('policy rejects absent/late/changed confirmation, mock provenance, dirty source and partial coverage', () => {
  const r = policyFixture();
  for (const c of [null, { ...r.confirmation, accepted: false }, { ...r.confirmation, confirmedAt: '2027-01-02T02:00:00Z' }, { ...r.confirmation, thresholdsHash: 'f'.repeat(64) }, { ...r.confirmation, coverage: { ...r.confirmation.coverage, minRuns: 1 } }]) assert.equal(evaluateEvidence(r, thresholds, c).confirmation, 'MANUAL_PENDING');
  for (const change of [{ provenance: { kind: 'fixture', authorized: true } }, { sourceDirty: true }, { corpus: r.corpus.slice(0, 1) }, { corpus: r.corpus.map(f => ({ ...f, tags: ['zh'] })) }, { corpus: r.corpus.map(f => ({ ...f, sha256: 'same' })) }, { rows: [{ status: 'success', actualAdapter: 'qwen' }] }]) assert.notEqual(evaluateEvidence({ ...r, ...change }, thresholds, r.confirmation).status, 'PASS');
});
test('cross-engine comparison preserves sections, deep conditions, delta values and refuses unfair metrics', () => {
  const a = policyFixture(), b = policyFixture('qwen');
  b.conditions.hardware = { nested: { cpu: 'policy fixture', cores: 8 }, arch: 'arm64' };
  assert.equal(compareEngines(a, b).status, 'MEASURED'); assert.equal(compareEngines(a, b).quality.deltas.cer, 0);
  for (const [key, value] of Object.entries({ corpusHash: 'different', runs: 1, hardware: { arch: 'x64' }, realtime: false, chunkMs: 20, mode: 'fast', languagePolicy: ['en'], timing: 'upload-start', contextHash: 'different', backendHardware: { arch: 'x64' } })) assert.equal(compareEngines(a, { ...b, conditions: { ...b.conditions, [key]: value } }).status, 'INCOMPATIBLE', key);
  const rest = compareEngines(a, { ...b, conditions: { ...b.conditions, transport: 'rest' } }); assert.equal(rest.response.status, 'INCOMPATIBLE'); assert.equal(rest.response.deltas['firstDeltaMs.p95'], null);
  const cold = compareEngines(a, { ...b, conditions: { ...b.conditions, loadPolicy: 'external-service', resourceScope: 'client-only' } });
  assert.equal(cold.quality.status, 'MEASURED'); assert.equal(cold.endToEnd.status, 'INCOMPATIBLE'); assert.equal(cold.resources.status, 'INCOMPATIBLE');
  assert.equal(compareEngines(a, { ...b, conditions: { ...b.conditions, backendHardware: 'UNMEASURED' } }).response.status, 'UNMEASURED');
  assert.equal(compareEngines(a, { ...b, summary: { ...b.summary, cer: null } }).quality.status, 'UNMEASURED');
});
test('default decision requires all engines, independently rechecks evidence and retains actual defaults', () => {
  assert.equal(decideDefault().decision, 'KEEP_DEFAULT');
  const reports = ['tinyasr', 'qwen', 'funasr'].map(policyFixture);
  assert.equal(decideDefault(reports).decision, 'EVIDENCE_SUPPORTS_TINYASR_REVIEW');
  assert.equal(decideDefault(reports.slice(0, 2)).decision, 'KEEP_DEFAULT');
  reports[0].provenance.kind = 'fixture'; reports[0].evidence.status = 'PASS';
  assert.equal(decideDefault(reports).decision, 'KEEP_DEFAULT');
  const { DEFAULTS } = require('../src/lib/default-settings').createDefaults();
  for (const [k, v] of Object.entries(decideDefault().defaults)) assert.equal(DEFAULTS[k], v);
  const html = fs.readFileSync(path.join(__dirname, '../src/renderer/index.html'), 'utf8');
  assert.match(html, /tinyasr 离线可选（非默认）/); assert.match(html, /真实质量与资源占用待测/);
});
test('public summary allowlists metadata and groups; removes paths, IDs, credentials, text and arbitrary errors', () => {
  const r = policyFixture('qwen');
  const privateValue = 'PRIVATE_PERSON_TOKEN';
  Object.assign(r, { command: ['--key', privateValue, 'https://user:SECRET@host'], rows: [{ id: privateValue, text: privateValue, error: privateValue }], groups: { [privateValue]: r.summary } });
  r.conditions.engineVersion = privateValue; r.conditions.modelVersion = privateValue; r.conditions.hardware.cpu = privateValue;
  const safe = publicSummary(r), json = JSON.stringify(safe);
  assert.doesNotMatch(json, /PRIVATE_PERSON|SECRET|https:|user:|"rows"|"command":\[/);
  assert.equal(safe.summary.cer, .1); assert.equal(safe.corpusHash, r.corpusHash); assert.deepEqual(Object.keys(safe.groups), GROUPS);
  assert.equal(safe.summary.backendRssBytes, null); assert.equal(safe.decision, 'KEEP_DEFAULT');
});
test('production input runner rejects non-PCM, missing reference and actual degradation; generated tone stays unmeasured', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qc-evidence-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const data = Buffer.from(encodeWav(new Float32Array(1600).fill(.1), 16000)); fs.writeFileSync(path.join(dir, 'tone.wav'), data);
  const file = { id: 'private-id', path: 'tone.wav', reference: 'fixture', source: 'generated test tone', license: 'test fixture', tags: ['zh', 'mock'], sha256: hash(data) };
  const args = { baseDir: dir, conditions: { engine: 'tinyasr' }, recognize: async () => ({ text: 'fixture', actualAdapter: 'qwen' }) };
  const degraded = await runRegression({ ...args, manifest: { files: [file] } });
  assert.equal(degraded.summary.failureRate, 1); assert.match(degraded.rows[0].error, /降级/);
  const missingRef = await runRegression({ ...args, manifest: { files: [{ ...file, reference: '' }] } }); assert.equal(missingRef.summary.failures, 1);
  const generated = await runRegression({ ...args, recognize: async () => ({ text: 'fixture', actualAdapter: 'tinyasr' }), manifest: { evidence: { kind: 'real', authorized: true }, files: [file] } });
  assert.equal(generated.provenance.kind, 'UNMEASURED'); assert.notEqual(generated.evidence.status, 'PASS');
  data.writeUInt16LE(2, 22); fs.writeFileSync(path.join(dir, 'tone.wav'), data);
  const stereo = await runRegression({ ...args, manifest: { files: [{ ...file, sha256: hash(data) }] } }); assert.match(stereo.rows[0].error, /单声道/);
});
test('CLI missing corpus exits nonzero with a private/publishable pending report and no invented metrics', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qc-missing-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const summary = path.join(dir, 'safe.json');
  const result = spawnSync(process.execPath, ['scripts/asr-benchmark.js', '--engine', 'tinyasr', '--model-dir', path.join(dir, 'missing-models'), '--manifest', path.join(dir, 'PRIVATE_MISSING.json'), '--summary', summary], { cwd: path.join(__dirname, '..'), encoding: 'utf8' });
  assert.equal(result.status, 1); const report = JSON.parse(result.stdout);
  assert.equal(report.evidence.status, 'MANUAL_PENDING'); assert.deepEqual(report.rows, []);
  const safe = fs.readFileSync(summary, 'utf8'); assert.doesNotMatch(safe, /PRIVATE_MISSING|missing-models/); assert.equal(JSON.parse(safe).summary.cer, null);
});
test('local validation exposes fair WS inputs and a complete nonexecuting plan', async () => {
  const options = parseArgs(['--mode', 'benchmark-plan', '--output', 'local-report.json']);
  const r = await validateLocal(options, async () => { throw new Error('must not run real models'); });
  assert.equal(r.status, 'MANUAL_PENDING'); assert.equal(r.executionPlan.length, 3); assert.deepEqual(r.commands, []); assert.equal(r.defaultDecision, 'KEEP_DEFAULT');
  const cmd = plan({ mode: 'real-model', engine: 'qwen', manifest: 'local-manifest', thresholds: 'local-thresholds', confirmation: 'local-confirmation', 'engine-version': 'v3', 'model-version': 'v3', compare: 'local-tiny', output: 'local-report' })[0];
  assert.equal(cmd[cmd.indexOf('--transport') + 1], 'ws'); assert.ok(cmd.includes('--confirmation')); assert.ok(cmd.includes('--compare'));
});
