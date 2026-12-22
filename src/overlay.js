// Cursor-Overlay des Hosts: durchsichtiges, klick-durchlässiges Fenster über dem
// geteilten Bildschirm. Zustand kommt per Tauri-Event vom Hauptfenster.
import './vendor/i18n.js';
import './locales/en.js';
import './locales/de.js';
import './locales/tr.js';
import { listen } from '@tauri-apps/api/event';
import { cursorLabel, cursorLayer, floatReaction } from './lib/cursors.js';
import './styles/overlay.css';

const layer = document.getElementById('layer');
const banner = document.getElementById('banner');
const sync = cursorLayer(layer);
const t = (k, p) => window.I18n.t(k, p);
window.I18n.init();

listen('overlay:state', ({ payload: s }) => {
  document.documentElement.className = { off: 'no-motion', soft: 'soft-motion' }[s.motion] || '';
  sync(s.cursors.map((c) => ({ ...c, name: cursorLabel(c.name, s.names) })));
  const ctl = s.controller;
  const key = s.paused ? 'paused' : ctl ? `ctl:${ctl.name}` : '';
  if (key === banner.dataset.key) return;
  banner.dataset.key = key;
  banner.hidden = !key;
  banner.style.setProperty('--c', ctl?.color || '#f0bd6a');
  banner.replaceChildren();
  if (s.paused) banner.append(t('overlay.paused'));
  else if (ctl) {
    const kbd = (x) => Object.assign(document.createElement('kbd'), { textContent: x });
    banner.append(`${t('overlay.control', { name: ctl.name })} `, kbd(t('kbd.ctrl')), kbd('Shift'), kbd('X'));
  }
});
listen('overlay:react', ({ payload }) => floatReaction(layer, payload, [70, 95]));
