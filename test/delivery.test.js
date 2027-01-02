'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const yaml = require('js-yaml');
const { spawnSync } = require('node:child_process');
const { signedConfig, validateConfig } = require('../scripts/delivery-config');
const { releaseManifest } = require('../scripts/release-manifest');
const { version } = require('../package.json');
const { diagnosticBundle, errorSummary, createDiagnosticStore, exportDiagnostics } = require('../src/lib/diagnostic-export');
const { manualChecklist, parseArgs, plan, safeCommand, validateLocal } = require('../scripts/local-validation');
const synthetic = { CSC_NAME: 'Developer ID Application: Test (ABCDEFGHIJ)', APPLE_TEAM_ID: 'ABCDEFGHIJ', APPLE_ID: 'synthetic-private-account', APPLE_APP_SPECIFIC_PASSWORD: 'synthetic-secret-password' };
const temporary = t => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qc-delivery-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };

test('signed configuration requires explicit matching Developer ID; never falls back or prints synthetic secrets', () => {
  assert.equal(validateConfig(signedConfig(synthetic)).result, 'PASS');
  assert.equal(signedConfig(synthetic).mac.identity, 'Test (ABCDEFGHIJ)');
  for (const env of [{}, { ...synthetic, CSC_NAME: '-' }, { ...synthetic, APPLE_TEAM_ID: 'OTHERTEAM1' }, { ...synthetic, APPLE_APP_SPECIFIC_PASSWORD: '' }]) {
    assert.throws(() => signedConfig(env), error => /BLOCKED/.test(error.message) && !error.message.includes('synthetic-'));
  }
  const result = spawnSync(process.execPath, ['scripts/delivery-config.js', '--credentials'], { encoding: 'utf8', env: { ...process.env, CSC_NAME: '', APPLE_ID: '', APPLE_TEAM_ID: '', APPLE_APP_SPECIFIC_PASSWORD: '' } });
  assert.equal(result.status, 1); assert.match(result.stderr, /BLOCKED.*缺少/); assert.doesNotMatch(result.stdout, /PASS/);
  for (const change of [c => c.appId = 'other', c => c.forceCodeSigning = false, c => c.mac.hardenedRuntime = false, c => c.mac.notarize = false, c => c.extraMetadata.releaseUpdatesEnabled = true, c => c.publish.owner = 'other']) {
    const config = structuredClone(signedConfig(synthetic)); change(config); assert.throws(() => validateConfig(config));
  }
  const unsigned = require('../electron-builder.unsigned'); assert.equal(unsigned.mac.identity, null); assert.equal(unsigned.mac.notarize, false); assert.equal(unsigned.extraMetadata.signedBuild, false);
});

test('release inventory binds version, notes, files, SHA512 and blockmap byte coverage; no publication', t => {
  const dir = temporary(t), arch = 'arm64', zip = `QuietCue-mac-${arch}.zip`, dmg = `QuietCue-mac-${arch}.dmg`;
  for (const name of [zip, dmg]) fs.writeFileSync(path.join(dir, name), 'synthetic-archive');
  const data = fs.readFileSync(path.join(dir, zip)), sha512 = crypto.createHash('sha512').update(data).digest('base64');
  const blockmapPath = path.join(dir, zip + '.blockmap');
  const blockmap = { version: '2', files: [{ name: 'file', offset: 0, sizes: [data.length], checksums: ['c3ludGhldGlj'] }] };
  fs.writeFileSync(blockmapPath, zlib.deflateRawSync(JSON.stringify(blockmap)));
  const meta = { version, files: [{ url: zip, sha512, size: data.length }], path: zip, sha512 };
  const metaPath = path.join(dir, 'latest-mac.yml'); fs.writeFileSync(metaPath, yaml.dump(meta));
  const options = { directory: dir, tag: `v${version}`, notes: `# v${version}\n\nRelease fixture`, arch };
  const result = releaseManifest(options); assert.equal(result.files.length, 4); assert.equal(result.approval, 'MANUAL_PENDING');
  assert.equal(result.repository, 'a8851625/quietcue'); assert.ok(result.files.every(f => /^[a-f0-9]{64}$/.test(f.sha256)));
  for (const patch of [{ tag: 'v9.9.9' }, { notes: '# Unreleased' }, { notes: `# v${version}\nREPLACE` }, { arch: '../escape' }]) assert.throws(() => releaseManifest({ ...options, ...patch }));
  for (const patch of [{ version: '9.9.9' }, { path: '../escape' }, { files: [{ url: zip, sha512: 'invalid', size: data.length }] }, { files: [] }, { files: [meta.files[0], meta.files[0]] }]) {
    fs.writeFileSync(metaPath, yaml.dump({ ...meta, ...patch })); assert.throws(() => releaseManifest(options));
  }
  fs.writeFileSync(metaPath, yaml.dump(meta)); fs.writeFileSync(blockmapPath, zlib.deflateRawSync(JSON.stringify({ ...blockmap, files: [{ ...blockmap.files[0], sizes: [1] }] })));
  assert.throws(() => releaseManifest(options), /blockmap/);
  const notesPath = path.join(dir, 'notes.md'); fs.writeFileSync(notesPath, options.notes);
  fs.writeFileSync(metaPath, 'files: [\n  SYNTHETIC_PRIVATE_TOKEN: malformed');
  const malformed = spawnSync(process.execPath, ['scripts/release-manifest.js', dir, options.tag, notesPath, arch, path.join(dir, 'manifest.json')], { encoding: 'utf8' });
  assert.equal(malformed.status, 1); assert.match(malformed.stderr, /格式错误/); assert.doesNotMatch(malformed.stderr, /SYNTHETIC_PRIVATE_TOKEN/);
  fs.rmSync(path.join(dir, dmg)); assert.throws(() => releaseManifest(options));
});

test('diagnostic bundle excludes arbitrary nested data, errors, authenticated URLs, keys and documents', () => {
  const secret = 'SYNTHETIC_PRIVATE_SECRET';
  const nested = { key: secret, context: secret, audio: Buffer.from(secret), screenshot: secret, token: secret, url: `https://user:${secret}@host/path?token=${secret}`, cause: new Error(secret) };
  const bundle = diagnosticBundle({ ...nested, version: '1.2.1', platform: 'darwin', arch: 'arm64', permissions: { mic: 'granted', screen: secret }, engine: secret,
    service: { running: true, source: secret, reason: secret, engine: { adapter: 'qwen', ...nested }, logs: [secret] }, update: { status: 'error', message: secret },
    events: [{ scope: 'startup', category: 'network', time: new Date().toISOString(), ...nested }, { scope: secret, category: secret, time: secret }], settings: nested, environment: nested });
  assert.doesNotMatch(JSON.stringify(bundle), /SYNTHETIC_PRIVATE|token|https|cause|audio|screenshot|context/);
  assert.equal(bundle.permissions.screen, 'unknown'); assert.equal(bundle.engine, 'unknown'); assert.equal(bundle.recognition, 'UNMEASURED');
  for (const [message, category] of [['certificate ' + secret, 'signature'], ['sha512 ' + secret, 'integrity'], ['timeout ' + secret, 'timeout'], ['401 ' + secret, 'authentication'], ['fetch ' + secret, 'network'], [secret, 'operation']]) assert.deepEqual(errorSummary(new Error(message)), { category });
});

test('bounded local journal survives startup errors; picker cancellation and write failures stay sanitized', async t => {
  const file = path.join(temporary(t), 'diagnostics/events.json'), store = createDiagnosticStore(file);
  store.record('startup', new Error('SYNTHETIC_PRIVATE_SECRET')); store.record('service', new Error('network SYNTHETIC_PRIVATE_SECRET')); store.record('update', new Error('signature SYNTHETIC_PRIVATE_SECRET'));
  assert.deepEqual(store.snapshot().map(e => e.category), ['operation', 'network', 'signature']);
  for (let i = 0; i < 90; i++) store.record('startup', new Error('secret')); assert.equal(store.snapshot().length, 80);
  assert.equal(createDiagnosticStore(file).snapshot().length, 80); assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /secret|PRIVATE/);
  const choose = async () => ({ filePath: path.join(path.dirname(file), 'export.json') });
  assert.deepEqual(await exportDiagnostics({ choose, input: { version } }), { ok: true });
  let writes = 0;
  assert.deepEqual(await exportDiagnostics({ choose: async () => ({ canceled: true }), write: () => { writes++; } }), { ok: true, canceled: true }); assert.equal(writes, 0);
  const failed = await exportDiagnostics({ choose, write: async () => { throw new Error('PRIVATE_SECRET'); } }); assert.equal(failed.ok, false); assert.doesNotMatch(failed.error, /PRIVATE/);
});

test('manual acceptance parser rejects incomplete claims and keeps pending independent of automated checks', () => {
  const items = require('../docs/manual-acceptance.example.json').items;
  assert.ok(manualChecklist(items).every(i => i.status === 'MANUAL_PENDING'));
  assert.throws(() => manualChecklist([items[0], items[0], items[2]]));
  assert.throws(() => manualChecklist(items.map(i => ({ ...i, status: 'PASS' }))));
  const complete = items.map(i => ({ ...i, sourceSha: 'a'.repeat(40), status: 'PASS', evidence: [{ command: 'codesign --verify', exitCode: 0, observation: 'fixture observation' }] }));
  assert.equal(manualChecklist(complete)[0].status, 'PASS'); complete[0].evidence[0].exitCode = 1; assert.throws(() => manualChecklist(complete));
  complete[0].evidence[0] = { command: 'REPLACE', exitCode: 0, observation: 'SKIP' }; assert.throws(() => manualChecklist(complete));
});

test('validation entry uses fixed commands, rejects missing resources and labels mock/pending/skipped accurately', async t => {
  const output = path.join(temporary(t), 'report.json');
  assert.throws(() => parseArgs([])); assert.throws(() => parseArgs(['--mode', 'mock', '--output'])); assert.throws(() => parseArgs(['--mode', 'mock', '--output', output, '--command', 'anything']));
  assert.throws(() => plan({ mode: 'real-model', engine: 'qwen' }));
  assert.deepEqual(safeCommand(['node', '--url', 'https://user:SECRET@host/?key=SECRET', '--manifest', '/private/corpus']), ['node', '--url', '[LOCAL_INPUT]', '--manifest', '[LOCAL_INPUT]']);
  const options = parseArgs(['--mode', 'mock', '--output', output]);
  let calls = 0;
  const mock = await validateLocal(options, async () => { calls++; return { exitCode: 0, output: 'fixture passed' }; }); assert.equal(calls, 3); assert.equal(mock.status, 'MOCK_PASS'); assert.ok(mock.manual.every(i => i.status === 'MANUAL_PENDING'));
  assert.equal((await validateLocal(options, async () => ({ exitCode: 1, output: 'private error' }))).status, 'FAIL');
  assert.equal((await validateLocal({ mode: 'device-plan', output }, async () => { throw new Error('must not execute'); })).status, 'MANUAL_PENDING');
  const model = { mode: 'real-model', engine: 'qwen', manifest: '/not-present', thresholds: '/not-present', 'engine-version': 'fixture', 'model-version': 'fixture', output };
  assert.equal((await validateLocal(model, async () => ({ exitCode: 1, output: 'missing' }))).status, 'FAIL');
  fs.writeFileSync(output + '.private-benchmark.json', JSON.stringify({ assessment: { status: 'UNMEASURED' }, exitCode: 0, summary: { successes: 1, failures: 0 } }));
  assert.equal((await validateLocal(model, async () => ({ exitCode: 0, output: '' }))).status, 'FAIL');
  assert.equal((await validateLocal(model, async () => ({ exitCode: 0, output: 'UNMEASURED' }))).status, 'FAIL');
  assert.doesNotMatch(JSON.stringify(mock), /private error/);
});
