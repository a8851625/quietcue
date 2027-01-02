'use strict';
// Only fixed, upstream gzip files enter this cache. No tar/zip paths or renderer URLs.
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { createGunzip } = require('node:zlib');
const source = require('../vendor/tinyasr/source.json');
const manifest = require('../vendor/tinyasr/models.json');
const MAX_RAW = 256 * 1024 * 1024;
const digest = data => createHash('sha256').update(data).digest('hex');
function parseManifest(rows, version, lock = source) {
  if (!Array.isArray(rows) || !Number.isInteger(version) || version < 1) throw new Error('tinyasr 模型清单/版本无效');
  const result = [], seen = new Set();
  for (const row of rows) {
    // models.json version is the minimum library version, not a model revision.
    if (!row || !Number.isInteger(row.version) || row.version < 1 || row.version > version || !Array.isArray(row.languages) || !row.languages.length || row.languages.some(l => typeof l !== 'string' || !l)) continue;
    let url; try { url = new URL(row.model); } catch (_) { continue; }
    if (url.protocol !== 'https:' || url.username || url.password || url.hostname !== 'huggingface.co' || !url.pathname.startsWith('/TelegramMessenger/TinyASR/resolve/main/models/') || url.search || url.hash) continue;
    const archive = path.posix.basename(url.pathname);
    const entry = Object.entries(lock.files).find(([, info]) => info.archive === archive);
    if (!entry || seen.has(entry[0])) continue;
    const [id, info] = entry;
    if (!/^[a-f0-9]{64}$/.test(info.sha256) || !Number.isInteger(info.bytes) || info.bytes < 1 || info.bytes > 64 * 1024 * 1024 || !/^[a-f0-9]{40}$/.test(lock.modelRevision)) continue;
    seen.add(id);
    result.push({ id, languages: [...row.languages], version: row.version, revision: lock.modelRevision, ...info, archiveBytes: info.bytes, file: archive.slice(0, -3), url: row.model.replace('/resolve/main/', `/resolve/${lock.modelRevision}/`), optional: ['en', 'tinypar'].includes(id) });
  }
  return result;
}
function requiredModels(language = 'zh-Hans', paragraph = false) {
  return [...new Set(['silero-vad', 'tinylid', language === 'en' ? 'en' : 'zh', ...(paragraph ? ['tinypar'] : [])])];
}
function createModelManager({ root, version = source.apiVersion, rows = manifest, lock = source, fetchImpl = globalThis.fetch, onProgress = () => {}, maxRawBytes = MAX_RAW } = {}) {
  if (!root) throw new Error('缺少模型缓存目录');
  const catalogue = parseManifest(rows, version, lock), busy = new Map(), refs = new Map();
  const entry = id => { const item = catalogue.find(m => m.id === id); if (!item) throw new Error('未知或不兼容的 tinyasr 模型'); return item; };
  async function assertDirectory(dir) {
    const st = await fsp.lstat(dir); if (!st.isDirectory() || st.isSymbolicLink()) throw new Error('模型缓存目录包含非法链接');
  }
  async function init() {
    await fsp.mkdir(root, { recursive: true });
    await assertDirectory(root);
    // Interrupted transactions never replace installed pointers; remove only private staging.
    for (const name of await fsp.readdir(root)) if (name.startsWith('.stage-')) await fsp.rm(path.join(root, name), { recursive: true, force: true });
  }
  let initialized;
  const ready = () => initialized ||= init();
  async function read(id, verify = false) {
    const item = entry(id), dir = path.join(root, id);
    await assertDirectory(dir);
    const pointerStat = await fsp.lstat(path.join(dir, 'installed.json')); if (!pointerStat.isFile() || pointerStat.isSymbolicLink() || pointerStat.size > 4096) throw new Error('模型缓存索引无效');
    const pointer = JSON.parse(await fsp.readFile(path.join(dir, 'installed.json'), 'utf8'));
    if (pointer.revision !== item.revision || pointer.version !== item.version || !/^[a-f0-9]{64}$/.test(pointer.rawSha256) || !Number.isInteger(pointer.bytes) || pointer.bytes <= 0 || pointer.bytes > maxRawBytes) throw new Error('模型版本不兼容，请更新或重新导入');
    const file = path.join(dir, pointer.rawSha256, item.file);
    await assertDirectory(path.dirname(file));
    const stat = await fsp.lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size !== pointer.bytes || verify && digest(await fsp.readFile(file)) !== pointer.rawSha256) throw new Error('模型损坏，请重新下载或导入');
    return { ...item, ...pointer, path: file, status: 'installed' };
  }
  async function status({ verify = false } = {}) {
    await ready();
    const models = await Promise.all(catalogue.map(async item => {
      try { const installed = await read(item.id, verify); const { path: ignored, url, ...publicModel } = installed; return { ...publicModel, busy: busy.has(item.id), inUse: refs.get(item.id) || 0 }; }
      catch (err) { return { ...item, url: undefined, status: err.code === 'ENOENT' ? 'missing' : 'corrupt', error: err.code === 'ENOENT' ? '模型未安装，请下载或离线导入' : err.message, bytes: 0, busy: busy.has(item.id), inUse: refs.get(item.id) || 0 }; }
    }));
    let diskBytes = 0;
    for (const item of catalogue) {
      const dir = path.join(root, item.id);
      try { await assertDirectory(dir); for (const name of await fsp.readdir(dir)) if (/^[a-f0-9]{64}$/.test(name)) { const folder = path.join(dir, name); await assertDirectory(folder); const st = await fsp.lstat(path.join(folder, item.file)); if (st.isFile() && !st.isSymbolicLink()) diskBytes += st.size; } } catch (_) { /* status already describes invalid/missing files */ }
    }
    return { runtimeVersion: version, modelRevision: lock.modelRevision, diskBytes, models };
  }
  async function install(id, inputFile) {
    await ready();
    const item = entry(id);
    if (busy.has(id) || refs.get(id)) throw new Error('模型正在使用或操作中，请先停止监听/跟随');
    const controller = new AbortController(); busy.set(id, controller);
    const stage = path.join(root, `.stage-${randomUUID()}`);
    let received = 0, unpacked = 0, contentDir, contentExisted = false, activated = false;
    const archiveHash = createHash('sha256'), rawHash = createHash('sha256');
    const timer = setTimeout(() => controller.abort(new Error('模型下载/导入超时')), 180000);
    let lastReport = 0, lastPhase = '';
    const report = phase => { const now = Date.now(); if (phase !== lastPhase || now - lastReport >= 100) { lastReport = now; lastPhase = phase; onProgress({ id, phase, received, total: item.bytes, unpacked }); } };
    try {
      await fsp.mkdir(stage);
      let stream;
      if (inputFile) {
        if (path.basename(inputFile) !== item.archive) throw new Error(`请选择官方 ${item.archive}（gzip 单文件；不支持 zip/tar）`);
        const st = await fsp.lstat(inputFile);
        if (!st.isFile() || st.isSymbolicLink() || st.size !== item.bytes) throw new Error('导入文件大小/类型不匹配');
        stream = fs.createReadStream(inputFile);
      } else {
        const res = await fetchImpl(item.url, { signal: controller.signal });
        if (!res.ok || !res.body) throw new Error(`模型下载失败 HTTP ${res.status}`);
        stream = Readable.fromWeb(res.body);
      }
      const archiveLimit = new Transform({ transform(chunk, _enc, cb) {
        received += chunk.length;
        if (received > item.bytes) return cb(new Error('模型下载大小超过清单上限'));
        archiveHash.update(chunk); report('downloading'); cb(null, chunk);
      } });
      const rawLimit = new Transform({ transform(chunk, _enc, cb) {
        unpacked += chunk.length;
        if (unpacked > maxRawBytes) return cb(new Error('模型解压超过上限'));
        rawHash.update(chunk); report('unpacking'); cb(null, chunk);
      } });
      const rawFile = path.join(stage, item.file);
      await pipeline(stream, archiveLimit, createGunzip(), rawLimit, fs.createWriteStream(rawFile, { flags: 'wx' }), { signal: controller.signal });
      controller.signal.throwIfAborted();
      if (received !== item.bytes || archiveHash.digest('hex') !== item.sha256 || !unpacked) throw new Error('模型 SHA256/大小校验失败，请使用固定版本官方文件');
      const rawSha256 = rawHash.digest('hex');
      const metadata = { version: item.version, revision: item.revision, rawSha256, bytes: unpacked };
      await fsp.writeFile(path.join(stage, 'installed.json'), JSON.stringify(metadata));
      const dir = path.join(root, id), destination = path.join(dir, rawSha256);
      await fsp.mkdir(dir, { recursive: true }); await assertDirectory(dir);
      // Content directory first; one atomic pointer rename activates it. Old pointer survives every earlier failure.
      contentDir = destination; contentExisted = await fsp.lstat(destination).then(() => true, () => false);
      await fsp.mkdir(destination, { recursive: true }); await assertDirectory(destination);
      const existing = await fsp.lstat(path.join(destination, item.file)).catch(() => null);
      if (existing?.isSymbolicLink()) throw new Error('模型缓存包含非法链接');
      await fsp.rename(rawFile, path.join(destination, item.file));
      await fsp.rename(path.join(stage, 'installed.json'), path.join(dir, 'installed.json'));
      activated = true;
      for (const name of await fsp.readdir(dir)) if (/^[a-f0-9]{64}$/.test(name) && name !== rawSha256) await fsp.rm(path.join(dir, name), { recursive: true, force: true }).catch(() => {});
      report('installed');
      return status();
    } finally { if (contentDir && !contentExisted && !activated) await fsp.rm(contentDir, { recursive: true, force: true }); clearTimeout(timer); await fsp.rm(stage, { recursive: true, force: true }); busy.delete(id); }
  }
  async function acquire(ids) {
    await ready();
    for (const id of ids) { entry(id); if (busy.has(id)) throw new Error('模型正在安装，请稍后重试'); }
    // Hold references before asynchronous integrity reads, so delete/update cannot race loading.
    for (const id of ids) refs.set(id, (refs.get(id) || 0) + 1);
    let released = false;
    const release = () => { if (released) return; released = true; for (const id of ids) refs.set(id, Math.max(0, (refs.get(id) || 1) - 1)); };
    try { return { models: Object.fromEntries(await Promise.all(ids.map(async id => [id, await read(id, true)]))), release }; }
    catch (err) { release(); throw new Error(`tinyasr：${err.code === 'ENOENT' ? '模型缺失，请下载或离线导入' : err.message}`); }
  }
  return { status, acquire, install: id => install(id), importFile: (id, file) => install(id, file),
    cancel(id) { entry(id); busy.get(id)?.abort(new Error('已取消模型安装')); },
    async remove(id) { await ready(); entry(id); if (busy.has(id) || refs.get(id)) throw new Error('模型正在使用或操作中，请先停止监听/跟随'); busy.set(id, new AbortController()); try { await fsp.rm(path.join(root, id), { recursive: true, force: true }); } finally { busy.delete(id); } return status(); },
  };
}
module.exports = { createModelManager, parseManifest, requiredModels, source, digest };
