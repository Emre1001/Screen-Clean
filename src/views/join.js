// „Verbinden“: Code eingeben, Geräte in der Nähe, letzte Verbindungen.
import { lan } from '../lib/lan.js';
import { animate, enter, keyed, shake } from '../lib/motion.js';
import { fmtCode, isCodeChar, net, parseCode } from '../lib/net.js';
import { cfg, findFriend, onEvent, setSetting } from '../lib/store.js';
import { button, codeAvatar, h, iconButton, relTime, setText, t, toast } from '../lib/ui.js';
import { connect } from './actions.js';
import { counter, empty, head, sonar } from './parts.js';

export function joinView() {
  // --- Code -------------------------------------------------------------------------
  const fields = Array.from({ length: 6 }, (_, i) => h('input', { maxLength: 6, autocomplete: 'off', spellcheck: 'false', autocapitalize: 'characters', 'aria-label': t('join.char', { n: i + 1 }) }));
  const box = h('div.code-input', { role: 'group', 'aria-label': t('friend.code') }, fields.slice(0, 3), h('span.code-gap'), fields.slice(3));
  const value = () => fields.map((f) => f.value).join('');
  const go = button('btn-primary.btn-lg', 'ArrowRight', t('join.connect'), () => submit());
  function changed() {
    const full = value().length === 6;
    box.classList.toggle('full', full);
    go.disabled = !full;
  }
  function fill(text, from = 0) {
    const chars = [...text.toUpperCase()].filter(isCodeChar);
    if (!chars.length) return shake(box);
    if (chars.length >= 6) from = 0;
    chars.slice(0, 6 - from).forEach((c, i) => {
      const f = fields[from + i];
      f.value = c;
      animate(f, [{ transform: 'scale(.7)' }, { transform: 'scale(1.12)', offset: 0.5 }, { transform: 'none' }], { duration: 320, delay: i * 35 });
    });
    fields[Math.min(5, from + chars.length)].focus();
    changed();
    return value().length === 6 && submit();
  }
  function submit() {
    const code = parseCode(value());
    if (!code) {
      shake(box);
      return toast(t('join.invalid'), { type: 'warn' });
    }
    if (!connect(code, go)) return shake(box);
    fields.forEach((f) => (f.value = ''));
    changed();
    return undefined;
  }
  fields.forEach((f, i) => {
    f.addEventListener('input', () => {
      const v = f.value;
      f.value = '';
      if (v) fill(v, i);
      changed();
    });
    f.addEventListener('paste', (e) => {
      e.preventDefault();
      fill(e.clipboardData.getData('text'), i);
    });
    f.addEventListener('focus', () => f.select());
    f.addEventListener('keydown', (e) => {
      if (e.key === 'Backspace' && !f.value && i) {
        e.preventDefault();
        fields[i - 1].value = '';
        fields[i - 1].focus();
        changed();
      } else if (e.key === 'ArrowLeft' && i) fields[i - 1].focus();
      else if (e.key === 'ArrowRight' && i < 5) fields[i + 1].focus();
      else if (e.key === 'Enter') submit();
    });
  });
  const composer = h('section.composer', h('div.composer-head', h('h1', t('join.title'))), h('div.code-area', box, go), h('p.hint', t('join.sub')));

  // --- In der Nähe ---------------------------------------------------------------------
  const nearCount = counter();
  const near = h('div.tiles');
  const setNear = keyed(near, (p) => p.code, (first) => {
    let p = first;
    const sub = h('small');
    const node = h('div.tile', h('button.tile-main', { type: 'button', onclick: (e) => (p.old ? toast(t('join.old', { name: p.name }), { type: 'warn' }) : connect(p.code, e.currentTarget)) },
      codeAvatar(p.code, p.name, 54), h('b', p.name), sub));
    node.update = (next) => {
      p = next;
      node.classList.toggle('live', p.sharing && !p.old);
      sub.className = p.old ? 'tone-warn' : p.sharing ? 'tone-wait' : '';
      setText(sub, t(p.old ? 'join.oldShort' : p.sharing ? 'join.sharing' : 'join.ready'));
    };
    node.update(p);
    return node;
  });
  const search = h('div.searching', sonar('Radar'), h('div.grow', h('b'), h('p'), h('div')));
  function paintNear() {
    const list = [...lan.values()].sort((a, b) => Number(b.sharing) - Number(a.sharing) || a.name.localeCompare(b.name));
    setNear(list);
    nearCount.set(list.length);
    search.hidden = list.length > 0;
    const on = cfg.settings.lanVisible;
    search.querySelector('.sonar').classList.toggle('on', on);
    setText(search.querySelector('b'), t(on ? 'join.scanning' : 'join.lanOff'));
    setText(search.querySelector('p'), t(on ? 'join.scanning.hint' : 'join.lanOff.hint'));
    const slot = search.querySelector('.grow').lastChild;
    if (!on && !slot.childElementCount) slot.append(button('btn-soft.btn-sm', 'Wifi', t('join.lanOn'), () => setSetting('lanVisible', true)));
    if (on) slot.replaceChildren();
  }

  // --- Zuletzt --------------------------------------------------------------------------
  const recent = h('div.list');
  const none = empty('History', t('join.recent.empty'), t('join.recent.empty.hint'));
  const setRecent = keyed(recent, (x) => x.code, (first) => {
    const name = h('b.ellipsis');
    const sub = h('small.num');
    const node = h('div.row', h('button.row-main', { type: 'button', onclick: (e) => connect(first.code, e.currentTarget) }, codeAvatar(first.code, first.name, 42), h('span.grow', name, sub)),
      iconButton('ArrowRight', t('join.connect'), (e, b) => connect(first.code, b), '.accent'));
    node.update = (x) => {
      setText(name, findFriend(x.code)?.name || x.name || fmtCode(x.code));
      setText(sub, `${fmtCode(x.code)} · ${relTime(x.at)}`);
    };
    node.update(first);
    return node;
  });
  function paintRecent() {
    setRecent(cfg.history.slice(0, 8));
    none.hidden = cfg.history.length > 0;
  }

  const el = h('div.view', h('div.page', composer,
    h('section.block', head(t('join.nearby'), nearCount), near, search),
    h('section.block', head(t('join.recent')), none, recent)));
  el.shown = () => {
    paintNear();
    paintRecent();
    fields.forEach((f, i) => enter(f, { y: 16, i, scale: 0.8 }));
    setTimeout(() => el.isConnected && !document.querySelector('.overlay') && fields.find((f) => !f.value)?.focus({ preventScroll: true }), 260);
  };
  onEvent('lan', paintNear);
  onEvent('net', () => net.state === 'online' && paintNear());
  onEvent('settings', ({ key }) => key === 'lanVisible' && paintNear());
  onEvent('history', paintRecent);
  onEvent('friends', paintRecent);
  changed();
  return el;
}
