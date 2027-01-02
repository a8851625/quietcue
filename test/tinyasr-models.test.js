'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { gzipSync } = require('node:zlib');
const http = require('node:http');
const { createModelManager, parseManifest, source, requiredModels, digest } = require('../src/lib/tinyasr-models');
function fixture(t, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qc-tiny-model-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const raw = Buffer.from('TZF7 model manager protocol fixture, not recognition data '.repeat(100));
  const gz = gzipSync(raw), lock = { modelRevision: '1'.repeat(40), files: { zh: { archive: 'zh.tzf.gz', bytes: gz.length, sha256: digest(gz) } } };
  const rows = [{ languages: ['zh-Hans', 'zh-Hant'], version: 10, model: 'https://huggingface.co/TelegramMessenger/TinyASR/resolve/main/models/zh.tzf.gz' }];
  const input = path.join(dir, 'zh.tzf.gz'); fs.writeFileSync(input, gz);
  const progress = [], manager = createModelManager({ root: path.join(dir, 'cache'), lock, rows, onProgress: e => progress.push(e), fetchImpl: async () => new Response(gz), ...options });
  return { dir, raw, gz, lock, rows, input, manager, progress };
}
test('tinyasr models: official minimum version filtering, allowlist, fixed revision and invalid metadata', () => {
  const rows = require('../src/vendor/tinyasr/models.json');
  assert.equal(parseManifest(rows, 9).length, 0);
  const catalogue = parseManifest(rows, 10); assert.equal(catalogue.length, 5);
  assert.equal(parseManifest(rows, 11).length, 5);
  assert.ok(catalogue.every(m => m.url.includes(source.modelRevision) && m.archiveBytes > 0));
  assert.deepEqual(requiredModels('zh-Hant', true), ['silero-vad', 'tinylid', 'zh', 'tinypar']);
  assert.deepEqual(requiredModels('en'), ['silero-vad', 'tinylid', 'en']);
  assert.equal(parseManifest([null, { ...rows[0], version: 0 }, { ...rows[0], languages: [4] }, { ...rows[0], model: 'https://evil.example/tinylid.bin.gz' }], 10).length, 0);
  assert.throws(() => parseManifest({}, 10));
});
test('tinyasr models: real local HTTP download, gzip, progress, integrity and offline import', async t => {
  const f = fixture(t); const urls = [];
  const server = http.createServer((req, res) => { res.end(f.gz); }); await new Promise(r => server.listen(0, '127.0.0.1', r)); t.after(() => new Promise(r => server.close(r)));
  const manager = createModelManager({ root: path.join(f.dir, 'http-cache'), lock: f.lock, rows: f.rows, fetchImpl: url => { urls.push(url); return fetch(`http://127.0.0.1:${server.address().port}`); }, onProgress: e => f.progress.push(e) });
  assert.equal((await manager.status()).models[0].status, 'missing');
  await manager.install('zh'); const state = await manager.status({ verify: true });
  assert.equal(state.models[0].status, 'installed'); assert.equal(state.diskBytes, f.raw.length);
  assert.ok(urls[0].includes(f.lock.modelRevision)); assert.ok(f.progress.some(e => e.phase === 'installed' && e.received === f.gz.length));
  const lease = await manager.acquire(['zh']); assert.deepEqual(fs.readFileSync(lease.models.zh.path), f.raw);
  await assert.rejects(manager.remove('zh'), /正在使用/); await assert.rejects(manager.install('zh'), /正在使用/);
  lease.release(); lease.release(); await manager.remove('zh');
  await manager.importFile('zh', f.input); assert.equal((await manager.status({ verify: true })).models[0].status, 'installed');
});
test('tinyasr models: checksum/network/truncated failures clean staging and preserve installed version', async t => {
  const f = fixture(t); await f.manager.importFile('zh', f.input);
  const bad = Buffer.from(f.gz); bad[15] ^= 1;
  let mode = 'hash';
  const manager = createModelManager({ root: path.join(f.dir, 'cache'), rows: f.rows, lock: f.lock, fetchImpl: async () => {
    if (mode === 'network') throw new Error('network disconnected');
    if (mode === 'http') return new Response('', { status: 503 });
    return new Response(mode === 'truncated' ? f.gz.subarray(0, 20) : bad);
  } });
  for (mode of ['hash', 'network', 'truncated', 'http']) {
    await assert.rejects(manager.install('zh'));
    assert.equal((await manager.status({ verify: true })).models[0].status, 'installed');
    assert.equal(fs.readdirSync(path.join(f.dir, 'cache')).some(n => n.startsWith('.stage-')), false);
  }
  const lease = await manager.acquire(['zh']); fs.writeFileSync(lease.models.zh.path, Buffer.alloc(f.raw.length)); lease.release();
  assert.equal((await manager.status({ verify: true })).models[0].status, 'corrupt'); await assert.rejects(manager.acquire(['zh']), /损坏/);
  await manager.importFile('zh', f.input); assert.equal((await manager.status({ verify: true })).models[0].status, 'installed');
});
test('tinyasr models: cancellation, concurrent installs, bounded decompression and interrupted cleanup', async t => {
  const f = fixture(t); let manager;
  manager = createModelManager({ root: path.join(f.dir, 'cancel'), rows: f.rows, lock: f.lock, fetchImpl: async () => new Response(f.gz), onProgress: ev => { if (ev.phase === 'downloading') manager.cancel('zh'); } });
  await assert.rejects(manager.install('zh')); assert.equal((await manager.status()).models[0].busy, false);
  const bounded = createModelManager({ root: path.join(f.dir, 'bounded'), rows: f.rows, lock: f.lock, maxRawBytes: 100, fetchImpl: async () => new Response(f.gz) });
  await assert.rejects(bounded.install('zh'), /解压超过/);
  let release; const gate = new Promise(r => release = r);
  const concurrent = createModelManager({ root: path.join(f.dir, 'parallel'), rows: f.rows, lock: f.lock, fetchImpl: async () => { await gate; return new Response(f.gz); } });
  const first = concurrent.install('zh'); await new Promise(r => setTimeout(r, 15)); await assert.rejects(concurrent.install('zh'), /操作中/); release(); await first;
  fs.mkdirSync(path.join(f.dir, 'restart/.stage-interrupted'), { recursive: true }); fs.writeFileSync(path.join(f.dir, 'restart/.stage-interrupted/private.tmp'), 'temporary');
  const restarted = createModelManager({ root: path.join(f.dir, 'restart'), rows: f.rows, lock: f.lock }); await restarted.status(); assert.deepEqual(fs.readdirSync(path.join(f.dir, 'restart')), []);
});
test('tinyasr models: reject traversal IDs, symlinks, unsupported archives and incompatible pointer', async t => {
  const f = fixture(t); await assert.rejects(f.manager.install('../escape')); await assert.rejects(f.manager.remove('../escape'));
  const symlink = path.join(f.dir, 'link/zh.tzf.gz'); fs.mkdirSync(path.dirname(symlink)); fs.symlinkSync(f.input, symlink); await assert.rejects(f.manager.importFile('zh', symlink), /类型/);
  await assert.rejects(f.manager.importFile('zh', path.join(f.dir, '../x.tar.gz')), /gzip 单文件/);
  await f.manager.importFile('zh', f.input);
  const pointer = path.join(f.dir, 'cache/zh/installed.json'); const meta = JSON.parse(fs.readFileSync(pointer)); meta.version = 999; fs.writeFileSync(pointer, JSON.stringify(meta));
  assert.equal((await f.manager.status()).models[0].status, 'corrupt');
  fs.unlinkSync(pointer); fs.symlinkSync(f.input, pointer); assert.equal((await f.manager.status()).models[0].status, 'corrupt');
});
test('tinyasr models: failed pointer activation rolls back new content; successful update replaces old atomically', async t => {
  const f = fixture(t); await f.manager.importFile('zh', f.input);
  const old = await f.manager.acquire(['zh']), oldPath = old.models.zh.path; old.release();
  const updated = gzipSync(Buffer.from('new official test fixture'.repeat(60)));
  const lock = { ...f.lock, files: { zh: { ...f.lock.files.zh, bytes: updated.length, sha256: digest(updated) } } };
  const manager = createModelManager({ root: path.join(f.dir, 'cache'), rows: f.rows, lock, fetchImpl: async () => new Response(updated) });
  const rename = fs.promises.rename;
  fs.promises.rename = async (from, to) => { if (path.basename(to) === 'installed.json') throw new Error('fixture atomic activation failure'); return rename(from, to); };
  try { await assert.rejects(manager.install('zh'), /activation/); } finally { fs.promises.rename = rename; }
  assert.ok(fs.existsSync(oldPath)); assert.equal((await f.manager.status({ verify: true })).models[0].status, 'installed');
  assert.equal(fs.readdirSync(path.dirname(path.dirname(oldPath))).filter(n => /^[a-f0-9]{64}$/.test(n)).length, 1);
  await manager.install('zh'); const newLease = await manager.acquire(['zh']); assert.notEqual(newLease.models.zh.path, oldPath); newLease.release(); assert.equal(fs.existsSync(oldPath), false);
});
