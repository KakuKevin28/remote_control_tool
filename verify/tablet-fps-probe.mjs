
import { connect } from './cdp.mjs';
const c = await connect(process.env.CDP_FILTER || '192.168.1.100:8787');
const run = async (fn) => c.ev('(' + fn.toString() + ')()');

const info = await run(async () => {
  const canvas = document.getElementById('screen-canvas');
  const r = canvas ? canvas.getBoundingClientRect() : null;
  return { title: document.title, dpr: devicePixelRatio, vis: document.visibilityState,
    canvas: r ? { w: Math.round(r.width), h: Math.round(r.height), bw: canvas.width, bh: canvas.height } : null,
    foot: (document.getElementById('foot-frame')||{}).textContent };
});
console.log('page', JSON.stringify(info));

const t = await run(async () => {
  const out = [];
  for (const w of [1536, 1920, 1280]) {
    const url = '/api/screen.jpg?w=' + w + '&q=70';
    const t0 = performance.now();
    const res = await fetch(url, { credentials: 'same-origin', cache: 'no-store' });
    const t1 = performance.now();
    const blob = await res.blob();
    const t2 = performance.now();
    const bmp = await createImageBitmap(blob);
    const t3 = performance.now();
    const cv = document.createElement('canvas'); cv.width = bmp.width; cv.height = bmp.height;
    const ctx = cv.getContext('2d'); ctx.drawImage(bmp, 0, 0, bmp.width, bmp.height);
    const t4 = performance.now();
    bmp.close();
    out.push({ w, bytes: blob.size, net: +(t1-t0).toFixed(1), blob: +(t2-t1).toFixed(1), decode: +(t3-t2).toFixed(1), draw: +(t4-t3).toFixed(1), total: +(t4-t0).toFixed(1) });
  }
  return out;
});
console.log('decode', JSON.stringify(t));

await c.netStart();
await c.sleep(4000);
const responses = c.events.filter(e => e.method === 'Network.responseReceived' && /\/api\/screen\.jpg/.test(e.params.response.url));
const ids = new Set(responses.map(e => e.params.requestId));
const finished = c.events.filter(e => e.method === 'Network.loadingFinished' && ids.has(e.params.requestId));
const times = responses.map(e => e.params.response.responseTime || 0);
let fps = 0;
if (times.length > 1) fps = (times.length - 1) / ((times[times.length-1] - times[0]) / 1000);
console.log('frames in 4s:', responses.length, 'finished:', finished.length, 'fps≈', fps.toFixed(1));
const resEntry = await run(async () => {
  const e = performance.getEntriesByType('resource').filter(x => /screen\.jpg/.test(x.name));
  return { n: e.length, last: e.slice(-3).map(x => ({ dur: Math.round(x.duration), size: x.transferSize })) };
});
console.log('resource entries', JSON.stringify(resEntry));
console.log('foot now:', await c.ev("document.getElementById('foot-frame').textContent"));
c.close();
