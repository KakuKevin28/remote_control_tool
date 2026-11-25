import { connect } from './cdp.mjs';
const p = await connect();
console.log('hwCount=', await p.ev('window.__hw.length'));
console.log('sentCount=', await p.ev('window.__sent.length'));
console.log('types=', await p.ev("JSON.stringify((function(){var m={};window.__hw.forEach(function(e){var k=e.t+'|'+e.pt+'|b'+e.b;m[k]=(m[k]||0)+1});return m})())"));
console.log('sentKinds=', await p.ev("JSON.stringify((function(){var m={};window.__sent.forEach(function(s){var k='?';try{k=JSON.parse(s).kind}catch(e){}m[k]=(m[k]||0)+1});return m})())"));
p.close();
