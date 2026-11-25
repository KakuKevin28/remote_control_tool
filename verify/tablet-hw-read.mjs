import { connect } from './cdp.mjs';
const p = await connect();
console.log('hwCount=', await p.ev('window.__hw.length'));
console.log('sentCount=', await p.ev('window.__sent.length'));
console.log('hw=', await p.ev('JSON.stringify(window.__hw.slice(-30))'));
console.log('sent=', await p.ev('JSON.stringify(window.__sent.slice(-12))'));
p.close();
