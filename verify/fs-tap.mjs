import { connect } from './cdp.mjs';
const p = await connect();
await p.front();
const pt = JSON.parse(await p.ev("(function(){var b=document.querySelector('[data-act=\"fullscreen\"]'); if(!b) return null; var r=b.getBoundingClientRect(); return JSON.stringify({x:r.x+r.width/2,y:r.y+r.height/2});})()"));
console.log('btn', JSON.stringify(pt));
await p.tap(pt.x, pt.y);
await p.sleep(2000);
console.log('after tap', await p.ev(`JSON.stringify({
  fsEl: document.fullscreenElement ? document.fullscreenElement.tagName : null,
  vw: innerWidth, vh: innerHeight,
  canvas: (function(){var c=document.querySelector('#screen-canvas');var r=c.getBoundingClientRect();return {bw:c.width,cssW:Math.round(r.width),cssH:Math.round(r.height),y:Math.round(r.y)};})(),
  app: (function(){var a=document.querySelector('.app');var r=a.getBoundingClientRect();return {w:Math.round(r.width),h:Math.round(r.height)}})()
})`));
await p.shot('verify/fs-after.png');
console.log('shot ok');
p.close();