// Chat für Host und Zuschauer: Blasen, Reaktionen, Eingabe.
import { call } from '../lib/bridge.js';
import { enter } from '../lib/motion.js';
import { REACTIONS } from '../lib/safe.js';
import { onEvent } from '../lib/store.js';
import { h, icon, linkify, mount, t } from '../lib/ui.js';
import { empty } from './parts.js';

export function chatPanel({ messages, send, react, mine, event }) {
  const list = h('div.bubbles', { role: 'log', 'aria-label': t('chat.title') });
  const input = h('textarea.input', { rows: 1, maxLength: 1000, placeholder: t('chat.message'), 'aria-label': t('chat.message') });
  const submit = () => {
    if (!input.value.trim()) return;
    send(input.value);
    input.value = '';
    grow();
  };
  const grow = () => {
    input.style.height = 'auto';
    input.style.height = `${input.scrollHeight + 2}px`;
  };
  input.addEventListener('input', grow);
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      submit();
    }
  });
  let last = null;
  const bubble = (m) => {
    const joined = last && last.from === m.from && m.ts - last.ts < 180_000;
    last = m;
    return h(`div.bubble.${mine(m) ? 'out' : 'in'}${joined ? '.joined' : ''}`, { style: { '--c': m.color } },
      h('span.who', m.name),
      h('p', linkify(m.text, (url) => call('open_url', { url }).catch(() => {}))),
      h('time', window.I18n.date(new Date(m.ts), { timeStyle: 'short' })));
  };
  const el = h('div.chat', list,
    h('div.reacts', REACTIONS.map((e) => h('button', { type: 'button', 'aria-label': t('chat.reaction', { emoji: e }), onclick: () => react(e) }, e))),
    h('form.writer', { onsubmit: (e) => { e.preventDefault(); submit(); } }, input,
      h('button.send', { type: 'submit', 'aria-label': t('chat.send') }, icon('Send'))));
  el.refresh = () => {
    last = null;
    const all = messages();
    mount(list, all.length ? all.map(bubble) : empty('MessageCircle', t('chat.empty'), t('chat.empty.hint')));
    list.scrollTop = list.scrollHeight;
  };
  el.focusInput = () => input.focus({ preventScroll: true });
  onEvent(event, (m) => {
    if (!m || messages().length < 2) return el.refresh();
    const stick = mine(m) || list.scrollHeight - list.scrollTop - list.clientHeight < 90;
    const b = bubble(m);
    list.append(b);
    if (list.childElementCount > 220) list.firstChild.remove();
    enter(b, { x: mine(m) ? 24 : -24, y: 8, scale: 0.9 });
    if (stick) list.scrollTop = list.scrollHeight;
    return undefined;
  });
  el.refresh();
  return el;
}
