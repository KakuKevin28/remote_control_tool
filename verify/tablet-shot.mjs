import { connect } from './cdp.mjs';
const p = await connect();
await p.shot('C:\\Users\\guoxi\\Desktop\\远程控制\\verify\\tablet-page.png');
console.log(await p.ev("JSON.stringify({w:innerWidth,h:innerHeight,vis:document.visibilityState,hw:(window.__hw||[]).length})"));
p.close();