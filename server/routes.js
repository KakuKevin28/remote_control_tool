'use strict';

// 所有 /api/* 路由。鉴权、限速、参数校验、向助手转发都在这里，静态文件交给 static.js。

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const auth = require('./auth');
const identity = require('./identity');
const { TIERS, LIMITS } = require('./capture-tiers');

const BODY_LIMIT = 512 * 1024;
const MAX_BATCH = 512;
const HELPER_BATCH_LIMIT = 64;
const HELPER_BODY_LIMIT = 64 * 1024;
const BUTTONS = new Set(['left', 'right', 'middle']);
const POWER_ACTIONS = new Set(['lock', 'shutdown', 'restart', 'sleep', 'cancel']);
const REMEMBER_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const SHORT_TTL_MS = 12 * 60 * 60 * 1000;

function clampInt(value, min, max, fallback) {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed)) return fallback;
  if (parsed < min) return min;
  if (parsed > max) return max;
  return parsed;
}

// 画面参数夹紧：w 640..2560、q 30..90（上限见 capture-tiers.js），防止前端传超大头把带宽打满。
function clampCapture(params, defaults) {
  const source = params || {};
  const read = (key) => (typeof source.get === 'function' ? source.get(key) : source[key]);
  const base = defaults || {};
  return {
    w: clampInt(read('w'), LIMITS.minW, LIMITS.maxW, base.width || 1536),
    q: clampInt(read('q'), LIMITS.minQ, LIMITS.maxQ, base.quality || 70)
  };
}

function isCoord(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
}

function isVk(value) {
  return Number.isInteger(value) && value >= 1 && value <= 254;
}

function isButton(value) {
  return value === undefined || BUTTONS.has(value);
}

// 返回 null 表示合法，否则返回原因字符串。click 允许不带坐标（在当前位置点击）。
function checkInput(message) {
  if (!message || typeof message !== 'object' || Array.isArray(message)) {
    return 'input must be an object';
  }

  switch (message.kind) {
    case 'heartbeat':
    case 'release':
      return null;
    case 'move':
      if (!isCoord(message.x) || !isCoord(message.y)) return 'move requires normalized x,y in 0..1';
      return null;
    case 'touch':
      if (!Number.isInteger(message.id) || message.id < 1 || message.id > 5) return 'touch id must be 1..5';
      if (!['down', 'move', 'up', 'cancel'].includes(message.phase)) return 'invalid touch phase';
      if (!isCoord(message.x) || !isCoord(message.y)) return 'touch requires normalized x,y in 0..1';
      return null;
    case 'click':
      if (message.x !== undefined || message.y !== undefined) {
        if (!isCoord(message.x) || !isCoord(message.y)) return 'click x,y must both be normalized 0..1';
      }
      if (!isButton(message.button)) return 'button must be left|right|middle';
      if (message.double !== undefined && typeof message.double !== 'boolean') return 'double must be boolean';
      return null;
    case 'down':
    case 'up':
      if (!isButton(message.button)) return 'button must be left|right|middle';
      return null;
    case 'scroll':
      if (!Number.isInteger(message.dx) || !Number.isInteger(message.dy)) return 'scroll requires integer dx,dy';
      if (message.dx === 0 && message.dy === 0) return 'scroll requires non-zero delta';
      if (Math.abs(message.dx) > 100 || Math.abs(message.dy) > 100) return 'scroll out of range';
      return null;
    case 'key':
    case 'keydown':
    case 'keyup':
      if (!isVk(message.vk)) return 'key requires vk 1..254';
      return null;
    case 'combo':
      if (!Array.isArray(message.keys) || message.keys.length < 1 || message.keys.length > 8) {
        return 'combo requires 1..8 keys';
      }
      if (!message.keys.every(isVk)) return 'combo keys must be vk 1..254';
      return null;
    case 'text':
      if (typeof message.text !== 'string' || message.text.length === 0) return 'text requires a non-empty string';
      if (message.text.length > 1024) return 'text too long (max 1024)';
      return null;
    default:
      return 'unsupported kind';
  }
}

function readBody(request, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooLarge = false;

    request.on('data', (chunk) => {
      if (tooLarge) return;
      size += chunk.length;
      if (size > limit) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      if (tooLarge) {
        const error = new Error('request body too large');
        error.code = 'TOO_LARGE';
        reject(error);
        return;
      }
      resolve(Buffer.concat(chunks));
    });
    request.on('error', reject);
  });
}

function sendJson(response, status, value, headers) {
  const body = Buffer.from(JSON.stringify(value), 'utf8');
  response.writeHead(
    status,
    Object.assign(
      {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': body.length,
        'Cache-Control': 'no-store'
      },
      headers || {}
    )
  );
  response.end(body);
}

function clientIp(request) {
  const address = (request.socket && request.socket.remoteAddress) || '';
  return address.replace(/^::ffff:/, '') || 'unknown';
}

function lanUrls(port, scheme) {
  const addresses = [];
  const interfaces = os.networkInterfaces();
  for (const name of Object.keys(interfaces)) {
    for (const info of interfaces[name] || []) {
      if (info.family !== 'IPv4' || info.internal) continue;
      if (info.address.indexOf('169.254.') === 0) continue;
      addresses.push({ ip: info.address, name });
    }
  }
  // 私有网段优先，避免虚拟网卡（Tailscale 100.x、WSL）排在前面。
  const isPrivate = (ip) => ip.indexOf('192.168.') === 0 || ip.indexOf('10.') === 0 || /^172\.(1[6-9]|2\d|3[01])\./.test(ip);
  addresses.sort((left, right) => Number(isPrivate(right.ip)) - Number(isPrivate(left.ip)));
  return addresses.map((item) => ({
    ip: item.ip,
    url: scheme + '://' + item.ip + ':' + port
  }));
}

function createRouter(context) {
  const config = context.config;
  const sessions = context.sessions;
  const limiter = context.limiter;
  const helper = context.helper;
  const sse = context.sse;
  // w/h 是逻辑像素（用于坐标归一化），pixelW/pixelH 是截图的真实像素宽高。
  let lastScreen = { w: 0, h: 0, pixelW: 0, pixelH: 0 };

  function sessionOf(request) {
    const cookies = auth.parseCookies(request.headers.cookie);
    return sessions.get(cookies[auth.COOKIE_NAME]);
  }

  async function buildState() {
    const host = helper.state();
    let system = null;
    let display = null;

    if (host.online) {
      const results = await Promise.all([helper.system(), helper.display()]);
      system = results[0];
      display = results[1];
    }

    const scale = display && Number.isFinite(display.scale) && display.scale > 0 ? display.scale : 1;
    const virtual = display && display.virtual ? display.virtual : null;
    if (virtual && virtual.w > 0 && virtual.h > 0) {
      lastScreen = {
        w: Math.round(virtual.w / scale),
        h: Math.round(virtual.h / scale),
        pixelW: Math.round(virtual.w),
        pixelH: Math.round(virtual.h)
      };
    }

    const screen = {
      w: lastScreen.w,
      h: lastScreen.h,
      scale,
      // 助手实测出图率：只作诊断，前端不再拿它当取帧节奏（会把节奏带偏）
      fps: system && Number.isFinite(system.captureFps) ? Math.round(system.captureFps * 10) / 10 : 0,
      // 前端目标帧率：来自 config.capture.fps，前端据此排预取节奏
      targetFps: config.capture.fps,
      quality: config.capture.quality,
      // 截图能到的最大物理像素宽度：前端据此夹紧 auto 档，不再盲信 1920。
      pixelW: lastScreen.pixelW,
      pixelH: lastScreen.pixelH,
      nativeW: lastScreen.pixelW,
      maxW: LIMITS.maxW,
      tiers: TIERS
    };

    return {
      ok: true,
      // 首帧 helper 还没取到 /system 时 name 为空，用刚拿到的 hostName 兜底
      host: {
        ...host,
        name: host.name || (system && system.hostName) || null
      },
      screen,
      system,
      pendingPower: system ? system.pendingPower : null,
      viewers: sse.size()
    };
  }

  async function handleLogin(request, response) {
    if (request.method !== 'POST') {
      sendJson(response, 405, { ok: false, error: 'method not allowed' });
      return;
    }

    const ip = clientIp(request);
    const gate = limiter.check(ip);
    if (!gate.allowed) {
      sendJson(
        response,
        429,
        { ok: false, error: 'too many attempts', retryAfterSec: gate.retryAfterSec },
        { 'Retry-After': String(gate.retryAfterSec) }
      );
      return;
    }

    let body;
    try {
      body = JSON.parse((await readBody(request, 16 * 1024)).toString('utf8'));
    } catch (error) {
      sendJson(response, 400, { ok: false, error: 'bad json' });
      return;
    }

    if (!body || typeof body.password !== 'string') {
      sendJson(response, 400, { ok: false, error: 'password required' });
      return;
    }

    if (!config.passwordHash) {
      sendJson(response, 500, {
        ok: false,
        error: 'password not set',
        hint: '先运行: node scripts/set-password.js <口令>'
      });
      return;
    }

    if (!auth.verifyPassword(body.password, config.passwordHash)) {
      const result = limiter.fail(ip);
      sendJson(response, 401, {
        ok: false,
        error: 'invalid password',
        remaining: result.remaining,
        lockedSec: result.locked ? result.retryAfterSec : 0
      });
      return;
    }

    limiter.succeed(ip);
    const remember = body.remember !== false;
    const ttlMs = remember ? REMEMBER_TTL_MS : SHORT_TTL_MS;
    const token = sessions.create(ttlMs);
    sendJson(
      response,
      200,
      { ok: true, name: os.hostname(), remember: remember },
      { 'Set-Cookie': auth.sessionCookie(token, Math.floor(ttlMs / 1000), remember, request.socket?.encrypted === true) }
    );
  }

  async function handleState(request, response) {
    if (request.method !== 'GET') {
      sendJson(response, 405, { ok: false, error: 'method not allowed' });
      return;
    }
    sendJson(response, 200, await buildState());
  }

  async function handleScreen(request, response, url) {
    if (request.method !== 'GET') {
      sendJson(response, 405, { ok: false, error: 'method not allowed' });
      return;
    }
    const capture = clampCapture(url.searchParams, config.capture);
    if (!helper.online) {
      sendJson(response, 503, { ok: false, error: 'host offline' });
      return;
    }
    try {
      const shot = await helper.screen(capture.w, capture.q);
      if (!shot || shot.status !== 200 || !shot.body || shot.body.length === 0) {
        sendJson(response, 502, { ok: false, error: 'capture failed' });
        return;
      }
      response.writeHead(200, {
        'Content-Type': 'image/jpeg',
        'Content-Length': shot.body.length,
        'Cache-Control': 'no-store'
      });
      response.end(shot.body);
    } catch (error) {
      sendJson(response, 502, { ok: false, error: 'capture failed' });
    }
  }

  async function handleInput(request, response, session) {
    if (request.method !== 'POST') {
      sendJson(response, 405, { ok: false, error: 'method not allowed' });
      return;
    }

    let body;
    try {
      body = JSON.parse((await readBody(request, BODY_LIMIT)).toString('utf8'));
    } catch (error) {
      if (error.code === 'TOO_LARGE') {
        sendJson(response, 413, { ok: false, error: 'body too large' });
        return;
      }
      sendJson(response, 400, { ok: false, error: 'bad json' });
      return;
    }

    if (!sessions.get(session)) {
      sendJson(response, 401, { ok: false, error: 'unauthorized' });
      return;
    }

    const clientId = request.headers['x-palm-client'];
    if (clientId !== undefined && !/^[a-f0-9]{32}$/.test(clientId)) {
      sendJson(response, 400, { ok: false, error: 'bad input: invalid client id' });
      return;
    }
    const controller = createHash('sha256').update(session + ':' + (clientId || '')).digest('hex');
    const messages = Array.isArray(body) ? body : [body];
    if (messages.length === 0) {
      sendJson(response, 400, { ok: false, error: 'bad input: empty batch' });
      return;
    }
    if (messages.length > MAX_BATCH) {
      sendJson(response, 400, { ok: false, error: 'bad input: too many messages' });
      return;
    }

    for (const message of messages) {
      const reason = checkInput(message);
      if (reason) {
        sendJson(response, 400, { ok: false, error: 'bad input: ' + reason });
        return;
      }
    }

    if (!helper.online) {
      sendJson(response, 503, { ok: false, error: 'host offline' });
      return;
    }

    if (helper.touchInput !== true && messages.some((message) => message.kind === 'touch')) {
      sendJson(response, 503, { ok: false, error: 'touch input unavailable' });
      return;
    }

    // 保留原顺序，并在助手的消息数与字节上限内尽量一次转发。
    const batches = [];
    let batch = [];
    let batchBytes = 2;
    for (const message of messages) {
      const bytes = Buffer.byteLength(JSON.stringify(message));
      if (bytes + 2 > HELPER_BODY_LIMIT) {
        sendJson(response, 413, { ok: false, error: 'input message too large' });
        return;
      }
      if (batch.length === HELPER_BATCH_LIMIT || batchBytes + bytes + Number(batch.length > 0) > HELPER_BODY_LIMIT) {
        batches.push(batch);
        batch = [];
        batchBytes = 2;
      }
      batchBytes += bytes + Number(batch.length > 0);
      batch.push(message);
    }
    batches.push(batch);

    try {
      for (const group of batches) {
        if (response.destroyed || !sessions.get(session)) {
          if (!response.destroyed) sendJson(response, 401, { ok: false, error: 'unauthorized' });
          return;
        }
        const result = await helper.input(group.length === 1 ? group[0] : group, controller);
        if (result.status === 401) {
          sendJson(response, 502, { ok: false, error: 'helper unauthorized' });
          return;
        }
        if (result.status !== 200) {
          const reason = result.json && result.json.error ? result.json.error : 'helper rejected input';
          sendJson(response, result.status === 400 ? 400 : 502, { ok: false, error: reason });
          return;
        }
      }
      response.writeHead(204, { 'Cache-Control': 'no-store' });
      response.end();
    } catch (error) {
      sendJson(response, 502, { ok: false, error: 'helper request failed' });
    }
  }

  // 电源动作审计：曾经出现过「每隔 2~4 分钟被安排一次关机、随后又被取消」的诡异循环，
  // 服务端原来不打任何请求日志，导致无法区分是平板、本机浏览器还是残留脚本在调；
  // 这里把每次 /api/power 的来源 UA、Referer、动作与结果落盘，留证据也留刹车。
  const POWER_AUDIT_PATH = path.join(require('./config').ROOT, 'logs', 'power-audit.log');
  // 出现过「每 2~4 分钟排一次关机、几秒后又取消」的循环。无论源头是误触、页面脚本还是残留客户端，
  // 都不该让「取消之后立刻又被重新排上」这种情况真的发生：取消后 15 秒内拒绝新的关机/重启，
  // 同一动作 10 秒内重复提交直接当同一次处理。
  const POWER_CANCEL_COOLDOWN_MS = 15 * 1000;
  const POWER_DUPLICATE_MS = 10 * 1000;
  const powerMemory = { lastCancelAt: 0, lastSchedule: null };
  const POWER_AUDIT_MAX = 512 * 1024;
  const powerHits = [];

  function auditPower(request, entry) {
    const line = JSON.stringify(Object.assign({ at: new Date().toISOString() }, entry)) + '\n';
    try {
      fs.mkdirSync(path.dirname(POWER_AUDIT_PATH), { recursive: true });
      const stat = fs.existsSync(POWER_AUDIT_PATH) ? fs.statSync(POWER_AUDIT_PATH) : null;
      if (stat && stat.size > POWER_AUDIT_MAX) fs.renameSync(POWER_AUDIT_PATH, POWER_AUDIT_PATH + '.1');
      fs.appendFileSync(POWER_AUDIT_PATH, line);
    } catch (error) {
      // 审计失败不能影响控制功能本身
    }
    if (entry.action === 'shutdown' || entry.action === 'restart') {
      console.warn('[power] ' + line.trim());
    }
  }

  // 同一个电源动作在 5 秒内被重复提交（典型是客户端重试或页面脚本循环）时不再真的再排一次，
  // 直接回当前挂起态；60 秒内超过 8 次电源请求一律 429。误触也能靠取消挽回，但没必要真的反复排。
  function powerThrottle(action, now) {
    while (powerHits.length > 0 && now - powerHits[0] > 60000) powerHits.shift();
    powerHits.push(now);
    return powerHits.length > 8;
  }

  async function handlePower(request, response) {
    if (request.method !== 'POST') {
      sendJson(response, 405, { ok: false, error: 'method not allowed' });
      return;
    }

    let body;
    try {
      body = JSON.parse((await readBody(request, 16 * 1024)).toString('utf8'));
    } catch (error) {
      sendJson(response, 400, { ok: false, error: 'bad json' });
      return;
    }

    if (!body || typeof body.action !== 'string' || !POWER_ACTIONS.has(body.action)) {
      sendJson(response, 400, { ok: false, error: 'bad input: unsupported action' });
      return;
    }

    const delaySec = body.delaySec === undefined ? 60 : Number(body.delaySec);
    if (!Number.isFinite(delaySec) || delaySec < 0 || delaySec > 3600) {
      sendJson(response, 400, { ok: false, error: 'bad input: delaySec must be 0..3600' });
      return;
    }

    if (!helper.online) {
      sendJson(response, 503, { ok: false, error: 'host offline' });
      return;
    }

    const ua = String(request.headers['user-agent'] || '');
    const referer = String(request.headers.referer || '');
    const now = Date.now();
    const destructive = body.action === 'shutdown' || body.action === 'restart';
    if (destructive) {
      if (now - powerMemory.lastCancelAt < POWER_CANCEL_COOLDOWN_MS) {
        auditPower(request, { action: body.action, delaySec, ua, referer, result: 'blocked-after-cancel' });
        sendJson(response, 409, { ok: false, error: '刚刚取消过关机，冷却中：请 15 秒后再操作' });
        return;
      }
      const last = powerMemory.lastSchedule;
      if (last && last.action === body.action && now - last.at < POWER_DUPLICATE_MS) {
        auditPower(request, { action: body.action, delaySec, ua, referer, result: 'deduped' });
        sendJson(response, 200, { ok: true, pendingPower: last.pendingPower || null, deduped: true });
        return;
      }
    }
    if (powerThrottle(body.action, now)) {
      auditPower(request, { action: body.action, delaySec, ua, referer, result: 'throttled' });
      sendJson(response, 429, { ok: false, error: 'too many power requests, wait a minute' });
      return;
    }

    try {
      const result = await helper.power({ action: body.action, delaySec: Math.round(delaySec) });
      auditPower(request, {
        action: body.action,
        delaySec: Math.round(delaySec),
        ua,
        referer,
        result: result.status === 200 && result.json && result.json.ok === true ? 'ok' : 'helper-rejected',
        pending: result.json && result.json.pendingPower ? result.json.pendingPower : null
      });
      if (result.status !== 200 || !result.json || result.json.ok !== true) {
        sendJson(response, 502, {
          ok: false,
          error: result.json && result.json.error ? result.json.error : 'helper rejected power action'
        });
        return;
      }
      if (body.action === 'cancel') {
        powerMemory.lastCancelAt = Date.now();
        powerMemory.lastSchedule = null;
      } else if (destructive) {
        powerMemory.lastSchedule = { action: body.action, at: Date.now(), pendingPower: result.json.pendingPower || null };
      }
      const payload = { ok: true, pendingPower: result.json.pendingPower || null };
      if (body.action === 'cancel') payload.cancelled = result.json.cancelled === true;
      sendJson(response, 200, payload);
    } catch (error) {
      sendJson(response, 502, { ok: false, error: 'helper request failed' });
    }
  }

  async function handleEndpoints(request, response) {
    if (request.method !== 'GET') {
      sendJson(response, 405, { ok: false, error: 'method not allowed' });
      return;
    }
    const scheme = request.socket?.encrypted ? 'https' : 'http';
    const lan = lanUrls(config.port, scheme);
    // 局域网地址会随 DHCP 变，Tailscale 的 MagicDNS 名不会：一起下发，
    // 让平板 App 存下这个名字，换网段时自动回退，不必再手改 IP。
    let stable = null;
    try {
      stable = await identity.stableAddress(config.port);
    } catch (error) {
      stable = null;
    }
    sendJson(response, 200, {
      ok: true,
      lan,
      origin: lan.length > 0 ? lan[0].url : scheme + '://127.0.0.1:' + config.port,
      port: config.port,
      host: os.hostname(),
      dnsName: stable ? stable.dnsName : '',
      stable: stable ? stable.stable : '',
      stableList: stable ? stable.stableList : []
    });
  }

  const APK_PATH = path.join(require('./config').ROOT, 'native', 'dist', 'PalmConsole.apk');
let apkMeta = { stamp: 0, size: 0, sha256: '', builtAt: null, exists: false };

// 元数据按 mtime 缓存：APK 每次请求都重算 sha256 会把同步 IO 压在主线程上，
// 而安装包只在重编时变化，用 mtime+size 判定足够。
function apkInfo() {
  let stat;
  try {
    stat = fs.statSync(APK_PATH);
  } catch (error) {
    apkMeta = { stamp: 0, size: 0, sha256: '', builtAt: null, exists: false };
    return apkMeta;
  }
  if (apkMeta.exists && apkMeta.stamp === stat.mtimeMs && apkMeta.size === stat.size) return apkMeta;
  apkMeta = {
    stamp: stat.mtimeMs,
    size: stat.size,
    sha256: createHash('sha256').update(fs.readFileSync(APK_PATH)).digest('hex'),
    builtAt: new Date(stat.mtimeMs).toISOString(),
    exists: true
  };
  return apkMeta;
}

// 安装包下载故意免鉴权：口令忘了、会话过期时，用户仍然要能拿到新 App 自救。
// 只暴露这一个公开可分发的二进制，不含配置、口令或画面数据。
function handleUpdateInfo(request, response) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    sendJson(response, 405, { ok: false, error: 'method not allowed' });
    return;
  }
  const info = apkInfo();
  if (!info.exists) {
    sendJson(response, 404, { ok: false, error: 'apk not built' });
    return;
  }
  sendJson(response, 200, {
    ok: true,
    name: 'PalmConsole.apk',
    size: info.size,
    sha256: info.sha256,
    builtAt: info.builtAt,
    url: '/update.apk'
  });
}

function handleUpdateApk(request, response) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    sendJson(response, 405, { ok: false, error: 'method not allowed' });
    return;
  }
  const info = apkInfo();
  if (!info.exists) {
    sendJson(response, 404, { ok: false, error: 'apk not built' });
    return;
  }
  response.writeHead(200, {
    'Content-Type': 'application/vnd.android.package-archive',
    'Content-Length': String(info.size),
    'Content-Disposition': 'attachment; filename="PalmConsole.apk"',
    'Content-Encoding': 'identity',
    'Cache-Control': 'no-store',
    'X-Palm-Apk-Sha256': info.sha256
  });
  if (request.method === 'HEAD') {
    response.end();
    return;
  }
  const stream = fs.createReadStream(APK_PATH);
  stream.on('error', () => response.destroy());
  stream.pipe(response);
}

async function handleEvents(request, response, session) {
    if (request.method !== 'GET') {
      sendJson(response, 405, { ok: false, error: 'method not allowed' });
      return;
    }
    const state = await buildState();
    if (response.destroyed) return;
    if (!sessions.get(session)) {
      sendJson(response, 401, { ok: false, error: 'unauthorized' });
      return;
    }
    sse.attach(response, {
      screen: { w: state.screen.w, h: state.screen.h, scale: state.screen.scale },
      fps: state.screen.fps,
      quality: state.screen.quality
    }, session);
  }

  async function handle(request, response, url) {
    const pathname = url.pathname;

    if (pathname === '/healthz') {
      sendJson(response, 200, { ok: true });
      return true;
    }
    if (pathname === '/update.apk') {
      handleUpdateApk(request, response);
      return true;
    }
    if (pathname === '/update.json') {
      handleUpdateInfo(request, response);
      return true;
    }
    if (pathname.indexOf('/api/') !== 0) return false;

    if (pathname === '/api/login') {
      await handleLogin(request, response);
      return true;
    }
    if (pathname === '/api/logout') {
      if (request.method !== 'POST') {
        sendJson(response, 405, { ok: false, error: 'method not allowed' });
        return true;
      }
      // 只清浏览器 Cookie 不够：同一 token 若被复制走仍然有效，必须同时销毁服务端会话。
      const cookies = auth.parseCookies(request.headers.cookie);
      const token = cookies[auth.COOKIE_NAME];
      sessions.destroy(token);
      if (token) sse.closeSession(token);
      sendJson(response, 200, { ok: true }, { 'Set-Cookie': auth.clearCookie(request.socket?.encrypted === true) });
      return true;
    }

    const session = sessionOf(request);
    if (!session) {
      sendJson(response, 401, { ok: false, error: 'unauthorized' });
      return true;
    }

    switch (pathname) {
      case '/api/state':
        await handleState(request, response);
        return true;
      case '/api/screen.jpg':
        await handleScreen(request, response, url);
        return true;
      case '/api/input':
        await handleInput(request, response, session);
        return true;
      case '/api/power':
        await handlePower(request, response);
        return true;
      case '/api/endpoints':
        await handleEndpoints(request, response);
        return true;
      case '/api/events':
        await handleEvents(request, response, session);
        return true;
      default:
        sendJson(response, 404, { ok: false, error: 'not found' });
        return true;
    }
  }

  return { handle, buildState };
}

module.exports = { createRouter, clampCapture, checkInput };
