// Start, Rahmen (Leiste + Seiten) und alles, was überall gilt.
import './vendor/i18n.js';
import './locales/en.js';
import './locales/de.js';
import './locales/tr.js';
import './styles/app.css';

import { call, isTauri, isWeb, on, win } from './lib/bridge.js';
import { keyId, loadSigner } from './lib/crypto.js';
import { host } from './lib/host.js';
import { updateBeacon } from './lib/lan.js';
import { animate, applyTheme, enter, IN, leave, setMotion } from './lib/motion.js';
import { fmtCode, net, newCode } from './lib/net.js';
import { line } from './lib/safe.js';
import { cfg, collect, emit, loadConfig, log, onEvent, setProfile } from './lib/store.js';
import { avatar, button, h, icon, mount, setText, sound, t, toast } from './lib/ui.js';
import { viewer } from './lib/viewer.js';
import { controlRequest, joinRequest, startUpdates } from './views/dialogs.js';
import { friendsView } from './views/friends.js';
import { joinView } from './views/join.js';
import { sessionView } from './views/session.js';
import { settingsView } from './views/settings.js';
import { openSetup } from './views/setup.js';
import { shareView } from './views/share.js';

const I18n = window.I18n;

async function boot() {
  I18n.init();
  // Linux-WebKitGTK ohne WebRTC → Oberfläche im Browser (siehe web.rs)
  if (isTauri && typeof RTCPeerConnection === 'undefined') return browserMode();
  await loadConfig();
  applyTheme(cfg.settings.theme);
  setMotion(cfg.settings.motion);
  if (!cfg.code) cfg.code = newCode(); // gespeichert wird mit dem Profil
  const info = (await call('sys_info').catch(() => null)) || {};
  if (!cfg.profile.name) setProfile({ name: line(info.hostname) || t('setup.defaultName') });
  call('set_close_to_tray', { enabled: cfg.settings.closeToTray }).catch(() => {});

  const me = { pub: cfg.identity.pub, signer: await loadSigner(cfg.identity.jwk) };
  host.init(me);
  viewer.init(me, await keyId(me.pub));
  shell();
  wire();
  net.start();
  startUpdates();
  if (!cfg.setupDone) openSetup();
  log(`Screen-Clean ${info.version || ''} gestartet (${isTauri ? info.os : isWeb ? `${info.os}, Browser-Modus` : 'Browser'})`);
  ready();
  return undefined;
}

/** Fenster erst zeigen, wenn alles gezeichnet ist – kein Aufblitzen. */
async function ready() {
  await Promise.race([document.fonts?.ready, new Promise((r) => setTimeout(r, 600))]);
  call('app_ready').catch(() => {});
}

function browserMode() {
  const start = () => call('web_start').catch((e) => toast(t('browser.failed', { error: String(e) }), { type: 'error' }));
  mount(document.getElementById('app'), h('div.empty', { style: { height: '100%', justifyContent: 'center' } },
    h('img', { src: '/logo.svg', alt: '', width: 72, height: 72 }), h('h1', t('browser.title')), h('p', t('browser.text')), button('btn-primary', 'Globe', t('browser.open'), start)));
  start();
  ready();
}

// --- Rahmen -------------------------------------------------------------------------------
const PAGES = [
  ['share', 'ScreenShare', shareView],
  ['join', 'Link2', joinView],
  ['friends', 'Users', friendsView],
  ['settings', 'Settings', settingsView],
];
const COMPACT = matchMedia('(max-width: 759px)');

function shell() {
  const main = h('main.main');
  const pill = h('span.nav-bg');
  const items = {};
  for (const [id, ic] of PAGES) {
    const badge = h('i.badge', { hidden: true });
    items[id] = h(`button.nav-item${id === 'settings' ? '.push' : ''}`, { type: 'button', 'data-page': id, onclick: () => go(id) }, h('span.nav-ic', icon(ic, 19)), h('span.nav-label'), badge);
    items[id].badge = badge;
  }
  const nav = h('nav.nav', pill, Object.values(items));
  const docks = h('div.dock-slot');
  const me = h('button.me', { type: 'button', onclick: () => go('friends') });
  mount(document.getElementById('app'));
  document.getElementById('app').className = 'app';
  document.getElementById('app').append(h('header.brand', h('img', { src: '/logo.svg', alt: '', width: 32, height: 32 }), h('span', 'Screen-Clean')), nav, docks, me, main);
  const session = sessionView();
  document.getElementById('layers').append(session.el);

  let views = {};
  let subs = [];
  let page = '';
  function build() {
    subs.forEach((off) => off());
    views = {};
    subs = [];
  }
  /** Seiten entstehen erst beim ersten Öffnen. */
  function view(id) {
    if (!views[id]) {
      const [v, off] = collect(PAGES.find((p) => p[0] === id)[2]);
      views[id] = v;
      subs.push(...off);
    }
    return views[id];
  }
  function go(id) {
    if (id === page) return;
    const at = (x) => PAGES.findIndex((p) => p[0] === x);
    const dir = at(id) >= at(page) ? 1 : -1;
    const old = views[page];
    const next = view(id);
    const [x, y] = COMPACT.matches ? [36 * dir, 0] : [0, 36 * dir];
    const first = !page;
    page = id;
    next.getAnimations().forEach((a) => a.cancel());
    main.append(next);
    if (old) {
      old.inert = true;
      animate(old, [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: `translate(${-x * 0.8}px,${-y * 0.8}px) scale(.985)` }], { duration: 180, easing: IN, fill: 'both' }).then(() => {
        old.inert = false;
        // Erst abräumen, dann entfernen: ohne Dokument findet getAnimations() nichts mehr
        if (views[page] !== old) {
          old.getAnimations().forEach((a) => a.cancel());
          old.remove();
        }
        old.hiddenNow?.();
      });
    }
    if (!first) enter(next, { x, y, scale: 0.985 });
    next.shown?.();
    paintNav();
    paintDocks();
  }

  function paintNav() {
    for (const [id, el] of Object.entries(items)) {
      setText(el.querySelector('.nav-label'), t(`nav.${id}`));
      el.title = t(`nav.${id}`);
      id === page ? el.setAttribute('aria-current', 'page') : el.removeAttribute('aria-current');
    }
    const b = items.share.badge;
    const n = host.sharing ? host.viewers.size : host.pending.size;
    b.hidden = !host.sharing && !n;
    b.classList.toggle('live', host.sharing && !n);
    setText(b, n ? String(n) : '');
    const a = items[page];
    if (a) Object.assign(pill.style, { width: `${a.offsetWidth}px`, height: `${a.offsetHeight}px`, transform: `translate(${a.offsetLeft}px,${a.offsetTop}px)` });
  }

  // Laufendes, das gerade nicht zu sehen ist
  const cards = {};
  function dock(id, on, cls, ic, title, sub, run) {
    if (!on) {
      if (cards[id]) leave(cards[id], { y: 14 });
      delete cards[id];
      return;
    }
    if (!cards[id]) {
      cards[id] = h(`button.dock${cls}`, { type: 'button', onclick: (e) => run(e.currentTarget) }, h('span.dock-ic', icon(ic)), h('span.grow', h('b.ellipsis'), h('small.ellipsis')), icon('ChevronRight', 16));
      docks.append(cards[id]);
      enter(cards[id], { y: 24 });
    }
    setText(cards[id].querySelector('b'), title);
    setText(cards[id].querySelector('small'), sub);
  }
  function paintDocks() {
    dock('live', host.sharing && page !== 'share', '.live', 'ScreenShare', t(host.paused ? 'share.paused' : 'share.title.live'), t('dock.viewers', { count: host.viewers.size }), () => go('share'));
    dock('session', viewer.active && !session.isOpen, '', 'MonitorPlay', viewer.host?.name || fmtCode(viewer.code), t(viewer.state === 'live' ? 'side.backToSession' : `session.${viewer.state}`), (el) => { session.open(el); paintDocks(); });
  }
  const paintMe = () => mount(me, avatar(cfg.profile.name, cfg.profile.color, 34, net.state === 'online'), h('span.grow', h('b.ellipsis', cfg.profile.name), h('small.ellipsis', net.state === 'online' ? fmtCode(cfg.code) : t(`status.${net.state}`))));

  function rebuild() {
    const was = page;
    build();
    page = '';
    mount(main);
    go(was || 'share');
    paintMe();
    call('tray_labels', { show: t('tray.show'), stop: t('tray.stop'), quit: t('tray.quit') }).catch(() => {});
  }
  I18n.onChange(rebuild);
  onEvent('rebuild', rebuild);
  onEvent('nav', async ({ to, from }) => {
    if (to === 'session') session.open(from);
    else if (to === 'app') session.close(cards.session);
    else go(to);
    paintDocks();
  });
  ['net', 'profile', 'code'].forEach((e) => onEvent(e, paintMe));
  ['host:changed', 'host:share'].forEach((e) => onEvent(e, () => { paintNav(); paintDocks(); }));
  ['viewer:state', 'viewer:participants'].forEach((e) => onEvent(e, () => setTimeout(paintDocks, 20)));
  new ResizeObserver(() => {
    pill.style.transition = 'none';
    paintNav();
    requestAnimationFrame(() => (pill.style.transition = ''));
  }).observe(nav);
  rebuild();
}

// --- Überall gültig -------------------------------------------------------------------------
function notifyIfHidden(title, body) {
  if (document.hasFocus()) return;
  call('notify', { title, body }).catch(() => {});
  win.attention();
}

function wire() {
  onEvent('host:request', (r) => {
    sound('request');
    notifyIfHidden(t('notify.join.title'), t('notify.join.body', { name: r.name }));
    joinRequest(r);
  });
  onEvent('host:control-request', (v) => {
    sound('request');
    notifyIfHidden(t('notify.control.title'), t('notify.control.body', { name: v.name }));
    controlRequest(v);
  });
  onEvent('host:join', (v) => {
    sound('join');
    toast(t('toast.joined', { name: v.name }), { icon: 'Eye' });
  });
  onEvent('host:leave', (v) => {
    sound('leave');
    toast(t('toast.left', { name: v.name }), { icon: 'LogOut', ms: 2600 });
  });
  let waiting;
  onEvent('host:need-share', () => {
    notifyIfHidden(t('notify.waiting.title'), t('notify.waiting.body'));
    waiting?.();
    waiting = toast(t('toast.waiting'), { icon: 'ScreenShare', ms: 12_000, action: { label: t('share.start'), run: () => host.startShare() } });
  });
  onEvent('host:share', () => {
    waiting?.();
    waiting = null;
  });
  onEvent('host:share-error', (e) => e?.name !== 'NotAllowedError' && toast(t('toast.shareFailed', { error: e?.message || String(e) }), { type: 'error' }));
  onEvent('host:chat', (m) => {
    if (m.from === 'host') return;
    sound('chat');
    notifyIfHidden(m.name, m.text.slice(0, 120));
  });

  on('app:log', ({ level, msg }) => log(msg, level, { fromRust: true }));
  // Notbremse aus Rust (Strg+Shift+X oder Tray)
  on('app:stop', () => {
    const was = host.sharing || viewer.controlling;
    host.emergencyStop();
    if (viewer.controlling) viewer.releaseControl();
    if (was) toast(t('toast.brake'), { type: 'warn', icon: 'Shield' });
  });
  // Beenden: alle sauber verabschieden, damit niemand ins Leere neu verbindet
  on('app:quit', () => {
    host.broadcast({ t: 'host-stop' });
    viewer.leave();
  });
  // Browser-Modus: Tray „Öffnen“ holt dieses Fenster nach vorn statt ein zweites zu öffnen
  on('app:focus', () => window.focus());
  onEvent('setup', openSetup);
  document.addEventListener('visibilitychange', () => emit('visible'));
  document.addEventListener('contextmenu', (e) => !e.target.closest('input, textarea, .selectable, .bubbles, .log') && e.preventDefault());
  updateBeacon();
}

boot().catch((e) => {
  console.error(e);
  document.getElementById('app').textContent = `Startfehler: ${e}`;
  call('app_ready').catch(() => {});
});
