import { connect } from './cdp.mjs';

// 物理滚轮的页面探针：不改页面文件，只临时记录指针/触摸/滚轮事件。
// 用法：CDP_PORT=9334 CDP_FILTER=192.168.1.100:8787 node verify/tablet-wheel-pointer.mjs install|read|clear
const p = await connect();
const mode = process.argv[2] || 'install';
try {
  if (mode === 'install') {
    const out = await p.ev(`(() => {
      window.__wheelProbe = { at: Date.now(), events: [] };
      const push = (kind, e) => {
        const list = window.__wheelProbe.events;
        if (list.length >= 400) list.shift();
        list.push({
          k: kind, t: Math.round(performance.now()), dt: e.timeStamp ? Math.round(e.timeStamp) : 0,
          type: e.pointerType || '', id: e.pointerId, primary: !!e.isPrimary,
          b: e.button, bs: e.buttons,
          x: Math.round((e.clientX || 0) * 10) / 10, y: Math.round((e.clientY || 0) * 10) / 10,
          p: e.pressure, w: e.width, h: e.height,
          dy: e.deltaY, dx: e.deltaX, mode: e.deltaMode,
          tgt: (e.target && (e.target.id || e.target.tagName)) || ''
        });
      };
      if (!window.__wheelProbeHooked) {
        window.__wheelProbeHooked = true;
        for (const k of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel']) {
          document.addEventListener(k, e => push(k.replace('pointer', 'p'), e), { capture: true, passive: true });
        }
        for (const k of ['touchstart', 'touchmove', 'touchend', 'touchcancel']) {
          document.addEventListener(k, e => {
            const t = e.touches[0] || e.changedTouches[0];
            if (!t) return;
            push(k.replace('touch', 't'), { pointerType: 'touch', pointerId: t.identifier, isPrimary: true,
              button: -1, buttons: 0, clientX: t.clientX, clientY: t.clientY,
              pressure: t.force, width: t.radiusX, height: t.radiusY, timeStamp: e.timeStamp, target: e.target });
          }, { capture: true, passive: true });
        }
        document.addEventListener('wheel', e => push('wheel', e), { capture: true, passive: false });
      }
      return { ok: true, at: window.__wheelProbe.at, vis: document.visibilityState, body: document.body.className };
    })()`);
    console.log(JSON.stringify(out));
  } else if (mode === 'clear') {
    const out = await p.ev(`(() => { if (window.__wheelProbe) { window.__wheelProbe.events = []; window.__wheelProbe.at = Date.now(); } return true; })()`);
    console.log(JSON.stringify(out));
  } else {
    const raw = await p.ev(`JSON.stringify({
      vis: document.visibilityState,
      body: document.body.className,
      diag: (typeof window.palmDiag === 'function') ? window.palmDiag() : null,
      probe: window.__wheelProbe ? { at: window.__wheelProbe.at, n: window.__wheelProbe.events.length, events: window.__wheelProbe.events } : null,
      wh: (window.__wh || []).slice(-5),
      sent: (window.__sent || []).slice(-20)
    })`);
    console.log(raw);
  }
} finally { p.close(); }
