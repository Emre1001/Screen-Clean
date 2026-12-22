// Live-Diagnose aus RTCPeerConnection.getStats().

const ROUTES = { host: 'lan', srflx: 'p2p', prflx: 'p2p', relay: 'relay' }; // Schlüssel für route.* in den Sprachdateien

/**
 * Liest Video-Stats. `dir` = 'in' (Viewer) oder 'out' (Host).
 * `prev` ist das letzte Ergebnis (für Bitrate aus Byte-Deltas).
 */
export async function readStats(pc, dir, prev) {
  if (!pc || pc.connectionState === 'closed') return null;
  const report = await pc.getStats().catch(() => null);
  if (!report) return null;
  const type = dir === 'in' ? 'inbound-rtp' : 'outbound-rtp';
  const s = { ts: performance.now(), bytes: 0, fps: 0, width: 0, height: 0, codec: '', rtt: null, loss: 0, route: '', encoder: '', limit: '', hw: false, available: 0, delay: null, jb: 0, jbn: 0, enc: null, encT: 0, encN: 0 };
  let pair;
  s.source = prev?.source || 0;
  report.forEach((r) => {
    if (r.type === type && r.kind === 'video') {
      s.bytes = r.bytesReceived ?? r.bytesSent ?? 0;
      s.fps = Math.round(r.framesPerSecond || 0);
      s.width = r.frameWidth || 0;
      s.height = r.frameHeight || 0;
      s.codec = report.get(r.codecId)?.mimeType?.split('/')[1] || '';
      s.encoder = r.encoderImplementation || r.decoderImplementation || '';
      s.limit = r.qualityLimitationReason && r.qualityLimitationReason !== 'none' ? r.qualityLimitationReason : '';
      s.hw = r.powerEfficientEncoder ?? r.powerEfficientDecoder ?? /MediaFoundation|D3D11|External|NVENC|VAAPI|Hardware/i.test(s.encoder);
      if (dir === 'out') {
        // Zeit pro Bild im Encoder seit der letzten Messung
        s.encT = r.totalEncodeTime || 0;
        s.encN = r.framesEncoded || 0;
        const n = s.encN - (prev?.encN || 0);
        s.enc = n > 0 ? Math.round(((s.encT - (prev?.encT || 0)) / n) * 1000) : null;
      }
      if (dir === 'in') {
        s.jb = r.jitterBufferDelay || 0;
        s.jbn = r.jitterBufferEmittedCount || 0;
        const n = s.jbn - (prev?.jbn || 0);
        s.delay = n > 0 ? Math.round(((s.jb - (prev?.jb || 0)) / n) * 1000) : null;
        // Verlust der letzten Sekunde, nicht seit Beginn
        s.got = r.packetsReceived || 0;
        s.lost = Math.max(0, r.packetsLost || 0);
        const lost = Math.max(0, s.lost - (prev?.lost || 0));
        const total = s.got - (prev?.got || 0) + lost;
        s.loss = total > 0 ? (100 * lost) / total : 0;
      }
    }
    if (r.type === 'media-source' && r.kind === 'video') {
      s.source = r.height || s.source;
      s.sourceFps = r.framesPerSecond || 0;
    }
    // Mehrere Wege können „nominated“ sein; benutzt wird nur dieser
    if (r.type === 'transport' && r.selectedCandidatePairId) pair = report.get(r.selectedCandidatePairId);
  });
  if (pair) {
    s.rtt = pair.currentRoundTripTime != null ? Math.round(pair.currentRoundTripTime * 1000) : null;
    s.available = pair.availableOutgoingBitrate || 0;
    const types = [pair.localCandidateId, pair.remoteCandidateId].map((x) => report.get(x)?.candidateType);
    s.route = types.includes('relay') ? 'relay' : ROUTES[types[0]] || '';
  }
  s.kbps = prev && s.bytes >= prev.bytes ? Math.round(((s.bytes - prev.bytes) * 8) / (s.ts - prev.ts)) : 0;
  return s;
}

export const fmtRate = (kbps) => (kbps >= 1000 ? `${(kbps / 1000).toFixed(1)} Mbit/s` : `${kbps} kbit/s`);
