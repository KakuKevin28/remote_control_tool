import { connect } from './cdp.mjs';
const p = await connect();
await p.front();
console.log(await p.ev(`JSON.stringify({
  fs: !!document.fullscreenElement, vw: innerWidth, vh: innerHeight,
  nodes: Array.from(document.querySelectorAll('body *')).filter(function(e){var r=e.getBoundingClientRect();return r.width>200&&r.height>80;}).slice(0,25).map(function(e){var r=e.getBoundingClientRect();return {sel:e.tagName.toLowerCase()+(e.id?'#'+e.id:'')+(e.className&&typeof e.className==='string'?'.'+e.className.trim().split(/\s+/).join('.'):''),x:Math.round(r.x),y:Math.round(r.y),w:Math.round(r.width),h:Math.round(r.height)};})
})`).then(s=>s.replace(/},{/g,'},\n{')).catch(e=>'ERR '+e.message));
p.close();