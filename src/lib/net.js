// Vermittlung: WebSocket zu einem PeerJS-kompatiblen Server. Er gibt jedem Code eine
// Adresse und reicht die Verbindungsdaten weiter. Den Code selbst sieht er nicht, und
// dazwischenschalten kann er sich nicht: Beide Seiten weisen sich direkt aus (link.js).
import { hex, room } from './crypto.js';
import { cfg, emit, log, save } from './store.js';

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 32 Zeichen, ohne I/O/0/1
const DEFAULT = 'wss://0.peerjs.com/peerjs?key=peerjs';

export const fmtCode = (c) => (c?.length === 6 ? `${c.slice(0, 3)}-${c.slice(3)}` : c || '');
export const isCodeChar = (c) => ALPHABET.includes(c);
export const newCode = () => [...crypto.getRandomValues(new Uint8Array(6))].map((b) => ALPHABET[b % 32]).join('');

/** Nutzereingabe → Code oder '' wenn ungültig. */
export function parseCode(input) {
  const c = String(input || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return c.length === 6 && [...c].every(isCodeChar) ? c : '';
}

/** Eigener Server aus den Einstellungen → WebSocket-Adresse. '' wenn ungültig. */
export function serverUrl(input) {
  if (!input?.trim()) return DEFAULT;
  try {
    const u = new URL(input.trim());
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname) || /^(10|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(u.hostname);
    if (!['https:', 'wss:'].includes(u.protocol) && !(local && ['http:', 'ws:'].includes(u.protocol))) return '';
    const secure = u.protocol === 'https:' || u.protocol === 'wss:';
    const path = u.pathname.replace(/\/$/, '');
    return `${secure ? 'wss' : 'ws'}://${u.host}${path}/peerjs?key=${encodeURIComponent(u.searchParams.get('key') || 'peerjs')}`;
  } catch {
    return '';
  }
}

export const DEFAULT_ICE = [
  { urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] },
  // Letzter Ausweg, wenn keine Direktverbindung geht: leitet nur Verschlüsseltes weiter
  { urls: ['turn:eu-0.turn.peerjs.com:3478', 'turn:us-0.turn.peerjs.com:3478'], username: 'peerjs', credential: 'peerjsp' },
];

export function iceServers({ turnUrl, turnUser, turnPass } = {}) {
  if (!/^turns?:[^\s]+$/.test(turnUrl || '')) return DEFAULT_ICE;
  return [DEFAULT_ICE[0], { urls: turnUrl, username: turnUser || '', credential: turnPass || '' }];
}

/** Zustände: offline | connecting | online | busy | error */
class Net {
  state = 'offline';
  error = '';
  id = '';
  ws = null;
  retries = 0;
  timer = 0;
  run = 0;
  /** Setzen host.js und viewer.js: (src, { sid, d, c }) */
  onHost = () => {};
  onViewer = () => {};
  onGone = () => {};

  setState(state, error = '') {
    if (state === this.state && error === this.error) return;
    this.state = state;
    this.error = error;
    emit('net', { state, error });
  }

  async start() {
    const run = ++this.run; // ältere Verbindungen melden sich ab hier nicht mehr
    clearTimeout(this.timer);
    clearInterval(this.beat);
    this.ws?.close();
    this.ws = null;
    if (!cfg.code) {
      cfg.code = newCode();
      save();
    }
    const url = serverUrl(cfg.settings.signaling);
    if (!url) return this.setState('error', 'net.badServer');
    this.setState('connecting', this.error === 'share.net.busy' ? '' : this.error);
    const mine = await room(cfg.code);
    if (run !== this.run) return;
    this.id = mine.id;
    // Gleicher Token = gleiche Sitzung: nach kurzem Abriss ist die Adresse sofort wieder da
    this.token ||= hex(crypto.getRandomValues(new Uint8Array(12)));
    let ws;
    try {
      ws = new WebSocket(`${url}&id=${mine.id}&token=${this.token}&version=1.5.5`);
    } catch {
      return this.setState('error', 'net.badServer');
    }
    this.ws = ws;
    let taken = false;
    ws.onmessage = (e) => {
      if (run !== this.run) return;
      let m;
      try {
        m = JSON.parse(e.data);
      } catch {
        return;
      }
      if (m.type === 'OPEN') {
        this.retries = 0;
        this.setState('online');
        log(`Online als ${fmtCode(cfg.code)}`);
      } else if (m.type === 'ID-TAKEN') {
        taken = true;
        this.setState('busy', 'share.net.busy');
      } else if (m.type === 'EXPIRE') this.onGone(m.src);
      else if (typeof m.src === 'string' && typeof m.payload?.connectionId === 'string') this.receive(m);
    };
    ws.onclose = () => {
      if (run !== this.run) return;
      clearInterval(this.beat);
      if (!taken) this.setState('connecting', this.retries > 1 ? 'net.noServer' : '');
      const ms = Math.min(30_000, 1000 * 2 ** this.retries++) + Math.random() * 500;
      this.timer = setTimeout(() => this.start(), ms);
    };
    this.beat = setInterval(() => ws.readyState === 1 && ws.send('{"type":"HEARTBEAT"}'), 5000);
  }

  /** Reihenfolge wahren: Kandidaten dürfen ihre Beschreibung nicht überholen. */
  receive({ src, payload: p }) {
    const m = { sid: p.connectionId, d: p.sdp, c: p.candidate };
    this.inbox = (this.inbox || Promise.resolve())
      .then(async () => (await this.onViewer(src, m)) || this.onHost(src, m))
      .catch((e) => log(`Vermittlung: ${e.message}`, 'warn'));
  }

  /** Verbindungsdaten zustellen, im üblichen PeerJS-Format: andere Pakete lehnt der Server ab. */
  send(dst, sid, { d, c }) {
    if (this.ws?.readyState !== 1) return false;
    const base = { type: 'data', connectionId: sid };
    const payload = d ? { ...base, sdp: d, ...(d.type === 'offer' && { label: sid, reliable: true, serialization: 'json' }) } : { ...base, candidate: c };
    this.ws.send(JSON.stringify({ type: d ? d.type.toUpperCase() : 'CANDIDATE', dst, payload }));
    return true;
  }

  /** Neuen Code erzeugen (z. B. wenn der alte dauerhaft belegt ist). */
  regenerate() {
    cfg.code = newCode();
    save();
    this.retries = 0;
    this.token = '';
    this.start();
    emit('code');
  }
}

export const net = new Net();
// Netz wieder da (WLAN-Wechsel, Aufwachen): nicht auf den Backoff warten
addEventListener('online', () => {
  if (net.state !== 'online' && net.state !== 'offline') {
    net.retries = 0;
    net.start();
  }
});
