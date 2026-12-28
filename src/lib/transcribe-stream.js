'use strict';
// OpenAI 兼容转写接口的流式事件：把 SSE 的 data 负载累计成完整文字。
// Qwen3-ASR 的 llama.cpp server 会返回 transcript.text.delta / transcript.text.done，
// 有些兼容服务会返回 transcription.delta / transcription.completed 或直接给 text。

function createTranscriptionCollector(onDelta = () => {}) {
  let text = '';
  let error = '';

  function errorText(value) {
    if (!value) return '';
    if (typeof value === 'string') return value;
    if (typeof value === 'object') return String(value.message || value.error || JSON.stringify(value));
    return String(value);
  }

  function onData(data) {
    if (!data || data === '[DONE]') return;
    let ev;
    try {
      ev = JSON.parse(data);
    } catch (_) {
      return;
    }
    if (!ev || typeof ev !== 'object') return;
    if (ev.error) {
      error = errorText(ev.error);
      return;
    }
    const type = String(ev.type || '');
    if (type === 'error' || type.endsWith('.error')) {
      error = errorText(ev.message || ev.error || data);
      return;
    }
    const delta = typeof ev.delta === 'string' ? ev.delta : '';
    if (delta && type.endsWith('.delta')) {
      text += delta;
      onDelta(delta, text);
      return;
    }
    if (type.endsWith('.done') || type.endsWith('.completed') || type === 'transcription.completed') {
      if (typeof ev.text === 'string') {
        const final = ev.text;
        const before = text;
        const added = final.startsWith(before) ? final.slice(before.length) : '';
        text = final;
        if (added) onDelta(added, text);
        else if (typeof ev.delta === 'string' && ev.delta) onDelta(ev.delta, text);
        else if (final !== before) onDelta('', text);
      }
      return;
    }
    if (delta && !type) {
      text += delta;
      onDelta(delta, text);
    }
  }

  return {
    onData,
    get text() {
      return text;
    },
    get error() {
      return error;
    },
  };
}

module.exports = { createTranscriptionCollector };
