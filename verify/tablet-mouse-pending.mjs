// 平板鼠标语义验证：每个用例都 reload，避免上一轮的 hoverSeen / 按键状态串味
import { connect } from './cdp.mjs';
const p = await connect();
await p.netStart();
const mm = (type, q, buttons) => p.send('Input.dispatchMouseEvent', { type, x: q.x, y: q.y, button: 'left', buttons, clickCount: 1 });
const parse = (arr) => arr.map(s => { try { const v = JSON.parse(s); return Array.isArray(v) ? v : [v]; } catch { return []; } }).flat();
const kinds = (arr) => arr.map(x => x.kind + (x.button ? ':' + x.button : ''));
async function fresh() {
  await p.send('Page.reload', { ignoreCache: true });
  await p.sleep(3200);
  const rect = JSON.parse(await p.ev("JSON.stringify(document.getElementById('screen-canvas').getBoundingClientRect())"));
  return (fx, fy) => ({ x: Math.round(rect.left + rect.width * fx), y: Math.round(rect.top + rect.height * fy) });
}
const out = {};

// A：没有悬停 → 按住拖动只移动光标，不按电脑左键
let q = await fresh();
let n0 = p.inputReqs().length;
await mm('mousePressed', q(0.40, 0.40), 1);
for (let i = 1; i <= 6; i++) { await p.sleep(45); await mm('mouseMoved', q(0.40 + i * 0.03, 0.40 + i * 0.02), 1); }
await p.sleep(120);
await mm('mouseReleased', q(0.58, 0.52), 0);
await p.sleep(700);
let batch = parse(p.inputReqs().slice(n0));
out.A = { kinds: kinds(batch), moves: batch.filter(x => x.kind === 'move').length, first: batch[0], last: batch[batch.length - 1] };

// B：没有悬停 → 轻点一下 = move + click left
q = await fresh();
n0 = p.inputReqs().length;
await mm('mousePressed', q(0.62, 0.34), 1);
await p.sleep(70);
await mm('mouseReleased', q(0.62, 0.34), 0);
await p.sleep(700);
batch = parse(p.inputReqs().slice(n0));
out.B = { kinds: kinds(batch), hasClick: batch.some(x => x.kind === 'click' && x.button === 'left') };

// C：先有悬停（桌面/带精确指针的设备）→ 保持 down/up 拖拽语义
q = await fresh();
n0 = p.inputReqs().length;
await p.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: q(0.30, 0.30).x, y: q(0.30, 0.30).y, button: 'none', buttons: 0 });
await p.sleep(250);
await mm('mousePressed', q(0.30, 0.30), 1);
for (let i = 1; i <= 4; i++) { await p.sleep(45); await mm('mouseMoved', q(0.30 + i * 0.02, 0.30 + i * 0.02), 1); }
await p.sleep(120);
await mm('mouseReleased', q(0.38, 0.38), 0);
await p.sleep(700);
batch = parse(p.inputReqs().slice(n0));
out.C = { kinds: kinds(batch) };

out.pass = {
  a_moveOnly: out.A.moves >= 5 && !out.A.kinds.some(k => /^(down|up|click)/.test(k)),
  b_tapClicks: out.B.hasClick === true,
  c_dragSemantics: out.C.kinds.includes('down:left') && out.C.kinds.includes('up:left')
};
console.log(JSON.stringify(out, null, 1));
p.close();