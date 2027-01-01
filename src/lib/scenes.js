(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.QCScenes = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const PRESETS = {
    meeting: { label: '会议', asrMode: 'balanced', vadSensitivity: 0.45, pauseMs: 900, trigger: 'conservative' },
    interview: { label: '面试', asrMode: 'low', vadSensitivity: 0.6, pauseMs: 600, trigger: 'balanced' },
    noisy: { label: '嘈杂环境', asrMode: 'accurate', vadSensitivity: 0.25, pauseMs: 1100, trigger: 'conservative' },
    presentation: { label: '单人演讲', asrMode: 'accurate', vadSensitivity: 0.5, pauseMs: 1200, trigger: 'conservative' },
  };
  const normalizeScene = v => ['default', 'auto', ...Object.keys(PRESETS)].includes(v) ? v : 'default';
  function resolveScene(settings = {}, detected = 'default') {
    const choice = normalizeScene(settings.asrScene);
    const name = choice === 'auto' ? normalizeScene(detected) : choice;
    return { ...settings, ...(PRESETS[name] || {}), scene: name, asrLanguage: settings.asrLanguage || '' };
  }
  function inferScene({ text = '', who = '', noiseRatio = 0 } = {}) {
    if (noiseRatio >= 0.75) return 'noisy';
    if (/面试|工作经历|你的项目|自我介绍|interview|your experience|tell me about yourself/i.test(text)) return 'interview';
    if (/各位|主持|轮流|会议|大家.{0,5}(讨论|意见)|meeting|everyone|take turns/i.test(text)) return 'meeting';
    if (who === 'me' && /今天.{0,6}(介绍|分享)|我的演讲|let me present|my presentation/i.test(text)) return 'presentation';
    return 'default';
  }
  function createSceneSelector({ now = Date.now, cooldownMs = 10000 } = {}) {
    let current = 'default', candidate = '', votes = 0, switchedAt = -Infinity;
    return {
      observe(settings, cues) {
        const choice = normalizeScene(settings.asrScene);
        if (choice !== 'auto') return choice;
        const next = inferScene(cues);
        // Weak evidence leaves the existing/default selection intact.
        if (next === 'default') { votes = 0; candidate = ''; return current; }
        votes = candidate === next ? votes + 1 : 1; candidate = next;
        if (votes >= 3 && next !== current && now() - switchedAt >= cooldownMs) { current = next; switchedAt = now(); votes = 0; }
        return current;
      },
      reset() { current = 'default'; candidate = ''; votes = 0; switchedAt = -Infinity; },
      get current() { return current; },
    };
  }
  return { PRESETS, normalizeScene, resolveScene, inferScene, createSceneSelector };
});
