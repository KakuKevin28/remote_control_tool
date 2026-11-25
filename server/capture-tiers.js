'use strict';

// 抓图档位：前端按钮、自动档、后端夹紧共用同一份数值，避免两边各写一套上限。
// auto 只给 q，w 由前端按画布 CSS 宽 × devicePixelRatio 现算，再被 maxW 夹住。
const TIERS = Object.freeze({
  smooth: Object.freeze({ w: 1024, q: 50 }),
  sharp: Object.freeze({ w: 1536, q: 70 }),
  ultra: Object.freeze({ w: 1920, q: 78 }),
  auto: Object.freeze({ w: 0, q: 72 })
});

const LIMITS = Object.freeze({ minW: 640, maxW: 2560, minQ: 30, maxQ: 90 });

// 目标帧率：前端按它排取帧节奏，服务端不主动推画面。上限 30 是因为
// 助手抓图本身约 20–25fps 封顶，再高只会积压请求。
const FPS = Object.freeze({ min: 5, max: 30, fallback: 24 });

function clampFps(value) {
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n)) return FPS.fallback;
  return Math.min(FPS.max, Math.max(FPS.min, n));
}

module.exports = { TIERS, LIMITS, FPS, clampFps };
