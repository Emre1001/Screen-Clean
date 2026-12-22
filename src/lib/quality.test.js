// node --test src/lib/*.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { adapt, codecOrder, pace, qualityFor, sortCodecs, tuneSdp } from './quality.js';

const SDP = [
  'v=0',
  'm=audio 9 UDP/TLS/RTP/SAVPF 111',
  'a=rtpmap:111 opus/48000/2',
  'a=fmtp:111 minptime=10',
  'm=video 9 UDP/TLS/RTP/SAVPF 96 97 102',
  'a=rtpmap:96 VP8/90000',
  'a=rtpmap:97 rtx/90000',
  'a=fmtp:97 apt=96',
  'a=rtpmap:102 H264/90000',
  'a=fmtp:102 packetization-mode=1;profile-level-id=42e01f',
  '',
].join('\r\n');

test('tuneSdp: Start-Bitrate, H.264-Level und Ton', () => {
  const out = tuneSdp(SDP, { start: 8e6, max: 25e6 });
  assert.match(out, /a=fmtp:96 x-google-start-bitrate=8000;x-google-max-bitrate=25000/);
  assert.match(out, /a=fmtp:102 packetization-mode=1;profile-level-id=42e034;x-google-start-bitrate=8000/);
  assert.match(out, /a=fmtp:111 minptime=10;maxaveragebitrate=192000/);
  assert.match(out, /a=fmtp:97 apt=96\r\n/);
});

test('codecOrder: gemeinsame Hardware zuerst, sonst VP8', () => {
  assert.equal(codecOrder('auto', ['H264', 'AV1'], ['AV1'])[0], 'AV1');
  assert.equal(codecOrder('auto', [], [])[0], 'VP8');
  assert.equal(codecOrder('VP9', ['H264'], ['H264'])[0], 'VP9');
});

test('sortCodecs behält alle Einträge und stellt RTX ans Ende', () => {
  const c = ['video/rtx', 'video/VP8', 'video/H264'].map((mimeType) => ({ mimeType }));
  assert.deepEqual(sortCodecs(c, ['H264', 'VP8']).map((x) => x.mimeType), ['video/H264', 'video/VP8', 'video/rtx']);
});

test('qualityFor', () => {
  assert.equal(qualityFor({ quality: 'manual', manual: { fps: 144, height: 1440, bitrate: 40 } }).fps, 144);
  assert.equal(qualityFor({ quality: 'gibtsnicht' }).height, 1440);
});

test('adapt: runter bei schwacher Leitung, später wieder hoch', () => {
  const a = {};
  const q = qualityFor({ quality: 'auto' });
  const bad = { fps: 12, limit: 'bandwidth', available: 3e6, kbps: 3000 };
  const good = { fps: 60, limit: '', available: 30e6, kbps: 5000 };
  assert.equal(adapt(a, bad, q, 1440), false);
  assert.equal(adapt(a, bad, q, 1440), true);
  assert.equal(a.cap, 1080);
  for (let i = 0; i < 11; i++) assert.equal(adapt(a, good, q, 1440), false);
  assert.equal(adapt(a, good, q, 1440), true);
  assert.equal(a.cap, 1440);
  // Ruhiger Desktop: wenig Bilder, aber keine Bremse → nichts tun
  assert.equal(adapt({}, { fps: 2, limit: '', available: 1, kbps: 1 }, q, 1440), false);
});

test('pace: staut es sich beim Zuschauer, gibt es weniger Bilder', () => {
  const a = {};
  const q = qualityFor({ quality: 'gaming' });
  assert.equal(pace(a, { delay: 900, shown: 98 }, 120, q), false);
  assert.equal(pace(a, { delay: 900, shown: 98 }, 120, q), true);
  assert.equal(a.fps, 90);
  assert.equal(pace(a, { delay: 900, shown: 98 }, 120, q), false);
  for (let i = 0; i < 19; i++) assert.equal(pace(a, { delay: 10, shown: 90 }, 120, q), false);
  assert.equal(pace(a, { delay: 10, shown: 90 }, 120, q), true);
  assert.equal(a.fps, 120);
});
