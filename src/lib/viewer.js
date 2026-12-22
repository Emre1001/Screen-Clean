// Zuschauer-Seite: Beitreten, Stream, Cursor, Fernsteuerung, Chat – und
// Wiederverbinden von selbst, wenn die Verbindung abreißt.
import { call } from './bridge.js';
import { nonce, room } from './crypto.js';
import { Link } from './link.js';
import { fmtCode, net } from './net.js';
import { hardwareCodecs } from './quality.js';
import * as safe from './safe.js';
import { readStats } from './stats.js';
import { addHistory, cfg, emit, forgetKey, knownKey, log, onEvent } from './store.js';

const MAX_ATTEMPTS = 15;

/** Zustände: idle | connecting | waiting | live | reconnecting | ended */
class Viewer {
  state = 'idle';
  info = {};
  code = '';
  link = null;
  stream = null;
  audio = null;
  host = null;
  id = '';
  color = null;
  list = [];
  cursors = new Map();
  hostCursor = null;
  cursorNames = 'full';
  chat = [];
  controlling = false;
  ctlPending = false;
  clip = false;
  pointerInVideo = true;
  shape = 'default';
  sharing = false;
  paused = false;
  overlayInCapture = false;
  rtt = null;
  stats = null;
  attempt = 0;
  timers = {};
  seq = 0;

  init(me, id) {
    this.me = me;
    this.id = id;
    net.onViewer = async (src, m) => {
      if (src !== this.room?.id || m.sid !== this.link?.sid) return false;
      await this.link.onSignal(m);
      return true;
    };
    net.onGone = (src) => src === this.room?.id && this.link && !this.link.ready && this.lost('reason.hostOffline');
    setInterval(() => this.pollStats(), 1000);
    onEvent('settings', ({ key }) => key === 'latency' && this.tuneLatency());
  }

  get active() {
    return !['idle', 'ended'].includes(this.state);
  }

  setState(state, info = {}) {
    this.state = state;
    this.info = info;
    emit('viewer:state', { state, ...info });
  }

  join(code) {
    if (code === cfg.code) return 'join.ownCode';
    if (net.state !== 'online') return 'join.notOnline';
    this.leave();
    Object.assign(this, { code, attempt: 0, chat: [], list: [], host: null, sas: '' });
    this.setState('connecting');
    log(`Verbinde mit ${fmtCode(code)} …`);
    this.connect();
    return '';
  }

  async connect() {
    const run = (this.run = (this.run || 0) + 1);
    const code = this.code;
    const r = await room(code);
    const dec = (this.dec ||= await hardwareCodecs('decodingInfo'));
    if (run !== this.run || !this.active) return;
    this.room = r;
    const sid = `dc_${nonce(12)}`;
    const link = new Link({ role: 'viewer', sid, me: this.me, key: r.key, settings: cfg.settings, signal: (x) => net.send(r.id, sid, x) });
    this.link = link;
    const mine = (fn) => (...a) => (this.link === link ? fn(...a) : undefined);
    link.onReady = mine(() => {
      const known = knownKey(code);
      if (known && known !== link.peer.key) return this.end('reason.keyChanged');
      this.sas = link.sas;
      link.send({ t: 'join', name: cfg.profile.name, color: cfg.profile.color, code: cfg.code, dec });
      this.heartbeat();
      return undefined;
    });
    link.onMessage = mine((m) => this.onData(m));
    link.onTrack = mine((e) => this.onTrack(e));
    link.onClose = mine((why) => this.lost(why || 'reason.closed'));
    link.open().catch((e) => {
      log(e.message, 'error');
      if (this.link === link) this.lost('reason.signaling');
    });
  }

  onTrack({ track, receiver }) {
    if (track.kind === 'video') {
      this.receivers = [receiver];
      this.stream = new MediaStream([track]);
      this.sharing = true;
      this.stats = null;
      emit('viewer:stream', this.stream);
    } else {
      this.audio = new MediaStream([track]);
      emit('viewer:audio', this.audio);
    }
    this.tuneLatency();
  }

  /** Puffer klein halten: jedes gepufferte Bild ist fühlbare Verzögerung. */
  tuneLatency() {
    const ms = cfg.settings.latency === 'smooth' ? 120 : 0;
    for (const r of this.link?.pc.getReceivers() || []) {
      const audio = r.track.kind === 'audio';
      try {
        if ('jitterBufferTarget' in r) r.jitterBufferTarget = audio ? ms || 20 : ms;
        if ('playoutDelayHint' in r) r.playoutDelayHint = (audio ? ms || 20 : ms) / 1000;
      } catch {
        /* nur eine Bitte an den Browser */
      }
    }
  }

  onData(m) {
    switch (m.t) {
      case 'pending':
        this.setState('waiting');
        break;
      case 'welcome':
        Object.assign(this, {
          host: safe.person(m.host), color: safe.color(m.color), attempt: 0,
          chat: (Array.isArray(m.chat) ? m.chat.slice(-50) : []).map(safe.chatMsg).filter(Boolean),
          sharing: !!m.sharing, paused: !!m.paused, overlayInCapture: !!m.overlayInCapture,
        });
        this.setState('live');
        addHistory(this.code, this.host.name, this.link.peer.key);
        log(`Verbunden mit ${this.host.name}`);
        emit('viewer:chat');
        if (cfg.settings.autoRequestControl) setTimeout(() => this.requestControl(), 800);
        break;
      case 'denied':
        this.end(`reason.${['declined', 'friendsOnly', 'noAnswer', 'busy'].includes(m.code) ? m.code : 'declined'}`);
        break;
      case 'kick':
        this.end('reason.kicked');
        break;
      case 'host-stop':
        this.end('reason.hostStopped');
        break;
      case 'participants':
        this.host = safe.person(m.host);
        this.list = (Array.isArray(m.list) ? m.list.slice(0, 64) : [])
          .map((p) => ({ ...safe.person(p), id: safe.id(p?.id), ctl: !!p?.ctl, rtt: safe.num(p?.rtt, 60_000) })).filter((p) => p.id);
        emit('viewer:participants');
        break;
      case 'cursors':
        if (!Array.isArray(m.l)) break;
        this.cursorNames = ['initial', 'off'].includes(m.n) ? m.n : 'full';
        this.cursors = new Map(m.l.slice(0, 64).filter((c) => Array.isArray(c) && c[0] !== this.id && safe.unit(c[1]) && safe.unit(c[2])).map(([id, x, y]) => [id, { x, y }]));
        emit('viewer:cursors');
        break;
      case 'hc':
        if (!safe.unit(m.x) || !safe.unit(m.y)) break;
        this.hostCursor = { x: m.x, y: m.y };
        clearTimeout(this.timers.hc);
        this.timers.hc = setTimeout(() => {
          this.hostCursor = null;
          emit('viewer:cursors');
        }, 1500);
        emit('viewer:cursors');
        break;
      case 'pointer':
        this.pointerInVideo = !!m.inVideo;
        emit('viewer:shape');
        break;
      case 'shape':
        if (safe.SHAPES.has(m.s)) this.shape = m.s;
        emit('viewer:shape');
        break;
      case 'chat': {
        const msg = safe.chatMsg(m.msg);
        if (!msg) break;
        this.chat.push(msg);
        if (this.chat.length > 200) this.chat.shift();
        emit('viewer:chat', msg);
        break;
      }
      case 'react':
        if (safe.REACTIONS.includes(m.emoji)) emit('viewer:react', { emoji: m.emoji, ...safe.person(m) });
        break;
      case 'control': {
        const was = this.controlling;
        this.ctlPending = !!m.pending;
        if (!m.pending) this.controlling = !!m.granted;
        this.clip = !!m.clip;
        if (['notSharing', 'windowShare', 'controlOff', 'controlDeclined'].includes(m.code)) emit('viewer:notice', `reason.${m.code}`);
        if (was !== this.controlling) call('keys_grab', { on: this.controlling }).catch(() => {});
        emit('viewer:control', { changed: was !== this.controlling });
        break;
      }
      case 'clip':
        // Nur direkt nach eigenem Kopieren: der Host darf unsere Ablage nicht beliebig füllen
        if (this.controlling && cfg.settings.clipboard && typeof m.text === 'string' && performance.now() - this.copiedAt < 1500) {
          this.copiedAt = 0;
          call('clip_write', { text: m.text.slice(0, 100_000) }).catch(() => {});
        }
        break;
      case 'share':
        this.sharing = !!m.sharing;
        this.paused = !!m.paused;
        if (!this.sharing) this.stats = null;
        emit('viewer:share');
        break;
      case 'overlay':
        this.overlayInCapture = !!m.inCapture;
        emit('viewer:cursors');
        break;
      case 'pong':
        if (typeof m.ts !== 'number') break;
        this.rtt = Math.max(0, performance.now() - m.ts);
        this.lastPong = performance.now();
        break;
    }
  }

  heartbeat() {
    clearInterval(this.timers.hb);
    this.lastPong = performance.now();
    this.timers.hb = setInterval(() => {
      const quiet = performance.now() - this.lastPong;
      const ping = { t: 'ping', ts: performance.now(), rtt: this.rtt, d: this.stats?.delay, f: this.stats?.fps };
      // Kommt über den schnellen Kanal nichts durch, den zuverlässigen nehmen
      if (quiet > 3500) this.link?.send(ping);
      else this.link?.sendFast(ping);
      if (quiet > 11_000) this.lost('reason.noPong');
    }, 1000);
  }

  /** Verbindung weg: im Live-Betrieb von selbst neu verbinden, sonst beenden. */
  lost(reason) {
    if (!this.active) return;
    const wasLive = this.state === 'live' || this.state === 'reconnecting';
    this.cleanup();
    if (wasLive && cfg.settings.reconnect && this.attempt < MAX_ATTEMPTS && reason !== 'reason.insecure') {
      const ms = Math.min(15_000, 1000 * 2 ** this.attempt++);
      log(`Verbindung verloren (${reason}) – Versuch ${this.attempt} in ${ms / 1000} s`, 'warn');
      this.setState('reconnecting', { reason, attempt: this.attempt, max: MAX_ATTEMPTS, at: Date.now() + ms });
      this.timers.retry = setTimeout(() => this.retryNow(), ms);
      return;
    }
    if (reason === 'reason.insecure') this.end(reason);
    else this.end(wasLive ? 'reason.lost' : 'reason.failed', reason);
  }

  retryNow() {
    if (this.state !== 'reconnecting') return;
    clearTimeout(this.timers.retry);
    if (net.state === 'online') this.connect();
    else this.lost('reason.server');
  }

  /** Nutzer bestätigt: das Gerät hinter diesem Code ist wirklich neu. */
  trustNewKey() {
    const { code } = this;
    forgetKey(code);
    return this.join(code);
  }

  cleanup() {
    this.run = (this.run || 0) + 1;
    clearInterval(this.timers.hb);
    clearTimeout(this.timers.retry);
    const l = this.link;
    this.link = null;
    l?.close();
    if (this.controlling) call('keys_grab', { on: false }).catch(() => {});
    Object.assign(this, { stream: null, audio: null, controlling: false, ctlPending: false, hostCursor: null, pointerInVideo: true, stats: null, rtt: null });
    this.cursors.clear();
    emit('viewer:control', { changed: false });
    emit('viewer:stream', null);
    emit('viewer:audio', null);
  }

  /** reason: Schlüssel aus den Sprachdateien, detail: optionaler Unter-Grund. */
  end(reason, detail) {
    this.cleanup();
    log(detail ? `${reason} (${detail})` : reason, 'warn');
    this.setState('ended', { reason, detail });
  }

  leave() {
    if (this.state === 'idle') return;
    const l = this.link;
    if (l?.send({ t: 'bye' })) {
      // Dem Abschied Zeit geben, bevor die Leitung fällt
      this.link = null;
      l.onClose = () => {};
      setTimeout(() => l.close(), 200);
    }
    this.cleanup();
    log('Session verlassen');
    this.setState('idle');
  }

  send(msg) {
    return this.state === 'live' && this.link?.send(msg);
  }

  // --- Cursor & Eingaben ---------------------------------------------------
  /** Eigene Position. Beim Steuern bis 250×/s, sonst einmal pro Bild. */
  move(x, y) {
    if (this.state !== 'live') return;
    if (!this.controlling) {
      this.next = { x, y };
      this.timers.cursor ||= requestAnimationFrame(() => {
        this.timers.cursor = 0;
        if (this.next.x == null) this.send({ t: 'c' });
        else this.link?.sendFast({ t: 'c', ...this.next });
      });
      return;
    }
    if (x == null) return;
    this.pos = { x, y };
    const now = performance.now();
    if (now - (this.movedAt || 0) >= 4) this.flushMove(now);
    else this.timers.move ||= setTimeout(() => this.flushMove(), 4);
  }

  flushMove(now = performance.now()) {
    clearTimeout(this.timers.move);
    this.timers.move = 0;
    if (!this.pos) return;
    this.movedAt = now;
    this.link?.sendFast({ t: 'm', n: ++this.seq, ...this.pos });
    this.pos = null;
  }

  /** Eingefangene Maus: laufende Summe schicken, dann schadet ein verlorenes Paket nicht. */
  startCapture() {
    this.rel = { g: ++this.seq, x: 0, y: 0 };
  }

  moveBy(dx, dy) {
    if (!this.controlling || !this.rel) return;
    this.rel.x += dx;
    this.rel.y += dy;
    this.timers.rel ||= setTimeout(() => {
      this.timers.rel = 0;
      if (this.rel) this.link?.sendFast({ t: 'r', n: ++this.seq, ...this.rel });
    }, 3);
  }

  /** Klicks, Tasten, Scrollen: zuverlässig und sofort, der Reihe nach. */
  input(...e) {
    if (!this.controlling) return;
    const n = ++this.seq;
    this.order = (this.order || Promise.resolve()).then(() => this.send({ t: 'i', n, e }));
  }

  /** Strg+V: erst den eigenen Text hinüber, dann die Taste. */
  pasteThen(...e) {
    if (!this.clip || !cfg.settings.clipboard) return this.input(...e);
    this.order = (this.order || Promise.resolve()).then(async () => {
      const text = await call('clip_read').catch(() => null);
      if (text) this.send({ t: 'clip', text: text.slice(0, 100_000) });
    });
    return this.input(...e);
  }

  requestControl() {
    if (this.controlling || this.ctlPending) return;
    this.ctlPending = !!this.send({ t: 'req-control' });
    emit('viewer:control', { changed: false });
  }

  releaseControl() {
    if (!this.controlling) return;
    this.input({ k: 'mods', m: [false, false, false, false] });
    this.order.then(() => this.send({ t: 'release-control' }));
    this.controlling = false;
    call('keys_grab', { on: false }).catch(() => {});
    emit('viewer:control', { changed: true });
  }

  sendChat(text) {
    const t = safe.text(text);
    if (t) this.send({ t: 'chat', text: t });
  }

  react(emoji) {
    this.send({ t: 'react', emoji });
  }

  async pollStats() {
    if (!this.link?.ready || !this.stream) return;
    const { link } = this;
    const s = await readStats(link.pc, 'in', this.stats);
    if (this.link !== link || !s) return;
    s.ping = this.rtt != null ? Math.round(this.rtt) : s.rtt;
    this.stats = s;
    emit('viewer:stats', s);
  }
}

export const viewer = new Viewer();
