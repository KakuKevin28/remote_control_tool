import { connect } from './cdp.mjs';
const p = await connect();
await p.netStart();
const center = async (sel) => JSON.parse(await p.ev("(()=>{const e=document.querySelector(" + JSON.stringify(sel) + ");if(!e)return 'null';e.scrollIntoView({block:'center'});const r=e.getBoundingClientRect();return JSON.stringify({x:r.left+r.width/2,y:r.top+r.height/2,w:r.width,h:r.height})})()"));
const tapEl = async (sel) => { const r = await center(sel); if (!r || r.w === 0) throw new Error('not tappable: ' + sel + ' ' + JSON.stringify(r)); await p.tap(r.x, r.y); await p.sleep(350); return r; };
// 组合键 Ctrl C（横屏快捷键面板）
const n = p.inputReqs().length;
await tapEl('#combo-grid button[data-combo="17,67"]');
console.log('combo ctrl+c requests:', JSON.stringify(p.inputReqs().slice(n)));
await p.shot('verify/tablet-04-shortcuts.png');
await p.ev("document.querySelector('#sheet-keys [data-close]').click()");
await p.sleep(250);
// 电源面板
await tapEl('#rail [data-act="power"]');
console.log('sheet-power visible:', await p.ev("!document.getElementById('sheet-power').hidden"));
await tapEl('#power-grid [data-power="sleep"]');
await p.sleep(400);
console.log('confirm visible:', await p.ev("(()=>{const c=document.querySelector('.modal:not([hidden])');return c?c.id+'|'+c.textContent.trim().slice(0,40):'none'})()"));
await p.shot('verify/tablet-06-power-confirm.png');
const n2 = p.inputReqs().length;
if (await p.ev("!!document.getElementById('confirm-ok') && getComputedStyle(document.getElementById('confirm-ok')).display!=='none'")) {
  await tapEl('#confirm-ok');
}
await p.sleep(800);
const st = JSON.parse(await p.ev("fetch('/api/state',{credentials:'same-origin'}).then(r=>r.json()).then(d=>JSON.stringify({ok:1,pending:d.pendingPower}))"));
console.log('pendingPower after sleep:', JSON.stringify(st.pendingPower));
console.log('pending bar:', await p.ev("JSON.stringify({hidden:document.getElementById('pending').hidden,text:document.getElementById('pending-text').textContent})"));
await p.shot('verify/tablet-07-power-pending.png');
// 取消
await tapEl('#pending-cancel');
await p.sleep(700);
const st2 = JSON.parse(await p.ev("fetch('/api/state',{credentials:'same-origin'}).then(r=>r.json()).then(d=>JSON.stringify({pending:d.pendingPower}))"));
console.log('pendingPower after cancel:', JSON.stringify(st2.pending));
console.log('pending bar hidden:', await p.ev("document.getElementById('pending').hidden"));
p.close();