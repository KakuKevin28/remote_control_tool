import { connect } from './cdp.mjs';
const p = await connect();
await p.ev(`(() => {
  window.__hw = window.__hw || [];
  window.__sent = window.__sent || [];
  if (!window.__hooked) {
    window.__hooked = true;
    ['pointermove','pointerdown','pointerup','keydown','keyup','wheel','contextmenu'].forEach(function (t) {
      document.addEventListener(t, function (e) {
        window.__hw.push({ t: t, pt: e.pointerType || '', x: Math.round(e.clientX || 0), y: Math.round(e.clientY || 0), b: e.button, k: e.key || '', code: e.code || '' });
      }, true);
    });
    var of = window.fetch;
    window.fetch = function (u, o) {
      try { if (String(u).indexOf('/api/input') >= 0) { window.__sent.push(o && o.body ? String(o.body) : ''); } } catch (err) {}
      return of.apply(this, arguments);
    };
  }
  return 'hooked';
})()`);
console.log('hooked=', await p.ev("!!window.__hooked"));
console.log('hwlen=', await p.ev("window.__hw.length"));
p.close();