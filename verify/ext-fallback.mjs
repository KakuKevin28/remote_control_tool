import { connect } from './cdp.mjs';
const p = await connect(process.env.CDP_FILTER || '127.0.0.1:8787');
await p.send('Page.reload', { ignoreCache: true });
await p.sleep(2500);
for (let i = 0; i < 20; i++) { if (/is-console/.test(await p.ev("document.body.className"))) break; await p.sleep(400); }
console.log('view=', await p.ev("document.body.className"));
await p.netStart();
// 模拟 keyCode 为 0、只有 e.code / e.key 的键盘（部分 ROM 与输入法会这样）
await p.ev(`(() => {
  const fire = (type, code, key) => document.getElementById('screen').dispatchEvent(new KeyboardEvent(type, { code, key, keyCode: 0, which: 0, bubbles: true, cancelable: true }));
  fire('keydown', 'KeyA', 'a');
  fire('keyup', 'KeyA', 'a');
  fire('keydown', 'Digit7', '7');
  fire('keyup', 'Digit7', '7');
  fire('keydown', 'F5', 'F5');
  fire('keyup', 'F5', 'F5');
  fire('keydown', 'ArrowLeft', 'ArrowLeft');
  fire('keyup', 'ArrowLeft', 'ArrowLeft');
  return 'fired';
})()`);
await p.sleep(500);
console.log('fallback payloads=', JSON.stringify(p.inputReqs()));
p.close();
