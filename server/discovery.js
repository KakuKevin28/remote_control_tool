'use strict';

// 局域网自动发现：平板不知道该连哪个 IP 时，向 UDP 8788 广播一句探测，
// 这里回一句“我在哪、用哪个端口”。只读回包，不含口令，也不接受任何控制指令。
//
// 为什么需要它：电脑的局域网地址由路由器 DHCP 分配，换网段或续租都会变
// （192.168.1.100 -> 192.168.3.16 就发生过一次）。把 IP 写死在平板上，
// 地址一漂平板就永远连不上；让平板每次现问，才谈得上永久。

const dgram = require('node:dgram');
const os = require('node:os');

const DISCOVERY_PORT = 8788;
const PROBE = 'PALM-DISCOVER/1';

function lanAddresses() {
  const addresses = [];
  const interfaces = os.networkInterfaces();
  for (const name of Object.keys(interfaces)) {
    for (const info of interfaces[name] || []) {
      if (info.family !== 'IPv4' || info.internal) continue;
      addresses.push(info.address);
    }
  }
  return addresses;
}

// 只认两种探测：纯文本标记，或 {"palm":"discover"} 的 JSON（方便命令行手测）
function isProbe(message) {
  const text = message.toString('utf8').trim();
  if (!text) return false;
  if (text === PROBE) return true;
  try {
    const parsed = JSON.parse(text);
    return Boolean(parsed) && parsed.palm === 'discover';
  } catch (error) {
    return false;
  }
}

function createDiscovery({ port = DISCOVERY_PORT, httpPort, scheme = 'http', log = console.log }) {
  let socket = null;
  let stopped = false;

  function answer(rinfo) {
    if (!socket) return;
    const payload = Buffer.from(JSON.stringify({
      palm: 'console',
      v: 1,
      port: httpPort,
      scheme,
      app: '?app=1',
      host: os.hostname(),
      addresses: lanAddresses()
    }), 'utf8');
    socket.send(payload, 0, payload.length, rinfo.port, rinfo.address, (error) => {
      if (error) log('[discovery] 回包失败 ' + rinfo.address + ': ' + error.message);
    });
  }

  return {
    start() {
      if (socket || stopped) return;
      // 不能用 reuseAddr：那会让同一台机器上的第二个实例（例如测试实例、残留的孤儿进程）
      // 也绑上 8788 并抢先应答，把平板带到错误的端口上。独占绑定才能保证只有一个声音。
      const s = dgram.createSocket({ type: 'udp4' });
      socket = s;
      s.on('error', (error) => {
        // 端口被占用不该拖垮整个后端起不来：发现功能关掉，手填地址照样能用
        log('[discovery] UDP ' + port + ' 不可用（' + error.message + '），自动发现已关闭');
        try { s.close(); } catch (ignored) { /* 已经关闭 */ }
        socket = null;
      });
      s.on('message', (message, rinfo) => {
        if (isProbe(message)) answer(rinfo);
      });
      s.bind(port, '0.0.0.0', () => {
        try { s.setBroadcast(true); } catch (error) { /* 只收不回也不影响 */ }
        log('[discovery] 自动发现在 UDP ' + port + ' 就绪');
      });
    },
    stop() {
      stopped = true;
      const s = socket;
      socket = null;
      if (!s) return;
      try { s.close(); } catch (ignored) { /* 已经关闭 */ }
    }
  };
}

module.exports = { createDiscovery, DISCOVERY_PORT };
