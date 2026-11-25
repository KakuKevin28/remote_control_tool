// 绝对定位精度检查：把页面坐标映射成电脑屏幕坐标，核对光标落点。
import { connect } from './cdp.mjs';
const p = await connect(process.env.CDP_FILTER || '127.0.0.1:8787');
await p.netStart();
const rect = JSON.parse(await p.ev("JSON.stringify(document.getElementById('screen-canvas').getBoundingClientRect())"));
const fx = parseFloat(process.argv[2]), fy = parseFloat(process.argv[3]);
const q = { x: Math.round(rect.left + rect.width * fx), y: Math.round(rect.top + rect.height * fy) };
await p.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: q.x, y: q.y, button: 'none', buttons: 0 });
await p.sleep(400);
console.log('viewport=', JSON.stringify(q), 'fraction=', fx, fy);
console.log('payloads=', JSON.stringify(p.inputReqs()));
await p.sleep(100);
p.close();
