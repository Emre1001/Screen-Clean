// DOM-Helfer: Elemente, Symbole, Knöpfe, Dialoge, Meldungen, Töne.
import {
  createElement, Activity, ArrowRight, Check, ChevronDown, ChevronLeft, ChevronRight, CircleCheck, Copy, Cpu, Crown, Download, Eye, FileText,
  Gamepad2, Globe, History, House, Info, Keyboard, Languages, Laptop, Link2, ListRestart, LogOut, Maximize, MessageCircle, Mic, Minimize, Monitor, MonitorPlay, MonitorUp,
  Moon, Mouse, MousePointer2, MousePointer2Off, Pause, Pencil, Play, Plus, Radar, RefreshCw, ScreenShare, Search, Send, Settings, Shield,
  ShieldAlert, ShieldCheck, SlidersHorizontal, Smile, Sparkles, Sun, Trash2, TriangleAlert, UserPlus, UserRound, Users, Volume2, VolumeX, Wifi, WifiOff, X, Zap,
} from 'lucide';
import '../vendor/i18n.js';
import { onColor } from './cursors.js';
import { enter, leave, SPRING, swap } from './motion.js';
import { cfg } from './store.js';

/** Übersetzung – Schlüssel stehen in src/locales/. */
export const t = (key, params) => window.I18n.t(key, params);

const ICONS = {
  Activity, ArrowRight, Check, ChevronDown, ChevronLeft, ChevronRight, CircleCheck, Copy, Cpu, Crown, Download, Eye, FileText,
  Gamepad2, Globe, History, House, Info, Keyboard, Languages, Laptop, Link2, ListRestart, LogOut, Maximize, MessageCircle, Mic, Minimize, Monitor, MonitorPlay, MonitorUp,
  Moon, Mouse, MousePointer2, MousePointer2Off, Pause, Pencil, Play, Plus, Radar, RefreshCw, ScreenShare, Search, Send, Settings, Shield,
  ShieldAlert, ShieldCheck, SlidersHorizontal, Smile, Sparkles, Sun, Trash2, TriangleAlert, UserPlus, UserRound, Users, Volume2, VolumeX, Wifi, WifiOff, X, Zap,
};

export const icon = (name, size = 18) => createElement(ICONS[name] || ICONS.Info, { width: size, height: size, 'stroke-width': 2, 'aria-hidden': 'true', class: 'i' });

/**
 * h('button.btn.btn-primary', { onclick }, 'Text', child)
 * Attribute: on* = Listener, style-Objekt (inkl. --vars), Rest als Eigenschaft oder Attribut.
 */
export function h(tag, attrs, ...children) {
  const [name, ...classes] = tag.split('.');
  const el = document.createElement(name || 'div');
  if (classes.length) el.className = classes.join(' ');
  if (attrs && (typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs))) {
    children.unshift(attrs);
    attrs = null;
  }
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'style' && typeof v === 'object') for (const [p, val] of Object.entries(v)) el.style.setProperty(p.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`), val);
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  return add(el, children);
}

function add(el, children) {
  for (const c of children.flat(Infinity)) if (c != null && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}

export function mount(el, ...children) {
  el.replaceChildren();
  return add(el, children);
}

const NS = 'http://www.w3.org/2000/svg';
export function svg(tag, attrs = {}, ...children) {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) el.setAttribute(k, v);
  el.append(...children.filter(Boolean));
  return el;
}

/** Text nur anfassen, wenn er sich ändert. */
export const setText = (el, s) => el.textContent !== s && (el.textContent = s);

// --- Knöpfe -----------------------------------------------------------------------
export function button(cls, ic, label, onclick, attrs = {}) {
  const slot = h('span.ic-swap', ic && icon(ic, cls.includes('sm') ? 16 : 18));
  const text = h('span', label);
  const el = h(`button.btn.${cls}`, { type: 'button', onclick: (e) => onclick?.(e, el), ...attrs }, ic && slot, label && text);
  el.set = (nextIcon, nextLabel) => {
    if (nextIcon) swap(slot, icon(nextIcon, cls.includes('sm') ? 16 : 18), nextIcon);
    if (nextLabel != null) swap(text, h('span', nextLabel), nextLabel);
  };
  el.busy = (on) => {
    el.disabled = on;
    el.classList.toggle('busy', on);
  };
  slot.dataset.key = ic || '';
  text.dataset.key = label || '';
  return el;
}

export function iconButton(ic, label, onclick, cls = '') {
  const slot = h('span.ic-swap', icon(ic));
  slot.dataset.key = ic;
  const el = h(`button.icon-btn${cls}`, { type: 'button', 'aria-label': label, title: label, onclick: (e) => onclick?.(e, el) }, slot);
  el.set = (next, nextLabel) => {
    swap(slot, icon(next), next);
    if (nextLabel) {
      el.title = nextLabel;
      el.setAttribute('aria-label', nextLabel);
    }
  };
  return el;
}

export async function copy(text, btn, back = 'Copy') {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    return toast(t('common.copyFailed'), { type: 'error' });
  }
  if (!btn?.set) return toast(t('common.copied'), { type: 'ok' });
  btn.set('Check');
  btn.classList.add('ok');
  clearTimeout(btn.timer);
  btn.timer = setTimeout(() => {
    btn.set(back);
    btn.classList.remove('ok');
  }, 1500);
  return undefined;
}

// --- Personen ---------------------------------------------------------------------
const initials = (name) => (name || '?').trim().split(/\s+/).map((w) => Array.from(w)[0] || '').join('').slice(0, 2).toUpperCase();

export function avatar(name, color, size = 44, presence) {
  return h('span.avatar', { 'aria-hidden': 'true', style: { '--c': color, '--on': onColor(color), width: `${size}px`, height: `${size}px`, fontSize: `${Math.round(size * 0.36)}px` } },
    initials(name), presence !== undefined && h(`i.presence${presence ? '.on' : ''}`));
}

/** Feste Farbe für jemanden, von dem wir nur den Code kennen. */
export const hue = (s) => `hsl(${[...String(s)].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7) % 360} 62% 48%)`;
export function codeAvatar(code, name, size = 44, presence) {
  const el = avatar(name, '#0a5cff', size, presence);
  el.style.setProperty('--c', hue(code));
  return el;
}

export function relTime(ts) {
  const s = Math.round((Date.now() - ts) / 1000);
  const I = window.I18n;
  if (s < 60) return I.relative(0, 'second');
  if (s < 3600) return I.relative(-Math.round(s / 60), 'minute');
  if (s < 86400) return I.relative(-Math.round(s / 3600), 'hour');
  return I.date(new Date(ts), { day: 'numeric', month: 'short' });
}

// --- Meldungen --------------------------------------------------------------------
export function toast(msg, { type = 'info', icon: ic, ms, action } = {}) {
  const root = document.getElementById('toasts');
  const twin = [...root.children].find((x) => x.dataset.msg === msg);
  twin?.remove();
  let timer;
  const close = () => {
    clearTimeout(timer);
    if (el.isConnected && !el.dataset.out) {
      el.dataset.out = '1';
      leave(el, { x: 40, scale: 0.9 });
    }
  };
  const el = h(`div.toast.${type}`, { 'data-msg': msg },
    icon(ic || { ok: 'CircleCheck', warn: 'TriangleAlert', error: 'TriangleAlert' }[type] || 'Info'),
    h('span.toast-txt', msg),
    action && h('button.btn.btn-sm', { type: 'button', onclick: () => { action.run(); close(); } }, action.label),
    h('button.toast-x', { type: 'button', 'aria-label': t('common.close'), onclick: close }, icon('X', 16)));
  root.append(el);
  enter(el, { y: 40, scale: 0.85, duration: 560, easing: SPRING });
  while (root.children.length > 3) root.firstChild.remove();
  timer = setTimeout(close, ms || (type === 'error' ? 8000 : 4500));
  return close;
}

// --- Dialoge ----------------------------------------------------------------------
const stack = [];
addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !stack.length) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  stack.at(-1).dismiss?.();
}, true);
/** Nur die oberste Ebene ist bedienbar. */
export function lock() {
  const layers = [...document.getElementById('layers').children].filter((x) => !x.hidden && x.style.pointerEvents !== 'none');
  const top = stack.at(-1)?.back;
  layers.forEach((x) => (x.inert = !!top && x !== top));
  document.getElementById('app').inert = layers.length > 0;
}

/**
 * dialog({ label, body(close) → Inhalt, onClose, fixed }) → close()
 * fixed: nur über die eigenen Knöpfe zu schließen.
 */
export function dialog({ label, body, onClose, fixed = false, wide = false, focus }) {
  const before = document.activeElement;
  let done = false;
  const close = (result) => {
    if (done) return;
    done = true;
    stack.splice(stack.indexOf(entry), 1);
    leave(back, { scale: 1 });
    lock();
    leave(box, { y: 22, scale: 0.95 });
    if (before?.isConnected) before.focus?.({ preventScroll: true });
    onClose?.(result);
  };
  const box = h(`div.dialog${wide ? '.wide' : ''}`, { role: 'dialog', 'aria-modal': 'true', 'aria-label': label, tabindex: -1 });
  const back = h('div.overlay', { onmousedown: (e) => e.target === back && !fixed && close() }, box);
  mount(box, body(close));
  const entry = { back, dismiss: fixed ? null : () => close() };
  stack.push(entry);
  document.getElementById('layers').append(back);
  lock();
  enter(back, { y: 0, scale: 1, duration: 260 });
  enter(box, { y: 22, scale: 0.95, duration: 560, easing: SPRING });
  (focus ? box.querySelector(focus) : box)?.focus({ preventScroll: true });
  return close;
}

export const dialogHead = (title, sub, lead, close) => h('div.dialog-head', lead,
  h('div.grow', h('h3', title), sub && h('p.sub', sub)),
  close && iconButton('X', t('common.close'), () => close()));

export function confirm({ title, text, ok = t('common.ok'), danger = false }) {
  return new Promise((resolve) => {
    dialog({
      label: title,
      onClose: (r) => resolve(!!r),
      focus: '.btn-row .btn:last-child',
      body: (close) => [
        dialogHead(title, text),
        h('div.btn-row.end', button('btn-quiet', '', t('common.cancel'), () => close()), button(danger ? 'btn-danger' : 'btn-primary', '', ok, () => close(true))),
      ],
    });
  });
}

// --- Töne (WebAudio, leise) -------------------------------------------------------
let actx;
export function sound(kind) {
  if (!cfg.settings.sounds) return;
  try {
    actx ||= new AudioContext();
    if (actx.state === 'suspended') actx.resume();
    const notes = { join: [587, 880], chat: [988], control: [523, 784], leave: [660, 440], request: [880, 1175] }[kind] || [660];
    notes.forEach((f, i) => {
      const o = actx.createOscillator();
      const g = actx.createGain();
      const at = actx.currentTime + i * 0.08;
      o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, at);
      g.gain.exponentialRampToValueAtTime(0.05, at + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, at + 0.22);
      o.connect(g).connect(actx.destination);
      o.start(at);
      o.stop(at + 0.24);
    });
    clearTimeout(sound.sleep);
    sound.sleep = setTimeout(() => actx.suspend(), 3000);
  } catch {
    /* Ton ist Zugabe */
  }
}

/** Links im Chat klickbar machen – ohne innerHTML. */
export function linkify(text, open) {
  const out = [];
  let last = 0;
  for (const m of text.matchAll(/https?:\/\/[^\s<>"]+/g)) {
    out.push(text.slice(last, m.index), h('a', { href: m[0], onclick: (e) => { e.preventDefault(); open(m[0]); } }, m[0]));
    last = m.index + m[0].length;
  }
  return [...out, text.slice(last)];
}
