// Zuschauen und Steuern: Bild, Cursor, Eingaben, Chat, Messwerte.
import { on as listen, win } from '../lib/bridge.js';
import { cursorLabel, cursorLayer, floatReaction } from '../lib/cursors.js';
import { animate, enter, keyed, leave, pop, reveal } from '../lib/motion.js';
import { fmtCode } from '../lib/net.js';
import { codecName } from '../lib/quality.js';
import { cfg, emit, onEvent, setSetting, upsertFriend } from '../lib/store.js';
import { fmtRate } from '../lib/stats.js';
import { avatar, button, h, icon, iconButton, lock, mount, setText, sound, svg, t, toast } from '../lib/ui.js';
import { viewer } from '../lib/viewer.js';
import { chatPanel } from './chat.js';
import { seal, seg, sonar } from './parts.js';

const MODS = new Set(['Control', 'Shift', 'Alt', 'Meta', 'AltGraph', 'OS']);
const COMBOS = [
  ['combo.taskmgr', ['Control', 'Shift', 'Escape'], () => [t('kbd.ctrl'), 'Shift', 'Esc']],
  ['combo.start', ['Meta'], () => ['Win']],
  ['combo.switch', ['Alt', 'Tab'], () => ['Alt', 'Tab']],
  ['combo.desktop', ['Meta', 'd'], () => ['Win', 'D']],
  ['combo.close', ['Alt', 'F4'], () => ['Alt', 'F4']],
  ['combo.screenshot', ['PrintScreen'], () => [t('kbd.print')]],
];
const RAW = 'onpointerrawupdate' in window ? 'pointerrawupdate' : 'pointermove';

export function sessionView() {
  const video = h('video', { autoplay: true, playsInline: true, muted: true, disablePictureInPicture: true });
  const audio = h('audio', { autoplay: true });
  const cursors = h('div.layer');
  const reacts = h('div.layer');
  const msg = h('div.s-msg');
  const stage = h('div.stage', { tabindex: 0, 'aria-label': t('session.stage') }, video, cursors, reacts);
  const dock = h('div.s-dock');
  const handle = h('button.s-handle', { type: 'button', 'aria-label': t('session.showBar') });
  const hud = h('div.hud', { hidden: true });
  const panel = h('aside.s-panel', { hidden: true });
  const el = h('section.session.dark', { hidden: true, 'aria-label': t('session.stage') }, stage, audio, msg, hud, handle, dock, panel);

  // --- Geometrie: das Bild füllt die Bühne nicht immer ganz aus -----------------------------
  let rect = { left: 0, top: 0, width: 1, height: 1 };
  function fit() {
    const s = stage.getBoundingClientRect();
    const vw = video.videoWidth || 16;
    const vh = video.videoHeight || 9;
    const k = Math.min(s.width / vw, s.height / vh);
    const [width, height] = [vw * k, vh * k];
    rect = { left: s.left + (s.width - width) / 2, top: s.top + (s.height - height) / 2, width, height };
    for (const l of [cursors, reacts]) Object.assign(l.style, { left: `${rect.left - s.left}px`, top: `${rect.top - s.top}px`, width: `${width}px`, height: `${height}px` });
  }
  new ResizeObserver(fit).observe(stage);
  video.addEventListener('resize', fit);
  const norm = (e) => {
    const x = (e.clientX - rect.left) / rect.width;
    const y = (e.clientY - rect.top) / rect.height;
    return x >= 0 && x <= 1 && y >= 0 && y <= 1 && video.videoWidth ? [+x.toFixed(5), +y.toFixed(5)] : null;
  };

  // --- Maus -----------------------------------------------------------------------------------
  let inside = false;
  const captured = () => document.pointerLockElement === stage;
  function onMove(e) {
    if (captured()) return viewer.moveBy(e.movementX, e.movementY);
    const p = norm(e);
    if (p) viewer.move(...p);
    else if (inside) viewer.move(null);
    if (inside !== !!p) {
      inside = !!p;
      paintPointer();
    }
    return undefined;
  }
  stage.addEventListener(RAW, onMove);
  stage.addEventListener('pointermove', () => viewer.controlling || wake());
  stage.addEventListener('pointerleave', () => {
    if (inside) viewer.move(null);
    inside = false;
  });
  // Knöpfe als Unterschied zum letzten Stand: so fehlt auch keiner, wenn mehrere zugleich gedrückt sind
  const BITS = [[1, 0], [2, 2], [4, 1], [8, 3], [16, 4]];
  let held = 0;
  function buttons(e, first = []) {
    const now = e.type === 'pointercancel' ? 0 : e.buttons;
    const diff = now ^ held;
    if (!diff) return;
    held = now;
    viewer.input(...first, ...BITS.filter(([bit]) => diff & bit).map(([bit, b]) => ({ k: 'btn', b, down: !!(now & bit) })));
  }
  stage.addEventListener('pointerdown', (e) => {
    stage.focus({ preventScroll: true });
    closeMenu();
    if (!viewer.controlling) return;
    e.preventDefault();
    if (game && !captured()) return void capture();
    const p = captured() ? null : norm(e);
    if (!captured() && !p) return;
    if (!captured()) stage.setPointerCapture(e.pointerId);
    tuck();
    // Der Klick sitzt genau dort, wo der eigene Zeiger steht
    buttons(e, p ? [{ k: 'move', x: p[0], y: p[1] }] : []);
  });
  for (const ev of ['pointermove', 'pointerup', 'pointercancel']) {
    stage.addEventListener(ev, (e) => {
      if (!viewer.controlling) {
        held = 0;
        return;
      }
      if (held || ev !== 'pointermove') buttons(e, ev === 'pointerup' && !captured() && norm(e) ? [{ k: 'move', x: norm(e)[0], y: norm(e)[1] }] : []);
    });
  }
  for (const ev of ['contextmenu', 'auxclick', 'dragstart']) stage.addEventListener(ev, (e) => viewer.controlling && e.preventDefault());
  stage.addEventListener('wheel', (e) => {
    if (!viewer.controlling) return;
    e.preventDefault();
    const f = [100, 3, 1][e.deltaMode];
    viewer.input({ k: 'wheel', dx: +(e.deltaX / f).toFixed(3), dy: +(e.deltaY / f).toFixed(3) });
  }, { passive: false });

  /** Eigener Zeiger ohne Verzögerung, in der Form, die er beim Host gerade hat. */
  function paintPointer() {
    stage.style.cursor = !viewer.controlling ? '' : viewer.pointerInVideo && inside ? 'none' : inside ? viewer.shape : 'default';
  }

  // --- Spielmodus: Maus einfangen, Tasten nach Lage statt nach Zeichen ---------------------------
  let game = false;
  async function capture() {
    try {
      await stage.requestPointerLock({ unadjustedMovement: true });
    } catch {
      try {
        await stage.requestPointerLock();
      } catch {
        toast(t('session.game.failed'), { type: 'warn' });
      }
    }
  }
  function setGame(on) {
    game = on;
    if (on && viewer.controlling) capture();
    else if (captured()) document.exitPointerLock();
  }
  document.addEventListener('pointerlockchange', () => {
    if (captured()) {
      viewer.startCapture();
      tip([t('session.game.on'), ' ', h('kbd', 'Esc')]);
    } else if (game && viewer.controlling) {
      releaseKeys();
      tip([t('session.game.click')]);
    }
  });

  // --- Tastatur ------------------------------------------------------------------------------------
  let meta = false; // Windows-Taste kommt aus dem System-Hook, nicht vom Browser
  let last = [false, false, false, false];
  const scans = new Set();
  const mods = (e) => {
    const altgr = e.getModifierState('AltGraph');
    return (last = [e.ctrlKey && !altgr, e.shiftKey, e.altKey && !altgr, e.metaKey || meta]);
  };
  function releaseKeys() {
    scans.forEach((c) => viewer.input({ k: 'scan', c, down: false }));
    scans.clear();
    meta = false;
    last = [false, false, false, false];
    viewer.input({ k: 'mods', m: last });
  }
  function onKey(e, down) {
    if (!viewer.controlling || el.hidden) return undefined;
    e.preventDefault();
    if (captured()) {
      if (e.repeat || !e.code) return undefined;
      down ? scans.add(e.code) : scans.delete(e.code);
      return viewer.input({ k: 'scan', c: e.code, down });
    }
    const m = mods(e);
    if (MODS.has(e.key)) return viewer.input({ k: 'mods', m });
    if (e.key === 'Dead' || e.key === 'Unidentified' || e.isComposing) return undefined;
    const short = m[0] || m[2] || m[3];
    const letter = /^[a-z0-9 ]$/i.test(e.key);
    // Umlaute, Sonderzeichen, Feststelltaste: als Text – unabhängig vom Tastaturlayout drüben
    if (e.key.length === 1 && !short && (!letter || (/[A-Z]/.test(e.key) && !e.shiftKey))) return down ? viewer.input({ k: 'text', s: e.key }) : undefined;
    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    const ev = { k: 'key', key, down, m };
    if (down && m[0] && !m[2] && (key === 'c' || key === 'x')) viewer.copiedAt = performance.now();
    if (down && !e.repeat && m[0] && !m[2] && key === 'v') return viewer.pasteThen(ev);
    return viewer.input(ev);
  }
  stage.addEventListener('keydown', (e) => onKey(e, true));
  stage.addEventListener('keyup', (e) => onKey(e, false));
  stage.addEventListener('blur', () => viewer.controlling && releaseKeys());
  // Windows-Taste, Alt+Tab & Co.: fängt der Rust-Teil ab, bevor Windows sie selbst nutzt
  listen('sys:key', ({ key, down }) => {
    if (!viewer.controlling || document.activeElement !== stage) return;
    if (key === 'Meta') {
      meta = down;
      last = [last[0], last[1], last[2], down];
      viewer.input({ k: 'mods', m: last });
    } else viewer.input({ k: 'key', key, down, m: last });
  });
  addEventListener('keydown', (e) => {
    if (el.hidden || viewer.controlling || e.target.closest?.('input, textarea')) return;
    if (e.key === 'F11' || (e.key === 'Escape' && full)) {
      e.preventDefault();
      setFull(!full);
    }
  });

  // --- Fremde Cursor ---------------------------------------------------------------------------------
  const sync = cursorLayer(cursors);
  function paintCursors() {
    const list = [];
    // Liegt das Overlay des Hosts im Bild (Linux), sind sie dort schon zu sehen
    if (cfg.settings.remoteCursors && !viewer.overlayInCapture) {
      for (const p of viewer.list) {
        const c = viewer.cursors.get(p.id);
        if (c) list.push({ id: p.id, ...c, name: cursorLabel(p.name, viewer.cursorNames), color: p.color });
      }
    }
    if (viewer.hostCursor && !viewer.pointerInVideo && viewer.host) list.push({ id: 'host', ...viewer.hostCursor, name: viewer.host.name, color: viewer.host.color });
    sync(list);
  }

  // --- Leiste ------------------------------------------------------------------------------------------
  let hideTimer;
  const busy = () => dock.matches(':hover, :focus-within') || !!menu;
  function wake() {
    el.classList.remove('tucked');
    clearTimeout(hideTimer);
    hideTimer = setTimeout(tuck, viewer.controlling ? 1400 : 2600);
  }
  function tuck() {
    clearTimeout(hideTimer);
    if (viewer.state !== 'live' || !viewer.stream || busy()) return;
    el.classList.add('tucked');
    if (!viewer.controlling) return;
    stage.focus({ preventScroll: true });
  }
  handle.addEventListener('pointerenter', wake);
  handle.addEventListener('click', wake);
  dock.addEventListener('pointerleave', () => {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      if (dock.contains(document.activeElement)) stage.focus({ preventScroll: true });
      tuck();
    }, 900);
  });

  const face = h('span');
  const name = h('b.ellipsis');
  const sub = h('small');
  const lockIcon = seal('open', 15);
  const subText = h('span');
  sub.append(lockIcon, subText);
  const ctl = button('btn-primary', 'Gamepad2', t('session.control'), () => (viewer.controlling ? viewer.releaseControl() : viewer.requestControl()));
  const unreadBadge = h('i.badge', { hidden: true });
  const chatBtn = iconButton('MessageCircle', t('chat.title'), () => openPanel('chat'));
  const peopleBtn = iconButton('Users', t('share.people'), () => openPanel('people'));
  const fullBtn = iconButton('Maximize', t('session.fullscreen'), () => setFull(!full));
  const moreBtn = iconButton('SlidersHorizontal', t('session.more'), () => (menu ? closeMenu() : openMenu()));
  const sep = h('span.sep');
  const liveOnly = [ctl, sep, h('span.with-badge', chatBtn, unreadBadge), peopleBtn, moreBtn];
  dock.append(iconButton('ChevronLeft', t('session.backToApp'), () => emit('nav', { to: 'app' })),
    h('span.s-host', face, h('span', { style: { minWidth: 0 } }, name, sub)), ...liveOnly, fullBtn, iconButton('LogOut', t('session.leave'), leaveNow, '.leave'));

  let faceKey = '';
  function statusText() {
    const s = viewer.stats;
    if (viewer.state !== 'live') return t(`session.${viewer.state}`);
    if (viewer.controlling) return s?.ping != null ? `${t('session.youControl')} · ${s.ping} ms` : t('session.youControl');
    return viewer.sharing && s?.fps ? `${s.fps} FPS · ${s.ping ?? '–'} ms` : t('session.connected');
  }
  function paintDock() {
    const live = viewer.state === 'live';
    const who = viewer.host?.name || fmtCode(viewer.code);
    const key = `${who}|${viewer.host?.color}`;
    if (key !== faceKey) {
      faceKey = key;
      mount(face, avatar(who, viewer.host?.color || '#66666d', 34));
      setText(name, who);
    }
    setText(subText, statusText());
    lockIcon.set(viewer.link?.ready ? 'closed' : 'open');
    liveOnly.forEach((x) => (x.hidden = !live));
    ctl.hidden = !live || !viewer.sharing;
    ctl.classList.toggle('on', viewer.controlling);
    ctl.disabled = viewer.ctlPending;
    ctl.set(viewer.controlling ? 'X' : 'Gamepad2', t(viewer.controlling ? 'session.release' : viewer.ctlPending ? 'session.requested' : 'session.control'));
    chatBtn.classList.toggle('on', !panel.hidden && tab === 'chat');
    peopleBtn.classList.toggle('on', !panel.hidden && tab === 'people');
    unreadBadge.hidden = !unread;
    setText(unreadBadge, unread > 9 ? '9+' : String(unread));
  }

  // --- Menü ----------------------------------------------------------------------------------------------
  let menu = null;
  let volume = 1;
  function openMenu() {
    const item = (ic, label, hint, run, end) => h('button.pop-item', { type: 'button', onclick: run }, icon(ic, 17), h('span', label, hint && h('small', hint)), end);
    const flip = (ic, label, hint, on, run) => {
      const b = item(ic, label, hint, () => {
        const v = b.getAttribute('aria-checked') !== 'true';
        b.setAttribute('aria-checked', String(v));
        run(v);
      }, h('span.switch'));
      b.setAttribute('role', 'switch');
      b.setAttribute('aria-checked', String(on));
      return b;
    };
    const vol = h('input', { type: 'range', min: 0, max: 1, step: 0.01, 'aria-label': t('session.volume') });
    vol.value = volume;
    const volIcon = iconButton('Volume2', t('session.mute'), () => { vol.value = Number(vol.value) ? 0 : 1; setVol(); });
    const setVol = () => {
      volume = Number(vol.value);
      audio.volume = volume;
      audio.play().catch(() => {});
      vol.style.setProperty('--p', `${volume * 100}%`);
      volIcon.set(volume ? 'Volume2' : 'VolumeX');
    };
    vol.addEventListener('input', setVol);
    setVol();
    const known = cfg.friends.some((f) => f.code === viewer.code);
    menu = h('div.popover',
      viewer.audio && [h('h4', t('session.volume')), h('div.volume', volIcon, vol)],
      flip('Gamepad2', t('session.game'), t('session.game.hint'), game, setGame),
      flip('Activity', t('session.diagnostics'), '', cfg.settings.diagnostics, (v) => setSetting('diagnostics', v)),
      !known && item('UserPlus', t('people.saveFriend'), '', () => {
        upsertFriend(viewer.code, viewer.host?.name, { key: viewer.link?.peer?.key || '' });
        toast(t('session.savedToast', { name: viewer.host?.name || '' }), { type: 'ok' });
        closeMenu();
      }),
      viewer.controlling && [h('h4', t('session.keys')), COMBOS.map(([label, keys, kb]) => h('button.pop-item', { type: 'button', onclick: () => { viewer.input({ k: 'combo', keys }); closeMenu(); } }, h('span', t(label)), h('span.keys', { style: { flex: 'none' } }, kb().map((k) => h('kbd', k)))))]);
    dock.append(menu);
    moreBtn.classList.add('on');
    pop(menu, { duration: 380 });
  }
  function closeMenu() {
    if (!menu) return;
    leave(menu, { y: -8 });
    menu = null;
    moreBtn.classList.remove('on');
  }
  document.addEventListener('pointerdown', (e) => menu && !menu.contains(e.target) && !moreBtn.contains(e.target) && closeMenu());

  function leaveNow() {
    viewer.leave();
    emit('nav', { to: 'app' });
  }

  let full = false;
  function setFull(on) {
    if (full === on) return;
    full = on;
    fullBtn.set(on ? 'Minimize' : 'Maximize');
    win.fullscreen(on).catch(() => {});
  }

  let tipEl;
  function tip(content) {
    tipEl?.remove();
    const x = (tipEl = h('div.s-tip', content));
    el.append(x);
    animate(x, [{ opacity: 0, transform: 'translate(-50%,16px)' }, { opacity: 1, transform: 'translate(-50%,0)' }]);
    setTimeout(() => animate(x, [{ opacity: 1 }, { opacity: 0 }], { duration: 240, fill: 'forwards' }).then(() => x.remove()), 3600);
  }

  // --- Seitenleiste: Chat, Personen ---------------------------------------------------------------------------
  let tab = 'chat';
  let unread = 0;
  const chat = chatPanel({
    messages: () => viewer.chat,
    send: (x) => viewer.sendChat(x),
    react: (e) => viewer.react(e),
    mine: (m) => m?.from === viewer.id,
    event: 'viewer:chat',
  });
  const list = h('div.list');
  const safety = h('div.sas.safety', seal('closed', 30), h('span', h('small', t('sas.title')), h('b')));
  const people = h('div', { style: { overflowY: 'auto' } }, list, safety, h('p.hint', { style: { padding: '10px 6px' } }, t('sas.hint')));
  const setList = keyed(list, (p) => p.id, (first) => {
    const small = h('small.num');
    const node = h('div.row', avatar(first.name, first.color, 38), h('div.grow', h('b.ellipsis', first.name), small));
    node.update = (p) => {
      small.classList.toggle('tone-wait', p.ctl);
      setText(small, [p.id === 'host' ? t('people.hostSharing') : p.ctl ? t('people.controls') : t('people.watching'), p.id === viewer.id && t('people.you'), p.rtt != null && `${p.rtt} ms`].filter(Boolean).join(' · '));
    };
    node.update(first);
    return node;
  });
  const tabs = seg([['chat', t('chat.title')], ['people', t('share.people')]], tab, (v) => { tab = v; paintPanel(); paintDock(); }, t('share.people'));
  const panelBody = h('div', { style: { minHeight: 0, display: 'grid' } });
  panel.append(h('div.panel-head', tabs, iconButton('X', t('common.close'), () => openPanel(tab))), panelBody);
  function openPanel(next) {
    closeMenu();
    const close = !panel.hidden && tab === next;
    tab = next;
    tabs.set(next);
    if (close) {
      el.classList.remove('with-panel');
      animate(panel, [{ transform: 'none', opacity: 1 }, { transform: 'translateX(40px)', opacity: 0 }], { duration: 200 }).then(() => {
        panel.hidden = !el.classList.contains('with-panel');
        paintDock();
      });
      stage.focus({ preventScroll: true });
    } else if (panel.hidden) {
      panel.hidden = false;
      el.classList.add('with-panel');
      enter(panel, { x: 70, y: 0, duration: 520 });
    }
    paintPanel();
    paintDock();
    if (!close && tab === 'chat') chat.focusInput();
  }
  function paintPanel() {
    if (panel.hidden) return;
    if (tab === 'chat') unread = 0;
    const want = tab === 'chat' ? chat : people;
    if (panelBody.firstChild !== want) {
      mount(panelBody, want);
      if (tab === 'chat') chat.refresh();
    }
    if (tab !== 'people') return;
    setList([...(viewer.host ? [{ id: 'host', ...viewer.host }] : []), ...viewer.list]);
    setText(safety.querySelector('b'), viewer.sas || '–');
  }

  // --- Messwerte ---------------------------------------------------------------------------------------------------
  const HUD = [
    ['FPS', (s) => s.fps], ['hud.resolution', (s) => (s.width ? `${s.width}×${s.height}` : '–')], ['hud.bitrate', (s) => fmtRate(s.kbps)],
    ['Ping', (s) => (s.ping != null ? `${s.ping} ms` : '–')], ['hud.buffer', (s) => (s.delay != null ? `${s.delay} ms` : '–')], ['hud.loss', (s) => `${s.loss.toFixed(1)} %`],
    ['Codec', (s) => (s.codec ? `${codecName(s.codec)} · ${t(s.hw ? 'hud.gpu' : 'hud.cpu')}` : '–')], ['hud.route', (s) => (s.route ? t(`route.${s.route}`) : '–')],
  ];
  const values = HUD.map(() => h('dd'));
  const line = svg('polyline', {});
  hud.append(h('dl', HUD.map(([k], i) => [h('dt', k.includes('.') ? t(k) : k), values[i]])), svg('svg', { viewBox: '0 0 120 32', preserveAspectRatio: 'none', 'aria-hidden': 'true' }, line));
  const hist = [];
  function paintHud() {
    const s = viewer.stats;
    hud.hidden = !cfg.settings.diagnostics || !s;
    if (hud.hidden) return;
    HUD.forEach(([, f], i) => setText(values[i], String(f(s))));
    hist.push(s.fps);
    if (hist.length > 40) hist.shift();
    const max = Math.max(30, ...hist);
    line.setAttribute('points', hist.map((v, i) => `${(i / 39) * 120},${31 - (v / max) * 29}`).join(' '));
  }

  // --- Meldungen in der Mitte ------------------------------------------------------------------------------------------
  let msgKey = '';
  let count;
  const waitSeal = seal('open', 42);
  const waves = sonar('X');
  waves.lastChild.replaceChildren(waitSeal);
  function paintMsg() {
    const { state: s, info } = viewer;
    const who = viewer.host?.name || fmtCode(viewer.code);
    const key = s === 'live' ? (!viewer.sharing ? 'idle' : !viewer.stream ? 'starting' : viewer.paused ? 'paused' : '') : s;
    el.dataset.state = s;
    el.classList.toggle('paused', key === 'paused');
    el.classList.toggle('no-picture', key === 'idle' || key === 'starting');
    waitSeal.set(s === 'connecting' ? 'open' : s === 'waiting' ? 'closed' : s === 'live' ? 'done' : 'open');
    const id = `${key}|${info.reason || ''}|${info.attempt || ''}|${who}|${viewer.sas}`;
    if (id === msgKey) return;
    const same = msgKey.split('|')[0] === key;
    msgKey = id;
    clearInterval(count);
    if (!key) {
      const old = msg.firstChild;
      if (old) leave(old, { scale: 1.06, duration: 260 });
      return;
    }
    const cancel = () => button('btn-soft', '', t('common.cancel'), leaveNow);
    const badge = (ic, bad) => h(`span.dialog-ic${bad ? '.bad' : ''}`, icon(ic, 32));
    const sas = viewer.sas && h('div.sas', seal('closed', 30), h('span', h('small', t('sas.title')), h('b', viewer.sas)));
    const text = h('p');
    let content;
    if (key === 'connecting') content = [waves, h('h2', t('session.msg.connecting', { code: fmtCode(viewer.code) })), h('p', t('session.msg.connecting.text')), h('div.btn-row', cancel())];
    else if (key === 'waiting') content = [waves, h('h2', t('session.msg.waiting')), h('p', t('session.msg.waiting.text')), sas, h('p.hint', t('sas.hint')), h('div.btn-row', cancel())];
    else if (key === 'reconnecting') {
      const tick = () => {
        const left = Math.max(0, Math.ceil((info.at - Date.now()) / 1000));
        setText(text, t(left ? 'session.msg.retryIn' : 'session.msg.retryNow', { reason: t(info.reason), seconds: left, attempt: info.attempt, max: info.max }));
      };
      tick();
      count = setInterval(tick, 500);
      content = [waves, h('h2', t('session.msg.interrupted')), text, h('div.btn-row', cancel(), button('btn-primary', 'RefreshCw', t('session.tryNow'), () => viewer.retryNow()))];
    } else if (key === 'ended') {
      const { code } = viewer;
      const close = button('btn-soft', '', t('common.close'), () => { viewer.setState('idle'); emit('nav', { to: 'app' }); });
      const again = (run) => () => { const err = run(); if (err) toast(t(err), { type: 'warn' }); };
      content = info.reason === 'reason.keyChanged'
        ? [badge('ShieldAlert', true), h('h2', t('session.key.title')), h('p', t('session.key.text')), h('div.btn-row', close, button('btn-danger', 'ShieldCheck', t('session.key.trust'), again(() => viewer.trustNewKey())))]
        : [badge('X', true), h('h2', t('session.msg.ended')), h('p', t(info.reason, { detail: info.detail ? t(info.detail) : '' })), h('div.btn-row', close, button('btn-primary', 'RefreshCw', t('session.reconnect'), again(() => viewer.join(code))))];
    } else if (key === 'idle') content = [badge('MonitorUp'), h('h2', t('session.msg.notSharing', { name: who })), h('p', t('session.msg.notSharing.text'))];
    else if (key === 'paused') content = [badge('Pause'), h('h2', t('share.paused')), h('p', t('session.msg.paused.text', { name: who }))];
    else content = [waves, h('h2', t('session.msg.starting'))];
    const box = h('div', content);
    mount(msg, box);
    if (!same) [...box.children].forEach((c, i) => c !== waves && enter(c, { i }));
  }

  // --- Ereignisse ---------------------------------------------------------------------------------------------------------
  const paint = () => {
    paintDock();
    paintMsg();
    paintPanel();
  };
  onEvent('viewer:state', ({ state }) => {
    if (state === 'live') chat.refresh();
    if (state === 'connecting') {
      unread = 0;
      hist.length = 0;
    }
    if (state === 'idle') close();
    paint();
    wake();
  });
  onEvent('viewer:stream', (s) => {
    if (s) {
      video.srcObject = s;
      video.play().catch(() => {});
      animate(video, [{ opacity: 0, transform: 'scale(1.03)' }, { opacity: 1, transform: 'none' }], { duration: 700 });
    } else if (viewer.state === 'idle' || viewer.state === 'ended') video.srcObject = null;
    // Beim Wiederverbinden bleibt das letzte Bild unscharf stehen
    paint();
    wake();
  });
  onEvent('viewer:audio', (s) => {
    audio.srcObject = s;
    if (s) audio.play().catch(() => toast(t('session.autoplayMuted'), { icon: 'VolumeX', action: { label: t('session.unmute'), run: () => audio.play() } }));
  });
  onEvent('viewer:share', paint);
  onEvent('viewer:participants', () => {
    paintDock();
    paintPanel();
    paintCursors();
  });
  onEvent('viewer:cursors', paintCursors);
  onEvent('viewer:shape', paintPointer);
  onEvent('viewer:control', ({ changed }) => {
    const on = viewer.controlling;
    el.classList.toggle('controlling', on);
    if (changed && on) {
      closeMenu();
      sound('control');
      tip([t('session.controlToast')]);
      stage.focus({ preventScroll: true });
      if (game) capture();
    }
    if (changed && !on) {
      meta = false;
      scans.clear();
      if (captured()) document.exitPointerLock();
      if (viewer.state === 'live') tip([t('session.controlEnd')]);
    }
    paintPointer();
    paintDock();
    wake();
  });
  onEvent('viewer:notice', (key) => toast(t(key), { type: 'warn' }));
  onEvent('viewer:react', (r) => floatReaction(reacts, r));
  onEvent('viewer:chat', (m) => {
    if (!m || m.from === viewer.id || (!panel.hidden && tab === 'chat')) return;
    unread++;
    sound('chat');
    toast(`${m.name}: ${m.text.slice(0, 80)}`, { icon: 'MessageCircle', action: { label: t('common.open'), run: () => { if (el.hidden) emit('nav', { to: 'session' }); if (panel.hidden || tab !== 'chat') openPanel('chat'); } } });
    paintDock();
  });
  onEvent('viewer:stats', () => {
    if (el.hidden) return;
    paintHud();
    setText(subText, statusText());
  });
  onEvent('settings', ({ key }) => {
    if (key === 'remoteCursors') paintCursors();
    if (key === 'diagnostics') paintHud();
  });

  function open(from) {
    if (!el.hidden) return;
    el.hidden = false;
    lock();
    fit();
    reveal(el, from);
    paint();
    wake();
    stage.focus({ preventScroll: true });
  }
  async function close(to) {
    if (el.hidden || el.dataset.closing) return;
    if (viewer.controlling) viewer.releaseControl();
    setFull(false);
    el.dataset.closing = '1';
    await reveal(el, to, { close: true });
    delete el.dataset.closing;
    el.getAnimations().forEach((a) => a.cancel());
    el.hidden = true;
    lock();
  }
  paint();
  return { el, open, close, get isOpen() { return !el.hidden; } };
}
