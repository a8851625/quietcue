'use strict';
// Optional real-model supplement: silence/contexts/two sessions, never speech-quality evidence.
const { createModelManager, requiredModels } = require('../src/lib/tinyasr-models');
const { openTinyAsrStream } = require('../src/lib/tinyasr-stream');
async function main() {
  const root = process.argv[2]; if (!root) throw new Error('Usage: node scripts/tinyasr-smoke.js MODEL_CACHE [--download]');
  const manager = createModelManager({ root });
  if (process.argv.includes('--download')) for (const id of requiredModels()) await manager.install(id);
  const results = await Promise.all(['auto', 'zh-Hant'].map(async language => {
    let resolveReady, rejectReady, stats = {};
    const ready = new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject; }); ready.catch(() => {});
    const stream = await openTinyAsrStream({ manager, language, context: 'QuietCue 张明 项目术语', onStart: resolveReady,
      onMetrics: ev => { stats = { ...stats, ...ev }; }, onError: message => rejectReady(new Error(message)) });
    try { await ready; stream.push(new Float32Array(16000)); stream.configure({ context: 'QuietCue 背景更新', ...(language === 'auto' ? { language: 'zh-Hant' } : {}) }); await stream.finish(); return { language, stats }; }
    finally { stream.close(); }
  }));
  console.log(JSON.stringify({ result: 'PASS', scope: 'real models, silence, two Workers, context and release only', recognitionQuality: 'UNMEASURED', results }, null, 2));
}
main().catch(err => { console.error(err); process.exitCode = 1; });
