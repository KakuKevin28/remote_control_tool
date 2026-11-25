'use strict';

// 静态托管 public/。HTML/JS/CSS 不缓存，方便改完刷新就生效；图片和图标可以缓存一天。

const fs = require('node:fs');
const path = require('node:path');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2'
};

const NO_CACHE = new Set(['.html', '.js', '.css', '.webmanifest']);

function createStatic(publicDir) {
  const base = path.resolve(publicDir);

  return async function serve(request, response, pathname) {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
      response.end('method not allowed');
      return;
    }

    let decoded;
    try {
      decoded = decodeURIComponent(pathname);
    } catch (error) {
      response.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      response.end('bad path');
      return;
    }

    if (decoded === '/' || decoded.endsWith('/')) decoded += 'index.html';
    const target = path.resolve(base, '.' + decoded);
    if (target !== base && target.indexOf(base + path.sep) !== 0) {
      response.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      response.end('forbidden');
      return;
    }

    let stats;
    try {
      stats = await fs.promises.stat(target);
    } catch (error) {
      response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      response.end('not found');
      return;
    }
    if (!stats.isFile()) {
      response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      response.end('not found');
      return;
    }

    const ext = path.extname(target).toLowerCase();
    const headers = {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': stats.size,
      'Cache-Control': NO_CACHE.has(ext) || path.basename(target) === 'sw.js'
        ? 'no-cache, must-revalidate'
        : 'public, max-age=86400'
    };

    response.writeHead(200, headers);
    if (request.method === 'HEAD') {
      response.end();
      return;
    }

    const stream = fs.createReadStream(target);
    stream.on('error', (error) => {
      console.error('[static] 读取 ' + target + ' 失败: ' + error.message);
      response.destroy();
    });
    stream.pipe(response);
  };
}

module.exports = { createStatic };
