// Einrichtung beim ersten Start – drei Schritte, jederzeit erneut aufrufbar.
import { call } from '../lib/bridge.js';
import { cursorEl } from '../lib/cursors.js';
import { animate, enter, leave } from '../lib/motion.js';
import { fmtCode, net } from '../lib/net.js';
import { codecName, hardwareCodecs } from '../lib/quality.js';
import { cfg, collect, onEvent, save, setProfile, setSetting } from '../lib/store.js';
import { button, copy, h, icon, lock, mount, setText, t } from '../lib/ui.js';
import { languageDialog, languageName } from './dialogs.js';
import { codeTiles, drawnCheck, row, seg, swatches, toggleRow } from './parts.js';

export function openSetup() {
  if (document.querySelector('.setup')) return;
  let step = 0;
  let subs = [];
  const body = h('div.setup-body');
  const dots = h('div.dots', { 'aria-hidden': 'true' }, h('i'), h('i'), h('i'));
  const back = button('btn-quiet', 'ChevronLeft', t('common.back'), () => go(step - 1));
  const next = button('btn-primary.btn-lg', 'ArrowRight', t('common.next'), () => (step === 2 ? finish() : go(step + 1)));
  const root = h('div.setup', { role: 'dialog', 'aria-modal': 'true', 'aria-label': t('settings.setup') }, h('div.setup-card', body, h('div.setup-foot', back, dots, next)));
  document.getElementById('layers').append(root);
  lock();
  enter(root.firstChild, { y: 40, duration: 700 });

  function go(n, slide = true) {
    const dir = n >= step ? 1 : -1;
    step = n;
    subs.forEach((off) => off());
    let content;
    [content, subs] = collect(() => [who, sharing, ready][n]());
    mount(body, content);
    if (slide) [...body.children].forEach((c, i) => enter(c, { x: dir * 44, y: 0, i, duration: 520 }));
    [...dots.children].forEach((d, i) => d.classList.toggle('on', i === n));
    back.style.visibility = n ? '' : 'hidden';
    back.set('ChevronLeft', t('common.back'));
    next.set(n === 2 ? 'Check' : 'ArrowRight', t(n === 2 ? 'setup.finish' : 'common.next'));
  }

  function finish() {
    if (!cfg.profile.name) setProfile({ name: t('setup.defaultName') });
    cfg.setupDone = true;
    save();
    subs.forEach((off) => off());
    offLang();
    leave(root, { scale: 1.04, duration: 260 });
    lock();
  }

  function who() {
    const demo = h('div.cursor-demo', h('span', t('setup.demoHint')));
    let cur;
    let at = [60, 46];
    const paint = () => {
      const n = cursorEl(cfg.profile.name || t('people.you'), cfg.profile.color);
      n.style.transform = `translate(${at[0]}px,${at[1]}px)`;
      cur ? cur.replaceWith(n) : demo.append(n);
      cur = n;
    };
    demo.addEventListener('pointermove', (e) => {
      const r = demo.getBoundingClientRect();
      at = [e.clientX - r.left, e.clientY - r.top];
      cur.style.transform = `translate(${at[0]}px,${at[1]}px)`;
    });
    paint();
    const name = h('input.input', { value: cfg.profile.name, maxLength: 32, placeholder: t('setup.yourName'), 'aria-label': t('setup.yourName') });
    name.addEventListener('input', () => { setProfile({ name: name.value.trim() }); paint(); });
    name.addEventListener('keydown', (e) => e.key === 'Enter' && go(1));
    return [
      h('div.setup-corner', h('img', { src: '/logo.svg', alt: '', width: 58, height: 58 }), button('btn-soft.btn-sm', 'Languages', languageName(), languageDialog)),
      h('div', h('h1', t('setup.welcome')), h('p.lead', t('setup.welcome.lead'))),
      h('label.field', h('span', t('setup.yourName')), name),
      swatches(cfg.profile.color, (c) => { setProfile({ color: c }); paint(); }),
      demo,
    ];
  }

  function sharing() {
    return [
      h('div', h('h1', t('setup.share.title')), h('p.lead', t('setup.share.lead'))),
      h('div.group-box',
        row(t('policy.join'), t('policy.join.hint'), seg([['ask', t('policy.ask')], ['friends', t('policy.friends')], ['auto', t('policy.all')]], cfg.settings.joinPolicy, (v) => setSetting('joinPolicy', v), t('policy.join'))),
        row(t('policy.control'), t('policy.control.hint'), seg([['ask', t('policy.ask')], ['auto', t('policy.allow')], ['deny', t('policy.nobody')]], cfg.settings.controlPolicy, (v) => setSetting('controlPolicy', v), t('policy.control'))),
        toggleRow(t('network.lan'), t('network.lan.hint'), cfg.settings.lanVisible, (v) => setSetting('lanVisible', v)),
        toggleRow(t('settings.tray'), t('settings.tray.hint'), cfg.settings.closeToTray, (v) => { setSetting('closeToTray', v); call('set_close_to_tray', { enabled: v }).catch(() => {}); })),
    ];
  }

  function ready() {
    const tiles = codeTiles(cfg.code);
    onEvent('code', () => tiles.set(cfg.code));
    const checks = h('div.checks');
    runChecks(checks);
    setTimeout(() => tiles.greet(), 60);
    return [
      h('div', h('h1', t('setup.done.title', { name: cfg.profile.name || t('people.you') })), h('p.lead', t('setup.done.lead'))),
      h('div.code-area', tiles, button('btn-soft', 'Copy', t('common.copy'), (e, b) => copy(fmtCode(cfg.code), b))),
      checks,
    ];
  }

  const offLang = window.I18n.onChange(() => go(step, false));
  go(0, false);
}

async function runChecks(list) {
  const add = (ic, title) => {
    const hint = h('small', t('check.running'));
    const mark = h('span', h('span.spin'));
    list.append(h('div.row', icon(ic, 20), h('div.grow', h('b', title), hint), mark));
    return (ok, text) => {
      setText(hint, text);
      const m = ok ? drawnCheck(20) : icon('TriangleAlert', 19);
      m.style.color = ok ? 'var(--ok)' : 'var(--amber)';
      mount(mark, m);
      animate(mark, [{ transform: 'scale(.4)' }, { transform: 'none' }], { duration: 420 });
    };
  };
  const video = add('Cpu', t('check.video'));
  const reach = add('Globe', t('check.reach'));
  const input = add('MousePointer2', t('check.input'));

  if (typeof RTCPeerConnection !== 'function') video(false, t('net.noWebrtc'));
  else {
    const hw = await hardwareCodecs('encodingInfo');
    video(true, hw.length ? t('check.video.hw', { list: hw.map(codecName).join(', ') }) : t('check.video.sw'));
  }
  call('input_check').then(
    (r) => (r === 'wayland' ? input(false, t('check.input.wayland')) : r === 'browser' ? input(false, t('check.input.browser')) : input(true, t('check.input.ok'))),
    (e) => input(false, t('check.input.fail', { error: String(e) })));
  for (let i = 0; i < 40 && net.state !== 'online'; i++) await new Promise((r) => setTimeout(r, 250));
  if (net.state === 'online') reach(true, t('check.online'));
  else reach(false, t(net.error || 'check.offline'));
}
