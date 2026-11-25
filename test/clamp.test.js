'use strict';

const test = require('node:test');
const assert = require('node:assert');

const { clampCapture, checkInput } = require('../server/routes');
const { TIERS, LIMITS, FPS, clampFps } = require('../server/capture-tiers');

const DEFAULTS = { width: 1920, quality: 70 };

test('缺省参数用配置默认值', () => {
  assert.deepEqual(clampCapture({}, DEFAULTS), { w: 1920, q: 70 });
});

test('低于下限被抬到下限', () => {
  assert.deepEqual(clampCapture({ w: '100', q: '10' }, DEFAULTS), { w: LIMITS.minW, q: LIMITS.minQ });
});

test('高于上限被压到上限', () => {
  assert.deepEqual(clampCapture({ w: '9999', q: '100' }, DEFAULTS), { w: LIMITS.maxW, q: LIMITS.maxQ });
});

test('超清档 1920 与上限 2560 都能原样通过', () => {
  assert.deepEqual(clampCapture({ w: '1920', q: '78' }, DEFAULTS), { w: 1920, q: 78 });
  assert.deepEqual(clampCapture({ w: '2560', q: '90' }, DEFAULTS), { w: 2560, q: 90 });
});

test('3000 宽与 q95 被夹到上限', () => {
  assert.deepEqual(clampCapture({ w: '3000', q: '95' }, DEFAULTS), { w: 2560, q: 90 });
});

test('非法数字回退默认值', () => {
  assert.deepEqual(clampCapture({ w: 'abc', q: '' }, DEFAULTS), { w: 1920, q: 70 });
});

test('URLSearchParams 同样可用', () => {
  const params = new URLSearchParams('w=900&q=70');
  assert.deepEqual(clampCapture(params, DEFAULTS), { w: 900, q: 70 });
});

test('目标帧率缺省或非法时回退 24', () => {
  assert.equal(clampFps(undefined), 24);
  assert.equal(clampFps(''), 24);
  assert.equal(clampFps('abc'), 24);
  assert.equal(clampFps(FPS.fallback), 24);
});

test('目标帧率越界夹到 5–30', () => {
  assert.equal(clampFps(1), FPS.min);
  assert.equal(clampFps(0), FPS.min);
  assert.equal(clampFps(100), FPS.max);
  assert.equal(clampFps('24'), 24);
  assert.equal(clampFps(24), 24);
});

test('档位表与上限一致', () => {
  for (const [name, tier] of Object.entries(TIERS)) {
    if (tier.w > 0) {
      assert.ok(tier.w >= LIMITS.minW && tier.w <= LIMITS.maxW, name + ' 宽度越界');
    }
    assert.ok(tier.q >= LIMITS.minQ && tier.q <= LIMITS.maxQ, name + ' 质量越界');
  }
  assert.equal(TIERS.ultra.w, 1920);
});
