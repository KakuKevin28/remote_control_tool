import { connect } from './cdp.mjs';

const p = await connect(process.env.CDP_FILTER || '192.168.1.100:8787');
try {
  await p.send('Page.navigate', { url: 'http://192.168.1.100:8787/?app=1' });
  await new Promise(r => setTimeout(r, 5000));
  for (let i = 0; i < 10; i += 1) {
    const ready = await p.ev("document.readyState === 'complete' && !!document.getElementById('view-console')").catch(() => false);
    if (ready) { break; }
    await new Promise(r => setTimeout(r, 1500));
  }
  await new Promise(r => setTimeout(r, 3000));
  const out = await p.ev('(function(){var d=window.palmDiag?window.palmDiag():null;var c=document.getElementById("screen-canvas");return {url:location.href,title:document.title,body:document.body.className,login:!document.getElementById("view-login").hidden,console:!document.getElementById("view-console").hidden,diag:d,chip:(document.getElementById("ov-quality")||{}).textContent};})()');
  console.log(JSON.stringify(out, null, 2));
} finally {
  await p.close();
}
