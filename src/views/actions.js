// Aktionen, die mehrere Ansichten brauchen.
import { emit } from '../lib/store.js';
import { t, toast } from '../lib/ui.js';
import { viewer } from '../lib/viewer.js';

/** Mit einem Code verbinden; die Ansicht geht vom gedrückten Element aus auf. */
export function connect(code, from) {
  const err = viewer.join(code);
  if (err) {
    toast(t(err), { type: 'warn' });
    return false;
  }
  emit('nav', { to: 'session', from });
  return true;
}
