import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { motion } from 'motion/react';
import {
  Camera,
  ChevronDown,
  ChevronUp,
  GripVertical,
  Hand,
  HelpCircle,
  Minimize2,
  Maximize2,
  Pause,
  Play,
  RefreshCw,
  Sliders,
  SwitchCamera,
  X,
} from 'lucide-react';
import {
  clampHudPosition,
  snapHudToNearEdge,
  type HudPosition,
} from '../utils/draggableHud';
import {
  buildHandCameraConstraintAttempts,
  classifyCameraError,
  getCameraLabel,
  shouldAbortCameraFallback,
  toggleFacingMode,
  type CameraFacingMode,
} from '../utils/cameraConstraints';
import {
  createHandTrackerState,
  DEFAULT_CURSOR_SETTINGS,
  generateSimulatedHandPose,
  getResponsiveCursorSettings,
  HAND_SKELETON_CONNECTIONS,
  mapLandmarkToCoverCanvas,
  processHandFrame,
  type CursorSettings,
  type HandDiscreteAction,
  type HandGestureType,
  type HandLandmark,
  type HandTrackerState,
} from '../utils/handGestureEngine';
import {
  runSyncWithTfliteLogFilter,
  runWithTfliteLogFilter,
} from '../utils/tfliteLogFilter';
import type { NavSection } from './Sidebar';

const SECTION_ORDER: NavSection[] = [
  'overview',
  'trainees',
  'assessments',
  'ml',
  'pose',
  'reports',
];

const GESTURE_LABELS: Record<HandGestureType, string> = {
  none: 'No hand detected',
  point: 'Point · Moving cursor',
  pinch: 'Pinch · Click',
  peace: 'Two fingers · Scroll',
  open_palm: 'Open palm · Swipe tabs',
  fist: 'Fist · Close / Top',
};

interface HandGestureControllerProps {
  enabled: boolean;
  activeSection: NavSection;
  onChangeSection: (section: NavSection) => void;
  onClose: () => void;
}

interface ClickRipple {
  id: number;
  x: number;
  y: number;
}

interface HoverRect {
  left: number;
  top: number;
  width: number;
  height: number;
  label: string;
}

declare global {
  interface Window {
    __handGestureTest?: {
      injectPose: (
        gesture: Exclude<HandGestureType, 'none'>,
        normX: number,
        normY: number,
        nowMs?: number
      ) => { cursorX: number; cursorY: number; actions: HandDiscreteAction[] };
      getCursor: () => { x: number; y: number; gesture: HandGestureType; hoveredLabel: string | null };
    };
  }
}

function findInteractiveElement(x: number, y: number): HTMLElement | null {
  const stack = document.elementsFromPoint(x, y);
  for (const el of stack) {
    if (!(el instanceof HTMLElement)) continue;
    if (el.closest('[data-hand-cursor="true"]')) continue;
    const interactive = el.closest<HTMLElement>(
      'button, a[href], input, select, textarea, label, [role="button"], [role="tab"], [tabindex]:not([tabindex="-1"])'
    );
    if (interactive && !interactive.hasAttribute('disabled')) {
      return interactive;
    }
    if (el !== document.body && el !== document.documentElement) {
      return el;
    }
  }
  return null;
}

function getReadableLabel(el: HTMLElement | null): string {
  if (!el) return '';
  const aria = el.getAttribute('aria-label')?.trim();
  if (aria) return aria.slice(0, 32);
  const text = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
  if (text) return text.slice(0, 32);
  if (el instanceof HTMLInputElement && el.placeholder) return el.placeholder.slice(0, 32);
  return el.tagName.toLowerCase();
}

function findScrollableContainer(x: number, y: number): HTMLElement | null {
  const stack = document.elementsFromPoint(x, y);
  for (const raw of stack) {
    if (!(raw instanceof HTMLElement)) continue;
    if (raw.closest('[data-hand-cursor="true"]')) continue;
    let node: HTMLElement | null = raw;
    while (node && node !== document.body && node !== document.documentElement) {
      const style = window.getComputedStyle(node);
      const overflowY = style.overflowY;
      if (
        (overflowY === 'auto' || overflowY === 'scroll') &&
        node.scrollHeight > node.clientHeight + 8
      ) {
        return node;
      }
      node = node.parentElement;
    }
    break;
  }
  return null;
}

function drawHandPreview(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  landmarks: HandLandmark[] | null,
  gesture: HandGestureType,
  video: HTMLVideoElement | null,
  isLiveCamera: boolean,
  mirror: boolean,
  marginX: number,
  marginY: number
) {
  ctx.clearRect(0, 0, width, height);

  const hasVideoFrame = Boolean(
    isLiveCamera && video && video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0
  );

  if (isLiveCamera) {
    // Live <video> renders hardware-accelerated directly underneath this transparent canvas.
    // Apply only a light edge scrim so the 21-point hand skeleton remains crisp in bright rooms.
    ctx.fillStyle = 'rgba(15, 23, 42, 0.12)';
    ctx.fillRect(0, 0, width, height);
  } else {
    ctx.fillStyle = '#0B1220';
    ctx.fillRect(0, 0, width, height);
    // Subtle coordinate grid for Demo Pad
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.12)';
    ctx.lineWidth = 1;
    for (let x = 32; x < width; x += 32) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
    }
    for (let y = 32; y < height; y += 32) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }
  }

  // Active screen-mapping frame guide
  ctx.save();
  ctx.strokeStyle = 'rgba(16, 185, 129, 0.45)';
  ctx.setLineDash([4, 4]);
  ctx.lineWidth = 1;
  ctx.strokeRect(
    marginX * width,
    marginY * height,
    (1 - 2 * marginX) * width,
    (1 - 2 * marginY) * height
  );
  ctx.restore();

  if (!landmarks || landmarks.length < 21) return;

  const toCanvas = (pt: HandLandmark) =>
    hasVideoFrame && video
      ? mapLandmarkToCoverCanvas(pt, video.videoWidth, video.videoHeight, width, height, mirror)
      : {
          x: (mirror ? 1 - pt.x : pt.x) * width,
          y: pt.y * height,
        };

  // Draw 21-point hand skeleton
  ctx.strokeStyle = gesture === 'pinch' ? '#F59E0B' : '#10B981';
  ctx.lineWidth = 2;
  for (const [a, b] of HAND_SKELETON_CONNECTIONS) {
    const p1 = toCanvas(landmarks[a]);
    const p2 = toCanvas(landmarks[b]);
    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y);
    ctx.lineTo(p2.x, p2.y);
    ctx.stroke();
  }

  // Highlight pinch bridge between thumb tip (4) and index tip (8)
  const thumbTip = toCanvas(landmarks[4]);
  const indexTip = toCanvas(landmarks[8]);
  ctx.save();
  ctx.strokeStyle = gesture === 'pinch' ? '#FBBF24' : 'rgba(255,255,255,0.35)';
  ctx.lineWidth = gesture === 'pinch' ? 3 : 1;
  ctx.beginPath();
  ctx.moveTo(thumbTip.x, thumbTip.y);
  ctx.lineTo(indexTip.x, indexTip.y);
  ctx.stroke();
  ctx.restore();

  for (let i = 0; i < landmarks.length; i++) {
    const p = toCanvas(landmarks[i]);
    const isTip = i === 4 || i === 8 || i === 12 || i === 16 || i === 20;
    ctx.beginPath();
    ctx.arc(p.x, p.y, isTip ? 3.5 : 2.2, 0, Math.PI * 2);
    ctx.fillStyle =
      i === 8
        ? gesture === 'pinch'
          ? '#F59E0B'
          : '#34D399'
        : isTip
          ? '#FFFFFF'
          : '#94A3B8';
    ctx.fill();
  }
}

export function HandGestureController({
  enabled,
  activeSection,
  onChangeSection,
  onClose,
}: HandGestureControllerProps) {
  const [sourceMode, setSourceMode] = useState<'webcam' | 'demo'>('webcam');
  const [facingMode, setFacingMode] = useState<CameraFacingMode>('user');
  const [cameraState, setCameraState] = useState<'idle' | 'loading' | 'live' | 'error'>('idle');
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [modelState, setModelState] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [modelError, setModelError] = useState<string | null>(null);
  const [paused, setPaused] = useState(false);
  const [minimized, setMinimized] = useState(false);
  const [showGuide, setShowGuide] = useState(false);
  const [sensitivity, setSensitivity] = useState(DEFAULT_CURSOR_SETTINGS.sensitivity);
  const [mirrorCamera, setMirrorCamera] = useState(true);
  const activeDeviceIdRef = useRef<string | undefined>(undefined);
  const isSwitchingLensRef = useRef<boolean>(false);
  const cameraSessionIdRef = useRef<number>(0);
  const cameraStateRef = useRef<'idle' | 'loading' | 'live' | 'error'>('idle');

  const [gesture, setGesture] = useState<HandGestureType>('none');
  const [isPinching, setIsPinching] = useState(false);
  const [lastActionNote, setLastActionNote] = useState<string | null>(null);
  const [hoverRect, setHoverRect] = useState<HoverRect | null>(null);
  const [ripples, setRipples] = useState<ClickRipple[]>([]);

  // Draggable HUD state (null = default bottom-left position; otherwise viewport-clamped {x, y})
  const [hudPos, setHudPos] = useState<HudPosition | null>(() => {
    if (typeof window === 'undefined') return null;
    try {
      const saved = window.localStorage.getItem('military_fit_hand_hud_pos');
      if (!saved) return null;
      const parsed = JSON.parse(saved) as Partial<HudPosition>;
      if (typeof parsed.x === 'number' && typeof parsed.y === 'number') {
        return { x: parsed.x, y: parsed.y };
      }
    } catch {
      // Ignore storage errors
    }
    return null;
  });
  const [isDraggingHud, setIsDraggingHud] = useState(false);
  const hudCardRef = useRef<HTMLElement | null>(null);
  const dragSessionRef = useRef<{
    pointerId: number;
    startClientX: number;
    startClientY: number;
    originX: number;
    originY: number;
    cardW: number;
    cardH: number;
  } | null>(null);

  // Demo pad interactive state (ref mirrors state so gesture transitions never reset trackerRef)
  const [demoGesture, setDemoGesture] = useState<Exclude<HandGestureType, 'none'>>('point');
  const demoGestureRef = useRef<Exclude<HandGestureType, 'none'>>('point');
  const demoPosRef = useRef<{ x: number; y: number }>({ x: 0.5, y: 0.5 });

  const updateDemoGesture = useCallback((next: Exclude<HandGestureType, 'none'>) => {
    demoGestureRef.current = next;
    setDemoGesture(next);
  }, []);

  // DOM & engine refs for 60fps zero-re-render cursor tracking
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const cursorRef = useRef<HTMLDivElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number>(0);
  const landmarkerRef = useRef<{
    detectForVideo: (video: HTMLVideoElement, timestampMs: number) => { landmarks?: HandLandmark[][] };
  } | null>(null);
  const lastDetectTsRef = useRef<number>(0);
  const trackerRef = useRef<HandTrackerState>(
    createHandTrackerState(
      typeof window !== 'undefined' ? window.innerWidth : 1280,
      typeof window !== 'undefined' ? window.innerHeight : 720
    )
  );
  const activeSectionRef = useRef<NavSection>(activeSection);
  const pausedRef = useRef<boolean>(paused);
  const settingsRef = useRef<CursorSettings>({
    ...DEFAULT_CURSOR_SETTINGS,
    sensitivity,
    mirrorX: mirrorCamera,
  });
  const lastUiSyncRef = useRef<number>(0);
  const rippleIdRef = useRef<number>(0);
  const actionToastTimerRef = useRef<number | null>(null);
  const hoveredLabelRef = useRef<string | null>(null);

  useEffect(() => {
    activeSectionRef.current = activeSection;
  }, [activeSection]);

  useEffect(() => {
    pausedRef.current = paused;
  }, [paused]);

  useEffect(() => {
    settingsRef.current = {
      ...DEFAULT_CURSOR_SETTINGS,
      sensitivity,
      mirrorX: sourceMode === 'webcam' ? mirrorCamera : false,
    };
  }, [sensitivity, mirrorCamera, sourceMode]);

  useEffect(() => {
    cameraStateRef.current = cameraState;
  }, [cameraState]);

  const handleToggleFacingCamera = useCallback(() => {
    isSwitchingLensRef.current = true;
    setFacingMode((prev) => {
      const next = toggleFacingMode(prev);
      setMirrorCamera(next === 'user');
      return next;
    });
  }, []);

  const showActionFeedback = useCallback((note: string) => {
    setLastActionNote(note);
    if (actionToastTimerRef.current !== null) {
      window.clearTimeout(actionToastTimerRef.current);
    }
    actionToastTimerRef.current = window.setTimeout(() => {
      setLastActionNote(null);
    }, 2200);
  }, []);

  const triggerClickRipple = useCallback((x: number, y: number) => {
    rippleIdRef.current += 1;
    const id = rippleIdRef.current;
    setRipples((prev) => [...prev.slice(-3), { id, x, y }]);
    window.setTimeout(() => {
      setRipples((prev) => prev.filter((r) => r.id !== id));
    }, 450);
  }, []);

  const executeDiscreteAction = useCallback(
    (action: HandDiscreteAction) => {
      if (action.type === 'click') {
        triggerClickRipple(action.x, action.y);
        const target = findInteractiveElement(action.x, action.y);
        if (target) {
          const eventInit: MouseEventInit = {
            bubbles: true,
            cancelable: true,
            view: window,
            clientX: action.x,
            clientY: action.y,
            button: 0,
          };
          try {
            target.dispatchEvent(new PointerEvent('pointerdown', { ...eventInit, pointerId: 1 }));
          } catch {
            // PointerEvent fallback
          }
          target.dispatchEvent(new MouseEvent('mousedown', eventInit));
          try {
            target.dispatchEvent(new PointerEvent('pointerup', { ...eventInit, pointerId: 1 }));
          } catch {
            // PointerEvent fallback
          }
          target.dispatchEvent(new MouseEvent('mouseup', eventInit));
          if (
            target instanceof HTMLInputElement ||
            target instanceof HTMLTextAreaElement ||
            target instanceof HTMLSelectElement
          ) {
            target.focus();
          }
          target.click();
          const label = getReadableLabel(target);
          showActionFeedback(label ? `Clicked "${label}"` : 'Pinch click');
        } else {
          showActionFeedback('Pinch click');
        }
        return;
      }

      if (action.type === 'scroll') {
        const scrollable = findScrollableContainer(action.x, action.y);
        if (scrollable) {
          scrollable.scrollBy({ top: action.deltaY, behavior: 'auto' });
        } else {
          window.scrollBy({ top: action.deltaY, behavior: 'auto' });
        }
        showActionFeedback(action.deltaY > 0 ? 'Scrolling down' : 'Scrolling up');
        return;
      }

      if (action.type === 'swipe_next' || action.type === 'swipe_prev') {
        const idx = SECTION_ORDER.indexOf(activeSectionRef.current);
        const delta = action.type === 'swipe_next' ? 1 : -1;
        const nextIdx = (idx + delta + SECTION_ORDER.length) % SECTION_ORDER.length;
        const nextSec = SECTION_ORDER[nextIdx];
        onChangeSection(nextSec);
        showActionFeedback(
          `${action.type === 'swipe_next' ? 'Next' : 'Previous'} tab · ${nextSec}`
        );
        return;
      }

      if (action.type === 'back_or_top') {
        const openDialog = document.querySelector<HTMLElement>('[role="dialog"]');
        const closeBtn = openDialog?.querySelector<HTMLButtonElement>(
          'button[aria-label*="Close"], button[aria-label*="close"]'
        );
        if (closeBtn) {
          closeBtn.click();
          showActionFeedback('Closed active dialog');
        } else {
          window.scrollTo({ top: 0, behavior: 'smooth' });
          showActionFeedback('Scrolled to top');
        }
      }
    },
    [onChangeSection, showActionFeedback, triggerClickRipple]
  );

  const applyLandmarksFrame = useCallback(
    (
      landmarks: HandLandmark[] | null,
      nowMs: number,
      overrideSettings?: CursorSettings
    ) => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const activeSettings = getResponsiveCursorSettings(
        vw,
        vh,
        overrideSettings ?? settingsRef.current
      );

      const result = processHandFrame(
        trackerRef.current,
        pausedRef.current ? null : landmarks,
        vw,
        vh,
        nowMs,
        activeSettings
      );
      trackerRef.current = result.nextState;

      // Update virtual cursor immediately via GPU transform (zero React re-renders)
      if (cursorRef.current) {
        cursorRef.current.style.transform = `translate3d(${result.cursorX}px, ${result.cursorY}px, 0)`;
      }

      // Draw hand skeleton overlay when PIP is visible
      const canvas = canvasRef.current;
      const ctx = canvas?.getContext('2d');
      if (canvas && ctx) {
        drawHandPreview(
          ctx,
          canvas.width,
          canvas.height,
          landmarks,
          result.nextState.stableGesture,
          sourceMode === 'webcam' ? videoRef.current : null,
          sourceMode === 'webcam' && cameraStateRef.current === 'live',
          activeSettings.mirrorX,
          activeSettings.marginX,
          activeSettings.marginY
        );
      }

      // Dispatch any triggered website control actions
      for (const action of result.actions) {
        executeDiscreteAction(action);
      }

      // Throttle HUD & hover outline React updates (~14fps) for smooth UI without overhead
      if (nowMs - lastUiSyncRef.current > 70 || result.actions.length > 0) {
        lastUiSyncRef.current = nowMs;
        setGesture(pausedRef.current ? 'none' : result.nextState.stableGesture);
        setIsPinching(result.isPinching);

        if (!pausedRef.current && result.nextState.stableGesture !== 'none') {
          const hovered = findInteractiveElement(result.cursorX, result.cursorY);
          const isRealControl =
            hovered &&
            hovered.matches('button, a[href], input, select, textarea, [role="button"], [role="tab"]') &&
            !hovered.closest('[data-hand-hud="true"]');
          if (isRealControl) {
            const rect = hovered.getBoundingClientRect();
            const label = getReadableLabel(hovered);
            hoveredLabelRef.current = label;
            setHoverRect({
              left: rect.left,
              top: rect.top,
              width: rect.width,
              height: rect.height,
              label,
            });
          } else {
            hoveredLabelRef.current = null;
            setHoverRect(null);
          }
        } else {
          hoveredLabelRef.current = null;
          setHoverRect(null);
        }
      }

      return result;
    },
    [executeDiscreteAction, sourceMode]
  );

  // Clean up webcam stream & animation frame
  const stopTrackingLoop = useCallback(() => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  // Expose deterministic test hook while Hand Gesture Controller is active
  useEffect(() => {
    if (!enabled) {
      delete window.__handGestureTest;
      return;
    }
    window.__handGestureTest = {
      injectPose: (poseGesture, normX, normY, nowMs) => {
        demoPosRef.current = { x: normX, y: normY };
        demoGestureRef.current = poseGesture;
        const landmarks = generateSimulatedHandPose(poseGesture, normX, normY);
        const res = applyLandmarksFrame(landmarks, nowMs ?? performance.now(), {
          ...settingsRef.current,
          mirrorX: false,
        });
        return {
          cursorX: Math.round(res.cursorX),
          cursorY: Math.round(res.cursorY),
          actions: res.actions,
        };
      },
      getCursor: () => ({
        x: Math.round(trackerRef.current.cursorX),
        y: Math.round(trackerRef.current.cursorY),
        gesture: trackerRef.current.stableGesture,
        hoveredLabel: hoveredLabelRef.current,
      }),
    };
    return () => {
      delete window.__handGestureTest;
    };
  }, [enabled, applyLandmarksFrame]);

  const loadHandLandmarker = useCallback(async (sessionId: number) => {
    if (landmarkerRef.current) {
      setModelState('ready');
      setModelError(null);
      return;
    }

    setModelState('loading');
    setModelError(null);

    try {
      const created = await runWithTfliteLogFilter(async () => {
        const vision = await import('@mediapipe/tasks-vision');
        const wasmSources = [
          'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.3.0/wasm',
          'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@latest/wasm',
        ];
        let fileset: Awaited<ReturnType<typeof vision.FilesetResolver.forVisionTasks>> | null = null;
        let filesetErr: unknown = null;
        for (const wasmBase of wasmSources) {
          try {
            fileset = await vision.FilesetResolver.forVisionTasks(wasmBase);
            break;
          } catch (err) {
            filesetErr = err;
          }
        }
        if (!fileset) {
          throw filesetErr ?? new Error('Unable to load MediaPipe vision runtime.');
        }

        const modelAssetPath =
          'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

        // Try GPU delegate first for speed, then fall back to CPU for mobile/WebGL-restricted browsers
        for (const delegate of ['GPU', 'CPU'] as const) {
          try {
            return await vision.HandLandmarker.createFromOptions(fileset, {
              baseOptions: {
                modelAssetPath,
                delegate,
              },
              runningMode: 'VIDEO',
              numHands: 1,
              minHandDetectionConfidence: 0.5,
              minHandPresenceConfidence: 0.5,
              minTrackingConfidence: 0.5,
            });
          } catch {
            // Try next delegate
          }
        }

        // Final default delegate attempt
        return await vision.HandLandmarker.createFromOptions(fileset, {
          baseOptions: { modelAssetPath },
          runningMode: 'VIDEO',
          numHands: 1,
          minHandDetectionConfidence: 0.5,
          minHandPresenceConfidence: 0.5,
          minTrackingConfidence: 0.5,
        });
      });

      if (cameraSessionIdRef.current !== sessionId) return;
      landmarkerRef.current = created;
      setModelState('ready');
      setModelError(null);
    } catch {
      if (cameraSessionIdRef.current !== sessionId) return;
      setModelState('error');
      setModelError('Camera is live, but hand tracking model failed to load.');
    }
  }, []);

  const startWebcamHandTracking = useCallback(
    async (targetFacing: CameraFacingMode, isSwitching: boolean) => {
      stopTrackingLoop();
      cameraSessionIdRef.current += 1;
      const sessionId = cameraSessionIdRef.current;

      setCameraState('loading');
      cameraStateRef.current = 'loading';
      setCameraError(null);
      setModelError(null);

      const hasMediaDevices = Boolean(
        typeof navigator !== 'undefined' &&
          navigator.mediaDevices &&
          typeof navigator.mediaDevices.getUserMedia === 'function'
      );
      const isSecure = typeof window === 'undefined' ? true : window.isSecureContext;

      if (!isSecure || !hasMediaDevices) {
        const diagnosed = classifyCameraError(null, {
          isSecureContext: isSecure,
          hasMediaDevices,
          facingMode: targetFacing,
        });
        setCameraState('error');
        cameraStateRef.current = 'error';
        setCameraError(diagnosed.message);
        return;
      }

      // Stage 1: Acquire camera stream ONLY (separate from video.play() and MediaPipe model loading)
      let stream: MediaStream;
      try {
        let alternateDeviceId: string | undefined;
        // Only enumerate devices when explicitly switching between front & back lenses,
        // never before initial permission prompt (preserves mobile user-gesture activation).
        if (isSwitching && activeDeviceIdRef.current && navigator.mediaDevices.enumerateDevices) {
          try {
            const devices = await navigator.mediaDevices.enumerateDevices();
            const videoInputs = devices.filter((d) => d.kind === 'videoinput');
            const other = videoInputs.find(
              (d) => d.deviceId && d.deviceId !== activeDeviceIdRef.current
            );
            alternateDeviceId = other?.deviceId;
          } catch {
            // Rely on facingMode constraints
          }
        }

        const attempts = buildHandCameraConstraintAttempts(targetFacing, {
          isSwitching,
          alternateDeviceId,
        });

        let acquired: MediaStream | null = null;
        let lastErr: unknown = null;
        for (const constraints of attempts) {
          try {
            acquired = await navigator.mediaDevices.getUserMedia(constraints);
            break;
          } catch (err) {
            lastErr = err;
            if (shouldAbortCameraFallback(err)) {
              throw err;
            }
          }
        }

        if (!acquired) {
          throw lastErr ?? new Error('Unable to acquire camera stream.');
        }
        stream = acquired;
      } catch (err) {
        if (cameraSessionIdRef.current !== sessionId) return;
        const diagnosed = classifyCameraError(err, {
          isSecureContext: isSecure,
          hasMediaDevices: true,
          facingMode: targetFacing,
        });
        setCameraState('error');
        cameraStateRef.current = 'error';
        setCameraError(diagnosed.message);
        return;
      }

      if (cameraSessionIdRef.current !== sessionId) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }

      // Stage 2: Mark camera live & show <video> BEFORE calling play() so mobile Safari/Chrome
      // never defer or stall decoding an opacity-0 video element.
      streamRef.current = stream;
      const track = stream.getVideoTracks()[0];
      const trackSettings = track?.getSettings?.();
      activeDeviceIdRef.current = trackSettings?.deviceId;

      setCameraState('live');
      cameraStateRef.current = 'live';
      setCameraError(null);

      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        videoRef.current.setAttribute('playsinline', 'true');
        videoRef.current.muted = true;
        // Trigger playback non-blocking; if strict autoplay pauses it, tapping preview resumes play().
        void videoRef.current.play().catch(() => {});
      }

      // Start live overlay + tracking loop right away so preview is responsive immediately
      const loop = (now: number) => {
        if (cameraSessionIdRef.current !== sessionId) return;
        let landmarks: HandLandmark[] | null = null;
        const video = videoRef.current;
        const landmarker = landmarkerRef.current;
        if (
          landmarker &&
          video &&
          video.readyState >= 2 &&
          video.videoWidth > 0 &&
          video.videoHeight > 0
        ) {
          const tsMs = Math.max(Math.round(now), lastDetectTsRef.current + 1);
          lastDetectTsRef.current = tsMs;
          try {
            const detected = runSyncWithTfliteLogFilter(() =>
              landmarker.detectForVideo(video, tsMs)
            );
            landmarks = detected.landmarks?.[0] ?? null;
          } catch {
            landmarks = null;
          }
        }
        applyLandmarksFrame(landmarks, now);
        rafRef.current = requestAnimationFrame(loop);
      };
      rafRef.current = requestAnimationFrame(loop);

      // Stage 3: Load MediaPipe HandLandmarker in parallel without blocking or breaking live camera preview
      void loadHandLandmarker(sessionId);
    },
    [applyLandmarksFrame, loadHandLandmarker, stopTrackingLoop]
  );

  // Start / stop webcam MediaPipe HandLandmarker or Demo Pad loop
  useEffect(() => {
    if (!enabled) {
      cameraSessionIdRef.current += 1;
      stopTrackingLoop();
      activeDeviceIdRef.current = undefined;
      isSwitchingLensRef.current = false;
      setCameraState('idle');
      cameraStateRef.current = 'idle';
      setCameraError(null);
      setModelState('idle');
      setModelError(null);
      setHoverRect(null);
      setGesture('none');
      return;
    }

    trackerRef.current = createHandTrackerState(window.innerWidth, window.innerHeight);

    if (sourceMode === 'demo') {
      cameraSessionIdRef.current += 1;
      stopTrackingLoop();
      setCameraState('live');
      cameraStateRef.current = 'live';
      setCameraError(null);
      setModelError(null);
      let cancelled = false;
      const runDemo = (now: number) => {
        if (cancelled) return;
        const pose = generateSimulatedHandPose(
          demoGestureRef.current,
          demoPosRef.current.x,
          demoPosRef.current.y
        );
        applyLandmarksFrame(pose, now, { ...settingsRef.current, mirrorX: false });
        rafRef.current = requestAnimationFrame(runDemo);
      };
      rafRef.current = requestAnimationFrame(runDemo);
      return () => {
        cancelled = true;
        stopTrackingLoop();
      };
    }

    const switching = isSwitchingLensRef.current;
    isSwitchingLensRef.current = false;
    void startWebcamHandTracking(facingMode, switching);

    return () => {
      cameraSessionIdRef.current += 1;
      stopTrackingLoop();
    };
  }, [enabled, sourceMode, facingMode, applyLandmarksFrame, startWebcamHandTracking, stopTrackingLoop]);

  useEffect(() => {
    return () => {
      if (actionToastTimerRef.current !== null) {
        window.clearTimeout(actionToastTimerRef.current);
      }
    };
  }, []);

  // Re-clamp dragged HUD position if the viewport resizes or card height changes (minimize/guide/demo)
  const reclampHudPos = useCallback(() => {
    setHudPos((prev) => {
      if (!prev || !hudCardRef.current) return prev;
      const rect = hudCardRef.current.getBoundingClientRect();
      const clamped = clampHudPosition(prev.x, prev.y, {
        viewportW: window.innerWidth,
        viewportH: window.innerHeight,
        cardW: rect.width || 288,
        cardH: rect.height || 260,
      });
      if (clamped.x === prev.x && clamped.y === prev.y) return prev;
      return clamped;
    });
  }, []);

  useEffect(() => {
    if (!enabled || !hudPos) return;
    const raf = requestAnimationFrame(reclampHudPos);
    window.addEventListener('resize', reclampHudPos);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', reclampHudPos);
    };
  }, [enabled, hudPos !== null, minimized, showGuide, sourceMode, reclampHudPos]);

  const handleHudDragStart = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    if ((e.target as HTMLElement).closest('button')) return;
    const card = hudCardRef.current;
    if (!card) return;

    const rect = card.getBoundingClientRect();
    dragSessionRef.current = {
      pointerId: e.pointerId,
      startClientX: e.clientX,
      startClientY: e.clientY,
      originX: rect.left,
      originY: rect.top,
      cardW: rect.width,
      cardH: rect.height,
    };
    setIsDraggingHud(true);
    setHudPos({ x: Math.round(rect.left), y: Math.round(rect.top) });
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Fallback when pointer capture is unavailable
    }
  }, []);

  const handleHudDragMove = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragSessionRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const next = clampHudPosition(
      drag.originX + (e.clientX - drag.startClientX),
      drag.originY + (e.clientY - drag.startClientY),
      {
        viewportW: window.innerWidth,
        viewportH: window.innerHeight,
        cardW: drag.cardW,
        cardH: drag.cardH,
      }
    );
    setHudPos(next);
  }, []);

  const handleHudDragEnd = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragSessionRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    dragSessionRef.current = null;
    setIsDraggingHud(false);
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore
    }
    const snapped = snapHudToNearEdge(
      drag.originX + (e.clientX - drag.startClientX),
      drag.originY + (e.clientY - drag.startClientY),
      {
        viewportW: window.innerWidth,
        viewportH: window.innerHeight,
        cardW: drag.cardW,
        cardH: drag.cardH,
      }
    );
    setHudPos(snapped);
    try {
      window.localStorage.setItem('military_fit_hand_hud_pos', JSON.stringify(snapped));
    } catch {
      // Ignore storage errors
    }
  }, []);

  if (!enabled) return null;

  const cursorActive = !paused && (cameraState === 'live' || sourceMode === 'demo');

  return (
    <>

      {/* Target Highlight Ring around hovered button/link */}
      {cursorActive && hoverRect && (
        <div
          data-hand-cursor="true"
          aria-hidden="true"
          className="pointer-events-none fixed z-[99] rounded-lg border-2 border-[#1F4E3D] bg-[#1F4E3D]/10 transition-all duration-75"
          style={{
            left: `${hoverRect.left - 3}px`,
            top: `${hoverRect.top - 3}px`,
            width: `${hoverRect.width + 6}px`,
            height: `${hoverRect.height + 6}px`,
          }}
        />
      )}

      {/* Click Ripples */}
      {ripples.map((r) => (
        <div
          key={r.id}
          data-hand-cursor="true"
          aria-hidden="true"
          className="pointer-events-none fixed z-[100] -ml-5 -mt-5 h-10 w-10 animate-ping rounded-full border-2 border-amber-500 bg-amber-400/20"
          style={{ left: `${r.x}px`, top: `${r.y}px` }}
        />
      ))}

      {/* Precision Virtual Hand Cursor (GPU transform, zero layout thrash) */}
      <div
        ref={cursorRef}
        data-hand-cursor="true"
        data-testid="hand-virtual-cursor"
        data-gesture={gesture}
        aria-hidden="true"
        className={`pointer-events-none fixed left-0 top-0 z-[100] will-change-transform transition-opacity duration-150 ${
          cursorActive ? 'opacity-100' : 'opacity-40'
        }`}
        style={{
          transform: `translate3d(${trackerRef.current.cursorX}px, ${trackerRef.current.cursorY}px, 0)`,
        }}
      >
        <div className="relative -ml-4 -mt-4 flex h-8 w-8 items-center justify-center">
          {/* Outer high-contrast reticle */}
          <div
            className={`flex items-center justify-center rounded-full border-2 shadow-md transition-transform duration-100 ${
              isPinching
                ? 'h-5 w-5 scale-90 border-amber-500 bg-amber-400/35 ring-2 ring-white'
                : gesture === 'peace'
                  ? 'h-8 w-8 border-sky-600 bg-sky-500/20 ring-2 ring-white'
                  : gesture === 'open_palm'
                    ? 'h-9 w-9 border-slate-500 bg-slate-900/15 ring-2 ring-white'
                    : 'h-7 w-7 border-[#0F172A] bg-emerald-500/25 ring-2 ring-white'
            }`}
          >
            {gesture === 'peace' ? (
              <div className="flex flex-col items-center text-sky-700">
                <ChevronUp className="h-3 w-3 -mb-1" />
                <ChevronDown className="h-3 w-3" />
              </div>
            ) : (
              <span
                className={`block rounded-full ${
                  isPinching ? 'h-2 w-2 bg-amber-600' : 'h-2 w-2 bg-[#1F4E3D]'
                }`}
              />
            )}
          </div>

          {/* Compact contextual label beside cursor */}
          {(isPinching || gesture === 'peace' || gesture === 'open_palm' || gesture === 'fist' || hoverRect?.label) && (
            <span className="absolute left-8 top-1/2 -translate-y-1/2 rounded-md bg-[#0F172A]/90 px-2 py-0.5 text-[10px] font-semibold text-white shadow-sm whitespace-nowrap">
              {isPinching
                ? 'Click'
                : gesture === 'peace'
                  ? 'Scroll'
                  : gesture === 'open_palm'
                    ? 'Swipe Tabs'
                    : gesture === 'fist'
                      ? 'Close / Top'
                      : hoverRect?.label}
            </span>
          )}
        </div>
      </div>

      {/* Draggable Floating Hand Control HUD (drag header to any side or corner of the screen) */}
      <motion.aside
        ref={hudCardRef}
        initial={{ opacity: 0, y: 16, scale: 0.96 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
        data-hand-hud="true"
        data-testid="hand-gesture-hud"
        data-dragging={isDraggingHud ? 'true' : 'false'}
        aria-label="Hand gesture and cursor controller"
        style={hudPos ? { left: `${hudPos.x}px`, top: `${hudPos.y}px` } : undefined}
        className={`fixed z-[95] w-[244px] max-w-[calc(100vw-1.5rem)] overflow-hidden rounded-xl border bg-[#FCFDFB] sm:w-[288px] ${
          isDraggingHud
            ? 'border-[#D6A34A] shadow-[0_24px_52px_rgba(12,18,15,0.38)] ring-2 ring-[#D6A34A]/35'
            : 'border-[#CBD3C8] shadow-[0_20px_42px_rgba(12,18,15,0.28)]'
        } ${hudPos ? '' : 'bottom-4 left-3 sm:bottom-5 sm:left-4 lg:left-[268px]'}`}
      >
        {/* Armored Tactical Draggable Header */}
        <div
          data-testid="hand-hud-drag-handle"
          onPointerDown={handleHudDragStart}
          onPointerMove={handleHudDragMove}
          onPointerUp={handleHudDragEnd}
          onPointerCancel={handleHudDragEnd}
          onDoubleClick={() => {
            setHudPos(null);
            try {
              window.localStorage.removeItem('military_fit_hand_hud_pos');
            } catch {
              // Ignore
            }
          }}
          title="Drag to move to any side of the screen (double-click to reset)"
          className={`tactical-armor-surface flex select-none touch-none items-center justify-between gap-2 border-b border-[#24322B] px-2.5 py-2.5 text-white sm:px-3 ${
            isDraggingHud ? 'cursor-grabbing' : 'cursor-grab'
          }`}
        >
          <div className="flex min-w-0 items-center gap-1.5">
            <GripVertical className="h-3.5 w-3.5 shrink-0 text-[#7F9486]" aria-hidden="true" />
            <Hand className="h-4 w-4 shrink-0 text-[#E6BA69]" aria-hidden="true" />
            <div className="min-w-0">
              <p className="truncate font-display text-xs font-semibold text-white">
                Hand &amp; Cursor Control
              </p>
              <p className="truncate text-[10px] text-slate-300" data-testid="hand-gesture-status">
                {paused
                  ? 'Paused'
                  : sourceMode === 'webcam' && cameraState === 'loading'
                    ? `Starting ${getCameraLabel(facingMode).toLowerCase()}...`
                    : sourceMode === 'webcam' && cameraState === 'live' && modelState === 'loading'
                      ? 'Camera live · Loading hand AI...'
                      : GESTURE_LABELS[gesture]}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-0.5 sm:gap-1">
            {sourceMode === 'webcam' && (
              <button
                type="button"
                onClick={handleToggleFacingCamera}
                aria-label={`Switch camera (currently ${getCameraLabel(facingMode)})`}
                title={`Switch camera (currently ${getCameraLabel(facingMode)})`}
                data-testid="hand-switch-camera"
                className="rounded-md p-1.5 text-slate-300 hover:bg-slate-800 hover:text-white"
              >
                <SwitchCamera className="h-3.5 w-3.5" />
              </button>
            )}
            <button
              type="button"
              onClick={() => setPaused((p) => !p)}
              aria-label={paused ? 'Resume hand tracking' : 'Pause hand tracking'}
              className="rounded-md p-1.5 text-slate-300 hover:bg-slate-800 hover:text-white"
            >
              {paused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
            </button>
            <button
              type="button"
              onClick={() => setMinimized((m) => !m)}
              aria-label={minimized ? 'Expand hand tracking panel' : 'Minimize hand tracking panel'}
              className="rounded-md p-1.5 text-slate-300 hover:bg-slate-800 hover:text-white"
            >
              {minimized ? <Maximize2 className="h-3.5 w-3.5" /> : <Minimize2 className="h-3.5 w-3.5" />}
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Turn off hand gesture control"
              data-testid="hand-hud-close"
              className="rounded-md p-1.5 text-slate-300 hover:bg-slate-800 hover:text-white"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* Keep body mounted (collapsed via h-0 when minimized) so iOS/Android never pause <video> decoding */}
        <div
          aria-hidden={minimized}
          className={
            minimized
              ? 'pointer-events-none h-0 overflow-hidden opacity-0'
              : 'space-y-2.5 p-2.5 sm:space-y-3 sm:p-3'
          }
        >
            {/* Source Mode Switcher */}
            <div className="grid grid-cols-2 gap-1 rounded-lg bg-slate-100 p-1">
              <button
                type="button"
                onClick={() => {
                  if (sourceMode === 'webcam' && cameraState === 'error') {
                    void startWebcamHandTracking(facingMode, false);
                  } else {
                    setSourceMode('webcam');
                  }
                }}
                data-testid="hand-mode-webcam"
                className={`inline-flex items-center justify-center gap-1.5 rounded-md px-2 py-1.5 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                  sourceMode === 'webcam'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Camera className="h-3 w-3 shrink-0" aria-hidden="true" />
                <span>{getCameraLabel(facingMode)}</span>
              </button>
              <button
                type="button"
                onClick={() => setSourceMode('demo')}
                data-testid="hand-mode-demo"
                className={`inline-flex items-center justify-center gap-1.5 rounded-md px-2 py-1.5 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                  sourceMode === 'demo'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Hand className="h-3 w-3 shrink-0" aria-hidden="true" />
                <span>Demo Pad</span>
              </button>
            </div>

            {/* Live Hand Skeleton Viewport / Interactive Demo Pad */}
            <div
              className="relative h-[142px] overflow-hidden rounded-lg border border-slate-200 bg-[#0B1220] sm:h-[158px]"
              onClick={() => {
                if (sourceMode === 'webcam' && videoRef.current?.paused) {
                  void videoRef.current.play().catch(() => {});
                }
              }}
            >
              {/* Visible hardware-accelerated <video> behind transparent skeleton canvas for iOS & Android reliability */}
              <video
                ref={videoRef}
                autoPlay
                playsInline
                muted
                data-testid="hand-camera-video"
                className={`absolute inset-0 h-full w-full object-cover ${
                  mirrorCamera ? '-scale-x-100' : ''
                } ${sourceMode === 'webcam' && cameraState === 'live' ? 'opacity-100' : 'opacity-0'}`}
              />

              <canvas
                ref={canvasRef}
                width={264}
                height={158}
                data-testid="hand-preview-canvas"
                onPointerMove={(e) => {
                  if (sourceMode !== 'demo') return;
                  const rect = e.currentTarget.getBoundingClientRect();
                  const nx = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
                  const ny = Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height));
                  demoPosRef.current = { x: nx, y: ny };
                }}
                onPointerDown={() => {
                  if (sourceMode !== 'demo') return;
                  updateDemoGesture('pinch');
                }}
                onPointerUp={() => {
                  if (sourceMode !== 'demo') return;
                  updateDemoGesture('point');
                }}
                className={`relative z-10 block h-full w-full touch-none ${sourceMode === 'demo' ? 'cursor-crosshair' : ''}`}
              />

              {sourceMode === 'webcam' && cameraState === 'live' && modelState === 'loading' && (
                <div
                  data-testid="hand-model-loading"
                  className="pointer-events-none absolute left-2 top-2 z-20 rounded-md bg-slate-950/80 px-2 py-0.5 text-[10px] font-medium text-emerald-300"
                >
                  Loading hand AI...
                </div>
              )}

              {sourceMode === 'webcam' && cameraState === 'live' && modelError && (
                <div
                  data-testid="hand-model-error"
                  className="absolute inset-x-2 bottom-2 z-20 flex items-center justify-between gap-2 rounded-md bg-slate-950/90 px-2.5 py-1.5 text-[10px] text-amber-200"
                >
                  <span className="truncate">{modelError}</span>
                  <button
                    type="button"
                    onClick={() => void loadHandLandmarker(cameraSessionIdRef.current)}
                    className="shrink-0 rounded bg-amber-500/20 px-2 py-0.5 font-semibold text-amber-200 hover:bg-amber-500/30"
                  >
                    Retry AI
                  </button>
                </div>
              )}

              {lastActionNote && !modelError && (
                <div
                  data-testid="hand-action-toast"
                  className="pointer-events-none absolute inset-x-2 bottom-2 z-20 rounded-md bg-slate-950/85 px-2.5 py-1 text-center text-[11px] font-medium text-emerald-300"
                >
                  {lastActionNote}
                </div>
              )}

              {sourceMode === 'webcam' && cameraError && (
                <div
                  data-testid="hand-camera-error"
                  className="absolute inset-0 z-20 flex flex-col items-center justify-center bg-slate-950/92 px-2.5 py-2 text-center"
                >
                  <p className="text-[10.5px] leading-snug text-slate-200 sm:text-[11px]">{cameraError}</p>
                  <div className="mt-2 flex items-center justify-center gap-1.5">
                    <button
                      type="button"
                      data-testid="hand-retry-camera"
                      onClick={() => void startWebcamHandTracking(facingMode, false)}
                      className="inline-flex items-center gap-1 rounded-md border border-slate-600 bg-slate-800 px-2 py-1 text-[10.5px] font-semibold text-white hover:bg-slate-700 whitespace-nowrap sm:px-2.5 sm:py-1.5 sm:text-[11px]"
                    >
                      <RefreshCw className="h-3 w-3 shrink-0" aria-hidden="true" />
                      <span>Retry Camera</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setSourceMode('demo')}
                      className="rounded-md bg-[#1F4E3D] px-2 py-1 text-[10.5px] font-semibold text-white hover:bg-[#193F31] whitespace-nowrap sm:px-2.5 sm:py-1.5 sm:text-[11px]"
                    >
                      Demo Pad
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Interactive Demo Pad Quick Gesture Triggers */}
            {sourceMode === 'demo' && (
              <div className="space-y-1.5">
                <p className="text-[11px] text-slate-500">
                  Move pointer inside pad to aim cursor, click pad to pinch-click, or test gestures:
                </p>
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={() => updateDemoGesture('point')}
                    className={`rounded-md border px-2 py-1 text-[11px] font-medium transition-colors whitespace-nowrap ${
                      demoGesture === 'point'
                        ? 'border-[#1F4E3D] bg-[#1F4E3D] text-white'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    Point Cursor
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      updateDemoGesture('pinch');
                      window.setTimeout(() => updateDemoGesture('point'), 220);
                    }}
                    className={`rounded-md border px-2 py-1 text-[11px] font-medium transition-colors whitespace-nowrap ${
                      demoGesture === 'pinch'
                        ? 'border-amber-600 bg-amber-600 text-white'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    Pinch Click
                  </button>
                  <button
                    type="button"
                    onClick={() => updateDemoGesture(demoGesture === 'peace' ? 'point' : 'peace')}
                    className={`rounded-md border px-2 py-1 text-[11px] font-medium transition-colors whitespace-nowrap ${
                      demoGesture === 'peace'
                        ? 'border-sky-600 bg-sky-600 text-white'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    2-Finger Scroll
                  </button>
                  <button
                    type="button"
                    onClick={() => executeDiscreteAction({ type: 'swipe_next' })}
                    className="rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap"
                  >
                    Swipe Next Tab
                  </button>
                </div>
              </div>
            )}

            {/* Sensitivity & Mirror Controls */}
            <div className="flex items-center justify-between gap-3 border-t border-slate-100 pt-2.5">
              <label className="flex flex-1 items-center gap-2 text-[11px] text-slate-600">
                <Sliders className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden="true" />
                <span className="shrink-0">Speed</span>
                <input
                  type="range"
                  min={0.7}
                  max={1.6}
                  step={0.1}
                  value={sensitivity}
                  onChange={(e) => setSensitivity(Number(e.target.value))}
                  aria-label="Cursor speed sensitivity"
                  className="w-full accent-[#1F4E3D]"
                />
                <span className="w-7 text-right font-mono text-[11px] tabular-nums text-slate-700">
                  {sensitivity.toFixed(1)}x
                </span>
              </label>

              {sourceMode === 'webcam' && (
                <label className="flex shrink-0 items-center gap-1 text-[11px] text-slate-600">
                  <input
                    type="checkbox"
                    checked={mirrorCamera}
                    onChange={(e) => setMirrorCamera(e.target.checked)}
                    className="h-3.5 w-3.5 rounded border-slate-300 accent-[#1F4E3D]"
                  />
                  <span>Mirror</span>
                </label>
              )}
            </div>

            {/* Collapsible Gesture Cheat Sheet */}
            <div className="border-t border-slate-100 pt-2">
              <button
                type="button"
                onClick={() => setShowGuide((g) => !g)}
                className="flex w-full items-center justify-between text-[11px] font-semibold text-slate-700 hover:text-slate-900"
              >
                <span className="inline-flex items-center gap-1.5">
                  <HelpCircle className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                  <span>Gesture Commands</span>
                </span>
                {showGuide ? (
                  <ChevronUp className="h-3.5 w-3.5 text-slate-400" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
                )}
              </button>

              {showGuide && (
                <dl className="mt-2 space-y-1.5 text-[11px] text-slate-600">
                  <div className="flex justify-between gap-2">
                    <dt className="font-medium text-slate-800">Index Finger</dt>
                    <dd>Move virtual cursor</dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="font-medium text-slate-800">Thumb + Index Pinch</dt>
                    <dd>Click hovered item</dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="font-medium text-slate-800">Two Fingers (V)</dt>
                    <dd>Move up/down to scroll</dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="font-medium text-slate-800">Open Palm Swipe</dt>
                    <dd>Next / Previous section</dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="font-medium text-slate-800">Hold Closed Fist</dt>
                    <dd>Close dialog / Scroll top</dd>
                  </div>
                </dl>
              )}
            </div>
        </div>
      </motion.aside>
    </>
  );
}
