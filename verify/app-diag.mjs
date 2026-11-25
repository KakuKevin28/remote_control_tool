import { connect } from './cdp.mjs';

const p = await connect(process.env.CDP_FILTER || '192.168.1.100:8787');
try {
  await p.ev('location.reload()').catch(() => {});
  await new Promise(r => setTimeout(r, 2000));
  for (let i = 0; i < 12; i += 1) {
    const ok = await p.ev("!!(window.palmDiag && document.getElementById('view-console') && !document.getElementById('view-console').hidden)").catch(() => false);
    if (ok) { break; }
    await new Promise(r => setTimeout(r, 1500));
  }
  await new Promise(r => setTimeout(r, 6000));
  const out = await p.ev(`(function(){
    var d = window.palmDiag ? window.palmDiag() : null;
    var c = document.getElementById('screen-canvas');
    var box = c && c.parentElement;
    return {
      diag: d,
      chip: (document.getElementById('ov-quality') || {}).textContent,
      foot: (document.getElementById('foot-frame') || {}).textContent,
      canvas: c ? [c.width, c.height] : null,
      boxCss: box ? [box.clientWidth, box.clientHeight] : null,
      dpr: window.devicePixelRatio,
      body: document.body.className,
      viewport: [window.innerWidth, window.innerHeight]
    };
  })()`);
  console.log(JSON.stringify(out, null, 2));
} finally {
  await p.close();
}
