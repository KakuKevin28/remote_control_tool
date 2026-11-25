import { connect } from './cdp.mjs';

const p = await connect(process.env.CDP_FILTER || '192.168.1.100:8787');
await p.send('Network.enable');
await p.sleep(8000);
const reqs = new Map();
const rows = [];
for (const e of p.events) {
  if (e.method === 'Network.requestWillBeSent' && /\/api\/screen\.jpg/.test(e.params.request.url)) {
    reqs.set(e.params.requestId, { url: e.params.request.url, t0: e.params.timestamp });
  } else if (e.method === 'Network.responseReceived' && reqs.has(e.params.requestId)) {
    const r = reqs.get(e.params.requestId); r.t1 = e.params.timestamp; r.status = e.params.response.status;
    r.len = e.params.response.headers['Content-Length'];
  } else if (e.method === 'Network.loadingFinished' && reqs.has(e.params.requestId)) {
    const r = reqs.get(e.params.requestId); r.t2 = e.params.timestamp; r.bytes = e.params.encodedDataLength;
    rows.push(r); reqs.delete(e.params.requestId);
  } else if (e.method === 'Network.loadingFailed' && reqs.has(e.params.requestId)) {
    const r = reqs.get(e.params.requestId); r.t2 = e.params.timestamp; r.failed = e.params.errorText; rows.push(r); reqs.delete(e.params.requestId);
  }
}
const ms = t => Math.round(t * 1000);
const res = rows.map(r => ({ wait: ms(r.t1 - r.t0), down: ms(r.t2 - r.t1), kb: Math.round((r.bytes || 0) / 1024) }));
const gap = [];
for (let i = 1; i < rows.length; i++) gap.push(ms(rows[i].t0 - rows[i - 1].t0));
const stat = a => a.length ? { n: a.length, min: Math.min(...a), med: a.slice().sort((x,y)=>x-y)[Math.floor(a.length/2)], max: Math.max(...a) } : null;
const diag = await p.ev('JSON.stringify(window.palmDiag())');
console.log(JSON.stringify({ diag: JSON.parse(diag), count: rows.length, wait: stat(res.map(r=>r.wait)), down: stat(res.map(r=>r.down)), kb: stat(res.map(r=>r.kb)), gap: stat(gap) }, null, 2));
p.close();