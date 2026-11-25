import { connect } from './cdp.mjs';
const p = await connect(process.env.CDP_FILTER || '192.168.1.100:8787');
const d = JSON.parse(await p.ev("JSON.stringify({coverHidden:document.querySelector('#screen-cover').hidden,title:document.querySelector('#cover-title').textContent,desc:document.querySelector('#cover-desc').textContent,diag:window.palmDiag(),hdr:document.querySelector('#hdr-meta').textContent})"));
console.log(JSON.stringify(d, null, 2));
await p.shot(process.env.SHOT || 'verify/tablet-offline.png');
p.close();