import { connect } from './cdp.mjs';
const p = await connect();
await p.netStart();
const center = async (sel, scroll = false) => JSON.parse(await p.ev("(()=>{const e=document.querySelector(" + JSON.stringify(sel) + ");if(!e)return 'null';" + (scroll ? "e.scrollIntoView({block:'center'});" : "") + "const r=e.getBoundingClientRect();return JSON.stringify({x:r.left+r.width/2,y:r.top+r.height/2,w:r.width,h:r.height})})()"));
const tapEl = async (sel, scroll) => { const r = await center(sel, scroll); if (!r || r.w === 0) throw new Error('not tappable: ' + sel + ' ' + JSON.stringify(r)); await p.tap(r.x, r.y); await p.sleep(350); return r; };
// 确保面板已开（上一步已开）；先测 Esc
console.log('sheet-keys visible:', await p.ev("!document.getElementById('sheet-keys').hidden"));
const n = p.inputReqs().length;
await tapEl('#chips button[data-key="27"]');
console.log('esc requests:', JSON.stringify(p.inputReqs().slice(n)));
await p.shot('verify/tablet-04-shortcuts.png');
// 关闭
await p.ev("document.querySelector('#sheet-keys [data-close]').click()");
await p.sleep(300);
// 键盘 → 输入条
await tapEl('#rail [data-act="keys"]');
console.log('inputbar visible:', await p.ev("!document.getElementById('inputbar').hidden"), 'focus:', await p.ev("document.activeElement.id"));
const ime = await center('#ime-input', true);
console.log('ime rect:', JSON.stringify(ime));
if (ime && ime.w) { await p.tap(ime.x, ime.y, 60); await p.sleep(250); }
console.log('focus after tap:', await p.ev("document.activeElement.id"));
const n2 = p.inputReqs().length;
await p.send('Input.insertText', { text: 'Palm 输入测试 🖐' });
await p.sleep(500);
console.log('ime text requests:', JSON.stringify(p.inputReqs().slice(n2)));
const n3 = p.inputReqs().length;
await p.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
await p.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
await p.sleep(350);
console.log('enter requests:', JSON.stringify(p.inputReqs().slice(n3)));
console.log('ime value:', JSON.stringify(await p.ev("document.getElementById('ime-input').value")));
await p.shot('verify/tablet-05-ime.png');
p.close();