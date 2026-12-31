(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.QCUI = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const esc = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[c]));
  function isLocal(raw) {
    try { return ['http:', 'https:', 'ws:', 'wss:'].includes(new URL(raw).protocol) && ['localhost', '127.0.0.1', '[::1]'].includes(new URL(raw).hostname); } catch (_) { return false; }
  }
  function inlineMd(s) {
    return esc(s)
      .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
      .replace(/`([^`]+)`/g, '<code>$1</code>');
  }

  // plain：普通文章（会后总结），第一句不突出显示
  function renderMarkdownLite(text, plain = false) {
    let html = '';
    let inList = false;
    let first = !plain;
    for (const raw of String(text).split('\n')) {
      const line = raw.trim();
      if (!line) {
        if (inList) {
          html += '</ul>';
          inList = false;
        }
        continue;
      }
      const li = line.match(/^(?:[-*•]|\d+[.、)])\s+(.*)$/);
      if (li) {
        if (!inList) {
          html += '<ul>';
          inList = true;
        }
        html += `<li>${inlineMd(li[1])}</li>`;
        first = false;
        continue;
      }
      if (inList) {
        html += '</ul>';
        inList = false;
      }
      const h = line.match(/^#{1,6}\s+(.*)$/);
      const content = h ? `<b>${inlineMd(h[1])}</b>` : inlineMd(line);
      const cls = first ? 'core' : /^(可以反问|反问)[:：]/.test(line) ? 'ask-back' : '';
      html += `<p${cls ? ` class="${cls}"` : ''}>${content}</p>`;
      first = false;
    }
    if (inList) html += '</ul>';
    return html;
  }

  return { renderMarkdownLite, isLocal };
});
