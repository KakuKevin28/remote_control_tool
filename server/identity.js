"use strict";

/**
 * 这台电脑的"永久地址"。
 *
 * 局域网地址（192.168.x.x:8787）由路由器 DHCP 分配，换网段、换路由器、重装系统都会变，
 * 平板每次都要手改 IP——这是"总换地址"的根源。真正跟着机器走而不是跟着 IP 走的是
 * Tailscale 的 MagicDNS 名（<机器名>.<网络名>.ts.net）：节点不变，名字就不变。
 *
 * 这里把该名字读出来，交给网页和 App 使用。读不到（没装 Tailscale、后台没起来、
 * 命令超时）一律返回空结果，绝不影响主流程。
 */

const { execFile } = require("node:child_process");
const fs = require("node:fs");

const TTL_MS = 60 * 1000;
const EXEC_TIMEOUT_MS = 2500;
const WINDOWS_PATHS = [
  "C:\\Program Files\\Tailscale\\tailscale.exe",
  "C:\\Program Files (x86)\\Tailscale\\tailscale.exe",
];

let exePath;
let cache = { at: 0, value: null, pending: null };

/** 找 tailscale.exe：环境变量优先，其次 PATH 里的命令名，最后 Windows 默认安装路径。 */
function findExe() {
  if (exePath !== undefined) {
    return exePath;
  }
  const fromEnv = process.env.PALM_TAILSCALE_EXE;
  if (fromEnv && fs.existsSync(fromEnv)) {
    exePath = fromEnv;
    return exePath;
  }
  // 交给系统在 PATH 里找；找不到时 execFile 会报 ENOENT，下面按失败处理。
  if (process.platform === "win32") {
    for (const candidate of WINDOWS_PATHS) {
      if (fs.existsSync(candidate)) {
        exePath = candidate;
        return exePath;
      }
    }
  }
  exePath = "tailscale";
  return exePath;
}

function run(args) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (value) => {
      if (done) {
        return;
      }
      done = true;
      resolve(value);
    };
    let child;
    try {
      child = execFile(findExe(), args, { timeout: EXEC_TIMEOUT_MS, windowsHide: true, maxBuffer: 1024 * 1024 }, (error, stdout) => {
        if (error) {
          finish(null);
          return;
        }
        finish(typeof stdout === "string" ? stdout : "");
      });
    } catch (error) {
      finish(null);
      return;
    }
    child.on("error", () => finish(null));
  });
}

function parseStatus(raw) {
  if (!raw) {
    return null;
  }
  let data;
  try {
    data = JSON.parse(raw);
  } catch (error) {
    return null;
  }
  const self = data && data.Self;
  if (!self) {
    return null;
  }
  const dnsName = typeof self.DNSName === "string" ? self.DNSName.replace(/\.$/, "") : "";
  return {
    dnsName,
    running: data.BackendState === "Running",
    online: Boolean(self.Online),
  };
}

/** 判断 tailscale serve 是否已经把 443 反代到本机这个端口（决定能不能用 https://名字）。 */
function parseServe(raw, port) {
  if (!raw || !raw.trim()) {
    return false;
  }
  const target = /(?:127\.0\.0\.1|localhost|\[::1\]):(\d+)/g;
  let match;
  while ((match = target.exec(raw)) !== null) {
    if (Number(match[1]) === Number(port)) {
      return true;
    }
  }
  return false;
}

async function probe(port) {
  const status = parseStatus(await run(["status", "--json"]));
  if (!status || !status.dnsName) {
    return null;
  }
  const serveHttps = parseServe(await run(["serve", "status"]), port);
  const httpsUrl = "https://" + status.dnsName + "/";
  const directUrl = "http://" + status.dnsName + ":" + port + "/";
  const stable = serveHttps ? httpsUrl : directUrl;
  const stableList = serveHttps ? [httpsUrl, directUrl] : [directUrl, httpsUrl];
  return {
    dnsName: status.dnsName,
    running: status.running,
    https: serveHttps,
    stable,
    stableList,
  };
}

/**
 * 取永久地址；1 分钟内复用上次结果避免反复起进程。
 * 返回 {dnsName, stable, stableList, https} 或 null。
 */
function stableAddress(port) {
  const now = Date.now();
  if (cache.value && now - cache.at < TTL_MS) {
    return Promise.resolve(cache.value);
  }
  if (cache.pending) {
    return cache.pending;
  }
  cache.pending = probe(port)
    .then((value) => {
      cache = { at: Date.now(), value: value || null, pending: null };
      return cache.value;
    })
    .catch(() => {
      cache = { at: Date.now(), value: null, pending: null };
      return null;
    });
  return cache.pending;
}

/** 启动时预热一次，顺带写一条日志方便排查（失败静默）。 */
function warm(port, log) {
  stableAddress(port).then((value) => {
    if (!log) {
      return;
    }
    if (value) {
      log("永久地址：" + value.stable + (value.https ? "（Tailscale Serve 已接管 443）" : "（直连端口，未开 Serve）"));
    } else {
      log("永久地址：未检测到 Tailscale，只用局域网地址");
    }
  });
}

module.exports = { stableAddress, warm, findExe };
