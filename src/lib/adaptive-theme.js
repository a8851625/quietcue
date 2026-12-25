// 跟随屏幕的自适应皮肤：从屏幕采样到的主色推导一套对比度安全的界面配色。
// 渲染进程（<script> 全局 QCAdaptiveTheme）和主进程 / Node 测试（require）共用。
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.QCAdaptiveTheme = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // 需要由自适应皮肤覆盖的颜色变量（与 style.css 的 :root 对应）
  const COLOR_VARS = [
    '--bg', '--bg-2', '--bg-3', '--line', '--text', '--text-2', '--text-3',
    '--accent', '--accent-2', '--them', '--me', '--danger', '--strong', '--on-accent',
    '--hover-line', '--danger-bg', '--danger-line', '--danger-on',
    '--status-bg', '--status-line', '--status-text',
    '--guide-bg', '--guide-line', '--badge-bg', '--danger-soft',
    '--accent-soft', '--accent-soft-hover', '--them-soft', '--drop-bg',
    '--read', '--scroll-thumb', '--live-dot', '--live-ring', '--live-ring-soft',
    '--accent-hover', '--retry-hover',
  ];

  const WHITE = { r: 255, g: 255, b: 255 };
  const INK = { r: 17, g: 19, b: 26 };
  const DEFAULT_BASE = { r: 21, g: 23, b: 28 };

  function clamp(n, lo, hi) {
    return Math.min(hi, Math.max(lo, n));
  }

  function hexToRgb(hex) {
    const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(hex == null ? '' : hex).trim());
    if (!m) return null;
    let h = m[1];
    if (h.length === 3) h = h.replace(/./g, '$&$&');
    return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16) };
  }

  function rgbToHex(c) {
    const p = (n) => clamp(Math.round(n), 0, 255).toString(16).padStart(2, '0');
    return `#${p(c.r)}${p(c.g)}${p(c.b)}`;
  }

  function rgbToHsl(c) {
    const r = c.r / 255, g = c.g / 255, b = c.b / 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    const l = (max + min) / 2;
    let h = 0, s = 0;
    if (max !== min) {
      const d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h *= 60;
    }
    return { h, s, l };
  }

  function hslToRgb(h, s, l) {
    h = ((h % 360) + 360) % 360;
    s = clamp(s, 0, 1);
    l = clamp(l, 0, 1);
    const c = (1 - Math.abs(2 * l - 1)) * s;
    const x = c * (1 - Math.abs((h / 60) % 2 - 1));
    const m = l - c / 2;
    let r = 0, g = 0, b = 0;
    if (h < 60) [r, g, b] = [c, x, 0];
    else if (h < 120) [r, g, b] = [x, c, 0];
    else if (h < 180) [r, g, b] = [0, c, x];
    else if (h < 240) [r, g, b] = [0, x, c];
    else if (h < 300) [r, g, b] = [x, 0, c];
    else [r, g, b] = [c, 0, x];
    return { r: (r + m) * 255, g: (g + m) * 255, b: (b + m) * 255 };
  }

  function channel(c) {
    c /= 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  }

  function luminance(c) {
    return 0.2126 * channel(c.r) + 0.7152 * channel(c.g) + 0.0722 * channel(c.b);
  }

  function contrast(a, b) {
    const la = luminance(a), lb = luminance(b);
    const hi = Math.max(la, lb), lo = Math.min(la, lb);
    return (hi + 0.05) / (lo + 0.05);
  }

  function mix(a, b, t) {
    return { r: a.r + (b.r - a.r) * t, g: a.g + (b.g - a.g) * t, b: a.b + (b.b - a.b) * t };
  }

  function rgba(c, a) {
    return `rgba(${Math.round(c.r)}, ${Math.round(c.g)}, ${Math.round(c.b)}, ${a})`;
  }

  // 从 startL 出发，朝更暗或更亮的方向调整亮度，直到对 bg 的对比度达标
  function ensureContrast(h, s, startL, bg, minRatio, darker) {
    let l = clamp(startL, 0, 1);
    let c = hslToRgb(h, s, l);
    for (let i = 0; i < 100 && contrast(c, bg) < minRatio; i++) {
      l = clamp(l + (darker ? -0.01 : 0.01), 0, 1);
      c = hslToRgb(h, s, l);
      if (l === 0 || l === 1) break;
    }
    return c;
  }

  // 让颜色在 bg 上达到 minRatio 的对比度：亮背景往暗调，暗背景往亮调
  // 多留 0.05 余量，避免取整成 16 进制后刚好掉到线下
  function readable(h, s, startL, bg, minRatio) {
    const target = minRatio + 0.05;
    const darker = luminance(bg) > 0.5;
    const first = ensureContrast(h, s, startL, bg, target, darker);
    if (contrast(first, bg) >= target) return first;
    return ensureContrast(h, s, startL, bg, target, !darker);
  }

  // 按钮底色和上面的文字：自动在白色 / 深色文字中挑对比度高的，不够就调按钮明暗
  function buttonPair(h, s, isLight) {
    let l = isLight ? 0.46 : 0.5;
    let bg = hslToRgb(h, s, l);
    let on = WHITE;
    for (let i = 0; i < 80; i++) {
      const w = contrast(WHITE, bg);
      const d = contrast(INK, bg);
      if (Math.max(w, d) >= 4.6) {
        on = w >= d ? WHITE : INK;
        break;
      }
      l = clamp(l - 0.01, 0.08, 0.92);
      bg = hslToRgb(h, s, l);
    }
    return { bg, on, l };
  }

  function hoverPair(h, s, l, on, isLight) {
    const tryL = isLight ? l - 0.06 : l + 0.06;
    let c = hslToRgb(h, s, tryL);
    if (contrast(on, c) >= 4.6) return c;
    c = hslToRgb(h, s, l - (tryL - l));
    if (contrast(on, c) >= 4.6) return c;
    return hslToRgb(h, s, l);
  }

  // 由屏幕主色推导整套界面颜色变量
  function derivePalette(baseHex) {
    const base = hexToRgb(baseHex) || DEFAULT_BASE;
    const hsl = rgbToHsl(base);
    const isLight = luminance(base) >= 0.2;
    const h = hsl.h;
    const tint = hsl.s;

    // 背景明显带上屏幕主色的色相，而不是只给默认深/浅色加一点点灰
    const bgS = tint >= 0.12 ? clamp(tint * 0.9, 0.26, 0.58) : tint * 0.45;
    let bgL = isLight ? clamp(hsl.l, 0.78, 0.95) : clamp(hsl.l, 0.12, 0.3);
    let bg = hslToRgb(h, bgS, bgL);
    let bg3;
    let bg3L;
    if (isLight) {
      // 亮色底：保证足够亮给深色文字，同时保留明显色相
      while (luminance(bg) < 0.45 && bgL < 0.99) bg = hslToRgb(h, bgS, (bgL += 0.01));
      while (luminance(bg) > 0.88 && bgL > 0.55) bg = hslToRgb(h, bgS, (bgL -= 0.01));
      bg3L = bgL - 0.05;
      bg3 = hslToRgb(h, bgS, bg3L);
      // 最深的那层也要能承载深色正文
      while (luminance(bg3) < 0.42 && bg3L < bgL) bg3 = hslToRgb(h, bgS, (bg3L += 0.005));
    } else {
      // 暗色底：压住亮度给浅色正文留足对比度，但不再压成接近黑灰
      while (luminance(bg) > 0.035 && bgL > 0.02) bg = hslToRgb(h, bgS, (bgL -= 0.005));
      while (luminance(bg) < 0.015 && bgL < 0.4) bg = hslToRgb(h, bgS, (bgL += 0.005));
      bg3L = bgL + 0.07;
      bg3 = hslToRgb(h, bgS, bg3L);
      // 最亮的那层也要能承载浅色正文
      while (luminance(bg3) > 0.05 && bg3L > bgL) bg3 = hslToRgb(h, bgS, (bg3L -= 0.005));
    }
    const bg2L = isLight ? Math.min(0.99, bgL + 0.03) : Math.min(bg3L, bgL + 0.035);
    const bg2 = hslToRgb(h, bgS * (isLight ? 0.7 : 0.9), bg2L);
    // 文字和强调色统一按最难达到对比度的那一层来算
    const ref = bg3;
    const line = hslToRgb(h, bgS, isLight ? clamp(bgL - 0.18, 0, 1) : clamp(bg3L + 0.09, 0, 0.45));
    const hoverLine = hslToRgb(h, bgS, isLight ? clamp(bgL - 0.3, 0, 1) : clamp(bg3L + 0.2, 0, 0.6));

    const textS = Math.min(tint, 0.25);
    const text = readable(h, textS, isLight ? 0.14 : 0.92, ref, 7);
    const strong = readable(h, textS, isLight ? 0.08 : 0.97, ref, 10);
    const text2 = readable(h, Math.min(tint, 0.2), isLight ? 0.32 : 0.72, ref, 5.5);
    const text3 = readable(h, Math.min(tint, 0.18), isLight ? 0.43 : 0.62, ref, 4.5);
    const read = readable(h, Math.min(tint, 0.18), isLight ? 0.55 : 0.5, ref, 3.2);

    // 彩色屏幕时主色跟随屏幕色相；灰白 / 黑色屏幕用默认蓝
    const accentH = tint >= 0.2 ? h : 222;
    const accentS = clamp(tint >= 0.2 ? Math.max(tint, 0.55) : 0.72, 0.5, 0.85);
    const accent = readable(accentH, accentS, isLight ? 0.48 : 0.72, ref, 4.5);
    const btn = buttonPair(accentH, accentS, isLight);
    const accent2 = btn.bg;
    const onAccent = btn.on;
    const accentHover = hoverPair(accentH, accentS, btn.l, onAccent, isLight);

    const them = readable(35, 0.8, isLight ? 0.42 : 0.74, ref, 4.5);
    const me = readable(150, 0.6, isLight ? 0.36 : 0.68, ref, 4.5);
    const danger = readable(0, 0.7, isLight ? 0.45 : 0.68, ref, 4.5);
    const retryHover = readable(0, 0.75, isLight ? 0.36 : 0.78, ref, 4.5);

    const dangerBg = mix(bg, danger, isLight ? 0.12 : 0.16);
    const dangerLine = mix(bg, danger, isLight ? 0.38 : 0.42);
    const dangerOn = readable(0, 0.75, isLight ? 0.42 : 0.82, dangerBg, 4.5);
    const dropBg = mix(bg, accent, isLight ? 0.12 : 0.16);
    const scrollThumb = mix(bg3, text3, isLight ? 0.35 : 0.4);

    const vars = {
      '--bg': rgbToHex(bg),
      '--bg-2': rgbToHex(bg2),
      '--bg-3': rgbToHex(bg3),
      '--line': rgbToHex(line),
      '--text': rgbToHex(text),
      '--text-2': rgbToHex(text2),
      '--text-3': rgbToHex(text3),
      '--accent': rgbToHex(accent),
      '--accent-2': rgbToHex(accent2),
      '--them': rgbToHex(them),
      '--me': rgbToHex(me),
      '--danger': rgbToHex(danger),
      '--strong': rgbToHex(strong),
      '--on-accent': rgbToHex(onAccent),
      '--hover-line': rgbToHex(hoverLine),
      '--danger-bg': rgbToHex(dangerBg),
      '--danger-line': rgbToHex(dangerLine),
      '--danger-on': rgbToHex(dangerOn),
      '--status-bg': rgbToHex(dangerBg),
      '--status-line': rgbToHex(dangerLine),
      '--status-text': rgbToHex(dangerOn),
      '--guide-bg': rgba(accent, isLight ? 0.06 : 0.07),
      '--guide-line': rgba(accent, isLight ? 0.22 : 0.25),
      '--badge-bg': rgba(accent, isLight ? 0.12 : 0.15),
      '--danger-soft': rgba(danger, isLight ? 0.12 : 0.15),
      '--accent-soft': rgba(accent, isLight ? 0.09 : 0.12),
      '--accent-soft-hover': rgba(accent, isLight ? 0.16 : 0.2),
      '--them-soft': rgba(them, isLight ? 0.4 : 0.45),
      '--drop-bg': rgbToHex(dropBg),
      '--read': rgbToHex(read),
      '--scroll-thumb': rgbToHex(scrollThumb),
      '--live-dot': rgbToHex(danger),
      '--live-ring': rgba(danger, 0.18),
      '--live-ring-soft': rgba(danger, 0.05),
      '--accent-hover': rgbToHex(accentHover),
      '--retry-hover': rgbToHex(retryHover),
    };

    return { base: rgbToHex(base), isLight, vars };
  }

  // 从缩略图原始像素里取出现次数最多的颜色（按 4bit/通道分桶后取桶内平均），
  // exclude 是缩略图坐标下要排除的矩形（本窗口自己的位置）。
  function extractDominantColor(buffer, width, height, opts) {
    const o = opts || {};
    if (!buffer || !(width > 0) || !(height > 0)) return null;
    const stride = o.stride || width * 4;
    if (buffer.length < stride * height) return null;
    const bgra = o.bgra !== false;
    const ex = o.exclude || null;
    const ex0 = ex ? clamp(Math.floor(ex.x), 0, width) : 0;
    const ey0 = ex ? clamp(Math.floor(ex.y), 0, height) : 0;
    const ex1 = ex ? clamp(Math.ceil(ex.x + ex.w), 0, width) : 0;
    const ey1 = ex ? clamp(Math.ceil(ex.y + ex.h), 0, height) : 0;
    const rg = o.region || null;
    const rx0 = rg ? clamp(Math.floor(rg.x), 0, width) : 0;
    const ry0 = rg ? clamp(Math.floor(rg.y), 0, height) : 0;
    const rx1 = rg ? clamp(Math.ceil(rg.x + rg.w), 0, width) : width;
    const ry1 = rg ? clamp(Math.ceil(rg.y + rg.h), 0, height) : height;
    if (rx1 <= rx0 || ry1 <= ry0) return null;
    // 大图抽稀采样，控制耗时
    const step = Math.max(1, Math.floor(Math.sqrt((width * height) / 4096)));
    const buckets = new Map();
    let total = 0;
    for (let y = ry0; y < ry1; y += step) {
      const inY = y >= ey0 && y < ey1;
      const row = y * stride;
      for (let x = rx0; x < rx1; x += step) {
        if (inY && x >= ex0 && x < ex1) continue;
        const i = row + x * 4;
        const a = buffer[i + 3];
        if (a < 16) continue;
        const r = buffer[i + (bgra ? 2 : 0)];
        const g = buffer[i + 1];
        const b = buffer[i + (bgra ? 0 : 2)];
        const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
        let bkt = buckets.get(key);
        if (!bkt) {
          bkt = { count: 0, r: 0, g: 0, b: 0 };
          buckets.set(key, bkt);
        }
        bkt.count++;
        bkt.r += r;
        bkt.g += g;
        bkt.b += b;
        total++;
      }
    }
    if (!total) return null;
    let best = null;
    for (const bkt of buckets.values()) {
      if (!best || bkt.count > best.count) best = bkt;
    }
    return rgbToHex({ r: best.r / best.count, g: best.g / best.count, b: best.b / best.count });
  }

  return { COLOR_VARS, derivePalette, extractDominantColor, contrastRatio: contrast, hexToRgb, rgbToHex };
});
