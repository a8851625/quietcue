'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildMessages, estimateMessages, formatTranscript } = require('../src/lib/prompt');
test('budget: oversized background/history/transcript, current question stays intact, metrics match output', () => {
  const question = '你能解释 API 的设计吗？'; let metrics;
  const messages = buildMessages({ budgetTokens: 4096, transcript: [{ who: 'them', text: '旧'.repeat(50000), ts: 1 }, { who: 'them', text: question, ts: 2 }], context: '资料'.repeat(50000), history: ['history'.repeat(50000)], onBudget: m => metrics = m });
  assert.ok(messages[1].content.includes(question)); assert.ok(estimateMessages(messages) + 1200 <= 4096);
  assert.equal(metrics.estimatedInputTokens, estimateMessages(messages)); assert.ok(metrics.truncated); assert.ok(metrics.droppedChars.context > 0); assert.ok(metrics.droppedChars.history > 0);
  assert.ok(formatTranscript([{ who: 'me', text: '大'.repeat(10000) }], 6000).length <= 6000);
});
test('budget: image, manual question, long custom instructions, reply reserve and clear mandatory overflow', () => {
  let metrics;
  const messages = buildMessages({ budgetTokens: 4096, replyTokens: 1200, image: 'data:image/jpeg;base64,AA', extra: '图中的 English 和中文什么意思？', customPrompt: '要求'.repeat(50000), onBudget: m => metrics = m });
  assert.equal(messages[1].content[1].type, 'image_url'); assert.ok(messages[1].content[0].text.includes('图中的 English')); assert.ok(metrics.droppedChars.customPrompt > 0);
  assert.ok(estimateMessages(messages) + 1200 <= 4096);
  assert.throws(() => buildMessages({ budgetTokens: 4096, extra: '问题'.repeat(5000) }), { code: 'CONTEXT_BUDGET_EXCEEDED' });
  assert.throws(() => buildMessages({ budgetTokens: 4096, replyTokens: 4000, extra: 'x' }), /必要指令/);
});
test('budget: compatible default 30k/6k caps and old answer only for revision', () => {
  let metrics;
  const m = buildMessages({ context: '背'.repeat(40000), transcript: [{ who: 'me', text: '转'.repeat(9000) }], onBudget: x => metrics = x });
  assert.equal(metrics.droppedChars.context, 10000); assert.ok(metrics.droppedChars.transcript >= 3000); assert.ok(m[1].content.includes('背'.repeat(30000)));
  const revision = buildMessages({ action: 'evidence', extra: '原问题', previousAnswer: '旧回答' });
  assert.match(revision[1].content, /旧回答（仅供改写，不是证据/);
  assert.ok(!buildMessages({ extra: '新问题', previousAnswer: '旧回答' })[1].content.includes('旧回答'));
});
test('budget: configured caps exceed legacy caps, newest dialogue survives, placeholder stays literal', () => {
  let metrics;
  const m = buildMessages({ budgetTokens: 128000, contextMaxChars: 50000, transcriptMaxChars: 10000,
    context: '（暂无转写内容）' + '背景'.repeat(20000), transcript: [{ who: 'me', text: '转'.repeat(8000) }], onBudget: x => metrics = x });
  assert.ok(m[1].content.includes('背景'.repeat(20000))); assert.ok(m[1].content.includes('转'.repeat(8000)));
  assert.ok(m[1].content.includes('（暂无转写内容）')); assert.equal(metrics.truncated, false);
  assert.ok(!buildMessages({ history: [{ text: '' }, {}] })[1].content.includes('[object Object]'));
  const limited = buildMessages({ budgetTokens: 4096, extra: '现在的问题', transcript: [{ who: 'me', text: '旧'.repeat(5000), ts: 1 }, { who: 'me', text: '最近的重要线索', ts: 2 }] });
  assert.ok(limited[1].content.includes('最近的重要线索')); assert.ok(limited[1].content.includes('现在的问题'));
});
