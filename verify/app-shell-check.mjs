import { connect } from './cdp.mjs';
const p = await connect();
await p.front();
await p.ev("location.href='http://192.168.1.100:8787/?app=1'");
await p.sleep(3500);
await p.front();
const st = await p.ev("(function(){return {url:location.href, view:(document.getElementById('view-login')&&!document.getElementById('view-login').hidden)?'login':'console', immersive:document.body.classList.contains('is-immersive'), tools:(document.getElementById('fs-tools')||{}).hidden, hdr:(document.getElementById('hdr-name')||{}).textContent};})()");
console.log('state=' + JSON.stringify(st));
p.close();