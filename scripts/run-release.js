'use strict';

const path = require('node:path');

const release = process.argv[2];
if (!/^[a-f0-9]{32}$/.test(release || '')) {
  throw new Error('无效的 Palm Console 版本编号');
}

const root = path.resolve(__dirname, '..');
process.env.PALM_CONFIG = path.join(root, 'config.json');
process.env.PALM_DATA_DIR = path.join(root, 'data');
require(path.join(root, 'data', 'releases', release, 'server', 'server.js'));
