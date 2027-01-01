'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { startServer } = require('../scripts/asr-stream-server');
const { bridgeHealth, createServiceManager, discoverServices, discoveryPatch, cloudModePatch, probeJson } = require('../src/lib/service-manager');
const { diagnose } = require('../src/lib/diagnostics');
const { createDefaults } = require('../src/lib/default-settings');

test('桥接健康仅证明桥接，独立 mock 后端，不把占用端口当健康', async t => {
  const srv = await startServer({ port: 0 }); t.after(() => srv.close());
  const url = `ws://127.0.0.1:${srv.port}/v1/asr/stream`;
  assert.deepEqual(await bridgeHealth(fetch, url), { ok: true, engine: { adapter: 'qwen', streaming: false, input: 'pcm16', recognition: 'not-tested', protocol: 'REST snapshots', reachable: null } });
  const health = await (await fetch(`http://127.0.0.1:${srv.port}/health`)).json();
  assert.equal(health.backend, 'not-tested');
  const other = http.createServer((req, res) => res.end('{}'));
  await new Promise(r => other.listen(0, '127.0.0.1', r)); t.after(() => new Promise(r => other.close(r)));
  const occupied = `ws://127.0.0.1:${other.address().port}/x`;
  assert.equal((await bridgeHealth(fetch, occupied)).ok, false);
  const manager = createServiceManager({ start: startServer, fetcher: fetch, options: () => ({ key: occupied, url: occupied, host: '127.0.0.1', port: other.address().port }) });
  assert.equal((await manager.ensure()).healthy, false); await manager.restart(); await manager.close();
  assert.equal((await fetch(`http://127.0.0.1:${other.address().port}/health`)).status, 200);
});
test('占用端口的空值/非对象/错误协议响应返回可操作的健康失败', async t => {
  let body = 'null';
  const other = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(body);
  });
  await new Promise(r => other.listen(0, '127.0.0.1', r));
  t.after(() => new Promise(r => other.close(r)));
  const port = other.address().port;
  const url = `ws://127.0.0.1:${port}/v1/asr/stream`;
  for (const value of [null, [], [{ service: 'quietcue-asr-stream' }], 'quietcue-asr-stream', 1, true, {}, { service: null }, { service: 'another-service' }]) {
    body = JSON.stringify(value);
    const health = await bridgeHealth(fetch, url);
    assert.equal(health.ok, false, body);
    assert.match(health.reason, /检查.*地址|端口|协议/, body);
  }
  body = 'not JSON';
  assert.equal((await bridgeHealth(fetch, url)).ok, false);
  body = 'null';
  const manager = createServiceManager({ start: startServer, fetcher: fetch, options: () => ({ key: url, url, host: '127.0.0.1', port }) });
  t.after(() => manager.close());
  const state = await manager.ensure();
  assert.equal(state.running, false); assert.equal(state.healthy, false);
  assert.equal(state.port, port); assert.match(state.reason, /端口|协议|占用/);
  const rows = await diagnose({ settings: createDefaults().DEFAULTS, permissions: { mic: 'granted', screen: 'unknown' }, secretErrors: [], keyPresent: {}, localState: state, testAsr: async () => {}, testLlm: async () => {} });
  assert.match(rows.find(r => r.name === '流式端口/实例').detail, /端口|协议|占用/);
  await manager.restart(); await manager.close();
  assert.equal(await (await fetch(`http://127.0.0.1:${port}/health`)).text(), 'null', '外部进程仍提供原响应');
});
test('内嵌实例有界恢复、关闭与手动重启；不会关闭外部进程', async () => {
  let starts = 0, closed = 0, current;
  const opts = { key: 'same', url: 'ws://127.0.0.1:8041/x', port: 8041 };
  const manager = createServiceManager({ options: () => opts, fetcher: async () => ({ ok: Boolean(current?.wss._server.listening), status: 503, json: async () => ({ service: 'quietcue-asr-stream' }) }), start: async () => {
    starts++; current = { wss: { _server: { listening: true }, on() {} }, close: async () => { closed++; current.wss._server.listening = false; } }; return current;
  }});
  await manager.ensure(); assert.equal(starts, 1);
  for (let i = 0; i < 3; i++) { current.wss._server.listening = false; await manager.ensure(); }
  assert.equal(starts, 3); assert.equal(closed, 3); assert.match(manager.snapshot().reason, /上限/);
  await manager.restart(); assert.equal(starts, 4); await manager.close(); assert.equal(closed, 4);

});
test('恢复启动失败也消耗两次预算，并发检查不继续启动；手动/配置改变可恢复', async t => {
  let starts = 0, closed = 0, current, failStart = false;
  let opts = { key: 'same', url: 'ws://127.0.0.1:8041/x', port: 8041 };
  const manager = createServiceManager({ options: () => opts, fetcher: async () => ({ ok: Boolean(current?.wss._server.listening), status: 503, json: async () => ({ service: 'quietcue-asr-stream' }) }), start: async () => {
    starts++;
    if (failStart) throw new Error('启动失败');
    current = { wss: { _server: { listening: true }, on() {} }, close: async () => { closed++; current.wss._server.listening = false; } };
    return current;
  } });
  t.after(() => manager.close());
  await manager.ensure();
  current.wss._server.listening = false; failStart = true;
  await Promise.all(Array.from({ length: 6 }, () => manager.ensure()));
  assert.equal(starts, 3); assert.equal(closed, 1);
  assert.equal(manager.snapshot().restarts, 2); assert.equal(manager.snapshot().running, false);
  assert.match(manager.snapshot().reason, /上限.*修复.*重启/);
  failStart = false;
  assert.equal((await manager.restart()).restarts, 0); assert.equal(starts, 4);
  current.wss._server.listening = false; failStart = true;
  await Promise.all(Array.from({ length: 6 }, () => manager.ensure()));
  assert.equal(starts, 6);
  failStart = false; opts = { ...opts, key: 'changed', port: 8042, url: 'ws://127.0.0.1:8042/x' };
  assert.equal((await manager.ensure()).restarts, 0); assert.equal(starts, 7);
});
test('首次启动失败同样有界，已健康的外部桥接不重复尝试占用端口', async t => {
  let starts = 0, healthy = false;
  const manager = createServiceManager({ options: () => ({ key: 'same', url: 'ws://127.0.0.1:8041/x', port: 8041 }), fetcher: async () => ({ ok: healthy, status: 503, json: async () => ({ service: 'quietcue-asr-stream' }) }), start: async () => { starts++; throw new Error('端口占用'); } });
  t.after(() => manager.close());
  await Promise.all(Array.from({ length: 6 }, () => manager.ensure()));
  assert.equal(starts, 3); assert.equal(manager.snapshot().restarts, 2); assert.match(manager.snapshot().reason, /上限/);
  healthy = true;
  const external = await manager.restart();
  assert.equal(starts, 4); assert.equal(external.healthy, true); assert.equal(external.source, '外部/端口占用');
  await Promise.all(Array.from({ length: 6 }, () => manager.ensure()));
  assert.equal(starts, 4); assert.equal(manager.snapshot().restarts, 0);
});
test('本机发现有限候选、自动填默认项、保留手工覆盖；认证错误可解释', async () => {
  const seen = [];
  const found = await discoverServices(async url => {
    seen.push(url); return { ok: true, json: async () => url.endsWith('/health') ? { service: 'quietcue-asr-stream' } : { data: [{ id: url.includes(':8000/') ? 'qwen3-asr' : 'local-chat' }] } };
  });
  assert.equal(seen.length, 4); assert.ok(seen.every(u => u.startsWith('http://127.0.0.1:')));
  const { DEFAULTS } = createDefaults();
  assert.equal(discoveryPatch(found, DEFAULTS, DEFAULTS).chatModel, 'local-chat');
  assert.deepEqual(discoveryPatch(found, { ...DEFAULTS, serviceManualFields: 'asrBaseUrl,asrStreamUrl,deepseekBaseUrl' }, DEFAULTS), {});
  assert.deepEqual(discoveryPatch(found, { ...DEFAULTS, asrBaseUrl: 'http://localhost:9999/v1', asrStreamUrl: 'ws://localhost:9998/x', deepseekBaseUrl: 'https://example.org', chatModel: 'custom' }, DEFAULTS), {});
  const cloud = cloudModePatch({ ...DEFAULTS, deepseekBaseUrl: 'http://localhost:1234/v1', asrBaseUrl: 'http://localhost:8000/v1', asrProvider: 'openai' }, DEFAULTS);
  assert.equal(cloud.deepseekBaseUrl, DEFAULTS.deepseekBaseUrl); assert.equal(cloud.asrProvider, 'deepseek');
  assert.deepEqual(cloudModePatch({ ...DEFAULTS, deepseekBaseUrl: 'https://example.org' }, DEFAULTS), {});
  assert.match((await probeJson(async () => ({ ok: false, status: 401 }), 'http://localhost/x')).reason, /认证/);
});
test('发现时忽略非法模型响应，继续有限候选且不误填默认设置', async () => {
  const { DEFAULTS } = createDefaults();
  for (const data of [null, [], [{ data: [{ id: 'qwen3-asr' }] }], 'models', 1, true, {}, { data: null }, { data: {} }, { data: [null, [], 1, { id: 42 }, { id: '' }, { id: '  ' }] }]) {
    const seen = [];
    const found = await discoverServices(async url => {
      seen.push(url);
      return { ok: true, json: async () => url.includes(':1234/') ? { data: [null, { id: 42 }, { id: 'local-chat' }] } : data };
    });
    assert.equal(seen.length, 4); assert.equal(new Set(seen).size, 4);
    assert.equal(found.asr, null, JSON.stringify(data)); assert.equal(found.bridge, false);
    assert.deepEqual(found.llm, { kind: 'llm', base: 'http://127.0.0.1:1234/v1', model: 'local-chat' });
    assert.deepEqual(discoveryPatch(found, DEFAULTS, DEFAULTS), { deepseekBaseUrl: found.llm.base, chatModel: 'local-chat' });
  }
  const failed = await discoverServices(async () => ({ ok: true, json: async () => { throw new SyntaxError('not JSON'); } }));
  assert.deepEqual(failed, { asr: null, llm: null, bridge: false });
  assert.deepEqual(discoveryPatch(failed, DEFAULTS, DEFAULTS), {});
});
test('诊断标明权限/解密/后端未验证，不包含密钥', async () => {
  const settings = createDefaults().DEFAULTS;
  const rows = await diagnose({ settings: { ...settings, asrProvider: 'openai', asrStreamUrl: 'ws://127.0.0.1:8041/x' }, permissions: { mic: 'denied', screen: 'unknown' }, secretErrors: ['deepseekKey'], keyPresent: { deepseekKey: false, asrKey: false, asrToken: 'test-secret' }, fetcher: async () => { throw new Error('test-secret'); }, localState: { source: '内嵌', port: 8041, healthy: true, reason: '桥接可用；后端需单独测试' }, testLlm: async () => { throw new Error('test-secret'); } });
  assert.equal(rows.find(r => r.name === 'ASR 后端').status, 'unknown'); assert.equal(rows.find(r => r.name === 'LLM 服务').status, 'error');
  assert.match(rows.find(r => r.name.includes('deepseek')).detail, /无法解密/);
  assert.ok(!JSON.stringify(rows).includes('test-secret'));
});
