import { connect } from './cdp.mjs';
const p = await connect();
const out = await p.ev("JSON.stringify({rail:[...document.querySelectorAll('#rail button')].map(b=>({id:b.id,k:b.dataset.key,m:b.dataset.mode,act:b.dataset.act,t:b.textContent.trim().slice(0,10),h:b.offsetParent!==null})),chips:[...document.querySelectorAll('#chips button')].slice(0,20).map(b=>({k:b.dataset.key,t:b.textContent.trim()})),ime:!!document.getElementById('ime-input'),panels:[...document.querySelectorAll('[id^=panel]')].map(e=>e.id+':'+(e.hidden?'hidden':'show'))})");
console.log(out); p.close();