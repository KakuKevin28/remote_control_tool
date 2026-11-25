import { connect } from './cdp.mjs';
const p = await connect();
const r = await p.ev("(function(){var c=document.getElementById('screen-canvas');var cs=getComputedStyle(c);var fit=c.parentElement;var fs=getComputedStyle(fit);return {canvasRect:[c.getBoundingClientRect().width,c.getBoundingClientRect().height], offset:[c.offsetWidth,c.offsetHeight], attrs:[c.width,c.height], css:{w:cs.width,h:cs.height,maxW:cs.maxWidth,maxH:cs.maxHeight,transform:cs.transform,zoom:cs.getPropertyValue('--zoom')}, fit:{rect:[fit.getBoundingClientRect().width,fit.getBoundingClientRect().height], cssH:fs.height,cssW:fs.width}, immersive:document.body.classList.contains('is-immersive'), zoomIndex:JSON.parse(localStorage.getItem('palm')||'{}')};})()");
console.log(JSON.stringify(r, null, 1));
p.close();