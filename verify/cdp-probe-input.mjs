import { connect } from './cdp.mjs';
const p = await connect('192.168.1.100:8787');
await p.send('Page.bringToFront');
await p.sleep(800);
console.log('vis:', await p.ev("JSON.stringify({vis:document.visibilityState,focus:document.hasFocus(),cls:document.body.className})"));
try { await p.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 500, y: 400, id: 1 }] }, 8000); console.log('touchStart ok'); }
catch (e) { console.log('touchStart FAIL:', e.message); }
await p.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }, 8000).catch(e => console.log('end fail', e.message));
p.close();