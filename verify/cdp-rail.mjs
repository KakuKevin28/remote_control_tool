import { connect } from './cdp.mjs';
const p = await connect();
console.log(await p.ev("JSON.stringify([...document.querySelectorAll('#rail button')].map(b=>{const r=b.getBoundingClientRect();return {act:b.dataset.act,x:r.left+r.width/2,y:r.top+r.height/2,hov:(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)||{}).outerHTML&&document.elementFromPoint(r.left+r.width/2,r.top+r.height/2).tagName+'#'+document.elementFromPoint(r.left+r.width/2,r.top+r.height/2).id+'/'+document.elementFromPoint(r.left+r.width/2,r.top+r.height/2).className}}))"));
console.log('sheets:', await p.ev("JSON.stringify([...document.querySelectorAll('.sheet')].map(s=>s.id+':'+s.hidden))"));
p.close();