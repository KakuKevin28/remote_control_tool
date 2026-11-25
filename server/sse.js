'use strict';

// SSE 连接管理。一条全局 2 秒心跳给所有平板推同一份 state，避免每个连接各自打助手。

const KEEPALIVE_INTERVAL_MS = 2000;

function createSse() {
  const clients = new Set();
  let timer = null;
  let lastOnline = true;

  function writeEvent(res, event, data) {
    const payload = 'event: ' + event + '\n' + 'data: ' + JSON.stringify(data) + '\n\n';
    try {
      res.write(payload);
    } catch (error) {
      clients.delete(res);
    }
  }

  function attach(request, response, hello) {
    response.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no'
    });
    // 浏览器自带重连，这里给一个短间隔，断网恢复更快。
    response.write('retry: 3000\n\n');

    const client = { response };
    clients.add(client);

    writeEvent(response, 'hello', hello);
    request.on('close', () => {
      clients.delete(client);
    });
    response.on('close', () => {
      clients.delete(client);
    });
  }

  function broadcast(event, data) {
    for (const client of Array.from(clients)) {
      writeEvent(client.response, event, data);
    }
  }

  function start(buildState, intervalMs) {
    if (timer) return;
    const every = intervalMs || KEEPALIVE_INTERVAL_MS;
    timer = setInterval(async () => {
      if (clients.size === 0) return;
      let state;
      try {
        state = await buildState();
      } catch (error) {
        console.error('[sse] 生成状态失败: ' + error.message);
        return;
      }
      broadcast('state', state);
      const online = state.host && state.host.online === true;
      if (!online && lastOnline) broadcast('error', { msg: 'host offline' });
      lastOnline = online;
    }, every);
    if (timer.unref) timer.unref();
  }

  function stop() {
    if (timer) clearInterval(timer);
    timer = null;
    for (const client of Array.from(clients)) {
      try {
        client.response.end();
      } catch (error) {
        // 连接已经断了，忽略。
      }
    }
    clients.clear();
  }

  return {
    attach,
    broadcast,
    start,
    stop,
    size() {
      return clients.size;
    }
  };
}

module.exports = { createSse };
