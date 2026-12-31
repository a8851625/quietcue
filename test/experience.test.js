'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { createDefaults } = require('../src/lib/default-settings');
const { normalizeSettings } = require('../src/lib/settings');
const { restoreBounds } = require('../src/lib/window-state');
const { followup } = require('../src/renderer/answer-actions');
const { renderMarkdownLite } = require('../src/renderer/ui-text');
const { buildMessages, buildSummaryMessages } = require('../src/lib/prompt');
const { contrastRatio, hexToRgb } = require('../src/lib/adaptive-theme');

test('视觉设置范围与旧设置兼容，显示器位置拒绝非法值', () => {
  const { DEFAULTS } = createDefaults('darwin');
  const s = normalizeSettings({ answerLineHeight: 9, answerMaxWidth: -5, hudMinimal: 'false', displayBounds: { 1: { x: NaN, y: 0, width: 440, height: 640 } }, deepseekKey: 'raw:old' }, DEFAULTS);
  assert.equal(s.answerLineHeight, 2); assert.equal(s.answerMaxWidth, 280); assert.equal(s.hudMinimal, false);
  assert.deepEqual(s.displayBounds, {}); assert.equal(s.onboarded, true);
  assert.equal(normalizeSettings({}, DEFAULTS).answerLineHeight, 1.55);
});
test('多屏恢复位置、拔屏回退、负坐标与工作区变小', () => {
  const displays = [{ id: 1, workArea: { x: 0, y: 0, width: 1200, height: 800 } }, { id: 2, workArea: { x: -1400, y: 0, width: 1400, height: 900 } }];
  const b = { x: -800, y: 50, width: 440, height: 640 };
  assert.deepEqual(restoreBounds({ displayBounds: { 2: b } }, displays, displays[1]), b);
  const fallback = restoreBounds({ bounds: b }, [displays[0]]);
  assert.equal(fallback.x, 0); assert.equal(fallback.y, 50);
  const fit = restoreBounds({ bounds: { x: 1100, y: 700, width: 1600, height: 1200 } }, [displays[0]]);
  assert.deepEqual(fit, { x: 0, y: 0, width: 1200, height: 800 });
});
test('固定主题文字与按钮所有实际背景/悬停状态达到 AA', () => {
  const css = fs.readFileSync('src/renderer/style.css', 'utf8');
  const blocks = [css.match(/:root \{([^}]+)\}/)[1], css.match(/:root\[data-theme="light"\] \{([^}]+)\}/)[1]];
  for (const [i, block] of blocks.entries()) {
    const colors = Object.fromEntries([...block.matchAll(/(--[\w-]+):\s*(#[\da-f]{6});/g)].map(m => [m[1], m[2]]));
    const ratio = (a, b) => contrastRatio(hexToRgb(colors[a]), hexToRgb(colors[b]));
    for (const text of ['--text', '--text-2', '--text-3', '--them', '--me', '--read', '--accent', '--danger']) {
      for (const bg of ['--bg', '--bg-2', '--bg-3']) assert.ok(ratio(text, bg) >= 4.5, `${i} ${text} on ${bg}: ${ratio(text, bg)}`);
    }
    for (const bg of ['--accent-2', '--accent-hover']) assert.ok(ratio('--on-accent', bg) >= 4.5, `${i} button ${bg}: ${ratio('--on-accent', bg)}`);
    console.log(`${i ? 'light' : 'dark'}: them=${ratio('--them', '--bg').toFixed(2)}, me=${ratio('--me', '--bg').toFixed(2)}, text-3/read=${ratio('--text-3', '--bg').toFixed(2)}, button=${ratio('--on-accent', '--accent-2').toFixed(2)}`);
  }
});
test('启动主题在异步设置前同步设置，不改变 CSP', () => {
  const code = fs.readFileSync('src/renderer/theme-start.js', 'utf8');
  const root = { dataset: {} };
  vm.runInNewContext(code, { document: { documentElement: root }, location: { search: '?theme=light' }, URLSearchParams });
  assert.equal(root.dataset.theme, 'light');
  const html = fs.readFileSync('src/renderer/index.html', 'utf8');
  assert.ok(html.indexOf('theme-start.js') < html.indexOf('style.css'));
  assert.ok(html.includes("script-src 'self'"));
});
test('改写只使用当前条问题/上下文，拒绝生成中与无问题，输入有界', () => {
  const original = { question: '旧问题', text: 'x'.repeat(9000), transcript: [{ who: 'them', text: '旧转写' }], status: 'done' };
  const p = followup(original, 'shorter');
  assert.equal(p.extra, '旧问题'); assert.equal(p.previousAnswer.length, 4000); assert.equal(p.sourceTranscript[0].text, '旧转写');
  assert.equal(followup({ ...original, status: 'streaming' }, 'retry'), null);
  assert.equal(followup({ ...original, question: '' }, 'retry'), null);
  assert.equal(original.text.length, 9000);
  const m = buildMessages({ transcript: p.sourceTranscript, extra: p.extra, action: 'evidence', previousAnswer: p.previousAnswer });
  assert.match(m[1].content, /没有依据就明确说没有/); assert.match(m[1].content, /不是证据/); assert.match(m[1].content, /旧问题/);
  assert.match(buildSummaryMessages({ lines: [] })[0].content, /## 风险/);
});
test('抽取的 Markdown 渲染保留核心回答且转义内容', () => {
  const html = renderMarkdownLite('**核心**\n- <script>\n## 依据');
  assert.match(html, /class="core"/); assert.match(html, /&lt;script&gt;/); assert.match(html, /<li>/);
});
