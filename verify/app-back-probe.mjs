import { connect } from './cdp.mjs';
const p = await connect();
const s = await p.ev("JSON.stringify({body:document.body.className, toolsHidden:document.getElementById('fs-tools').hidden, console:document.getElementById('view-console').hidden===false, login:!document.getElementById('view-login').hidden, w:innerWidth, h:innerHeight, rail:getComputedStyle(document.querySelector('.rail')).display})");
console.log(s); p.close();
