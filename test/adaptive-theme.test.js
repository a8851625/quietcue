'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const { COLOR_VARS, derivePalette, extractDominantColor, contrastRatio, hexToRgb } = require('../src/lib/adaptive-theme');

function bgra(r, g, b, a = 255) {
  return [b, g, r, a];
}

function solid(width, height, color) {
  const buf = Buffer.alloc(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const px = bgra(color.r, color.g, color.b, color.a == null ? 255 : color.a);
    buf[i * 4] = px[0];
    buf[i * 4 + 1] = px[1];
    buf[i * 4 + 2] = px[2];
    buf[i * 4 + 3] = px[3];
  }
  return buf;
}

test('extractDominantColor：取占比最高的颜色，忽略透明像素', () => {
  const red = { r: 255, g: 0, b: 0 };
  assert.equal(extractDominantColor(solid(4, 4, red), 4, 4), '#ff0000');
  // RGBA 顺序
  const rgba = Buffer.alloc(4);
  rgba.set([10, 20, 30, 255]);
  assert.equal(extractDominantColor(rgba, 1, 1, { bgra: false }), '#0a141e');
  // 全透明 / 空数据
  assert.equal(extractDominantColor(solid(2, 2, { r: 255, g: 0, b: 0, a: 0 }), 2, 2), null);
  assert.equal(extractDominantColor(null, 2, 2), null);
  assert.equal(extractDominantColor(Buffer.alloc(4), 0, 2), null);
});

test('extractDominantColor：排除本窗口区域后取周围主色', () => {
  const w = 8;
  const h = 4;
  const buf = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const c = x < 4 ? bgra(0, 255, 0) : bgra(0, 0, 255); // 左半绿、右半蓝
      buf.set(c, i);
    }
  }
  // 不排除时两半一样多，先出现（绿）的胜出
  assert.equal(extractDominantColor(buf, w, h), '#00ff00');
  // 把绿色区域排除，只剩蓝
  assert.equal(extractDominantColor(buf, w, h, { exclude: { x: 0, y: 0, w: 4, h } }), '#0000ff');
  // 全部排除
  assert.equal(extractDominantColor(buf, w, h, { exclude: { x: 0, y: 0, w, h } }), null);
});

test('extractDominantColor：主色占比胜过零散颜色', () => {
  const w = 6;
  const h = 1;
  const buf = Buffer.alloc(w * h * 4);
  const colors = [[255, 0, 0], [255, 0, 0], [255, 0, 0], [255, 0, 0], [0, 255, 0], [0, 0, 255]];
  colors.forEach((c, x) => buf.set(bgra(c[0], c[1], c[2]), x * 4));
  assert.equal(extractDominantColor(buf, w, h), '#ff0000');
});

test('derivePalette：所有颜色变量齐全，非法色值回退深色', () => {
  const p = derivePalette('#ffffff');
  for (const k of COLOR_VARS) assert.ok(typeof p.vars[k] === 'string' && p.vars[k].length > 0, `missing ${k}`);
  assert.equal(p.isLight, true);
  const bad = derivePalette('not-a-color');
  assert.equal(bad.isLight, false);
  assert.equal(bad.base, '#15171c');
  for (const k of COLOR_VARS) assert.ok(bad.vars[k], `missing ${k} for fallback`);
  // 同样亮度下不同色相应产生不同背景
  assert.notEqual(derivePalette('#ff0000').vars['--bg'], derivePalette('#0000ff').vars['--bg']);
});

test('derivePalette：各种屏幕主色都保证文字对比度', () => {
  const bases = [
    '#ffffff', '#f5f6f8', '#000000', '#15171c', '#808080', '#777777',
    '#ff0000', '#00ff00', '#0000ff', '#ffff00', '#00ffff', '#ff00ff',
    '#1a3a6b', '#ffe600', '#d0e8ff', '#2e7d32', '#f2b35b', '#6f7684',
    '#e8e8e8', '#333333', '#ff8800', '#0066cc', '#cc3366',
  ];
  for (const base of bases) {
    const { vars, isLight } = derivePalette(base);
    const c = (a, b) => contrastRatio(hexToRgb(a), hexToRgb(b));
    const bg = vars['--bg'];
    const bg2 = vars['--bg-2'];
    const msg = `${base} (${isLight ? 'light' : 'dark'})`;
    assert.ok(c(vars['--text'], bg) >= 7, `${msg} --text on --bg ${c(vars['--text'], bg)}`);
    assert.ok(c(vars['--text'], bg2) >= 7, `${msg} --text on --bg-2`);
    assert.ok(c(vars['--strong'], bg) >= 7, `${msg} --strong`);
    assert.ok(c(vars['--text-2'], bg) >= 4.5, `${msg} --text-2 ${c(vars['--text-2'], bg)}`);
    assert.ok(c(vars['--text-3'], bg) >= 4.5, `${msg} --text-3 ${c(vars['--text-3'], bg)}`);
    assert.ok(c(vars['--accent'], bg) >= 4.5, `${msg} --accent ${c(vars['--accent'], bg)}`);
    assert.ok(c(vars['--them'], bg) >= 4.5, `${msg} --them ${c(vars['--them'], bg)}`);
    assert.ok(c(vars['--me'], bg) >= 4.5, `${msg} --me ${c(vars['--me'], bg)}`);
    assert.ok(c(vars['--danger'], bg) >= 4.5, `${msg} --danger ${c(vars['--danger'], bg)}`);
    assert.ok(c(vars['--read'], bg) >= 3, `${msg} --read ${c(vars['--read'], bg)}`);
    assert.ok(c(vars['--retry-hover'], bg) >= 4.5, `${msg} --retry-hover ${c(vars['--retry-hover'], bg)}`);
    assert.ok(c(vars['--on-accent'], vars['--accent-2']) >= 4.5, `${msg} --on-accent on --accent-2 ${c(vars['--on-accent'], vars['--accent-2'])}`);
    assert.ok(c(vars['--on-accent'], vars['--accent-hover']) >= 4.5, `${msg} --on-accent on --accent-hover`);
    assert.ok(c(vars['--danger-on'], vars['--danger-bg']) >= 4.5, `${msg} --danger-on`);
    assert.ok(c(vars['--status-text'], vars['--status-bg']) >= 4.5, `${msg} --status-text`);
  }
});

test('extractDominantColor：region 限制在指定区域采样', () => {
  const w = 8;
  const h = 4;
  const buf = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      buf.set(x < 4 ? bgra(0, 255, 0) : bgra(0, 0, 255), (y * w + x) * 4);
    }
  }
  assert.equal(extractDominantColor(buf, w, h, { region: { x: 4, y: 0, w: 4, h } }), '#0000ff');
  assert.equal(extractDominantColor(buf, w, h, { region: { x: 0, y: 0, w: 4, h } }), '#00ff00');
  assert.equal(extractDominantColor(buf, w, h, { region: { x: 20, y: 20, w: 4, h: 4 } }), null);
});

test('derivePalette：彩色屏幕背景明显带上屏幕色相', () => {
  const blue = hexToRgb(derivePalette('#1e3a5f').vars['--bg']);
  assert.ok(blue.b - blue.r >= 25, `blue bg ${JSON.stringify(blue)}`);
  const green = hexToRgb(derivePalette('#2e7d32').vars['--bg']);
  assert.ok(green.g - green.r >= 20, `green bg ${JSON.stringify(green)}`);
  const lightBlue = hexToRgb(derivePalette('#d0e8ff').vars['--bg']);
  assert.ok(lightBlue.b - lightBlue.r >= 20, `light blue bg ${JSON.stringify(lightBlue)}`);
  const white = hexToRgb(derivePalette('#ffffff').vars['--bg']);
  assert.ok(white.r > 225 && white.g > 225 && white.b > 225, `white bg ${JSON.stringify(white)}`);
});
