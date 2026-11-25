import { connect } from './cdp.mjs';
const p = await connect();
await p.netStart();
console.log('modeBtn before=', (await p.ev("document.getElementById('rail-mode').getAttribute('aria-pressed')")));
// 切到触控板模式
await p.ev("document.getElementById('rail-mode').click(); 'ok'");
await p.sleep(400);
console.log('label now=', (await p.ev("document.getElementById('rail-mode').textContent")).trim());
const r = JSON.parse(await p.ev("JSON.stringify(document.getElementById('screen').getBoundingClientRect())"));
const x1 = r.left + r.width*0.45, y1 = r.top + r.height*0.45;
await p.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: Math.round(x1), y: Math.round(y1), id: 0 }] });
for (let i = 1; i <= 10; i++) { await p.sleep(30); await p.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: Math.round(x1 + i*12), y: Math.round(y1 + i*5), id: 0 }] }); }
await p.sleep(60); await p.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
await p.sleep(400);
console.log('pad drag payloads=', JSON.stringify(p.inputReqs().slice(-3)));
// 双指点按（右键）
const b0 = p.inputReqs().length;
await p.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: Math.round(x1), y: Math.round(y1), id: 0 }, { x: Math.round(x1+60), y: Math.round(y1+60), id: 1 }] });
await p.sleep(80);
await p.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
await p.sleep(500);
console.log('two-finger payloads=', JSON.stringify(p.inputReqs().slice(b0)));
// 恢复用户原来的直点模式
await p.ev("document.getElementById('rail-mode').click(); 'ok'");
await p.sleep(300);
console.log('label restored=', (await p.ev("document.getElementById('rail-mode').textContent")).trim());
p.close();
