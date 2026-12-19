import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCameraConstraintAttempts,
  buildHandCameraConstraintAttempts,
  classifyCameraError,
  getCameraLabel,
  shouldAbortCameraFallback,
  shouldMirrorCamera,
  toggleFacingMode,
} from './cameraConstraints';

test('toggles cleanly between front (user) and back (environment) camera modes', () => {
  assert.equal(toggleFacingMode('user'), 'environment');
  assert.equal(toggleFacingMode('environment'), 'user');
  assert.equal(getCameraLabel('user'), 'Front Camera');
  assert.equal(getCameraLabel('environment'), 'Back Camera');
});

test('mirrors only live front camera feed and keeps back camera and simulation unmirrored', () => {
  assert.equal(shouldMirrorCamera('camera', 'user'), true);
  assert.equal(shouldMirrorCamera('camera', 'environment'), false);
  assert.equal(shouldMirrorCamera('simulation', 'user'), false);
  assert.equal(shouldMirrorCamera('idle', 'user'), false);
});

test('builds exact facingMode first, then optional deviceId fallback, then ideal fallback', () => {
  const withDevice = buildCameraConstraintAttempts('environment', 'dev-rear-2');
  assert.equal(withDevice.length, 3);
  assert.deepEqual(
    (withDevice[0].video as MediaTrackConstraints).facingMode,
    { exact: 'environment' }
  );
  assert.deepEqual(
    (withDevice[1].video as MediaTrackConstraints).deviceId,
    { exact: 'dev-rear-2' }
  );
  assert.deepEqual(
    (withDevice[2].video as MediaTrackConstraints).facingMode,
    { ideal: 'environment' }
  );

  const withoutDevice = buildCameraConstraintAttempts('user');
  assert.equal(withoutDevice.length, 2);
});

test('buildHandCameraConstraintAttempts uses non-exact ideal front camera first on initial open and falls back to generic video:true', () => {
  const initial = buildHandCameraConstraintAttempts('user');
  assert.equal(initial.length, 3);
  assert.deepEqual(initial[0], { video: { facingMode: { ideal: 'user' } }, audio: false });
  assert.deepEqual(initial[1], { video: { facingMode: 'user' }, audio: false });
  assert.deepEqual(initial[2], { video: true, audio: false });

  const switching = buildHandCameraConstraintAttempts('environment', {
    isSwitching: true,
    alternateDeviceId: 'rear-cam-1',
  });
  assert.equal(switching.length, 4);
  assert.deepEqual(switching[0], { video: { facingMode: { exact: 'environment' } }, audio: false });
  assert.deepEqual(switching[1], { video: { deviceId: { exact: 'rear-cam-1' } }, audio: false });
  assert.deepEqual(switching[2], { video: { facingMode: { ideal: 'environment' } }, audio: false });
  assert.deepEqual(switching[3], { video: true, audio: false });
});

test('shouldAbortCameraFallback stops retries on permission or security errors only', () => {
  const notAllowed = Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' });
  const security = Object.assign(new Error('Insecure'), { name: 'SecurityError' });
  const overconstrained = Object.assign(new Error('Constraints'), { name: 'OverconstrainedError' });
  const notFound = Object.assign(new Error('Not found'), { name: 'NotFoundError' });

  assert.equal(shouldAbortCameraFallback(notAllowed), true);
  assert.equal(shouldAbortCameraFallback(security), true);
  assert.equal(shouldAbortCameraFallback(overconstrained), false);
  assert.equal(shouldAbortCameraFallback(notFound), false);
});

test('classifyCameraError accurately distinguishes insecure context, permission denied, busy camera, hardware missing, and unknown errors', () => {
  assert.equal(classifyCameraError(null, { isSecureContext: false }).code, 'insecure_context');
  assert.equal(classifyCameraError(null, { isSecureContext: true, hasMediaDevices: false }).code, 'unsupported');

  const denied = classifyCameraError(Object.assign(new Error('Denied'), { name: 'NotAllowedError' }));
  assert.equal(denied.code, 'permission_denied');
  assert.match(denied.message, /Retry Camera/i);

  const busy = classifyCameraError(Object.assign(new Error('Could not start video source'), { name: 'NotReadableError' }));
  assert.equal(busy.code, 'in_use');
  assert.match(busy.message, /Pose Studio/i);

  const missing = classifyCameraError(Object.assign(new Error('Requested device not found'), { name: 'NotFoundError' }), {
    facingMode: 'user',
  });
  assert.equal(missing.code, 'not_found');
  assert.match(missing.message, /front camera/i);

  const unknown = classifyCameraError(Object.assign(new Error('WebGL failed'), { name: 'CustomCameraErr' }));
  assert.equal(unknown.code, 'unknown');
  assert.match(unknown.message, /CustomCameraErr/);
});
