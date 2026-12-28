'use strict';
// 转写链路的轻量指标：请求数、失败/取消/降级次数、延迟分位数。

function createAsrMetrics() {
  const counters = {
    requests: 0,
    ok: 0,
    errors: 0,
    cancelled: 0,
    partialEvents: 0,
    finalEvents: 0,
    fallbacks: 0,
    wsConnects: 0,
    wsErrors: 0,
  };
  const durations = [];
  const MAX_SAMPLES = 200;

  function record(kind, ok, ms, extra = {}) {
    counters.requests++;
    if (ok) counters.ok++;
    else if (extra.cancelled) counters.cancelled++;
    else counters.errors++;
    if (Number.isFinite(ms) && ms >= 0) {
      durations.push(Math.round(ms));
      if (durations.length > MAX_SAMPLES) durations.shift();
    }
  }

  function bump(name, n = 1) {
    if (name in counters) counters[name] += n;
  }

  function percentile(sorted, p) {
    if (!sorted.length) return 0;
    const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1));
    return sorted[idx];
  }

  function snapshot() {
    const sorted = durations.slice().sort((a, b) => a - b);
    const sum = sorted.reduce((a, b) => a + b, 0);
    return {
      ...counters,
      samples: sorted.length,
      avgMs: sorted.length ? Math.round(sum / sorted.length) : 0,
      p50Ms: percentile(sorted, 0.5),
      p95Ms: percentile(sorted, 0.95),
      maxMs: sorted.length ? sorted[sorted.length - 1] : 0,
    };
  }

  function reset() {
    for (const k of Object.keys(counters)) counters[k] = 0;
    durations.length = 0;
  }

  return { record, bump, snapshot, reset };
}

module.exports = { createAsrMetrics };
