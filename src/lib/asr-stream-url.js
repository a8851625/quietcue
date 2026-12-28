// 本地流式 WebSocket 地址校验，渲染层和主进程共用。
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.QCAsrStreamUrl = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function isLocalHost(host) {
    return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
  }

  // 返回空字符串表示可用，否则返回给用户看的错误说明
  function validateAsrStreamUrl(url) {
    const raw = String(url == null ? '' : url).trim();
    if (!raw) return '';
    let u;
    try {
      u = new URL(raw);
    } catch (_) {
      return '本地流式地址格式不对，应该以 ws:// 或 wss:// 开头';
    }
    if (u.protocol === 'wss:') return '';
    if (u.protocol === 'ws:' && isLocalHost(u.hostname)) return '';
    if (u.protocol === 'ws:') return '本地流式地址只允许 ws://localhost、127.0.0.1 或 [::1]，其他地址请用 wss://';
    return '本地流式地址必须以 ws:// 或 wss:// 开头';
  }

  function isUsableAsrStreamUrl(url) {
    const raw = String(url == null ? '' : url).trim();
    return Boolean(raw) && validateAsrStreamUrl(raw) === '';
  }

  return { validateAsrStreamUrl, isUsableAsrStreamUrl, isLocalHost };
});
