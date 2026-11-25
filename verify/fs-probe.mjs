import { connect } from './cdp.mjs';
const p = await connect();
const snap = async (label) => {
  const v = await p.ev(`JSON.stringify({
    label:'${label}',
    secure: isSecureContext,
    standalone: matchMedia('(display-mode: standalone)').matches,
    dpr: devicePixelRatio,
    vw: innerWidth, vh: innerHeight,
    fsEl: document.fullscreenElement ? document.fullscreenElement.tagName + '#' + document.fullscreenElement.id : null,
    canvas: (function(){ var c=document.querySelector('#screen-canvas'); if(!c) return null; var r=c.getBoundingClientRect(); return {bw:c.width,bh:c.height,cssW:Math.round(r.width),cssH:Math.round(r.height),x:Math.round(r.x),y:Math.round(r.y),zoom:getComputedStyle(c).transform}; })(),
    appRect: (function(){ var a=document.querySelector('.app'); if(!a) return null; var r=a.getBoundingClientRect(); return {w:Math.round(r.width),h:Math.round(r.height),cls:a.className}; })(),
    bars: Array.from(document.querySelectorAll('.rail,.bar,.topbar,.console-head')).filter(function(e){return e.offsetParent!==null}).map(function(e){return e.className+':'+Math.round(e.getBoundingClientRect().height)})
  })`);
  console.log(v);
};
await snap('before');
// 点击全屏按钮（工具条上的 data-act="fullscreen"）
const clicked = await p.ev(`(function(){ var b=document.querySelector('[data-act="fullscreen"]'); if(!b) return 'no-button'; b.click(); return 'clicked'; })()`);
console.log('click:', clicked);
await p.sleep(1500);
await snap('after-fullscreen-tap');
// 退出全屏
await p.ev("document.fullscreenElement ? (document.exitFullscreen(), 'exited') : 'not-in-fullscreen'").then(console.log);
await p.sleep(800);
await snap('after-exit');
p.close();