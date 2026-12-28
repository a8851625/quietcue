'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { encodeWav } = require('../src/lib/wav');
const { wavDurationMs, normalizeText, editDistance, cer, percentile, summarize } = require('../src/lib/bench');

test('WAV 时长：从 RIFF/fmt/data 计算 500ms', () => {
  const wav = Buffer.from(encodeWav(new Float32Array(8000), 16000));
  assert.equal(wavDurationMs(wav), 500);
  assert.equal(wavDurationMs(Buffer.from('not wav')), 0);
});

test('CER：中英文、标点和空白归一化后计算编辑距离', () => {
  assert.equal(normalizeText('你好，世界！ Hello 123'), '你好世界hello123');
  assert.equal(editDistance('abc', 'abc'), 0);
  assert.equal(editDistance('abc', 'abd'), 1);
  assert.equal(cer('我想问，我在滨海新区有房。', '我想问我在滨海新区有房'), 0);
  assert.ok(cer('我想问', '我想问我在滨海新区有房') > 0.5);
});

test('分位数与汇总', () => {
  assert.equal(percentile([10, 20, 30, 40], 0.5), 20);
  assert.equal(percentile([10, 20, 30, 40], 0.95), 40);
  const s = summarize([100, 300, 200]);
  assert.equal(s.avg, 200);
  assert.equal(s.min, 100);
  assert.equal(s.max, 300);
  assert.equal(s.p50, 200);
});
