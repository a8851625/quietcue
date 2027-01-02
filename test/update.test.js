'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { isNewer, parseRelease } = require('../src/lib/update');
const { EventEmitter } = require('node:events');
const { canSelfUpdate, shouldCheckAtStartup, verifyNativeMacUpdate, createUpdateController, RELEASES_API } = require('../src/lib/update');

test('更新：版本比较按数字，认不出的不算新', () => {
  assert.ok(isNewer('v1.10.0', '1.9.9'));
  assert.ok(!isNewer('1.1.0', '1.1.0'));
  assert.ok(isNewer('1.2.0', '1.2.0-beta.1'));
  assert.ok(!isNewer('latest', '1.0.0'));
});

function harness(options = {}) {
  const updater = new EventEmitter(); let downloads = 0, installs = 0, opened = 0, canceled = 0;
  updater.checkForUpdates = async () => ({ updateInfo: { version: '2.0.0' }, cancellationToken: { cancel() { canceled++; } } });
  updater.downloadUpdate = async () => { downloads++; return ['/fixture/update.zip']; };
  const controller = createUpdateController({ eligible: true, currentVersion: '1.2.1', fetchRelease: async () => ({ tag_name: 'v2.0.0' }), makeUpdater: () => updater,
    openDownload: async () => opened++, install: () => installs++, ...options });
  return { controller, updater, counts: () => ({ downloads, installs, opened, canceled }) };
}
test('update eligibility requires packaged stable mac signature AND reviewed release switch; startup can be disabled', () => {
  const mac = { packaged: true, platform: 'darwin', signedBuild: true, releaseUpdatesEnabled: true };
  assert.ok(canSelfUpdate(mac));
  for (const patch of [{ packaged: false }, { signedBuild: false }, { releaseUpdatesEnabled: false }, { platform: 'linux' }]) assert.ok(!canSelfUpdate({ ...mac, ...patch }));
  assert.ok(!canSelfUpdate({ packaged: true, platform: 'win32', portable: true }));
  assert.ok(!shouldCheckAtStartup({ enabled: false, packaged: true })); assert.ok(shouldCheckAtStartup({ enabled: true, packaged: true }));
  assert.ok(RELEASES_API.includes('/a8851625/quietcue/'));
});
test('downloads and installation each require explicit apply; disabled builds only open release page', async () => {
  const h = harness(); await h.controller.check(); assert.equal(h.counts().downloads, 0);
  assert.equal((await h.controller.apply()).status, 'ready'); assert.equal(h.counts().downloads, 1); assert.equal(h.counts().installs, 0);
  assert.equal(h.updater.autoDownload, false); assert.equal(h.updater.autoInstallOnAppQuit, false);
  await h.controller.apply(); assert.equal(h.counts().installs, 1);
  const disabled = harness({ eligible: false }); await disabled.controller.check(); await disabled.controller.apply();
  assert.equal(disabled.counts().downloads, 0); assert.equal(disabled.counts().opened, 1);
});
test('network, timeout, download, signature and integrity failures never become installable, and can retry', async () => {
  for (const message of ['network Bearer SECRET', 'timeout SECRET', 'certificate SECRET', 'sha512 SECRET']) {
    const h = harness(); await h.controller.check(); h.updater.downloadUpdate = async () => { throw new Error(message); };
    const failed = await h.controller.apply(); assert.equal(failed.status, 'error'); assert.ok(!failed.message.includes('SECRET')); assert.equal(h.counts().installs, 0);
    h.updater.downloadUpdate = async () => ['/fixture/update.zip']; await h.controller.check(); assert.equal((await h.controller.apply()).status, 'ready');
  }
  const h = harness({ fetchRelease: async () => { throw new Error('https://user:SECRET@host/?token=SECRET'); } }); assert.equal((await h.controller.check()).status, 'error');
  const timed = harness({ timeoutMs: 5, fetchRelease: () => new Promise(() => {}) }); assert.equal((await timed.controller.check()).status, 'error');
  const bad = harness(); await bad.controller.check(); bad.updater.checkForUpdates = async () => ({ updateInfo: { version: '3.0.0' } }); assert.equal((await bad.controller.apply()).status, 'error'); assert.equal(bad.counts().downloads, 0);
  const empty = harness(); await empty.controller.check(); empty.updater.downloadUpdate = async () => []; assert.equal((await empty.controller.apply()).status, 'error');
});
test('native signature verification must finish before ready; failure, stale events and session stop cannot install', async () => {
  const rejected = harness({ verifyDownload: async () => { throw new Error('signature SECRET'); } }); await rejected.controller.check(); assert.equal((await rejected.controller.apply()).status, 'error'); assert.equal(rejected.counts().installs, 0);
  let finish;
  const h = harness({ verifyDownload: () => new Promise(resolve => finish = resolve) }); await h.controller.check(); const applying = h.controller.apply();
  while (!finish) await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.controller.snapshot().status, 'downloading'); h.controller.disable(); finish(); await applying;
  h.updater.emit('update-downloaded', { version: '2.0.0' }); assert.equal(h.controller.snapshot().status, 'disabled');
  await h.controller.apply(); assert.equal(h.counts().installs, 0); assert.equal(h.counts().canceled, 1);
  const ready = harness(); await ready.controller.check(); await ready.controller.apply(); ready.updater.emit('error', new Error('certificate SECRET')); assert.equal(ready.controller.snapshot().status, 'error'); await ready.controller.apply(); assert.equal(ready.counts().installs, 0);
});
test('native mac verification listens for Squirrel validation without installing; errors, timeout and abort release listeners', async () => {
  const native = new EventEmitter(); let checks = 0;
  native.checkForUpdates = () => checks++;
  const success = verifyNativeMacUpdate(native); assert.equal(checks, 1); native.emit('update-downloaded'); await success; assert.equal(native.listenerCount('error'), 0);
  const failure = verifyNativeMacUpdate(native); native.emit('error', new Error('signature rejected')); await assert.rejects(failure, /signature/); assert.equal(native.listenerCount('update-downloaded'), 0);
  await assert.rejects(verifyNativeMacUpdate(native, { timeoutMs: 5 }), /timeout/); assert.equal(native.listenerCount('error'), 0);
  const controller = new AbortController(), aborted = verifyNativeMacUpdate(native, { signal: controller.signal }); controller.abort(); await assert.rejects(aborted, /canceled/); assert.equal(native.listenerCount('update-downloaded'), 0);
});

test('更新：草稿和预发布不提示', () => {
  assert.deepStrictEqual(parseRelease({ tag_name: 'v2.0.0' }, '1.1.0'), { version: '2.0.0' });
  assert.strictEqual(parseRelease({ tag_name: 'v2.0.0', prerelease: true }, '1.1.0'), null);
  assert.strictEqual(parseRelease(null, '1.1.0'), null);
});
