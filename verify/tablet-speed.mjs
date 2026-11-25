import { connect } from './cdp.mjs';

const p = await connect(process.env.CDP_FILTER || '192.168.1.100:8787');
try {
  const out = await p.ev(`(async () => {
    const results = [];
    for (let i = 0; i < 3; i++) {
      const t0 = performance.now();
      const res = await fetch('/_speed.bin?x=' + Math.random(), { cache: 'no-store' });
      const buf = await res.arrayBuffer();
      const ms = performance.now() - t0;
      results.push({ bytes: buf.byteLength, ms: Math.round(ms), mbps: +(buf.byteLength / 1048576 / (ms / 1000)).toFixed(2) });
    }
    const small = [];
    for (let i = 0; i < 4; i++) {
      const t0 = performance.now();
      const r = await fetch('/api/screen.jpg?w=1920&q=70', { cache: 'no-store' });
      const b = await r.arrayBuffer();
      small.push({ bytes: b.byteLength, ms: Math.round(performance.now() - t0) });
    }
    return { results, small, ua: navigator.userAgent };
  })()`);
  console.log(JSON.stringify(out, null, 2));
} finally { p.close(); }
