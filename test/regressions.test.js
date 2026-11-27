'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const test = require('node:test');
const vm = require('node:vm');

const { createSessions, hashPassword, COOKIE_NAME } = require('../server/auth');
const { DEFAULTS } = require('../server/config');
const { createRouter } = require('../server/routes');
const { Helper } = require('../server/helper');
const { createSse } = require('../server/sse');
const { EventEmitter } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');

async function call(router, method, pathname, token, body, headers = {}) {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
  req.method = method;
  req.headers = { cookie: COOKIE_NAME + '=' + token, ...headers };
  const res = {
    writeHead(status) { this.status = status; },
    end(payload) { this.body = payload === undefined ? undefined : JSON.parse(payload); }
  };
  assert.equal(await router.handle(req, res, new URL(pathname, 'http://localhost')), true);
  return res;
}

test('口令轮换撤销旧会话，同一口令版本重启保留新会话', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'palm-rotate-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, 'sessions.json');
  const previous = { filePath, passwordHash: hashPassword('fixture-password-before') };
  const updated = { filePath, passwordHash: hashPassword('fixture-password-after') };
  const oldToken = createSessions(previous).create();
  assert.equal(createSessions(previous).get(oldToken), oldToken);
  const helper = { online: true, async input() { return { status: 200 }; } };
  const message = { kind: 'heartbeat' };

  const sessions = createSessions(updated);
  let router = createRouter({ config: {}, sessions, helper });
  assert.equal((await call(router, 'POST', '/api/input', oldToken, message)).status, 401);
  const newToken = sessions.create();
  router = createRouter({ config: {}, sessions: createSessions(updated), helper });
  assert.equal((await call(router, 'POST', '/api/input', newToken, message)).status, 204);
  const encodedOldToken = '%' + oldToken.charCodeAt(0).toString(16) + oldToken.slice(1);
  assert.equal((await call(router, 'POST', '/api/input', encodedOldToken, message)).status, 401);
  assert.equal(createSessions(previous).get(oldToken), null);
});

test('未绑定口令版本的旧会话文件升级时失效', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'palm-legacy-session-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, 'sessions.json');
  const token = 'old-session-token';
  const tokenKey = crypto.createHash('sha256').update(token).digest('hex');
  fs.writeFileSync(filePath, JSON.stringify({ version: 1, sessions: { [tokenKey]: Date.now() + 60000 } }));
  const sessions = createSessions({ filePath, passwordHash: 'fixture-hash' });
  assert.equal(sessions.get(token), null);
  assert.equal(JSON.parse(fs.readFileSync(filePath, 'utf8')).version, 2);
});

test('电源取消响应保留助手的实际结果', async () => {
  const sessions = createSessions();
  const token = sessions.create();
  for (const cancelled of [false, true]) {
    const helper = { online: true, async power() { return { status: 200, json: { ok: true, cancelled } }; } };
    const router = createRouter({ config: {}, sessions, helper });
    const res = await call(router, 'POST', '/api/power', token, { action: 'cancel' });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { ok: true, pendingPower: null, cancelled });
  }
});

test('同一会话的两个页面使用独立的按键租约', async () => {
  const sessions = createSessions();
  const token = sessions.create();
  const forwarded = [];
  const helper = {
    online: true,
    async input(message, controller) {
      forwarded.push({ message, controller });
      return { status: 200 };
    }
  };
  const router = createRouter({ config: {}, sessions, helper });
  const send = (kind, client) => call(router, 'POST', '/api/input', token, { kind }, { 'x-palm-client': client });
  const first = '1'.repeat(32);
  const second = '2'.repeat(32);
  assert.equal((await send('heartbeat', first)).status, 204);
  assert.equal((await send('release', first)).status, 204);
  assert.equal((await send('heartbeat', second)).status, 204);
  assert.equal((await send('release', 'invalid')).status, 400);
  assert.equal(forwarded.length, 3);
  assert.equal(forwarded[0].controller, forwarded[1].controller);
  assert.notEqual(forwarded[0].controller, forwarded[2].controller);
});

test('示例配置沿用后端的默认目标帧率', () => {
  const example = JSON.parse(fs.readFileSync(path.join(__dirname, '../config.example.json'), 'utf8'));
  assert.equal(example.capture.fps, undefined);
  assert.equal(DEFAULTS.capture.fps, 24);
});

function browserInput() {
  const sourcePath = path.join(__dirname, '../public/app.js');
  const source = fs.readFileSync(sourcePath, 'utf8').replace(
    '  if (document.readyState',
    '  globalThis.input = { state, onDirectDown, onDirectUp, onTouchDown, onTouchMove, onTouchEnd, bindExternal, sendInput, flushInput, adaptQuality, onHwKeyDown, onHwKeyUp, returnPointerFocus, openInputBar };\n  if (document.readyState'
  );
  const messages = [];
  const timers = new Map();
  const handlers = new Map();
  let heartbeat;
  let nextTimer = 0;
  const elements = new Map();
  const document = {
    readyState: 'loading',
    addEventListener() {},
    querySelector() { return null; },
    getElementById(id) {
      if (!elements.has(id)) {
        elements.set(id, {
          hidden: true, value: '',
          focus() { document.activeElement = this; },
          blur() { if (document.activeElement === this) document.activeElement = null; },
          classList: { remove() {} },
          getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 })
        });
      }
      return elements.get(id);
    }
  };
  const context = vm.createContext({
    TextEncoder,
    AbortController,
    performance,
    window: { crypto: crypto.webcrypto, addEventListener(name, handler) { handlers.set(name, handler); } },
    document,
    navigator: {},
    location: { search: '' },
    setTimeout(fn, delay) { timers.set(++nextTimer, { fn, delay }); return nextTimer; },
    clearTimeout(id) { timers.delete(id); },
    setInterval(fn) { heartbeat = fn; },
    async fetch(url, options) {
      messages.push(...[JSON.parse(options.body)].flat());
      return { status: 204 };
    }
  });
  vm.runInContext(source, context);
  Object.assign(context.input.state, { online: true, view: 'console', mode: 'direct' });
  return { ...context.input, document, window: context.window, messages, timers, handlers, heartbeat: () => heartbeat() };
}

test('触摸工具栏后回车和空格回到电脑，键盘操作按钮时保留界面焦点', async () => {
  const { document, onHwKeyDown, onHwKeyUp, returnPointerFocus, flushInput, messages } = browserInput();
  const screen = document.getElementById('screen');
  const button = { tagName: 'BUTTON', closest(selector) { return selector.includes('button') ? this : null; } };
  document.activeElement = button;
  const key = (target, name, code, keyCode = 0) => ({ target, key: name, code, keyCode, preventDefault() {} });
  onHwKeyDown(key(button, 'Enter', 'Enter'));
  onHwKeyDown(key(button, 'Spacebar', ''));
  assert.deepEqual(messages, []);
  returnPointerFocus({ target: button, detail: 0 });
  assert.equal(document.activeElement, button);
  returnPointerFocus({ target: button, detail: 1 });
  assert.equal(document.activeElement, screen);

  onHwKeyDown(key(screen, 'Return', '', 229));
  onHwKeyUp(key(screen, 'Enter', 'NumpadEnter'));
  onHwKeyDown(key(screen, 'Spacebar', ''));
  onHwKeyUp(key(screen, ' ', 'Space'));
  onHwKeyDown({ ...key(screen, 'Enter', 'Enter'), isComposing: true });
  onHwKeyDown(key({ tagName: 'TEXTAREA' }, 'Enter', 'Enter'));
  await new Promise(setImmediate);
  flushInput();
  await new Promise(setImmediate);
  assert.deepEqual(messages, [
    { kind: 'keydown', vk: 13 }, { kind: 'keyup', vk: 13 },
    { kind: 'keydown', vk: 32 }, { kind: 'keyup', vk: 32 }
  ]);
});

test('实体键盘在连接时跳过软输入栏，拔掉后恢复平板输入法', () => {
  const { document, window, openInputBar } = browserInput();
  let connected = true;
  window.PalmNative = { hasPhysicalKeyboard: () => connected };
  const bar = document.getElementById('inputbar');
  openInputBar();
  assert.equal(bar.hidden, true);
  assert.equal(document.activeElement, document.getElementById('screen'));
  connected = false;
  openInputBar();
  assert.equal(bar.hidden, false);
  assert.equal(document.activeElement, document.getElementById('ime-input'));
  connected = true;
  window.palmPhysicalKeyboardChanged(true);
  assert.equal(bar.hidden, true);
  assert.equal(document.activeElement, document.getElementById('screen'));
});

test('直点拖拽保留第一根手指，并忽略取消的轻点', async () => {
  const { onDirectDown, onDirectUp, messages, timers } = browserInput();
  const touch = (pointerId) => ({
    pointerId,
    pointerType: 'touch',
    clientX: 50,
    clientY: 50,
    currentTarget: { setPointerCapture() {} },
    target: { closest() { return null; } },
    preventDefault() {}
  });
  const first = touch(1);
  const second = touch(2);
  onDirectDown(first);
  const hold = [...timers.values()].find((timer) => timer.delay === 1000);
  assert.ok(hold);
  hold.fn();
  await new Promise(setImmediate);
  onDirectDown(second);
  onDirectUp(second);
  onDirectUp(first);
  await new Promise(setImmediate);
  onDirectDown(second);
  onDirectUp({ ...second, type: 'pointercancel' });
  assert.deepEqual(messages.map((message) => message.kind), ['move', 'down', 'move', 'up']);
});

test('页面只在持有输入时发心跳，失焦后发送释放', async () => {
  const { state, bindExternal, sendInput, messages, handlers, heartbeat } = browserInput();
  state.host.inputLease = true;
  bindExternal();
  heartbeat();
  assert.deepEqual(messages, []);
  sendInput({ kind: 'keydown', vk: 17 }, true);
  await new Promise(setImmediate);
  heartbeat();
  await new Promise(setImmediate);
  handlers.get('blur')();
  await new Promise(setImmediate);
  heartbeat();
  assert.deepEqual(messages.map((message) => message.kind), ['keydown', 'heartbeat', 'release']);
});

test('连接旧助手时页面用单独的抬起消息保持兼容', async () => {
  const { bindExternal, sendInput, messages, handlers, heartbeat } = browserInput();
  bindExternal();
  sendInput({ kind: 'keydown', vk: 17 }, true);
  await new Promise(setImmediate);
  heartbeat();
  handlers.get('blur')();
  await new Promise(setImmediate);
  assert.deepEqual(messages.map((message) => message.kind), ['keydown', 'keyup']);
});

test('后端按助手上限分批，同时保留输入顺序', async () => {
  const sessions = createSessions();
  const token = sessions.create();
  const forwarded = [];
  const helper = {
    online: true,
    async input(message) { forwarded.push(message); return { status: 200 }; }
  };
  const router = createRouter({ config: {}, sessions, helper });
  const messages = Array.from({ length: 64 }, (_, i) => ({ kind: 'move', x: i / 64, y: 0 }));
  messages.push({ kind: 'down' }, { kind: 'move', x: 1, y: 1 }, { kind: 'up' });
  assert.equal((await call(router, 'POST', '/api/input', token, messages)).status, 204);
  assert.deepEqual(forwarded.map((batch) => batch.length), [64, 3]);
  assert.deepEqual(forwarded.flat(), messages);

  forwarded.length = 0;
  const text = { kind: 'text', text: '\u0001'.repeat(1024) };
  const large = Array.from({ length: 12 }, () => text);
  assert.equal((await call(router, 'POST', '/api/input', token, large)).status, 204);
  assert.equal(forwarded.length, 2);
  assert.ok(forwarded.every((batch) => Buffer.byteLength(JSON.stringify(batch)) <= 64 * 1024));
  assert.deepEqual(forwarded.flat(), large);
});

test('前端合并相邻的移动，保留按键顺序', async () => {
  const { sendInput, flushInput, messages } = browserInput();
  sendInput({ kind: 'move', x: 0.1 });
  sendInput({ kind: 'move', x: 0.2 });
  sendInput({ kind: 'down', button: 'left' });
  sendInput({ kind: 'move', x: 0.3 });
  sendInput({ kind: 'move', x: 0.4 });
  sendInput({ kind: 'up', button: 'left' });
  flushInput();
  await new Promise(setImmediate);
  assert.deepEqual(messages.map((message) => [message.kind, message.x]), [
    ['move', 0.2], ['down', undefined], ['move', 0.4], ['up', undefined]
  ]);
});

test('平板直触分别发送两根手指，捕获丢失时只取消对应的触点', async () => {
  const { state, onTouchDown, onTouchMove, onTouchEnd, bindExternal, heartbeat, handlers, messages } = browserInput();
  state.mode = 'touch';
  state.host = { touchInput: true, inputLease: true };
  bindExternal();
  const pointer = (id, x, type = 'pointerdown') => ({
    pointerId: id, pointerType: 'touch', clientX: x, clientY: 50, type,
    target: { closest: () => null }, currentTarget: { setPointerCapture() {} }, preventDefault() {}
  });
  onTouchDown(pointer(7, 50));
  state.hasFrame = true;
  onTouchDown(pointer(9, -10));
  onTouchDown(pointer(20, 30));
  onTouchDown(pointer(30, 70));
  onTouchMove(pointer(20, 26, 'pointermove'));
  onTouchMove(pointer(30, 74, 'pointermove'));
  onTouchMove(pointer(20, 22, 'pointermove'));
  onTouchEnd(pointer(30, 0, 'lostpointercapture'));
  onTouchEnd(pointer(30, 0, 'pointerup'));
  await new Promise(setImmediate);
  heartbeat();
  await new Promise(setImmediate);
  handlers.get('blur')();
  await new Promise(setImmediate);
  onTouchEnd(pointer(20, 0, 'pointerup'));

  assert.deepEqual(messages.map(({ kind, phase, id, x }) => [kind, phase, id, x]), [
    ['touch', 'down', 1, 0.3], ['touch', 'down', 2, 0.7],
    ['touch', 'move', 2, 0.74], ['touch', 'move', 1, 0.22],
    ['touch', 'cancel', 2, 0.74], ['heartbeat', undefined, undefined, undefined],
    ['release', undefined, undefined, undefined]
  ]);
});

test('平板触控仅在助手支持时转发，并拒绝非法触点', async () => {
  const sessions = createSessions();
  const token = sessions.create();
  const forwarded = [];
  const helper = {
    online: true,
    touchInput: false,
    async input(message) { forwarded.push(message); return { status: 200 }; }
  };
  const router = createRouter({ config: {}, sessions, helper });
  const touch = { kind: 'touch', id: 2, phase: 'down', x: 0.5, y: 0.25 };
  const input = (message) => call(router, 'POST', '/api/input', token, message);
  assert.equal((await input(touch)).status, 503);
  helper.touchInput = true;
  assert.equal((await input({ ...touch, id: 6 })).status, 400);
  assert.equal((await input({ ...touch, x: -1 })).status, 400);
  assert.equal((await input({ ...touch, phase: 'click' })).status, 400);
  assert.equal((await input(touch)).status, 204);
  assert.deepEqual(forwarded, [touch]);
});

test('自动档先降 JPEG 质量和帧率，最后降分辨率，手动档保持设置', () => {
  const { adaptQuality, state } = browserInput();
  Object.assign(state, {
    autoInited: true, framesSeen: 12, targetFps: 24, observedFps: 6, autoCap: 1920,
    frameTransfer: { downloadMs: 50, decodeMs: 5 }
  });
  for (let now = 3000; now <= 24000; now += 3000) adaptQuality(now);
  assert.equal(state.autoQuality, 48);
  assert.equal(state.autoCap, 1920);
  for (let now = 27000; now <= 51000; now += 3000) adaptQuality(now);
  assert.equal(state.autoFps, 12);
  assert.equal(state.autoCap, 1920);
  adaptQuality(57000);
  adaptQuality(60000);
  assert.ok(state.autoCap < 1920);
  const cap = state.autoCap;
  state.quality = 'ultra';
  adaptQuality(70000);
  assert.equal(state.autoCap, cap);
});

test('本机更新口令后，现有会话失效并按新版本保存', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'palm-desktop-password-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, 'sessions.json');
  const sessions = createSessions({ filePath, passwordHash: 'old-hash' });
  const oldToken = sessions.create();
  let changed = 0;
  const helper = new Helper({ onPasswordChanged() { changed += 1; sessions.updatePassword('new-hash'); } });
  helper.onStdoutLine('PALM-PASSWORD-CHANGED');
  assert.equal(changed, 1);
  assert.equal(sessions.get(oldToken), null);
  const token = sessions.create();
  assert.equal(createSessions({ filePath, passwordHash: 'new-hash' }).get(token), token);
});

test('助手只在收到准确的托盘退出消息时请求停止后端', () => {
  let exits = 0;
  const helper = new Helper({ onTrayExit() { exits += 1; } });
  helper.onStdoutLine('PALM-TRAY-EXIT pending');
  helper.onStdoutLine('PALM-TRAY-EXIT');
  assert.equal(exits, 1);
});

test('助手健康检查串行运行，连续失败才结束旧进程', async () => {
  const helper = new Helper({});
  const child = { killed: false, kill() { this.killed = true; return true; } };
  helper.child = child;
  helper.ready = true;
  let probes = 0;
  let reject;
  helper.requestJson = () => {
    probes += 1;
    return new Promise((resolve, failed) => { reject = failed; });
  };
  const first = helper.ping();
  await helper.ping();
  assert.equal(probes, 1);
  reject(new Error('timeout'));
  await first;
  helper.requestJson = async () => ({ status: 200, json: { ok: true } });
  await helper.ping();
  assert.equal(helper.healthFailures, 0);

  helper.requestJson = async () => ({ status: 503, json: {} });
  await helper.ping();
  await helper.ping();
  assert.equal(helper.online, true);
  await helper.ping();
  assert.equal(child.killed, true);
  assert.equal(helper.online, false);
  assert.match(helper.state().error, /正在重启/);
});

test('SSE 不重叠拉状态，过期和注销的会话不再接收状态', async (t) => {
  const active = new Set(['first', 'second']);
  const sse = createSse((session) => active.has(session));
  t.after(() => sse.stop());
  function response() {
    const res = new EventEmitter();
    res.frames = [];
    res.writeHead = () => {};
    res.write = (frame) => res.frames.push(frame);
    res.end = () => {};
    res.destroy = () => { res.destroyed = true; res.emit('close'); };
    return res;
  }

  const first = response();
  const second = response();
  sse.attach(first, {}, 'first');
  sse.attach(second, {}, 'second');
  let stateLoads = 0;
  let complete;
  sse.start(() => {
    stateLoads += 1;
    return new Promise((resolve) => { complete = resolve; });
  }, 5);
  await delay(30);
  assert.equal(stateLoads, 1);
  active.delete('first');
  await delay(20);
  assert.equal(first.destroyed, true);

  sse.closeSession('second');
  complete({ host: { online: true } });
  await delay(10);
  assert.equal(second.destroyed, true);
  assert.ok(!second.frames.some((frame) => frame.startsWith('event: state')));
  assert.equal(sse.size(), 0);
});
