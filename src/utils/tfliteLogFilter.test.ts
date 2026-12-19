import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isBenignTfliteInfoLog,
  runSyncWithTfliteLogFilter,
  runWithTfliteLogFilter,
} from './tfliteLogFilter';

test('identifies benign MediaPipe TFLite XNNPACK info logs and preserves real errors', () => {
  assert.equal(
    isBenignTfliteInfoLog(['INFO: Created TensorFlow Lite XNNPACK delegate for CPU.']),
    true
  );
  assert.equal(isBenignTfliteInfoLog(['ERROR: Failed to allocate tensor']), false);
  assert.equal(isBenignTfliteInfoLog([new Error('Network failure')]), false);
});

test('runWithTfliteLogFilter suppresses only benign TFLite INFO logs and restores console.error', async () => {
  const capturedErrors: unknown[][] = [];
  const capturedInfo: unknown[][] = [];
  const prevError = console.error;
  const prevInfo = console.info;

  console.error = (...args: unknown[]) => capturedErrors.push(args);
  console.info = (...args: unknown[]) => capturedInfo.push(args);

  try {
    const result = await runWithTfliteLogFilter(async () => {
      console.error('INFO: Created TensorFlow Lite XNNPACK delegate for CPU.');
      console.error('Real failure message');
      return 42;
    });

    assert.equal(result, 42);
    assert.equal(capturedInfo.length, 1);
    assert.equal(capturedErrors.length, 1);
    assert.equal(capturedErrors[0][0], 'Real failure message');
  } finally {
    console.error = prevError;
    console.info = prevInfo;
  }
});

test('runSyncWithTfliteLogFilter handles synchronous detectForVideo invocations', () => {
  const capturedErrors: unknown[][] = [];
  const capturedInfo: unknown[][] = [];
  const prevError = console.error;
  const prevInfo = console.info;

  console.error = (...args: unknown[]) => capturedErrors.push(args);
  console.info = (...args: unknown[]) => capturedInfo.push(args);

  try {
    const out = runSyncWithTfliteLogFilter(() => {
      console.error('INFO: Created TensorFlow Lite XNNPACK delegate for CPU.');
      return 'ok';
    });
    assert.equal(out, 'ok');
    assert.equal(capturedErrors.length, 0);
    assert.equal(capturedInfo.length, 1);
  } finally {
    console.error = prevError;
    console.info = prevInfo;
  }
});
