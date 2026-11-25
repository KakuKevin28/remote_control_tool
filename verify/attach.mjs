export async function attach(filter) {
  const port = process.env.CDP_PORT || 9222;
  const list = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
  const t = list.find(x => x.type === 'page' && x.url.includes(filter));
  if (!t) throw new Error('no target ' + filter);
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.addEventListener('open', res, { once: true }); ws.addEventListener('error', rej, { once: true }); });
  let id = 0; const waiters = new Map();
  ws.addEventListener('message', ev => { const m = JSON.parse(ev.data); if (m.id && waiters.has(m.id)) { waiters.get(m.id)(m); waiters.delete(m.id); } });
  const send = (method, params = {}, timeoutMs = 20000) => new Promise((res, rej) => { const i = ++id; const timer = setTimeout(() => rej(new Error('timeout ' + method)), timeoutMs); waiters.set(i, m => { clearTimeout(timer); res(m); }); ws.send(JSON.stringify({ id: i, method, params })); });
  const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); const rr = r.result || {}; if (rr.exceptionDetails) throw new Error('eval: ' + ((rr.exceptionDetails.exception || {}).description || rr.exceptionDetails.text)); return rr.result ? rr.result.value : undefined; };
  return { send, ev, close: () => ws.close() };
}