import { connect } from './cdp.mjs';
const p = await connect(process.env.CDP_FILTER || '127.0.0.1:8787');
await p.send('Page.reload', { ignoreCache: true });
await p.sleep(2500);
for (let i = 0; i < 20; i++) {
  const cls = await p.ev("document.body.className");
  if (/is-console/.test(cls)) break;
  await p.sleep(400);
}
console.log('view after reload=', await p.ev("document.body.className"));
await p.netStart();
const rect = JSON.parse(await p.ev("JSON.stringify(document.getElementById('screen-canvas').getBoundingClientRect())"));
const q = { x: Math.round(rect.left + rect.width * 0.5), y: Math.round(rect.top + rect.height * 0.5) };
await p.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: q.x, y: q.y, button: 'none', buttons: 0 });
await p.sleep(600);
console.log('toast1=', JSON.stringify(await p.ev("document.getElementById('toast').hidden ? '' : document.getElementById('toast').textContent")));
await p.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: q.x + 30, y: q.y + 20, button: 'none', buttons: 0 });
await p.sleep(500);
await p.send('Input.dispatchKeyEvent', { type: 'keyDown', code: 'KeyY', key: 'y', text: 'y', windowsVirtualKeyCode: 89, nativeVirtualKeyCode: 89 });
await p.sleep(400);
console.log('toast2=', JSON.stringify(await p.ev("document.getElementById('toast').hidden ? '' : document.getElementById('toast').textContent")));
await p.send('Input.dispatchKeyEvent', { type: 'keyUp', code: 'KeyY', key: 'y', windowsVirtualKeyCode: 89, nativeVirtualKeyCode: 89 });
await p.sleep(300);
console.log('payloads=', JSON.stringify(p.inputReqs()));
p.close();
