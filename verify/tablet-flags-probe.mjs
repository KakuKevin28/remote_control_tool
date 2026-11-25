import { attach } from './attach.mjs';
const p = await attach('chrome://flags');
const txt = await p.ev(`(function(){
  var root = document.querySelector('flags-app') || document.body;
  var all = (root.shadowRoot ? root.shadowRoot.textContent : root.textContent) || '';
  return all.replace(/\s+/g,' ').slice(0, 200);
})()`);
console.log('HEAD', txt);
const hits = await p.ev(`(function(){
  var out = [];
  var root = document.querySelector('flags-app');
  var sr = root && root.shadowRoot;
  var txt = (sr ? sr.textContent : document.body.textContent) || '';
  var re = /hover|mouse|pointer/ig; var m;
  while ((m = re.exec(txt)) && out.length < 20) { out.push(txt.slice(Math.max(0,m.index-80), m.index+80).replace(/\s+/g,' ')); }
  return JSON.stringify(out);
})()`);
console.log('HITS', hits);
p.close();