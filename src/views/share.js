// „Teilen“: eigener Code, Bildschirm freigeben, Live-Ansicht, Personen, Chat.
import { host } from '../lib/host.js';
import { animate, enter, keyed, leave, resize } from '../lib/motion.js';
import { fmtCode, net } from '../lib/net.js';
import { cfg, onEvent, setSetting, upsertFriend } from '../lib/store.js';
import { fmtRate } from '../lib/stats.js';
import { avatar, button, confirm, copy, h, icon, iconButton, mount, setText, t } from '../lib/ui.js';
import { chatPanel } from './chat.js';
import { codeTiles, counter, empty, head, roll, seg, sonar } from './parts.js';

const NET = {
  online: ['ok', 'share.net.online'],
  connecting: ['wait', 'share.net.connecting'],
  busy: ['wait', 'share.net.busy'],
  error: ['bad', 'share.net.error'],
  offline: ['bad', 'share.net.offline'],
};

export function shareView() {
  const isLive = () => host.sharing;

  // --- Kopf: Code (bereit) oder Vorschau (live) ------------------------------------
  const title = h('h1');
  const status = h('span.status', h('i'), h('span'));
  const tiles = codeTiles(cfg.code);
  const quality = () => seg([
    ['auto', t('quality.auto'), 'Sparkles'], ['gaming', t('quality.gaming'), 'Gamepad2'], ['text', t('quality.text'), 'FileText'], ['saver', t('quality.saver'), 'Zap'],
  ], cfg.settings.quality, (v) => setSetting('quality', v), t('video.quality'));
  const startBtn = button('btn-primary.btn-lg.start', 'ScreenShare', t('share.start'), async () => {
    startBtn.busy(true);
    await host.startShare();
    startBtn.busy(false);
  });
  const qIdle = quality();
  const idle = h('div.block', { style: { gap: '22px' } },
    h('div.code-area', tiles, h('div.code-actions',
      button('btn-soft', 'Copy', t('common.copy'), (e, b) => copy(fmtCode(cfg.code), b)),
      iconButton('RefreshCw', t('share.newCode'), async () => {
        if (await confirm({ title: t('code.new.title'), text: t('code.new.text'), ok: t('code.new.ok') })) net.regenerate();
      }))),
    startBtn, qIdle);

  const video = h('video', { muted: true, playsInline: true });
  const fps = roll(0);
  const statTag = h('span.tag', fps, 'FPS');
  const rateTag = h('span.tag.num');
  const encTag = h('span.tag');
  const limitTag = h('span.tag');
  const stageNote = h('div.stage-note');
  const card = h('div.stage-card', video, stageNote, h('div.stage-over', h('span.tag.live-tag', h('i'), h('span', t('share.live'))), statTag, rateTag, encTag, limitTag));
  const pauseBtn = button('btn-soft', 'Pause', t('share.pause'), () => host.pause(!host.paused));
  const miniCode = h('span');
  const qLive = quality();
  const warn = h('div.notice', icon('TriangleAlert'), h('span', t('share.windowWarn')));
  const live = h('div.block',
    card,
    h('div.live-bar', pauseBtn,
      button('btn-soft', 'MonitorUp', t('share.source'), () => host.switchSource(), { title: t('share.source.tip') }),
      button('btn-danger', 'X', t('share.stop'), () => host.stopShare()),
      h('span.grow'),
      h('span.code-mini', miniCode, iconButton('Copy', t('share.copyCode'), (e, b) => copy(fmtCode(cfg.code), b)))),
    warn, qLive);
  const slot = h('div');
  const composer = h('section.composer', h('div.composer-head', title, status), slot);

  let shown;
  function paintHead() {
    const on = isLive();
    if (shown !== on) {
      const first = shown === undefined;
      shown = on;
      const next = on ? live : idle;
      const change = () => {
        mount(slot, next);
        composer.classList.toggle('armed', on);
      };
      if (first) change();
      else {
        resize(composer, change);
        enter(next, { y: 18, scale: 0.97 });
        if (!on) tiles.greet();
      }
    }
    setText(title, t(on ? (host.paused ? 'share.title.paused' : 'share.title.live') : host.viewers.size ? 'share.title.waiting' : 'share.title'));
    const [cls, key] = NET[net.state] || NET.offline;
    status.className = `status ${cls}`;
    setText(status.lastChild, net.error && net.state === 'error' ? t(net.error) : t(key));
    setText(miniCode, fmtCode(cfg.code));
    card.classList.toggle('paused', host.paused);
    pauseBtn.set(host.paused ? 'Play' : 'Pause', t(host.paused ? 'share.resume' : 'share.pause'));
    warn.hidden = !on || host.shareKind === 'monitor';
    paintPreview();
  }

  // Eigene Vorschau: verkleinerte Kopie mit 10 Bildern – der Stream selbst bleibt unberührt
  let clone = null;
  function paintPreview() {
    const track = host.stream?.getVideoTracks()[0];
    const want = track && cfg.settings.previewLive && !document.hidden && el.isConnected;
    if (!want || clone?.of !== track) {
      clone?.track.stop();
      clone = null;
      video.srcObject = null;
    }
    if (want && !clone) {
      clone = { of: track, track: track.clone() };
      clone.track.applyConstraints({ frameRate: { max: 10 }, width: { max: 960 } }).catch(() => {});
      video.srcObject = new MediaStream([clone.track]);
      video.play().catch(() => {});
    }
    if (clone) clone.track.enabled = !host.paused;
    mount(stageNote, host.paused ? [icon('Pause', 30), h('b', t('share.paused')), h('span', t('share.paused.text'))]
      : track && !cfg.settings.previewLive ? [icon('ScreenShare', 30), h('b', t('share.previewOff'))] : null);
  }

  function paintStats() {
    const all = [...host.viewers.values()].map((v) => v.stats).filter(Boolean);
    const best = all.reduce((a, b) => (b.fps > (a?.fps ?? -1) ? b : a), null);
    statTag.hidden = rateTag.hidden = encTag.hidden = !best;
    limitTag.hidden = !best?.limit;
    if (!best) return;
    fps.set(best.fps);
    setText(rateTag, `${best.width}×${best.height} · ${fmtRate(all.reduce((n, s) => n + s.kbps, 0))}`);
    setText(encTag, `${best.codec} · ${t(best.hw ? 'hud.gpu' : 'hud.cpu')}`);
    encTag.title = best.encoder;
    if (best.limit) setText(limitTag, t('share.limited', { reason: t(`limit.${best.limit}`) }));
    setPeople([...host.viewers.values()]);
  }

  // --- Freigabe -------------------------------------------------------------------
  const joinSeg = seg([['ask', t('policy.ask')], ['friends', t('policy.friends')], ['auto', t('policy.all')]], cfg.settings.joinPolicy, (v) => setSetting('joinPolicy', v), t('policy.join'));
  const ctlSeg = seg([['ask', t('policy.ask')], ['auto', t('policy.allow')], ['deny', t('policy.nobody')]], cfg.settings.controlPolicy, (v) => setSetting('controlPolicy', v), t('policy.control'));
  const access = h('section.block', head(t('share.access')), h('div.group-box',
    h('div.setting.wrap', h('span.grow', h('b', t('policy.join')), h('small', t('policy.join.hint'))), joinSeg),
    h('div.setting.wrap', h('span.grow', h('b', t('policy.control')), h('small', t('policy.control.hint'))), ctlSeg)));

  // --- Personen --------------------------------------------------------------------
  const count = counter();
  const people = h('div.list');
  const nobody = h('div.searching', sonar('Users'), h('div.grow', h('b', t('people.empty.title')), h('p')));
  const setPeople = keyed(people, (v) => v.id, personRow);

  function personRow(first) {
    let v = first;
    const sub = h('small.ellipsis.num');
    const bar = h('i');
    const meter = h('span.meter', bar);
    const ctl = iconButton('Gamepad2', '', () => host.setController(host.controller === v.id ? null : v.id));
    const cur = iconButton('MousePointer2', '', () => host.toggleCursor(v));
    const save = iconButton('UserPlus', t('people.saveFriend'), () => {
      upsertFriend(v.code, v.name, { key: v.key });
      save.set('Check', t('people.saved'));
    });
    const node = h('div.row', avatar(v.name, v.color, 42), h('div.grow', h('b.ellipsis', v.name), sub), meter, ctl, cur, save,
      iconButton('X', t('people.remove'), () => host.kick(v.id)));
    node.update = (next) => {
      v = next;
      const on = host.controller === v.id;
      ctl.classList.toggle('accent', on);
      ctl.disabled = !host.sharing || host.paused || host.shareKind !== 'monitor';
      ctl.set('Gamepad2', t(on ? 'people.revoke' : 'people.give'));
      const hidden = host.cursorHidden(v);
      cur.disabled = !cfg.settings.shareCursors;
      cur.set(hidden ? 'MousePointer2Off' : 'MousePointer2', t(hidden ? 'people.showCursor' : 'people.hideCursor'));
      save.hidden = cfg.friends.some((f) => f.key === v.key);
      const s = v.stats;
      sub.classList.toggle('tone-wait', on);
      setText(sub, [on ? t('people.controls') : t('people.watching'), s?.fps ? `${s.fps} FPS` : '', v.rtt != null ? `${v.rtt} ms` : '', s?.route ? t(`route.${s.route}`) : ''].filter(Boolean).join(' · '));
      meter.hidden = !s;
      const q = s ? Math.max(0.12, Math.min(1, s.fps / 60)) * (v.rtt > 150 ? 0.6 : 1) : 0;
      bar.style.transform = `scaleX(${q})`;
      bar.style.background = q > 0.6 ? 'var(--ok)' : q > 0.3 ? 'var(--amber)' : 'var(--warn)';
    };
    node.update(v);
    return node;
  }

  function paintPeople() {
    const list = [...host.viewers.values()];
    count.set(list.length);
    setPeople(list);
    nobody.hidden = list.length > 0;
    setText(nobody.querySelector('p'), t('people.empty.text', { code: fmtCode(cfg.code) }));
    const want = list.length > 0 || host.chat.length > 0;
    if (want && !chatBlock.isConnected) {
      columns.append(chatBlock);
      enter(chatBlock, { y: 24 });
    } else if (!want && chatBlock.isConnected) leave(chatBlock).then(() => (chatBlock.style.cssText = ''));
  }

  const chat = chatPanel({
    messages: () => host.chat,
    send: (text) => host.sendChat(text),
    react: (e) => host.hostReact(e),
    mine: (m) => m?.from === 'host',
    event: 'host:chat',
  });
  const chatBlock = h('section.block', head(t('chat.title')), chat);
  const columns = h('div.columns', h('section.block', head(t('share.people'), count), nobody, people));
  const el = h('div.view', h('div.page', composer, columns, access));
  el.shown = () => {
    paint();
    if (!isLive()) tiles.greet();
  };
  el.hiddenNow = paintPreview;

  const paint = () => {
    paintHead();
    paintPeople();
    paintStats();
  };
  onEvent('net', paintHead);
  onEvent('code', () => {
    tiles.set(cfg.code);
    paint();
  });
  onEvent('host:changed', paint);
  onEvent('host:share', paint);
  onEvent('host:stats', () => el.isConnected && !document.hidden && paintStats());
  onEvent('friends', paintPeople);
  onEvent('settings', ({ key }) => {
    if (key === 'quality') [qIdle, qLive].forEach((s) => s.set(cfg.settings.quality));
    if (key === 'joinPolicy') joinSeg.set(cfg.settings.joinPolicy);
    if (key === 'controlPolicy') ctlSeg.set(cfg.settings.controlPolicy);
    if (['previewLive', 'shareCursors'].includes(key)) paint();
  });
  onEvent('visible', paintPreview);
  onEvent('host:react', (r) => {
    if (!el.isConnected || !isLive()) return;
    const f = h('span', { style: { position: 'absolute', left: `${10 + Math.random() * 80}%`, bottom: '8%', fontSize: '2rem' } }, r.emoji);
    card.append(f);
    animate(f, [{ transform: 'translateY(20px) scale(.5)', opacity: 0 }, { transform: 'none', opacity: 1, offset: 0.2 }, { transform: 'translateY(-150px)', opacity: 0 }], { duration: 2200 }).then(() => f.remove());
  });
  paint();
  return el;
}
