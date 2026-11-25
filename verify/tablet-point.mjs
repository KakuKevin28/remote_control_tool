import { connect } from './cdp.mjs';
const p = await connect();
await p.netStart();
const rect = JSON.parse(await p.ev("JSON.stringify(document.getElementById('screen-canvas').getBoundingClientRect())"));
const pt = (fx, fy) => ({ x: Math.round(rect.left + rect.width*fx), y: Math.round(rect.top + rect.height*fy) });
async function hover(fx, fy) {
  const q = pt(fx, fy);
  await p.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: q.x, y: q.y, button: 'none', buttons: 0 });
  await p.sleep(400);
  console.log('hover', fx, fy, '->', JSON.stringify(p.inputReqs().slice(-1)));
}
await hover(0.25, 0.3);
await hover(0.75, 0.7);
await hover(0.5, 0.5);
p.close();