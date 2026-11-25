import { connect } from './cdp.mjs';
const p = await connect();
console.log('modeAttr=', await p.ev("document.getElementById('pad-mode') ? document.getElementById('pad-mode').textContent : 'n/a'"));
console.log('modeBtn=', await p.ev("JSON.stringify([...document.querySelectorAll('[data-act=mode]')].map(b => b.outerHTML.slice(0,120)))"));
console.log('body=', await p.ev("document.body.className"));
console.log('modeFromBtnText=', await p.ev("(document.querySelector('[data-act=mode]')||{}).textContent"));
p.close();