// CDP 驱动：连平板 Chrome，提供 eval/触摸/截图/网络抓包
export async function connect(filter = process.env.CDP_FILTER || '127.0.0.1:8787') {
  const cdpPort = process.env.CDP_PORT || 9222;
  const list = await (await fetch('http://127.0.0.1:' + cdpPort + '/json/list')).json();
  const t = list.find(x => x.type === 'page' && x.url.includes(filter));
  if (!t) throw new Error('target not found: ' + filter + ' / ' + list.map(x => x.url).join(','));
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.addEventListener('open', res, { once: true }); ws.addEventListener('error', rej, { once: true }); });
  let id = 0; const waiters = new Map(); const events = [];
  ws.addEventListener('message', ev => {
    const m = JSON.parse(ev.data);
    if (m.id && waiters.has(m.id)) { waiters.get(m.id)(m); waiters.delete(m.id); return; }
    events.push(m);
  });
  const send = (method, params = {}, timeoutMs = 15000) => new Promise((res, rej) => {
    const i = ++id;
    const timer = setTimeout(() => { waiters.delete(i); rej(new Error('CDP timeout: ' + method)); }, timeoutMs);
    waiters.set(i, m => { clearTimeout(timer); res(m); });
    ws.send(JSON.stringify({ id: i, method, params }));
  });
  const ev = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    const rr = r.result || {};
    if (rr.exceptionDetails) { const d = rr.exceptionDetails; throw new Error('eval failed: ' + (d.exception && d.exception.description || d.text)); }
    return rr.result ? rr.result.value : undefined;
  };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const touch = async (type, points) => send('Input.dispatchTouchEvent', { type, touchPoints: points.map((p, i) => ({ x: p.x, y: p.y, id: i })) });
  const tap = async (x, y, hold = 60) => { await touch('touchStart', [{ x, y }]); await sleep(hold); await touch('touchEnd', []); await sleep(120); };
  const swipe = async (x1, y1, x2, y2, steps = 12, hold = 0) => {
    await touch('touchStart', [{ x: x1, y: y1 }]);
    for (let i = 1; i <= steps; i++) { await sleep(12); await touch('touchMove', [{ x: x1 + (x2 - x1) * i / steps, y: y1 + (y2 - y1) * i / steps }]); }
    if (hold) await sleep(hold);
    await touch('touchEnd', []); await sleep(150);
  };
  const shot = async (file) => { const r = await send('Page.captureScreenshot', { format: 'png' }); await (await import('node:fs/promises')).writeFile(file, Buffer.from(r.result.data, 'base64')); };
  const netStart = () => send('Network.enable');
  const inputReqs = () => events.filter(e => e.method === 'Network.requestWillBeSent' && /\/api\/input/.test(e.params.request.url)).map(e => e.params.request.postData);
  // 页面隐藏时 Chrome 不派发/不回 ack 触控事件，必须先切到前台（遇到过 Input.dispatchTouchEvent 超时）
  const front = async () => {
    await send('Page.bringToFront');
    for (let i = 0; i < 20; i++) { const v = await ev('document.visibilityState'); if (v === 'visible') return true; await sleep(150); }
    return false;
  };
  await front();
  return { ws, send, ev, tap, swipe, touch, sleep, shot, netStart, inputReqs, events, front, close: () => ws.close() };
}