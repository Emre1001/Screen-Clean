// Prüft Verschlüsselung, Eingangsprüfung und Sprachdateien.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import * as C from './crypto.js';
import * as safe from './safe.js';

test('Code-Nachweis: nur mit dem richtigen Code und Zweck zu öffnen', async () => {
  const a = await C.room('ABC234');
  const b = await C.room('ABC235');
  assert.notEqual(a.id, b.id);
  assert.ok(!a.id.includes('ABC234'));
  const e = await C.seal(a.key, { x: 1 }, 'v>h');
  assert.deepEqual(await C.unseal(a.key, e, 'v>h'), { x: 1 });
  await assert.rejects(C.unseal(b.key, e, 'v>h'));
  await assert.rejects(C.unseal(a.key, e, 'x>h'));
});

test('Geräteschlüssel: fremde Unterschrift fällt auf', async () => {
  const one = await C.newIdentity();
  const two = await C.newIdentity();
  const sig = await C.sign(await C.loadSigner(one.jwk), 'hallo');
  assert.equal(await C.verify(one.pub, sig, 'hallo'), true);
  assert.equal(await C.verify(one.pub, sig, 'hallo!'), false);
  assert.equal(await C.verify(two.pub, sig, 'hallo'), false);
  assert.match(await C.keyId(one.pub), /^[0-9a-f]{16}$/);
});

test('Eingaben von außen werden geprüft', () => {
  assert.equal(safe.line('Ev\u202eil\u0000 '), 'Evil');
  assert.equal(safe.color('red;background:url(x)'), safe.PALETTE[0]);
  assert.equal(safe.unit(NaN), false);
  assert.equal(safe.num(Infinity), null);
  assert.equal(safe.chatMsg({ text: 'x', from: '<b>' }), null);
  const may = safe.limiter(2, 1000);
  assert.deepEqual([may(), may(), may()], [true, true, false]);
});

const root = new URL('..', import.meta.url);
const files = ['main.js', 'overlay.js', ...['lib', 'views'].flatMap((d) => readdirSync(new URL(d, root)).filter((f) => f.endsWith('.js') && !f.includes('.test.')).map((f) => `${d}/${f}`))];
const code = files.map((f) => readFileSync(new URL(f, root), 'utf8')).join('\n');
const dict = Object.fromEntries(['de', 'en', 'tr'].map((l) => {
  let d;
  // eslint-disable-next-line no-new-func
  new Function('I18n', readFileSync(new URL(`locales/${l}.js`, root), 'utf8'))({ register: (_, m) => (d = m) });
  return [l, d];
}));

test('Sprachen: gleiche Schlüssel, gleiche Platzhalter', () => {
  const holes = (s) => [...s.matchAll(/\{\w+\}/g)].map((m) => m[0]).sort().join();
  for (const l of ['en', 'tr']) {
    assert.deepEqual(Object.keys(dict[l]).sort(), Object.keys(dict.de).sort());
    for (const k of Object.keys(dict.de)) assert.equal(holes(dict[l][k]), holes(dict.de[k]), `${l}: ${k}`);
  }
});

test('Sprachen: jeder benutzte Schlüssel existiert', () => {
  const has = (k) => k in dict.de || `${k}_other` in dict.de;
  const used = new Set();
  for (const m of code.matchAll(/\bt\(\s*'([\w.]+)'/g)) used.add(m[1]);
  for (const m of code.matchAll(/'((?:reason|net|join|share\.net|combo|notify)\.[\w.]+)'/g)) used.add(m[1]);
  for (const m of code.matchAll(/\b(?:tog|pick)\('\w+', '([\w.]+)'/g)) used.add(m[1]).add(`${m[1]}.hint`);
  for (const s of ['idle', 'connecting', 'waiting', 'reconnecting', 'ended']) used.add(`session.${s}`);
  for (const s of ['online', 'connecting', 'busy', 'error', 'offline']) used.add(`status.${s}`);
  for (const s of ['share', 'join', 'friends', 'settings']) used.add(`nav.${s}`);
  for (const s of ['profile', 'look', 'picture', 'access', 'watching', 'network', 'system', 'about']) used.add(`settings.${s}`);
  for (const s of ['lan', 'p2p', 'relay']) used.add(`route.${s}`);
  for (const s of ['cpu', 'bandwidth', 'other']) used.add(`limit.${s}`);
  assert.deepEqual([...used].filter((k) => !has(k)), []);
});
