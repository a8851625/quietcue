// 临时文字合并：新结果通常只是旧结果后面多了几个字；如果新结果更短又对不上，
// 不要立刻把已经显示的文字擦掉，避免整句闪烁。
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.QCStableText = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function mergePartialText(prev, next) {
    const a = String(prev == null ? '' : prev).trim();
    const b = String(next == null ? '' : next).trim();
    if (!a) return b;
    if (!b) return a;
    if (b === a) return a;
    if (b.startsWith(a)) return b;
    if (a.startsWith(b)) return a;
    let i = 0;
    const max = Math.min(a.length, b.length);
    while (i < max && a[i] === b[i]) i++;
    // 前半段稳定一致：取更长的版本，短版本不覆盖长版本
    if (i >= Math.max(2, Math.floor(max * 0.7))) return b.length >= a.length ? b : a;
    // 完全不同的新假设：允许纠正，但短于旧结果时先保留旧结果
    return b.length < a.length ? a : b;
  }

  return { mergePartialText };
});
