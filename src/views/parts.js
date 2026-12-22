// Bausteine der Oberfläche. Alle ändern sich an Ort und Stelle (kein Neu-Rendern),
// damit jede Änderung als Bewegung zu sehen ist.
import { button, h, icon, mount, setText, svg, t } from '../lib/ui.js';
import { animate, motionLevel, OUT, SPRING } from '../lib/motion.js';
import { PALETTE } from '../lib/safe.js';

/** Auswahl aus wenigen Möglichkeiten; der Daumen gleitet zur gewählten. options = [[Wert, Text, Symbol?], …] */
export function seg(options, value, onchange, label) {
  const thumb = h('span.seg-bg');
  const el = h('div.seg', { role: 'radiogroup', 'aria-label': label }, thumb);
  let cur = value;
  const btns = options.map(([v, text, ic]) => {
    const b = h('button', { type: 'button', role: 'radio', onclick: () => { if (v !== cur) { select(v); onchange(v, b); } } }, h('span.seg-label', ic && icon(ic, 16), h('span', text)));
    b.v = v;
    el.append(b);
    return b;
  });
  const place = () => {
    const b = btns.find((x) => x.v === cur);
    thumb.style.opacity = b ? 1 : 0;
    if (b) Object.assign(thumb.style, { width: `${b.offsetWidth}px`, height: `${b.offsetHeight}px`, transform: `translate(${b.offsetLeft}px,${b.offsetTop}px)` });
  };
  function select(v) {
    cur = v;
    for (const b of btns) {
      b.setAttribute('aria-checked', String(b.v === v));
      b.tabIndex = b.v === v ? 0 : -1;
    }
    place();
  }
  el.addEventListener('keydown', (e) => {
    const d = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!d) return;
    e.preventDefault();
    const n = btns[(btns.findIndex((b) => b.v === cur) + d + btns.length) % btns.length];
    n.focus();
    n.click();
  });
  select(value);
  const ro = new ResizeObserver(() => {
    thumb.style.transition = 'none';
    place();
    requestAnimationFrame(() => (thumb.style.transition = ''));
  });
  [el, ...btns].forEach((x) => ro.observe(x));
  el.set = select;
  return el;
}

/** Ganze Zeile als Schalter. */
export function toggleRow(title, sub, on, onchange) {
  const el = h('button.setting', { type: 'button', role: 'switch', 'aria-checked': String(!!on), onclick: () => { const v = el.getAttribute('aria-checked') !== 'true'; el.set(v); onchange(v, el); } },
    h('span.grow', h('b', title), sub && h('small', sub)), h('span.switch', { 'aria-hidden': 'true' }));
  el.set = (v) => el.setAttribute('aria-checked', String(!!v));
  return el;
}

/** Zeile mit Bedienelement rechts; `stack`: darunter, über die volle Breite. */
export const row = (title, sub, control, stack = false) =>
  h(`div.setting${stack ? '.stack-set' : '.wrap'}`, h('span.grow', h('b', title), sub && h('small', sub)), control);

/** Auswahlkarten: opts = [{ value, title, desc, icon }] */
export function options(opts, value, onchange, label) {
  const el = h('div.options', { role: 'radiogroup', 'aria-label': label });
  const btns = opts.map((o) => {
    const b = h('button.option', { type: 'button', role: 'radio', onclick: () => { el.set(o.value); onchange(o.value); } },
      h('span.option-ic', icon(o.icon, 20)), h('b', o.title), h('small', o.desc), h('span.option-check', icon('Check', 13)));
    b.v = o.value;
    el.append(b);
    return b;
  });
  el.set = (v) => btns.forEach((b) => b.setAttribute('aria-checked', String(b.v === v)));
  el.set(value);
  return el;
}

/** Code als Kacheln; .set(code) dreht sie nacheinander um. */
export function codeTiles(code) {
  const tiles = Array.from({ length: 6 }, () => h('span.code-tile'));
  const el = h('div.code-tiles', { role: 'text' }, tiles.slice(0, 3), h('span.code-gap'), tiles.slice(3));
  el.set = (c, move = true) => {
    el.setAttribute('aria-label', [...c].join(' '));
    tiles.forEach((tile, i) => {
      if (tile.textContent === c[i]) return;
      if (!move) return void (tile.textContent = c[i]);
      setTimeout(() => {
        animate(tile, [{ transform: 'rotateX(0)' }, { transform: 'rotateX(-90deg)' }], { duration: 150, easing: 'ease-in' }).then(() => {
          tile.textContent = c[i];
          animate(tile, [{ transform: 'rotateX(90deg)' }, { transform: 'none' }], { duration: 480, easing: SPRING });
        });
      }, motionLevel() === 'full' ? i * 55 : 0);
    });
  };
  el.greet = () => tiles.forEach((tile, i) => animate(tile, [{ opacity: 0, transform: 'translateY(18px) rotateX(70deg)' }, { opacity: 1, transform: 'none' }], { duration: 620, easing: SPRING, delay: 90 + i * 45 }));
  el.set(code, false);
  return el;
}

export function swatches(value, onchange) {
  const el = h('div.swatches', { role: 'radiogroup', 'aria-label': t('profile.color') });
  const btns = PALETTE.map((c, i) => {
    const b = h('button.swatch', { type: 'button', role: 'radio', style: { '--c': c }, 'aria-label': t('profile.colorN', { n: i + 1 }), onclick: () => { select(c); onchange(c); } }, icon('Check', 14));
    b.v = c;
    el.append(b);
    return b;
  });
  const select = (v) => btns.forEach((b) => b.setAttribute('aria-checked', String(b.v === v)));
  select(value);
  return el;
}

/** Zahl, deren Ziffern wie bei einem Zähler rollen. */
export function roll(value = 0) {
  const el = h('span.roll');
  const sr = h('span.sr');
  el.append(sr);
  let digits = [];
  el.set = (v) => {
    const s = String(Math.round(v));
    if (sr.textContent === s) return;
    sr.textContent = s;
    while (digits.length > s.length) digits.shift().remove();
    while (digits.length < s.length) {
      const d = h('span.roll-d', { 'aria-hidden': 'true' }, h('span', Array.from('0123456789', (n) => h('i', n))));
      sr.after(d);
      digits = [d, ...digits];
    }
    digits.forEach((d, i) => d.firstChild.style.setProperty('--d', s[i]));
  };
  el.set(value);
  return el;
}

/** Suchwellen um ein Symbol. */
export function sonar(ic, small = false) {
  const core = h('span.sonar-core', icon(ic, small ? 20 : 24));
  return h(`span.sonar.on${small ? '.small' : ''}`, { 'aria-hidden': 'true' }, h('i'), h('i'), h('i'), core);
}

/**
 * Schloss: „open“ → „closed“, sobald die Verschlüsselung steht → „done“ wird es zum Haken.
 */
export function seal(state = 'open', size = 26) {
  const bow = svg('path', { class: 'seal-bow', d: 'M8 11.5V8a4 4 0 0 1 8 0V11.5' });
  const body = svg('rect', { class: 'seal-body', x: 5, y: 10.5, width: 14, height: 10, rx: 3 });
  const hole = svg('path', { class: 'seal-mark seal-hole', d: 'M12 14.4V16.6' });
  const check = svg('path', { class: 'seal-mark seal-check', d: 'M7.4 12.4L10.6 15.6L16.8 8.9', pathLength: 1 });
  const disc = svg('circle', { class: 'seal-disc', cx: 12, cy: 12, r: 10.5 });
  const el = svg('svg', { class: `seal ${state}`, viewBox: '0 0 24 24', width: size, height: size, 'aria-hidden': 'true' }, bow, body, disc, hole, check);
  el.set = (next) => {
    if (el.classList.contains(next)) return;
    el.setAttribute('class', `seal ${next}`);
    if (next === 'open') return;
    const wave = svg('circle', { class: 'seal-wave', cx: 12, cy: 12, r: 11 });
    el.prepend(wave);
    animate(wave, [{ transform: 'scale(.7)', opacity: 0.6 }, { transform: 'scale(1.9)', opacity: 0 }], { duration: 800, easing: OUT }).then(() => wave.remove());
  };
  return el;
}

/** Haken, der sich zeichnet. */
export const drawnCheck = (size = 18) => svg('svg', { class: 'mark-svg draw', viewBox: '0 0 24 24', width: size, height: size, 'aria-hidden': 'true' }, svg('path', { d: 'M5 12.6L9.8 17.4L19 7.4', pathLength: 1 }));

export const empty = (ic, title, text, action) => h('div.empty', h('span.empty-art', icon(ic, 28)), h('b', title), text && h('p', text), action);

export const head = (title, count, ...actions) => h('div.block-head', h('h2', title), count, h('span.grow'), actions);

/** Zähler im Kreis, z. B. Anzahl Personen. */
export function counter() {
  const n = roll(0);
  const el = h('span.count', n);
  el.set = (v) => {
    n.set(v);
    el.hidden = !v;
  };
  el.set(0);
  return el;
}

/** Ablaufbalken für Anfragen. */
export const timerBar = (ms) => h('span.timer', { style: { animationDuration: `${ms}ms` } });

export { button, h, icon, mount, setText, t };
