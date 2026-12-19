import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clampHudPosition,
  computeDefaultHudPosition,
  snapHudToNearEdge,
} from './draggableHud';

test('clampHudPosition keeps dragged HUD strictly inside desktop and mobile viewport bounds', () => {
  const desktop = { viewportW: 1440, viewportH: 900, cardW: 288, cardH: 340 };
  assert.deepEqual(clampHudPosition(-50, -30, desktop), { x: 16, y: 16 });
  assert.deepEqual(clampHudPosition(2000, 1500, desktop), { x: 1136, y: 544 });
  assert.deepEqual(clampHudPosition(500, 220, desktop), { x: 500, y: 220 });

  const mobile = { viewportW: 390, viewportH: 844, cardW: 244, cardH: 310 };
  assert.deepEqual(clampHudPosition(-10, 900, mobile), { x: 12, y: 522 });
  assert.deepEqual(clampHudPosition(300, 10, mobile), { x: 134, y: 12 });
});

test('snapHudToNearEdge snaps to left, right, top, or bottom edge within threshold and preserves mid-screen drops', () => {
  const bounds = { viewportW: 1440, viewportH: 900, cardW: 288, cardH: 340 };

  // Near top-right corner snaps flush to right and top margins
  assert.deepEqual(snapHudToNearEdge(1115, 32, bounds, 28), { x: 1136, y: 16 });

  // Near left-bottom edge snaps flush to left and bottom margins
  assert.deepEqual(snapHudToNearEdge(35, 530, bounds, 28), { x: 16, y: 544 });

  // Center drop stays exactly where user dropped it
  assert.deepEqual(snapHudToNearEdge(600, 300, bounds, 28), { x: 600, y: 300 });
});

test('computeDefaultHudPosition clears the desktop sidebar and respects mobile bottom-left margin', () => {
  const desktop = computeDefaultHudPosition({
    viewportW: 1440,
    viewportH: 900,
    cardW: 288,
    cardH: 340,
  });
  assert.equal(desktop.x, 268);
  assert.equal(desktop.y, 540);

  const mobile = computeDefaultHudPosition({
    viewportW: 390,
    viewportH: 844,
    cardW: 244,
    cardH: 310,
  });
  assert.equal(mobile.x, 12);
  assert.equal(mobile.y, 518);
});
