// „Freunde“: eigenes Profil, gespeicherte Kontakte, Vertrauen.
import { lan } from '../lib/lan.js';
import { keyed, shake } from '../lib/motion.js';
import { fmtCode, net, parseCode } from '../lib/net.js';
import { cfg, onEvent, removeFriend, upsertFriend } from '../lib/store.js';
import { avatar, button, codeAvatar, confirm, copy, dialog, dialogHead, h, icon, iconButton, mount, setText, t, toast } from '../lib/ui.js';
import { connect } from './actions.js';
import { counter, empty, head, toggleRow } from './parts.js';

export function friendDialog(friend) {
  const code = h('input.input.mono', { value: friend ? fmtCode(friend.code) : '', maxLength: 7, placeholder: 'K7P-29Q', autocomplete: 'off', spellcheck: 'false', readOnly: !!friend, 'aria-label': t('friend.code.label') });
  const name = h('input.input', { value: friend?.name || '', maxLength: 32, placeholder: t('friend.name.label'), 'aria-label': t('friend.name.label') });
  let trusted = !!friend?.trusted;
  dialog({
    label: t(friend ? 'friend.edit' : 'friend.add.title'),
    focus: friend ? 'input:not([readonly])' : 'input',
    body: (close) => {
      const save = (e) => {
        e.preventDefault();
        const c = parseCode(code.value);
        if (!c || c === cfg.code) {
          shake(code);
          code.classList.add('bad');
          return toast(t(c ? 'join.ownCode' : 'friend.invalidCode'), { type: 'warn' });
        }
        upsertFriend(c, name.value.trim(), { trusted });
        toast(t('friend.saved'), { type: 'ok' });
        return close();
      };
      return [
        dialogHead(t(friend ? 'friend.edit' : 'friend.add.title'), friend ? '' : t('friend.add.text'), friend ? codeAvatar(friend.code, friend.name, 46) : h('span.dialog-ic', icon('UserPlus', 22)), close),
        h('form.form', { onsubmit: save },
          h('label.field', h('span', t('friend.code')), code),
          h('label.field', h('span', t('friend.name')), name),
          friend && h('div.group-box', toggleRow(t('friend.trust'), t(friend.key ? 'friend.trust.hint' : 'friend.trust.later'), trusted, (v) => (trusted = v))),
          h('div.btn-row.end',
            friend && button('btn-danger', 'Trash2', t('common.remove'), async () => {
              close();
              if (await confirm({ title: t('friend.remove.title', { name: friend.name }), text: t('friend.remove.text'), ok: t('common.remove'), danger: true })) removeFriend(friend.code);
            }),
            h('button.btn.btn-primary', { type: 'submit' }, t(friend ? 'common.save' : 'friend.add')))),
      ];
    },
  });
}

export function friendsView() {
  const me = h('section.profile');
  function paintMe() {
    const on = net.state === 'online';
    mount(me, avatar(cfg.profile.name, cfg.profile.color, 66, on),
      h('div.grow', h('h1', cfg.profile.name), h(`span.status.${on ? 'ok' : 'wait'}`, h('i'), t(`status.${net.state}`))),
      h('span.code-mini', { style: { paddingBlock: '4px', fontSize: '1.0625rem' } }, h('span', fmtCode(cfg.code)), iconButton('Copy', t('share.copyCode'), (e, b) => copy(fmtCode(cfg.code), b))));
  }

  const count = counter();
  const list = h('div.list');
  const add = () => button('btn-soft.btn-sm', 'UserPlus', t('friend.add'), () => friendDialog());
  const none = empty('Users', t('join.friends.empty'), t('join.friends.empty.hint'), button('btn-primary', 'UserPlus', t('friend.add'), () => friendDialog()));
  const setList = keyed(list, (f) => f.code, (first) => {
    let f = first;
    const name = h('b.ellipsis');
    const sub = h('small.with-ic');
    const face = h('span');
    const node = h('div.row', h('button.row-main', { type: 'button', onclick: (e) => connect(f.code, e.currentTarget) }, face, h('span.grow', name, sub)),
      iconButton('Pencil', t('friend.edit'), () => friendDialog(f)),
      iconButton('ArrowRight', t('join.connect'), (e, b) => connect(f.code, b), '.accent'));
    let key = '';
    node.update = (next) => {
      f = next;
      const near = lan.get(f.code);
      const now = [f.name, f.code, !!near, near?.sharing, f.trusted].join('|');
      if (now === key) return;
      key = now;
      mount(face, codeAvatar(f.code, f.name, 44, near ? true : undefined));
      setText(name, f.name);
      sub.className = `with-ic${near?.sharing ? ' tone-wait' : near ? ' tone-ok' : ''}`;
      mount(sub, f.trusted && icon('ShieldCheck', 13), `${fmtCode(f.code)}${near ? ` · ${t(near.sharing ? 'friend.sharingNow' : 'friend.near')}` : f.trusted ? ` · ${t('friend.trusted')}` : ''}`);
    };
    node.update(f);
    return node;
  });
  function paint() {
    setList(cfg.friends);
    count.set(cfg.friends.length);
    none.hidden = cfg.friends.length > 0;
  }
  const el = h('div.view', h('div.page', me, h('section.block', head(t('nav.friends'), count, add()), none, list),
    h('div.notice.calm', icon('ShieldCheck'), h('p', t('friend.keys')))));
  el.shown = () => {
    paintMe();
    paint();
  };
  onEvent('friends', paint);
  onEvent('lan', paint);
  ['net', 'profile', 'code'].forEach((e) => onEvent(e, paintMe));
  return el;
}
