// Verschlüsselung & Identität. Nur WebCrypto, keine eigenen Verfahren.
//
//  1. Code: Daraus (PBKDF2) entstehen die Server-Adresse und ein AES-GCM-Schlüssel.
//     Der Vermittlungsserver sieht den Code nicht, nur die Verbindungsdaten (SDP,
//     Netzwerkadressen). Beide Seiten beweisen sich den Code im direkten Kanal.
//  2. Identität: Jede Installation hat ein ECDSA-Schlüsselpaar. Beide Seiten
//     unterschreiben ein Protokoll aus Schlüsseln, Zufallswerten und den
//     DTLS-Fingerabdrücken der Verbindung – wer dazwischensitzt, fliegt auf.
//  3. Sicherheitscode: sechs Ziffern aus demselben Protokoll zum Vorlesen. Weil
//     der Zuschauer seinen Zufallswert vorher festlegt (Commitment), lässt sich
//     kein passender Code herbeiprobieren.
//
// Bild, Ton und Daten verschlüsselt WebRTC selbst (DTLS-SRTP), von Gerät zu Gerät.
const te = new TextEncoder();
const td = new TextDecoder();
const EC = { name: 'ECDSA', namedCurve: 'P-256' };
const SIGN = { name: 'ECDSA', hash: 'SHA-256' };
const LABEL = 'screen-clean/2';

export const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
export const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
export const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
export const nonce = (n = 16) => b64(crypto.getRandomValues(new Uint8Array(n)));
const sha = (text) => crypto.subtle.digest('SHA-256', te.encode(text));

// --- Code → Adresse + Schlüssel ----------------------------------------------
const rooms = new Map();
/** { id, key } zu einem Code. PBKDF2 kostet ~0,1 s, daher gemerkt. */
export function room(code) {
  if (!rooms.has(code)) {
    if (rooms.size > 50) rooms.clear();
    rooms.set(code, derive(code));
  }
  return rooms.get(code);
}

async function derive(code) {
  const base = await crypto.subtle.importKey('raw', te.encode(code), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: te.encode(LABEL), iterations: 300_000 }, base, 512);
  const key = await crypto.subtle.importKey('raw', bits.slice(32), 'AES-GCM', false, ['encrypt', 'decrypt']);
  return { id: `sc2-${hex(bits.slice(0, 16))}`, key };
}

/** `aad` bindet den Zweck: für etwas anderes lässt sich das Ergebnis nicht öffnen. */
export async function seal(key, obj, aad) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: te.encode(aad) }, key, te.encode(JSON.stringify(obj)));
  return `${b64(iv)}.${b64(ct)}`;
}

export async function unseal(key, text, aad) {
  const [iv, ct] = String(text).split('.').map(unb64);
  const raw = await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: te.encode(aad) }, key, ct);
  return JSON.parse(td.decode(raw));
}

// --- Geräteschlüssel ------------------------------------------------------------
export async function newIdentity() {
  const pair = await crypto.subtle.generateKey(EC, true, ['sign', 'verify']);
  return { jwk: await crypto.subtle.exportKey('jwk', pair.privateKey), pub: b64(await crypto.subtle.exportKey('raw', pair.publicKey)) };
}

export const loadSigner = (jwk) => crypto.subtle.importKey('jwk', jwk, EC, false, ['sign']);
export const sign = async (signer, text) => b64(await crypto.subtle.sign(SIGN, signer, te.encode(text)));

export async function verify(pub, sig, text) {
  try {
    const key = await crypto.subtle.importKey('raw', unb64(pub), EC, false, ['verify']);
    return await crypto.subtle.verify(SIGN, key, unb64(sig), te.encode(text));
  } catch {
    return false;
  }
}

/** Kurze, feste Kennung eines Geräts. */
export const keyId = async (pub) => hex(await sha(pub)).slice(0, 16);
export const commit = async (value) => b64(await sha(`${LABEL}/commit/${value}`));

/** DTLS-Fingerabdruck aus einer SDP. Mehrere verschiedene → ungültig. */
export function fingerprint(sdp) {
  const all = new Set([...String(sdp || '').matchAll(/^a=fingerprint:(\S+ \S+)/gim)].map((m) => m[1].toLowerCase()));
  return all.size === 1 ? [...all][0] : '';
}

/** Was beide Seiten unterschreiben; `v` = Zuschauer, `h` = Host. */
export const transcript = ({ v, h }) => JSON.stringify([LABEL, v.key, v.nonce, v.fp, h.key, h.nonce, h.fp]);

export async function safetyCode(text) {
  const n = new DataView(await sha(`${LABEL}/sas/${text}`)).getUint32(0) % 1_000_000;
  const s = String(n).padStart(6, '0');
  return `${s.slice(0, 3)} ${s.slice(3)}`;
}
