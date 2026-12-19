import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FACE_DESCRIPTOR_LENGTH,
  assessFaceAlignment,
  averageFaceDescriptors,
  compareFaceDescriptors,
  extractFaceDescriptor,
  identifyBestFaceMatch,
  isValidFaceDescriptor,
  type FaceLandmarkPoint,
} from './faceRecognition';

function makeSyntheticFace(options?: {
  tx?: number;
  ty?: number;
  scale?: number;
  rollRad?: number;
  noseScale?: number;
  jawWidth?: number;
  eyeSpacing?: number;
  chinLength?: number;
  jitter?: number;
}): FaceLandmarkPoint[] {
  const tx = options?.tx ?? 0.5;
  const ty = options?.ty ?? 0.5;
  const scale = options?.scale ?? 1.0;
  const roll = options?.rollRad ?? 0;
  const noseScale = options?.noseScale ?? 1.0;
  const jawWidth = options?.jawWidth ?? 1.0;
  const eyeSpacing = options?.eyeSpacing ?? 1.0;
  const chinLength = options?.chinLength ?? 1.0;
  const jitter = options?.jitter ?? 0;

  const pts: FaceLandmarkPoint[] = Array.from({ length: 468 }, () => ({
    x: tx,
    y: ty,
    z: 0,
  }));

  const cosR = Math.cos(roll);
  const sinR = Math.sin(roll);
  let seed = 1337;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed / 2147483647 - 0.5) * 2 * jitter;
  };

  const setPt = (idx: number, lx: number, ly: number, lz = 0) => {
    const sx = lx * scale + rand();
    const sy = ly * scale + rand();
    pts[idx] = {
      x: tx + sx * cosR - sy * sinR,
      y: ty + sx * sinR + sy * cosR,
      z: lz * scale,
    };
  };

  // Eyes
  setPt(33, -0.095 * eyeSpacing, -0.045, 0.01);
  setPt(133, -0.038 * eyeSpacing, -0.043, 0.005);
  setPt(159, -0.066 * eyeSpacing, -0.058, 0.006);
  setPt(145, -0.066 * eyeSpacing, -0.032, 0.006);

  setPt(263, 0.095 * eyeSpacing, -0.045, 0.01);
  setPt(362, 0.038 * eyeSpacing, -0.043, 0.005);
  setPt(386, 0.066 * eyeSpacing, -0.058, 0.006);
  setPt(374, 0.066 * eyeSpacing, -0.032, 0.006);

  // Eyebrows
  setPt(70, -0.105 * eyeSpacing, -0.088, 0.01);
  setPt(105, -0.068 * eyeSpacing, -0.098, 0.008);
  setPt(107, -0.025 * eyeSpacing, -0.084, 0.005);
  setPt(336, 0.025 * eyeSpacing, -0.084, 0.005);
  setPt(334, 0.068 * eyeSpacing, -0.098, 0.008);
  setPt(300, 0.105 * eyeSpacing, -0.088, 0.01);

  // Nose
  setPt(168, 0, -0.042, 0.0);
  setPt(1, 0, 0.028 * noseScale, -0.045 * noseScale);
  setPt(98, -0.034 * noseScale, 0.036 * noseScale, -0.015);
  setPt(327, 0.034 * noseScale, 0.036 * noseScale, -0.015);

  // Mouth
  setPt(61, -0.062, 0.098, 0.005);
  setPt(291, 0.062, 0.098, 0.005);
  setPt(13, 0, 0.092, -0.01);
  setPt(14, 0, 0.106, -0.01);

  // Cheeks, jaw, chin, forehead
  setPt(234, -0.145 * jawWidth, 0.0, 0.06);
  setPt(454, 0.145 * jawWidth, 0.0, 0.06);
  setPt(172, -0.118 * jawWidth, 0.115 * chinLength, 0.045);
  setPt(397, 0.118 * jawWidth, 0.115 * chinLength, 0.045);
  setPt(152, 0, 0.185 * chinLength, 0.01);
  setPt(10, 0, -0.175, 0.02);

  return pts;
}

test('extractFaceDescriptor is invariant to translation, uniform scaling, and head roll', () => {
  const baseFace = makeSyntheticFace();
  const movedScaledTilted = makeSyntheticFace({
    tx: 0.43,
    ty: 0.56,
    scale: 1.28,
    rollRad: 0.14,
  });

  const d1 = extractFaceDescriptor(baseFace);
  const d2 = extractFaceDescriptor(movedScaledTilted);
  assert.ok(d1 && d2);
  assert.equal(d1.length, FACE_DESCRIPTOR_LENGTH);
  assert.equal(isValidFaceDescriptor(d1), true);

  const cmp = compareFaceDescriptors(d1, d2);
  assert.equal(cmp.matched, true);
  assert.ok(cmp.cosineSimilarity > 0.995, `Expected > 0.995, got ${cmp.cosineSimilarity}`);
});

test('compareFaceDescriptors accepts noisy same-person capture and rejects different person', () => {
  const personAEnroll = averageFaceDescriptors([
    extractFaceDescriptor(makeSyntheticFace({ jitter: 0.0012 }))!,
    extractFaceDescriptor(makeSyntheticFace({ jitter: 0.0015, scale: 1.04 }))!,
    extractFaceDescriptor(makeSyntheticFace({ jitter: 0.001, rollRad: -0.05 }))!,
  ]);
  assert.ok(personAEnroll);

  const personAProbe = extractFaceDescriptor(
    makeSyntheticFace({ jitter: 0.0018, scale: 0.92, tx: 0.52, ty: 0.48 })
  )!;
  const personBProbe = extractFaceDescriptor(
    makeSyntheticFace({
      noseScale: 1.42,
      jawWidth: 0.78,
      eyeSpacing: 1.22,
      chinLength: 1.32,
    })
  )!;

  const sameMatch = compareFaceDescriptors(personAEnroll, personAProbe);
  assert.equal(sameMatch.matched, true, `Expected same person match: ${JSON.stringify(sameMatch)}`);

  const diffMatch = compareFaceDescriptors(personAEnroll, personBProbe);
  assert.equal(diffMatch.matched, false, `Expected different person rejection: ${JSON.stringify(diffMatch)}`);
});

test('identifyBestFaceMatch picks correct enrolled user and rejects unknown or ambiguous faces', () => {
  const aliceDesc = extractFaceDescriptor(makeSyntheticFace())!;
  const bobDesc = extractFaceDescriptor(
    makeSyntheticFace({ noseScale: 1.45, jawWidth: 0.8, eyeSpacing: 1.24, chinLength: 1.3 })
  )!;
  const unknownDesc = extractFaceDescriptor(
    makeSyntheticFace({ noseScale: 0.72, jawWidth: 1.32, eyeSpacing: 0.84, chinLength: 0.78 })
  )!;

  const hit = identifyBestFaceMatch(aliceDesc, [
    { id: 'usr-alice', descriptor: aliceDesc },
    { id: 'usr-bob', descriptor: bobDesc },
  ]);
  assert.equal(hit?.candidateId, 'usr-alice');

  const miss = identifyBestFaceMatch(unknownDesc, [
    { id: 'usr-alice', descriptor: aliceDesc },
    { id: 'usr-bob', descriptor: bobDesc },
  ]);
  assert.equal(miss, null);

  // Duplicate identical templates should be rejected due to ambiguity margin
  const tie = identifyBestFaceMatch(aliceDesc, [
    { id: 'usr-1', descriptor: aliceDesc },
    { id: 'usr-2', descriptor: aliceDesc },
  ]);
  assert.equal(tie, null);
});

test('assessFaceAlignment rejects missing, distant, or off-center faces and accepts centered faces', () => {
  assert.equal(assessFaceAlignment(null).valid, false);
  assert.equal(assessFaceAlignment([]).valid, false);
  assert.equal(assessFaceAlignment(makeSyntheticFace({ scale: 0.3 })).valid, false);
  assert.equal(assessFaceAlignment(makeSyntheticFace({ tx: 0.85 })).valid, false);
  assert.equal(assessFaceAlignment(makeSyntheticFace()).valid, true);
});
