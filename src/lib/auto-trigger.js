(function (root, factory) {
  const text = typeof module === 'object' && module.exports ? require('./text') : root.QCText;
  const api = factory(text);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.QCAutoTrigger = api;
})(typeof self !== 'undefined' ? self : this, function (textApi) {
  'use strict';
  const { cleanTranscript, isNoise, isQuestion, similarity } = textApi;
  const normalizeTrigger = v => ['balanced', 'conservative'].includes(v) ? v : 'balanced';
  function evaluateTrigger(line = {}, { policy = 'balanced', scene = 'default', recent = [], now = Date.now(), maxAgeMs = 12000 } = {}) {
    const text = cleanTranscript(line.text);
    const reject = reason => ({ trigger: false, score: 0, reason });
    if (line.who !== 'them' || line.pending || line.provisional || line.unconfirmed || line.failed) return reject('source');
    if (line.resolvedAt && now - line.resolvedAt > maxAgeMs) return reject('stale');
    if (line.echo || isNoise(text)) return reject('noise/echo');
    if (!isQuestion(text)) return reject('statement');
    if (/(难道|岂不是|这还用问|谁不知道|谁不想|这不是.{0,12}吗)|\b(who (?:doesn't|wouldn't)|isn't it obvious|rhetorical)\b/i.test(text)) return reject('rhetorical');
    if (/((接下来|下面|有请).{0,18}(发言|分享|介绍)|大家.{0,6}(有没有|有何|有什么)|还有人.{0,8}吗)|\b(any questions|anyone else|next speaker|let's move on)\b/i.test(text)) return reject('host/group');
    if (/((?:请|让|问问|问一下|问下).{0,2}(?:他|她|小[\u4e00-\u9fff]|[\u4e00-\u9fff]{1,3}(?:老师|先生|女士|同学))|(?:小[\u4e00-\u9fff]|[\u4e00-\u9fff]{1,3}(?:老师|先生|女士|同学))[，,：:]|他问|她问)|\b(?:ask (?:him|her|them)|he asked|she asked)\b|^(?!(?:please|so|well|okay|ok|hey|hello|hi)\b)[a-z]+(?: [a-z]+)?[,：:]\s*(?:can|could|would|will|do|what|how|why|you)\b/i.test(text)) return reject('other addressee');
    if (/^(?!(?:请问|你好|那么|所以|好的|麻烦|谢谢|现在|首先|最后|另外))[\u4e00-\u9fff]{2,4}[，,：:]\s*(?:你|您|能|可以|请|怎么|如何)|^(?:hey|hi|hello)\s+[a-z]+(?: [a-z]+)?[,]\s*(?:can|could|would|will|do|what|how|why|you)\b/i.test(text)) return reject('named addressee');
    if (/^(我(?:先|来|要|会)|让我|我们先|i(?:'ll| will| am going to)|let me)/i.test(text)) return reject('self narration');
    const direct = /你|您|请问|\byou(?:r)?\b|^(?:tell me|explain|describe|介绍|说说|讲你)/i.test(text);
    if (scene === 'meeting' && !direct) return reject('ambiguous meeting addressee');
    if (recent.some(l => l !== line && (line.id == null || l.id !== line.id) && l.who === 'them' && l.autoAnswered && similarity(text, l.text) > 0.92 && now - (l.resolvedAt || l.ts || 0) < maxAgeMs)) return reject('duplicate');
    const score = direct ? 1 : /[?？吗]|^(?:what|why|how|can|could|when|where)\b/i.test(text) ? 0.8 : 0.65;
    const threshold = normalizeTrigger(policy) === 'conservative' ? 0.9 : 0.65;
    return { trigger: score >= threshold, score, reason: score >= threshold ? 'question' : 'threshold' };
  }
  return { evaluateTrigger, normalizeTrigger };
});
