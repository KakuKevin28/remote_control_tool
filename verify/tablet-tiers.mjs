import { connect } from './cdp.mjs';

const p = await connect(process.env.CDP_FILTER || '192.168.1.100:8787');
const out = [];
for (const q of ['smooth', 'sharp', 'ultra', 'auto']) {
  await p.ev("document.querySelector('[data-quality=\"" + q + "\"]').click()");
  await p.sleep(6000);
  const d = JSON.parse(await p.ev('JSON.stringify(window.palmDiag())'));
  const ui = JSON.parse(await p.ev("JSON.stringify({chip:document.querySelector('#ov-quality').textContent,foot:document.querySelector('#foot-frame').textContent,backing:document.querySelector('#screen-canvas').width+'x'+document.querySelector('#screen-canvas').height,on:document.querySelector('[data-quality].on')&&document.querySelector('[data-quality].on').dataset.quality})"));
  out.push({ q, requested: q === 'auto' ? d.autoCap : undefined, framesSeen: d.framesSeen, fps: +(+d.observedFps).toFixed(1), last: d.last, ui });
}
console.log(JSON.stringify(out, null, 2));
await p.shot('verify/tablet-tiers-01.png');
p.close();