/**
 * Pure TypeScript 21-landmark MediaPipe Hand Gesture & Virtual Cursor Engine.
 * Zero DOM/browser dependencies so it can be deterministically unit-tested in Node.js
 * and run at 60 FPS inside requestAnimationFrame in the browser.
 */

export interface HandLandmark {
  x: number; // Normalized 0..1 (left to right in raw camera frame)
  y: number; // Normalized 0..1 (top to bottom)
  z?: number;
}

export type HandGestureType =
  | 'none'
  | 'point'
  | 'pinch'
  | 'peace'
  | 'open_palm'
  | 'fist';

export type HandDiscreteAction =
  | { type: 'click'; x: number; y: number }
  | { type: 'scroll'; deltaY: number; x: number; y: number }
  | { type: 'swipe_next' }
  | { type: 'swipe_prev' }
  | { type: 'back_or_top' };

export interface CursorSettings {
  /** Active camera inner margin on X axis (0.05..0.28) so edges are easy to reach */
  marginX: number;
  /** Active camera inner margin on Y axis (0.05..0.28) */
  marginY: number;
  /** Mirror X axis for front-facing webcam (moving hand right moves cursor right) */
  mirrorX: boolean;
  /** Cursor sensitivity / speed multiplier (0.7..1.6) */
  sensitivity: number;
  /** Vertical scroll multiplier in pixels per normalized deltaY */
  scrollGain: number;
}

export const DEFAULT_CURSOR_SETTINGS: CursorSettings = {
  marginX: 0.14,
  marginY: 0.14,
  mirrorX: true,
  sensitivity: 1.0,
  scrollGain: 950,
};

export interface GestureClassification {
  gesture: HandGestureType;
  pinchRatio: number;
  palmScale: number;
  fingers: {
    thumb: boolean;
    index: boolean;
    middle: boolean;
    ring: boolean;
    pinky: boolean;
  };
  /** Anchor point in normalized camera coordinates (index tip for pointing, midpoint for pinch) */
  anchor: { x: number; y: number };
}

export interface HandTrackerState {
  cursorX: number;
  cursorY: number;
  initialized: boolean;
  isPinching: boolean;
  lastClickAt: number;
  lastScrollY: number | null;
  swipeAnchorX: number | null;
  swipeAnchorAt: number;
  lastSwipeAt: number;
  fistHoldStartAt: number | null;
  fistTriggered: boolean;
  lastGesture: HandGestureType;
  stableGesture: HandGestureType;
  candidateGesture: HandGestureType;
  candidateFrames: number;
}

export interface HandFrameResult {
  nextState: HandTrackerState;
  classification: GestureClassification;
  cursorX: number;
  cursorY: number;
  isPinching: boolean;
  actions: HandDiscreteAction[];
}

export const HAND_SKELETON_CONNECTIONS: Array<[number, number]> = [
  // Thumb
  [0, 1],
  [1, 2],
  [2, 3],
  [3, 4],
  // Index
  [0, 5],
  [5, 6],
  [6, 7],
  [7, 8],
  // Middle
  [0, 9],
  [9, 10],
  [10, 11],
  [11, 12],
  // Ring
  [0, 13],
  [13, 14],
  [14, 15],
  [15, 16],
  // Pinky
  [0, 17],
  [17, 18],
  [18, 19],
  [19, 20],
  // Palm bridge
  [5, 9],
  [9, 13],
  [13, 17],
];

function dist2d(a: HandLandmark, b: HandLandmark): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return Math.hypot(dx, dy);
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function createHandTrackerState(viewportWidth = 1280, viewportHeight = 720): HandTrackerState {
  return {
    cursorX: viewportWidth * 0.5,
    cursorY: viewportHeight * 0.5,
    initialized: false,
    isPinching: false,
    lastClickAt: 0,
    lastScrollY: null,
    swipeAnchorX: null,
    swipeAnchorAt: 0,
    lastSwipeAt: 0,
    fistHoldStartAt: null,
    fistTriggered: false,
    lastGesture: 'none',
    stableGesture: 'none',
    candidateGesture: 'none',
    candidateFrames: 0,
  };
}

/**
 * Classifies a 21-point MediaPipe hand landmark array into a gesture using
 * scale-normalized wrist-to-tip ratios (rotation- and distance-invariant).
 */
export function classifyHandLandmarks(
  landmarks: HandLandmark[] | null | undefined,
  wasPinching = false
): GestureClassification {
  if (!landmarks || landmarks.length < 21) {
    return {
      gesture: 'none',
      pinchRatio: 1,
      palmScale: 0,
      fingers: { thumb: false, index: false, middle: false, ring: false, pinky: false },
      anchor: { x: 0.5, y: 0.5 },
    };
  }

  const wrist = landmarks[0];
  const thumbCmc = landmarks[1];
  const thumbMcp = landmarks[2];
  const thumbIp = landmarks[3];
  const thumbTip = landmarks[4];

  const indexMcp = landmarks[5];
  const indexPip = landmarks[6];
  const indexTip = landmarks[8];

  const middleMcp = landmarks[9];
  const middlePip = landmarks[10];
  const middleTip = landmarks[12];

  const ringMcp = landmarks[13];
  const ringPip = landmarks[14];
  const ringTip = landmarks[16];

  const pinkyMcp = landmarks[17];
  const pinkyPip = landmarks[18];
  const pinkyTip = landmarks[20];

  // Palm scale = wrist to middle MCP (fallback to index MCP if collapsed)
  const palmScale = Math.max(0.04, dist2d(wrist, middleMcp), dist2d(wrist, indexMcp));

  // A finger is extended when its tip is meaningfully farther from the wrist than its PIP joint
  const isFingerExtended = (mcp: HandLandmark, pip: HandLandmark, tip: HandLandmark): boolean => {
    const dTip = dist2d(wrist, tip);
    const dPip = dist2d(wrist, pip);
    const dMcp = dist2d(wrist, mcp);
    return dTip > dPip * 1.12 && dTip > dMcp * 1.25;
  };

  const index = isFingerExtended(indexMcp, indexPip, indexTip);
  const middle = isFingerExtended(middleMcp, middlePip, middleTip);
  const ring = isFingerExtended(ringMcp, ringPip, ringTip);
  const pinky = isFingerExtended(pinkyMcp, pinkyPip, pinkyTip);

  // Thumb is extended when tip is farther from pinky MCP than thumb IP & CMC-to-tip exceeds palm ratio
  const thumb =
    dist2d(thumbTip, pinkyMcp) > dist2d(thumbIp, pinkyMcp) * 1.08 &&
    dist2d(thumbTip, thumbCmc) > palmScale * 0.65 &&
    dist2d(thumbTip, indexMcp) > palmScale * 0.42;

  const pinchDist = dist2d(thumbTip, indexTip);
  const pinchRatio = pinchDist / palmScale;
  const indexLifted = dist2d(wrist, indexTip) > palmScale * 1.15;

  // Hysteresis prevents jittery clicking near the pinch boundary;
  // requiring indexLifted ensures a closed fist never falsely triggers a pinch click
  const pinchThreshold = wasPinching ? 0.5 : 0.36;
  const isPinch =
    indexLifted &&
    pinchRatio <= pinchThreshold &&
    dist2d(thumbTip, thumbMcp) > palmScale * 0.2;

  let gesture: HandGestureType;
  if (isPinch && !(ring && pinky && middle && pinchRatio > 0.34)) {
    gesture = 'pinch';
  } else if (index && middle && ring && pinky) {
    gesture = 'open_palm';
  } else if (index && middle && !ring && !pinky) {
    gesture = 'peace';
  } else if (index && !middle && !ring && !pinky) {
    gesture = 'point';
  } else if (!index && !middle && !ring && !pinky) {
    gesture = 'fist';
  } else {
    // Partial curl (e.g. index + middle + ring) defaults to pointing so cursor stays responsive
    gesture = index ? 'point' : 'open_palm';
  }

  // Anchor point: use midpoint of thumb+index when pinching for steady click coordinates,
  // index fingertip when pointing, and midpoint of index+middle tips when scrolling
  let anchor = { x: indexTip.x, y: indexTip.y };
  if (gesture === 'pinch') {
    anchor = {
      x: (thumbTip.x + indexTip.x) * 0.5,
      y: (thumbTip.y + indexTip.y) * 0.5,
    };
  } else if (gesture === 'peace') {
    anchor = {
      x: (indexTip.x + middleTip.x) * 0.5,
      y: (indexTip.y + middleTip.y) * 0.5,
    };
  } else if (gesture === 'open_palm' || gesture === 'fist') {
    anchor = {
      x: middleMcp.x,
      y: middleMcp.y,
    };
  }

  return {
    gesture,
    pinchRatio,
    palmScale,
    fingers: { thumb, index, middle, ring, pinky },
    anchor,
  };
}

/**
 * Maps normalized camera coordinates (0..1) into screen viewport coordinates (px),
 * applying optional horizontal mirroring, inner active margin expansion, and sensitivity.
 */
export function mapHandToViewport(
  normX: number,
  normY: number,
  viewportWidth: number,
  viewportHeight: number,
  settings: CursorSettings = DEFAULT_CURSOR_SETTINGS
): { x: number; y: number } {
  const mx = clamp(settings.marginX, 0.02, 0.32);
  const my = clamp(settings.marginY, 0.02, 0.32);
  const sens = clamp(settings.sensitivity, 0.5, 2.0);

  const mirroredX = settings.mirrorX ? 1 - normX : normX;

  // Remap [margin .. 1 - margin] to [0 .. 1]
  const activeX = (mirroredX - mx) / Math.max(0.1, 1 - 2 * mx);
  const activeY = (normY - my) / Math.max(0.1, 1 - 2 * my);

  // Scale around center by sensitivity
  const scaledX = 0.5 + (activeX - 0.5) * sens;
  const scaledY = 0.5 + (activeY - 0.5) * sens;

  return {
    x: clamp(scaledX, 0, 1) * Math.max(1, viewportWidth),
    y: clamp(scaledY, 0, 1) * Math.max(1, viewportHeight),
  };
}

/**
 * Adapts cursor active-zone margins for portrait mobile front cameras so a user holding
 * a phone in one hand can comfortably reach all 4 corners of the screen.
 */
export function getResponsiveCursorSettings(
  viewportWidth: number,
  viewportHeight: number,
  base: CursorSettings = DEFAULT_CURSOR_SETTINGS
): CursorSettings {
  const isMobilePortrait = viewportWidth < 768 && viewportHeight > viewportWidth;
  if (!isMobilePortrait) return base;
  return {
    ...base,
    marginX: Math.max(base.marginX, 0.18),
    marginY: Math.max(base.marginY, 0.16),
    scrollGain: Math.round(base.scrollGain * 0.85),
  };
}

export interface CoverCropRect {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
}

/**
 * Computes source crop rectangle (`object-cover`) so portrait or landscape mobile
 * front-camera video draws into any preview canvas without distortion.
 */
export function computeCoverTransform(
  srcWidth: number,
  srcHeight: number,
  dstWidth: number,
  dstHeight: number
): CoverCropRect {
  const swSafe = Math.max(1, srcWidth);
  const shSafe = Math.max(1, srcHeight);
  const srcAspect = swSafe / shSafe;
  const dstAspect = Math.max(1, dstWidth) / Math.max(1, dstHeight);

  if (srcAspect > dstAspect) {
    // Source is wider than destination -> crop left & right evenly
    const cropW = shSafe * dstAspect;
    return {
      sx: (swSafe - cropW) * 0.5,
      sy: 0,
      sw: cropW,
      sh: shSafe,
    };
  }

  // Source is taller (e.g. mobile portrait 480x640) -> crop top & bottom evenly
  const cropH = swSafe / dstAspect;
  return {
    sx: 0,
    sy: (shSafe - cropH) * 0.5,
    sw: swSafe,
    sh: cropH,
  };
}

/**
 * Projects a normalized MediaPipe hand landmark (0..1 in source video frame) onto
 * a cover-cropped preview canvas so the skeleton stays pixel-aligned on mobile portrait cameras.
 */
export function mapLandmarkToCoverCanvas(
  pt: HandLandmark,
  srcWidth: number,
  srcHeight: number,
  dstWidth: number,
  dstHeight: number,
  mirror: boolean
): { x: number; y: number } {
  const crop = computeCoverTransform(srcWidth, srcHeight, dstWidth, dstHeight);
  const rawX = pt.x * srcWidth;
  const rawY = pt.y * srcHeight;
  const normCroppedX = (rawX - crop.sx) / crop.sw;
  const normCroppedY = (rawY - crop.sy) / crop.sh;
  return {
    x: (mirror ? 1 - normCroppedX : normCroppedX) * dstWidth,
    y: normCroppedY * dstHeight,
  };
}

/**
 * Adaptive velocity-aware cursor smoother (One-Euro inspired):
 * - Tiny tremor movements get strong smoothing (alpha ~ 0.16) for rock-steady clicking.
 * - Large purposeful hand sweeps get crisp responsiveness (alpha ~ 0.68).
 */
export function smoothCursorPosition(
  prevX: number,
  prevY: number,
  targetX: number,
  targetY: number,
  viewportWidth: number
): { x: number; y: number } {
  const delta = Math.hypot(targetX - prevX, targetY - prevY);
  const normalizedSpeed = delta / Math.max(320, viewportWidth);

  // Deadzone suppresses sub-2px sensor jitter when holding still to pinch-click
  if (delta < 2.2) {
    return { x: prevX, y: prevY };
  }

  const alpha = clamp(0.18 + normalizedSpeed * 4.8, 0.18, 0.72);
  return {
    x: prevX + (targetX - prevX) * alpha,
    y: prevY + (targetY - prevY) * alpha,
  };
}

/**
 * Advances the gesture state machine by one frame and outputs smoothed cursor position
 * plus any discrete website control actions (click, scroll, swipe section, back/top).
 */
export function processHandFrame(
  prev: HandTrackerState,
  landmarks: HandLandmark[] | null | undefined,
  viewportWidth: number,
  viewportHeight: number,
  nowMs: number,
  settings: CursorSettings = DEFAULT_CURSOR_SETTINGS
): HandFrameResult {
  const classification = classifyHandLandmarks(landmarks, prev.isPinching);
  const actions: HandDiscreteAction[] = [];

  if (classification.gesture === 'none') {
    return {
      nextState: {
        ...prev,
        isPinching: false,
        lastScrollY: null,
        swipeAnchorX: null,
        fistHoldStartAt: null,
        fistTriggered: false,
        lastGesture: 'none',
        stableGesture: 'none',
        candidateGesture: 'none',
        candidateFrames: 0,
      },
      classification,
      cursorX: prev.cursorX,
      cursorY: prev.cursorY,
      isPinching: false,
      actions,
    };
  }

  // Stabilize gesture changes across 2 frames (instant for pinch to keep clicks snappy)
  let stableGesture = prev.stableGesture;
  let candidateGesture = prev.candidateGesture;
  let candidateFrames = prev.candidateFrames;

  if (classification.gesture === 'pinch') {
    stableGesture = 'pinch';
    candidateGesture = 'pinch';
    candidateFrames = 2;
  } else if (classification.gesture === prev.candidateGesture) {
    candidateFrames = Math.min(10, prev.candidateFrames + 1);
    if (candidateFrames >= 2) {
      stableGesture = classification.gesture;
    }
  } else {
    candidateGesture = classification.gesture;
    candidateFrames = 1;
    if (prev.stableGesture === 'none') {
      stableGesture = classification.gesture;
    }
  }

  // Map hand anchor into viewport coordinates
  const rawTarget = mapHandToViewport(
    classification.anchor.x,
    classification.anchor.y,
    viewportWidth,
    viewportHeight,
    settings
  );

  // Move cursor during pointing; freeze minor jitter on pinch onset so clicks land accurately
  let nextCursorX = prev.cursorX;
  let nextCursorY = prev.cursorY;

  if (!prev.initialized) {
    nextCursorX = rawTarget.x;
    nextCursorY = rawTarget.y;
  } else if (stableGesture === 'point') {
    const smoothed = smoothCursorPosition(
      prev.cursorX,
      prev.cursorY,
      rawTarget.x,
      rawTarget.y,
      viewportWidth
    );
    nextCursorX = smoothed.x;
    nextCursorY = smoothed.y;
  } else if (stableGesture === 'pinch') {
    // Allow very gentle movement while pinching, but avoid snapping away on finger closure
    const delta = Math.hypot(rawTarget.x - prev.cursorX, rawTarget.y - prev.cursorY);
    if (delta > 36) {
      const smoothed = smoothCursorPosition(
        prev.cursorX,
        prev.cursorY,
        rawTarget.x,
        rawTarget.y,
        viewportWidth
      );
      nextCursorX = smoothed.x;
      nextCursorY = smoothed.y;
    }
  } else if (stableGesture === 'peace') {
    // Lightly track horizontal position during two-finger scroll
    const smoothed = smoothCursorPosition(
      prev.cursorX,
      prev.cursorY,
      rawTarget.x,
      prev.cursorY,
      viewportWidth
    );
    nextCursorX = smoothed.x;
  }

  let isPinching = prev.isPinching;
  let lastClickAt = prev.lastClickAt;
  if (stableGesture === 'pinch') {
    if (!prev.isPinching && nowMs - prev.lastClickAt >= 360) {
      actions.push({
        type: 'click',
        x: Math.round(nextCursorX),
        y: Math.round(nextCursorY),
      });
      lastClickAt = nowMs;
    }
    isPinching = true;
  } else {
    isPinching = false;
  }

  // Two-finger (peace) vertical scroll
  let lastScrollY = prev.lastScrollY;
  if (stableGesture === 'peace') {
    const currentNormY = classification.anchor.y;
    if (lastScrollY !== null) {
      const dy = currentNormY - lastScrollY;
      if (Math.abs(dy) >= 0.004) {
        // Moving fingers UP scrolls content DOWN (natural touch-like scrolling)
        const scrollPx = Math.round(-dy * settings.scrollGain);
        if (scrollPx !== 0) {
          actions.push({
            type: 'scroll',
            deltaY: scrollPx,
            x: Math.round(nextCursorX),
            y: Math.round(nextCursorY),
          });
        }
      }
    }
    lastScrollY = currentNormY;
  } else {
    lastScrollY = null;
  }

  // Open-palm horizontal swipe switches app sections (Prev / Next)
  let swipeAnchorX = prev.swipeAnchorX;
  let swipeAnchorAt = prev.swipeAnchorAt;
  let lastSwipeAt = prev.lastSwipeAt;
  if (stableGesture === 'open_palm') {
    const palmX = settings.mirrorX ? 1 - classification.anchor.x : classification.anchor.x;
    if (swipeAnchorX === null || nowMs - swipeAnchorAt > 650) {
      swipeAnchorX = palmX;
      swipeAnchorAt = nowMs;
    } else if (nowMs - lastSwipeAt >= 900) {
      const dx = palmX - swipeAnchorX;
      if (dx >= 0.2) {
        actions.push({ type: 'swipe_next' });
        lastSwipeAt = nowMs;
        swipeAnchorX = palmX;
        swipeAnchorAt = nowMs;
      } else if (dx <= -0.2) {
        actions.push({ type: 'swipe_prev' });
        lastSwipeAt = nowMs;
        swipeAnchorX = palmX;
        swipeAnchorAt = nowMs;
      }
    }
  } else {
    swipeAnchorX = null;
    swipeAnchorAt = 0;
  }

  // Fist hold (>= 550ms) triggers Escape / Back / Scroll-to-Top once per hold
  let fistHoldStartAt = prev.fistHoldStartAt;
  let fistTriggered = prev.fistTriggered;
  if (stableGesture === 'fist') {
    if (fistHoldStartAt === null) {
      fistHoldStartAt = nowMs;
      fistTriggered = false;
    } else if (!fistTriggered && nowMs - fistHoldStartAt >= 550) {
      actions.push({ type: 'back_or_top' });
      fistTriggered = true;
    }
  } else {
    fistHoldStartAt = null;
    fistTriggered = false;
  }

  const nextState: HandTrackerState = {
    cursorX: nextCursorX,
    cursorY: nextCursorY,
    initialized: true,
    isPinching,
    lastClickAt,
    lastScrollY,
    swipeAnchorX,
    swipeAnchorAt,
    lastSwipeAt,
    fistHoldStartAt,
    fistTriggered,
    lastGesture: classification.gesture,
    stableGesture,
    candidateGesture,
    candidateFrames,
  };

  return {
    nextState,
    classification,
    cursorX: nextCursorX,
    cursorY: nextCursorY,
    isPinching,
    actions,
  };
}

/**
 * Generates anatomically consistent 21-point MediaPipe hand landmarks at `(anchorX, anchorY)`
 * for Demo Pad testing and deterministic automated verification.
 */
export function generateSimulatedHandPose(
  gesture: Exclude<HandGestureType, 'none'>,
  anchorX = 0.5,
  anchorY = 0.5,
  scale = 0.16
): HandLandmark[] {
  // Build relative to wrist = (0, 0), pointing upward (-Y)
  const makeFinger = (
    baseX: number,
    baseY: number,
    extended: boolean,
    lengthScale = 1
  ): [HandLandmark, HandLandmark, HandLandmark, HandLandmark] => {
    const mcp = { x: baseX, y: baseY };
    if (extended) {
      return [
        mcp,
        { x: baseX, y: baseY - scale * 0.45 * lengthScale },
        { x: baseX, y: baseY - scale * 0.8 * lengthScale },
        { x: baseX, y: baseY - scale * 1.15 * lengthScale },
      ];
    }
    // Curled finger: tip curls back close to MCP/wrist
    return [
      mcp,
      { x: baseX, y: baseY - scale * 0.22 * lengthScale },
      { x: baseX, y: baseY - scale * 0.06 * lengthScale },
      { x: baseX, y: baseY + scale * 0.08 * lengthScale },
    ];
  };

  const indexExt = gesture === 'point' || gesture === 'peace' || gesture === 'open_palm' || gesture === 'pinch';
  const middleExt = gesture === 'peace' || gesture === 'open_palm';
  const ringExt = gesture === 'open_palm';
  const pinkyExt = gesture === 'open_palm';

  const wrist = { x: 0, y: 0 };
  const indexPts = makeFinger(-scale * 0.32, -scale * 0.9, indexExt, 1.0);
  const middlePts = makeFinger(-scale * 0.08, -scale * 1.0, middleExt, 1.08);
  const ringPts = makeFinger(scale * 0.16, -scale * 0.94, ringExt, 1.0);
  const pinkyPts = makeFinger(scale * 0.38, -scale * 0.82, pinkyExt, 0.82);

  let thumbPts: [HandLandmark, HandLandmark, HandLandmark, HandLandmark];
  if (gesture === 'pinch') {
    // Bring thumb tip directly onto index tip
    const targetTip = { x: indexPts[3].x + scale * 0.04, y: indexPts[3].y + scale * 0.04 };
    thumbPts = [
      { x: -scale * 0.34, y: -scale * 0.25 },
      { x: -scale * 0.5, y: -scale * 0.65 },
      { x: -scale * 0.44, y: -scale * 1.25 },
      targetTip,
    ];
  } else if (gesture === 'open_palm') {
    thumbPts = [
      { x: -scale * 0.34, y: -scale * 0.25 },
      { x: -scale * 0.58, y: -scale * 0.55 },
      { x: -scale * 0.78, y: -scale * 0.85 },
      { x: -scale * 0.95, y: -scale * 1.1 },
    ];
  } else {
    thumbPts = [
      { x: -scale * 0.3, y: -scale * 0.22 },
      { x: -scale * 0.4, y: -scale * 0.45 },
      { x: -scale * 0.32, y: -scale * 0.62 },
      { x: -scale * 0.2, y: -scale * 0.68 },
    ];
  }

  const raw: HandLandmark[] = [
    wrist,
    ...thumbPts,
    ...indexPts,
    ...middlePts,
    ...ringPts,
    ...pinkyPts,
  ];

  // Translate so the gesture's control anchor lands precisely at (anchorX, anchorY)
  const refPoint =
    gesture === 'pinch'
      ? { x: (raw[4].x + raw[8].x) * 0.5, y: (raw[4].y + raw[8].y) * 0.5 }
      : gesture === 'peace'
        ? { x: (raw[8].x + raw[12].x) * 0.5, y: (raw[8].y + raw[12].y) * 0.5 }
        : gesture === 'point'
          ? raw[8]
          : raw[9];

  const offsetX = anchorX - refPoint.x;
  const offsetY = anchorY - refPoint.y;

  return raw.map((pt) => ({
    x: clamp(pt.x + offsetX, 0, 1),
    y: clamp(pt.y + offsetY, 0, 1),
    z: 0,
  }));
}
