import { connect } from './cdp.mjs';
const p = await connect();
// 新开一个标签看 chrome://flags 是否有 hover/mouse 相关开关（只读，不改）
await p.send('Target.createTarget', { url: 'chrome://flags' });
await p.sleep(2500);
const list = await (await fetch('http://127.0.0.1:' + (process.env.CDP_PORT||9222) + '/json/list')).json();
console.log(JSON.stringify(list.map(x => ({ type: x.type, url: x.url.slice(0,60) })), null, 1));
p.close();