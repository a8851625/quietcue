'use strict';
// Offline smoke of distributable runtime, metadata and notices; no speech-quality assertion.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { instantiate } = require('../src/lib/tinyasr-runtime');
const { source, parseManifest } = require('../src/lib/tinyasr-models');
const dir = path.join(__dirname, '../src/vendor/tinyasr');
assert.equal(instantiate().tinyasr_version(), source.apiVersion);
assert.equal(parseManifest(require('../src/vendor/tinyasr/models.json'), source.apiVersion).length, 5);
for (const file of ['LICENSE', 'SILERO-LICENSE', 'YODAS-LICENSE', 'NOTICE']) assert.ok(fs.readFileSync(path.join(dir, file), 'utf8').length > 100, file);
if (process.argv[2]) {
  const asar = require('@electron/asar'); const packed = path.resolve(process.argv[2]);
  for (const file of ['tinyasr.wasm', 'models.json', 'source.json', 'LICENSE', 'SILERO-LICENSE', 'YODAS-LICENSE', 'NOTICE']) {
    const original = fs.readFileSync(path.join(dir, file)); assert.deepEqual(asar.extractFile(packed, `src/vendor/tinyasr/${file}`), original, file);
  }
  assert.ok(asar.listPackage(packed).includes('/src/lib/tinyasr-worker.js'));
  const { spawnSync } = require('node:child_process');
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const run = spawnSync(require('electron'), ['--no-sandbox', path.join(__dirname, '../test/tinyasr-archive-host.js'), packed], { encoding: 'utf8', env, timeout: 20000 });
  assert.equal(run.status, 0, run.stderr || run.error?.message); assert.match(run.stdout, /ASAR tinyasr Worker: PASS/); console.log(run.stdout.trim());
}
console.log(`tinyasr resources: PASS; pinned API v${source.apiVersion}; real WASM instance; recognition UNMEASURED`);
