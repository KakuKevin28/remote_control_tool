import { connect } from './cdp.mjs';

// 平板滚轮页面回归：
// CDP_PORT=9334 CDP_FILTER=192.168.1.100:8787 node verify/tablet-wheel-touch.mjs
//
// 华为 MouseWheelSynthesizer 把物理滚轮改写成「压力 1.0、尺寸 1px」的触摸事件。
// 本脚本在页面里合成同样形状的 PointerEvent，验证页面只发 scroll、不发 move/click，
// 并且一格只发一格、方向与电脑滚轮一致（手指上滑 = 向下滚）。
const c = await connect();
const checks = [];
function check(name, ok, detail) {
  checks.push({ name, ok: !!ok, detail });
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail === undefined ? '' : ' ' + JSON.stringify(detail)));
}
function finish() {
  const failed = checks.filter(x => !x.ok);
  console.log(JSON.stringify({ ok: failed.length === 0, checks }, null, 2));
  if (failed.length) process.exitCode = 1;
}
try {
  const env = await c.ev(`(() => {
    const canvas = document.getElementById('screen-canvas');
    const rect = canvas ? canvas.getBoundingClientRect() : null;
    const live = document.getElementById('hdr-live');
    const diag = typeof window.palmDiag === 'function' ? window.palmDiag() : null;
    const mode = Array.from(document.querySelectorAll('[data-mode]')).find(x => x.getAttribute('aria-pressed') === 'true');
    return {
      href: location.href,
      ua: navigator.userAgent,
      webview: navigator.userAgent.indexOf('; wv)') >= 0,
      visibility: document.visibilityState,
      online: !!(live && live.classList.contains('live')),
      mode: mode ? mode.getAttribute('data-mode') : null,
      canvas: rect ? { x: rect.x, y: rect.y, w: rect.width, h: rect.height } : null,
      hasNativeScroll: typeof window.palmNativeScroll === 'function',
      diag
    };
  })()`);
  console.log(JSON.stringify({ env }, null, 2));
  check('页面是壳 WebView', env.webview, { ua: env.ua });
  check('页面在线', env.online);
  check('已进入沉浸模式', env.diag && env.diag.immersive, env.diag);
  check('页面暴露 palmNativeScroll', env.hasNativeScroll);
  check('画面区域可用', env.canvas && env.canvas.w > 0 && env.canvas.h > 0, env.canvas);
  if (checks.some(x => !x.ok)) { finish(); c.close(); process.exit(process.exitCode || 0); }

  const before = await c.ev(`(() => {
    window.__wheelTest = { sent: [], prev: window.fetch.bind(window) };
    window.fetch = function (url, opts) {
      try {
        if (String(url).indexOf('/api/input') >= 0 && opts && typeof opts.body === 'string') {
          const body = JSON.parse(opts.body);
          (Array.isArray(body) ? body : [body]).forEach(x => window.__wheelTest.sent.push(x));
        }
      } catch (e) { /* 记录失败不影响原请求 */ }
      return window.__wheelTest.prev(url, opts);
    };
    const d = window.palmDiag();
    return { nativeScrollCount: d.nativeScrollCount, last: d.lastNativeScroll };
  })()`);

  const gesture = async (dy) => {
    const r = await c.ev(`(() => {
      const canvas = document.getElementById('screen-canvas');
      const rect = canvas.getBoundingClientRect();
      const x = rect.left + rect.width / 2;
      const y0 = rect.top + rect.height / 2;
      const mk = (type, y) => new PointerEvent(type, {
        bubbles: true, cancelable: true, composed: true,
        pointerId: 91, pointerType: 'touch', isPrimary: true,
        pressure: 1, width: 1, height: 1, buttons: 0,
        clientX: x, clientY: y
      });
      canvas.dispatchEvent(mk('pointerdown', y0));
      canvas.dispatchEvent(mk('pointermove', y0 + ${dy} / 2));
      canvas.dispatchEvent(mk('pointermove', y0 + ${dy}));
      canvas.dispatchEvent(mk('pointerup', y0 + ${dy}));
      return { x, y0, y1: y0 + ${dy} };
    })()`);
    await c.sleep(300);
    return r;
  };

  const down = await gesture(-64); // 手指上滑 = 滚轮向下
  const mid = await c.ev(`(() => ({ diag: window.palmDiag(), sent: window.__wheelTest.sent.slice() }))()`);
  check('向下滚一格只产生一条 scroll', mid.sent.length === 1 && mid.sent[0].kind === 'scroll' && mid.sent[0].dy === -1, { at: down, sent: mid.sent });
  check('向下滚没有夹带 move/click', !mid.sent.some(x => x.kind === 'move' || x.kind === 'click'), mid.sent);
  check('原生计数只加一', mid.diag.nativeScrollCount === before.nativeScrollCount + 1, { before: before.nativeScrollCount, after: mid.diag.nativeScrollCount, last: mid.diag.lastNativeScroll });

  await c.ev(`window.__wheelTest.sent.length = 0`);
  const up = await gesture(64); // 手指下滑 = 滚轮向上
  const after = await c.ev(`(() => ({ diag: window.palmDiag(), sent: window.__wheelTest.sent.slice() }))()`);
  check('向上滚一格只产生一条 scroll', after.sent.length === 1 && after.sent[0].kind === 'scroll' && after.sent[0].dy === 1, { at: up, sent: after.sent });
  check('向上滚没有夹带 move/click', !after.sent.some(x => x.kind === 'move' || x.kind === 'click'), after.sent);
  check('两次手势共加两格', after.diag.nativeScrollCount === before.nativeScrollCount + 2, { before: before.nativeScrollCount, after: after.diag.nativeScrollCount, last: after.diag.lastNativeScroll });

  await c.ev(`(() => { if (window.__wheelTest) { window.fetch = window.__wheelTest.prev; delete window.__wheelTest; } return true; })()`);
  finish();
} catch (err) {
  check('脚本执行', false, String(err && err.stack || err));
  finish();
} finally {
  c.close();
}
