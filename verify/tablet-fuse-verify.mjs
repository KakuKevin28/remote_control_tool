import { connect } from './cdp.mjs';

const c = await connect();
const read = () => c.ev(`(() => {
  const canvas = document.getElementById('screen-canvas');
  const d = window.palmDiag ? window.palmDiag() : {};
  return {
    body: document.body.className,
    fused: document.body.classList.contains('is-fused'),
    cursor: canvas ? getComputedStyle(canvas).cursor : null,
    immersive: d.immersive,
    fusedDiag: d.fused,
    hoverCount: d.hoverCount,
    cursorHidden: d.cursorHidden
  };
})()`);
const out = {};
try {
  out.initial = await read();
  await c.ev('window.palmImmersive(false)');
  await c.sleep(600);
  out.exited = await read();
  await c.ev('window.palmImmersive(true)');
  await c.sleep(1200);
  out.reentered = await read();
  out.hoverInside = await c.ev('window.palmHover(0.5, 0.5)');
  await c.sleep(150);
  out.afterInside = await read();
  out.hoverTopBar = await c.ev('window.palmHover(0.5, 0.01)');
  await c.sleep(150);
  out.afterTopBar = await read();
  out.hoverInside2 = await c.ev('window.palmHover(0.5, 0.5)');
  await c.sleep(150);
  out.afterInside2 = await read();
  await c.ev('window.palmHover(-1, -1)');
  await c.sleep(150);
  out.clean = await read();
  console.log(JSON.stringify(out, null, 2));
} finally { c.close(); }
