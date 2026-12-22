// Einstellungen: eine Seite, oben Sprungmarken und Suche. Alles gilt sofort.
import { call, isTauri } from '../lib/bridge.js';
import { applyTheme, enter, SPRING, animate, setMotion } from '../lib/motion.js';
import { fmtCode, net, serverUrl } from '../lib/net.js';
import { availableCodecs, codecName, hardwareCodecs } from '../lib/quality.js';
import { cfg, DEFAULT_SETTINGS, emit, logs, onEvent, REPO, save, setProfile, setSetting } from '../lib/store.js';
import { button, confirm, copy, h, icon, iconButton, mount, setText, t, toast } from '../lib/ui.js';
import { checkUpdate, languageDialog, languageName } from './dialogs.js';
import { options, row, seg, swatches, toggleRow } from './parts.js';

const set = (key) => (v) => setSetting(key, v);
const tog = (key, title, extra) => toggleRow(t(title), t(`${title}.hint`), cfg.settings[key], (v) => { setSetting(key, v); extra?.(v); });
const pick = (key, title, opts, change = set(key)) => row(t(title), t(`${title}.hint`), seg(opts, cfg.settings[key], change, t(title)));

export const qualityOptions = (manual = true) => [
  { value: 'auto', title: t('quality.auto'), desc: t('quality.auto.desc'), icon: 'Sparkles' },
  { value: 'gaming', title: t('quality.gaming'), desc: t('quality.gaming.desc'), icon: 'Gamepad2' },
  { value: 'text', title: t('quality.text'), desc: t('quality.text.desc'), icon: 'FileText' },
  { value: 'saver', title: t('quality.saver'), desc: t('quality.saver.desc'), icon: 'Zap' },
  ...(manual ? [{ value: 'manual', title: t('quality.manual'), desc: t('quality.manual.desc'), icon: 'SlidersHorizontal' }] : []),
];

function slider(value, [min, max, step], unit, onchange) {
  const out = h('output', `${value} ${unit}`);
  const input = h('input', { type: 'range', min, max, step, 'aria-label': unit });
  input.value = value;
  const paint = () => {
    input.style.setProperty('--p', `${((input.value - min) / (max - min)) * 100}%`);
    setText(out, `${input.value} ${unit}`);
  };
  input.addEventListener('input', paint);
  input.addEventListener('change', () => onchange(Number(input.value)));
  paint();
  return h('div.range', input, out);
}

const textField = (value, attrs, onsave) => {
  const el = h('input.input', { value, spellcheck: 'false', autocomplete: 'off', ...attrs });
  el.addEventListener('change', () => el.classList.toggle('bad', onsave(el.value.trim(), el) === false));
  el.addEventListener('keydown', (e) => e.key === 'Enter' && el.blur());
  return el;
};

/** Kleine Vorführung neben dem Animationsschalter. */
function motionDemo() {
  const dots = [0, 1, 2, 3].map(() => h('i'));
  const el = h('span.motion-demo', { 'aria-hidden': 'true' }, dots);
  el.play = () => dots.forEach((d, i) => animate(d, [{ transform: 'translateY(16px) scale(.3)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 620, easing: SPRING, delay: i * 70 }));
  return el;
}

export function settingsView() {
  const GROUPS = [
    ['profile', 'UserRound', profile],
    ['look', 'Sparkles', look],
    ['picture', 'MonitorPlay', picture],
    ['access', 'ShieldCheck', access],
    ['watching', 'Eye', watching],
    ['network', 'Globe', network],
    ['system', 'Settings', system],
    ['about', 'Info', about],
  ];
  const sections = GROUPS.map(([id, ic, build]) => {
    const el = h('section.group', { id: `set-${id}` }, h('h2', icon(ic), t(`settings.${id}`)), build());
    return { id, ic, el };
  });

  // --- Sprungmarken und Suche --------------------------------------------------------
  const pill = h('span.nav-bg');
  const chips = sections.map(({ id, ic, el }) => {
    const b = h('button', { type: 'button', onclick: () => jump(el) }, icon(ic, 16), t(`settings.${id}`));
    b.sec = el;
    return b;
  });
  const bar = h('div.chips', pill, chips);
  let current;
  function mark(b) {
    if (b === current || !b) return;
    current = b;
    chips.forEach((c) => (c === b ? c.setAttribute('aria-current', 'true') : c.removeAttribute('aria-current')));
    Object.assign(pill.style, { width: `${b.offsetWidth}px`, height: `${b.offsetHeight}px`, transform: `translate(${b.offsetLeft}px,${b.offsetTop}px)` });
    bar.scrollTo({ left: b.offsetLeft - bar.clientWidth / 2 + b.offsetWidth / 2, behavior: 'smooth' });
  }
  let jumping = 0;
  function jump(sec) {
    jumping = performance.now();
    mark(chips.find((c) => c.sec === sec));
    sec.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  const none = h('p.hint', { hidden: true }, t('settings.search.none'));
  const search = h('input.input', { type: 'search', placeholder: t('settings.search'), 'aria-label': t('settings.search') });
  search.addEventListener('input', () => {
    const q = window.I18n.lower(search.value.trim());
    let hits = 0;
    for (const { el: sec } of sections) {
      let any = 0;
      const all = !q || window.I18n.lower(sec.firstChild.textContent).includes(q);
      for (const r of sec.querySelectorAll('.setting')) {
        if (r.dataset.off) continue;
        const ok = all || window.I18n.lower(r.textContent).includes(q);
        r.hidden = !ok;
        any += ok;
      }
      for (const b of sec.querySelectorAll('.group-box')) b.hidden = ![...b.querySelectorAll('.setting')].some((r) => !r.hidden) && !!b.querySelector('.setting');
      sec.hidden = !any;
      hits += any;
    }
    none.hidden = hits > 0;
  });

  const el = h('div.view', h('div.page',
    h('header.set-head', h('div.set-top', h('h1', t('nav.settings')), h('label.search', icon('Search', 16), search)), bar),
    none, sections.map((s) => s.el)));
  el.addEventListener('scroll', () => {
    if (performance.now() - jumping < 900) return;
    const top = el.getBoundingClientRect().top + 170;
    const end = el.scrollTop + el.clientHeight >= el.scrollHeight - 4;
    const vis = chips.filter((c) => !c.sec.hidden);
    mark(end ? vis.at(-1) : vis.filter((c) => c.sec.getBoundingClientRect().top <= top).at(-1) || vis[0]);
  }, { passive: true });
  el.shown = () => {
    current = null;
    mark(chips[0]);
    el.scrollTop = 0;
    sections.forEach((s, i) => enter(s.el, { y: 22, i }));
  };
  el.jump = (id) => jump(sections.find((s) => s.id === id).el);
  return el;
}

const box = (...rows) => h('div.group-box', rows);

function profile() {
  return box(
    row(t('profile.name'), t('profile.name.hint'), textField(cfg.profile.name, { maxLength: 32, 'aria-label': t('profile.name') }, (v, el) => {
      if (v) setProfile({ name: v });
      else el.value = cfg.profile.name;
    })),
    row(t('profile.color'), t('profile.color.hint'), swatches(cfg.profile.color, (c) => setProfile({ color: c }))));
}

function look() {
  const demo = motionDemo();
  const lang = h('span.value', languageName());
  return box(
    row(t('settings.motion'), t('settings.motion.hint'), h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '8px 16px', alignItems: 'center' } }, demo,
      seg([['full', t('motion.full')], ['soft', t('motion.soft')], ['off', t('motion.off')]], cfg.settings.motion, (v) => {
        setMotion(v);
        setSetting('motion', v);
        demo.play();
      }, t('settings.motion')))),
    row(t('settings.theme'), t('settings.theme.hint'), seg([['light', t('theme.light'), 'Sun'], ['system', t('theme.system'), 'Monitor'], ['dark', t('theme.dark'), 'Moon']], cfg.settings.theme, (v, b) => {
      setSetting('theme', v);
      applyTheme(v, b);
    }, t('settings.theme'))),
    h('button.setting', { type: 'button', 'aria-haspopup': 'dialog', onclick: languageDialog }, h('span.grow', h('b', t('settings.language')), h('small', t('settings.language.hint'))), lang, icon('ChevronRight')),
    tog('sounds', 'settings.sounds'));
}

function picture() {
  const m = cfg.settings.manual;
  const save2 = (k) => (v) => {
    m[k] = v;
    setSetting('manual', m);
  };
  const manual = [
    row(t('video.fps'), t('video.fps.hint'), slider(m.fps, [15, 240, 1], 'FPS', save2('fps'))),
    row(t('video.resolution'), t('video.resolution.hint'), seg([[0, t('video.original')], [1440, '1440p'], [1080, '1080p'], [720, '720p']], m.height, save2('height'), t('video.resolution'))),
    row(t('video.bitrate'), t('video.bitrate.hint'), slider(m.bitrate, [1, 80, 1], 'Mbit/s', save2('bitrate'))),
  ];
  const show = () => manual.forEach((r) => {
    r.hidden = cfg.settings.quality !== 'manual';
    r.dataset.off = r.hidden ? '1' : '';
  });
  const cards = options(qualityOptions(), cfg.settings.quality, (v) => {
    setSetting('quality', v);
    if (v === 'manual') manual.forEach((r, i) => enter(r, { i }));
  }, t('video.quality'));
  onEvent('settings', ({ key }) => {
    if (key !== 'quality') return;
    cards.set(cfg.settings.quality);
    show();
  });
  show();
  const codecs = availableCodecs();
  const codec = row('Codec', t('video.codec.hint'), seg([['auto', t('common.auto')], ...codecs.map((c) => [c, codecName(c)])], cfg.settings.codec, set('codec'), 'Codec'), codecs.length > 3);
  hardwareCodecs('encodingInfo').then((hw) => setText(codec.querySelector('small'), hw.length ? t('video.codec.hw', { list: hw.map(codecName).join(', ') }) : t('video.codec.none')));
  return [
    box(row(t('video.quality'), t('video.quality.hint'), cards, true), manual),
    box(codec, tog('audio', 'video.audio'), tog('previewLive', 'video.preview')),
  ];
}

function access() {
  const mons = h('div');
  call('list_monitors').catch(() => []).then((list = []) => mount(mons, seg([['auto', t('common.auto')], ...list.map((mo, i) => [String(i), `${i + 1} · ${mo.rect.w}×${mo.rect.h}`])], String(cfg.settings.monitor), set('monitor'), t('control.monitor'))));
  const join = seg([['ask', t('policy.ask')], ['friends', t('policy.friends')], ['auto', t('policy.all')]], cfg.settings.joinPolicy, set('joinPolicy'), t('policy.join'));
  const ctl = seg([['ask', t('policy.ask')], ['auto', t('policy.allow')], ['deny', t('policy.nobody')]], cfg.settings.controlPolicy, set('controlPolicy'), t('policy.control'));
  onEvent('settings', ({ key }) => {
    if (key === 'joinPolicy') join.set(cfg.settings.joinPolicy);
    if (key === 'controlPolicy') ctl.set(cfg.settings.controlPolicy);
  });
  return [
    box(
      row(t('policy.join'), t('policy.join.hint'), join),
      row(t('policy.control'), t('policy.control.hint'), ctl),
      tog('clipboard', 'control.clipboard'),
      row(t('control.monitor'), t('control.monitor.hint'), mons)),
    box(
      tog('shareCursors', 'control.shareCursors'),
      pick('cursorNames', 'control.cursorNames', [['full', t('cursorNames.full')], ['initial', t('cursorNames.initial')], ['off', t('cursorNames.off')]])),
    h('div.notice.calm', icon('Shield'), h('p', t('control.brake'), ' ', h('span.keys', h('kbd', t('kbd.ctrl')), h('kbd', 'Shift'), h('kbd', 'X')), ' ', t('control.brake.text'))),
  ];
}

function watching() {
  return box(
    pick('latency', 'settings.latency', [['low', t('latency.low'), 'Zap'], ['smooth', t('latency.smooth'), 'Activity']]),
    tog('remoteCursors', 'settings.cursors'),
    tog('autoRequestControl', 'control.autoRequest'),
    tog('reconnect', 'network.reconnect'),
    tog('diagnostics', 'settings.diagnostics'));
}

function network() {
  const code = h('b.mono', fmtCode(cfg.code));
  onEvent('code', () => setText(code, fmtCode(cfg.code)));
  const turn = (key, label, attrs) => textField(cfg.settings[key], { placeholder: label, 'aria-label': label, ...attrs }, (v) => {
    if (key === 'turnUrl' && v && !/^turns?:\S+$/.test(v)) {
      toast(t('network.turn.bad'), { type: 'warn' });
      return false;
    }
    setSetting(key, v);
    return true;
  });
  return [
    box(
      row(t('network.code'), t('network.code.hint'), h('span', { style: { display: 'flex', alignItems: 'center', gap: '6px' } }, code, iconButton('Copy', t('common.copy'), (e, b) => copy(fmtCode(cfg.code), b)))),
      tog('lanVisible', 'network.lan')),
    box(
      row(t('network.signaling'), t('network.signaling.hint'), textField(cfg.settings.signaling, { placeholder: 'https://peer.example.com', 'aria-label': t('network.signaling') }, (v) => {
        if (!serverUrl(v)) {
          toast(t('net.badServer'), { type: 'warn' });
          return false;
        }
        setSetting('signaling', v);
        net.start();
        toast(t('network.signaling.saved'), { type: 'ok' });
        return true;
      })),
      row(t('network.turn'), t('network.turn.hint'), h('div.form', { style: { gap: '6px', gridTemplateColumns: '2fr 1fr 1fr' } },
        turn('turnUrl', 'turn:example.com:3478'), turn('turnUser', t('network.turn.user')), turn('turnPass', t('network.turn.pass'), { type: 'password' })), true)),
  ];
}

function system() {
  const auto = toggleRow(t('settings.autostart'), t('settings.autostart.hint'), cfg.settings.autostart, async (v) => {
    const now = await call('autostart_set', { enabled: v }).catch((e) => toast(t('settings.autostart.failed', { error: String(e) }), { type: 'error' }));
    setSetting('autostart', now === true);
    auto.set(now === true);
  });
  call('autostart_get').then((v) => auto.set(v)).catch(() => {});
  const act = (title, hint, cls, label, run) => row(t(title), hint && t(hint), button(`${cls}.btn-sm`, '', label, run));
  return [
    box(
      tog('closeToTray', 'settings.tray', (v) => call('set_close_to_tray', { enabled: v }).catch(() => {})),
      auto,
      tog('compat', 'network.compat', async () => {
        if (await confirm({ title: t('network.restart.title'), text: t('network.restart.text'), ok: t('network.restart.ok') })) {
          save();
          setTimeout(() => call('restart'), 400);
        }
      }),
      act('settings.setup', 'settings.setup.hint', 'btn-soft', t('common.open'), () => emit('setup'))),
    box(
      act('data.history', '', 'btn-soft', t('common.delete'), () => {
        cfg.history = [];
        save();
        emit('history');
        toast(t('data.history.done'), { type: 'ok' });
      }),
      act('data.reset', 'data.reset.hint', 'btn-soft', t('common.reset'), async () => {
        if (!(await confirm({ title: t('data.reset.title'), text: t('data.reset.hint'), ok: t('common.reset') }))) return;
        cfg.settings = { ...DEFAULT_SETTINGS, manual: { ...DEFAULT_SETTINGS.manual } };
        save();
        setMotion(cfg.settings.motion);
        applyTheme(cfg.settings.theme);
        Object.keys(DEFAULT_SETTINGS).forEach((key) => emit('settings', { key }));
        call('set_close_to_tray', { enabled: true }).catch(() => {});
        net.start();
        emit('rebuild');
        toast(t('data.reset.done'), { type: 'ok' });
      }),
      act('data.friends', 'data.friends.text', 'btn-danger', t('common.remove'), async () => {
        if (!(await confirm({ title: t('data.friends.title'), text: t('data.friends.text'), ok: t('common.remove'), danger: true }))) return;
        cfg.friends = [];
        save();
        emit('friends');
      })),
  ];
}

function about() {
  const version = h('b', 'Screen-Clean');
  const state = h('small', { role: 'status' });
  call('sys_info').then((i = {}) => setText(state, [t('about.version', { version: i.version || '–' }), i.os, i.arch, i.session].filter(Boolean).join(' · '))).catch(() => {});
  const check = button('btn-soft.btn-sm', 'RefreshCw', t('update.check'), async () => {
    check.busy(true);
    setText(state, t('update.checking'));
    const r = await checkUpdate(true);
    check.busy(false);
    setText(state, t({ none: 'update.upToDate', error: 'update.checkFailed', available: 'update.title' }[r]));
  });
  const list = h('div.log', { role: 'log', tabindex: 0 });
  const line = (l) => h(`div.${l.level}`, h('time', window.I18n.date(new Date(l.ts), { timeStyle: 'medium' })), h('span', l.msg));
  mount(list, logs.slice(-200).map(line));
  onEvent('log', () => {
    if (!list.isConnected) return;
    const stick = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
    list.append(line(logs.at(-1)));
    if (list.childElementCount > 250) list.firstChild.remove();
    if (stick) list.scrollTop = list.scrollHeight;
  });
  const key = (...k) => h('span.keys', k.map((x) => h('kbd', x)));
  return [
    box(
      h('div.setting.wrap', h('img', { src: '/logo.svg', alt: '', width: 44, height: 44 }), h('span.grow', version, state), check,
        button('btn-soft.btn-sm', 'Globe', 'GitHub', () => call('open_url', { url: REPO }).catch(() => {}))),
      isTauri && tog('autoUpdate', 'update.auto'),
      row(t('about.toggleApp'), t('about.toggleApp.hint'), key('Alt', 'Shift', 'S')),
      row(t('about.brake'), t('about.brake.hint'), key(t('kbd.ctrl'), 'Shift', 'X'))),
    box(
      row(t('about.log'), t('about.log.hint'), h('div.btn-row',
        button('btn-soft.btn-sm', 'Copy', t('common.copy'), (e, b) => copy(logs.map((l) => `${new Date(l.ts).toISOString()} [${l.level}] ${l.msg}`).join('\n'), b)),
        button('btn-soft.btn-sm', 'FileText', t('about.openLog'), () => call('log_open').catch((err) => toast(String(err), { type: 'warn' }))))),
      list),
  ];
}
