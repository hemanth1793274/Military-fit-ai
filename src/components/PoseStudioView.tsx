import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  Camera,
  Maximize2,
  Minimize2,
  Play,
  RotateCcw,
  Save,
  Send,
  Square,
  SwitchCamera,
} from 'lucide-react';
import { api, type HydratedExerciseSession } from '../api/client';
import { invalidateAllMilitaryFitQueries, queryKeys } from '../api/queryClient';
import {
  createExerciseTracker,
  evaluatePoseLandmarks,
  generateSimulatedLandmarks,
  hasVisiblePersonForExercise,
  type ExerciseTrackerState,
  type PoseFrameEvaluation,
  type PosePoint,
} from '../ml/poseEngine';
import {
  buildCameraConstraintAttempts,
  getCameraLabel,
  shouldMirrorCamera,
  toggleFacingMode,
  type CameraFacingMode,
} from '../utils/cameraConstraints';
import {
  runSyncWithTfliteLogFilter,
  runWithTfliteLogFilter,
} from '../utils/tfliteLogFilter';
import type { AuthUser, ExerciseType, TraineeEnriched } from '../types/domain';
import type { AgentDispatchCommand, PoseAgentCommand } from '../agent/agentActions';
import {
  PoseReportDispatchModal,
  type CompletedPoseReportPayload,
} from './PoseReportDispatchModal';

interface PoseStudioViewProps {
  trainees: TraineeEnriched[];
  user: AuthUser | null;
  onRequireAuth: () => void;
  onRefreshAll: () => Promise<void>;
  agentCommand?: AgentDispatchCommand<PoseAgentCommand> | null;
}

const SKELETON_EDGES: Array<[number, number]> = [
  [11, 12],
  [11, 13],
  [13, 15],
  [12, 14],
  [14, 16],
  [11, 23],
  [12, 24],
  [23, 24],
  [23, 25],
  [25, 27],
  [24, 26],
  [26, 28],
];

const EXERCISE_LABELS: Record<ExerciseType, string> = {
  pushups: 'Push-ups',
  squats: 'Squats',
  plank: 'Plank Hold',
  pullups: 'Pull-ups',
};

export function PoseStudioView({
  trainees,
  user,
  onRequireAuth,
  onRefreshAll,
  agentCommand,
}: PoseStudioViewProps) {
  const [exercise, setExercise] = useState<ExerciseType>('pushups');
  const [selectedTraineeId, setSelectedTraineeId] = useState('');
  const [mode, setMode] = useState<'idle' | 'simulation' | 'camera'>('idle');
  const [facingMode, setFacingMode] = useState<CameraFacingMode>('user');
  const [switchingCamera, setSwitchingCamera] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [reportModalPayload, setReportModalPayload] =
    useState<CompletedPoseReportPayload | null>(null);
  const lastCommandIdRef = useRef<number>(0);
  const skipNextExerciseResetRef = useRef<boolean>(false);

  const sessionsQuery = useQuery({
    queryKey: queryKeys.exerciseSessions,
    queryFn: () => api.getExerciseSessions(),
  });
  const sessions = sessionsQuery.data?.sessions ?? [];
  const [hud, setHud] = useState<{
    reps: number;
    durationSec: number;
    primaryAngle: number;
    alignmentAngle: number;
    phase: string;
    formScore: number;
    avgFormScore: number;
    cue: string;
    personDetected: boolean;
  }>({
    reps: 0,
    durationSec: 0,
    primaryAngle: 174,
    alignmentAngle: 178,
    phase: 'ready',
    formScore: 94,
    avgFormScore: 94,
    cue: 'Select an exercise and start webcam pose tracking or kinematic simulation.',
    personDetected: false,
  });

  const stageRef = useRef<HTMLDivElement | null>(null);
  const nativeFullscreenRef = useRef<boolean>(false);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const trackerRef = useRef<ExerciseTrackerState>(createExerciseTracker('pushups'));
  const startTimeRef = useRef<number>(0);
  const rafRef = useRef<number>(0);
  const streamRef = useRef<MediaStream | null>(null);
  const cuesSeenRef = useRef<Set<string>>(new Set());
  const landmarkerRef = useRef<{
    detectForVideo: (
      video: HTMLVideoElement,
      timestampMs: number
    ) => { landmarks?: PosePoint[][] };
    close?: () => void;
  } | null>(null);
  const lastDetectTsRef = useRef<number>(0);
  const facingModeRef = useRef<CameraFacingMode>('user');
  const activeDeviceIdRef = useRef<string | undefined>(undefined);

  useEffect(() => {
    if (sessionsQuery.error) {
      setCameraError(
        sessionsQuery.error instanceof Error
          ? sessionsQuery.error.message
          : 'Unable to load pose sessions.'
      );
    }
  }, [sessionsQuery.error]);

  useEffect(() => {
    if (!selectedTraineeId && trainees.length > 0) {
      setSelectedTraineeId(trainees[0].id);
    }
  }, [trainees, selectedTraineeId]);

  function drawPoseOverlay(
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
    landmarks: PosePoint[] | null,
    evalResult: PoseFrameEvaluation | null,
    videoEl: HTMLVideoElement | null,
    mirror = false
  ) {
    ctx.clearRect(0, 0, width, height);

    if (videoEl && videoEl.readyState >= 2) {
      if (mirror) {
        ctx.save();
        ctx.translate(width, 0);
        ctx.scale(-1, 1);
        ctx.drawImage(videoEl, 0, 0, width, height);
        ctx.restore();
      } else {
        ctx.drawImage(videoEl, 0, 0, width, height);
      }
      ctx.fillStyle = 'rgba(15, 23, 42, 0.18)';
      ctx.fillRect(0, 0, width, height);
    } else {
      // Crisp laboratory biomechanics grid backdrop
      ctx.fillStyle = '#0F172A';
      ctx.fillRect(0, 0, width, height);

      ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
      ctx.lineWidth = 1;
      for (let x = 0; x <= width; x += 40) {
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, height);
        ctx.stroke();
      }
      for (let y = 0; y <= height; y += 40) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(width, y);
        ctx.stroke();
      }

      // Ground or pull-up bar guide line
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.4)';
      ctx.lineWidth = 2;
      const barY = evalResult?.exercise === 'pullups' ? height * 0.14 : height * 0.88;
      ctx.beginPath();
      ctx.moveTo(width * 0.1, barY);
      ctx.lineTo(width * 0.9, barY);
      ctx.stroke();
    }

    // Do not render skeleton or angle callouts when no person is detected
    if (!landmarks || !evalResult) {
      return;
    }

    const projectX = (nx: number) => (mirror ? (1 - nx) * width : nx * width);

    // Draw skeleton bones
    ctx.strokeStyle = evalResult.formScore >= 82 ? '#34D399' : '#FBBF24';
    ctx.lineWidth = 3.5;
    ctx.lineCap = 'round';
    for (const [aIdx, bIdx] of SKELETON_EDGES) {
      const a = landmarks[aIdx];
      const b = landmarks[bIdx];
      if (!a || !b) continue;
      ctx.beginPath();
      ctx.moveTo(projectX(a.x), a.y * height);
      ctx.lineTo(projectX(b.x), b.y * height);
      ctx.stroke();
    }

    // Draw head marker
    const nose = landmarks[0];
    if (nose) {
      ctx.beginPath();
      ctx.arc(projectX(nose.x), nose.y * height, 11, 0, Math.PI * 2);
      ctx.fillStyle = '#E2E8F0';
      ctx.fill();
    }

    // Draw primary landmark joints
    const keyIndices = [11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28];
    for (const idx of keyIndices) {
      const pt = landmarks[idx];
      if (!pt) continue;
      ctx.beginPath();
      ctx.arc(projectX(pt.x), pt.y * height, 5, 0, Math.PI * 2);
      ctx.fillStyle = '#FFFFFF';
      ctx.fill();
      ctx.strokeStyle = '#0F172A';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }

    // Joint angle callout near active hinge (elbow or knee)
    const vertex = evalResult.exercise === 'squats' ? landmarks[25] : landmarks[13];
    if (vertex) {
      const vx = Math.min(width - 66, Math.max(10, projectX(vertex.x) + 14));
      const vy = Math.max(24, vertex.y * height - 10);
      ctx.fillStyle = 'rgba(15, 23, 42, 0.85)';
      ctx.fillRect(vx - 6, vy - 16, 56, 22);
      ctx.fillStyle = '#F8FAFC';
      ctx.font = '600 12px "IBM Plex Mono", monospace';
      ctx.fillText(`${evalResult.primaryAngle.toFixed(0)}°`, vx, vy);
    }
  }

  function buildCurrentSessionReportPayload(
    modeOverride: 'camera' | 'simulation',
    savedToRoster = false
  ): CompletedPoseReportPayload {
    const selectedTrainee = trainees.find((t) => t.id === selectedTraineeId) ?? null;
    const activeReps = Math.max(trackerRef.current.reps, hud.reps);
    const activeDuration = Math.max(1, hud.durationSec);
    const samples = trackerRef.current.formSamples;
    const avgForm =
      samples.length > 0
        ? Math.round(samples.reduce((a, b) => a + b, 0) / samples.length)
        : hud.avgFormScore;

    return {
      trainee: selectedTrainee,
      savedToRoster,
      reportInput: {
        traineeName: selectedTrainee?.fullName ?? 'Assigned Trainee',
        serviceId: selectedTrainee?.serviceId,
        platoon: selectedTrainee?.platoon,
        exercise,
        reps: activeReps,
        durationSec: activeDuration,
        avgFormScore: avgForm,
        mode: modeOverride,
        cues: Array.from(cuesSeenRef.current).slice(0, 4),
        recordedAt: new Date().toISOString(),
        readinessScore: selectedTrainee?.prediction.readinessScore,
        readinessTier: selectedTrainee?.prediction.tier,
        injuryRiskPct: selectedTrainee?.prediction.injuryRiskPct,
      },
    };
  }

  function stopTracking(openReportOnComplete = false) {
    const previousMode = mode;
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setMode('idle');

    if (
      openReportOnComplete &&
      (previousMode === 'camera' || previousMode === 'simulation') &&
      (hud.durationSec >= 1 || trackerRef.current.reps > 0)
    ) {
      if (isFullscreen) {
        nativeFullscreenRef.current = false;
        setIsFullscreen(false);
        if (document.fullscreenElement) {
          void document.exitFullscreen().catch(() => undefined);
        }
      }
      setReportModalPayload(buildCurrentSessionReportPayload(previousMode, false));
    }
  }

  function resetSession(nextExercise = exercise) {
    stopTracking();
    trackerRef.current = createExerciseTracker(nextExercise);
    cuesSeenRef.current = new Set();
    setCameraError(null);
    setSaveMessage(null);
    setHud({
      reps: 0,
      durationSec: 0,
      primaryAngle: 174,
      alignmentAngle: 178,
      phase: nextExercise === 'plank' ? 'holding' : 'ready',
      formScore: 95,
      avgFormScore: 95,
      cue: `Ready to track ${EXERCISE_LABELS[nextExercise]}.`,
      personDetected: false,
    });

    // Draw initial static preview frame
    const canvas = canvasRef.current;
    if (canvas) {
      const ctx = canvas.getContext('2d');
      if (ctx) {
        const initPts = generateSimulatedLandmarks(nextExercise, 0);
        const { evaluation } = evaluatePoseLandmarks(trackerRef.current, initPts, 0);
        drawPoseOverlay(ctx, canvas.width, canvas.height, initPts, evaluation, null);
      }
    }
  }

  useEffect(() => {
    if (skipNextExerciseResetRef.current) {
      skipNextExerciseResetRef.current = false;
      return;
    }
    resetSession(exercise);
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      if (streamRef.current) streamRef.current.getTracks().forEach((t) => t.stop());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [exercise]);

  useEffect(() => {
    return () => {
      landmarkerRef.current?.close?.();
      landmarkerRef.current = null;
    };
  }, []);

  useEffect(() => {
    const handleFullscreenChange = () => {
      if (document.fullscreenElement === stageRef.current) {
        nativeFullscreenRef.current = true;
      } else if (nativeFullscreenRef.current) {
        nativeFullscreenRef.current = false;
        setIsFullscreen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && isFullscreen) {
        nativeFullscreenRef.current = false;
        setIsFullscreen(false);
        if (document.fullscreenElement) {
          void document.exitFullscreen().catch(() => undefined);
        }
      }
    };

    document.addEventListener('fullscreenchange', handleFullscreenChange);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('fullscreenchange', handleFullscreenChange);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isFullscreen]);

  useEffect(() => {
    if (!isFullscreen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [isFullscreen]);

  async function toggleFullscreen() {
    if (isFullscreen) {
      nativeFullscreenRef.current = false;
      setIsFullscreen(false);
      if (document.fullscreenElement) {
        try {
          await document.exitFullscreen();
        } catch {
          // CSS full-viewport exit already handled above
        }
      }
      return;
    }

    setIsFullscreen(true);
    const stageEl = stageRef.current;
    if (stageEl && typeof stageEl.requestFullscreen === 'function' && !document.fullscreenElement) {
      try {
        await stageEl.requestFullscreen();
        nativeFullscreenRef.current = true;
      } catch {
        nativeFullscreenRef.current = false;
        // Fallback to CSS fixed full-viewport mode when browser/iframe restricts native fullscreen
      }
    }
  }

  function startSimulation(targetExercise: ExerciseType = exercise) {
    resetSession(targetExercise);
    setMode('simulation');
    startTimeRef.current = performance.now();
    let lastFrame = startTimeRef.current;
    let lastHudUpdate = 0;

    const step = (now: number) => {
      const elapsedSec = (now - startTimeRef.current) / 1000;
      const dt = Math.min(0.1, (now - lastFrame) / 1000);
      lastFrame = now;

      const landmarks = generateSimulatedLandmarks(targetExercise, elapsedSec);
      const { nextState, evaluation } = evaluatePoseLandmarks(trackerRef.current, landmarks, dt);
      trackerRef.current = nextState;
      cuesSeenRef.current.add(evaluation.cue);

      const canvas = canvasRef.current;
      const ctx = canvas?.getContext('2d');
      if (canvas && ctx) {
        drawPoseOverlay(ctx, canvas.width, canvas.height, landmarks, evaluation, null);
      }

      if (now - lastHudUpdate > 120) {
        lastHudUpdate = now;
        const samples = nextState.formSamples;
        const avgForm =
          samples.length > 0
            ? Math.round(samples.reduce((a, b) => a + b, 0) / samples.length)
            : evaluation.formScore;
        setHud({
          reps: evaluation.reps,
          durationSec: Math.max(1, Math.floor(elapsedSec)),
          primaryAngle: evaluation.primaryAngle,
          alignmentAngle: evaluation.alignmentAngle,
          phase: evaluation.phase,
          formScore: evaluation.formScore,
          avgFormScore: avgForm,
          cue: evaluation.cue,
          personDetected: true,
        });
      }

      rafRef.current = requestAnimationFrame(step);
    };

    rafRef.current = requestAnimationFrame(step);
  }

  async function openCameraStream(targetFacing: CameraFacingMode): Promise<MediaStream> {
    let alternateDeviceId: string | undefined;
    if (navigator.mediaDevices.enumerateDevices) {
      try {
        const devices = await navigator.mediaDevices.enumerateDevices();
        const videoInputs = devices.filter((d) => d.kind === 'videoinput');
        const other = videoInputs.find(
          (d) => d.deviceId && d.deviceId !== activeDeviceIdRef.current
        );
        alternateDeviceId = other?.deviceId;
      } catch {
        // Ignore enumeration failure and rely on facingMode constraints
      }
    }

    const attempts = buildCameraConstraintAttempts(targetFacing, alternateDeviceId);
    let lastError: unknown = null;

    for (const constraints of attempts) {
      try {
        return await navigator.mediaDevices.getUserMedia(constraints);
      } catch (err) {
        lastError = err;
      }
    }

    throw lastError ?? new Error('Unable to acquire camera stream.');
  }

  async function startCamera(targetFacing: CameraFacingMode = facingMode, preserveSession = false) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setCameraError('Camera access is unavailable in this browser. Use Run Simulation instead.');
      return;
    }

    if (preserveSession) {
      if (rafRef.current) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = 0;
      }
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
      }
      setSwitchingCamera(true);
    } else {
      resetSession(exercise);
    }

    setCameraError(null);
    facingModeRef.current = targetFacing;
    setFacingMode(targetFacing);

    try {
      const stream = await openCameraStream(targetFacing);
      streamRef.current = stream;

      const track = stream.getVideoTracks()[0];
      const settings = track?.getSettings?.();
      activeDeviceIdRef.current = settings?.deviceId;

      // Sync actual facingMode if hardware reported it
      const resolvedFacing: CameraFacingMode =
        settings?.facingMode === 'environment'
          ? 'environment'
          : settings?.facingMode === 'user'
            ? 'user'
            : targetFacing;
      facingModeRef.current = resolvedFacing;
      setFacingMode(resolvedFacing);

      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }

      setMode('camera');
      if (!preserveSession) {
        startTimeRef.current = performance.now();
      }

      // Load MediaPipe Tasks Vision PoseLandmarker once when online; filter benign TFLite INFO stderr logs
      if (!landmarkerRef.current) {
        try {
          landmarkerRef.current = await runWithTfliteLogFilter(async () => {
            const vision = await import('@mediapipe/tasks-vision');
            const fileset = await vision.FilesetResolver.forVisionTasks(
              'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@latest/wasm'
            );
            return await vision.PoseLandmarker.createFromOptions(fileset, {
              baseOptions: {
                modelAssetPath:
                  'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task',
              },
              runningMode: 'VIDEO',
              numPoses: 1,
              minPoseDetectionConfidence: 0.6,
              minPosePresenceConfidence: 0.6,
              minTrackingConfidence: 0.6,
            });
          });
        } catch {
          setCameraError(
            'Camera preview is live, but the MediaPipe pose model could not load offline. Use Run Simulation for demo tracking.'
          );
        }
      }

      const landmarker = landmarkerRef.current;
      let lastFrame = performance.now();
      let lastHudUpdate = 0;

      const loop = (now: number) => {
        const elapsedSec = (now - startTimeRef.current) / 1000;
        const dt = Math.min(0.1, (now - lastFrame) / 1000);
        lastFrame = now;

        let detectedLandmarks: PosePoint[] | null = null;
        if (landmarker && videoRef.current && videoRef.current.readyState >= 2) {
          const tsMs = Math.max(Math.round(now), lastDetectTsRef.current + 1);
          lastDetectTsRef.current = tsMs;
          const detected = runSyncWithTfliteLogFilter(() =>
            landmarker.detectForVideo(videoRef.current!, tsMs)
          );
          const candidate = detected.landmarks?.[0] ?? null;
          if (hasVisiblePersonForExercise(candidate, exercise, 0.55)) {
            detectedLandmarks = candidate;
          }
        }

        const canvas = canvasRef.current;
        const ctx = canvas?.getContext('2d');
        const mirror = shouldMirrorCamera('camera', facingModeRef.current);

        if (detectedLandmarks) {
          const { nextState, evaluation } = evaluatePoseLandmarks(
            trackerRef.current,
            detectedLandmarks,
            dt
          );
          trackerRef.current = nextState;
          cuesSeenRef.current.add(evaluation.cue);

          if (canvas && ctx) {
            drawPoseOverlay(
              ctx,
              canvas.width,
              canvas.height,
              detectedLandmarks,
              evaluation,
              videoRef.current,
              mirror
            );
          }

          if (now - lastHudUpdate > 140) {
            lastHudUpdate = now;
            const samples = nextState.formSamples;
            const avgForm =
              samples.length > 0
                ? Math.round(samples.reduce((a, b) => a + b, 0) / samples.length)
                : evaluation.formScore;
            setHud({
              reps: evaluation.reps,
              durationSec: Math.max(1, Math.floor(elapsedSec)),
              primaryAngle: evaluation.primaryAngle,
              alignmentAngle: evaluation.alignmentAngle,
              phase: evaluation.phase,
              formScore: evaluation.formScore,
              avgFormScore: avgForm,
              cue: evaluation.cue,
              personDetected: true,
            });
          }
        } else {
          // No person visible in camera frame: render clean video only and pause tracking
          if (canvas && ctx) {
            drawPoseOverlay(ctx, canvas.width, canvas.height, null, null, videoRef.current, mirror);
          }

          if (now - lastHudUpdate > 180) {
            lastHudUpdate = now;
            const samples = trackerRef.current.formSamples;
            const avgForm =
              samples.length > 0
                ? Math.round(samples.reduce((a, b) => a + b, 0) / samples.length)
                : 0;
            setHud((prev) => ({
              ...prev,
              reps: trackerRef.current.reps,
              avgFormScore: avgForm,
              phase: 'waiting',
              cue: landmarker
                ? 'No person detected in frame — step into full view of the camera to begin tracking.'
                : 'Pose model unavailable offline — camera preview only.',
              personDetected: false,
            }));
          }
        }

        rafRef.current = requestAnimationFrame(loop);
      };

      rafRef.current = requestAnimationFrame(loop);
    } catch {
      setMode('idle');
      setCameraError(
        `Unable to access ${getCameraLabel(targetFacing).toLowerCase()}. Check camera permissions or switch cameras.`
      );
    } finally {
      setSwitchingCamera(false);
    }
  }

  function handleSelectFacingMode(nextFacing: CameraFacingMode) {
    if (nextFacing === facingMode && mode === 'camera') return;
    facingModeRef.current = nextFacing;
    setFacingMode(nextFacing);
    if (mode === 'camera') {
      void startCamera(nextFacing, true);
    }
  }

  function handleSwitchCamera() {
    const nextFacing = toggleFacingMode(facingMode);
    handleSelectFacingMode(nextFacing);
  }

  useEffect(() => {
    if (!agentCommand || agentCommand.id === lastCommandIdRef.current) return;
    lastCommandIdRef.current = agentCommand.id;
    const cmd = agentCommand.payload;
    const nextExercise = cmd.exercise ?? exercise;

    if (cmd.traineeId) {
      setSelectedTraineeId(cmd.traineeId);
    }
    if (cmd.facingMode) {
      facingModeRef.current = cmd.facingMode;
      setFacingMode(cmd.facingMode);
    }
    if (cmd.exercise && cmd.exercise !== exercise) {
      if (cmd.action === 'start_simulation' || cmd.action === 'start_camera') {
        skipNextExerciseResetRef.current = true;
      }
      setExercise(cmd.exercise);
    }

    switch (cmd.action) {
      case 'start_simulation':
        startSimulation(nextExercise);
        break;
      case 'start_camera':
        void startCamera(cmd.facingMode ?? facingModeRef.current, false);
        break;
      case 'stop':
        stopTracking();
        break;
      case 'reset':
        resetSession(nextExercise);
        break;
      case 'switch_camera':
        handleSwitchCamera();
        break;
      case 'enter_fullscreen':
        if (!isFullscreen) void toggleFullscreen();
        break;
      case 'exit_fullscreen':
        if (isFullscreen) void toggleFullscreen();
        break;
      default:
        break;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agentCommand]);

  async function handleSaveSession() {
    setSaveMessage(null);
    if (!user) {
      onRequireAuth();
      return;
    }
    if (!selectedTraineeId) return;

    const currentMode = mode === 'camera' ? 'camera' : 'simulation';
    const reportPayload = buildCurrentSessionReportPayload(currentMode, true);
    stopTracking(false);
    setSaving(true);
    try {
      await api.saveExerciseSession({
        traineeId: selectedTraineeId,
        exercise,
        reps: Math.max(1, hud.reps),
        durationSec: Math.max(1, hud.durationSec),
        avgFormScore: hud.avgFormScore,
        cues: Array.from(cuesSeenRef.current).slice(0, 3),
        mode: currentMode,
      });
      setSaveMessage('Exercise session saved to trainee record.');
      setReportModalPayload(reportPayload);
      await Promise.all([invalidateAllMilitaryFitQueries(), onRefreshAll()]);
    } catch (err) {
      setCameraError(err instanceof Error ? err.message : 'Unable to save session.');
    } finally {
      setSaving(false);
    }
  }

  function handleOpenSessionReport(session: HydratedExerciseSession) {
    const matchedTrainee = trainees.find((t) => t.id === session.traineeId) ?? null;
    setReportModalPayload({
      trainee: matchedTrainee,
      savedToRoster: true,
      reportInput: {
        traineeName: matchedTrainee?.fullName ?? session.traineeName,
        serviceId: matchedTrainee?.serviceId,
        platoon: matchedTrainee?.platoon ?? session.platoon,
        exercise: session.exercise,
        reps: session.reps,
        durationSec: session.durationSec,
        avgFormScore: session.avgFormScore,
        mode: session.mode,
        cues: session.cues ?? [],
        recordedAt: session.recordedAt,
        readinessScore: matchedTrainee?.prediction.readinessScore,
        readinessTier: matchedTrainee?.prediction.tier,
        injuryRiskPct: matchedTrainee?.prediction.injuryRiskPct,
      },
    });
  }

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
        {/* Live Canvas Viewport */}
        <section className="rounded-xl border border-slate-200 bg-white p-5 xl:col-span-8">
          <div className="flex flex-wrap items-center justify-between gap-3 pb-4">
            <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1" role="group" aria-label="Select exercise">
              {(['pushups', 'squats', 'plank', 'pullups'] as ExerciseType[]).map((ex) => (
                <button
                  key={ex}
                  type="button"
                  onClick={() => setExercise(ex)}
                  className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                    exercise === ex
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {EXERCISE_LABELS[ex]}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div
                className="flex items-center gap-1 rounded-lg bg-slate-100 p-1"
                role="group"
                aria-label="Select camera lens"
              >
                <button
                  type="button"
                  disabled={switchingCamera}
                  aria-pressed={facingMode === 'user'}
                  onClick={() => handleSelectFacingMode('user')}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                    facingMode === 'user'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Front
                </button>
                <button
                  type="button"
                  disabled={switchingCamera}
                  aria-pressed={facingMode === 'environment'}
                  onClick={() => handleSelectFacingMode('environment')}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                    facingMode === 'environment'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Back
                </button>
              </div>

              {mode === 'idle' ? (
                <>
                  <button
                    type="button"
                    onClick={() => startCamera(facingMode, false)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 whitespace-nowrap"
                  >
                    <Camera className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Start Camera</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => startSimulation()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#1F4E3D] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#193F31] whitespace-nowrap"
                  >
                    <Play className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Run Simulation</span>
                  </button>
                </>
              ) : (
                <>
                  {mode === 'camera' && (
                    <button
                      type="button"
                      disabled={switchingCamera}
                      onClick={handleSwitchCamera}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-60 whitespace-nowrap"
                    >
                      <SwitchCamera className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{switchingCamera ? 'Switching...' : 'Switch Camera'}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => stopTracking(true)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-red-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-red-800 whitespace-nowrap"
                  >
                    <Square className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Complete &amp; Stop</span>
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() => resetSession(exercise)}
                aria-label="Reset exercise counter"
                className="rounded-lg border border-slate-300 p-2 text-slate-600 hover:bg-slate-50"
              >
                <RotateCcw className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => void toggleFullscreen()}
                aria-label={isFullscreen ? 'Exit full screen' : 'Enter full screen'}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap"
              >
                {isFullscreen ? (
                  <>
                    <Minimize2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Exit Full Screen</span>
                  </>
                ) : (
                  <>
                    <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Full Screen</span>
                  </>
                )}
              </button>
            </div>
          </div>

          <div
            ref={stageRef}
            data-testid="pose-stage"
            data-fullscreen={isFullscreen ? 'true' : 'false'}
            className={
              isFullscreen
                ? 'fixed inset-0 z-50 flex h-dvh w-screen flex-col bg-[#090F1C]'
                : 'relative overflow-hidden rounded-lg bg-[#0F172A]'
            }
          >
            <video ref={videoRef} playsInline muted className="hidden" />

            {isFullscreen && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 bg-slate-950/85 px-4 py-3 backdrop-blur-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <div
                    className="flex items-center gap-1 rounded-lg bg-slate-900/90 p-1"
                    role="group"
                    aria-label="Select exercise in full screen"
                  >
                    {(['pushups', 'squats', 'plank', 'pullups'] as ExerciseType[]).map((ex) => (
                      <button
                        key={ex}
                        type="button"
                        onClick={() => setExercise(ex)}
                        className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                          exercise === ex
                            ? 'bg-[#1F4E3D] text-white'
                            : 'text-slate-300 hover:text-white'
                        }`}
                      >
                        {EXERCISE_LABELS[ex]}
                      </button>
                    ))}
                  </div>
                  <span className="hidden font-mono text-xs text-slate-300 sm:inline">
                    {getCameraLabel(facingMode)} ·{' '}
                    {mode === 'camera'
                      ? hud.personDetected
                        ? 'Person Tracked'
                        : 'No Person Detected'
                      : mode === 'simulation'
                        ? 'Simulation Active'
                        : 'Camera Ready'}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {mode !== 'simulation' && (
                    <button
                      type="button"
                      disabled={switchingCamera}
                      onClick={handleSwitchCamera}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-white/20 bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-60 whitespace-nowrap"
                    >
                      <SwitchCamera className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>
                        {switchingCamera
                          ? 'Switching...'
                          : mode === 'camera'
                            ? 'Switch Camera'
                            : getCameraLabel(facingMode)}
                      </span>
                    </button>
                  )}
                  {mode === 'idle' ? (
                    <>
                      <button
                        type="button"
                        onClick={() => startCamera(facingMode, false)}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-[#1F4E3D] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#193F31] whitespace-nowrap"
                      >
                        <Camera className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Start Camera</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => startSimulation()}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-white/20 bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 whitespace-nowrap"
                      >
                        <Play className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Run Simulation</span>
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={() => stopTracking(true)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-red-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-800 whitespace-nowrap"
                    >
                      <Square className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Complete &amp; Stop</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => resetSession(exercise)}
                    aria-label="Reset exercise counter in full screen"
                    className="rounded-lg border border-white/20 bg-slate-900 p-1.5 text-slate-200 hover:bg-slate-800"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => void toggleFullscreen()}
                    aria-label="Exit full screen"
                    className="inline-flex items-center gap-1.5 rounded-lg border border-white/20 bg-white px-3 py-1.5 text-xs font-semibold text-slate-900 hover:bg-slate-100 whitespace-nowrap"
                  >
                    <Minimize2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Exit Full Screen</span>
                  </button>
                </div>
              </div>
            )}

            <div
              className={
                isFullscreen
                  ? 'relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-[#090F1C] p-2 sm:p-4'
                  : 'relative'
              }
            >
              <canvas
                ref={canvasRef}
                width={720}
                height={405}
                data-testid="pose-canvas"
                data-mode={mode}
                data-camera={facingMode}
                data-person-detected={hud.personDetected ? 'true' : 'false'}
                data-reps={hud.reps}
                className={
                  isFullscreen
                    ? 'h-full w-full object-contain'
                    : 'block aspect-video w-full'
                }
              />
            </div>

            {isFullscreen && (
              <div className="border-t border-white/10 bg-slate-950/90 px-4 py-3 text-white backdrop-blur-sm">
                <div className="mx-auto flex max-w-6xl flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="grid grid-cols-4 gap-4 sm:flex sm:items-center sm:gap-8">
                    <div>
                      <p className="text-[11px] uppercase tracking-wider text-slate-400">
                        {exercise === 'plank' ? 'Hold' : 'Reps'}
                      </p>
                      <p className="font-mono text-2xl font-semibold text-white tabular-nums">
                        {exercise === 'plank' ? `${hud.reps}s` : hud.reps}
                      </p>
                    </div>
                    <div>
                      <p className="text-[11px] uppercase tracking-wider text-slate-400">Form</p>
                      <p className="font-mono text-2xl font-semibold text-emerald-400 tabular-nums">
                        {mode === 'camera' && !hud.personDetected && hud.avgFormScore === 0
                          ? '—'
                          : `${hud.avgFormScore}%`}
                      </p>
                    </div>
                    <div>
                      <p className="text-[11px] uppercase tracking-wider text-slate-400">Angle</p>
                      <p className="font-mono text-lg font-semibold text-slate-100 tabular-nums">
                        {mode === 'camera' && !hud.personDetected
                          ? '—'
                          : `${hud.primaryAngle.toFixed(0)}°`}
                      </p>
                    </div>
                    <div>
                      <p className="text-[11px] uppercase tracking-wider text-slate-400">Align</p>
                      <p className="font-mono text-lg font-semibold text-slate-100 tabular-nums">
                        {mode === 'camera' && !hud.personDetected
                          ? '—'
                          : `${hud.alignmentAngle.toFixed(0)}°`}
                      </p>
                    </div>
                  </div>

                  <p className="text-xs font-medium text-slate-200 sm:max-w-md sm:text-right">
                    <span className="font-semibold text-white">Cue:</span> {hud.cue}
                  </p>
                </div>
              </div>
            )}
          </div>

          <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-xs font-medium text-slate-700">
              <span className="font-semibold text-slate-900">Coaching Cue:</span> {hud.cue}
            </p>
            <span className="font-mono text-xs text-slate-500 whitespace-nowrap">
              {getCameraLabel(facingMode)} ·{' '}
              {mode === 'camera'
                ? hud.personDetected
                  ? 'Person Tracked'
                  : 'No Person Detected'
                : `Phase: ${hud.phase.charAt(0).toUpperCase() + hud.phase.slice(1)}`}
            </span>
          </div>

          {cameraError && (
            <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
              {cameraError}
            </div>
          )}
          {saveMessage && (
            <div className="mt-3 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
              {saveMessage}
            </div>
          )}
        </section>

        {/* Biomechanical Telemetry & Save Panel */}
        <section className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-6 xl:col-span-4">
          <div className="space-y-5">
            <div>
              <h2 className="font-display text-base font-semibold text-slate-900">
                Biomechanical Readout
              </h2>
              <p className="text-xs text-slate-500">
                33-landmark MediaPipe joint angle analysis and rep state machine
              </p>
            </div>

            <div className="grid grid-cols-2 gap-4 border-y border-slate-100 py-5">
              <div>
                <p className="text-xs text-slate-500">
                  {exercise === 'plank' ? 'Verified Hold' : 'Completed Reps'}
                </p>
                <p
                  data-testid="pose-rep-count"
                  className="mt-1 font-mono text-3xl font-semibold text-slate-900 tabular-nums"
                >
                  {exercise === 'plank' ? `${hud.reps}s` : hud.reps}
                </p>
              </div>
              <div>
                <p className="text-xs text-slate-500">Form Quality</p>
                <p className="mt-1 font-mono text-3xl font-semibold text-emerald-700 tabular-nums">
                  {mode === 'camera' && !hud.personDetected && hud.avgFormScore === 0
                    ? '—'
                    : `${hud.avgFormScore}%`}
                </p>
              </div>
              <div>
                <p className="text-xs text-slate-500">Primary Joint Angle</p>
                <p className="mt-1 font-mono text-lg font-semibold text-slate-900 tabular-nums">
                  {mode === 'camera' && !hud.personDetected ? '—' : `${hud.primaryAngle.toFixed(1)}°`}
                </p>
              </div>
              <div>
                <p className="text-xs text-slate-500">Body Alignment</p>
                <p className="mt-1 font-mono text-lg font-semibold text-slate-900 tabular-nums">
                  {mode === 'camera' && !hud.personDetected
                    ? '—'
                    : `${hud.alignmentAngle.toFixed(1)}°`}
                </p>
              </div>
            </div>

            <div>
              <label htmlFor="pose-trainee" className="block text-xs font-medium text-slate-700">
                Assign Session to Trainee
              </label>
              <select
                id="pose-trainee"
                value={selectedTraineeId}
                onChange={(e) => setSelectedTraineeId(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-[#1F4E3D] focus:outline-none"
              >
                {trainees.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.fullName} ({t.platoon})
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="mt-6 space-y-2.5">
            <button
              type="button"
              onClick={handleSaveSession}
              disabled={saving || hud.durationSec === 0}
              className="flex w-full items-center justify-center gap-2 rounded-lg bg-[#1F4E3D] px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#193F31] disabled:opacity-50"
            >
              <Save className="h-4 w-4" aria-hidden="true" />
              <span>{saving ? 'Saving Session...' : 'Save & Send Performance Report'}</span>
            </button>
            <button
              type="button"
              disabled={hud.durationSec === 0}
              onClick={() => {
                const currentMode = mode === 'camera' ? 'camera' : 'simulation';
                stopTracking(false);
                setReportModalPayload(buildCurrentSessionReportPayload(currentMode, false));
              }}
              data-testid="open-pose-report-btn"
              className="flex w-full items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-800 transition-colors hover:bg-slate-50 disabled:opacity-50"
            >
              <Send className="h-3.5 w-3.5 text-[#1F4E3D]" aria-hidden="true" />
              <span>Send Report to Gmail &amp; WhatsApp</span>
            </button>
          </div>
        </section>
      </div>

      {/* Recorded Pose Sessions */}
      <section className="rounded-xl border border-slate-200 bg-white">
        <div className="border-b border-slate-200 px-6 py-4">
          <h2 className="font-display text-base font-semibold text-slate-900">
            Recent Pose-Tracked Sessions ({sessions.length})
          </h2>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                <th className="px-5 py-3">Trainee</th>
                <th className="px-4 py-3">Exercise</th>
                <th className="px-4 py-3 text-right">Output</th>
                <th className="px-4 py-3 text-right">Duration</th>
                <th className="px-4 py-3 text-right">Form Score</th>
                <th className="px-4 py-3">Mode / Recorded</th>
                <th className="px-5 py-3 text-right">Report</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {sessions.map((s) => (
                <tr key={s.id} className="hover:bg-slate-50">
                  <td className="px-5 py-3 font-medium text-slate-900">
                    {s.traineeName}{' '}
                    <span className="font-normal text-xs text-slate-500">· {s.platoon}</span>
                  </td>
                  <td className="px-4 py-3 text-xs font-medium text-slate-700">
                    {EXERCISE_LABELS[s.exercise]}
                  </td>
                  <td className="px-4 py-3 text-right font-mono text-xs font-semibold text-slate-900 tabular-nums">
                    {s.exercise === 'plank' ? `${s.reps}s hold` : `${s.reps} reps`}
                  </td>
                  <td className="px-4 py-3 text-right font-mono text-xs text-slate-600 tabular-nums">
                    {s.durationSec}s
                  </td>
                  <td className="px-4 py-3 text-right font-mono text-xs font-semibold text-emerald-700 tabular-nums">
                    {Math.round(s.avgFormScore)}%
                  </td>
                  <td className="px-4 py-3 text-xs text-slate-500">
                    {s.mode === 'camera' ? 'Webcam' : 'Simulation'} ·{' '}
                    <span className="font-mono">{s.recordedAt.slice(0, 10)}</span>
                  </td>
                  <td className="px-5 py-3 text-right">
                    <button
                      type="button"
                      onClick={() => handleOpenSessionReport(s)}
                      className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-semibold text-[#1F4E3D] hover:border-[#1F4E3D] hover:bg-emerald-50/40 whitespace-nowrap"
                    >
                      <Send className="h-3 w-3" aria-hidden="true" />
                      <span>Send</span>
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <PoseReportDispatchModal
        open={Boolean(reportModalPayload)}
        payload={reportModalPayload}
        user={user}
        onClose={() => setReportModalPayload(null)}
        onRefreshTrainees={onRefreshAll}
      />
    </div>
  );
}
