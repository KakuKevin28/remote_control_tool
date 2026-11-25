import { connect } from './cdp.mjs';
const p = await connect();
const js = `(() => {
  var mq = function (q) { return window.matchMedia(q).matches; };
  return JSON.stringify({
    hover: mq('(hover: hover)'), hoverNone: mq('(hover: none)'),
    anyHover: mq('(any-hover: hover)'), anyHoverNone: mq('(any-hover: none)'),
    pointerFine: mq('(pointer: fine)'), anyPointerFine: mq('(any-pointer: fine)'),
    touch: navigator.maxTouchPoints,
    hwCount: (window.__hw || []).length,
    hooked: !!window.__hooked2,
    vis: document.visibilityState
  });
})()`;
console.log(await p.ev(js));
p.close();