// App-Zustand: persistente Konfiguration + Event-Bus + System-Protokoll.
import { call } from './bridge.js';
import { newIdentity } from './crypto.js';
import { PALETTE } from './safe.js';

export const REPO = 'https://github.com/Emre1001/Screen-Clean';

export { PALETTE } from './safe.js';

export const DEFAULT_SETTINGS = {
  theme: 'system', // system | light | dark
  motion: 'full', // full | soft | off
  clipboard: true, // Kopieren/Einfügen über die Fernsteuerung
  audio: true,
  remoteCursors: true,
  shareCursors: true, // Host: Zuschauer-Cursor überhaupt zeigen
  cursorNames: 'full', // full | initial | off – was Zuschauer an fremden Cursorn sehen
  showLog: false,
  diagnostics: false,
  previewLive: true, // eigene Vorschau beim Teilen
  sounds: true,
  latency: 'low', // low | smooth – Puffer beim Zuschauen
  quality: 'auto', // auto | gaming | text | saver | manual
  manual: { fps: 60, height: 1080, bitrate: 12 },
  codec: 'auto',
  controlPolicy: 'ask', // ask | auto | deny
  joinPolicy: 'ask', // ask | friends | auto
  autoRequestControl: false,
  reconnect: true,
  lanVisible: true,
  monitor: 'auto',
  closeToTray: true,
  autostart: false,
  compat: false,
  signaling: '',
  turnUrl: '',
  turnUser: '',
  turnPass: '',
  autoUpdate: true,
};

const DEFAULTS = () => ({
  version: 2,
  setupDone: false,
  profile: { name: '', color: PALETTE[0] },
  code: '',
  identity: null, // { jwk, pub } – Geräteschlüssel
  settings: { ...DEFAULT_SETTINGS },
  friends: [], // { code, name, key, trusted, added } – key: Geräteschlüssel, beim ersten Treffen gemerkt
  history: [], // { code, name, key, at }
});

export let cfg = DEFAULTS();

// --- Event-Bus -------------------------------------------------------------
const bus = new EventTarget();
export const emit = (type, detail) => bus.dispatchEvent(new CustomEvent(type, { detail }));
let scope = null;
export function onEvent(type, fn) {
  const h = (e) => fn(e.detail);
  bus.addEventListener(type, h);
  const off = () => bus.removeEventListener(type, h);
  scope?.push(off);
  return off;
}

/** Baut etwas und sammelt alle dabei angelegten Abos – zum späteren Abräumen. */
export function collect(build) {
  const prev = scope;
  scope = [];
  try {
    const result = build();
    return [result, scope];
  } finally {
    scope = prev;
  }
}

// --- Persistenz ------------------------------------------------------------
export async function loadConfig() {
  const saved = await call('config_load').catch(() => null);
  if (saved && typeof saved === 'object') {
    const d = DEFAULTS();
    cfg = {
      ...d,
      ...saved,
      profile: { ...d.profile, ...saved.profile },
      settings: { ...d.settings, ...saved.settings, manual: { ...d.settings.manual, ...saved.settings?.manual } },
      friends: Array.isArray(saved.friends) ? saved.friends : [],
      history: Array.isArray(saved.history) ? saved.history : [],
    };
  }
  delete cfg.clientId;
  if (!cfg.identity?.jwk || !cfg.identity?.pub) {
    cfg.identity = await newIdentity();
    save();
  }
  return cfg;
}

let saveTimer;
export function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => call('config_save', { value: cfg }).catch((e) => log(`Speichern fehlgeschlagen: ${e}`, 'error')), 250);
}

export function setSetting(key, value) {
  cfg.settings[key] = value;
  save();
  emit('settings', { key, value });
}

export function setProfile(p) {
  cfg.profile = { ...cfg.profile, ...p };
  save();
  emit('profile', cfg.profile);
}

// --- Freunde & Verlauf -----------------------------------------------------
export const findFriend = (code) => cfg.friends.find((f) => f.code === code);
/** Wer beitritt, zählt nur mit passendem Schlüssel als Freund – ein Code lässt sich fälschen. */
export const friendByKey = (key) => (key ? cfg.friends.find((f) => f.key === key) : undefined);

export function upsertFriend(code, name, patch = {}) {
  const f = friendByKey(patch.key) || findFriend(code);
  if (f) Object.assign(f, { name: name || f.name, code: code || f.code }, patch);
  else cfg.friends.unshift({ code, name: name || code, key: '', trusted: false, added: Date.now(), ...patch });
  save();
  emit('friends');
}

export function removeFriend(code) {
  cfg.friends = cfg.friends.filter((f) => f.code !== code);
  save();
  emit('friends');
}

/** Bekannter Schlüssel zu einem Code: vom Freund, sonst aus dem Verlauf. */
export const knownKey = (code) => findFriend(code)?.key || cfg.history.find((h) => h.code === code)?.key || '';

export function forgetKey(code) {
  const f = findFriend(code);
  if (f) Object.assign(f, { key: '', trusted: false });
  cfg.history = cfg.history.filter((h) => h.code !== code);
  save();
  emit('friends');
  emit('history');
}

export function addHistory(code, name, key) {
  cfg.history = [{ code, name, key, at: Date.now() }, ...cfg.history.filter((h) => h.code !== code)].slice(0, 20);
  save();
  emit('history');
}

// --- System-Protokoll ------------------------------------------------------
export const logs = [];
export function log(msg, level = 'info', { fromRust = false } = {}) {
  logs.push({ ts: Date.now(), msg: String(msg), level });
  if (logs.length > 400) logs.shift();
  if (level === 'error') console.error('[sc]', msg);
  if (!fromRust) call('log_write', { level, msg: String(msg) }).catch(() => {});
  emit('log');
}
