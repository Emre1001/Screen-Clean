// Prüft alles, was von anderen Geräten kommt, bevor es Zustand oder Oberfläche erreicht.
export const PALETTE = ['#0a5cff', '#e5484d', '#1fa463', '#f76b15', '#8e4ec6', '#0f9d8f', '#d6409f', '#e0a100', '#0091d5', '#8d7460'];
export const REACTIONS = ['👍', '😂', '🔥', '👀', '❤️', '🎉', '😮', '👏'];

// Steuer- und Richtungszeichen raus: damit lassen sich Namen fälschen
const INVISIBLE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;

export const line = (s, n = 32) => (typeof s === 'string' ? s.replace(INVISIBLE, '').trim().slice(0, n) : '');
export const text = (s, n = 1000) => (typeof s === 'string' ? s.replace(/[\u0000-\u0008\u000b-\u001f\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, n) : '');
export const color = (c, fallback = PALETTE[0]) => (typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c) ? c : fallback);
export const unit = (v) => typeof v === 'number' && v >= 0 && v <= 1;
export const num = (v, max = 1e9) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(0, v)) : null);
export const id = (s) => (typeof s === 'string' && /^[0-9a-f]{16}$|^host$/.test(s) ? s : '');

export const person = (p) => ({ name: line(p?.name) || '?', color: color(p?.color) });

export function chatMsg(m) {
  const body = text(m?.text);
  const from = id(m?.from);
  return body && from ? { id: line(m.id, 40), ts: num(m.ts, 8e15) || Date.now(), from, ...person(m), text: body } : null;
}

export const SHAPES = new Set(['default', 'text', 'pointer', 'wait', 'progress', 'crosshair', 'ew-resize', 'ns-resize', 'nwse-resize', 'nesw-resize', 'move', 'not-allowed', 'help', 'none']);

/** Höchstens `max` Aufrufe je `ms`. */
export function limiter(max, ms) {
  let start = 0;
  let n = 0;
  return () => {
    const now = Date.now();
    if (now - start > ms) {
      start = now;
      n = 0;
    }
    return ++n <= max;
  };
}
