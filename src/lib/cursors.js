// Farbige Cursor – identisch beim Zuschauen und im Overlay des Hosts.
const NS = 'http://www.w3.org/2000/svg';

/** Lesbare Textfarbe (dunkel/hell) für eine Hintergrundfarbe. */
export function onColor(hex) {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [n >> 16, (n >> 8) & 255, n & 255].map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.4 ? '#141416' : '#ffffff';
}

/** Beschriftung nach Einstellung des Hosts: ganzer Name, Anfangsbuchstabe oder nichts. */
export function cursorLabel(name, mode) {
  if (mode === 'off') return '';
  return mode === 'initial' ? (Array.from(name.trim())[0] || '').toUpperCase() : name;
}

export function cursorEl(name, color) {
  const el = document.createElement('div');
  el.className = 'rcursor';
  el.style.setProperty('--c', color);
  el.style.setProperty('--on', onColor(color));
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 26 40');
  svg.setAttribute('width', '17');
  svg.setAttribute('height', '26');
  const p = document.createElementNS(NS, 'path');
  p.setAttribute('d', 'M2 2 L2 32 L9.5 25 L14.5 37 L20 34.5 L15 23 L25 23 Z');
  svg.append(p);
  const label = document.createElement('span');
  label.className = 'label';
  label.textContent = name;
  el.append(svg, label);
  return el;
}

/**
 * Ebene für fremde Cursor. Positionen kommen in Sprüngen übers Netz; jeder Frame
 * gleitet ein Stück zum Ziel – gleich schnell bei 60 und 240 Hz.
 * sync([{ id, x, y, name, color }]) mit x/y normalisiert (0..1).
 */
export function cursorLayer(layer) {
  const items = new Map();
  let w = 0;
  let hh = 0;
  let raf = 0;
  let last = 0;
  const kick = () => (raf ||= requestAnimationFrame(frame));
  function frame(now) {
    raf = 0;
    const k = 1 - Math.exp(-Math.min(50, now - last || 16) / 18);
    last = now;
    let moving = false;
    for (const it of items.values()) {
      const dx = it.tx - it.x;
      const dy = it.ty - it.y;
      if (Math.abs(dx) + Math.abs(dy) > 0.0003) {
        it.x += dx * k;
        it.y += dy * k;
        moving = true;
      } else {
        it.x = it.tx;
        it.y = it.ty;
      }
      it.el.style.transform = `translate3d(${(it.x * w).toFixed(1)}px,${(it.y * hh).toFixed(1)}px,0)`;
    }
    if (moving) kick();
    else last = 0;
  }
  new ResizeObserver(() => {
    w = layer.clientWidth;
    hh = layer.clientHeight;
    kick();
  }).observe(layer);
  return (list) => {
    const seen = new Set();
    for (const c of list) {
      seen.add(c.id);
      const key = `${c.name}|${c.color}`;
      let it = items.get(c.id);
      if (!it || it.key !== key) {
        const at = it || { x: c.x, y: c.y };
        it?.el.remove();
        it = { el: cursorEl(c.name, c.color), key, x: at.x, y: at.y };
        layer.append(it.el);
        items.set(c.id, it);
      }
      it.tx = c.x;
      it.ty = c.y;
    }
    for (const [id, it] of items) {
      if (seen.has(id)) continue;
      it.el.remove();
      items.delete(id);
    }
    kick();
  };
}

/** Aufsteigende Reaktion. `range`: waagerechter Bereich in Prozent. */
export function floatReaction(layer, { emoji, name, color }, [from, to] = [12, 88]) {
  if (layer.childElementCount > 40) return;
  const f = document.createElement('div');
  f.className = 'floater';
  f.style.left = `${from + Math.random() * (to - from)}%`;
  f.style.setProperty('--c', color);
  f.style.setProperty('--on', onColor(color));
  f.style.setProperty('--sway', `${Math.round(Math.random() * 50 - 25)}px`);
  const e = document.createElement('span');
  e.className = 'emoji';
  e.textContent = emoji;
  const w = document.createElement('span');
  w.className = 'who';
  w.textContent = name;
  f.append(e, w);
  layer.append(f);
  setTimeout(() => f.remove(), 2700);
}
