import type { ExerciseType } from '../types/domain';
import { clamp } from './scoring';

export interface PosePoint {
  x: number; // normalized 0..1
  y: number; // normalized 0..1
  z?: number;
  visibility?: number;
}

export interface PoseFrameEvaluation {
  exercise: ExerciseType;
  primaryAngle: number;
  alignmentAngle: number;
  phase: 'ready' | 'descending' | 'bottom' | 'ascending' | 'holding';
  reps: number;
  repIncremented: boolean;
  formScore: number; // 0..100
  cue: string;
}

export interface ExerciseTrackerState {
  exercise: ExerciseType;
  phase: 'ready' | 'descending' | 'bottom' | 'ascending' | 'holding';
  reps: number;
  minAngleInCycle: number;
  formSamples: number[];
  holdSeconds: number;
}

/**
 * Calculates the interior angle (degrees 0..180) at vertex B formed by points A-B-C.
 */
export function calculateJointAngle(a: PosePoint, b: PosePoint, c: PosePoint): number {
  const bax = a.x - b.x;
  const bay = a.y - b.y;
  const bcx = c.x - b.x;
  const bcy = c.y - b.y;

  const magBA = Math.hypot(bax, bay);
  const magBC = Math.hypot(bcx, bcy);
  if (magBA < 1e-6 || magBC < 1e-6) return 180;

  const cosTheta = clamp((bax * bcx + bay * bcy) / (magBA * magBC), -1, 1);
  return Number(((Math.acos(cosTheta) * 180) / Math.PI).toFixed(1));
}

export function createExerciseTracker(exercise: ExerciseType): ExerciseTrackerState {
  return {
    exercise,
    phase: exercise === 'plank' ? 'holding' : 'ready',
    reps: 0,
    minAngleInCycle: 180,
    formSamples: [],
    holdSeconds: 0,
  };
}

function isPointVisible(pt: PosePoint | undefined, minVisibility = 0.55): boolean {
  if (!pt) return false;
  const vis = pt.visibility ?? 1;
  return (
    vis >= minVisibility &&
    pt.x >= -0.05 &&
    pt.x <= 1.05 &&
    pt.y >= -0.05 &&
    pt.y <= 1.05
  );
}

/**
 * Verifies that a real person is visible in the frame for the selected exercise
 * before drawing a skeleton or advancing rep/hold tracking.
 */
export function hasVisiblePersonForExercise(
  landmarks: PosePoint[] | null | undefined,
  exercise: ExerciseType,
  minVisibility = 0.55
): boolean {
  if (!landmarks || landmarks.length < 29) return false;

  const leftRequired =
    exercise === 'squats'
      ? [11, 23, 25, 27]
      : exercise === 'plank'
        ? [11, 23, 27]
        : [11, 13, 15, 23];

  const rightRequired =
    exercise === 'squats'
      ? [12, 24, 26, 28]
      : exercise === 'plank'
        ? [12, 24, 28]
        : [12, 14, 16, 24];

  const leftOk = leftRequired.every((idx) => isPointVisible(landmarks[idx], minVisibility));
  const rightOk = rightRequired.every((idx) => isPointVisible(landmarks[idx], minVisibility));
  return leftOk || rightOk;
}

function selectActiveSideLandmarks(landmarks: PosePoint[]) {
  const leftIdx = [11, 13, 15, 23, 25, 27];
  const rightIdx = [12, 14, 16, 24, 26, 28];

  const avgVis = (indices: number[]) =>
    indices.reduce((sum, i) => sum + (landmarks[i]?.visibility ?? 0.5), 0) / indices.length;

  const useRight = avgVis(rightIdx) > avgVis(leftIdx);
  const [s, e, w, h, k, a] = useRight ? rightIdx : leftIdx;

  return {
    shoulder: landmarks[s] ?? { x: 0.4, y: 0.4 },
    elbow: landmarks[e] ?? { x: 0.45, y: 0.55 },
    wrist: landmarks[w] ?? { x: 0.45, y: 0.72 },
    hip: landmarks[h] ?? { x: 0.62, y: 0.46 },
    knee: landmarks[k] ?? { x: 0.76, y: 0.58 },
    ankle: landmarks[a] ?? { x: 0.88, y: 0.72 },
  };
}

/**
 * Evaluates a 33-landmark MediaPipe Pose array (or simulated skeleton array matching MediaPipe indices):
 * Automatically selects the more visible body side (left: 11,13,15,23,25,27 or right: 12,14,16,24,26,28).
 */
export function evaluatePoseLandmarks(
  state: ExerciseTrackerState,
  landmarks: PosePoint[],
  deltaSec = 0.05
): { nextState: ExerciseTrackerState; evaluation: PoseFrameEvaluation } {
  const { shoulder, elbow, wrist, hip, knee, ankle } = selectActiveSideLandmarks(landmarks);

  const elbowAngle = calculateJointAngle(shoulder, elbow, wrist);
  const kneeAngle = calculateJointAngle(hip, knee, ankle);
  const bodyLineAngle = calculateJointAngle(shoulder, hip, ankle);

  let phase = state.phase;
  let reps = state.reps;
  let repIncremented = false;
  let minAngleInCycle = state.minAngleInCycle;
  let holdSeconds = state.holdSeconds;
  let primaryAngle = elbowAngle;
  let alignmentAngle = bodyLineAngle;
  let formScore = 92;
  let cue = 'Maintain controlled cadence and full range of motion.';

  if (state.exercise === 'pushups') {
    primaryAngle = elbowAngle;
    alignmentAngle = bodyLineAngle;
    const hipDeviation = Math.abs(180 - bodyLineAngle);
    formScore = clamp(Math.round(100 - hipDeviation * 1.4), 52, 100);

    if (hipDeviation > 18) {
      cue = 'Brace core — keep hips aligned in a straight line with shoulders and ankles.';
    } else if (elbowAngle < 95) {
      cue = 'Good depth reached — drive explosively back to full elbow extension.';
    } else if (elbowAngle < 145) {
      cue = 'Control descent toward 90° elbow flexion.';
    } else {
      cue = 'Full lockout achieved — ready for next repetition.';
    }

    minAngleInCycle = Math.min(minAngleInCycle, elbowAngle);

    if (phase === 'ready' && elbowAngle < 148) {
      phase = 'descending';
    } else if (phase === 'descending' && elbowAngle <= 96) {
      phase = 'bottom';
    } else if (phase === 'bottom' && elbowAngle > 115) {
      phase = 'ascending';
    } else if ((phase === 'ascending' || phase === 'bottom') && elbowAngle >= 158) {
      reps += 1;
      repIncremented = true;
      phase = 'ready';
      const depthBonus = minAngleInCycle <= 92 ? 4 : -8;
      formScore = clamp(formScore + depthBonus, 50, 100);
      minAngleInCycle = 180;
    }
  } else if (state.exercise === 'squats') {
    primaryAngle = kneeAngle;
    alignmentAngle = calculateJointAngle(shoulder, hip, knee);
    const depthQuality = kneeAngle <= 98 ? 98 : 88;
    formScore = clamp(
      Math.round(depthQuality - Math.max(0, 72 - alignmentAngle) * 0.8),
      55,
      100
    );

    if (kneeAngle <= 96) {
      cue = 'Parallel depth achieved — drive through heels to stand tall.';
    } else if (kneeAngle < 145) {
      cue = 'Keep chest upright and lower hips toward 90° knee flexion.';
    } else {
      cue = 'Tall stance locked in — initiate next squat with hip hinge.';
    }

    minAngleInCycle = Math.min(minAngleInCycle, kneeAngle);

    if (phase === 'ready' && kneeAngle < 150) {
      phase = 'descending';
    } else if (phase === 'descending' && kneeAngle <= 98) {
      phase = 'bottom';
    } else if (phase === 'bottom' && kneeAngle > 118) {
      phase = 'ascending';
    } else if ((phase === 'ascending' || phase === 'bottom') && kneeAngle >= 162) {
      reps += 1;
      repIncremented = true;
      phase = 'ready';
      minAngleInCycle = 180;
    }
  } else if (state.exercise === 'pullups') {
    primaryAngle = elbowAngle;
    alignmentAngle = bodyLineAngle;
    formScore = clamp(Math.round(98 - Math.abs(180 - bodyLineAngle) * 0.9), 58, 100);

    if (elbowAngle <= 82) {
      cue = 'Chin above bar — lower under full eccentric control.';
    } else if (elbowAngle < 140) {
      cue = 'Drive elbows down toward ribs without kipping.';
    } else {
      cue = 'Dead-hang extension — engage lats for next pull.';
    }

    minAngleInCycle = Math.min(minAngleInCycle, elbowAngle);

    if (phase === 'ready' && elbowAngle < 145) {
      phase = 'ascending';
    } else if (phase === 'ascending' && elbowAngle <= 85) {
      phase = 'bottom';
    } else if (phase === 'bottom' && elbowAngle > 120) {
      phase = 'descending';
    } else if ((phase === 'descending' || phase === 'bottom') && elbowAngle >= 158) {
      reps += 1;
      repIncremented = true;
      phase = 'ready';
      minAngleInCycle = 180;
    }
  } else {
    // Plank hold
    primaryAngle = bodyLineAngle;
    alignmentAngle = elbowAngle;
    const deviation = Math.abs(180 - bodyLineAngle);
    formScore = clamp(Math.round(100 - deviation * 2.1), 45, 100);
    phase = 'holding';
    if (deviation <= 14) {
      holdSeconds = Number((holdSeconds + deltaSec).toFixed(2));
      reps = Math.floor(holdSeconds);
      cue = 'Neutral spine locked — sustain steady breathing under isometric load.';
    } else {
      cue = 'Correct hip sag or pike — align shoulders, hips, and ankles.';
    }
  }

  const nextSamples = [...state.formSamples.slice(-119), formScore];

  return {
    nextState: {
      exercise: state.exercise,
      phase,
      reps,
      minAngleInCycle,
      formSamples: nextSamples,
      holdSeconds,
    },
    evaluation: {
      exercise: state.exercise,
      primaryAngle,
      alignmentAngle,
      phase,
      reps,
      repIncremented,
      formScore,
      cue,
    },
  };
}

/**
 * Generates realistic kinematic 33-point MediaPipe landmarks for interactive simulation mode
 * so instructors can test and demonstrate pose tracking without a physical webcam.
 */
export function generateSimulatedLandmarks(exercise: ExerciseType, timeSec: number): PosePoint[] {
  const pts: PosePoint[] = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, visibility: 0.98 }));
  // Smooth cycle 0 (top) -> 1 (bottom) -> 0 (top) every ~2.2 seconds
  const wave = (1 - Math.cos(timeSec * 2.85)) / 2;

  if (exercise === 'pushups') {
    const chestDrop = wave * 0.16;
    const hipSag = Math.sin(timeSec * 1.1) * 0.015;
    pts[0] = { x: 0.24, y: 0.42 + chestDrop }; // nose
    pts[11] = { x: 0.34, y: 0.46 + chestDrop }; // L shoulder
    pts[12] = { x: 0.35, y: 0.48 + chestDrop }; // R shoulder
    pts[13] = { x: 0.34 - wave * 0.08, y: 0.62 + chestDrop * 0.45 }; // L elbow
    pts[14] = { x: 0.35 - wave * 0.08, y: 0.63 + chestDrop * 0.45 }; // R elbow
    pts[15] = { x: 0.34, y: 0.77 }; // L wrist
    pts[16] = { x: 0.35, y: 0.77 }; // R wrist
    pts[23] = { x: 0.58, y: 0.56 + chestDrop * 0.55 + hipSag }; // L hip
    pts[24] = { x: 0.59, y: 0.57 + chestDrop * 0.55 + hipSag }; // R hip
    pts[25] = { x: 0.73, y: 0.65 + chestDrop * 0.25 }; // L knee
    pts[26] = { x: 0.74, y: 0.66 + chestDrop * 0.25 }; // R knee
    pts[27] = { x: 0.87, y: 0.76 }; // L ankle
    pts[28] = { x: 0.88, y: 0.76 }; // R ankle
  } else if (exercise === 'squats') {
    const hipDrop = wave * 0.22;
    const kneeForward = wave * 0.09;
    pts[0] = { x: 0.48 - wave * 0.04, y: 0.16 + hipDrop };
    pts[11] = { x: 0.49 - wave * 0.04, y: 0.26 + hipDrop };
    pts[12] = { x: 0.51 - wave * 0.04, y: 0.26 + hipDrop };
    pts[13] = { x: 0.42 - wave * 0.05, y: 0.36 + hipDrop * 0.8 };
    pts[14] = { x: 0.57 - wave * 0.03, y: 0.36 + hipDrop * 0.8 };
    pts[15] = { x: 0.36 - wave * 0.06, y: 0.36 + hipDrop * 0.65 };
    pts[16] = { x: 0.62 - wave * 0.02, y: 0.36 + hipDrop * 0.65 };
    pts[23] = { x: 0.52 + wave * 0.06, y: 0.48 + hipDrop };
    pts[24] = { x: 0.54 + wave * 0.06, y: 0.48 + hipDrop };
    pts[25] = { x: 0.49 - kneeForward, y: 0.68 + hipDrop * 0.12 };
    pts[26] = { x: 0.51 - kneeForward, y: 0.68 + hipDrop * 0.12 };
    pts[27] = { x: 0.51, y: 0.88 };
    pts[28] = { x: 0.53, y: 0.88 };
  } else if (exercise === 'pullups') {
    const pullLift = wave * 0.18;
    pts[0] = { x: 0.50, y: 0.30 - pullLift };
    pts[11] = { x: 0.44, y: 0.38 - pullLift };
    pts[12] = { x: 0.56, y: 0.38 - pullLift };
    pts[13] = { x: 0.38 - wave * 0.05, y: 0.27 - pullLift * 0.15 };
    pts[14] = { x: 0.62 + wave * 0.05, y: 0.27 - pullLift * 0.15 };
    pts[15] = { x: 0.41, y: 0.14 }; // fixed bar
    pts[16] = { x: 0.59, y: 0.14 };
    pts[23] = { x: 0.46, y: 0.61 - pullLift };
    pts[24] = { x: 0.54, y: 0.61 - pullLift };
    pts[25] = { x: 0.47, y: 0.77 - pullLift };
    pts[26] = { x: 0.53, y: 0.77 - pullLift };
    pts[27] = { x: 0.47, y: 0.91 - pullLift };
    pts[28] = { x: 0.53, y: 0.91 - pullLift };
  } else {
    // Plank isometric with subtle micro-oscillation
    const sway = Math.sin(timeSec * 2.1) * 0.012;
    pts[0] = { x: 0.22, y: 0.50 + sway };
    pts[11] = { x: 0.32, y: 0.54 + sway };
    pts[12] = { x: 0.33, y: 0.55 + sway };
    pts[13] = { x: 0.32, y: 0.73 };
    pts[14] = { x: 0.33, y: 0.73 };
    pts[15] = { x: 0.23, y: 0.74 };
    pts[16] = { x: 0.24, y: 0.74 };
    pts[23] = { x: 0.57, y: 0.60 + sway * 1.4 };
    pts[24] = { x: 0.58, y: 0.61 + sway * 1.4 };
    pts[25] = { x: 0.73, y: 0.67 + sway * 0.5 };
    pts[26] = { x: 0.74, y: 0.67 + sway * 0.5 };
    pts[27] = { x: 0.88, y: 0.74 };
    pts[28] = { x: 0.89, y: 0.74 };
  }

  return pts;
}
