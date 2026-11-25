import { connect } from './cdp.mjs';
const p = await connect(process.env.CDP_FILTER || '127.0.0.1:8787');
await p.netStart();
const rect = JSON.parse(await p.ev("JSON.stringify(document.getElementById('screen-canvas').getBoundingClientRect())"));
const pt = (fx, fy) => ({ x: Math.round(rect.left + rect.width * fx), y: Math.round(rect.top + rect.height * fy) });
const q = pt(0.3503, 0.5498);
await p.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: q.x, y: q.y, button: 'none', buttons: 0 });
await p.sleep(150);
await p.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: q.x, y: q.y, button: 'left', buttons: 1, clickCount: 1 });
await p.sleep(80);
await p.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: q.x, y: q.y, button: 'left', buttons: 0, clickCount: 1 });
await p.sleep(400);
// 再来一次右键（弹层按键验证已做，这里只验证按钮语义到 Windows）
await p.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: q.x, y: q.y, button: 'right', buttons: 2, clickCount: 1 });
await p.sleep(80);
await p.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: q.x, y: q.y, button: 'right', buttons: 0, clickCount: 1 });
await p.sleep(400);
console.log('payloads=', JSON.stringify(p.inputReqs()));
p.close();
