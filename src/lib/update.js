'use strict';
// 版本比较和 GitHub 发布信息的解析。

function parseVersion(v) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(-[0-9A-Za-z.-]+)?$/.exec(String(v || '').trim());
  return m ? { nums: [Number(m[1]), Number(m[2]), Number(m[3])], pre: Boolean(m[4]) } : null;
}

// a 比 b 新吗。认不出的版本号一律当作不新，免得误报
function isNewer(a, b) {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) return false;
  for (let i = 0; i < 3; i++) if (x.nums[i] !== y.nums[i]) return x.nums[i] > y.nums[i];
  return y.pre && !x.pre;
}

function parseRelease(json, current) {
  if (!json || json.draft || json.prerelease || !isNewer(json.tag_name, current)) return null;
  return { version: String(json.tag_name).trim().replace(/^v/, '') };
}

const RELEASES_URL = 'https://github.com/a8851625/quietcue/releases/latest';
const RELEASES_API = 'https://api.github.com/repos/a8851625/quietcue/releases/latest';
const { errorSummary } = require('./diagnostic-export');
function canSelfUpdate({ packaged, platform, portable, signedBuild, releaseUpdatesEnabled }) {
  return packaged === true && (platform === 'win32' ? !portable : platform === 'darwin' && signedBuild === true && releaseUpdatesEnabled === true);
}
function shouldCheckAtStartup({ enabled, packaged, developmentApi }) { return enabled === true && (packaged === true || Boolean(developmentApi)); }
function verifyNativeMacUpdate(nativeUpdater, { signal, timeoutMs = 120000 } = {}) {
  return new Promise((resolve, reject) => {
    let timer;
    const cleanup = () => { clearTimeout(timer); nativeUpdater.removeListener('update-downloaded', ready); nativeUpdater.removeListener('error', failed); signal?.removeEventListener('abort', aborted); };
    const ready = () => { cleanup(); resolve(); };
    const failed = error => { cleanup(); reject(error); };
    const aborted = () => failed(new Error('update verification canceled'));
    if (signal?.aborted) return aborted();
    nativeUpdater.once('update-downloaded', ready); nativeUpdater.once('error', failed);
    signal?.addEventListener('abort', aborted, { once: true });
    timer = setTimeout(() => failed(new Error('signature verification timeout')), timeoutMs);
    try { nativeUpdater.checkForUpdates(); } catch (error) { failed(error); }
  });
}
function createUpdateController({ eligible, currentVersion, fetchRelease, makeUpdater, openDownload, install, verifyDownload = async () => {}, timeoutMs = 120000, onState = () => {}, onError = () => {} }) {
  let state = { status: '', version: '', selfUpdate: eligible, percent: 0, message: '' }, updater, generation = 0, disabled = false, cancellationToken, verification;
  const snapshot = () => ({ ...state });
  const set = patch => { state = { ...state, ...patch }; onState(snapshot()); };
  const cancel = () => { verification?.abort(); verification = null; cancellationToken?.cancel(); cancellationToken = null; };
  const fail = error => { generation++; set({ status: 'error', percent: 0, message: `更新失败（${errorSummary(error).category}）：可重试检查或停用更新` }); cancel(); onError(error); };
  async function timed(work) {
    let timer;
    try { return await Promise.race([work, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('update timeout')), timeoutMs); })]); }
    finally { clearTimeout(timer); }
  }
  function getUpdater() {
    if (updater) return updater;
    updater = makeUpdater(); updater.autoDownload = false; updater.autoInstallOnAppQuit = false;
    // electron-updater retains its default signature and SHA512 verification.
    updater.on('download-progress', p => { if (state.status === 'downloading' && !disabled) set({ percent: Math.max(0, Math.min(100, Math.round(p.percent || 0))) }); });
    updater.on('error', error => { if (!disabled && ['downloading', 'ready'].includes(state.status)) fail(error); });
    return updater;
  }
  async function check() {
    if (disabled || ['downloading', 'ready'].includes(state.status)) return snapshot();
    const attempt = ++generation;
    try {
      const found = parseRelease(await timed(fetchRelease()), currentVersion);
      if (attempt === generation && !disabled) set(found ? { status: 'available', version: found.version, message: '' } : { status: '', version: '', message: '' });
    } catch (error) { if (attempt === generation && !disabled) fail(error); }
    return snapshot();
  }
  async function apply() {
    if (disabled) return snapshot();
    if (state.status === 'ready' && eligible) { try { install(getUpdater()); } catch (error) { fail(error); } return snapshot(); }
    if (!eligible || state.status === 'error') { await openDownload(RELEASES_URL); return snapshot(); }
    if (state.status !== 'available') return snapshot();
    const expected = state.version, attempt = ++generation;
    set({ status: 'downloading', percent: 0, message: '' });
    try {
      const u = getUpdater(), checked = await timed(u.checkForUpdates());
      if (attempt !== generation || disabled) return snapshot();
      if (!checked?.updateInfo || checked.updateInfo.version !== expected) throw new Error('更新元数据版本校验失败');
      cancellationToken = checked.cancellationToken;
      const files = await timed(u.downloadUpdate(cancellationToken));
      if (attempt === generation && !disabled) {
        if (!Array.isArray(files) || !files.length) throw new Error('更新完整性校验失败');
        verification = new AbortController();
        await timed(verifyDownload({ signal: verification.signal }));
        if (attempt === generation && !disabled) set({ status: 'ready', percent: 100 });
      }
    } catch (error) { if (attempt === generation && !disabled) fail(error); }
    return snapshot();
  }
  function disable() { disabled = true; generation++; cancel(); set({ status: 'disabled', selfUpdate: false, message: '本次运行已停用更新' }); return snapshot(); }
  return { check, apply, disable, snapshot };
}
module.exports = { isNewer, parseRelease, RELEASES_URL, RELEASES_API, canSelfUpdate, shouldCheckAtStartup, verifyNativeMacUpdate, createUpdateController };
