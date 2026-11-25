import { connect } from './cdp.mjs';

const p = await connect();
try {
  const mode = process.argv[2] || 'install';
  if (mode === 'install') {
    const out = await p.ev(`(() => {
      window.__wh = [];
      window.__whAll = [];
      if (!window.__whHooked) {
        window.__whHooked = true;
        document.addEventListener('wheel', function (e) {
          var t = e.target;
          var item = {
            dy: e.deltaY, dx: e.deltaX, mode: e.deltaMode,
            tgt: t && (t.id || t.tagName || ''),
            fused: document.body.classList.contains('is-fused'),
            at: Date.now()
          };
          window.__wh.push(item);
          window.__whAll.push(item);
          if (window.__wh.length > 200) window.__wh.shift();
          if (window.__whAll.length > 500) window.__whAll.shift();
        }, { capture: true, passive: false });
      }
      return { body: document.body.className, vis: document.visibilityState, wh: window.__wh.length };
    })()`);
    console.log(JSON.stringify(out));
  } else {
    const out = await p.ev(`JSON.stringify({
      body: document.body.className,
      vis: document.visibilityState,
      diag: (typeof window.palmDiag === 'function') ? window.palmDiag() : null,
      wh: window.__wh || [],
      sent: (window.__sent || []).slice(-20)
    })`);
    console.log(out);
  }
} finally { p.close(); }
