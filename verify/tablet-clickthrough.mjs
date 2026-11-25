import { connect } from './cdp.mjs';
const p = await connect();
await p.netStart();
const rect = JSON.parse(await p.ev("JSON.stringify(document.getElementById('screen-canvas').getBoundingClientRect())"));
// PC 1536x864 上的窗口中心 (550,500) 换算成画面比例
const fx = 550/1536, fy = 500/864;
const q = { x: Math.round(rect.left + rect.width*fx), y: Math.round(rect.top + rect.height*fy) };
await p.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: q.x, y: q.y, button: 'none', buttons: 0 });
await p.sleep(300);
await p.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: q.x, y: q.y, button: 'left', buttons: 1, clickCount: 1 });
await p.sleep(60);
await p.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: q.x, y: q.y, button: 'left', buttons: 0, clickCount: 1 });
await p.sleep(500);
await p.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: q.x, y: q.y, button: 'right', buttons: 2, clickCount: 1 });
await p.sleep(60);
await p.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: q.x, y: q.y, button: 'right', buttons: 0, clickCount: 1 });
await p.sleep(500);
console.log('payloads=', JSON.stringify(p.inputReqs()));
p.close();