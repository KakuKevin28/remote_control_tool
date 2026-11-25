import { connect } from './cdp.mjs';

const p = await connect(process.env.CDP_FILTER || '192.168.1.100:8787');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
try {
  const box = await p.ev('(function(){var c=document.getElementById("screen-canvas");var r=c.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height};})()');
  const at = (ux, uy) => ({ x: Math.round(box.x + box.w * ux), y: Math.round(box.y + box.h * uy) });
  const a = at(0.3, 0.3), b = at(0.62, 0.66);
  await p.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: a.x, y: a.y, buttons: 0, pointerType: 'mouse' });
  await sleep(200);
  await p.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: a.x, y: a.y, button: 'left', buttons: 1, clickCount: 1, pointerType: 'mouse' });
  await sleep(120);
  for (let i = 1; i <= 6; i += 1) {
    const x = Math.round(a.x + (b.x - a.x) * i / 6);
    const y = Math.round(a.y + (b.y - a.y) * i / 6);
    await p.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'left', buttons: 1, pointerType: 'mouse' });
    await sleep(80);
  }
  await sleep(120);
  await p.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: b.x, y: b.y, button: 'left', buttons: 0, clickCount: 1, pointerType: 'mouse' });
  await sleep(400);
  console.log(JSON.stringify({ box, from: a, to: b, expect: [Math.round(1920 * 0.62), Math.round(1080 * 0.66)] }));
} finally {
  await p.close();
}
