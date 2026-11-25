import { connect } from './cdp.mjs';

const c = await connect();
const hook = `(() => {
  if (window.__fuseSentHooked) { window.__fuseSent = []; return 'already'; }
  window.__fuseSent = [];
  window.__fuseSentHooked = true;
  const of = window.fetch;
  window.fetch = function (input, init) {
    try {
      const u = typeof input === 'string' ? input : (input && input.url);
      if (u && u.indexOf('/api/input') >= 0 && init && init.body) {
        window.__fuseSent.push(String(init.body));
        if (window.__fuseSent.length > 200) window.__fuseSent.shift();
      }
    } catch (e) {}
    return of.apply(this, arguments);
  };
  return 'hooked';
})()`;
await c.ev(hook);
const clear = () => c.ev('window.__fuseSent = []');
const read = () => c.ev(`(() => {
  const raw = window.__fuseSent.slice();
  const kinds = {};
  const samples = [];
  for (const body of raw) {
    let v; try { v = JSON.parse(body); } catch (e) { continue; }
    const arr = Array.isArray(v) ? v : [v];
    for (const it of arr) {
      const k = it && it.kind || 'unknown';
      kinds[k] = (kinds[k] || 0) + 1;
      if (samples.length < 12) samples.push(it);
    }
  }
  const d = window.palmDiag ? window.palmDiag() : {};
  return { batches: raw.length, kinds, samples, fused: document.body.classList.contains('is-fused'), cursor: getComputedStyle(document.getElementById('screen-canvas')).cursor, cursorHidden: d.cursorHidden };
})()`);
const mouse = (type, x, y, extra = {}) => c.send('Input.dispatchMouseEvent', Object.assign({ type, x, y, pointerType: 'mouse' }, extra));
const out = {};
try {
  await clear();
  await mouse('mouseMoved', 500, 400, { button: 'none', buttons: 0 });
  await c.sleep(120);
  await mouse('mousePressed', 500, 400, { button: 'left', buttons: 1, clickCount: 1 });
  for (let i = 1; i <= 5; i++) { await c.sleep(18); await mouse('mouseMoved', 500 + i * 12, 400 + i * 8, { button: 'left', buttons: 1 }); }
  await mouse('mouseReleased', 560, 440, { button: 'left', buttons: 0, clickCount: 1 });
  await c.sleep(400);
  out.drag = await read();

  await clear();
  await mouse('mouseWheel', 500, 400, { button: 'none', buttons: 0, deltaX: 0, deltaY: -300 });
  await c.sleep(300);
  out.wheel = await read();

  await clear();
  await mouse('mousePressed', 500, 400, { button: 'right', buttons: 2, clickCount: 1 });
  await mouse('mouseReleased', 500, 400, { button: 'right', buttons: 0, clickCount: 1 });
  await c.sleep(350);
  out.right = await read();

  out.after = await c.ev(`(() => { const d = window.palmDiag(); return { fused: document.body.classList.contains('is-fused'), cursor: getComputedStyle(document.getElementById('screen-canvas')).cursor, hoverCount: d.hoverCount }; })()`);
  console.log(JSON.stringify(out, null, 2));
} finally { c.close(); }
