'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  hashPassword,
  verifyPassword,
  createLoginLimiter,
  createSessions,
  parseCookies,
  sessionCookie
} = require('../server/auth');

test('scrypt 哈希格式正确且能校验', () => {
  const hash = hashPassword('test123');
  assert.match(hash, /^scrypt\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
  assert.equal(verifyPassword('test123', hash), true);
  assert.equal(verifyPassword('test124', hash), false);
});

test('每次生成的盐不同', () => {
  assert.notEqual(hashPassword('same'), hashPassword('same'));
});

test('坏掉的哈希只会返回 false，不抛异常', () => {
  assert.equal(verifyPassword('x', ''), false);
  assert.equal(verifyPassword('x', 'plain-text'), false);
  assert.equal(verifyPassword('x', 'scrypt$zz$zz'), false);
  assert.equal(verifyPassword('x', null), false);
});

test('连续 5 次失败后锁定，第 6 次拒绝', () => {
  let now = 1000000;
  const limiter = createLoginLimiter({ max: 5, lockMs: 300000, now: () => now });

  for (let attempt = 1; attempt <= 4; attempt += 1) {
    assert.equal(limiter.check('192.168.1.10').allowed, true);
    limiter.fail('192.168.1.10');
  }
  assert.equal(limiter.check('192.168.1.10').allowed, true);
  const result = limiter.fail('192.168.1.10');
  assert.equal(result.locked, true);

  const blocked = limiter.check('192.168.1.10');
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSec > 0);

  // 别的 IP 不受影响
  assert.equal(limiter.check('192.168.1.11').allowed, true);

  // 过了锁定期自动解锁
  now += 300001;
  assert.equal(limiter.check('192.168.1.10').allowed, true);
});

test('登录成功后失败计数清零', () => {
  const limiter = createLoginLimiter({ max: 5, lockMs: 300000 });
  limiter.fail('10.0.0.2');
  limiter.succeed('10.0.0.2');
  assert.equal(limiter.check('10.0.0.2').remaining, 5);
});

test('会话 token 可创建、校验、销毁', () => {
  const sessions = createSessions({ ttlMs: 60000 });
  const token = sessions.create();
  assert.equal(sessions.get(token), token);
  sessions.destroy(token);
  assert.equal(sessions.get(token), null);
});

test('Cookie 头解析', () => {
  const parsed = parseCookies('palm_sid=abc%3D; other=1');
  assert.equal(parsed.palm_sid, 'abc=');
  assert.equal(parsed.other, '1');
});

test('会话落盘后重启仍有效，且文件里没有原始 token', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'palm-auth-'));
  const file = path.join(dir, 'sessions.json');
  try {
    const first = createSessions({ ttlMs: 60000, filePath: file });
    const token = first.create();
    const raw = fs.readFileSync(file, 'utf8');
    assert.ok(!raw.includes(token), '会话文件不应保存原始 token');
    assert.match(raw, /"sessions"/);

    const second = createSessions({ ttlMs: 60000, filePath: file });
    assert.equal(second.get(token), token);

    second.destroy(token);
    const third = createSessions({ ttlMs: 60000, filePath: file });
    assert.equal(third.get(token), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('会话文件带 BOM 也能读取', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'palm-auth-'));
  const file = path.join(dir, 'sessions.json');
  try {
    const first = createSessions({ ttlMs: 60000, filePath: file });
    const token = first.create();
    const raw = fs.readFileSync(file, 'utf8');
    fs.writeFileSync(file, '\uFEFF' + raw, 'utf8');

    const second = createSessions({ ttlMs: 60000, filePath: file });
    assert.equal(second.get(token), token);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('会话按各自的 TTL 过期，过期后从文件里清掉', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'palm-auth-'));
  const file = path.join(dir, 'sessions.json');
  let now = 1000000;
  try {
    const first = createSessions({ ttlMs: 60000, filePath: file, now: () => now });
    const short = first.create(1000);
    const long = first.create(60000);
    now += 1001;
    assert.equal(first.get(short), null);
    assert.equal(first.get(long), long);

    const second = createSessions({ ttlMs: 60000, filePath: file, now: () => now });
    assert.equal(second.get(long), long);
    assert.equal(second.get(short), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('勾选记住时长 Cookie 带 Max-Age，不勾选只保留浏览器会话', () => {
  const remembered = sessionCookie('abc', 3600, true);
  assert.match(remembered, /Max-Age=3600/);
  assert.match(remembered, /HttpOnly/);
  const brief = sessionCookie('abc', 3600, false);
  assert.ok(!brief.includes('Max-Age'));
});
