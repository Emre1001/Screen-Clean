// Fenster, die von überall kommen können: Anfragen, Sprache, Update.
import { call, isTauri, isWeb, on } from '../lib/bridge.js';
import { host } from '../lib/host.js';
import { fmtCode } from '../lib/net.js';
import { cfg, onEvent } from '../lib/store.js';
import { avatar, button, dialog, dialogHead, h, icon, mount, setText, t } from '../lib/ui.js';
import { seal, timerBar } from './parts.js';

const ASK_MS = 60_000;
const answered = () => new Promise((r) => setTimeout(r, 520));

/** Jemand möchte zuschauen. Schließt sich von selbst, wenn die Anfrage erledigt ist. */
export function joinRequest(r) {
  const lock = seal('closed', 34);
  let settled = false;
  const answer = (run, ok) => async () => {
    if (settled) return;
    settled = true;
    off();
    if (ok) {
      lock.set('done');
      run();
      await answered();
    } else run();
    close();
  };
  const close = dialog({
    label: t('notify.join.title'),
    fixed: true,
    body: () => [
      dialogHead(r.name, t('req.watch'), avatar(r.name, r.color, 52)),
      r.sas && h('div.sas', lock, h('span', h('small', t('sas.title')), h('b', r.sas))),
      r.sas && h('p.hint', { style: { margin: '10px 4px 0' } }, t('sas.hint')),
      r.suspicious && h('div.notice.bad', icon('ShieldAlert'), h('p', t('req.suspicious'))),
      h('div.btn-row.end',
        button('btn-quiet', '', t('req.decline'), answer(() => host.deny(r.id), false)),
        button('btn-soft', 'ShieldCheck', t('req.always'), answer(() => host.accept(r, true), true), { title: t('req.always.tip') }),
        button('btn-primary', 'Check', t('req.accept'), answer(() => host.accept(r), true))),
      timerBar(ASK_MS),
    ],
  });
  const off = onEvent('host:changed', () => {
    if (settled || host.pending.get(r.id)?.link === r.link) return;
    settled = true;
    off();
    close();
  });
}

/** Ein Zuschauer möchte Maus und Tastatur. */
export function controlRequest(v) {
  let settled = false;
  const done = (run) => () => {
    if (settled) return;
    settled = true;
    off();
    clearTimeout(timer);
    run?.();
    close();
  };
  const close = dialog({
    label: t('notify.control.title'),
    fixed: true,
    body: () => [
      dialogHead(v.name, t('req.control'), avatar(v.name, v.color, 52)),
      h('div.notice.calm', icon('Shield'), h('p', t('req.control.hint'), ' ', h('span.keys', h('kbd', t('kbd.ctrl')), h('kbd', 'Shift'), h('kbd', 'X')))),
      h('div.btn-row.end', button('btn-quiet', '', t('req.decline'), done(() => host.denyControl(v.id))), button('btn-primary', 'Gamepad2', t('req.allow'), done(() => host.setController(v.id)))),
      timerBar(ASK_MS),
    ],
  });
  const timer = setTimeout(done(() => host.denyControl(v.id)), ASK_MS);
  const off = onEvent('host:changed', () => (!host.viewers.has(v.id) || !host.sharing) && done()());
}

// --- Sprache ------------------------------------------------------------------------
export const languageName = () => {
  const p = window.I18n.preference();
  return p === 'system' ? t('language.system') : window.I18n.nameOf(p);
};

export function languageDialog() {
  const I = window.I18n;
  dialog({
    label: t('language.title'),
    focus: '[aria-checked=true]',
    body: (close) => [
      dialogHead(t('language.title'), '', h('span.dialog-ic', icon('Languages', 22)), close),
      h('div.lang-list', { role: 'radiogroup' }, [['system', t('language.system')], ...I.languages().map((l) => [l.code, l.name])].map(([code, name]) =>
        h('button', { type: 'button', role: 'radio', 'aria-checked': String(I.preference() === code), onclick: () => { close(); I.setLanguage(code, { animate: false }); } }, name, I.preference() === code && icon('Check')))),
    ],
  });
}

// --- Updates ------------------------------------------------------------------------
const mem = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* dann fragt es eben erneut */ } },
};
let busy = false;

/** Sucht nach einer neuen Version → 'none' | 'available' | 'error' */
export async function checkUpdate(manual = false) {
  if (busy || (!isTauri && !isWeb)) return 'none';
  busy = true;
  try {
    const info = await call('update_check');
    if (!info) return 'none';
    if (manual || (mem.get('update.skipped') !== info.version && Number(mem.get('update.remindAfter') || 0) < Date.now())) updateDialog(info);
    return 'available';
  } catch (e) {
    console.error('[update]', e);
    return 'error';
  } finally {
    busy = false;
  }
}

export function startUpdates() {
  const run = () => cfg.settings.autoUpdate && !host.sharing && checkUpdate();
  setTimeout(run, 6000);
  setInterval(run, 6 * 3600_000);
}

function updateDialog(info) {
  const body = h('div');
  const show = (...x) => mount(body, x);
  const head = (key, sub, bad) => dialogHead(t(key), sub, h(`span.dialog-ic${bad ? '.bad' : ''}`, icon(bad ? 'TriangleAlert' : 'Download', 22)));
  const close = dialog({ label: t('update.title'), fixed: true, body: () => body });
  function offer() {
    show(head('update.title', t('update.body', { version: info.version, current: info.current })),
      info.notes && h('div.notes.selectable', String(info.notes).slice(0, 4000)),
      h('div.btn-row.end',
        button('btn-quiet', '', t('update.skip'), () => { mem.set('update.skipped', info.version); close(); }),
        button('btn-soft', '', t('update.later'), () => { mem.set('update.remindAfter', String(Date.now() + 86_400_000)); close(); }),
        button('btn-primary', 'Download', t('update.install'), install)));
  }
  async function install() {
    const fill = h('i');
    const bar = h('div.bar.indet', fill);
    const pct = h('p.hint.num', { style: { marginTop: '8px', textAlign: 'end' } }, ' ');
    show(head('update.downloading', t('update.version', { version: info.version })), bar, pct);
    const off = await on('update:progress', ({ percent }) => {
      bar.classList.remove('indet');
      fill.style.transform = `scaleX(${percent / 100})`;
      setText(pct, `${Math.round(percent)} %`);
    });
    try {
      await call('update_install');
      show(head('update.installing', t('update.installing.hint')), h('div.bar.indet', h('i')));
    } catch (e) {
      console.error('[update]', e);
      show(head('update.error', t('update.errorBody'), true), h('div.btn-row.end', button('btn-quiet', '', t('common.close'), () => close()), button('btn-primary', 'RefreshCw', t('update.retry'), install)));
    } finally {
      off();
    }
  }
  offer();
}
