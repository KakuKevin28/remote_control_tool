import { connect } from './cdp.mjs';
const p = await connect();
await p.netStart();
const center = async (sel) => JSON.parse(await p.ev("(()=>{const e=document.querySelector(" + JSON.stringify(sel) + ");if(!e)return 'null';e.scrollIntoView({block:'center'});const r=e.getBoundingClientRect();return JSON.stringify({x:r.left+r.width/2,y:r.top+r.height/2,w:r.width,h:r.height})})()"));
const tapEl = async (sel) => { const r = await center(sel); if (!r || r.w === 0) throw new Error('not tappable: ' + sel + ' ' + JSON.stringify(r)); await p.tap(r.x, r.y); await p.sleep(400); return r; };
// 输入法（横屏）
await tapEl('#rail [data-act="keys"]');
console.log('inputbar visible:', await p.ev("!document.getElementById('inputbar').hidden"), 'focus:', await p.ev("document.activeElement.id"));
const n = p.inputReqs().length;
await p.send('Input.insertText', { text: 'Palm 输入测试' });
await p.sleep(500);
console.log('ime text requests:', JSON.stringify(p.inputReqs().slice(n)));
console.log('ime value:', JSON.stringify(await p.ev("document.getElementById('ime-input').value")));
const n2 = p.inputReqs().length;
await p.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, text: '\r' });
await p.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
await p.sleep(400);
console.log('enter requests:', JSON.stringify(p.inputReqs().slice(n2)));
await p.shot('verify/tablet-05-ime.png');
// 关闭输入条
await p.ev("document.getElementById('ime-close').click()");
await p.sleep(250);
// 切竖屏
await p.send('Emulation.setDeviceMetricsOverride', { width: 736, height: 1120, deviceScaleFactor: 2.5, mobile: true });
await p.sleep(1200);
console.log('portrait layout:', await p.ev("JSON.stringify({w:innerWidth,h:innerHeight,mq:matchMedia('(orientation:landscape) and (min-width:600px)').matches,bar:getComputedStyle(document.getElementById('bar')).display,rail:getComputedStyle(document.getElementById('rail')).display,pad:getComputedStyle(document.getElementById('pad')).display,padOv:getComputedStyle(document.getElementById('pad-overlay')).display,padOvHidden:document.getElementById('pad-overlay').hidden})"));
await p.shot('verify/tablet-08-portrait.png');
// 竖屏底部键条的 Esc
const n3 = p.inputReqs().length;
await tapEl('#chips button[data-key="27"]');
console.log('portrait esc requests:', JSON.stringify(p.inputReqs().slice(n3)));
await p.shot('verify/tablet-09-portrait-esc.png');
await p.send('Emulation.clearDeviceMetricsOverride');
await p.sleep(800);
console.log('restored:', await p.ev("JSON.stringify({w:innerWidth,h:innerHeight,bar:getComputedStyle(document.getElementById('bar')).display})"));
p.close();