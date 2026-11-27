'use strict';

// 生成 scrypt 口令哈希写回 config.json；不要把明文口令留在任何地方。

const fs = require('node:fs');
const { load, save } = require('../server/config');
const { hashPassword } = require('../server/auth');

const password = process.argv[2] === '--stdin-base64'
  ? Buffer.from(fs.readFileSync(0, 'utf8').trim(), 'base64').toString('utf8')
  : process.argv[2];

if (!password) {
  console.error('用法: node scripts/set-password.js <口令>');
  process.exit(1);
}

if (password.length < 8) {
  console.warn('[palm] 口令短于 8 位，建议换成更长更难猜的。');
}

const { config, configPath } = load();
config.passwordHash = hashPassword(password);
save(config);

console.log('[palm] 口令已更新: ' + configPath);
console.log('[palm] 重启后端后新口令生效，原有会话同时失效。');
