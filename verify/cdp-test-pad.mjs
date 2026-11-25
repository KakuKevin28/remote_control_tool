import { connect } from './cdp.mjs';
const p = await connect();
await p.netStart();
await p.sleep(300);
const before = p.events.length;
// A. 触控板拖动：整块画面即触控板（横屏）
await p.swipe(700, 240, 820, 300, 14);
const a = p.inputReqs().slice(before ? 0 : 0);
await p.sleep(200);
console.log('A pad-drag requests:', JSON.stringify(p.inputReqs().slice(-6)));
const n1 = p.inputReqs().length;
// B. 双指轻点 → 右键
await p.touch('touchStart', [{ x: 700, y: 240 }, { x: 760, y: 260 }]);
await p.sleep(70);
await p.touch('touchEnd', []);
await p.sleep(200);
console.log('B two-finger tap requests:', JSON.stringify(p.inputReqs().slice(n1)));
const n2 = p.inputReqs().length;
// C. 双指上下滑动 → 滚轮
await p.touch('touchStart', [{ x: 700, y: 300 }, { x: 760, y: 320 }]);
for (let i = 1; i <= 12; i++) { await p.sleep(14); await p.touch('touchMove', [{ x: 700, y: 300 - i * 8 }, { x: 760, y: 320 - i * 8 }]); }
await p.sleep(80);
await p.touch('touchEnd', []);
await p.sleep(250);
console.log('C two-finger scroll requests:', JSON.stringify(p.inputReqs().slice(n2)));
console.log('overlay hidden now:', await p.ev("document.getElementById('pad-overlay').hidden"));
p.close();