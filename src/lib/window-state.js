'use strict';
function valid(b) {
  return b && ['x', 'y', 'width', 'height'].every(k => Number.isFinite(b[k])) && b.width >= 320 && b.height >= 260;
}
function normalizeMemory(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  return Object.fromEntries(Object.entries(raw).filter(([id, b]) => /^-?\d+$/.test(id) && valid(b)).slice(-16));
}
function fit(b, area) {
  const width = Math.min(b.width, Math.max(320, area.width));
  const height = Math.min(b.height, Math.max(260, area.height));
  return { width, height, x: Math.max(area.x, Math.min(b.x, area.x + area.width - width)), y: Math.max(area.y, Math.min(b.y, area.y + area.height - height)) };
}
function restoreBounds(settings, displays, preferred = displays[0]) {
  const d = preferred || displays[0];
  const memory = normalizeMemory(settings.displayBounds);
  const saved = memory[d.id] || settings.bounds;
  if (valid(saved)) {
    const visible = displays.find(({workArea: a}) => saved.x < a.x + a.width - 40 && saved.x + saved.width > a.x + 40 && saved.y >= a.y - 10 && saved.y < a.y + a.height - 40);
    return fit(saved, (visible || d).workArea);
  }
  const a = d.workArea;
  return fit({ width: 440, height: 640, x: a.x + a.width - 464, y: a.y + 48 }, a);
}
module.exports = { valid, normalizeMemory, restoreBounds };
