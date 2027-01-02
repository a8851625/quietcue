'use strict';
const { parentPort, workerData } = require('node:worker_threads');
const { instantiate, createRuntime } = require('./tinyasr-runtime');
let runtime;
try {
  if (workerData.smoke) {
    const x = instantiate(); parentPort.postMessage({ type: 'ready', runtimeVersion: x.tinyasr_version(), wasmMemoryBytes: x.memory.buffer.byteLength }); parentPort.close();
  } else {
    const start = performance.now(); runtime = createRuntime(workerData);
    parentPort.postMessage({ type: 'ready', ...runtime.stats(), loadMs: performance.now() - start });
    parentPort.on('message', msg => {
      try {
        const result = msg.type === 'audio' ? runtime.push(msg.pcm) : msg.type === 'options' ? runtime.setOptions(msg.options) : msg.type === 'finish' ? runtime.finish() : { events: [] };
        parentPort.postMessage({ type: 'result', seq: msg.seq, ...result, ...runtime.stats(), done: msg.type === 'finish' });
        if (msg.type === 'finish') { runtime.close(); parentPort.close(); }
      } catch (err) { runtime.close(); parentPort.postMessage({ type: 'error', message: err.message }); parentPort.close(); }
    });
  }
} catch (err) { runtime?.close(); parentPort.postMessage({ type: 'error', message: err.message }); parentPort.close(); }
