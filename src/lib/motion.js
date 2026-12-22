// Eine Bewegungssprache: Dinge kommen schnell und landen weich, gehen zügig,
// und was man selbst bewegt, federt. Alles läuft über die Web Animations API
// (nur transform/opacity/clip-path, also auf der Grafikkarte).
//
// Stufen: full = alles, soft = nur Überblenden, off = sofort am Ziel.
const root = document.documentElement;
const REDUCE = matchMedia('(prefers-reduced-motion: reduce)');

export const OUT = 'cubic-bezier(.16,1,.3,1)';
export const IN = 'cubic-bezier(.7,0,.84,0)';
export const SPRING = 'linear(0,.024,.087,.174,.276,.384,.49,.592,.684,.766,.837,.896,.944,.981,1.009,1.03,1.043,1.051,1.054,1.054,1.051,1.047,1.042,1.036,1.03,1.025,1)';

let wish = 'full';
export const motionLevel = () => (wish === 'full' && REDUCE.matches ? 'soft' : wish);
const full = () => motionLevel() === 'full' && !document.hidden;

export function setMotion(level) {
  wish = ['full', 'soft', 'off'].includes(level) ? level : 'full';
  try {
    localStorage.setItem('motion', wish);
  } catch {
    /* dann eben erst nach dem Start */
  }
  const now = motionLevel();
  root.classList.toggle('no-motion', now === 'off');
  root.classList.toggle('soft-motion', now === 'soft');
}
REDUCE.addEventListener('change', () => setMotion(wish));

/** Startet eine Animation; das Versprechen endet immer, auch in verdeckten Fenstern. */
export function animate(el, frames, { duration = 420, easing = OUT, delay = 0, ...rest } = {}) {
  const level = motionLevel();
  if (!el || level === 'off' || document.hidden) return Promise.resolve();
  let list = frames;
  if (level === 'soft') {
    list = frames.map((f) => ({ opacity: f.opacity ?? 1 }));
    if (list.every((f) => f.opacity === list[0].opacity)) return Promise.resolve();
    duration = Math.min(duration, 160);
    delay = 0;
  }
  const a = el.animate(list, { duration, easing, delay, fill: 'backwards', ...rest });
  return Promise.race([a.finished.catch(() => {}), new Promise((r) => setTimeout(r, duration + delay + 120))]);
}

/** Hereinkommen: von unten, leicht kleiner. `i` staffelt mehrere. */
export const enter = (el, { x = 0, y = 14, scale = 0.98, i = 0, ...o } = {}) =>
  animate(el, [{ opacity: 0, transform: `translate(${x}px,${y}px) scale(${scale})` }, { opacity: 1, transform: 'none' }], { delay: 45 * Math.min(i, 9), ...o });

export const pop = (el, o = {}) => animate(el, [{ opacity: 0, transform: 'scale(.6)' }, { opacity: 1, transform: 'none' }], { duration: 520, easing: SPRING, ...o });

export async function leave(el, { x = 0, y = 0, scale = 0.94, ...o } = {}) {
  el.style.pointerEvents = 'none';
  await animate(el, [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: `translate(${x}px,${y}px) scale(${scale})` }], { duration: 170, easing: IN, fill: 'both', ...o });
  el.remove();
}

/** Aufmerksamkeit: Element schüttelt sich (falsche Eingabe). */
export const shake = (el) => animate(el, [0, -9, 8, -6, 4, 0].map((x) => ({ transform: `translateX(${x}px)` })), { duration: 380, easing: 'ease-out' });

/** Merkt sich Plätze, ändert den Inhalt und lässt alles an den neuen Platz gleiten. */
export function flip(els, change) {
  if (!full()) return change();
  const before = new Map([...els].map((e) => [e, e.getBoundingClientRect()]));
  const result = change();
  for (const [e, a] of before) {
    if (!e.isConnected) continue;
    const b = e.getBoundingClientRect();
    if (!a.width || !b.width) continue;
    const dx = a.left - b.left;
    const dy = a.top - b.top;
    if (Math.abs(dx) + Math.abs(dy) > 1) e.animate([{ transform: `translate(${dx}px,${dy}px)` }, { transform: 'none' }], { duration: 520, easing: SPRING });
  }
  return result;
}

/** Höhe weich auf den neuen Inhalt ziehen. */
export function resize(el, change) {
  if (!full() || !el.isConnected) return change();
  const a = el.offsetHeight;
  const result = change();
  const b = el.offsetHeight;
  if (Math.abs(a - b) > 2) {
    el.style.overflow = 'clip';
    animate(el, [{ height: `${a}px` }, { height: `${b}px` }], { duration: 460 }).then(() => (el.style.overflow = ''));
  }
  return result;
}

/** Inhalt an Ort und Stelle tauschen (Symbol ↔ Symbol, Text ↔ Text). */
export function swap(slot, next, key = next?.textContent) {
  if (slot.dataset.key === String(key)) return;
  const first = slot.dataset.key === undefined;
  slot.dataset.key = String(key);
  slot.replaceChildren(next);
  if (first || !(next instanceof Element)) return;
  animate(next, next.namespaceURI?.endsWith('svg')
    ? [{ opacity: 0, transform: 'scale(.4) rotate(-40deg)' }, { opacity: 1, transform: 'none' }]
    : [{ opacity: 0, transform: 'translateY(9px)' }, { opacity: 1, transform: 'none' }], { duration: 440, easing: next.namespaceURI?.endsWith('svg') ? SPRING : OUT });
}

/** Kreisförmig aufdecken, ausgehend von einem Element. */
export function reveal(el, from, { close = false, duration = 620 } = {}) {
  const r = from?.isConnected ? from.getBoundingClientRect() : null;
  const x = r?.width ? r.left + r.width / 2 : innerWidth / 2;
  const y = r?.width ? r.top + r.height / 2 : innerHeight / 2;
  const reach = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
  const f = [{ clipPath: `circle(0px at ${x}px ${y}px)`, opacity: close ? 0 : 0.4 }, { clipPath: `circle(${reach}px at ${x}px ${y}px)`, opacity: 1 }];
  return animate(el, close ? f.reverse() : f, { duration: close ? 360 : duration, easing: close ? 'cubic-bezier(.5,0,.3,1)' : OUT, fill: close ? 'both' : 'backwards' });
}

/**
 * Liste mit Schlüsseln: Zeilen bleiben erhalten, neue kommen herein, alte gehen,
 * der Rest gleitet nach. make(item) → Element, optional mit .update(item).
 */
export function keyed(el, keyOf, make) {
  const rows = new Map();
  let primed = false;
  return (items) => {
    const keys = items.map((x) => String(keyOf(x)));
    const same = keys.length === rows.size && [...rows.keys()].every((k, i) => k === keys[i]);
    if (same) return items.forEach((x, i) => rows.get(keys[i]).update?.(x));
    const want = new Set(keys);
    flip(rows.values(), () => {
      for (const [k, row] of rows) {
        if (want.has(k)) continue;
        rows.delete(k);
        if (full() && el.isConnected) {
          const { offsetTop: top, offsetLeft: left, offsetWidth: width, offsetHeight: height } = row;
          Object.assign(row.style, { position: 'absolute', top: `${top}px`, left: `${left}px`, width: `${width}px`, height: `${height}px`, margin: 0 });
          leave(row);
        } else row.remove();
      }
      let fresh = 0;
      const next = new Map();
      items.forEach((x, i) => {
        let row = rows.get(keys[i]);
        if (row) row.update?.(x);
        else {
          row = make(x);
          if (primed) queueMicrotask(() => enter(row, { i: fresh++ }));
        }
        next.set(keys[i], row);
        el.append(row);
      });
      rows.clear();
      for (const [k, r] of next) rows.set(k, r);
    });
    primed = true;
    return undefined;
  };
}

/** Lichtwelle vom Finger über das gedrückte Element (dessen ::after, siehe app.css). */
const WAVE = '.btn,.nav-item,.tile-main,.row-main,.dock,button.setting,.option';
addEventListener('pointerdown', (e) => {
  const el = e.button === 0 && e.target instanceof Element ? e.target.closest(WAVE) : null;
  if (!el || el.disabled || !full()) return;
  const b = el.getBoundingClientRect();
  const x = e.clientX - b.left;
  const y = e.clientY - b.top;
  const r = Math.hypot(Math.max(x, b.width - x), Math.max(y, b.height - y));
  el.animate([
    { clipPath: `circle(0px at ${x}px ${y}px)`, opacity: 0.16 },
    { clipPath: `circle(${r}px at ${x}px ${y}px)`, opacity: 0.12, offset: 0.6 },
    { clipPath: `circle(${r}px at ${x}px ${y}px)`, opacity: 0 },
  ], { duration: 620, easing: OUT, pseudoElement: '::after' });
}, { passive: true });

// Dauerläufer ruhen, solange niemand hinsieht
document.addEventListener('visibilitychange', () => root.classList.toggle('asleep', document.hidden));

// --- Erscheinungsbild -----------------------------------------------------------
const DARK = matchMedia('(prefers-color-scheme: dark)');
let theme = 'system';
const effective = (t) => (t === 'dark' || (t === 'system' && DARK.matches) ? 'dark' : 'light');
DARK.addEventListener('change', () => theme === 'system' && applyTheme('system'));

/** Wechselt das Erscheinungsbild; mit `origin` als Kreis, der von dort aufgeht. */
export function applyTheme(next, origin) {
  const run = () => {
    theme = next;
    root.dataset.theme = effective(next);
    try {
      localStorage.setItem('theme', next);
    } catch {
      /* nur fürs erste Zeichnen */
    }
  };
  if (!origin || effective(next) === root.dataset.theme || !full() || !document.startViewTransition || !/Chrome\//.test(navigator.userAgent)) return run();
  const r = origin.getBoundingClientRect();
  const x = r.left + r.width / 2;
  const y = r.top + r.height / 2;
  const reach = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
  root.classList.add('vt-run');
  const vt = document.startViewTransition(run);
  vt.ready.then(() => root.animate(
    { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${reach}px at ${x}px ${y}px)`] },
    { duration: 700, easing: 'cubic-bezier(.22,1,.36,1)', pseudoElement: '::view-transition-new(root)' },
  )).catch(() => {});
  return vt.finished.finally(() => root.classList.remove('vt-run'));
}
