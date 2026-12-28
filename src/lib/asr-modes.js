// 转写模式：影响临时文字刷新频率和上下文长度。渲染层与主进程共用。
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.QCAsrModes = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const MODES = {
    low: {
      label: '低延迟',
      partialIntervalMs: 450,
      partialTailMs: 6000,
      partialMinMs: 350,
      partialTimeoutMs: 5000,
      streamPartialMs: 500,
      streamMaxTailMs: 8000,
    },
    balanced: {
      label: '均衡',
      partialIntervalMs: 700,
      partialTailMs: 12000,
      partialMinMs: 450,
      partialTimeoutMs: 8000,
      streamPartialMs: 800,
      streamMaxTailMs: 12000,
    },
    accurate: {
      label: '高准确',
      partialIntervalMs: 1000,
      partialTailMs: 16000,
      partialMinMs: 600,
      partialTimeoutMs: 12000,
      streamPartialMs: 1200,
      streamMaxTailMs: 18000,
    },
  };

  const ORDER = ['low', 'balanced', 'accurate'];

  function normalizeMode(value) {
    return ORDER.includes(value) ? value : 'balanced';
  }

  function getMode(value) {
    const name = normalizeMode(value);
    return { name, ...MODES[name] };
  }

  return { MODES, ORDER, normalizeMode, getMode };
});
