'use strict';
const { isLoopback } = require('./service-manager');
async function diagnose({ settings, permissions, secretErrors, keyPresent, localState, modelState, tinyDiagnostics = {}, testLlm, testAsr }) {
  const rows = [];
  const tiny = settings.asrProvider === 'tinyasr' || settings.asrProvider === 'openai' && settings.asrAdapter === 'tinyasr';
  const add = (name, status, detail) => rows.push({ name, status, detail });
  for (const [key, name] of [['mic', '麦克风'], ['screen', '屏幕与系统声音']]) {
    const st = permissions[key];
    add(name, st === 'granted' ? 'ok' : st === 'unknown' ? 'unknown' : 'error', st === 'granted' ? '权限已授予；请在引导试音验证采集' : st === 'unknown' ? '系统无法查询权限，请在引导试音验证' : '到声音来源打开系统设置授权；macOS 屏幕授权后重启');
  }
  for (const [key, base] of [['deepseekKey', settings.deepseekBaseUrl], ['asrKey', settings.asrBaseUrl], ['rtKey', settings.rtUrl]]) {
    if (tiny && key !== 'deepseekKey') continue;
    if (key === 'asrKey' && settings.asrProvider !== 'openai' || key === 'rtKey' && settings.asrProvider !== 'realtime') continue;
    add(key.replace('Key', '') + ' 密钥', secretErrors.includes(key) ? 'error' : keyPresent[key] || isLoopback(base) ? 'ok' : 'error', secretErrors.includes(key) ? '无法解密：重新填写密钥并检查钥匙串授权' : keyPresent[key] ? '已读取；认证结果见服务检查' : isLoopback(base) ? '本机服务未配置密钥，按服务要求可手动填写' : '未填写：在设置中填写 API Key');
  }
  const [asr, llm] = await Promise.all([
    !testAsr ? Promise.resolve({ ok: false, unknown: true, reason: '后端未测试，请使用测试转写按钮验证' }) : testAsr().then(() => ({ ok: true })).catch(() => ({ ok: false, reason: '静音转写/认证/模型测试失败：检查地址、密钥、模型与后端日志' })),
    testLlm().then(() => ({ ok: true })).catch(() => ({ ok: false, reason: '连接/认证/模型测试失败：检查地址、密钥、模型和服务日志' })),
  ]);
  add('ASR 后端', asr.ok ? 'ok' : asr.unknown ? 'unknown' : 'error', asr.ok ? tiny ? 'tinyasr 模型已真实加载；识别质量与设备性能未测' : settings.asrProvider === 'realtime' ? '实时接口握手与认证成功；真实转写请监听验证' : '接口静音转写测试成功；真实语音质量请试音后监听验证' : asr.reason);
  add('LLM 服务', llm.ok ? 'ok' : 'error', llm.ok ? '真实连接与生成测试成功' : llm.reason);
  if (tiny) {
    for (const model of modelState?.models || []) add(`tinyasr ${model.id}`, model.status === 'installed' ? 'ok' : model.optional ? 'unknown' : 'error', `v${model.version} · ${model.status} · ${(model.bytes / 1048576).toFixed(1)} MiB · ${model.error || '存在并校验完整；加载见 ASR 后端'}`);
    for (const [who, d] of Object.entries(tinyDiagnostics)) add(`tinyasr ${who} 指标`, 'unknown', `加载 ${d.loadMs ?? '未知'} ms · WASM ${d.wasmMemoryBytes ?? '未知'} B · Worker heap ${d.workerHeapBytes ?? '未知'} B · 首字 ${d.firstDeltaMs ?? '未知'} ms · 最终 ${d.finalLatencyMs ?? '未知'} ms；真实质量未测`);
  }
  add('流式端口/实例', localState.healthy ? 'ok' : 'unknown', `${localState.source} · ${localState.port || '未配置端口'} · ${localState.reason || '未配置流式服务；可使用批量转写'}`);
  return rows;
}
module.exports = { diagnose };
