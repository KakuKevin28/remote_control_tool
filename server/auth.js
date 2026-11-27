'use strict';

// 口令哈希、会话与登录失败限速。全部基于 node:crypto，没有第三方依赖。

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const KEY_LENGTH = 64;
const COOKIE_NAME = 'palm_sid';
const DEFAULT_TTL_MS = 30 * 24 * 60 * 60 * 1000;

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(password), salt, KEY_LENGTH, SCRYPT);
  return 'scrypt$' + salt.toString('hex') + '$' + hash.toString('hex');
}

// 任何解析失败都按「口令错误」处理，不把异常抛给登录接口。
function verifyPassword(password, stored) {
  if (typeof stored !== 'string') return false;
  const parts = stored.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;

  let salt;
  let expected;
  try {
    salt = Buffer.from(parts[1], 'hex');
    expected = Buffer.from(parts[2], 'hex');
  } catch (error) {
    return false;
  }
  if (salt.length === 0 || expected.length === 0) return false;

  let actual;
  try {
    actual = crypto.scryptSync(String(password), salt, expected.length, SCRYPT);
  } catch (error) {
    return false;
  }
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

function createSessions(options) {
  const ttlMs = (options && options.ttlMs) || DEFAULT_TTL_MS;
  const filePath = options && typeof options.filePath === 'string' ? options.filePath : '';
  const now = (options && options.now) || Date.now;
  const sessions = new Map();
  const digestCredential = (hash) => crypto.createHash('sha256').update(hash || '').digest('hex');
  let credentialTag = digestCredential(options?.passwordHash);

  // 落盘的只是 token 的 SHA-256，拿到会话文件也还原不出 Cookie 里的原值。
  function tokenKey(token) {
    return crypto.createHash('sha256').update(String(token)).digest('hex');
  }

  function save() {
    if (!filePath) return;
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      const stored = Object.create(null);
      for (const [key, expiresAt] of sessions) stored[key] = expiresAt;
      const tmp = filePath + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify({ version: 2, credentialTag, sessions: stored }), 'utf8');
      fs.renameSync(tmp, filePath);
    } catch (error) {
      console.warn('[auth] 会话文件写入失败: ' + error.message);
    }
  }

  function load() {
    if (!filePath) return;
    let parsed;
    try {
      // Windows 编辑器可能加 BOM，JSON.parse 不认，先去掉
      parsed = JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
    } catch (error) {
      if (error.code !== 'ENOENT') console.warn('[auth] 会话文件读取失败: ' + error.message);
      return;
    }
    // 旧格式没有口令版本，无法确定其中的会话在轮换前还是轮换后签发。
    if (parsed?.version !== 2 || parsed.credentialTag !== credentialTag) {
      save();
      return;
    }
    const stored = parsed.sessions;
    if (!stored || typeof stored !== 'object') return;
    const current = now();
    for (const key of Object.keys(stored)) {
      const expiresAt = Number(stored[key]);
      if (/^[0-9a-f]{64}$/.test(key) && Number.isFinite(expiresAt) && expiresAt > current) {
        sessions.set(key, expiresAt);
      }
    }
  }

  function prune() {
    const current = now();
    let changed = false;
    for (const [key, expiresAt] of sessions) {
      if (expiresAt <= current) {
        sessions.delete(key);
        changed = true;
      }
    }
    if (changed) save();
  }

  load();
  prune();

  return {
    create(lifetimeMs) {
      const token = crypto.randomBytes(32).toString('hex');
      const lifetime = Number(lifetimeMs) > 0 ? Number(lifetimeMs) : ttlMs;
      sessions.set(tokenKey(token), now() + lifetime);
      save();
      return token;
    },
    get(token) {
      if (typeof token !== 'string' || !token) return null;
      const key = tokenKey(token);
      const expiresAt = sessions.get(key);
      if (!expiresAt) return null;
      if (expiresAt <= now()) {
        sessions.delete(key);
        save();
        return null;
      }
      return token;
    },
    destroy(token) {
      if (typeof token !== 'string' || !token) return;
      if (sessions.delete(tokenKey(token))) save();
    },
    updatePassword(hash) {
      const nextTag = digestCredential(hash);
      if (nextTag === credentialTag) return;
      credentialTag = nextTag;
      sessions.clear();
      save();
    },
    size() {
      prune();
      return sessions.size;
    },
    ttlSeconds() {
      return Math.floor(ttlMs / 1000);
    }
  };
}

// 连续失败 max 次后锁 lockMs 毫秒；窗口从最后一次失败算起。
function createLoginLimiter(options) {
  const max = (options && options.max) || 5;
  const lockMs = (options && options.lockMs) || 5 * 60 * 1000;
  const now = (options && options.now) || Date.now;
  const entries = new Map();

  function entryFor(ip) {
    let entry = entries.get(ip);
    if (!entry) {
      entry = { failures: 0, lockedUntil: 0 };
      entries.set(ip, entry);
    }
    return entry;
  }

  function remaining(entry) {
    return Math.max(0, max - entry.failures);
  }

  return {
    check(ip) {
      const entry = entryFor(ip);
      const current = now();
      if (entry.lockedUntil > current) {
        return {
          allowed: false,
          retryAfterSec: Math.ceil((entry.lockedUntil - current) / 1000),
          remaining: 0
        };
      }
      if (entry.lockedUntil !== 0) {
        entry.lockedUntil = 0;
        entry.failures = 0;
      }
      return { allowed: true, retryAfterSec: 0, remaining: remaining(entry) };
    },
    fail(ip) {
      const entry = entryFor(ip);
      entry.failures += 1;
      if (entry.failures >= max) {
        entry.lockedUntil = now() + lockMs;
        entry.failures = 0;
        return { locked: true, retryAfterSec: Math.ceil(lockMs / 1000), remaining: 0 };
      }
      return { locked: false, retryAfterSec: 0, remaining: remaining(entry) };
    },
    succeed(ip) {
      entries.delete(ip);
    },
    clear() {
      entries.clear();
    }
  };
}

function parseCookies(header) {
  const out = Object.create(null);
  if (typeof header !== 'string' || !header) return out;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    const key = part.slice(0, index).trim();
    if (!key) continue;
    const value = part.slice(index + 1).trim();
    try {
      out[key] = decodeURIComponent(value);
    } catch (error) {
      out[key] = value;
    }
  }
  return out;
}

function sessionCookie(token, ttlSeconds, persistent, secure) {
  var cookie = COOKIE_NAME + '=' + token + '; HttpOnly; SameSite=Lax; Path=/';
  // 不勾“记住”时不下发 Max-Age，浏览器关掉即失效；服务端仍保留 12 小时。
  if (persistent !== false) cookie += '; Max-Age=' + ttlSeconds;
  return secure ? cookie + '; Secure' : cookie;
}

function clearCookie(secure) {
  return sessionCookie('', 0, true, secure);
}

module.exports = {
  COOKIE_NAME,
  hashPassword,
  verifyPassword,
  createSessions,
  createLoginLimiter,
  parseCookies,
  sessionCookie,
  clearCookie
};
