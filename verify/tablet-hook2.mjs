import { connect } from './cdp.mjs';
const p = await connect();
await p.ev(`(() => {
  window.__hw = [];
  window.__sent = [];
  if (window.__hooked2) { return 'already'; }
  window.__hooked2 = true;
  var rec = function (t) { return function (e) {
    window.__hw.push({ t: t, pt: e.pointerType || '', x: Math.round(e.clientX || 0), y: Math.round(e.clientY || 0), b: e.button, bs: e.buttons, k: e.key || '' });
    if (window.__hw.length > 400) { window.__hw.shift(); }
  }; };
  ['pointermove','pointerover','pointerenter','pointerdown','pointerup','mousemove','pointerrawupdate','wheel'].forEach(function (t) {
    document.addEventListener(t, rec(t), true);
  });
  var of = window.fetch;
  window.fetch = function (u, o) {
    try { if (String(u).indexOf('/api/input') >= 0) { window.__sent.push(o && o.body ? String(o.body) : ''); if (window.__sent.length > 400) { window.__sent.shift(); } } } catch (err) {}
    return of.apply(this, arguments);
  };
  return 'hooked2';
})()`);
console.log('hooked2=', await p.ev('!!window.__hooked2'));
console.log('listenersProbe=', await p.ev("document.getElementById('screen') ? 'screen ok' : 'no screen'"));
p.close();