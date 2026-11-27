'use strict';

// 原生助手看护：拉起进程、等 PALM-READY、崩溃重启、代理 HTTP 请求。
// 助手只监听 127.0.0.1，令牌只在本进程内存与命令行里出现，不进日志。

const { spawn } = require('node:child_process');
const http = require('node:http');

const RESTART_DELAY_MS = 3000;
const RETRY_AFTER_GIVE_UP_MS = 60000;
const MAX_CONSECUTIVE_FAILURES = 5;
const PREPARE_TIMEOUT_MS = 30000;
const HEALTH_FAILURE_LIMIT = 3;

class Helper {
  constructor(options) {
    this.exePath = options.exePath;
    this.port = options.port;
    this.token = options.token;
    this.root = options.root;
    this.desktopEnv = options.desktopEnv;
    this.onPasswordChanged = options.onPasswordChanged;
    this.onTrayExit = options.onTrayExit;

    this.child = null;
    this.ready = false;
    this.latencyMs = null;
    this.inputLease = false;
    this.touchInput = false;
    this.error = null;
    this.failures = 0;
    this.stopping = false;
    this.name = null;

    this.restartTimer = null;
    this.pingTimer = null;
    this.pingChild = null;
    this.healthFailures = 0;
    this.readyTimer = null;
    this.spawnError = null;
    this.starting = false;

    this.systemCache = { at: 0, value: null };
    this.displayCache = { at: 0, value: null };
  }

  get online() {
    return this.ready;
  }

  state() {
    return {
      online: this.ready,
      name: this.name,
      latencyMs: this.latencyMs,
      inputLease: this.inputLease,
      touchInput: this.ready && this.touchInput,
      error: this.error
    };
  }

  start() {
    if (this.stopping || this.child || this.starting) return;
    this.starting = true;
    this.spawnError = null;

    let child;
    try {
      child = spawn(this.exePath, ['--port', String(this.port), '--token', this.token], {
        cwd: this.root,
        windowsHide: true,
        env: { ...process.env, ...this.desktopEnv },
        stdio: ['ignore', 'pipe', 'pipe']
      });
    } catch (error) {
      this.starting = false;
      this.onFailure('无法启动助手: ' + error.message);
      return;
    }

    this.child = child;
    this.inputLease = false;
    this.touchInput = false;
    this.healthFailures = 0;
    this.starting = false;
    this.systemCache = { at: 0, value: null };
    this.displayCache = { at: 0, value: null };

    // 助手启动到监听之间有几十毫秒，超过 30 秒还没 PALM-READY 就当失败重来。
    const prepareTimer = setTimeout(() => {
      if (!this.ready && this.child === child) {
        console.error('[helper] 30 秒内没有收到 PALM-READY，重启助手');
        child.kill();
      }
    }, PREPARE_TIMEOUT_MS);

    let buffer = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      buffer += chunk;
      let index = buffer.indexOf('\n');
      while (index >= 0) {
        const line = buffer.slice(0, index).replace(/\r$/, '');
        buffer = buffer.slice(index + 1);
        if (line.trim() && this.child === child && !this.stopping && !child.killed) this.onStdoutLine(line);
        index = buffer.indexOf('\n');
      }
      if (buffer.length > 8192) buffer = buffer.slice(-1024);
    });

    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      for (const line of String(chunk).split(/\r?\n/)) {
        if (line.trim()) console.error('[helper:stderr] ' + line);
      }
    });

    child.on('error', (error) => {
      this.spawnError = error.message;
      console.error('[helper] 进程错误: ' + error.message);
    });

    child.on('close', (code) => {
      clearTimeout(prepareTimer);
      if (this.child !== child) return;
      this.child = null;
      this.pingChild = null;
      this.ready = false;
      this.latencyMs = null;
      this.stopPing();
      if (this.readyTimer) {
        clearTimeout(this.readyTimer);
        this.readyTimer = null;
      }
      if (this.stopping) return;
      this.onFailure(this.spawnError || '助手进程退出' + (code == null ? '' : '（exit ' + code + '）'));
    });
  }

  onStdoutLine(line) {
    if (line === 'PALM-TRAY-EXIT') {
      this.onTrayExit?.();
      return;
    }
    if (line === 'PALM-PASSWORD-CHANGED') {
      this.onPasswordChanged?.();
      return;
    }
    if (line.indexOf('PALM-READY') === 0) {
      this.ready = true;
      this.error = null;
      this.latencyMs = null;
      this.onReady();
      return;
    }
    console.log('[helper] ' + line);
  }

  onReady() {
    console.log('[helper] 助手已就绪，端口 ' + this.port);
    this.ping();
    this.startPing();
  }

  onFailure(message) {
    this.error = message;
    this.failures += 1;
    console.error('[helper] ' + message + '，连续失败 ' + this.failures + ' 次');

    if (this.failures >= MAX_CONSECUTIVE_FAILURES) {
      this.error = '助手连续 ' + MAX_CONSECUTIVE_FAILURES + ' 次启动失败，已标记离线';
      console.error('[helper] 连续失败达到上限，60 秒后再试；请检查 native/dist/PalmHost.exe 是否存在');
      this.scheduleRestart(RETRY_AFTER_GIVE_UP_MS, true);
      return;
    }
    this.scheduleRestart(RESTART_DELAY_MS, false);
  }

  scheduleRestart(delayMs, resetFailures) {
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      if (resetFailures) this.failures = 0;
      this.start();
    }, delayMs);
  }

  startPing() {
    this.stopPing();
    this.pingTimer = setInterval(() => {
      this.ping();
    }, 2000);
    if (this.pingTimer.unref) this.pingTimer.unref();
  }

  stopPing() {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  async ping() {
    const child = this.child;
    if (!child || this.stopping || this.pingChild === child || child.killed) return;
    if (this.healthFailures >= HEALTH_FAILURE_LIMIT) {
      this.restartUnhealthy(child);
      return;
    }
    if (!this.ready) return;

    this.pingChild = child;
    const startedAt = Date.now();
    try {
      const response = await this.requestJson('/health', { timeoutMs: 2000 });
      if (response.status !== 200 || response.json?.ok !== true) throw new Error('invalid health response');
      if (this.child !== child || this.stopping) return;
      this.latencyMs = Date.now() - startedAt;
      this.inputLease = response.json.inputLease === true;
      this.touchInput = response.json.touchInput === true && this.inputLease;
      this.healthFailures = 0;
      if (!this.readyTimer) {
        this.readyTimer = setTimeout(() => {
          if (this.child === child && this.healthFailures === 0) this.failures = 0;
          this.readyTimer = null;
        }, 10000);
      }
    } catch {
      if (this.child !== child || this.stopping) return;
      this.latencyMs = null;
      if (this.readyTimer) clearTimeout(this.readyTimer);
      this.readyTimer = null;
      this.healthFailures += 1;
      if (this.healthFailures >= HEALTH_FAILURE_LIMIT) this.restartUnhealthy(child);
    } finally {
      if (this.pingChild === child) this.pingChild = null;
    }
  }

  restartUnhealthy(child) {
    this.ready = false;
    this.error = '助手健康检查连续失败，正在重启';
    this.spawnError = this.error;
    try {
      if (!child.kill()) console.warn('[helper] 未能结束无响应的助手，将重试');
    } catch (error) {
      console.warn('[helper] 结束无响应的助手失败: ' + error.message);
    }
  }

  async system() {
    if (!this.ready) return null;
    const cached = this.systemCache;
    if (cached.value && Date.now() - cached.at < 1000) return cached.value;
    try {
      const response = await this.requestJson('/system', { timeoutMs: 3000 });
      if (response.status !== 200 || !response.json || response.json.ok !== true) return cached.value;
      this.systemCache = { at: Date.now(), value: response.json };
      if (typeof response.json.hostName === 'string' && response.json.hostName) {
        this.name = response.json.hostName;
      }
      return response.json;
    } catch (error) {
      return cached.value;
    }
  }

  async display() {
    if (!this.ready) return null;
    const cached = this.displayCache;
    if (cached.value && Date.now() - cached.at < 5000) return cached.value;
    try {
      const response = await this.requestJson('/display', { timeoutMs: 3000 });
      if (response.status !== 200 || !response.json || response.json.ok !== true) return cached.value;
      this.displayCache = { at: Date.now(), value: response.json };
      return response.json;
    } catch (error) {
      return null;
    }
  }

  async screen(width, quality) {
    if (!this.ready) return null;
    return this.request('/screen?w=' + encodeURIComponent(width) + '&q=' + encodeURIComponent(quality), {
      timeoutMs: 6000
    });
  }

  async input(message, controller) {
    return this.requestJson('/input', {
      method: 'POST',
      headers: { 'X-Palm-Controller': controller },
      json: message,
      timeoutMs: 3000
    });
  }

  async power(payload) {
    const result = await this.requestJson('/power', {
      method: 'POST',
      json: payload,
      timeoutMs: 12000
    });
    this.systemCache = { at: 0, value: null };
    return result;
  }

  request(pathname, options) {
    const settings = options || {};
    return new Promise((resolve, reject) => {
      const request = http.request(
        {
          host: '127.0.0.1',
          port: this.port,
          path: pathname,
          method: settings.method || 'GET',
          headers: Object.assign({ 'X-Palm-Token': this.token }, settings.headers || {}),
          timeout: settings.timeoutMs || 3000
        },
        (response) => {
          const chunks = [];
          response.on('data', (chunk) => chunks.push(chunk));
          response.on('error', reject);
          response.on('end', () => {
            resolve({
              status: response.statusCode || 0,
              headers: response.headers,
              body: Buffer.concat(chunks)
            });
          });
        }
      );

      request.on('timeout', () => request.destroy(new Error('助手请求超时')));
      request.on('error', reject);
      if (settings.json !== undefined) {
        const payload = Buffer.from(JSON.stringify(settings.json), 'utf8');
        request.setHeader('Content-Type', 'application/json');
        request.setHeader('Content-Length', payload.length);
        request.end(payload);
      } else {
        request.end();
      }
    });
  }

  async requestJson(pathname, options) {
    const response = await this.request(pathname, options);
    let json = null;
    if (response.body.length > 0) {
      try {
        json = JSON.parse(response.body.toString('utf8'));
      } catch (error) {
        json = null;
      }
    }
    return { status: response.status, headers: response.headers, json };
  }

  async stop() {
    this.stopping = true;
    if (this.ready && this.inputLease) {
      try {
        await this.requestJson('/input/release-all', { method: 'POST', timeoutMs: 1000 });
      } catch (error) {
        console.warn('[helper] 退出前释放输入失败: ' + error.message);
      }
    }
    this.stopPing();
    if (this.readyTimer) clearTimeout(this.readyTimer);
    this.readyTimer = null;
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.restartTimer = null;
    const child = this.child;
    this.child = null;
    this.ready = false;
    if (!child) return;
    await new Promise((resolve) => {
      const done = () => resolve();
      child.once('close', done);
      try {
        child.kill();
      } catch (error) {
        resolve();
      }
      setTimeout(done, 1500);
    });
  }
}

module.exports = { Helper };
