import { connect } from './cdp.mjs';
const p = await connect();
await p.send('Page.reload', { ignoreCache: true });
await p.sleep(2500);
console.log(await p.ev("JSON.stringify({title:document.title,vis:document.visibilityState,hinted:undefined})"));
p.close();