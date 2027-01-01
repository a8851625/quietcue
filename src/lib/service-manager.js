'use strict';
// Only the bridge created by this manager is closed/restarted. Occupied ports are
// probed for our health protocol, never treated as proof of ASR availability.
function isLoopback(raw) {
  try { return ['http:', 'https:', 'ws:', 'wss:'].includes(new URL(raw).protocol) && ['localhost', '127.0.0.1', '[::1]'].includes(new URL(raw).hostname); }
  catch (_) { return false; }
}
function isRecord(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }
async function probeJson(fetcher, url, key = '') {
  try {
    const res = await fetcher(url, { headers: key ? { Authorization: `Bearer ${key}` } : {}, signal: AbortSignal.timeout(2500), redirect: 'error' });
    if (!res.ok) return { ok: false, reason: `HTTP ${res.status}${[401, 403].includes(res.status) ? '：检查密钥/认证' : '：检查地址和服务'}` };
    const data = await res.json();
    // Both health and model endpoints require an object. A reachable unrelated
    // service may return valid JSON null, arrays or primitives on this port.
    if (!isRecord(data)) return { ok: false, reason: '响应不符合服务协议：检查端口占用和服务地址' };
    return { ok: true, data };
  } catch (_) { return { ok: false, reason: '连接失败或超时：启动服务并检查端口/地址' }; }
}
function healthUrl(raw) {
  const u = new URL(raw);
  u.protocol = u.protocol === 'wss:' ? 'https:' : 'http:';
  u.pathname = '/health'; u.search = ''; u.username = ''; u.password = '';
  return u.href;
}
async function bridgeHealth(fetcher, raw) {
  const res = await probeJson(fetcher, healthUrl(raw));
  return res.ok && res.data.service === 'quietcue-asr-stream' ? { ok: true, engine: res.data.engine } : { ok: false, reason: res.reason || '端口被其他服务占用或不支持健康协议：检查流式地址' };
}
function createServiceManager({ start, fetcher, options, intervalMs = 10000, onState = () => {} }) {
  let owned = null, config = null, pending = Promise.resolve(), stopped = false, timer = null;
  const maxRestarts = 2;
  let restarts = 0, startAttempted = false;
  let state = { source: '未配置', running: false, healthy: false, port: null, restarts: 0, reason: '' };
  const logs = [];
  function log(message) { logs.push(`${new Date().toISOString()} ${message}`); if (logs.length > 80) logs.shift(); onState(snapshot()); }
  const snapshot = () => ({ ...state, logs: [...logs] });
  async function closeOwned() {
    const old = owned; owned = null;
    if (old) await old.close();
  }
  async function run() {
    const next = options();
    if (stopped) return snapshot();
    if (!next) {
      await closeOwned(); config = null; restarts = 0; startAttempted = false;
      state = { source: '未配置', running: false, healthy: false, port: null, restarts, reason: '填写本地流式地址或使用云端转写' };
      onState(snapshot()); return snapshot();
    }
    if (!config || config.key !== next.key) {
      await closeOwned(); config = next; restarts = 0; startAttempted = false;
    }
    if (owned && !owned.wss._server.listening) {
      await closeOwned();
      log('内嵌实例停止');
    }
    // A failed start consumes the same budget as a stopped owned instance.
    // Keep probing external bridges, but leave a healthy external process alone.
    let health = !owned && startAttempted ? await bridgeHealth(fetcher, next.url) : null;
    if (!owned && !health?.ok && (!startAttempted || restarts < maxRestarts)) {
      if (startAttempted) { restarts++; log(`尝试恢复内嵌实例（${restarts}/${maxRestarts}）`); }
      startAttempted = true;
      try {
        owned = await start({ ...next, log });
        // No unhandled EventEmitter error; heartbeat will observe a closed server.
        owned.wss.on('error', () => log('内嵌实例错误：检查端口和后端服务'));
        log('内嵌实例启动');
      } catch (_) { log('内嵌实例未启动：探测占用端口'); }
      health = null;
    }
    health ||= await bridgeHealth(fetcher, next.url);
    const exhausted = !owned && !health.ok && startAttempted && restarts >= maxRestarts;
    state = { source: owned ? '内嵌' : '外部/端口占用', running: Boolean(owned || health.ok), healthy: health.ok, port: next.port, restarts, engine: health.engine, reason: exhausted ? '自动恢复达到上限：修复后点击重启内嵌服务' : health.reason || (health.engine?.adapter === 'funasr' ? `FunASR ${health.engine.reachable ? '连接可达' : '不可达，将降级'}；能力按配置声明；真实识别未验证` : '桥接可用；后端需单独测试') };
    onState(snapshot()); return snapshot();
  }
  function ensure() {
    pending = pending.catch(() => {}).then(run);
    if (!timer && !stopped) { timer = setInterval(() => ensure().catch(() => {}), intervalMs); timer.unref?.(); }
    return pending;
  }
  async function restart() {
    // Serializing protects live clients from concurrent close/start races.
    pending = pending.catch(() => {}).then(async () => { await closeOwned(); restarts = 0; startAttempted = false; log('用户重启内嵌实例'); });
    return ensure();
  }
  async function close() { stopped = true; clearInterval(timer); await pending.catch(() => {}); await closeOwned(); }
  return { ensure, restart, close, snapshot };
}
async function discoverServices(fetcher) {
  const candidates = [
    ['asr', 'http://127.0.0.1:8000/v1'],
    ['llm', 'http://127.0.0.1:11434/v1'],
    ['llm', 'http://127.0.0.1:1234/v1'],
  ];
  const rows = await Promise.all(candidates.map(async ([kind, base]) => {
    const res = await probeJson(fetcher, `${base}/models`);
    const models = res.ok && Array.isArray(res.data.data) ? res.data.data.map(m => isRecord(m) ? m.id : null).filter(m => typeof m === 'string' && m.trim().length > 0 && m.length < 200) : [];
    const model = models.find(m => kind === 'asr' ? /asr|whisper|sensevoice/i.test(m) : !/asr|whisper|sensevoice/i.test(m));
    return model ? { kind, base, model } : null;
  }));
  const bridge = await bridgeHealth(fetcher, 'ws://127.0.0.1:8041/v1/asr/stream');
  return { asr: rows.find(r => r?.kind === 'asr') || null, llm: rows.find(r => r?.kind === 'llm') || null, bridge: bridge.ok };
}
function discoveryPatch(found, settings, defaults) {
  const patch = {};
  const locked = new Set(String(settings.serviceManualFields || '').split(','));
  const free = k => !locked.has(k) && (!settings[k] || settings[k] === defaults[k]);
  if (found.asr && free('asrBaseUrl')) {
    patch.asrBaseUrl = found.asr.base;
    if (free('asrModel')) patch.asrModel = found.asr.model;
    if (free('asrProvider')) patch.asrProvider = 'openai';
    if (free('asrStreamUrl')) patch.asrStreamUrl = 'ws://127.0.0.1:8041/v1/asr/stream';
  }
  if (found.bridge && free('asrStreamUrl') && isLoopback(settings.asrBaseUrl)) patch.asrStreamUrl = 'ws://127.0.0.1:8041/v1/asr/stream';
  if (found.llm && free('deepseekBaseUrl')) {
    patch.deepseekBaseUrl = found.llm.base;
    if (free('chatModel')) patch.chatModel = found.llm.model;
  }
  return patch;
}
function cloudModePatch(settings, defaults) {
  const patch = {};
  if (isLoopback(settings.deepseekBaseUrl)) { patch.deepseekBaseUrl = defaults.deepseekBaseUrl; patch.chatModel = defaults.chatModel; }
  if (isLoopback(settings.asrBaseUrl) || isLoopback(settings.asrStreamUrl)) {
    for (const k of ['asrBaseUrl', 'asrModel', 'asrStreamUrl', 'asrProvider']) patch[k] = defaults[k];
  }
  return patch;
}
module.exports = { isLoopback, probeJson, bridgeHealth, createServiceManager, discoverServices, discoveryPatch, cloudModePatch };
