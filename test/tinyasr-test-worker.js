'use strict';
// Deterministic protocol host. Contains no recognizer and makes no quality claim.
const { parentPort, workerData } = require('node:worker_threads');
const word = (text, start = 0, end = .2) => ({ text, start, end, join: true });
let count = 0, context = workerData.context, language = workerData.language;
if (!workerData.models?.zh && !workerData.models?.en) { parentPort.postMessage({ type: 'error', message: '测试模型缺失/损坏' }); parentPort.close(); }
else {
  parentPort.postMessage({ type: 'ready', runtimeVersion: 10, loadMs: 1, wasmMemoryBytes: 1048576, workerHeapBytes: 100000, contextSeen: context });
  parentPort.on('message', msg => {
    const events = [], result = { type: 'result', seq: msg.seq, events, language, wasmMemoryBytes: 1048576, workerHeapBytes: 100000, cpu: { user: 1000, system: 200 } };
    if (msg.type === 'audio') { count++; if (count === 1) events.push({ type: 'partial', open: [word('你们团队')], tail: [] }); }
    if (msg.type === 'options') {
      context = msg.options.context || context;
      if (msg.options.language && msg.options.language !== language) { language = msg.options.language; result.reset = true; result.language = language; events.push({ type: 'commit', words: [word('切换语言')] }, { type: 'partial', open: [word('临时文字', .2, .4)], tail: [] }); }
      result.contextSeen = context;
    }
    if (msg.type === 'finish') {
      events.push({ type: 'commit', words: [word('你们团队有多少人？', 0, .7)] }, { type: 'replace', words: [word('你们团队有几个人？', 0, .7)] }, { type: 'eou', at: .7, p: .95 }); result.done = true;
    }
    parentPort.postMessage(result); if (msg.type === 'finish') parentPort.close();
  });
}
