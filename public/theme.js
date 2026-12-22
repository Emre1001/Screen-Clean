// Vor dem ersten Zeichnen: Erscheinungsbild und Animationsstufe setzen, damit nichts aufblitzt.
(function () {
  var r = document.documentElement;
  var get = function (k) { try { return localStorage.getItem(k); } catch (e) { return null; } };
  var p = get('theme') || 'system';
  r.dataset.theme = p === 'dark' || (p === 'system' && matchMedia('(prefers-color-scheme: dark)').matches) ? 'dark' : 'light';
  var m = get('motion');
  if (m === 'off') r.classList.add('no-motion');
  else if (m === 'soft' || matchMedia('(prefers-reduced-motion: reduce)').matches) r.classList.add('soft-motion');
})();
