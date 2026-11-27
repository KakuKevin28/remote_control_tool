'use strict';

// 配置读取与保存。config.json 不入库，缺失时用内置默认值继续跑，
// 这样用户先起服务再设口令也不会崩。

const fs = require('node:fs');
const { randomUUID } = require('node:crypto');
const path = require('node:path');

const { clampFps, FPS } = require('./capture-tiers');

const ROOT = path.resolve(__dirname, '..');
const CONFIG_PATH = process.env.PALM_CONFIG
  ? path.resolve(process.env.PALM_CONFIG)
  : path.join(ROOT, 'config.json');

const DATA_DIR = process.env.PALM_DATA_DIR ? path.resolve(process.env.PALM_DATA_DIR) : path.join(ROOT, 'data');

const DEFAULTS = Object.freeze({
  port: 8787,
  bindHost: '0.0.0.0',
  passwordHash: '',
  helper: { exePath: 'native/dist/PalmHost.exe', port: 8731 },
  capture: { width: 1920, quality: 70, fps: FPS.fallback }
});

function positiveInt(value, fallback) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function load() {
  let raw = null;
  try {
    // Windows 编辑器可能加 BOM，JSON.parse 不认，先去掉
    raw = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8').replace(/^\uFEFF/, ''));
  } catch (error) {
    if (error.code !== 'ENOENT') {
      console.error('[config] 读取 ' + CONFIG_PATH + ' 失败，改用默认配置: ' + error.message);
    }
    raw = null;
  }

  const source = raw && typeof raw === 'object' ? raw : {};
  const config = {
    port: positiveInt(source.port, DEFAULTS.port),
    bindHost: typeof source.bindHost === 'string' && source.bindHost ? source.bindHost : DEFAULTS.bindHost,
    passwordHash: typeof source.passwordHash === 'string' ? source.passwordHash : DEFAULTS.passwordHash,
    tls: source.tls ?? null,
    helper: Object.assign({}, DEFAULTS.helper, source.helper && typeof source.helper === 'object' ? source.helper : {}),
    capture: Object.assign({}, DEFAULTS.capture, source.capture && typeof source.capture === 'object' ? source.capture : {})
  };

  config.helper.port = positiveInt(config.helper.port, DEFAULTS.helper.port);
  config.capture.width = positiveInt(config.capture.width, DEFAULTS.capture.width);
  config.capture.quality = positiveInt(config.capture.quality, DEFAULTS.capture.quality);
  // 目标帧率：缺省/非法回落 24，越界夹到 5–30
  config.capture.fps = clampFps(config.capture.fps);

  return { config, configPath: CONFIG_PATH, root: ROOT, dataDir: DATA_DIR };
}

function save(config) {
  const temporary = CONFIG_PATH + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(temporary, JSON.stringify(config, null, 2) + '\n', { flag: 'wx' });
    fs.renameSync(temporary, CONFIG_PATH);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

function helperExe(config) {
  return path.resolve(ROOT, config.helper.exePath);
}

module.exports = { ROOT, CONFIG_PATH, DEFAULTS, load, save, helperExe };
