export interface FaceLandmarkPoint {
  x: number;
  y: number;
  z?: number;
}

export const FACE_DESCRIPTOR_LENGTH = 64;
export const FACE_COSINE_THRESHOLD = 0.975;
export const FACE_EUCLIDEAN_MAX = 0.22;
export const FACE_IDENTIFICATION_MARGIN = 0.012;

// Canonical MediaPipe 468-point FaceMesh indices across stable anatomical regions
// (eyes, brows, nose bridge/tip/wings, mouth corners/lips, cheekbones, jaw, chin, forehead)
const KEY_INDICES = [
  33, // 0: left eye outer corner
  133, // 1: left eye inner corner
  159, // 2: left eye upper lid
  145, // 3: left eye lower lid
  263, // 4: right eye outer corner
  362, // 5: right eye inner corner
  386, // 6: right eye upper lid
  374, // 7: right eye lower lid
  70, // 8: left brow outer
  105, // 9: left brow arch
  107, // 10: left brow inner
  336, // 11: right brow inner
  334, // 12: right brow arch
  300, // 13: right brow outer
  168, // 14: nose bridge (nasion)
  1, // 15: nose tip
  98, // 16: left nostril wing
  327, // 17: right nostril wing
  61, // 18: left mouth corner
  291, // 19: right mouth corner
  13, // 20: upper lip center
  14, // 21: lower lip center
  234, // 22: left cheekbone / ear contour
  454, // 23: right cheekbone / ear contour
  172, // 24: left jaw angle
  397, // 25: right jaw angle
  152, // 26: chin tip (menton)
  10, // 27: forehead top
] as const;

// 36 invariant pairwise anthropometric distance ratios (indices into KEY_INDICES above)
const DISTANCE_PAIRS: Array<[number, number]> = [
  [0, 1], // left eye width
  [4, 5], // right eye width
  [2, 3], // left eye aperture
  [6, 7], // right eye aperture
  [1, 5], // inner inter-ocular distance
  [0, 4], // outer inter-ocular distance
  [8, 10], // left brow length
  [11, 13], // right brow length
  [9, 2], // left brow-to-eye height
  [12, 6], // right brow-to-eye height
  [10, 11], // glabella width
  [14, 15], // nose bridge length
  [16, 17], // nasal alar width
  [15, 16], // nose tip to left nostril
  [15, 17], // nose tip to right nostril
  [14, 20], // upper face to mouth
  [15, 20], // philtrum length
  [18, 19], // mouth width
  [20, 21], // lip thickness / opening
  [18, 15], // left mouth corner to nose tip
  [19, 15], // right mouth corner to nose tip
  [18, 26], // left mouth corner to chin
  [19, 26], // right mouth corner to chin
  [21, 26], // lower lip to chin height
  [15, 26], // nose tip to chin height
  [27, 14], // forehead height
  [27, 26], // full facial height
  [22, 23], // bizygomatic face width
  [24, 25], // bigonial jaw width
  [22, 24], // left cheek-to-jaw length
  [23, 25], // right cheek-to-jaw length
  [24, 26], // left jaw-to-chin length
  [25, 26], // right jaw-to-chin length
  [22, 15], // left cheek to nose tip
  [23, 15], // right cheek to nose tip
  [0, 18], // left eye outer to mouth corner
];

// 14 normalized (x, y) structural coordinates after alignment = 28 values
// 36 distance ratios + 28 aligned coordinates = 64-dimensional descriptor
const COORD_SUBSET = [
  0, 1, 4, 5, 9, 12, 15, 16, 17, 18, 19, 22, 23, 26,
] as const;

export interface FaceQualityCheck {
  valid: boolean;
  reason?: string;
  faceWidthRatio: number;
  centeredOffset: number;
  yawAsymmetry: number;
}

export interface FaceMatchResult {
  matched: boolean;
  cosineSimilarity: number;
  euclideanDistance: number;
  confidencePct: number;
}

function dist3d(a: FaceLandmarkPoint, b: FaceLandmarkPoint): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = (a.z ?? 0) - (b.z ?? 0);
  return Math.hypot(dx, dy, dz * 0.5);
}

export function l2Normalize(vec: number[]): number[] | null {
  if (vec.length === 0) return null;
  let sumSq = 0;
  for (let i = 0; i < vec.length; i++) {
    const v = vec[i];
    if (!Number.isFinite(v)) return null;
    sumSq += v * v;
  }
  const norm = Math.sqrt(sumSq);
  if (norm < 1e-8) return null;
  return vec.map((v) => Number((v / norm).toFixed(6)));
}

export function isValidFaceDescriptor(vec: unknown): vec is number[] {
  if (!Array.isArray(vec) || vec.length !== FACE_DESCRIPTOR_LENGTH) return false;
  let sumSq = 0;
  for (let i = 0; i < vec.length; i++) {
    const v = vec[i];
    if (typeof v !== 'number' || !Number.isFinite(v)) return false;
    sumSq += v * v;
  }
  const norm = Math.sqrt(sumSq);
  return norm > 0.5 && norm < 1.5;
}

export function assessFaceAlignment(landmarks: FaceLandmarkPoint[] | null | undefined): FaceQualityCheck {
  if (!landmarks || landmarks.length < 468) {
    return {
      valid: false,
      reason: 'No face detected — look straight into the camera.',
      faceWidthRatio: 0,
      centeredOffset: 1,
      yawAsymmetry: 1,
    };
  }

  const leftEye = landmarks[33];
  const rightEye = landmarks[263];
  const leftCheek = landmarks[234];
  const rightCheek = landmarks[454];
  const noseTip = landmarks[1];
  const forehead = landmarks[10];
  const chin = landmarks[152];

  if (!leftEye || !rightEye || !leftCheek || !rightCheek || !noseTip || !forehead || !chin) {
    return {
      valid: false,
      reason: 'Incomplete face landmarks detected.',
      faceWidthRatio: 0,
      centeredOffset: 1,
      yawAsymmetry: 1,
    };
  }

  const faceWidthRatio = Math.hypot(rightCheek.x - leftCheek.x, rightCheek.y - leftCheek.y);
  const centerX = (leftCheek.x + rightCheek.x) / 2;
  const centerY = (forehead.y + chin.y) / 2;
  const centeredOffset = Math.hypot(centerX - 0.5, centerY - 0.5);

  const dLeft = Math.hypot(noseTip.x - leftCheek.x, noseTip.y - leftCheek.y);
  const dRight = Math.hypot(rightCheek.x - noseTip.x, rightCheek.y - noseTip.y);
  const yawAsymmetry = Math.abs(dLeft - dRight) / Math.max(0.001, dLeft + dRight);

  if (faceWidthRatio < 0.14) {
    return {
      valid: false,
      reason: 'Move closer so your face fills the guide frame.',
      faceWidthRatio,
      centeredOffset,
      yawAsymmetry,
    };
  }

  if (faceWidthRatio > 0.78) {
    return {
      valid: false,
      reason: 'Move slightly back so your full face stays inside the frame.',
      faceWidthRatio,
      centeredOffset,
      yawAsymmetry,
    };
  }

  if (centeredOffset > 0.24) {
    return {
      valid: false,
      reason: 'Center your face inside the alignment brackets.',
      faceWidthRatio,
      centeredOffset,
      yawAsymmetry,
    };
  }

  if (yawAsymmetry > 0.22) {
    return {
      valid: false,
      reason: 'Face straight ahead for accurate recognition.',
      faceWidthRatio,
      centeredOffset,
      yawAsymmetry,
    };
  }

  return {
    valid: true,
    faceWidthRatio,
    centeredOffset,
    yawAsymmetry,
  };
}

/**
 * Extracts a pose-, scale-, translation-, and roll-invariant 64-dimensional
 * L2-normalized facial biometric descriptor from MediaPipe 468-point FaceMesh landmarks.
 */
export function extractFaceDescriptor(landmarks: FaceLandmarkPoint[] | null | undefined): number[] | null {
  if (!landmarks || landmarks.length < 468) return null;

  const pts: FaceLandmarkPoint[] = [];
  for (const idx of KEY_INDICES) {
    const pt = landmarks[idx];
    if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) {
      return null;
    }
    pts.push({ x: pt.x, y: pt.y, z: Number.isFinite(pt.z) ? pt.z : 0 });
  }

  // Reference eye centers (indices 0,1 = left eye; 4,5 = right eye)
  const leftEyeCenter = {
    x: (pts[0].x + pts[1].x) / 2,
    y: (pts[0].y + pts[1].y) / 2,
    z: ((pts[0].z ?? 0) + (pts[1].z ?? 0)) / 2,
  };
  const rightEyeCenter = {
    x: (pts[4].x + pts[5].x) / 2,
    y: (pts[4].y + pts[5].y) / 2,
    z: ((pts[4].z ?? 0) + (pts[5].z ?? 0)) / 2,
  };

  const dx = rightEyeCenter.x - leftEyeCenter.x;
  const dy = rightEyeCenter.y - leftEyeCenter.y;
  const interOcular = Math.hypot(dx, dy);
  if (interOcular < 0.035) return null;

  const originX = (leftEyeCenter.x + rightEyeCenter.x) / 2;
  const originY = (leftEyeCenter.y + rightEyeCenter.y) / 2;
  const originZ = (leftEyeCenter.z + rightEyeCenter.z) / 2;

  // Remove in-plane roll rotation
  const angle = Math.atan2(dy, dx);
  const cosA = Math.cos(-angle);
  const sinA = Math.sin(-angle);

  const aligned: FaceLandmarkPoint[] = pts.map((p) => {
    const tx = (p.x - originX) / interOcular;
    const ty = (p.y - originY) / interOcular;
    const tz = ((p.z ?? 0) - originZ) / interOcular;
    return {
      x: tx * cosA - ty * sinA,
      y: tx * sinA + ty * cosA,
      z: tz,
    };
  });

  // 36 invariant pairwise anthropometric ratios (mean-centered to remove shared positive-orthant DC bias)
  const ratioRaw: number[] = [];
  for (const [i, j] of DISTANCE_PAIRS) {
    ratioRaw.push(dist3d(aligned[i], aligned[j]));
  }
  const ratioMean = ratioRaw.reduce((acc, v) => acc + v, 0) / ratioRaw.length;
  const raw: number[] = ratioRaw.map((v) => v - ratioMean);

  // 28 aligned structural (x, y) coordinates (weighted to emphasize geometric facial contour)
  for (const idx of COORD_SUBSET) {
    raw.push(aligned[idx].x * 0.55, aligned[idx].y * 0.55);
  }

  if (raw.length !== FACE_DESCRIPTOR_LENGTH) return null;
  return l2Normalize(raw);
}

export function averageFaceDescriptors(descriptors: number[][]): number[] | null {
  if (descriptors.length === 0) return null;
  const sum = new Array<number>(FACE_DESCRIPTOR_LENGTH).fill(0);
  for (const desc of descriptors) {
    if (!isValidFaceDescriptor(desc)) return null;
    for (let i = 0; i < FACE_DESCRIPTOR_LENGTH; i++) {
      sum[i] += desc[i];
    }
  }
  return l2Normalize(sum.map((v) => v / descriptors.length));
}

export function compareFaceDescriptors(a: number[], b: number[]): FaceMatchResult {
  const normA = l2Normalize(a);
  const normB = l2Normalize(b);
  if (!normA || !normB || normA.length !== FACE_DESCRIPTOR_LENGTH || normB.length !== FACE_DESCRIPTOR_LENGTH) {
    return {
      matched: false,
      cosineSimilarity: 0,
      euclideanDistance: 2,
      confidencePct: 0,
    };
  }

  let dot = 0;
  let distSq = 0;
  for (let i = 0; i < FACE_DESCRIPTOR_LENGTH; i++) {
    dot += normA[i] * normB[i];
    const diff = normA[i] - normB[i];
    distSq += diff * diff;
  }

  const cosineSimilarity = Math.max(-1, Math.min(1, dot));
  const euclideanDistance = Math.sqrt(distSq);
  const matched =
    cosineSimilarity >= FACE_COSINE_THRESHOLD && euclideanDistance <= FACE_EUCLIDEAN_MAX;

  // Map cosine similarity [0.92 .. 1.00] to human-readable confidence %
  const confidencePct = Math.round(
    Math.max(0, Math.min(100, ((cosineSimilarity - 0.92) / 0.08) * 100))
  );

  return {
    matched,
    cosineSimilarity: Number(cosineSimilarity.toFixed(5)),
    euclideanDistance: Number(euclideanDistance.toFixed(5)),
    confidencePct,
  };
}

export interface FaceCandidate {
  id: string;
  descriptor: number[];
}

export function identifyBestFaceMatch(
  probe: number[],
  candidates: FaceCandidate[]
): { candidateId: string; match: FaceMatchResult } | null {
  if (!isValidFaceDescriptor(probe) || candidates.length === 0) return null;

  const scored = candidates
    .filter((c) => isValidFaceDescriptor(c.descriptor))
    .map((c) => ({
      candidateId: c.id,
      match: compareFaceDescriptors(probe, c.descriptor),
    }))
    .sort((a, b) => b.match.cosineSimilarity - a.match.cosineSimilarity);

  if (scored.length === 0) return null;
  const best = scored[0];
  if (!best.match.matched) return null;

  // Enforce separation margin when multiple enrolled faces exist
  if (scored.length > 1) {
    const runnerUp = scored[1];
    if (best.match.cosineSimilarity - runnerUp.match.cosineSimilarity < FACE_IDENTIFICATION_MARGIN) {
      return null;
    }
  }

  return best;
}
