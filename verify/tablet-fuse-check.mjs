import { connect } from './cdp.mjs';

const c = await connect();
try {
  const out = await c.ev(`(() => {
    const canvas = document.getElementById('screen-canvas');
    const r = canvas ? canvas.getBoundingClientRect() : null;
    const diag = (typeof window.palmDiag === 'function') ? window.palmDiag() : null;
    return {
      href: location.href,
      title: document.title,
      visibility: document.visibilityState,
      body: document.body.className,
      hasNative: !!window.PalmNative,
      hoverFn: typeof window.palmHover,
      fused: document.body.classList.contains('is-fused'),
      cursor: canvas ? getComputedStyle(canvas).cursor : null,
      canvas: r ? { x: r.x, y: r.y, w: r.width, h: r.height } : null,
      diag
    };
  })()`);
  console.log(JSON.stringify(out, null, 2));
} finally { c.close(); }
