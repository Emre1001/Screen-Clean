// Bildqualität: Profile, Aufnahme, Encoder-Wahl, Start-Bitrate.
//
// Warum es vorher bei 720p/5 FPS hing: Ohne Hinweis behandelt WebRTC einen
// Bildschirm wie eine Präsentation und opfert zuerst die Bildrate. Dazu startet
// es bei ~300 kbit/s und tastet sich langsam hoch. Beides regeln wir hier selbst.

/**
 * Bildrate: so viel, wie Bildschirm, Grafikkarte und Leitung hergeben – `fps` ist nur
 * der Deckel. Unter `min` sinkt lieber die Auflösung. height 0 = Original.
 * hint 'motion' = Echtzeitvideo, 'text' = Schärfe zuerst.
 */
export const PRESETS = {
  auto: { fps: 120, min: 45, height: 1440, bitrate: 40, hint: 'motion' },
  gaming: { fps: 240, min: 75, height: 1080, bitrate: 50, hint: 'motion' },
  text: { fps: 60, min: 0, height: 0, bitrate: 20, hint: 'text' },
  saver: { fps: 30, min: 20, height: 720, bitrate: 4, hint: 'motion' },
};

export const CODECS = ['H264', 'H265', 'AV1', 'VP9', 'VP8'];
export const codecName = (c) => ({ H264: 'H.264', H265: 'H.265' })[c] || c;
const mimeOf = (c) => c.mimeType.split('/')[1].toUpperCase();

export function qualityFor(s) {
  if (s.quality !== 'manual') return PRESETS[s.quality] || PRESETS.auto;
  return { ...s.manual, min: s.manual.fps * 0.6, hint: 'motion' };
}

export function captureOptions(s) {
  const q = qualityFor(s);
  return {
    video: { frameRate: { ideal: q.fps, max: q.fps }, cursor: 'always' },
    audio: s.audio && { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 2, suppressLocalAudioPlayback: false },
    systemAudio: s.audio ? 'include' : 'exclude',
    selfBrowserSurface: 'exclude',
    surfaceSwitching: 'include',
    monitorTypeSurfaces: 'include',
  };
}

export async function applyToTrack(track, s) {
  if (!track) return;
  const q = qualityFor(s);
  track.contentHint = q.hint;
  await track.applyConstraints({ frameRate: { ideal: q.fps, max: q.fps } }).catch(() => {});
}

/** Tatsächliche Bildgröße einer Spur, sobald das erste Bild da ist. */
export async function realSize(track) {
  const v = document.createElement('video');
  v.muted = true;
  v.srcObject = new MediaStream([track]);
  await new Promise((r) => {
    v.onloadedmetadata = r;
    setTimeout(r, 1500);
  });
  const { width = 0, height = 0 } = track.getSettings();
  const size = { width: v.videoWidth || width, height: v.videoHeight || height };
  v.srcObject = null;
  return size;
}

/** Obergrenzen live auf den Video-Sender anwenden. */
/** `h`: echte Höhe der Quelle; getSettings() meldet vor dem ersten Bild Fantasiewerte. */
export async function applyToSender(sender, s, h = 0, { cap = 0, fps = 0 } = {}) {
  if (!sender?.track) return;
  const q = qualityFor(s);
  const p = sender.getParameters();
  if (!p.encodings?.length) return; // noch nicht ausgehandelt
  const want = Math.min(q.height || Infinity, cap || Infinity);
  Object.assign(p.encodings[0], {
    maxBitrate: q.bitrate * 1e6,
    maxFramerate: Math.min(q.fps, fps || q.fps),
    scaleResolutionDownBy: h > want ? h / want : 1,
    priority: 'high',
    networkPriority: 'high',
  });
  // WebRTC verkleinert schon, während es die Leitung noch austestet – aus 2K wird
  // so in Sekunden 720p. Die Größe regelt deshalb allein adapt().
  p.degradationPreference = 'maintain-resolution';
  await sender.setParameters(p).catch(() => {});
}

const STEPS = [1440, 1080, 720, 540, 360];
/**
 * Schwache Leitung: WebRTC findet die passende Größe erst nach ~10 s und ruckelt
 * bis dahin. Hier geht es nach zwei schlechten Sekunden eine Stufe tiefer und
 * wieder hoch, sobald lange genug Luft ist. a: Zustand je Zuschauer, a.cap in Zeilen.
 * Gibt true zurück, wenn sich die Stufe geändert hat.
 */
export function adapt(a, st, q, source) {
  if (!st?.fps || q.hint === 'text') return false;
  const now = Math.min(source || Infinity, q.height || Infinity, a.cap || Infinity);
  const tight = ['bandwidth', 'cpu'].includes(st.limit);
  // Mehr Bilder, als der Bildschirm liefert, kann niemand verlangen
  const least = Math.min(q.min, (st.sourceFps || q.fps) * 0.7);
  a.bad = tight && st.fps < least ? (a.bad || 0) + 1 : 0;
  a.good = !tight && st.available > st.kbps * 1500 ? (a.good || 0) + 1 : 0;
  if (a.bad >= 2) {
    const next = STEPS.find((h) => h < now);
    a.bad = 0;
    if (!next) return false;
    // Gleich nach dem Hochschalten wieder eng: nächstes Mal länger warten
    a.hold = a.raised ? Math.min(120, (a.hold || 12) * 2) : a.hold || 12;
    a.raised = false;
    a.cap = next;
    return true;
  }
  if (a.cap && a.good >= (a.hold || 12)) {
    a.good = 0;
    a.raised = true;
    a.cap = STEPS.findLast((h) => h > a.cap) || 0;
    return true;
  }
  return false;
}

const RATES = [120, 90, 60, 45, 30];
/** 2K beginnt mit 60 FPS und steigert sich, solange der Zuschauer mitkommt. */
export const freshAdapt = (q) => (q.hint === 'motion' && q.height > 1080 && q.fps > 60 ? { fps: 60, wait: 6 } : {});
/**
 * Kommt der Zuschauer nicht hinterher, staut sich das Bild bei ihm: Beim Steuern ist
 * das schlimmer als ein paar Bilder weniger. `delay`: sein Bildpuffer in ms,
 * `shown`: Bilder je Sekunde, die er tatsächlich schafft.
 */
export function pace(a, { delay, shown }, sourceFps, q) {
  if (delay == null) return false;
  const now = Math.min(q.fps, sourceFps || q.fps, a.fps || Infinity);
  a.lag = delay > 250 ? (a.lag || 0) + 1 : 0;
  a.calm = delay < 120 ? (a.calm || 0) + 1 : 0;
  // Unter 60 Bilder nur, wenn es wirklich dauerhaft klemmt – nicht wegen eines Rucklers
  if (a.lag >= (now > 60 ? 2 : 6)) {
    a.lag = -3; // der Stau braucht einen Moment, um abzufließen
    const next = RATES.find((f) => f < Math.min(now, shown || now) * 0.95);
    if (!next) return false;
    a.wait = Math.min(300, Math.max(20, (a.wait || 0) * (a.faster ? 2 : 1)));
    a.faster = false;
    a.fps = next;
    return true;
  }
  if (a.fps && a.calm >= (a.wait || 20)) {
    a.calm = 0;
    a.faster = true;
    a.fps = RATES.findLast((f) => f > a.fps) || 0;
    return true;
  }
  return false;
}

// --- Codec -------------------------------------------------------------------------
const caps = (side) => globalThis[side]?.getCapabilities?.('video')?.codecs || [];
export const availableCodecs = () => {
  const names = new Set(caps('RTCRtpSender').map(mimeOf));
  return CODECS.filter((c) => names.has(c));
};

/** Welche Codecs laufen hier über die Grafikkarte? dir: 'encodingInfo' | 'decodingInfo' */
export async function hardwareCodecs(dir) {
  const list = caps(dir === 'encodingInfo' ? 'RTCRtpSender' : 'RTCRtpReceiver');
  const out = [];
  for (const name of CODECS) {
    for (const c of list.filter((x) => mimeOf(x) === name)) {
      const info = await navigator.mediaCapabilities?.[dir]({
        type: 'webrtc',
        video: { contentType: c.sdpFmtpLine ? `${c.mimeType};${c.sdpFmtpLine}` : c.mimeType, width: 1920, height: 1080, bitrate: 12e6, framerate: 60 },
      }).catch(() => null);
      if (info?.supported && info.powerEfficient) {
        out.push(name);
        break;
      }
    }
  }
  return out;
}

/**
 * Reihenfolge der Codecs. „Auto“: was der Host in Hardware kodiert und der
 * Zuschauer in Hardware dekodiert, H.264 zuerst (geringste Verzögerung). Ohne
 * Hardware VP8: nutzt mehrere Kerne und regelt am feinsten.
 */
export function codecOrder(wish, hostHw = [], viewerHw = []) {
  const both = hostHw.filter((c) => viewerHw.includes(c));
  const auto = [...new Set([...both, ...hostHw, 'VP8', ...CODECS])];
  return wish && wish !== 'auto' ? [...new Set([wish, ...auto])] : auto;
}

export function sortCodecs(codecs, order) {
  const helper = /^(RTX|RED|ULPFEC|FLEXFEC-03)$/;
  const rank = (c) => {
    const n = mimeOf(c);
    if (helper.test(n)) return 100;
    const i = order.indexOf(n);
    // Innerhalb von H.264: Paketierung 1 (große Bilder) und High-Profil bevorzugen
    const f = c.sdpFmtpLine || '';
    return (i < 0 ? 50 : i) + (/packetization-mode=0/.test(f) ? 0.5 : 0) + (/profile-level-id=64/i.test(f) ? 0 : 0.2);
  };
  return [...codecs].sort((a, b) => rank(a) - rank(b));
}

export function preferCodecs(transceiver, order) {
  const list = sortCodecs(caps('RTCRtpSender'), order);
  if (!list.length || !transceiver.setCodecPreferences) return;
  try {
    transceiver.setCodecPreferences(list);
  } catch {
    /* dann gilt die Reihenfolge des Browsers */
  }
}

/**
 * Antwort des Zuschauers nachschärfen: sofort mit brauchbarer Bitrate starten,
 * H.264 ohne 720p-Grenze (Level 5.2), Ton in Stereo.
 */
export function tuneSdp(sdp, { start, max }) {
  const kinds = {};
  let kind = '';
  const lines = sdp.split('\r\n');
  for (const l of lines) {
    if (l.startsWith('m=')) kind = l.slice(2, 7);
    const m = l.match(/^a=rtpmap:(\d+) ([\w-]+)\//);
    if (m) kinds[m[1]] = { kind, codec: m[2].toUpperCase() };
  }
  const rate = `x-google-start-bitrate=${Math.round(start / 1000)};x-google-max-bitrate=${Math.round(max / 1000)}`;
  const seen = new Set();
  const extra = (pt) => {
    const k = kinds[pt];
    if (k?.kind === 'video' && CODECS.includes(k.codec)) return rate;
    return k?.codec === 'OPUS' ? 'maxaveragebitrate=192000' : '';
  };
  let out = lines.map((l) => {
    const m = l.match(/^a=fmtp:(\d+) (.*)$/);
    if (!m || !extra(m[1])) return l;
    seen.add(m[1]);
    const params = kinds[m[1]].codec === 'H264' ? m[2].replace(/(profile-level-id=[0-9a-f]{4})[0-9a-f]{2}/i, '$134') : m[2];
    return `a=fmtp:${m[1]} ${params};${extra(m[1])}`;
  });
  out = out.flatMap((l) => {
    const pt = l.match(/^a=rtpmap:(\d+) /)?.[1];
    return pt && !seen.has(pt) && extra(pt) ? [l, `a=fmtp:${pt} ${extra(pt)}`] : [l];
  });
  return out.join('\r\n');
}
