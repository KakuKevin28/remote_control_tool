import { connect } from './cdp.mjs';
const p = await connect();
await p.send('Page.bringToFront');
await new Promise(r => setTimeout(r, 500));
console.log(await p.ev("JSON.stringify({vis:document.visibilityState, url:location.href, hw:(window.__hw||[]).length, hooked:!!window.__hooked2})"));
p.close();