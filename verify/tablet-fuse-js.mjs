import { connect } from './cdp.mjs';

const c = await connect();
const read = () => c.ev(`(() => {
  const canvas = document.getElementById('screen-canvas');
  return {
    fused: document.body.classList.contains('is-fused'),
    cursor: canvas ? getComputedStyle(canvas).cursor : null,
    diag: window.palmDiag ? window.palmDiag() : null
  };
})()`);
try {
  const before = await read();
  const ret = await c.ev('window.palmHover(0.5, 0.5)');
  await c.sleep(300);
  const after = await read();
  const ret2 = await c.ev('window.palmHover(-1, -1)');
  await c.sleep(300);
  const reset = await read();
  console.log(JSON.stringify({ before, ret, after, ret2, reset }, null, 2));
} finally { c.close(); }
