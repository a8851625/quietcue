(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.QCAnswerActions = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  function followup(answer, action) {
    if (!answer || !['retry', 'shorter', 'evidence'].includes(action) || ['waiting', 'thinking', 'streaming'].includes(answer.status)) return null;
    const extra = String(answer.question || '').slice(0, 2000);
    if (!extra) return null;
    return { trigger: 'revision', action, extra, previousAnswer: String(answer.text || '').slice(0, 4000), sourceTranscript: (answer.transcript || []).slice(-80).map(l => ({ who: l.who, text: String(l.text || '').slice(0, 2000), ts: l.ts })) };
  }
  return { followup };
});
