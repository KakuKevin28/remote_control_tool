'use strict';

// SSE 连接管理。一条全局 2 秒心跳给所有平板推同一份 state，避免每个连接各自打助手。

const KEEPALIVE_INTERVAL_MS = 2000;

function createSse(isSessionValid) {
  const clients = new Set();
  let timer = null;
  let lastOnline = true;
  let refreshing = false;

  function close(client) {
    clients.delete(client);
    client.response.destroy();
  }

  function prune() {
    for (const client of clients) {
      if (!isSessionValid(client.session)) close(client);
    }
  }

  function writeEvent(client, event, data) {
    if (client.response.destroyed || client.response.writableNeedDrain) return;
    const payload = 'event: ' + event + '\n' + 'data: ' + JSON.stringify(data) + '\n\n';
    try {
      client.response.write(payload);
    } catch (error) {
      close(client);
    }
  }

  function attach(response, hello, session) {
    response.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no'
    });
    // 浏览器自带重连，这里给一个短间隔，断网恢复更快。
    response.write('retry: 3000\n\n');

    const client = { response, session };
    clients.add(client);

    writeEvent(client, 'hello', hello);
    response.on('close', () => clients.delete(client));
    response.on('error', () => close(client));
  }

  function broadcast(event, data) {
    prune();
    for (const client of clients) writeEvent(client, event, data);
  }

  function closeSession(session) {
    for (const client of clients) {
      if (client.session === session) close(client);
    }
  }

  function start(buildState, intervalMs) {
    if (timer) return;
    const every = intervalMs || KEEPALIVE_INTERVAL_MS;
    timer = setInterval(async () => {
      prune();
      if (clients.size === 0 || refreshing) return;
      refreshing = true;
      try {
        const state = await buildState();
        broadcast('state', state);
        const online = state.host && state.host.online === true;
        if (!online && lastOnline) broadcast('error', { msg: 'host offline' });
        lastOnline = online;
      } catch (error) {
        console.error('[sse] 生成状态失败: ' + error.message);
      } finally {
        refreshing = false;
      }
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
    closeSession,
    closeInvalidSessions: prune,
    start,
    stop,
    size() {
      return clients.size;
    }
  };
}

module.exports = { createSse };
