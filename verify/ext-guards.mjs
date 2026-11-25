// 回归与边界检查：触摸手势仍可用、画面外鼠标不转发、可编辑区按键不转发、失焦释放按键、滚轮上限。
import { connect } from './cdp.mjs';
const p = await connect(process.env.CDP_FILTER || '127.0.0.1:8787');
await p.netStart();
await p.sleep(300);

// A. 合成触摸拖动（pointerType=touch）仍应产生 move（回归）
const before = p.inputReqs().length;
await p.ev(`(() => {
  const el = document.getElementById('screen');
  const r = el.getBoundingClientRect();
  const mk = (type, x, y, id) => new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: id, pointerType: 'touch', isPrimary: true, clientX: r.left + x, clientY: r.top + y, buttons: type === 'pointerup' ? 0 : 1 });
  el.dispatchEvent(mk('pointerdown', 300, 200, 11));
  for (let i = 1; i <= 8; i++) el.dispatchEvent(mk('pointermove', 300 + i * 10, 200 + i * 6, 11));
  el.dispatchEvent(mk('pointerup', 380, 248, 11));
})()`);
await p.sleep(350);
const touchReqs = p.inputReqs().slice(before).map(s => JSON.parse(s));
console.log('A touch drag payloads=', JSON.stringify(touchReqs.slice(0, 4)), 'count=', touchReqs.length);

// B. 画面外（页头）鼠标移动不应转发
const b0 = p.inputReqs().length;
await p.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 40, y: 30, button: 'none', buttons: 0 });
await p.sleep(300);
console.log('B outside-screen payloads=', JSON.stringify(p.inputReqs().slice(b0)));
const curAfterOutside = await p.ev("document.getElementById('hdr-meta').textContent");
console.log('B header meta=', curAfterOutside);

// C. 在文本输入框里打字不应转发给电脑
await p.ev("document.getElementById('inputbar').hidden = false; document.getElementById('ime-input').focus(); 'ok'");
await p.sleep(150);
const c0 = p.inputReqs().length;
await p.send('Input.dispatchKeyEvent', { type: 'keyDown', code: 'KeyQ', key: 'q', text: 'q', windowsVirtualKeyCode: 81, nativeVirtualKeyCode: 81 });
await p.sleep(40);
await p.send('Input.dispatchKeyEvent', { type: 'keyUp', code: 'KeyQ', key: 'q', windowsVirtualKeyCode: 81, nativeVirtualKeyCode: 81 });
await p.sleep(250);
console.log('C editable-target payloads=', JSON.stringify(p.inputReqs().slice(c0)), 'ime value=', await p.ev("document.getElementById('ime-input').value"));

// D. 弹层打开时按键不转发（Esc 另行处理）
await p.ev("document.getElementById('sheet-keys').hidden = false; document.getElementById('ime-input').blur(); document.body.focus(); 'ok'");
await p.sleep(150);
const d0 = p.inputReqs().length;
await p.send('Input.dispatchKeyEvent', { type: 'keyDown', code: 'KeyW', key: 'w', text: 'w', windowsVirtualKeyCode: 87, nativeVirtualKeyCode: 87 });
await p.sleep(40);
await p.send('Input.dispatchKeyEvent', { type: 'keyUp', code: 'KeyW', key: 'w', windowsVirtualKeyCode: 87, nativeVirtualKeyCode: 87 });
await p.sleep(200);
console.log('D sheet-open payloads=', JSON.stringify(p.inputReqs().slice(d0)), 'sheet hidden=', await p.ev("document.getElementById('sheet-keys').hidden"));
await p.ev("document.getElementById('sheet-keys').hidden = true; 'ok'");

// E. 按住键后失焦必须补发 keyup，避免电脑 Ctrl/Shift 粘住
const e0 = p.inputReqs().length;
await p.send('Input.dispatchKeyEvent', { type: 'keyDown', code: 'ShiftLeft', key: 'Shift', windowsVirtualKeyCode: 16, nativeVirtualKeyCode: 16, modifiers: 8 });
await p.sleep(150);
const pressedPayloads = p.inputReqs().slice(e0).map(s => JSON.parse(s));
await p.ev("window.dispatchEvent(new Event('blur')); 'blurred'");
await p.sleep(350);
const allAfterBlur = p.inputReqs().slice(e0).map(s => JSON.parse(s));
console.log('E pressed=', JSON.stringify(pressedPayloads), 'afterBlur=', JSON.stringify(allAfterBlur.slice(pressedPayloads.length)));

// F. 滚轮上限：一次巨大 deltaY 也只能滚 6 格
const f0 = p.inputReqs().length;
const rect = JSON.parse(await p.ev("JSON.stringify(document.getElementById('screen-canvas').getBoundingClientRect())"));
await p.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2), deltaX: 0, deltaY: 3000 });
await p.sleep(300);
console.log('F big-wheel payloads=', JSON.stringify(p.inputReqs().slice(f0)));

p.close();
