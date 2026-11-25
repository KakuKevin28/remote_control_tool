'use strict';

// 入口：读配置、生成一次性助手令牌、拉起助手、起 HTTP 服务。
// 零依赖，只用 Node 标准库。

const http = require('node:http');
const path = require('node:path');
const crypto = require('node:crypto');

const { load, helperExe } = require('./config');
const auth = require('./auth');
const { Helper } = require('./helper');
const { createSse } = require('./sse');
const { createRouter } = require('./routes');
const { createStatic } = require('./static');

const { config, configPath, root } = load();

if (!config.passwordHash) {
  console.warn('[palm] 还没有设置口令。先运行: node scripts/set-password.js <口令>');
}

const helperToken = crypto.randomBytes(24).toString('hex');
const helper = new Helper({
  exePath: helperExe(config),
  port: config.helper.port,
  token: helperToken,
  root
});

const sessions = auth.createSessions({
  ttlMs: 30 * 24 * 60 * 60 * 1000,
  // 会话哈希落盘，后端重启后平板不用再输一次口令。
  filePath: path.join(root, 'data', 'sessions.json')
});
const limiter = auth.createLoginLimiter({ max: 5, lockMs: 5 * 60 * 1000 });
const sse = createSse();
const router = createRouter({ config, sessions, limiter, helper, sse });
const serveStatic = createStatic(path.join(root, 'public'));

function lanHint() {
  const interfaces = require('node:os').networkInterfaces();
  const urls = [];
  for (const name of Object.keys(interfaces)) {
    for (const info of interfaces[name] || []) {
      if (info.family !== 'IPv4' || info.internal) continue;
      urls.push('http://' + info.address + ':' + config.port);
    }
  }
  return urls;
}

helper.start();
sse.start(router.buildState, 2000);

const server = http.createServer(async (request, response) => {
  let url;
  try {
    url = new URL(request.url || '/', 'http://localhost');
  } catch (error) {
    response.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    response.end('bad request');
    return;
  }

  try {
    const handled = await router.handle(request, response, url);
    if (handled) return;
    await serveStatic(request, response, url.pathname);
  } catch (error) {
    console.error('[http] ' + request.method + ' ' + url.pathname + ' 处理失败: ' + (error.stack || error.message));
    if (!response.headersSent) {
      const body = Buffer.from(JSON.stringify({ ok: false, error: 'internal error' }), 'utf8');
      response.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': body.length });
      response.end(body);
    } else {
      response.end();
    }
  }
});

server.on('error', (error) => {
  console.error('[server] 监听失败: ' + error.message);
  process.exit(1);
});

server.listen(config.port, config.bindHost, () => {
  const urls = lanHint();
  console.log('[palm] 后端已启动，配置: ' + configPath);
  console.log('[palm] 本机访问: http://127.0.0.1:' + config.port);
  for (const url of urls) console.log('[palm] 局域网访问: ' + url);
  if (!config.passwordHash) console.warn('[palm] 警告: 口令未设置，登录页暂时无法登录');
});

let closing = false;
async function shutdown(signal) {
  if (closing) return;
  closing = true;
  console.log('[palm] 收到 ' + signal + '，正在退出');
  sse.stop();
  server.close();
  await helper.stop();
  process.exit(0);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

// 守护进程不该因为一次意外就消失；记录后继续跑，避免平板那边直接失联。
process.on('uncaughtException', (error) => {
  console.error('[palm] 未捕获异常: ' + (error.stack || error.message));
});
