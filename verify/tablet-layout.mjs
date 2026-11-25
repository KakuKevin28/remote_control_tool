import { connect } from './cdp.mjs';
const p = await connect(process.env.CDP_FILTER || '192.168.1.100:8787');
const d = JSON.parse(await p.ev("JSON.stringify({vw:innerWidth,vh:innerHeight,vis:document.visibilityState,diag:window.palmDiag(),rain:getComputedStyle(document.querySelector('#rail')).display,bar:getComputedStyle(document.querySelector('#bar')).display,canvas:document.querySelector('#screen-canvas').width+'x'+document.querySelector('#screen-canvas').height})"));
console.log(JSON.stringify(d, null, 2));
await p.shot(process.env.SHOT || 'verify/tablet-layout.png');
p.close();