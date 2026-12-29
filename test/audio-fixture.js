'use strict';
const fs = require('fs');
function writeSynthWav(file, seconds = 3.2, sampleRate = 48000) {
  const samples = Math.floor(sampleRate * seconds);
  const data = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i += 1) {
    const t = i / sampleRate;
    let amp = 0;
    // 1.2s 静音 + 1.2s 带音节起伏的测试音 + 尾部静音，足以触发 VAD 断句。
    if (t >= 1.2 && t < 2.4) {
      const local = t - 1.2;
      const cycle = local % 0.22;
      if (cycle < 0.18) {
        const env = Math.sin((Math.PI * cycle) / 0.18);
        amp = 0.35 * env * (
          0.6 * Math.sin(2 * Math.PI * 180 * t) +
          0.3 * Math.sin(2 * Math.PI * 360 * t) +
          0.1 * Math.sin(2 * Math.PI * 540 * t)
        );
      }
    }
    data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, amp)) * 32767), i * 2);
  }
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  fs.writeFileSync(file, Buffer.concat([header, data]));
}

module.exports = { writeSynthWav };
