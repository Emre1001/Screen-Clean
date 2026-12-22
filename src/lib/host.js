// Host-Seite: Beitritte, Stream an alle Zuschauer, Fernsteuerung, Cursor, Chat.
// Der Host ist Hub – Zuschauer reden nur mit ihm.
import { call, emitTo, on } from './bridge.js';
import { cfg, emit, findFriend, friendByKey, log, onEvent, upsertFriend } from './store.js';
import { room } from './crypto.js';
import { Link } from './link.js';
import { net, parseCode } from './net.js';
import { adapt, applyToSender, applyToTrack, captureOptions, CODECS, codecOrder, freshAdapt, hardwareCodecs, pace, preferCodecs, qualityFor, realSize, tuneSdp } from './quality.js';
import * as safe from './safe.js';
import { readStats } from './stats.js';

const MAX_CHAT = 200;
const REJOIN_MS = 10 * 60_000;
const MAX_VIEWERS = 24;
const MAX_PENDING = 5;
const MAX_LINKS = 12;

class Host {
  links = new Map(); // sid → Link, noch nicht zugelassen
  viewers = new Map(); // Geräte-Kennung → Zuschauer
  pending = new Map(); // Geräte-Kennung → Anfrage
  recent = new Map(); // Schlüssel → Zeitpunkt (Rückkehr nach Abbruch)
  refused = new Map(); // Schlüssel → { n, at }
  rates = new Map(); // Schlüssel → zuletzt mögliche Bitrate
  stream = null;
  controller = null;
  size = { width: 0, height: 0 }; // Quelle in Pixeln
  paused = false;
  shareKind = '';
  monitor = null;
  overlayInCapture = false;
  cursorless = false; // Zeiger ist gerade nicht im Bild
  shape = 'default';
  chat = [];
  hiddenCursors = new Set();
  hw = [];
  ticks = 0;

  init(me) {
    this.me = me;
    net.onHost = (src, m) => this.onSignal(src, m);
    hardwareCodecs('encodingInfo').then((l) => {
      this.hw = l;
      log(`Hardware-Encoder: ${l.join(', ') || 'keiner'}`);
    });
    setInterval(() => this.tick(), 1000);
    onEvent('settings', ({ key }) => this.onSetting(key));
    on('cursor:shape', (s) => {
      this.shape = safe.SHAPES.has(s) ? s : 'default';
      this.viewers.get(this.controller)?.link.send({ t: 'shape', s: this.shape });
    });
    // Host bewegt selbst die Maus, während jemand steuert → allen zeigen
    on('cursor:pos', ({ x, y }) => {
      const r = this.monitor?.rect;
      if (!r || !this.cursorless) return;
      const p = [(x - r.x) / r.w, (y - r.y) / r.h];
      if (p.every(safe.unit)) for (const v of this.viewers.values()) v.link.sendFast({ t: 'hc', x: +p[0].toFixed(4), y: +p[1].toFixed(4) });
    });
  }

  get sharing() {
    return !!this.stream;
  }

  // --- Verbindungen --------------------------------------------------------
  async onSignal(src, m) {
    const sid = safe.line(m?.sid, 40);
    if (!sid) return;
    const known = this.links.get(sid) || [...this.viewers.values(), ...this.pending.values()].find((v) => v.link.sid === sid)?.link;
    if (known) return void (known.src === src && known.onSignal(m));
    if (m.d?.type !== 'offer') return;
    if (this.links.size >= MAX_LINKS || this.viewers.size >= MAX_VIEWERS) return log('Zu viele Verbindungen – Anfrage ignoriert', 'warn');
    const { key } = await room(cfg.code);
    const link = new Link({ role: 'host', sid, me: this.me, key, settings: cfg.settings, signal: (x) => net.send(src, sid, x) });
    link.src = src;
    this.links.set(sid, link);
    let joined = false;
    link.onMessage = (x) => {
      if (joined || x.t !== 'join') return;
      joined = true;
      this.onJoin(link, x);
    };
    link.onClose = () => this.links.delete(sid);
    await link.onSignal(m);
  }

  onJoin(link, m) {
    const key = link.peer.key;
    const friend = friendByKey(key);
    const code = parseCode(m.code);
    const req = {
      id: link.peerId, key, link, code, sas: link.sas, at: Date.now(),
      name: safe.line(m.name) || 'Gast',
      color: safe.color(m.color, safe.PALETTE[1]),
      dec: Array.isArray(m.dec) ? m.dec.filter((c) => CODECS.includes(c)) : [],
      friend: !!friend,
      // Code eines Freundes, aber ein anderes Gerät: könnte sich jemand ausgeben
      suspicious: !friend && !!findFriend(code)?.key,
    };
    link.onClose = () => this.drop(req.id, link);
    this.links.delete(link.sid);
    const no = (why) => {
      link.send({ t: 'denied', code: why });
      setTimeout(() => link.close(), 400);
    };
    const back = Date.now() - (this.recent.get(key) || 0) < REJOIN_MS;
    if (back || friend?.trusted) return this.accept(req);
    const { joinPolicy } = cfg.settings;
    // Ältere Freunde ohne gemerkten Schlüssel dürfen fragen; danach ist er bekannt
    const legacy = findFriend(code) && !findFriend(code).key;
    if (joinPolicy === 'friends' && !friend && !legacy) return no('friendsOnly');
    if (joinPolicy === 'auto' && !req.suspicious) return this.accept(req);
    const r = this.refused.get(key);
    if (r && r.n >= 3 && Date.now() - r.at < REJOIN_MS) return no('declined');
    if (this.pending.size >= MAX_PENDING && !this.pending.has(req.id)) return no('busy');
    const old = this.pending.get(req.id);
    if (old) {
      clearTimeout(old.timer);
      old.link.close();
    }
    req.timer = setTimeout(() => this.deny(req.id, 'noAnswer'), 60_000);
    this.pending.set(req.id, req);
    link.send({ t: 'pending' });
    log(`Beitrittsanfrage von ${req.name}`);
    emit('host:request', req);
    emit('host:changed');
  }

  /** `trust`: Freund mit diesem Geräteschlüssel, künftig ohne Nachfrage. */
  accept(req, trust = false) {
    clearTimeout(req.timer);
    this.pending.delete(req.id);
    if (req.link.closed) return emit('host:changed');
    if (trust) upsertFriend(req.code, req.name, { key: req.key, trusted: true });
    else if (findFriend(req.code) && !findFriend(req.code).key) upsertFriend(req.code, '', { key: req.key });
    const old = this.viewers.get(req.id);
    if (old) {
      this.viewers.delete(req.id);
      old.link.close();
    }
    const used = new Set([cfg.profile.color, ...[...this.viewers.values()].map((v) => v.color)]);
    const color = used.has(req.color) ? safe.PALETTE.find((c) => !used.has(c)) || req.color : req.color;
    const v = {
      ...req, color, adapt: freshAdapt(qualityFor(cfg.settings)), lastSeen: Date.now(), rtt: null, cursor: null, stats: null, seq: 0, joined: Date.now(),
      may: { chat: safe.limiter(8, 5000), react: safe.limiter(15, 5000), ctl: safe.limiter(3, 20_000), clip: safe.limiter(10, 5000), any: safe.limiter(1500, 1000) },
    };
    this.viewers.set(v.id, v);
    this.recent.set(v.key, Date.now());
    this.refused.delete(v.key);
    v.link.onMessage = (m) => this.onData(v, m);
    v.link.onUnstable = () => v.link.negotiate(true).catch(() => {});
    v.link.onNegotiated = () => this.tuneSender(v);
    v.link.tune = (sdp) => {
      const max = qualityFor(cfg.settings).bitrate * 1e6;
      return tuneSdp(sdp, { max, start: Math.min(max, Math.max(1.5e6, (this.rates.get(v.key) || 15e6) * 0.8)) });
    };
    v.link.send({
      t: 'welcome', host: this.self(), color, chat: this.chat.slice(-50),
      sharing: this.sharing, paused: this.paused, overlayInCapture: this.overlayInCapture,
    });
    log(`${v.name} ist beigetreten`);
    emit('host:join', v);
    this.broadcastParticipants();
    if (this.stream) this.feed(v);
    else emit('host:need-share');
    return undefined;
  }

  self() {
    return { name: cfg.profile.name, color: cfg.profile.color };
  }

  /** code: Grund als Schlüssel – der Zuschauer übersetzt ihn in seine Sprache. */
  deny(id, code = 'declined') {
    const p = this.pending.get(id);
    if (!p) return;
    clearTimeout(p.timer);
    this.pending.delete(id);
    this.refused.set(p.key, { n: (this.refused.get(p.key)?.n || 0) + 1, at: Date.now() });
    p.link.send({ t: 'denied', code });
    setTimeout(() => p.link.close(), 400);
    emit('host:changed');
  }

  kick(id) {
    const v = this.viewers.get(id);
    if (!v) return;
    v.link.send({ t: 'kick' });
    this.drop(id, v.link);
    this.recent.delete(v.key);
    setTimeout(() => v.link.close(), 400);
  }

  drop(id, link) {
    const p = this.pending.get(id);
    if (p?.link === link) {
      clearTimeout(p.timer);
      this.pending.delete(id);
      emit('host:changed');
    }
    const v = this.viewers.get(id);
    if (!v || v.link !== link) return;
    if (this.controller === id) this.setController(null);
    this.viewers.delete(id);
    this.recent.set(v.key, Date.now());
    log(`${v.name} hat die Session verlassen`);
    emit('host:leave', v);
    this.broadcastParticipants();
    this.queueCursors();
  }

  broadcast(msg) {
    for (const v of this.viewers.values()) v.link.send(msg);
  }

  broadcastParticipants() {
    const list = [...this.viewers.values()].map((v) => ({ id: v.id, name: v.name, color: v.color, ctl: this.controller === v.id, rtt: v.rtt }));
    this.broadcast({ t: 'participants', host: this.self(), list });
    emit('host:changed');
  }

  // --- Nachrichten ------------------------------------------------------------
  onData(v, m) {
    if (this.viewers.get(v.id) !== v || !v.may.any()) return undefined;
    v.lastSeen = Date.now();
    switch (m.t) {
      case 'ping':
        v.link.sendFast({ t: 'pong', ts: safe.num(m.ts, 1e12) });
        v.rtt = m.rtt == null ? v.rtt : Math.round(safe.num(m.rtt, 60_000) ?? 0);
        v.delay = m.d == null ? null : safe.num(m.d, 60_000);
        v.shown = safe.num(m.f, 500);
        break;
      case 'c':
        v.cursor = safe.unit(m.x) && safe.unit(m.y) ? { x: m.x, y: m.y } : null;
        this.queueCursors();
        break;
      case 'm': // Mausposition (unzuverlässig, nur die neueste zählt)
        if (this.controller !== v.id || !(m.n > v.seq) || !safe.unit(m.x) || !safe.unit(m.y)) break;
        v.seq = m.n;
        v.cursor = { x: m.x, y: m.y };
        this.inject([{ k: 'move', x: m.x, y: m.y }]);
        this.queueCursors();
        break;
      case 'r': { // eingefangene Maus: Summen statt Schritte – verlorene Pakete holen sich von selbst nach
        if (this.controller !== v.id || !(m.n > v.seq) || !Number.isFinite(m.x) || !Number.isFinite(m.y)) break;
        v.seq = m.n;
        const [dx, dy] = v.rel?.g === m.g ? [m.x - v.rel.x, m.y - v.rel.y] : [m.x, m.y];
        v.rel = { g: m.g, x: m.x, y: m.y };
        if (dx || dy) this.inject([{ k: 'rel', dx, dy }]);
        break;
      }
      case 'i':
        if (this.controller !== v.id || !Array.isArray(m.e)) break;
        if (m.n > v.seq) v.seq = m.n;
        this.inject(m.e.slice(0, 64));
        if (cfg.settings.clipboard && m.e.some((e) => e?.k === 'key' && e.down && e.m?.[0] && ['c', 'x'].includes(e.key))) this.sendClipboard(v);
        break;
      case 'clip':
        if (this.controller !== v.id || !cfg.settings.clipboard || !v.may.clip() || typeof m.text !== 'string') break;
        // Rückgabe abwarten: das folgende Einfügen muss den neuen Inhalt sehen
        return call('clip_write', { text: m.text.slice(0, 100_000) }).catch(() => {});
      case 'chat': {
        const text = safe.text(m.text);
        if (text && v.may.chat()) this.pushChat({ from: v.id, name: v.name, color: v.color, text });
        break;
      }
      case 'react':
        if (safe.REACTIONS.includes(m.emoji) && v.may.react()) this.react({ emoji: m.emoji, name: v.name, color: v.color });
        break;
      case 'req-control':
        if (v.may.ctl()) this.onControlRequest(v);
        else v.link.send({ t: 'control', granted: false, code: 'controlDeclined' });
        break;
      case 'release-control':
        if (this.controller === v.id) this.setController(null);
        break;
      case 'bye':
        this.drop(v.id, v.link);
        this.recent.delete(v.key);
        v.link.close();
        break;
    }
    return undefined;
  }

  inject(events) {
    call('input_send', { events }).catch(() => {});
  }

  /** Nach Strg+C/X des Steuernden: neuen Text an ihn – und nur an ihn. */
  async sendClipboard(v) {
    const before = await call('clip_read').catch(() => null);
    for (const ms of [60, 120, 250]) {
      await new Promise((r) => setTimeout(r, ms));
      const text = await call('clip_read').catch(() => null);
      if (text && (text !== before || ms === 250) && this.controller === v.id) return v.link.send({ t: 'clip', text: text.slice(0, 100_000) });
    }
    return false;
  }

  // --- Bildschirm teilen ---------------------------------------------------
  async capture() {
    try {
      return await navigator.mediaDevices.getDisplayMedia(captureOptions(cfg.settings));
    } catch (e) {
      log(`Teilen abgebrochen: ${e.message}`, 'warn');
      emit('host:share-error', e);
      return null;
    }
  }

  async startShare() {
    if (this.stream || this.asking) return true;
    this.asking = true;
    const stream = await this.capture();
    this.asking = false;
    if (!stream) return false;
    await this.setStream(stream);
    for (const v of this.viewers.values()) this.feed(v);
    this.broadcast({ t: 'share', sharing: true, paused: false });
    return true;
  }

  async setStream(stream) {
    this.stream = stream;
    this.paused = false;
    for (const v of this.viewers.values()) Object.assign(v, { adapt: freshAdapt(qualityFor(cfg.settings)), delay: null });
    const vt = stream.getVideoTracks()[0];
    vt?.addEventListener('ended', () => this.stream === stream && this.stopShare());
    await applyToTrack(vt, cfg.settings);
    if (vt) this.size = await realSize(vt);
    await this.detectMonitor();
    const s = this.size;
    log(`Teile ${this.shareKind === 'monitor' ? 'Bildschirm' : 'Fenster'} (${s.width}×${s.height})`);
    emit('host:share', true);
  }

  /** Welcher Monitor wird geteilt? Nötig für Maus-Zuordnung und Cursor-Overlay. */
  async detectMonitor() {
    const s = this.size;
    this.shareKind = this.stream?.getVideoTracks()[0]?.getSettings().displaySurface || 'monitor';
    const mons = await call('list_monitors').catch(() => []);
    this.monitors = mons;
    let m = cfg.settings.monitor !== 'auto' ? mons[Number(cfg.settings.monitor)] : null;
    if (!m && s.width) {
      const same = mons.filter((x) => x.rect.w === s.width && x.rect.h === s.height);
      m = same.find((x) => x.primary) || same[0] || mons.find((x) => Math.abs(x.rect.w / x.rect.h - s.width / s.height) < 0.01);
      this.ambiguous = same.length > 1 && this.shareKind === 'monitor';
    } else this.ambiguous = false;
    this.monitor = m || mons.find((x) => x.primary) || mons[0] || null;
    if (this.monitor && this.shareKind === 'monitor') await call('input_target', { rect: this.monitor.rect }).catch(() => {});
    await this.hideOverlay();
    this.updateOverlay();
  }

  stopShare() {
    if (!this.stream) return;
    this.setController(null);
    this.stream.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.paused = false;
    for (const v of this.viewers.values()) {
      v.video?.sender.replaceTrack(null).catch(() => {});
      v.audio?.sender.replaceTrack(null).catch(() => {});
      v.stats = null;
    }
    this.hideOverlay();
    this.broadcast({ t: 'share', sharing: false });
    log('Teilen beendet');
    emit('host:share', false);
  }

  /** Andere Quelle wählen – ohne Neuverbindung. */
  async switchSource() {
    if (!this.stream) return this.startShare();
    const next = await this.capture();
    if (!next) return false;
    const old = this.stream;
    if (!old) {
      next.getTracks().forEach((t) => t.stop()); // inzwischen beendet
      return false;
    }
    this.setController(null);
    await this.setStream(next);
    for (const v of this.viewers.values()) this.feed(v);
    old.getTracks().forEach((t) => t.stop());
    this.broadcast({ t: 'share', sharing: true, paused: false });
    return true;
  }

  pause(on) {
    if (!this.stream) return;
    this.paused = on;
    this.stream.getTracks().forEach((t) => (t.enabled = !on));
    if (on) this.setController(null);
    this.broadcast({ t: 'share', sharing: true, paused: on });
    this.updateOverlay();
    emit('host:share', true);
  }

  /** Aktuelle Spuren an einen Zuschauer geben; ausgehandelt wird nur, wenn nötig. */
  async feed(v) {
    if (!this.stream) return;
    let changed = false;
    const q = qualityFor(cfg.settings);
    for (const kind of ['video', 'audio']) {
      const track = this.stream.getTracks().find((t) => t.kind === kind) || null;
      if (v[kind]) await v[kind].sender.replaceTrack(track).catch(() => {});
      else if (track) {
        // Bild und Ton in eigenen Streams: sonst wartet das Bild auf den Ton
        v[kind] = v.link.pc.addTransceiver(track, {
          direction: 'sendonly',
          streams: [new MediaStream()],
          sendEncodings: kind === 'video' ? [{ maxBitrate: q.bitrate * 1e6, maxFramerate: q.fps }] : undefined,
        });
        changed = true;
      }
    }
    if (changed) {
      this.orderCodecs(v);
      await v.link.negotiate().catch((e) => log(`Stream zu ${v.name}: ${e.message}`, 'warn'));
    } else this.tuneSender(v);
  }

  tuneSender(v) {
    return applyToSender(v.video?.sender, cfg.settings, this.size.height, v.adapt);
  }

  orderCodecs(v) {
    if (v.video) preferCodecs(v.video, codecOrder(cfg.settings.codec, this.hw, v.dec));
  }

  // --- Steuerung -----------------------------------------------------------
  onControlRequest(v) {
    if (this.controller === v.id) return undefined;
    const no = (code) => v.link.send({ t: 'control', granted: false, code });
    if (!this.stream || this.paused) return no('notSharing');
    if (this.shareKind !== 'monitor') return no('windowShare');
    const { controlPolicy } = cfg.settings;
    if (controlPolicy === 'deny') return no('controlOff');
    if (controlPolicy === 'auto') return this.setController(v.id);
    v.link.send({ t: 'control', pending: true });
    return emit('host:control-request', v);
  }

  denyControl(id) {
    this.viewers.get(id)?.link.send({ t: 'control', granted: false, code: 'controlDeclined' });
  }

  setController(id) {
    const next = id && this.viewers.has(id) && this.stream && !this.paused ? id : null;
    if (this.controller === next) return;
    const prev = this.viewers.get(this.controller);
    this.controller = next;
    call('input_enable', { enabled: !!next }).catch(() => {});
    prev?.link.send({ t: 'control', granted: false });
    const v = this.viewers.get(next);
    if (v) {
      v.seq = 0;
      v.rel = null;
      v.link.send({ t: 'control', granted: true, clip: cfg.settings.clipboard });
      v.link.send({ t: 'shape', s: this.shape });
      log(`${v.name} steuert jetzt`);
    }
    this.hidePointer(!!next);
    this.broadcastParticipants();
    this.queueCursors();
  }

  /**
   * Während jemand steuert, lässt der Host den Zeiger aus dem Bild weg. Der
   * Steuernde sieht stattdessen seinen eigenen – ohne Verzögerung, in der Form
   * vom Host (Textstrich, Hand …). Klappt das nicht, bleibt der Zeiger im Bild.
   */
  async hidePointer(on) {
    const track = this.stream?.getVideoTracks()[0];
    if (track) {
      const { fps } = qualityFor(cfg.settings);
      await track.applyConstraints({ frameRate: { ideal: fps, max: fps }, cursor: on ? 'never' : 'always' }).catch(() => {});
    }
    this.cursorless = on && track?.getSettings().cursor === 'never';
    this.broadcast({ t: 'pointer', inVideo: !this.cursorless });
  }

  // --- Cursor, Chat, Reaktionen -------------------------------------------
  /** Gebündelt pro Microtask, ohne Timer: Timer ruckeln in Hintergrund-Fenstern. */
  queueCursors() {
    if (this.cursorQueued) return;
    this.cursorQueued = true;
    queueMicrotask(() => {
      this.cursorQueued = false;
      const l = this.visibleCursors(true).map((v) => [v.id, +v.cursor.x.toFixed(4), +v.cursor.y.toFixed(4)]);
      const msg = { t: 'cursors', l, n: cfg.settings.cursorNames };
      const key = JSON.stringify(l.map((c) => c[0]));
      for (const v of this.viewers.values()) {
        // Kommt oder geht ein Cursor, muss das ankommen – Bewegungen dürfen verloren gehen
        if (key !== this.cursorKey) v.link.send(msg);
        else v.link.sendFast(msg);
      }
      this.cursorKey = key;
      this.updateOverlay();
    });
  }

  /** `remote`: für Zuschauer – die sehen den Steuernden, wenn der Zeiger nicht im Bild ist. */
  visibleCursors(remote = false) {
    if (!cfg.settings.shareCursors) return [];
    return [...this.viewers.values()].filter((v) => v.cursor && (v.id !== this.controller || (remote && this.cursorless)) && !this.hiddenCursors.has(v.key));
  }

  cursorHidden(v) {
    return this.hiddenCursors.has(v.key);
  }

  toggleCursor(v) {
    if (!this.hiddenCursors.delete(v.key)) this.hiddenCursors.add(v.key);
    this.queueCursors();
    emit('host:changed');
  }

  /** Overlay erst öffnen, wenn es etwas zeigt – und danach wieder schließen. */
  async updateOverlay() {
    if (!this.stream || this.shareKind !== 'monitor' || !this.monitor) return;
    const cursors = cfg.settings.remoteCursors
      ? this.visibleCursors().map((v) => ({ id: v.id, name: v.name, color: v.color, x: v.cursor.x, y: v.cursor.y }))
      : [];
    const ctl = this.viewers.get(this.controller);
    this.overlayState = {
      cursors, names: cfg.settings.cursorNames, paused: this.paused, motion: cfg.settings.motion,
      controller: ctl ? { name: ctl.name, color: ctl.color } : null,
    };
    const wanted = cursors.length > 0 || ctl || this.paused;
    clearTimeout(this.overlayIdle);
    if (!wanted) {
      if (this.overlay) {
        emitTo('overlay', 'overlay:state', this.overlayState);
        this.overlayIdle = setTimeout(() => this.hideOverlay(), 15_000);
      }
      return;
    }
    if (!this.overlay) {
      this.overlay = true;
      const inCapture = !!(await call('overlay_show', { rect: this.monitor.rect }).catch(() => false));
      if (inCapture !== this.overlayInCapture) {
        this.overlayInCapture = inCapture;
        this.broadcast({ t: 'overlay', inCapture });
      }
      // Das neue Fenster braucht einen Moment, bis es zuhört
      for (const ms of [200, 600, 1500]) setTimeout(() => this.overlay && emitTo('overlay', 'overlay:state', this.overlayState), ms);
    }
    emitTo('overlay', 'overlay:state', this.overlayState);
  }

  async hideOverlay() {
    clearTimeout(this.overlayIdle);
    if (!this.overlay) return;
    this.overlay = false;
    await call('overlay_hide').catch(() => {});
  }

  pushChat(msg) {
    const full = { id: crypto.randomUUID(), ts: Date.now(), ...msg };
    this.chat.push(full);
    if (this.chat.length > MAX_CHAT) this.chat.shift();
    this.broadcast({ t: 'chat', msg: full });
    emit('host:chat', full);
  }

  sendChat(text) {
    const t = safe.text(text);
    if (t) this.pushChat({ from: 'host', ...this.self(), text: t });
  }

  react(r) {
    this.broadcast({ t: 'react', ...r });
    emit('host:react', r);
    if (this.overlay) emitTo('overlay', 'overlay:react', r);
  }

  hostReact(emoji) {
    if (safe.REACTIONS.includes(emoji)) this.react({ emoji, ...this.self() });
  }

  // --- Wartung -------------------------------------------------------------
  async tick() {
    this.ticks++;
    const now = Date.now();
    for (const v of [...this.viewers.values()]) {
      if (now - v.lastSeen > 14_000) {
        log(`${v.name}: keine Antwort mehr`, 'warn');
        v.link.close();
      }
    }
    for (const [k, ts] of this.recent) if (now - ts > REJOIN_MS) this.recent.delete(k);
    for (const [k, r] of this.refused) if (now - r.at > REJOIN_MS) this.refused.delete(k);
    if (this.stream && this.viewers.size) {
      await Promise.all([...this.viewers.values()].map(async (v) => {
        v.stats = await readStats(v.link.pc, 'out', v.stats);
        // Langsam vergessen: bei ruhigem Bild sagt die Schätzung wenig über die Leitung
        if (v.stats?.available > 1e6) this.rates.set(v.key, Math.max(v.stats.available, (this.rates.get(v.key) || 0) * 0.995));
        // Quelle geändert (Fenster vergrößert, Spiel im Vollbild): Skalierung nachziehen
        const h = v.stats?.source;
        const moved = h && h !== v.source;
        if (moved) {
          v.source = h;
          this.size.height = h;
        }
        const q = qualityFor(cfg.settings);
        const slower = pace(v.adapt, v, v.stats?.sourceFps, q);
        if (adapt(v.adapt, v.stats, q, this.size.height) || slower || moved) await this.tuneSender(v);
      }));
      emit('host:stats');
    }
    if (this.ticks % 5 === 0 && this.viewers.size) this.broadcastParticipants();
    const n = this.viewers.size;
    const text = this.stream ? `Screen-Clean – ${window.I18n.t('tray.sharing', { count: n })}` : 'Screen-Clean';
    if (text !== this.trayText) {
      this.trayText = text;
      call('tray_status', { text }).catch(() => {});
    }
  }

  onSetting(key) {
    const track = this.stream?.getVideoTracks()[0];
    if (['quality', 'manual'].includes(key) && track) {
      applyToTrack(track, cfg.settings).then(() => this.controller && this.hidePointer(true));
      for (const v of this.viewers.values()) {
        v.adapt = freshAdapt(qualityFor(cfg.settings));
        this.tuneSender(v);
      }
    }
    if (key === 'codec' && this.stream) {
      for (const v of this.viewers.values()) {
        this.orderCodecs(v);
        v.link.negotiate().catch(() => {});
      }
    }
    if (key === 'controlPolicy' && cfg.settings.controlPolicy === 'deny') this.setController(null);
    if (['remoteCursors', 'motion'].includes(key)) this.updateOverlay();
    if (['cursorNames', 'shareCursors'].includes(key)) this.queueCursors();
    if (key === 'monitor' && this.stream) this.detectMonitor();
  }

  /** Notbremse (Strg+Shift+X): Steuerung weg, Teilen aus. */
  emergencyStop() {
    this.setController(null);
    this.stopShare();
  }
}

export const host = new Host();
