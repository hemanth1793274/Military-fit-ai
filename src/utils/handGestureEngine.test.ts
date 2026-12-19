import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyHandLandmarks,
  computeCoverTransform,
  createHandTrackerState,
  DEFAULT_CURSOR_SETTINGS,
  generateSimulatedHandPose,
  getResponsiveCursorSettings,
  mapHandToViewport,
  mapLandmarkToCoverCanvas,
  processHandFrame,
} from './handGestureEngine';

test('classifyHandLandmarks accurately distinguishes point, pinch, peace, open_palm, and fist', () => {
  assert.equal(classifyHandLandmarks(generateSimulatedHandPose('point', 0.5, 0.5)).gesture, 'point');
  assert.equal(classifyHandLandmarks(generateSimulatedHandPose('pinch', 0.5, 0.5)).gesture, 'pinch');
  assert.equal(classifyHandLandmarks(generateSimulatedHandPose('peace', 0.5, 0.5)).gesture, 'peace');
  assert.equal(classifyHandLandmarks(generateSimulatedHandPose('open_palm', 0.5, 0.5)).gesture, 'open_palm');
  assert.equal(classifyHandLandmarks(generateSimulatedHandPose('fist', 0.5, 0.5)).gesture, 'fist');
  assert.equal(classifyHandLandmarks(null).gesture, 'none');
});

test('mapHandToViewport mirrors front-camera X and expands inner active zone to full screen edges', () => {
  const center = mapHandToViewport(0.5, 0.5, 1440, 900, DEFAULT_CURSOR_SETTINGS);
  assert.equal(Math.round(center.x), 720);
  assert.equal(Math.round(center.y), 450);

  // Hand near left side of raw frame (x=0.14) mirrors to far right of viewport (1440)
  const mirroredRight = mapHandToViewport(0.14, 0.14, 1440, 900, {
    ...DEFAULT_CURSOR_SETTINGS,
    mirrorX: true,
  });
  assert.equal(Math.round(mirroredRight.x), 1440);
  assert.equal(Math.round(mirroredRight.y), 0);

  // Hand near right side of raw frame (x=0.86) mirrors to far left of viewport (0)
  const mirroredLeft = mapHandToViewport(0.86, 0.86, 1440, 900, {
    ...DEFAULT_CURSOR_SETTINGS,
    mirrorX: true,
  });
  assert.equal(Math.round(mirroredLeft.x), 0);
  assert.equal(Math.round(mirroredLeft.y), 900);
});

test('processHandFrame moves cursor on point and fires single debounced click on pinch', () => {
  let state = createHandTrackerState(1440, 900);
  const settings = { ...DEFAULT_CURSOR_SETTINGS, mirrorX: false };

  // Point at (0.3, 0.3)
  let frame = processHandFrame(
    state,
    generateSimulatedHandPose('point', 0.3, 0.3),
    1440,
    900,
    1000,
    settings
  );
  state = frame.nextState;
  assert.equal(frame.actions.length, 0);
  assert.ok(frame.cursorX < 500 && frame.cursorY < 350);

  // Move pointer right-down to (0.65, 0.6)
  for (let t = 1; t <= 12; t++) {
    frame = processHandFrame(
      state,
      generateSimulatedHandPose('point', 0.65, 0.6),
      1440,
      900,
      1000 + t * 16,
      settings
    );
    state = frame.nextState;
  }
  assert.ok(frame.cursorX > 900, `Expected cursorX > 900, got ${frame.cursorX}`);
  assert.ok(frame.cursorY > 500, `Expected cursorY > 500, got ${frame.cursorY}`);

  // Pinch onset triggers exactly one click
  frame = processHandFrame(
    state,
    generateSimulatedHandPose('pinch', 0.65, 0.6),
    1440,
    900,
    1500,
    settings
  );
  state = frame.nextState;
  assert.equal(frame.actions.length, 1);
  assert.equal(frame.actions[0].type, 'click');

  // Holding pinch on next frame does NOT fire duplicate click
  frame = processHandFrame(
    state,
    generateSimulatedHandPose('pinch', 0.65, 0.6),
    1440,
    900,
    1530,
    settings
  );
  assert.equal(frame.actions.length, 0);
});

test('processHandFrame emits scroll on peace gesture, section swipe on open_palm, and back_or_top on fist hold', () => {
  let state = createHandTrackerState(1440, 900);
  const settings = { ...DEFAULT_CURSOR_SETTINGS, mirrorX: false };

  // Establish peace gesture (2 frames to stabilize)
  for (let i = 0; i < 3; i++) {
    state = processHandFrame(
      state,
      generateSimulatedHandPose('peace', 0.5, 0.6),
      1440,
      900,
      2000 + i * 20,
      settings
    ).nextState;
  }
  // Move two fingers upward -> natural scroll down (positive deltaY)
  const scrollFrame = processHandFrame(
    state,
    generateSimulatedHandPose('peace', 0.5, 0.45),
    1440,
    900,
    2100,
    settings
  );
  state = scrollFrame.nextState;
  const scrollAction = scrollFrame.actions.find((a) => a.type === 'scroll');
  assert.ok(scrollAction && scrollAction.type === 'scroll' && scrollAction.deltaY > 50);

  // Establish open_palm at x=0.3 then swipe right to x=0.6
  for (let i = 0; i < 3; i++) {
    state = processHandFrame(
      state,
      generateSimulatedHandPose('open_palm', 0.3, 0.5),
      1440,
      900,
      3000 + i * 20,
      settings
    ).nextState;
  }
  const swipeFrame = processHandFrame(
    state,
    generateSimulatedHandPose('open_palm', 0.6, 0.5),
    1440,
    900,
    3120,
    settings
  );
  state = swipeFrame.nextState;
  assert.equal(swipeFrame.actions[0]?.type, 'swipe_next');

  // Establish fist and hold for >= 550ms -> emits back_or_top once
  for (let i = 0; i < 3; i++) {
    state = processHandFrame(
      state,
      generateSimulatedHandPose('fist', 0.5, 0.5),
      1440,
      900,
      4000 + i * 20,
      settings
    ).nextState;
  }
  const fistFrame = processHandFrame(
    state,
    generateSimulatedHandPose('fist', 0.5, 0.5),
    1440,
    900,
    4700,
    settings
  );
  assert.equal(fistFrame.actions[0]?.type, 'back_or_top');
});

test('getResponsiveCursorSettings widens comfortable reach margin on portrait mobile viewports', () => {
  const desktop = getResponsiveCursorSettings(1440, 900, DEFAULT_CURSOR_SETTINGS);
  assert.equal(desktop.marginX, DEFAULT_CURSOR_SETTINGS.marginX);
  assert.equal(desktop.marginY, DEFAULT_CURSOR_SETTINGS.marginY);

  const mobilePortrait = getResponsiveCursorSettings(390, 844, DEFAULT_CURSOR_SETTINGS);
  assert.ok(mobilePortrait.marginX >= 0.18);
  assert.ok(mobilePortrait.marginY >= 0.16);
  assert.ok(mobilePortrait.scrollGain < DEFAULT_CURSOR_SETTINGS.scrollGain);
});

test('computeCoverTransform and mapLandmarkToCoverCanvas align portrait mobile front camera frames accurately', () => {
  // Portrait phone front camera (480x640) into landscape preview canvas (264x158)
  const crop = computeCoverTransform(480, 640, 264, 158);
  assert.equal(crop.sx, 0);
  assert.equal(crop.sw, 480);
  assert.ok(crop.sh < 640 && crop.sy > 0);

  // Center landmark (0.5, 0.5) always maps to exact center of canvas regardless of mirroring
  const centerMirrored = mapLandmarkToCoverCanvas({ x: 0.5, y: 0.5 }, 480, 640, 264, 158, true);
  assert.equal(Math.round(centerMirrored.x), 132);
  assert.equal(Math.round(centerMirrored.y), 79);

  // Left-side raw landmark (x=0.25) mirrors cleanly to right-side (x=0.75 * 264 = 198)
  const leftMirrored = mapLandmarkToCoverCanvas({ x: 0.25, y: 0.5 }, 480, 640, 264, 158, true);
  assert.equal(Math.round(leftMirrored.x), 198);
});
