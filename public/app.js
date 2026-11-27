'use strict';

/* 掌上控制台 · 前端逻辑
   项目约定无框架、无构建，这个文件由浏览器直接加载。
   为什么全部写在一处：画面轮询、输入合批、手势状态彼此耦合（比如点击要等移动批次先排好），
   拆文件只会引入加载顺序问题，而这里没有打包器。

   事件来源有三路：
   1) SSE /api/events 每 2 秒推一次完整状态，界面以它为准；
   2) /api/screen.jpg 轮询画面（约 3fps），只负责画布；
   3) 本地手势合成输入事件，40Hz 合批后 POST /api/input。 */

(function () {
  // ---------------- 规格常量 ----------------
  // 画面档位：w=0 表示自动——按画面在平板上实际显示的像素（CSS 宽 × 设备像素比）取，
  // 再夹到电脑桌面像素和助手上限之间；抓得比桌面还大只是放大，不会更清楚。
  var QUALITY = {
    auto: { w: 0, q: 72 },
    smooth: { w: 1024, q: 50 },
    sharp: { w: 1536, q: 70 },
    ultra: { w: 1920, q: 78 }
  };
  var ZOOMS = [1, 1.25, 1.5, 2];
  var MAX_QUEUED_INPUTS = 64;
  var MAX_TOUCH_CONTACTS = 5;
  var MODES = ['pad', 'direct', 'touch'];
  var MODE_LABELS = { pad: '触控板', direct: '直点', touch: '平板触控' };
  var INPUT_BODY_LIMIT = 60 * 1024;
  var MOVE_INTERVAL = 25;        // 光标移动 40Hz 合批（规格 §8）
  var SCROLL_STEP = 40;          // 双指 40px = 1 格
  var PAD_SENSITIVE = 1.6;       // 触控板相对移动放大倍数
  var MAX_STEP = 60;             // 单次事件位移上限
  var OVERFLOW_DAMP = 0.25;      // 超出上限部分的衰减比例（防甩飞）
  var LONG_PRESS_MS = 600;       // 长按进入拖拽
  var DIRECT_HOLD_MS = 1000;     // 直点模式按住多久算按下
  var DOUBLE_TAP_MS = 300;
  var TAP_SLOP = 10;

  // ---------------- 运行时状态 ----------------
  var state = {
    view: 'login',
    host: { online: false, name: '', latencyMs: null, error: null },
    screen: { w: 1536, h: 864, pixelW: 0, pixelH: 0, nativeW: 0, maxW: 2560, scale: 1.25, fps: 0, quality: 70 },
    system: null,
    pendingPower: null,
    viewers: 0,
    cursor: { x: 0.5, y: 0.5 },
    mode: 'pad',
    preferredMode: 'pad',
    quality: 'auto',
    zoomIndex: 0,
    lastFrame: null,
    frameMs: 0,
    frameTransfer: null,
    averageTransfer: null,
    payloadMbps: null,
    frameFailures: 0,
    networkRttMs: null,
    inputTimes: [],
    autoQuality: QUALITY.auto.q,
    autoFps: null,
    slowStreak: 0,
    fastStreak: 0,
    autoCap: 2560,
    coolUntil: 0,
    autoInited: false,
    targetFps: 24,
    observedFps: 0,
    paintTimes: [],
    lastPaintAt: 0,
    lastFpsAt: 0,
    lastAdaptAt: 0,
    pendingFrame: null,
    inflight: [],
    online: false,
    hasFrame: false,
    connectedAt: Date.now(),
    lastEventAt: 0,
    streaming: false,
    streamToken: 0
  };
  var outbox = [];
  var inputEncoder = new TextEncoder();
  var inputEpoch = 0;
  var heldInputs = new Set();
  var inputClient = Array.from(window.crypto.getRandomValues(new Uint8Array(16)), function (byte) {
    return byte.toString(16).padStart(2, '0');
  }).join('');
  var flushTimer = 0;
  var flushing = false;
  var scrollPend = { dy: 0, timer: 0 };
  var toastTimer = 0;
  var pendingTimer = 0;
  var confirmResolve = null;
  var eventSource = null;
  var watchdog = 0;
  var mods = [];
  var pad = {
    pointers: new Map(),
    mode: 'idle',
    startAt: 0,
    moved: 0,
    maxPointers: 0,
    scrollPx: 0,
    lastMidY: 0,
    lastX: 0,
    lastY: 0,
    lastTapAt: 0,
    longTimer: 0,
    node: null
  };
  var direct = {
    pointerId: null,
    point: { x: 0.5, y: 0.5 },
    dragging: false,
    timer: 0,
    lastTapAt: 0
  };
  var touchContacts = new Map();
  // 华为平板把滚轮合成成一根“压力 1、尺寸 1”的触摸手指；记录这次触摸的累计纵向位移。
  var wheelTouch = { id: null, x: 0, y: 0, y0: 0, totalDy: 0, sent: 0 };
  var ime = { composing: false, prev: '' };

  // ---------------- 小工具 ----------------
  function $(id) { return document.getElementById(id); }
  function all(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function clamp01(v) { return v < 0 ? 0 : (v > 1 ? 1 : v); }
  function round4(v) { return Math.round(v * 10000) / 10000; }
  function pad2(n) { return n < 10 ? '0' + n : '' + n; }
  function store(key, value) {
    try {
      if (value === null) { localStorage.removeItem('palm:' + key); }
      else { localStorage.setItem('palm:' + key, String(value)); }
    } catch (e) { /* 隐私模式下 localStorage 会抛错，忽略即可 */ }
  }
  function load(key) {
    try { return localStorage.getItem('palm:' + key); } catch (e) { return null; }
  }
  function isPrivateHost(host) {
    if (!host) { return false; }
    var h = host.toLowerCase();
    if (h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || h === '::1') { return true; }
    var m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
    if (!m) { return false; }
    var a = Number(m[1]);
    var b = Number(m[2]);
    if (a === 10 || a === 127) { return true; }
    if (a === 192 && b === 168) { return true; }
    if (a === 172 && b >= 16 && b <= 31) { return true; }
    return false;
  }
  function fmtDuration(sec) {
    if (sec == null || !isFinite(sec) || sec < 0) { return '—'; }
    var s = Math.floor(sec);
    var d = Math.floor(s / 86400);
    var h = Math.floor((s % 86400) / 3600);
    var m = Math.floor((s % 3600) / 60);
    if (d > 0) { return d + ' 天 ' + h + ' 小时'; }
    if (h > 0) { return h + ' 小时 ' + m + ' 分'; }
    if (m > 0) { return m + ' 分 ' + (s % 60) + ' 秒'; }
    return s + ' 秒';
  }
  function fmtRelative(ms) {
    if (!ms) { return '首次连接'; }
    var diff = Date.now() - ms;
    if (diff < 60 * 1000) { return '刚刚连接过'; }
    if (diff < 3600 * 1000) { return Math.floor(diff / 60000) + ' 分钟前'; }
    if (diff < 86400 * 1000) { return Math.floor(diff / 3600000) + ' 小时前'; }
    var d = new Date(ms);
    return (d.getMonth() + 1) + ' 月 ' + d.getDate() + ' 日';
  }
  function fmtClock(ms) {
    var d = new Date(ms);
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
  }
  function parseTime(value) {
    if (value == null) { return 0; }
    if (typeof value === 'number') { return value < 1e12 ? value * 1000 : value; }
    var n = Number(value);
    if (isFinite(n) && n > 0) { return n < 1e12 ? n * 1000 : n; }
    var t = Date.parse(value);
    return isNaN(t) ? 0 : t;
  }

  // ---------------- 网络 ----------------
  function requestJSON(url, options) {
    var opts = options || {};
    var controller = new AbortController();
    var timer = setTimeout(function () { controller.abort(); }, opts.timeout || 8000);
    var init = {
      method: opts.method || 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      signal: controller.signal,
      headers: {}
    };
    if (opts.body !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(opts.body);
    }
    return fetch(url, init).then(function (res) {
      return res.text().then(function (text) {
        clearTimeout(timer);
        var data = null;
        if (text) { try { data = JSON.parse(text); } catch (e) { data = null; } }
        return { status: res.status, ok: res.ok, data: data };
      });
    }).catch(function (err) { clearTimeout(timer); throw err; });
  }

  // ---------------- 输入发送（40Hz 合批） ----------------
  function sendInput(evt, immediate) {
    if (!state.online) { return; }
    if (evt.kind === 'keydown') { heldInputs.add('key:' + evt.vk); }
    if (evt.kind === 'keyup') { heldInputs.delete('key:' + evt.vk); }
    if (evt.kind === 'down') { heldInputs.add('button:' + evt.button); }
    if (evt.kind === 'up') { heldInputs.delete('button:' + evt.button); }
    if (evt.kind === 'touch') {
      if (evt.phase === 'down') { heldInputs.add('touch:' + evt.id); }
      if (evt.phase === 'up' || evt.phase === 'cancel') { heldInputs.delete('touch:' + evt.id); }
      if (evt.phase === 'move') {
        // 双指移动通常交替到达。只合并最近一组移动，保留每次按下和抬起。
        for (var i = outbox.length - 1; i >= 0; i -= 1) {
          var queued = outbox[i];
          if (queued.kind !== 'touch' || queued.phase !== 'move') { break; }
          if (queued.id === evt.id) { outbox.splice(i, 1); break; }
        }
      }
    }
    var previous = outbox[outbox.length - 1];
    if (evt.kind === 'move' && previous && previous.kind === 'move') {
      outbox[outbox.length - 1] = evt;
    } else if (outbox.length < MAX_QUEUED_INPUTS) {
      outbox.push(evt);
    } else {
      resetInput(true);
      toast('输入连接响应过慢，已清除待发送的操作');
      return;
    }
    if (immediate) { flushInput(); }
    else { scheduleFlush(); }
  }
  function scheduleFlush() {
    if (flushTimer) { return; }
    flushTimer = setTimeout(function () { flushTimer = 0; flushInput(); }, MOVE_INTERVAL);
  }
  function flushInput() {
    if (flushing || !outbox.length) { return; }
    var serialized = [];
    var bytes = 2;
    var reportTiming = false;
    for (var i = 0; i < outbox.length; i += 1) {
      var json = JSON.stringify(outbox[i]);
      var size = inputEncoder.encode(json).byteLength + (i ? 1 : 0);
      if (i && bytes + size > INPUT_BODY_LIMIT) { break; }
      serialized.push(json);
      if (outbox[i].kind !== 'heartbeat') { reportTiming = true; }
      bytes += size;
    }
    outbox.splice(0, serialized.length);
    var epoch = inputEpoch;
    var started = performance.now();
    var controller = new AbortController();
    var timeout = setTimeout(function () { controller.abort(); }, 3500);
    flushing = true;
    function complete() {
      clearTimeout(timeout);
      flushing = false;
      if (epoch !== inputEpoch) {
        if (outbox.length) { scheduleFlush(); }
        return false;
      }
      return true;
    }
    fetch('/api/input', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-Palm-Client': inputClient },
      body: serialized.length === 1 ? serialized[0] : '[' + serialized.join(',') + ']',
      keepalive: true,
      signal: controller.signal
    }).then(function (res) {
      if (!complete()) { return; }
      if (res.status === 401) { handleAuthLoss(); return; }
      if (res.status !== 204) { resetInput(false); return; }
      if (reportTiming) {
        state.inputTimes.push(performance.now() - started);
        if (state.inputTimes.length > 60) { state.inputTimes.shift(); }
      }
      if (outbox.length) { scheduleFlush(); }
    }, function () {
      if (complete()) { resetInput(false); }
    });
  }
  function queueScroll(dy) {
    scrollPend.dy += dy;
    if (scrollPend.timer) { return; }
    scrollPend.timer = setTimeout(function () {
      scrollPend.timer = 0;
      var v = scrollPend.dy;
      scrollPend.dy = 0;
      if (v) { sendInput({ kind: 'scroll', dx: 0, dy: v }, true); }
    }, 60);
  }
  function clickAt(x, y, button, dbl) {
    var evt = { kind: 'click', x: round4(x), y: round4(y), button: button || 'left' };
    if (dbl) { evt.double = true; }
    sendInput(evt, true);
  }
  function moveTo(x, y) {
    state.cursor.x = clamp01(x);
    state.cursor.y = clamp01(y);
    sendInput({ kind: 'move', x: round4(state.cursor.x), y: round4(state.cursor.y) });
  }
  function moveBy(dx, dy) {
    var physW = (state.screen.w || 1536) * (state.screen.scale || 1);
    var physH = (state.screen.h || 864) * (state.screen.scale || 1);
    var mag = Math.sqrt(dx * dx + dy * dy);
    if (mag < 0.1) { return; }
    var scaled = mag * PAD_SENSITIVE;
    var capped = scaled <= MAX_STEP ? scaled : MAX_STEP + (scaled - MAX_STEP) * OVERFLOW_DAMP;
    var ratio = capped / mag;
    moveTo(state.cursor.x + (dx * ratio) / physW, state.cursor.y + (dy * ratio) / physH);
  }

  // ---------------- 画面流 ----------------
  function tierOf() { return QUALITY[state.quality] || QUALITY.auto; }

  // 本次要抓的宽度：手动档位用固定值；自动档按画面真实显示像素算。
  function captureTarget() {
    var tier = tierOf();
    var scr = state.screen || {};
    var maxW = Number(scr.maxW) || 2560;
    var nativeW = Number(scr.nativeW) || Number(scr.pixelW) || 0;
    var w = tier.w;
    if (!w) {
      var canvas = $('screen-canvas');
      var box = canvas && canvas.parentElement;
      var cssW = (box && box.clientWidth) || Math.min(window.innerWidth || 1280, 1600);
      var dpr = Math.min(window.devicePixelRatio || 1, 2);
      w = Math.round(cssW * dpr);
      if (state.autoCap && w > state.autoCap) { w = state.autoCap; }
    }
    if (nativeW && w > nativeW) { w = nativeW; }
    w = Math.max(640, Math.min(maxW, w));
    // 宽度取 8 的倍数：JPEG 的 MCU 是 8 或 16 像素，对齐后编码更快也更清晰
    return { w: Math.round(w / 8) * 8, q: state.quality === 'auto' ? state.autoQuality : tier.q };
  }

  // 屏幕上方的状态条在普通和全屏模式共用。
  function latencyText() {
    var ms = state.networkRttMs;
    return ms == null ? '往返 —' : '往返 ' + Math.round(ms) + 'ms';
  }
  function frameText() {
    var last = state.lastFrame;
    var q = 'JPEG q' + (last ? last.q : captureTarget().q);
    var size = last ? last.w + '×' + last.h : '等待画面';
    return size + ' · ' + fpsText() + ' · ' + latencyText() + ' · ' + q;
  }
  // 显示实测绘制帧率，而不是助手报的出图率：后者会被我们的节奏带偏
  function fpsText() { return (Number(state.observedFps) || 0).toFixed(1) + 'fps'; }
  function updateFrameChip() {
    var chip = $('ov-quality');
    if (!chip) { return; }
    var text = frameText();
    if (chip.textContent !== text) { chip.textContent = text; }
  }
  function updateFootFrame() {
    var foot = $('foot-frame');
    if (!foot) { return; }
    var last = state.lastFrame;
    var text = (last ? last.w + '×' + last.h : '等待画面') + ' · ' + fpsText();
    if (foot.textContent !== text) { foot.textContent = text; }
  }

  // 目标帧率来自后端配置（默认 24）。旧版拿助手实测出图率当节奏，结果前端
  // 拉得越慢、它测出来的 fps 越低、下一帧等得越久，自己把自己锁在 4fps 附近。
  function configuredFps() {
    var fps = Number(state.targetFps) || Number(state.screen.targetFps) || 24;
    return Math.max(5, Math.min(30, fps));
  }
  function targetInterval() {
    var fps = configuredFps();
    if (state.quality === 'auto' && state.autoFps) { fps = Math.min(fps, state.autoFps); }
    return Math.round(1000 / fps);
  }

  // 实测帧率只认本地真正画出来的帧；0.7/0.3 的滑动平均能吃掉偶发的长帧。
  function noteFrameStats() {
    var now = Date.now();
    state.framesSeen = (state.framesSeen || 0) + 1;
    var prev = state.lastPaintAt;
    state.lastPaintAt = now;
    if (prev && now > prev) {
      var inst = 1000 / (now - prev);
      state.observedFps = state.observedFps ? state.observedFps * 0.7 + inst * 0.3 : inst;
      if (state.observedFps > 60) { state.observedFps = 60; }
    }
    state.paintTimes.push({ at: now, transfer: state.frameTransfer });
    while (state.paintTimes.length && now - state.paintTimes[0].at > 2000) { state.paintTimes.shift(); }
    if (now - (state.lastFpsAt || 0) >= 500) {
      state.lastFpsAt = now;
      var totals = state.paintTimes.reduce(function (sum, sample) {
        sum.downloadMs += sample.transfer.downloadMs;
        sum.decodeMs += sample.transfer.decodeMs;
        sum.bytes += sample.transfer.bytes;
        return sum;
      }, { downloadMs: 0, decodeMs: 0, bytes: 0 });
      var count = state.paintTimes.length;
      var span = now - state.paintTimes[0].at;
      state.averageTransfer = { downloadMs: totals.downloadMs / count, decodeMs: totals.decodeMs / count };
      state.payloadMbps = span >= 500 ? totals.bytes * 8 / span / 1000 : null;
      updateFootFrame();
      updateFrameChip();
      adaptQuality(now);
    }
  }

  function adaptQuality(now) {
    if (state.quality !== 'auto' || !state.autoInited || now < state.coolUntil) { return; }
    var failed = state.frameFailures >= 2;
    var transfer = state.averageTransfer || state.frameTransfer;
    if (!failed && ((state.framesSeen || 0) < 12 || !transfer)) { return; }
    if (now - state.lastAdaptAt < 3000) { return; }
    state.lastAdaptAt = now;
    var budget = targetInterval();
    var goal = configuredFps();
    var nextFps = state.autoFps || goal;
    var nativeW = Math.min(Number(state.screen.nativeW) || Number(state.screen.pixelW) || 1920, 1920);
    var slow = failed || state.observedFps < (1000 / budget) * 0.75 || transfer.downloadMs > budget * 0.85;
    var fast = !slow && state.observedFps >= (1000 / budget) * 0.9 &&
      transfer.downloadMs < budget * 0.45 && transfer.decodeMs < budget * 0.6;
    state.slowStreak = slow ? state.slowStreak + 1 : 0;
    state.fastStreak = fast ? state.fastStreak + 1 : 0;

    if (state.slowStreak >= 2) {
      if (state.autoQuality > 48) { state.autoQuality -= 8; }
      else if (nextFps > Math.min(12, goal)) { state.autoFps = Math.max(12, nextFps - 4); }
      else { state.autoCap = Math.max(Math.min(960, nativeW), Math.round(state.autoCap * 0.8 / 8) * 8); }
      state.slowStreak = 0;
      state.coolUntil = now + 6000;
    } else if (state.fastStreak >= 3) {
      if (state.autoCap < nativeW) { state.autoCap = Math.min(nativeW, Math.round(state.autoCap * 1.15 / 8) * 8); }
      else if (nextFps < goal) { state.autoFps = Math.min(goal, nextFps + 4); }
      else { state.autoQuality = Math.min(QUALITY.auto.q, state.autoQuality + 8); }
      state.fastStreak = 0;
      state.coolUntil = now + 12000;
    }
  }

  // 自动档直接从桌面原生宽度起步（≤1920）：不缩放时助手最快，少了 GDI+ 缩放那 30ms；
  // 跑不顺畅时自适应会自己往下收。
  function initAutoCap() {
    if (state.autoInited) { return; }
    // 原始分辨率不缩放时助手反而最快（少了 GDI+ 缩放），所以自动档直接要 nativeW；
    // 4K 桌面仍压到 1920，避免每帧几百 KB 把 Wi-Fi 和编码时间吃回去。
    var nativeW = Number(state.screen.nativeW) || Number(state.screen.pixelW) || 1920;
    state.autoCap = Math.max(960, Math.min(nativeW, 1920));
    state.autoInited = true;
  }

  function startStreaming() {
    if (state.streaming) { return; }
    state.streaming = true;
    state.streamToken += 1;
    frameLoop(state.streamToken);
  }
  function stopStreaming() {
    state.streaming = false;
    state.streamToken += 1;
    state.pendingFrame = null;
    var list = state.inflight.splice(0, state.inflight.length);
    for (var i = 0; i < list.length; i += 1) {
      try { list[i].controller.abort(); } catch (e) { /* 已结束的忽略 */ }
    }
  }
  function retryFrame(token, ms) {
    setTimeout(function () { frameLoop(token); }, ms);
  }
  function frameLoop(token) {
    if (!state.streaming || token !== state.streamToken) { return; }
    if (!state.online || document.hidden) { retryFrame(token, 600); return; }
    var started = Date.now();
    var current = state.pendingFrame || beginFrame();
    state.pendingFrame = null;
    // 保持两帧在飞：一帧在画、一帧在电脑侧抓。只按响应头预取没用——服务端
    // 要等整张图抓完才回头，预取会退化成「下载完再抓」，抓图时间照样串进帧周期。
    if (state.inflight.length < 2) { state.pendingFrame = prefetchFrame(); }
    var failed = false;
    current.then(function (frame) {
      if (!state.streaming || token !== state.streamToken) { return null; }
      return frame.body.then(function (transfer) {
        var decodeStart = performance.now();
        return decodeImage(transfer.blob).then(function (img) {
          try {
            if (!state.streaming || token !== state.streamToken) { return; }
            state.frameTransfer = {
              requestMs: frame.requestMs,
              downloadMs: transfer.downloadMs,
              decodeMs: performance.now() - decodeStart,
              bytes: transfer.blob.size
            };
            paintFrame(img.source, img.width, img.height, frame.q);
            state.frameMs = performance.now() - frame.started;
            state.frameFailures = 0;
            noteFrameStats();
          } finally {
            if (img.close) { img.close(); }
            if (img.revoke) { URL.revokeObjectURL(img.url); }
          }
        });
      });
    }).catch(function (err) {
      failed = true;
      if (!state.streaming || token !== state.streamToken) { return; }
      if (err && err.status === 401) { handleAuthLoss(); return; }
      state.frameFailures += 1;
      adaptQuality(Date.now());
      retryFrame(token, 500);
    }).then(function () {
      if (failed || !state.streaming || token !== state.streamToken) { return; }
      var wait = targetInterval() - (Date.now() - started);
      retryFrame(token, Math.max(0, wait));
    });
  }
  // 只等响应头：headers 到手就返回，body 留给调用方边下边解。
  function beginFrame() {
    var q = captureTarget();
    var url = '/api/screen.jpg?w=' + q.w + '&q=' + q.q;
    var controller = new AbortController();
    var entry = { controller: controller };
    var timer = setTimeout(function () { controller.abort(); }, 8000);
    var drop = function () {
      clearTimeout(timer);
      var i = state.inflight.indexOf(entry);
      if (i >= 0) { state.inflight.splice(i, 1); }
    };
    state.inflight.push(entry);
    var started = performance.now();
    return fetch(url, { credentials: 'same-origin', cache: 'no-store', signal: controller.signal })
      .then(function (res) {
        if (res.status === 401) {
          drop();
          var err = new Error('unauthorized');
          err.status = 401;
          throw err;
        }
        if (!res.ok) { drop(); throw new Error('frame ' + res.status); }
        var headersAt = performance.now();
        var body = res.blob().then(function (blob) {
          return { blob: blob, downloadMs: performance.now() - headersAt };
        });
        body.then(drop, drop);
        return { body: body, q: q.q, started: started, requestMs: headersAt - started };
      }, function (err) {
        drop();
        throw err;
      });
  }
  function prefetchFrame() {
    var frame = beginFrame();
    // 预取失败若暂时没人接会冒 unhandledrejection；真正的错误在 frameLoop 里处理
    frame.catch(function () {});
    return frame;
  }
  function decodeImage(blob) {
    // createImageBitmap 更快，老浏览器退回 <img> + objectURL
    if (typeof createImageBitmap === 'function') {
      return createImageBitmap(blob).then(function (bmp) {
        return { source: bmp, width: bmp.width, height: bmp.height, close: function () { bmp.close(); } };
      });
    }
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(blob);
      var img = new Image();
      img.onload = function () {
        resolve({ source: img, width: img.naturalWidth, height: img.naturalHeight, revoke: true, url: url });
      };
      img.onerror = function () {
        URL.revokeObjectURL(url);
        reject(new Error('decode failed'));
      };
      img.src = url;
    });
  }
  // 画布元素按画面比例铺进容器：Chromium 对替换元素在 grid 里忽略百分比 max-height，
  // 会算成 1120×630 溢出容器，所以直接算像素尺寸写进 style，保证 rect 就是画面本身。
  function fitCanvasBox() {
    var canvas = $('screen-canvas');
    var box = canvas && canvas.parentElement;
    if (!canvas || !box) { return; }
    var bw = box.clientWidth;
    var bh = box.clientHeight;
    var ar = (canvas.width || 16) / (canvas.height || 9);
    if (!bw || !bh || !ar) { return; }
    var w = bw;
    var h = Math.round(bw / ar);
    if (h > bh) { h = bh; w = Math.round(bh * ar); }
    canvas.style.width = w + 'px';
    canvas.style.height = h + 'px';
  }

  function paintFrame(source, width, height, quality) {
    var canvas = $('screen-canvas');
    if (!canvas) { return; }
    var resized = canvas.width !== width || canvas.height !== height;
    if (resized) {
      canvas.width = width;
      canvas.height = height;
    }
    var ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, 0, 0, width, height);
    state.hasFrame = true;
    state.lastFrame = { w: width, h: height, q: quality || tierOf().q };
    // 尺寸没变就不必再读布局、写 style：每帧强制回流会白白吃掉几毫秒
    if (resized) { fitCanvasBox(); }
    $('screen-skeleton').hidden = true;
    if (state.online) { setCover(false); }
    $('live-rec').classList.remove('idle');
    updateFrameChip();
    updateFootFrame();
  }

  // ---------------- SSE ----------------
  function startEvents() {
    stopEvents();
    if (typeof EventSource !== 'function') { return; }
    try {
      eventSource = new EventSource('/api/events');
    } catch (e) {
      return;
    }
    eventSource.addEventListener('hello', onEventPayload);
    eventSource.addEventListener('state', onEventPayload);
    eventSource.addEventListener('error', onEventError);
  }
  function stopEvents() {
    if (eventSource) {
      try { eventSource.close(); } catch (e) { /* 忽略 */ }
      eventSource = null;
    }
  }
  function onEventPayload(e) {
    if (!e || !e.data) { return; }
    var data;
    try { data = JSON.parse(e.data); } catch (err) { return; }
    if (data && data.host) { applyState(data); }
  }
  function onEventError(e) {
    if (e && e.data) {
      // 服务端明确下发「助手离线」事件
      try {
        var d = JSON.parse(e.data);
        if (d && d.msg) { toast(d.msg); }
      } catch (err) { /* 忽略 */ }
      return;
    }
    // 网络断开：EventSource 会按服务端 retry: 3000 自动重连，这里只更新界面
    if (state.view === 'console') {
      state.online = false;
      state.lastEventAt = 0;
      resetInput(false);
      renderOffline('与后端的连接断开，正在自动重连…');
    }
  }

  // ---------------- 状态渲染 ----------------
  function applyState(st) {
    state.lastEventAt = Date.now();
    if (st.host) { state.host = st.host; }
    if (st.screen) {
      state.screen = st.screen;
      if (st.screen.targetFps) { state.targetFps = st.screen.targetFps; }
      initAutoCap();
    }
    if (st.system) { state.system = st.system; }
    if (Object.prototype.hasOwnProperty.call(st, 'pendingPower')) { state.pendingPower = st.pendingPower || null; }
    if (typeof st.viewers === 'number') { state.viewers = st.viewers; }
    var wasOnline = state.online;
    state.online = !!(state.host && state.host.online);
    if (wasOnline && !state.online) { resetInput(false); }
    renderConsole();
  }
  function renderConsole() {
    var online = state.online;
    var host = state.host || {};
    var sys = state.system || {};

    $('hdr-name').textContent = host.name || '这台电脑';
    var meta = [];
    if (host.latencyMs != null) { meta.push('延迟 ' + host.latencyMs + 'ms'); }
    if (state.screen && state.screen.w) {
      // 显示电脑桌面的真实像素（逻辑尺寸乘以缩放比），这才是抓图能到的上限
      meta.push(state.screen.pixelW
        ? state.screen.pixelW + '×' + state.screen.pixelH
        : state.screen.w + '×' + state.screen.h);
    }
    $('hdr-meta').textContent = meta.join(' · ');

    $('hdr-live').classList.toggle('off', !online);
    $('hdr-live').classList.toggle('busy', !online);
    $('live-rec').classList.toggle('idle', !online);

    var battery = sys.batteryPercent;
    if (battery == null) {
      $('batt-pct').textContent = '—';
      $('batt-fill').style.width = '0%';
    } else {
      $('batt-pct').textContent = battery + '%';
      $('batt-fill').style.width = Math.max(2, Math.min(100, battery)) + '%';
      $('batt-fill').classList.toggle('low', battery <= 20);
    }
    $('batt').title = sys.charging ? '正在充电 · ' + (battery == null ? '—' : battery + '%') : '电池 · ' + (battery == null ? '—' : battery + '%');

    $('focused-title').textContent = sys.foregroundTitle || '—';
    $('ov-focus-text').textContent = sys.foregroundTitle || '—';
    updateFrameChip();

    renderPending();

    $('pad-surface').classList.toggle('disabled', !online);
    if (!online) {
      renderOffline(host.error || '电脑离线，后端正在尝试重新唤起助手…');
    } else {
      setCover(false);
    }
    updateModeUI();
  }
  function renderOffline(reason) {
    setCover(true, reason);
  }
  function setCover(show, reason) {
    var cover = $('screen-cover');
    if (!cover) { return; }
    if (show) {
      cover.hidden = false;
      $('cover-dot').classList.toggle('on', false);
      $('cover-dot').classList.toggle('busy', true);
      $('cover-title').textContent = state.host && state.host.online ? '正在连接…' : '电脑离线';
      $('cover-desc').textContent = reason || '后端会每 3 秒尝试重新拉起助手。';
      $('screen-skeleton').hidden = true;
    } else {
      cover.hidden = true;
    }
  }
  function renderPending() {
    var p = state.pendingPower;
    var bar = $('pending');
    if (!p || !p.action) {
      bar.hidden = true;
      return;
    }
    var at = parseTime(p.executeAt);
    var left = Math.ceil((at - Date.now()) / 1000);
    if (left <= 0) {
      bar.hidden = true;
      return;
    }
    var label = p.action === 'shutdown' ? '关机' : (p.action === 'restart' ? '重启' : (p.action === 'sleep' ? '睡眠' : '操作'));
    $('pending-text').textContent = label + '将在 ' + left + ' 秒后执行（' + fmtClock(at) + '）';
    bar.hidden = false;
  }

  // ---------------- 视图切换 ----------------
  function showLogin() {
    resetInput(false);
    state.online = false;
    state.view = 'login';
    if (immersive.on) { exitImmersive(); }
    stopStreaming();
    stopEvents();
    document.body.classList.remove('is-console');
    $('view-login').hidden = false;
    $('view-console').hidden = true;
    updateLoginInfo();
  }
  function showConsole() {
    state.view = 'console';
    document.body.classList.add('is-console');
    $('view-login').hidden = true;
    $('view-console').hidden = false;
  }
  function enterConsole(initial) {
    showConsole();
    state.connectedAt = Date.now();
    state.hasFrame = false;
    $('screen-skeleton').hidden = false;
    if (initial) { applyState(initial); }
    startEvents();
    startStreaming();
    startWatchdog();
    updateQualityUI();
    updateModeUI();
    updateZoomUI();
    maybeShowLanTip();
    updateMorePanel();
    // 装成壳 App 打开时直接进全屏，省得每次再点一下
    if (isAppShell() && !immersive.on) { enterImmersive(true); }
  }
  function handleAuthLoss() {
    stopStreaming();
    stopEvents();
    if (eventSource) { stopEvents(); }
    showLogin();
    // 后端重启会丢掉内存里的会话，这里必须给一条常驻提示，否则用户看到登录页却不知道原因
    var err = $('login-error');
    if (err) {
      err.textContent = '登录已过期，请重新输入口令';
      err.hidden = false;
    }
    toast('登录已过期，请重新输入口令');
  }

  // ---------------- 登录 ----------------
  function updateLoginInfo() {
    $('login-host').textContent = load('hostName') || '这台电脑';
    $('login-net').textContent = isPrivateHost(location.hostname) ? '局域网直连' : '非局域网地址';
    $('login-last').textContent = fmtRelative(load('lastAt'));
    $('foot-addr').textContent = location.host;
    $('foot-frame').textContent = '自适应清晰度';
    $('login-remember').checked = load('remember') !== '0';
  }
  function probeService() {
    var status = $('login-status');
    var dot = $('login-dot');
    var text = $('login-status-text');
    var svc = $('foot-svc');
    var svcDot = $('foot-svc-dot');
    requestJSON('/healthz', { timeout: 5000 }).then(function (r) {
      var alive = r.ok;
      dot.classList.toggle('busy', false);
      dot.classList.toggle('off', !alive);
      status.classList.toggle('off', !alive);
      text.textContent = alive ? '服务在线' : '服务异常';
      svc.textContent = alive ? '在线' : '异常';
      svcDot.classList.toggle('busy', false);
      svcDot.classList.toggle('off', !alive);
      $('login-submit').disabled = !alive;
      $('login-submit-text').textContent = alive ? '连接' : '服务未启动';
    }).catch(function () {
      dot.classList.toggle('busy', false);
      dot.classList.add('off');
      status.classList.add('off');
      text.textContent = '服务未响应';
      svc.textContent = '未响应';
      svcDot.classList.add('off');
      svcDot.classList.remove('busy');
      $('login-submit').disabled = true;
      $('login-submit-text').textContent = '服务未启动';
    });
  }
  function setLoginBusy(busy) {
    var btn = $('login-submit');
    btn.disabled = busy;
    $('login-submit-text').textContent = busy ? '连接中…' : '连接';
    $('login-status-text').textContent = busy ? '正在验证口令…' : '服务在线';
    $('login-dot').classList.toggle('busy', busy);
  }
  function showLoginError(msg) {
    var box = $('login-error');
    box.textContent = msg;
    box.hidden = false;
    $('login-password').parentNode.classList.add('bad');
    setTimeout(function () { $('login-password').parentNode.classList.remove('bad'); }, 1800);
  }
  function clearLoginError() {
    var box = $('login-error');
    if (!box.hidden) { box.hidden = true; box.textContent = ''; }
  }
  function doLogin() {
    var input = $('login-password');
    var pwd = input.value;
    clearLoginError();
    if (!pwd) { showLoginError('请输入访问口令'); input.focus(); return; }
    setLoginBusy(true);
    requestJSON('/api/login', { method: 'POST', body: { password: pwd, remember: $('login-remember').checked }, timeout: 12000 }).then(function (r) {
      if (r.ok && r.data && r.data.ok) {
        store('remember', $('login-remember').checked ? '1' : '0');
        store('lastAt', String(Date.now()));
        if (r.data.name) { store('hostName', r.data.name); }
        input.value = '';
        return requestJSON('/api/state', { timeout: 8000 }).then(function (s) {
          setLoginBusy(false);
          if (s.ok && s.data) { enterConsole(s.data); }
          else { showLoginError('登录成功，但读取状态失败，请点画面上的重试'); showConsole(); }
        });
      }
      setLoginBusy(false);
      if (r.status === 401) {
        var d = r.data || {};
        if (d.lockedSec) {
          showLoginError('尝试次数过多，请 ' + Math.ceil(d.lockedSec / 60) + ' 分钟后再试');
        } else if (d.remaining != null) {
          showLoginError('口令不正确，还可尝试 ' + d.remaining + ' 次');
        } else {
          showLoginError('口令不正确');
        }
        input.select();
      } else if (r.status === 429) {
        showLoginError('尝试次数过多，请稍后再试');
      } else {
        var hint = (r.data && r.data.hint) || '';
        showLoginError(hint || '登录失败，请检查后端是否已启动');
        if (hint) { $('login-hint').textContent = hint; }
      }
    }).catch(function () {
      setLoginBusy(false);
      showLoginError('连不上后端，请确认 server/server.js 正在运行');
    });
  }

  // ---------------- 电源 ----------------
  var POWER_META = {
    lock: {
      title: '锁定这台电脑？',
      desc: '立即锁定，无法远程撤销。进入锁屏后 Web 端操作会失效，需要到电脑前解锁。',
      ok: '立即锁屏'
    },
    sleep: {
      title: '让电脑睡眠？',
      desc: '60 秒后进入睡眠，期间可以取消。睡眠后网络断开，只能按电源键唤醒。',
      ok: '60 秒后睡眠'
    },
    restart: {
      title: '重启电脑？',
      desc: '60 秒后重新启动，期间可以取消。重启后后端与助手会随登录自动恢复。',
      ok: '60 秒后重启'
    },
    shutdown: {
      title: '关闭电脑？',
      desc: '60 秒后关机，期间可以取消。关机后无法远程开机，需要到电脑前按电源键。',
      ok: '60 秒后关机'
    }
  };
  function askPower(action) {
    var meta = POWER_META[action];
    if (!meta) { return; }
    openSheet('sheet-power', true);
    askConfirm(meta).then(function (ok) {
      if (!ok) { return; }
      doPower(action);
    });
  }
  function doPower(action) {
    requestJSON('/api/power', { method: 'POST', body: { action: action }, timeout: 15000 }).then(function (r) {
      if (r.ok && r.data && r.data.ok) {
        state.pendingPower = r.data.pendingPower || null;
        renderPending();
        toast(action === 'lock' ? '已发送锁屏指令' : '已安排，60 秒内可取消');
      } else {
        toast((r.data && r.data.error) ? ('操作失败：' + r.data.error) : '操作失败');
      }
    }).catch(function () { toast('操作失败，请检查连接'); });
  }
  function cancelPower() {
    requestJSON('/api/power', { method: 'POST', body: { action: 'cancel' }, timeout: 15000 }).then(function (r) {
      if (r.ok) {
        state.pendingPower = null;
        renderPending();
        toast(r.data && r.data.cancelled === true ? '已取消' : '没有可取消的电源操作');
      } else {
        toast('取消失败');
      }
    }).catch(function () { toast('取消失败，请检查连接'); });
  }

  // ---------------- 弹层与确认 ----------------
  function openSheet(id, keepOthers) {
    if (!keepOthers) { closeLayers(false); }
    var sheet = $(id);
    if (sheet) { sheet.hidden = false; }
  }
  function closeLayers(resolveYes) {
    all('.sheet:not([hidden])').forEach(function (sheet) { sheet.hidden = true; });
    var modal = $('modal-confirm');
    if (modal && !modal.hidden) {
      modal.hidden = true;
      if (confirmResolve) {
        var fn = confirmResolve;
        confirmResolve = null;
        fn(!!resolveYes);
      }
    }
  }
  function askConfirm(opts) {
    var modal = $('modal-confirm');
    $('confirm-title').textContent = opts.title;
    $('confirm-desc').textContent = opts.desc;
    $('confirm-ok').textContent = opts.ok || '确认';
    modal.hidden = false;
    $('confirm-ok').focus();
    return new Promise(function (resolve) { confirmResolve = resolve; });
  }
  function toast(msg, ms) {
    var box = $('toast');
    box.textContent = msg;
    box.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { box.hidden = true; }, ms || 2600);
  }

  // ---------------- 画面手势（触控板 / 直点 / 平板触控） ----------------
  // 华为 MouseWheelSynthesizer 把滚轮改写成触摸：source 是触摸屏、压力 1.0、尺寸 1.0。
  // 真实手指的 width/height 通常有几十像素，用这两个特征区分，避免吞掉真实触控板手势。
  function wheelTouchCandidate(e) {
    return e.pointerType === 'touch' && e.pressure >= 0.99 &&
      e.width <= 3 && e.height <= 3;
  }
  function wheelTouchReset() {
    wheelTouch.id = null;
    wheelTouch.totalDy = 0;
    wheelTouch.sent = 0;
  }
  // dy 与页面 palmNativeScroll 的方向一致：正数向上滚、负数向下滚。
  function wheelTouchSend(dy) {
    var steps = Math.trunc(dy);
    if (!steps) { return false; }
    var nx = clamp01(wheelTouch.x / Math.max(1, window.innerWidth));
    var ny = clamp01(wheelTouch.y / Math.max(1, window.innerHeight));
    if (window.palmNativeScroll && window.palmNativeScroll(steps, nx, ny)) { return true; }
    // 非沉浸模式没有原生桥的画面校验，但滚轮仍应滚动页面。
    if (!immersive.on && state.view === 'console' && state.online) {
      queueScroll(steps);
      return true;
    }
    return false;
  }
  function bindPad(node) {
    node.addEventListener('pointerdown', onPadDown);
    node.addEventListener('pointermove', onPadMove);
    node.addEventListener('pointerup', onPadUp);
    node.addEventListener('pointercancel', onPadUp);
  }
  function gestureBlocked(e) {
    if (state.view !== 'console' || !state.online) { return true; }
    if (e.target.closest('.zoom') || e.target.closest('#screen-cover')) { return true; }
    return false;
  }
  function onPadDown(e) {
    if (gestureBlocked(e)) { return; }
    if ((state.mode !== 'touch' || isAppShell()) && wheelTouchCandidate(e)) {
      wheelTouch.id = e.pointerId;
      wheelTouch.x = e.clientX;
      wheelTouch.y = e.clientY;
      wheelTouch.y0 = e.clientY;
      wheelTouch.totalDy = 0;
      wheelTouch.sent = 0;
      try { e.currentTarget.setPointerCapture(e.pointerId); } catch (err) { /* 忽略 */ }
      e.preventDefault();
      return;
    }
    if (state.mode !== 'pad') { return; }
    if (e.pointerType === 'mouse') { return; }
    pad.node = e.currentTarget;
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch (err) { /* 某些浏览器不支持，忽略 */ }
    pad.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pad.pointers.size === 1) {
      pad.mode = 'move';
      pad.startAt = Date.now();
      pad.moved = 0;
      pad.maxPointers = 1;
      pad.scrollPx = 0;
      pad.lastX = e.clientX;
      pad.lastY = e.clientY;
      clearTimeout(pad.longTimer);
      pad.longTimer = setTimeout(onPadHold, LONG_PRESS_MS);
    } else if (pad.pointers.size === 2) {
      clearTimeout(pad.longTimer);
      if (pad.mode === 'drag') {
        sendInput({ kind: 'up', button: 'left' }, true);
        $('pad-surface').classList.remove('dragging');
      }
      pad.mode = 'scroll';
      pad.maxPointers = 2;
      pad.scrollPx = 0;
      pad.lastMidY = midY();
    }
    if (e.currentTarget.id === 'screen') { $('pad-overlay').hidden = false; }
    e.preventDefault();
  }
  function midY() {
    var sum = 0;
    var n = 0;
    pad.pointers.forEach(function (p) { sum += p.y; n += 1; });
    return n ? sum / n : 0;
  }
  function onPadHold() {
    if (pad.mode !== 'move' || pad.pointers.size !== 1 || pad.moved > TAP_SLOP) { return; }
    pad.mode = 'drag';
    sendInput({ kind: 'down', button: 'left' }, true);
    $('pad-surface').classList.add('dragging');
    if (navigator.vibrate) { try { navigator.vibrate(12); } catch (err) { /* 忽略 */ } }
  }
  function onPadMove(e) {
    if (wheelTouch.id === e.pointerId) {
      wheelTouch.x = e.clientX;
      wheelTouch.y = e.clientY;
      wheelTouch.totalDy = e.clientY - wheelTouch.y0;
      var want = Math.trunc(wheelTouch.totalDy / 64);
      if (want !== wheelTouch.sent && wheelTouchSend(want - wheelTouch.sent)) {
        wheelTouch.sent = want;
      }
      e.preventDefault();
      return;
    }
    var p = pad.pointers.get(e.pointerId);
    if (!p || state.mode !== 'pad') { return; }
    p.x = e.clientX;
    p.y = e.clientY;
    if (pad.mode === 'scroll' && pad.pointers.size >= 2) {
      var y = midY();
      var dy = y - pad.lastMidY;
      pad.lastMidY = y;
      pad.scrollPx += dy;
      // 滚动手势也要计入位移，否则双指滑动结束会被误判成双指轻点（右键）
      pad.moved += Math.abs(dy);
      while (pad.scrollPx >= SCROLL_STEP) {
        queueScroll(-1);
        pad.scrollPx -= SCROLL_STEP;
      }
      while (pad.scrollPx <= -SCROLL_STEP) {
        queueScroll(1);
        pad.scrollPx += SCROLL_STEP;
      }
      return;
    }
    var dx = e.clientX - pad.lastX;
    var dy2 = e.clientY - pad.lastY;
    pad.lastX = e.clientX;
    pad.lastY = e.clientY;
    if (!dx && !dy2) { return; }
    pad.moved += Math.sqrt(dx * dx + dy2 * dy2);
    if (pad.mode === 'move' && pad.moved > TAP_SLOP) { clearTimeout(pad.longTimer); }
    moveBy(dx, dy2);
    e.preventDefault();
  }
  function onPadUp(e) {
    if (wheelTouch.id === e.pointerId) {
      if (e.type !== 'pointercancel') {
        wheelTouch.totalDy = e.clientY - wheelTouch.y0;
        var want = Math.trunc(wheelTouch.totalDy / 64);
        // 合成步长通常正好 64 CSS px；有的机型会略短，抬手时补一格避免完全没反应。
        if (!want && Math.abs(wheelTouch.totalDy) >= 12) {
          want = wheelTouch.totalDy > 0 ? 1 : -1;
        }
        if (want !== wheelTouch.sent) { wheelTouchSend(want - wheelTouch.sent); }
      }
      wheelTouchReset();
      e.preventDefault();
      return;
    }
    if (!pad.pointers.has(e.pointerId)) { return; }
    pad.pointers.delete(e.pointerId);
    clearTimeout(pad.longTimer);
    if (pad.pointers.size > 0) {
      if (pad.mode === 'scroll' && pad.pointers.size === 1) {
        pad.mode = 'move';
        var only = null;
        pad.pointers.forEach(function (p) { only = p; });
        if (only) { pad.lastX = only.x; pad.lastY = only.y; }
      }
      return;
    }
    $('pad-overlay').hidden = true;
    if (pad.mode === 'drag') {
      sendInput({ kind: 'up', button: 'left' }, true);
      $('pad-surface').classList.remove('dragging');
      pad.mode = 'idle';
      return;
    }
    var quick = (Date.now() - pad.startAt) < 320 && pad.moved < TAP_SLOP;
    if (quick) {
      if (pad.maxPointers >= 2) {
        clickAt(state.cursor.x, state.cursor.y, 'right', false);
      } else {
        var dbl = (Date.now() - pad.lastTapAt) < DOUBLE_TAP_MS;
        pad.lastTapAt = Date.now();
        clickAt(state.cursor.x, state.cursor.y, 'left', dbl);
      }
    }
    pad.mode = 'idle';
  }

  function normPoint(e, insideOnly) {
    var canvas = $('screen-canvas');
    var rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) { return insideOnly ? null : { x: 0.5, y: 0.5 }; }
    var x = (e.clientX - rect.left) / rect.width;
    var y = (e.clientY - rect.top) / rect.height;
    if (insideOnly && (x < 0 || x > 1 || y < 0 || y > 1)) { return null; }
    return { x: clamp01(x), y: clamp01(y) };
  }
  function sendTouch(id, phase, point) {
    sendInput({ kind: 'touch', id: id, phase: phase, x: round4(point.x), y: round4(point.y) }, phase !== 'move');
  }
  function onTouchDown(e) {
    if (state.mode !== 'touch' || state.host.touchInput !== true || !state.hasFrame || e.pointerType !== 'touch' ||
        gestureBlocked(e) || (isAppShell() && wheelTouchCandidate(e)) ||
        touchContacts.has(e.pointerId) || touchContacts.size >= MAX_TOUCH_CONTACTS) { return; }
    var point = normPoint(e, true);
    if (!point) { return; }
    var used = new Set(Array.from(touchContacts.values(), function (contact) { return contact.id; }));
    var id = 1;
    while (used.has(id)) { id += 1; }
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch (err) { /* 继续接收画面内的触点 */ }
    touchContacts.set(e.pointerId, { id: id, point: point });
    sendTouch(id, 'down', point);
    e.preventDefault();
  }
  function onTouchMove(e) {
    var contact = touchContacts.get(e.pointerId);
    if (!contact) { return; }
    contact.point = normPoint(e);
    sendTouch(contact.id, 'move', contact.point);
    e.preventDefault();
  }
  function onTouchEnd(e) {
    var contact = touchContacts.get(e.pointerId);
    if (!contact) { return; }
    touchContacts.delete(e.pointerId);
    sendTouch(contact.id, e.type === 'pointerup' ? 'up' : 'cancel', contact.point);
    e.preventDefault();
  }
  function onDirectDown(e) {
    // 华为合成的滚轮触摸也会走到直点模式，必须先让 onPadDown 认领，否则会多出一次点击。
    if (wheelTouchCandidate(e)) { return; }
    if (state.mode !== 'direct' || direct.pointerId !== null || gestureBlocked(e)) { return; }
    if (e.pointerType === 'mouse') { return; }
    direct.pointerId = e.pointerId;
    direct.point = normPoint(e);
    direct.dragging = false;
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch (err) { /* 忽略 */ }
    clearTimeout(direct.timer);
    direct.timer = setTimeout(function () {
      if (direct.pointerId !== e.pointerId) { return; }
      direct.dragging = true;
      moveTo(direct.point.x, direct.point.y);
      sendInput({ kind: 'down', button: 'left' }, true);
      if (navigator.vibrate) { try { navigator.vibrate(12); } catch (err) { /* 忽略 */ } }
    }, DIRECT_HOLD_MS);
    e.preventDefault();
  }
  function onDirectMove(e) {
    if (wheelTouch.id === e.pointerId) { return; }
    if (direct.pointerId !== e.pointerId) { return; }
    direct.point = normPoint(e);
    if (direct.dragging) { moveTo(direct.point.x, direct.point.y); }
    e.preventDefault();
  }
  function onDirectUp(e) {
    if (wheelTouch.id === e.pointerId) { return; }
    if (direct.pointerId !== e.pointerId) { return; }
    clearTimeout(direct.timer);
    var p = direct.point;
    var wasDragging = direct.dragging;
    direct.pointerId = null;
    direct.dragging = false;
    if (wasDragging) {
      moveTo(p.x, p.y);
      sendInput({ kind: 'up', button: 'left' }, true);
      return;
    }
    if (e.type === 'pointercancel') { return; }
    var dbl = (Date.now() - direct.lastTapAt) < DOUBLE_TAP_MS;
    direct.lastTapAt = Date.now();
    state.cursor.x = p.x;
    state.cursor.y = p.y;
    var evt = { kind: 'move', x: round4(p.x), y: round4(p.y) };
    var clickEvt = { kind: 'click', x: round4(p.x), y: round4(p.y), button: 'left' };
    if (dbl) { clickEvt.double = true; }
    sendInput(evt, false);
    sendInput(clickEvt, true);
  }

  // ---------------- 外接鼠标 / 键盘 ----------------
  // 触控板是相对位移，外接鼠标是绝对定位，两者必须分开处理，否则鼠标会被当成拖拽。
  var mouse = { down: false, button: 'left', pending: false, lastPx: 0, lastPy: 0, movedPx: 0, downAt: 0, lastTapAt: 0 };
  // hoverSeen 用来判定这台设备到底会不会派发「不按键的鼠标移动」（安卓多数平板不会）。
  var hwKeys = { seen: false, mouseSeen: false, hoverSeen: false, hoverHinted: false, pressed: {} };
  // 壳 App 原生悬停桥的状态：页面侧限频、诊断计数、最后一次让原生隐藏/恢复箭头的值
  var hoverBridge = { count: 0, lastAt: 0, cursorHidden: false };
  // 原生 ACTION_SCROLL 与 DOM wheel 可能同时到达，用时间戳去重，避免一格滚两次。
  var lastDomWheelAt = 0;
  var lastNativeScrollAt = 0;
  var nativeScroll = { count: 0, last: null };

  function overScreen(e) {
    var screen = $('screen');
    return !!(screen && e.target && screen.contains(e.target));
  }
  function mouseBlocked(e) {
    if (state.view !== 'console' || !state.online) { return true; }
    if (e.target.closest('.zoom') || e.target.closest('#screen-cover')) { return true; }
    return !overScreen(e);
  }
  // 鼠标坐标按画面显示区域换算，缩放后 getBoundingClientRect 已经包含缩放，直接可用。
  function onMouseMove(e) {
    if (e.pointerType !== 'mouse') { return; }
    if (mouse.down) {
      if (e.buttons === 0) { onMouseUp(e); return; }
      mouse.movedPx += Math.abs(e.clientX - mouse.lastPx) + Math.abs(e.clientY - mouse.lastPy);
      mouse.lastPx = e.clientX;
      mouse.lastPy = e.clientY;
      // 按住能收到 move、松开却从没收到过悬停 move，说明系统不派发悬停事件，提示一次。
      if (!hwKeys.hoverSeen && !hwKeys.hoverHinted) {
        hwKeys.hoverHinted = true;
        toast('这台平板不派发鼠标悬停：按住拖动即移动光标，轻点是单击', 4500);
      }
      var cur = normPoint(e);
      moveTo(cur.x, cur.y);
      return;
    }
    if (mouseBlocked(e)) { return; }
    hwKeys.hoverSeen = true;
    var p = normPoint(e);
    if (!hwKeys.mouseSeen) {
      hwKeys.mouseSeen = true;
      toast('外接鼠标已连接：画面内直接点击', 3200);
    }
    moveTo(p.x, p.y);
  }
  function onMouseDown(e) {
    if (e.pointerType !== 'mouse' || state.view !== 'console' || !state.online) { return; }
    if (e.button === 2) { return; }              // 右键交给 contextmenu 处理
    if (mouseBlocked(e)) { return; }
    hwKeys.mouseSeen = true;
    var p = normPoint(e);
    e.preventDefault();
    if (e.button === 1) { clickAt(p.x, p.y, 'middle', false); return; }
    if (e.button !== 0) { return; }
    mouse.down = true;
    mouse.button = 'left';
    mouse.downAt = Date.now();
    mouse.movedPx = 0;
    mouse.lastPx = e.clientX;
    mouse.lastPy = e.clientY;
    // 收不到悬停移动的设备（安卓平板把蓝牙鼠标当触摸映射）没法「动一下就跟随」，
    // 按住拖动是唯一的定位手段。这时先不按电脑左键，抬手位移很小才算一次点击，
    // 否则每次找位置都会变成拖拽/框选。
    mouse.pending = !hwKeys.hoverSeen;
    moveTo(p.x, p.y);
    if (!mouse.pending) { sendInput({ kind: 'down', button: 'left' }, true); }
    return;
  }
  function onMouseUp(e) {
    if (!mouse.down) { return; }
    if (e.pointerType && e.pointerType !== 'mouse') { return; }
    mouse.down = false;
    if (!mouse.pending) { sendInput({ kind: 'up', button: 'left' }, true); return; }
    mouse.pending = false;
    if (e.type === 'pointercancel') { return; }
    var quick = (Date.now() - mouse.downAt) < 900 && mouse.movedPx < TAP_SLOP;
    if (!quick) { return; }
    var p = normPoint(e);
    var dbl = (Date.now() - mouse.lastTapAt) < DOUBLE_TAP_MS;
    mouse.lastTapAt = Date.now();
    moveTo(p.x, p.y);
    clickAt(p.x, p.y, 'left', dbl);
  }
  function onContextMenu(e) {
    if (state.view !== 'console' || !state.online || mouseBlocked(e)) { return; }
    var p = normPoint(e);
    e.preventDefault();
    clickAt(p.x, p.y, 'right', false);
  }
  function onWheel(e) {
    if (state.view !== 'console' || !state.online || mouseBlocked(e)) { return; }
    e.preventDefault();
    var now = Date.now();
    lastDomWheelAt = now;
    // 原生桥已经在 120ms 前转发过这一格，别再发一次。
    if (now - lastNativeScrollAt < 250) { return; }
    if (!e.deltaY) { return; }
    // Android 的高 DPI 屏会把滚轮 delta 按 devicePixelRatio 放大（实测 2.5 倍）；
    // 仍按 100 算一格的话，物理滚一格会被发成 3 格，这里先折回设备像素。
    var unit = 100 * Math.max(1, window.devicePixelRatio || 1);
    var steps = Math.max(1, Math.min(6, Math.round(Math.abs(e.deltaY) / unit)));
    queueScroll(e.deltaY > 0 ? -steps : steps);
  }

  // ---------------- 壳 App 全屏鼠标融合 ----------------
  // 平板把蓝牙鼠标的悬停拦在 WebView 外面（DOM 里永远收不到不按键的 pointermove），
  // 壳 App 在 Activity 层接住 ACTION_HOVER_MOVE，归一化后调 window.palmHover。
  function setCursorHidden(hidden) {
    hidden = !!hidden;
    if (hoverBridge.cursorHidden === hidden) { return; }
    hoverBridge.cursorHidden = hidden;
    try {
      if (window.PalmNative && window.PalmNative.setCursorHidden) {
        window.PalmNative.setCursorHidden(hidden);
      }
    } catch (e) { /* 旧壳或普通浏览器没有这个接口 */ }
  }
  function setNativeHover(on) {
    on = !!on;
    try {
      if (window.PalmNative && window.PalmNative.setHoverMode) {
        window.PalmNative.setHoverMode(on);
      }
    } catch (e) { /* 同上 */ }
    if (!on) {
      document.body.classList.remove('is-fused');
      setCursorHidden(false);
    }
  }
  function visibleCanvasRectAt(x, y) {
    var canvas = $('screen-canvas');
    if (!canvas || !canvas.parentElement) { return null; }
    var rect = canvas.getBoundingClientRect();
    var viewport = canvas.parentElement.getBoundingClientRect();
    if (!rect.width || !rect.height || x < Math.max(rect.left, viewport.left) ||
        x >= Math.min(rect.right, viewport.right) || y < Math.max(rect.top, viewport.top) ||
        y >= Math.min(rect.bottom, viewport.bottom)) { return null; }
    return rect;
  }
  window.palmHover = function (nx, ny) {
    var inside = false;
    if (state.view === 'console' && state.online && immersive.on && !document.hidden &&
        typeof nx === 'number' && typeof ny === 'number' && nx >= 0 && ny >= 0) {
      var cx = nx * window.innerWidth;
      var cy = ny * window.innerHeight;
      var rect = visibleCanvasRectAt(cx, cy);
      var covered = document.querySelector('.sheet:not([hidden]), .modal:not([hidden]), #screen-cover:not([hidden])');
      if (rect && !covered) {
        var now = Date.now();
        if (now - hoverBridge.lastAt >= 33) {
          hoverBridge.lastAt = now;
          hoverBridge.count++;
          moveTo((cx - rect.left) / rect.width, (cy - rect.top) / rect.height);
        }
        inside = true;
      }
    }
    if (inside) {
      hwKeys.hoverSeen = true;
      if (!hwKeys.mouseSeen) {
        hwKeys.mouseSeen = true;
        toast('外接鼠标已连接：移动即控制电脑光标', 3200);
      }
      document.body.classList.add('is-fused');
      setCursorHidden(true);
    } else {
      document.body.classList.remove('is-fused');
      setCursorHidden(false);
    }
    return inside;
  };
  // 壳 App 在 Activity 层接 ACTION_SCROLL；WebView 有时不把它派发成 DOM wheel，
  // 所以原生桥兜底转发。页面已经收到 wheel 时靠上面的时间戳去重。
  window.palmNativeScroll = function (dy, nx, ny) {
    if (state.view !== 'console' || !state.online || !immersive.on || document.hidden) { return false; }
    if (typeof dy !== 'number' || !isFinite(dy) || !dy ||
        typeof nx !== 'number' || typeof ny !== 'number' || nx < 0 || ny < 0) { return false; }
    var covered = document.querySelector('.sheet:not([hidden]), .modal:not([hidden]), #screen-cover:not([hidden])');
    var cx = nx * window.innerWidth;
    var cy = ny * window.innerHeight;
    if (covered || !visibleCanvasRectAt(cx, cy)) { return false; }
    if (Date.now() - lastDomWheelAt < 250) { return false; }
    var steps = Math.max(1, Math.min(6, Math.round(Math.abs(dy))));
    var signed = dy > 0 ? steps : -steps;
    lastNativeScrollAt = Date.now();
    nativeScroll.count += 1;
    nativeScroll.last = { steps: signed, dy: dy, at: lastNativeScrollAt };
    queueScroll(signed);
    return true;
  };
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) {
      setNativeHover(false);
    } else if (immersive.on) {
      setNativeHover(true);
    }
  });

  function isEditable(el) {
    if (!el || !el.tagName) { return false; }
    var tag = el.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') { return true; }
    return !!el.isContentEditable;
  }
  function focusRemoteScreen() {
    $('screen').focus({ preventScroll: true });
  }
  function returnPointerFocus(e) {
    if (!e.detail || state.view !== 'console') { return; }
    var control = e.target.closest('button, a, [role="button"]');
    if (control === document.activeElement && control && !control.closest('.sheet, .modal')) {
      focusRemoteScreen();
    }
  }
  // 页面自己的输入框、按钮和弹层要保留键盘焦点，只有画面区才把按键转给电脑。
  function uiOwnsKey(e, vk) {
    if (isEditable(e.target)) { return true; }
    if ((vk === 13 || vk === 32) && e.target.closest &&
        e.target.closest('button, a, [role="button"]')) { return true; }
    if (document.querySelector('.sheet:not([hidden]), .modal:not([hidden])')) { return true; }
    return false;
  }
  // 个别输入法/ROM 的 keydown 会给出 keyCode 0，只留 e.code，这里补一张兜底表。
  var CODE_VK = {};
  (function () {
    var i;
    for (i = 0; i < 26; i += 1) { CODE_VK['Key' + String.fromCharCode(65 + i)] = 65 + i; }
    for (i = 0; i < 10; i += 1) { CODE_VK['Digit' + i] = 48 + i; CODE_VK['Numpad' + i] = 96 + i; }
    for (i = 0; i < 12; i += 1) { CODE_VK['F' + (i + 1)] = 112 + i; }
    var named = {
      Escape: 27, Enter: 13, NumpadEnter: 13, Tab: 9, Backspace: 8, Delete: 46, Space: 32,
      ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Home: 36, End: 35,
      PageUp: 33, PageDown: 34, Insert: 45, Minus: 189, Equal: 187, BracketLeft: 219,
      BracketRight: 221, Backslash: 220, Semicolon: 186, Quote: 222, Comma: 188, Period: 190,
      Slash: 191, Backquote: 192, CapsLock: 20, ShiftLeft: 16, ShiftRight: 16, ControlLeft: 17,
      ControlRight: 17, AltLeft: 18, AltRight: 18, MetaLeft: 91, MetaRight: 92,
      NumpadMultiply: 106, NumpadAdd: 107, NumpadSubtract: 109, NumpadDecimal: 110, NumpadDivide: 111
    };
    Object.keys(named).forEach(function (k) { CODE_VK[k] = named[k]; });
  })();
  function keyVk(e) {
    if (e.code === 'Enter' || e.code === 'NumpadEnter' || e.key === 'Enter' || e.key === 'Return') { return 13; }
    if (e.code === 'Space' || e.key === ' ' || e.key === 'Spacebar' || e.key === 'Space') { return 32; }
    var vk = e.keyCode || 0;
    if (vk === 229) { return 0; }
    if (vk >= 1 && vk <= 254) { return vk; }
    if (e.code && CODE_VK[e.code]) { return CODE_VK[e.code]; }
    if (e.key && e.key.length === 1) {
      var c = e.key.toUpperCase().charCodeAt(0);
      if ((c >= 65 && c <= 90) || (c >= 48 && c <= 57)) { return c; }
    }
    return 0;
  }
  function onHwKeyDown(e) {
    if (state.view !== 'console' || !state.online) { return; }
    if (e.isComposing) { return; }
    var vk = keyVk(e);
    if (!vk || uiOwnsKey(e, vk)) { return; }
    if (immersive.on && e.key === 'Escape') {
      e.preventDefault();
      exitImmersive();
      return;
    }
    e.preventDefault();
    if (!hwKeys.seen) {
      hwKeys.seen = true;
      toast('外接键盘已连接：可直接打字', 3200);
    }
    if (e.repeat) { return; }
    hwKeys.pressed[vk] = true;
    sendInput({ kind: 'keydown', vk: vk }, true);
  }
  function onHwKeyUp(e) {
    var vk = keyVk(e);
    if (!vk || !hwKeys.pressed[vk]) { return; }
    delete hwKeys.pressed[vk];
    e.preventDefault();
    sendInput({ kind: 'keyup', vk: vk }, true);
  }
  function physicalKeyboardConnected() {
    var bridge = window.PalmNative;
    return bridge && typeof bridge.hasPhysicalKeyboard === 'function' ? bridge.hasPhysicalKeyboard() : hwKeys.seen;
  }
  window.palmPhysicalKeyboardChanged = function (connected) {
    if (connected && state.view === 'console' && !$('inputbar').hidden) {
      closeInputBar();
      focusRemoteScreen();
    }
  };
  function resetInput(notifyHost) {
    inputEpoch += 1;
    var hadInput = heldInputs.size > 0 || flushing || outbox.length > 0;
    var released = Array.from(heldInputs);
    heldInputs.clear();
    hwKeys.pressed = {};
    mouse.down = false;
    mouse.pending = false;
    clearTimeout(direct.timer);
    direct.pointerId = null;
    direct.dragging = false;
    touchContacts.clear();
    clearTimeout(pad.longTimer);
    pad.pointers.clear();
    pad.mode = 'idle';
    $('pad-surface').classList.remove('dragging');
    $('pad-overlay').hidden = true;
    wheelTouchReset();
    clearTimeout(scrollPend.timer);
    scrollPend.timer = 0;
    scrollPend.dy = 0;
    outbox.length = 0;
    if (!notifyHost || !hadInput) { return; }
    if (state.host.inputLease === true) {
      sendInput({ kind: 'release' }, true);
      return;
    }
    // 首次升级前页面可能已刷新，仍要用旧后端支持的抬起消息。
    released.forEach(function (item) {
      var parts = item.split(':');
      if (parts[0] === 'touch') { return; }
      var event = parts[0] === 'key' ? { kind: 'keyup', vk: Number(parts[1]) } : { kind: 'up', button: parts[1] };
      sendInput(event, false);
    });
    flushInput();
  }
  function bindExternal() {
    document.addEventListener('pointermove', onMouseMove, true);
    document.addEventListener('pointerdown', onMouseDown, true);
    document.addEventListener('pointerup', onMouseUp, true);
    document.addEventListener('pointercancel', onMouseUp, true);
    document.addEventListener('contextmenu', onContextMenu, true);
    document.addEventListener('wheel', onWheel, { passive: false, capture: true });
    document.addEventListener('keydown', onHwKeyDown, true);
    document.addEventListener('keyup', onHwKeyUp, true);
    window.addEventListener('blur', function () { resetInput(true); });
    window.addEventListener('pagehide', function () { resetInput(true); });
    setInterval(function () {
      if (state.host.inputLease === true && heldInputs.size && !document.hidden) {
        sendInput({ kind: 'heartbeat' }, true);
      }
    }, 1000);
  }

  // ---------------- 键盘与文本 ----------------
  function sendKey(vk) {
    if (mods.length) {
      sendInput({ kind: 'combo', keys: mods.concat([vk]) }, true);
      clearMods();
    } else {
      sendInput({ kind: 'key', vk: vk }, true);
    }
  }
  function sendCombo(keys) {
    sendInput({ kind: 'combo', keys: keys }, true);
    clearMods();
  }
  function sendText(text) {
    if (!text) { return; }
    sendInput({ kind: 'text', text: text }, true);
  }
  function clearMods() {
    mods = [];
    all('#chips [data-mod]').forEach(function (btn) {
      btn.classList.remove('on');
      btn.setAttribute('aria-pressed', 'false');
    });
  }
  function toggleMod(vk) {
    var idx = mods.indexOf(vk);
    if (idx >= 0) { mods.splice(idx, 1); } else { mods.push(vk); }
    all('#chips [data-mod]').forEach(function (btn) {
      var on = mods.indexOf(Number(btn.dataset.mod)) >= 0;
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }
  function openInputBar() {
    if (physicalKeyboardConnected()) {
      closeInputBar();
      focusRemoteScreen();
      toast('外接键盘已连接，可直接输入', 2400);
      return;
    }
    $('inputbar').hidden = false;
    var box = $('ime-input');
    box.focus();
    try { box.setSelectionRange(box.value.length, box.value.length); } catch (e) { /* 忽略 */ }
  }
  function closeInputBar() {
    $('inputbar').hidden = true;
    $('ime-input').blur();
  }
  function emitTextDelta() {
    var box = $('ime-input');
    var value = box.value;
    var prev = ime.prev;
    if (value === prev) { return; }
    var prefix = 0;
    var max = Math.min(prev.length, value.length);
    while (prefix < max && prev.charAt(prefix) === value.charAt(prefix)) { prefix += 1; }
    var suffix = 0;
    while (suffix < max - prefix &&
      prev.charAt(prev.length - 1 - suffix) === value.charAt(value.length - 1 - suffix)) {
      suffix += 1;
    }
    var inserted = value.slice(prefix, value.length - suffix);
    var removed = prev.length - prefix - suffix;
    if (removed > 0) {
      for (var i = 0; i < removed; i += 1) { sendInput({ kind: 'key', vk: 8 }, true); }
    }
    if (inserted) { sendText(inserted); }
    ime.prev = value;
    // 本地只做“已发送”的记录，不主动清空，避免和输入法光标位置打架
    if (value.length > 400) {
      box.value = '';
      ime.prev = '';
    }
  }

  // ---------------- 模式 / 画质 / 缩放 ----------------
  function setMode(mode) {
    if (mode === 'touch' && state.host.touchInput !== true) { return; }
    state.preferredMode = mode;
    store('mode', state.preferredMode);
    updateModeUI();
  }
  function updateModeUI() {
    var canTouch = state.host.touchInput === true;
    var mode = state.preferredMode === 'touch' && !canTouch ? 'pad' : state.preferredMode;
    if (mode !== state.mode) {
      resetInput(true);
      state.mode = mode;
    }
    all('[data-mode]').forEach(function (btn) {
      var on = btn.dataset.mode === state.mode;
      if (btn.dataset.mode === 'touch') { btn.disabled = !canTouch; }
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    var padMode = mode === 'pad';
    var title = padMode ? '在此滑动，移动电脑鼠标' : MODE_LABELS[mode] + '已开启';
    var instructions = {
      pad: '轻点 左键 · 双指轻点 右键 · 双指滑动 滚动 · 长按 拖拽',
      direct: '在电脑画面上点按 · 按住 1 秒拖拽',
      touch: '在电脑画面上滑动 · 在支持的应用内双指缩放'
    };
    $('mode-hint').textContent = canTouch
      ? '选择平板触控后，可直接在电脑画面上滑动，在支持触控的应用里双指缩放。'
      : '平板触控需要支持此功能的 Windows 助手。';
    $('pad-title-text').textContent = padMode ? '触控板区域' : MODE_LABELS[mode];
    $('pad-surface').classList.toggle('disabled', !padMode || !state.online);
    $('pad-surface').querySelector('.h1').textContent = title;
    $('pad-surface').querySelector('.h2').textContent = state.online ? instructions[mode] : '离线不可操作';
    $('pad-h1').textContent = title;
    $('pad-h2').textContent = instructions[mode];
    $('pad-overlay').hidden = !padMode || !state.online || !isLandscape();
    var rail = $('rail-mode');
    var modeLabel = MODE_LABELS[mode];
    var modeActionLabel = '切换操作模式，当前：' + modeLabel;
    rail.setAttribute('aria-label', modeActionLabel);
    var fullscreenMode = $('fs-mode');
    fullscreenMode.textContent = modeLabel;
    fullscreenMode.setAttribute('aria-label', modeActionLabel);
    var dots = rail.querySelectorAll('.k i');
    for (var i = 0; i < dots.length; i += 1) {
      dots[i].classList.toggle('on', i === MODES.indexOf(mode));
    }
    var label = rail.childNodes;
    for (var j = 0; j < label.length; j += 1) {
      if (label[j].nodeType === 3 && label[j].textContent.trim()) {
        label[j].textContent = ' ' + modeLabel + ' ';
      }
    }
  }
  function isLandscape() {
    return window.matchMedia('(orientation: landscape) and (min-width: 600px)').matches;
  }
  function setQuality(q) {
    if (!QUALITY[q]) { q = 'auto'; }
    if (state.quality === q) { updateQualityUI(); return; }
    state.quality = q;
    store('quality', q);
    state.lastFrame = null;
    state.frameMs = 0;
    state.frameTransfer = null;
    state.averageTransfer = null;
    state.paintTimes.length = 0;
    state.payloadMbps = null;
    state.frameFailures = 0;
    state.lastAdaptAt = 0;
    state.autoQuality = QUALITY.auto.q;
    state.autoFps = null;
    state.slowStreak = 0;
    state.fastStreak = 0;
    state.coolUntil = 0;
    // 换档后旧帧率与旧间隔不再代表新档位，重新热身
    state.observedFps = 0;
    state.lastPaintAt = 0;
    state.lastFpsAt = 0;
    state.framesSeen = 0;
    if (q === 'auto') {
      // 切回自动档也从桌面原生宽度（≤1920）起步，跑不动再往下收
      var nativeW = Number(state.screen.nativeW) || Number(state.screen.pixelW) || 1920;
      state.autoCap = Math.max(960, Math.min(nativeW, 1920));
      state.autoInited = true;
    }
    updateQualityUI();
    stopStreaming();
    state.hasFrame = false;
    $('screen-skeleton').hidden = false;
    startStreaming();
    updateFootFrame();
  }
  function updateQualityUI() {
    all('[data-quality]').forEach(function (btn) {
      var on = btn.dataset.quality === state.quality;
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    updateFrameChip();
  }
  function setZoom(index) {
    state.zoomIndex = Math.max(0, Math.min(ZOOMS.length - 1, index));
    var z = ZOOMS[state.zoomIndex];
    $('screen-canvas').style.setProperty('--zoom', String(z));
    $('zoom-label').textContent = Math.round(z * 100) + '%';
  }
  function updateZoomUI() { setZoom(state.zoomIndex); }

  // ---------------- 更多面板 ----------------
  function updateMorePanel() {
    var sys = state.system || {};
    $('more-origin').textContent = location.host;
    $('more-latency').textContent = state.host.latencyMs == null ? '—' : state.host.latencyMs + ' ms';
    var scr = state.screen || {};
    var deskW = scr.pixelW || scr.w;
    var deskH = scr.pixelH || scr.h;
    $('more-frame').textContent = deskW + '×' + deskH + ' · ' + fpsText();
    var last = state.lastFrame;
    $('more-capture').textContent = last ? (last.w + '×' + last.h + ' · q' + last.q) : '—';
    var battery = sys.batteryPercent;
    $('more-battery').textContent = battery == null ? '—' : (battery + '%' + (sys.charging ? ' 充电中' : ''));
    $('more-viewers').textContent = state.viewers === 1 ? '1 个设备' : state.viewers + ' 个设备';
    $('more-focus').textContent = sys.foregroundTitle || '—';
    $('more-uptime').textContent = fmtDuration((Date.now() - state.connectedAt) / 1000);
    loadApkInfo();
    loadStableAddress();
  }

  // 安装包信息只在打开面板时取一次，避免每次开面板都打一次请求。
  var apkInfoLoaded = false;
  function loadApkInfo() {
    if (apkInfoLoaded) return;
    apkInfoLoaded = true;
    requestJSON('/update.json', { timeout: 6000 }).then(function (r) {
      var el = $('more-apk-info');
      if (!r.ok || !r.data || !r.data.ok) { el.textContent = '服务端没有安装包'; return; }
      var kb = Math.round(r.data.size / 1024);
      var when = r.data.builtAt ? new Date(r.data.builtAt).toLocaleString() : '';
      el.textContent = kb + ' KB · ' + when;
    }).catch(function () {
      // 拉不到就别锁死，下次打开面板再试。
      apkInfoLoaded = false;
      $('more-apk-info').textContent = '读取失败';
    });
  }

  // 永久地址只在打开面板时取一次；顺带通过原生桥写进平板 App，
  // 这样即使局域网 IP 变了、自动发现也没广播过去，App 还有这个名字可以回退。
  var stableLoaded = false;
  function loadStableAddress() {
    if (stableLoaded) { return; }
    stableLoaded = true;
    requestJSON('/api/endpoints', { timeout: 6000 }).then(function (r) {
      if (!r.ok || !r.data || !r.data.ok) { stableLoaded = false; $('more-stable').textContent = '读取失败'; return; }
      var stable = r.data.stable || '';
      if (!stable) {
        $('more-stable').textContent = '未配置';
        $('more-stable-hint').textContent = '这台电脑没检测到 Tailscale。装上并登录 Tailscale 后，这里会自动出现一个永不变化的域名。';
        return;
      }
      $('more-stable').textContent = r.data.dnsName || stable;
      var list = r.data.stableList || [];
      if (list.length > 1) {
        $('more-stable-hint').textContent = '首选 ' + list[0] + '，连不上自动换 ' + list[1] + '。平板已记住它，换网段不用再改地址。';
      }
      if (window.PalmNative && typeof window.PalmNative.rememberStable === 'function') {
        try { window.PalmNative.rememberStable(stable); } catch (e) { /* 用浏览器打开时没有原生桥 */ }
      }
    }).catch(function () {
      stableLoaded = false;
      $('more-stable').textContent = '读取失败';
    });
  }

  // ---------------- 局域网提示 ----------------
  function maybeShowLanTip() {
    if (load('lanTip') === 'off') { return; }
    if (location.protocol === 'https:' || isPrivateHost(location.hostname)) { return; }
    requestJSON('/api/endpoints', { timeout: 6000 }).then(function (r) {
      if (!r.ok || !r.data || !r.data.lan || !r.data.lan.length) { return; }
      var first = r.data.lan[0];
      if (!first || !first.url) { return; }
      $('lan-tip').dataset.url = first.url;
      $('lan-tip').hidden = false;
    }).catch(function () { /* 拿不到就算了，不影响主流程 */ });
  }
  function switchToLan() {
    var url = $('lan-tip').dataset.url;
    if (!url) { return; }
    try {
      var next = new URL(url);
      next.pathname = location.pathname;
      next.search = location.search;
      location.href = next.toString();
    } catch (e) {
      location.href = url;
    }
  }

  // ---------------- 守护轮询 ----------------
  function startWatchdog() {
    if (watchdog) { return; }
    function probeLatency() {
      var start = performance.now();
      requestJSON('/healthz', { timeout: 3000 }).then(function (response) {
        if (state.view === 'console') { state.networkRttMs = response.ok ? performance.now() - start : null; }
      }, function () { state.networkRttMs = null; });
    }
    probeLatency();
    watchdog = setInterval(function () {
      if (state.view !== 'console' || document.hidden) { return; }
      probeLatency();
      if (state.lastEventAt && Date.now() - state.lastEventAt < 8000) { return; }
      requestJSON('/api/state', { timeout: 6000 }).then(function (r) {
        if (r.status === 401) { handleAuthLoss(); return; }
        if (r.ok && r.data) {
          applyState(r.data);
          if (!state.streaming) { startStreaming(); }
          if (!eventSource) { startEvents(); }
        }
      }).catch(function () { /* 下一轮再试 */ });
    }, 5000);
  }

  // ---------------- 事件绑定 ----------------
  function bindLogin() {
    $('login-form').addEventListener('submit', function (e) {
      e.preventDefault();
      doLogin();
    });
    $('login-password').addEventListener('input', clearLoginError);
    $('login-eye').addEventListener('click', function () {
      var box = $('login-password');
      var show = box.type === 'password';
      box.type = show ? 'text' : 'password';
      $('login-eye').classList.toggle('on', show);
      $('login-eye').setAttribute('aria-pressed', show ? 'true' : 'false');
      box.focus();
    });
  }
  function bindConsole() {
    var fsExit = $('fs-exit');
    if (fsExit) { fsExit.addEventListener('click', function () { exitImmersive(); }); }
    var connections = $('more-connections');
    if (connections && window.PalmNative && typeof window.PalmNative.showConnections === 'function') {
      connections.hidden = false;
    }
    document.addEventListener('click', function (e) {
      returnPointerFocus(e);
      var act = e.target.closest('[data-act]');
      if (act) { handleAct(act.dataset.act); }
      var close = e.target.closest('[data-close]');
      if (close) { closeLayers(false); }
      var keyBtn = e.target.closest('[data-key]');
      if (keyBtn) { sendKey(Number(keyBtn.dataset.key)); }
      var modBtn = e.target.closest('[data-mod]');
      if (modBtn) { toggleMod(Number(modBtn.dataset.mod)); }
      var comboBtn = e.target.closest('[data-combo]');
      if (comboBtn) {
        sendCombo(comboBtn.dataset.combo.split(',').map(function (v) { return Number(v); }));
        closeLayers(false);
      }
      var modeBtn = e.target.closest('[data-mode]');
      if (modeBtn) { setMode(modeBtn.dataset.mode); }
      var qBtn = e.target.closest('[data-quality]');
      if (qBtn) { setQuality(qBtn.dataset.quality); }
      var pBtn = e.target.closest('[data-power]');
      if (pBtn) { askPower(pBtn.dataset.power); }
      var zBtn = e.target.closest('#zoom-in, #zoom-out');
      if (zBtn) { setZoom(state.zoomIndex + (zBtn.id === 'zoom-in' ? 1 : -1)); }
    });
    $('cover-retry').addEventListener('click', function () {
      requestJSON('/api/state', { timeout: 6000 }).then(function (r) {
        if (r.status === 401) { handleAuthLoss(); return; }
        if (r.ok && r.data) { applyState(r.data); }
        if (!eventSource) { startEvents(); }
        if (!state.streaming) { startStreaming(); }
        toast('已刷新');
      }).catch(function () { toast('仍然连不上后端'); });
    });
    $('pending-cancel').addEventListener('click', cancelPower);
    $('confirm-ok').addEventListener('click', function () { closeLayers(true); });
    $('more-reconnect').addEventListener('click', function () {
      closeLayers(false);
      stopEvents();
      stopStreaming();
      state.hasFrame = false;
      $('screen-skeleton').hidden = false;
      requestJSON('/api/state', { timeout: 8000 }).then(function (r) {
        if (r.status === 401) { handleAuthLoss(); return; }
        if (r.ok && r.data) { applyState(r.data); }
        startEvents();
        startStreaming();
        toast('已重新连接');
      }).catch(function () { toast('重新连接失败'); startStreaming(); });
    });
    $('more-logout').addEventListener('click', function () {
      resetInput(true);
      requestJSON('/api/logout', { method: 'POST', timeout: 6000 }).finally(function () {
        location.reload();
      });
    });
    $('lan-switch').addEventListener('click', switchToLan);
    $('lan-close').addEventListener('click', function () {
      $('lan-tip').hidden = true;
      store('lanTip', 'off');
    });
    $('ime-close').addEventListener('click', closeInputBar);
    $('screen').addEventListener('pointerdown', function (e) {
      if (!gestureBlocked(e)) { focusRemoteScreen(); }
    }, true);
    $('screen').addEventListener('pointerdown', onDirectDown);
    $('screen').addEventListener('pointermove', onDirectMove);
    $('screen').addEventListener('pointerup', onDirectUp);
    $('screen').addEventListener('pointercancel', onDirectUp);
    $('screen').addEventListener('pointerdown', onTouchDown);
    $('screen').addEventListener('pointermove', onTouchMove);
    $('screen').addEventListener('pointerup', onTouchEnd);
    $('screen').addEventListener('pointercancel', onTouchEnd);
    $('screen').addEventListener('lostpointercapture', onTouchEnd);
    bindPad($('screen'));
    bindPad($('pad-surface'));
    bindExternal();
    bindIme();
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        var open = document.querySelector('.sheet:not([hidden]), .modal:not([hidden])');
        if (open) { closeLayers(false); e.preventDefault(); }
      }
    });
    window.addEventListener('orientationchange', function () { updateModeUI(); fitCanvasBox(); });
    window.addEventListener('resize', fitCanvasBox);
    if (window.ResizeObserver) {
      new window.ResizeObserver(fitCanvasBox).observe($('screen-canvas').parentElement);
    }
    var mq = window.matchMedia('(orientation: landscape) and (min-width: 600px)');
    if (mq.addEventListener) { mq.addEventListener('change', updateModeUI); }
    else if (mq.addListener) { mq.addListener(updateModeUI); }
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) { resetInput(true); }
      else if (state.view === 'console' && !state.streaming) { startStreaming(); }
    });
  }
  function bindIme() {
    var box = $('ime-input');
    box.addEventListener('keydown', function (e) {
      if (ime.composing || e.isComposing || e.keyCode === 229) { return; }
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        sendKey(13);
        return;
      }
      if (e.key === 'Backspace' && box.value === '') {
        e.preventDefault();
        sendKey(8);
      }
    });
    box.addEventListener('compositionstart', function () {
      ime.composing = true;
      ime.prev = box.value;
    });
    box.addEventListener('compositionend', function () {
      ime.composing = false;
      // 组字结束后 value 已整段更新，这里一次性把整段送出，避免拼音被拆成乱码
      emitTextDelta();
    });
    box.addEventListener('input', function () {
      if (ime.composing) { return; }
      emitTextDelta();
    });
  }
  function handleAct(act) {
    if (act === 'keys') { openInputBar(); return; }
    if (act === 'shortcuts') { openSheet('sheet-keys'); return; }
    if (act === 'power') { openSheet('sheet-power'); return; }
    if (act === 'more') { updateMorePanel(); openSheet('sheet-more'); return; }
    if (act === 'connections' && window.PalmNative && typeof window.PalmNative.showConnections === 'function') {
      closeLayers(false);
      window.PalmNative.showConnections();
      return;
    }
    if (act === 'mode') {
      var modeCount = state.host.touchInput === true ? MODES.length : MODES.length - 1;
      setMode(MODES[(MODES.indexOf(state.mode) + 1) % modeCount]);
      return;
    }
    if (act === 'fullscreen') { toggleImmersive(); }
  }
  // ---------------- 沉浸全屏 ----------------
  // 光调浏览器全屏 API 不够：页面自己的顶栏、工具栏、触控板都还在，画面只占中间一块。
  // 这里把整套界面收成画面和顶部状态栏；浏览器全屏 API 能拿到就一并要，
  // 拿不到（WebView 壳里常见）也不影响——那种情况由壳 App 隐掉系统栏。
  var immersive = { on: false, requested: false };

  function isAppShell() { return location.search.indexOf('app=1') >= 0; }
  function toggleImmersive() {
    if (immersive.on) { exitImmersive(); } else { enterImmersive(); }
  }
  function enterImmersive(silent) {
    if (immersive.on) { return; }
    closeLayers(false);
    immersive.on = true;
    document.body.classList.add('is-immersive');
    var tools = $('fs-tools');
    if (tools) { tools.hidden = false; }
    updateModeUI();
    fitCanvasBox();
    requestDocFullscreen();
    lockLandscape();
    setNativeHover(true);
    if (!silent) { toast('已进入全屏：点右上角「退出全屏」返回', 3200); }
  }
  function exitImmersive() {
    if (!immersive.on) { return; }
    immersive.on = false;
    document.body.classList.remove('is-immersive');
    var tools = $('fs-tools');
    if (tools) { tools.hidden = true; }
    exitDocFullscreen();
    unlockOrientation();
    updateModeUI();
    fitCanvasBox();
    setNativeHover(false);
  }
  function requestDocFullscreen() {
    var el = document.documentElement;
    var req = el.requestFullscreen || el.webkitRequestFullscreen;
    if (!req) { return; }
    try {
      var p = req.call(el, { navigationUI: 'hide' });
      if (!p || !p.then) { immersive.requested = true; return; }
      p.then(function () { immersive.requested = true; })
        .catch(function () { /* 没有用户手势或浏览器不允许，靠页面自身沉浸 */ });
    } catch (e) { /* 老浏览器不吃参数，下面再来一次 */ }
  }
  function exitDocFullscreen() {
    var doc = document;
    if (doc.fullscreenElement || doc.webkitFullscreenElement) {
      if (doc.exitFullscreen) { doc.exitFullscreen().catch(function () { /* 忽略 */ }); }
      else if (doc.webkitExitFullscreen) { doc.webkitExitFullscreen(); }
    }
  }
  function lockLandscape() {
    var so = window.screen && window.screen.orientation;
    if (so && so.lock) {
      var p = so.lock('landscape');
      if (p && p.catch) { p.catch(function () { /* 桌面版或方向已锁定，忽略 */ }); }
    }
  }
  function unlockOrientation() {
    var so = window.screen && window.screen.orientation;
    if (so && so.unlock) { try { so.unlock(); } catch (e) { /* 忽略 */ } }
  }
  // 从系统那侧退出全屏（Esc、返回手势）时页面也要跟着还原，别留半套只剩画面的界面
  document.addEventListener('fullscreenchange', function () {
    var fs = document.fullscreenElement || document.webkitFullscreenElement;
    if (!fs && immersive.on && immersive.requested) {
      immersive.requested = false;
      exitImmersive();
    }
  });
  // 壳 App 的返回键先退全屏；返回 false 交回给系统
  window.palmBack = function () {
    if (immersive.on) { exitImmersive(); return true; }
    return false;
  };
  window.palmImmersive = function (on) {
    if (on) {
      enterImmersive(true);
      // onResume 时页面可能已经在沉浸态，enterImmersive 会直接 return；
      // 但原生 onPause 已经关掉了悬停桥，这里必须无条件再开一次。
      setNativeHover(true);
    } else {
      exitImmersive();
    }
  };
  // 排查用：一眼看到当前档位、自适应上限与实测帧率
  window.palmDiag = function () {
    var inputTimes = state.inputTimes.slice().sort(function (a, b) { return a - b; });
    return {
      view: state.view, quality: state.quality, autoCap: state.autoCap,
      frameMs: Math.round(state.frameMs || 0), framesSeen: state.framesSeen || 0,
      observedFps: Math.round((state.observedFps || 0) * 10) / 10,
      targetFps: state.targetFps, effectiveFps: Math.round(1000 / targetInterval()),
      autoQuality: state.autoQuality, tabletRttMs: state.networkRttMs,
      helperRttMs: state.host.latencyMs, transfer: state.frameTransfer,
      payloadMbps: state.payloadMbps == null ? null : Math.round(state.payloadMbps * 10) / 10,
      inputAckP95Ms: inputTimes.length ? Math.round(inputTimes[Math.ceil(inputTimes.length * 0.95) - 1]) : null,
      inputSamples: inputTimes.length, queuedInputs: outbox.length,
      pending: !!state.pendingFrame, inflight: state.inflight.length,
      last: state.lastFrame, fps: state.screen.fps, immersive: immersive.on,
      fused: document.body.classList.contains('is-fused'),
      hoverSeen: !!hwKeys.hoverSeen, hoverCount: hoverBridge.count,
      cursorHidden: !!hoverBridge.cursorHidden,
      nativeScrollCount: nativeScroll.count,
      lastNativeScroll: nativeScroll.last,
      nativeBridge: !!(window.PalmNative && window.PalmNative.setHoverMode)
    };
  };

  // ---------------- 偏好恢复与启动 ----------------
  function restorePrefs() {
    var mode = load('mode');
    state.preferredMode = mode === 'direct' || mode === 'touch' ? mode : 'pad';
    var q = load('quality');
    state.quality = QUALITY[q] ? q : 'auto';
    var z = Number(load('zoom'));
    state.zoomIndex = isFinite(z) ? Math.max(0, Math.min(ZOOMS.length - 1, z)) : 0;
  }
  function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) { return; }
    if (location.protocol !== 'https:' && !isPrivateHost(location.hostname)) { return; }
    navigator.serviceWorker.register('sw.js').catch(function () { /* 非 HTTPS 下注册失败属预期 */ });
  }
  function boot() {
    restorePrefs();
    bindLogin();
    bindConsole();
    updateLoginInfo();
    probeService();
    setZoom(state.zoomIndex);
    // 先试一次状态：已登录就直接进控制台，省掉一次手动登录
    requestJSON('/api/state', { timeout: 6000 }).then(function (r) {
      if (r.ok && r.data) {
        enterConsole(r.data);
      } else {
        showLogin();
      }
    }).catch(function () {
      showLogin();
    });
    registerServiceWorker();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
