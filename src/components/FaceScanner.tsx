import { useEffect, useRef, useState } from 'react';
import { Camera, RefreshCw, ScanFace, SwitchCamera } from 'lucide-react';
import {
  assessFaceAlignment,
  averageFaceDescriptors,
  extractFaceDescriptor,
  type FaceLandmarkPoint,
} from '../ml/faceRecognition';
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

interface FaceScannerProps {
  purpose: 'enroll' | 'login';
  busy?: boolean;
  onCaptured: (descriptor: number[]) => void;
  onError?: (message: string) => void;
}

const DISPLAY_FACE_POINTS = [
  10, 33, 133, 159, 145, 263, 362, 386, 374, 70, 105, 107, 336, 334, 300, 168, 1, 98, 327, 61, 291,
  13, 14, 234, 454, 172, 397, 152,
];

export function FaceScanner({ purpose, busy = false, onCaptured, onError }: FaceScannerProps) {
  const sampleTarget = purpose === 'enroll' ? 5 : 3;

  const [cameraActive, setCameraActive] = useState(false);
  const [initializing, setInitializing] = useState(false);
  const [facingMode, setFacingMode] = useState<CameraFacingMode>('user');
  const [faceAligned, setFaceAligned] = useState(false);
  const [samplesCollected, setSamplesCollected] = useState(0);
  const [statusMessage, setStatusMessage] = useState(
    purpose === 'enroll'
      ? 'Start the camera and look straight ahead to capture your Face ID profile.'
      : 'Start the camera and center your face to verify your identity.'
  );
  const [scannerError, setScannerError] = useState<string | null>(null);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number>(0);
  const landmarkerRef = useRef<{
    detectForVideo: (
      video: HTMLVideoElement,
      timestampMs: number
    ) => { faceLandmarks?: FaceLandmarkPoint[][] };
    close?: () => void;
  } | null>(null);
  const lastDetectTsRef = useRef<number>(0);
  const samplesRef = useRef<number[][]>([]);
  const lastSampleTimeRef = useRef<number>(0);
  const capturedDoneRef = useRef<boolean>(false);
  const facingModeRef = useRef<CameraFacingMode>('user');
  const onCapturedRef = useRef(onCaptured);
  const onErrorRef = useRef(onError);
  const sessionTokenRef = useRef(0);

  useEffect(() => {
    onCapturedRef.current = onCaptured;
    onErrorRef.current = onError;
  }, [onCaptured, onError]);

  function stopCamera() {
    sessionTokenRef.current += 1;
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    setCameraActive(false);
    setInitializing(false);
    setFaceAligned(false);
  }

  useEffect(() => {
    return () => {
      stopCamera();
      landmarkerRef.current?.close?.();
      landmarkerRef.current = null;
    };
  }, []);

  function drawFrame(
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
    videoEl: HTMLVideoElement | null,
    landmarks: FaceLandmarkPoint[] | null,
    aligned: boolean,
    mirror: boolean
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
      ctx.fillStyle = 'rgba(15, 23, 42, 0.16)';
      ctx.fillRect(0, 0, width, height);
    } else {
      ctx.fillStyle = '#0F172A';
      ctx.fillRect(0, 0, width, height);
    }

    // Oval biometric alignment guide
    const cx = width / 2;
    const cy = height / 2;
    const rx = width * 0.22;
    const ry = height * 0.36;

    ctx.save();
    ctx.strokeStyle = aligned ? '#34D399' : 'rgba(226, 232, 240, 0.65)';
    ctx.lineWidth = aligned ? 3 : 2;
    ctx.setLineDash(aligned ? [] : [8, 6]);
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();

    // Corner viewfinder brackets
    const pad = 20;
    const len = 22;
    ctx.strokeStyle = aligned ? '#34D399' : 'rgba(148, 163, 184, 0.7)';
    ctx.lineWidth = 2.5;
    const corners: Array<[number, number, number, number]> = [
      [pad, pad, 1, 1],
      [width - pad, pad, -1, 1],
      [pad, height - pad, 1, -1],
      [width - pad, height - pad, -1, -1],
    ];
    for (const [x, y, dx, dy] of corners) {
      ctx.beginPath();
      ctx.moveTo(x + dx * len, y);
      ctx.lineTo(x, y);
      ctx.lineTo(x, y + dy * len);
      ctx.stroke();
    }

    // Draw real detected facial mesh landmarks only when a face is present
    if (landmarks && landmarks.length >= 468) {
      const projectX = (nx: number) => (mirror ? (1 - nx) * width : nx * width);
      ctx.fillStyle = aligned ? '#34D399' : '#FBBF24';
      for (const idx of DISPLAY_FACE_POINTS) {
        const pt = landmarks[idx];
        if (!pt) continue;
        ctx.beginPath();
        ctx.arc(projectX(pt.x), pt.y * height, 2.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  async function startScanner(targetFacing: CameraFacingMode = facingMode) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      const msg = 'Camera access is unavailable in this browser. Use email and password instead.';
      setScannerError(msg);
      onErrorRef.current?.(msg);
      return;
    }

    stopCamera();
    const token = sessionTokenRef.current;

    setScannerError(null);
    setInitializing(true);
    samplesRef.current = [];
    setSamplesCollected(0);
    capturedDoneRef.current = false;
    lastSampleTimeRef.current = 0;
    facingModeRef.current = targetFacing;
    setFacingMode(targetFacing);
    setStatusMessage('Initializing camera and face recognition model...');

    try {
      const attempts = buildCameraConstraintAttempts(targetFacing);
      let stream: MediaStream | null = null;
      let lastErr: unknown = null;
      for (const constraints of attempts) {
        try {
          stream = await navigator.mediaDevices.getUserMedia(constraints);
          break;
        } catch (err) {
          lastErr = err;
        }
      }
      if (!stream) {
        throw lastErr ?? new Error('Unable to access camera.');
      }
      if (token !== sessionTokenRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }

      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }

      if (!landmarkerRef.current) {
        landmarkerRef.current = await runWithTfliteLogFilter(async () => {
          const vision = await import('@mediapipe/tasks-vision');
          const fileset = await vision.FilesetResolver.forVisionTasks(
            'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@latest/wasm'
          );
          return await vision.FaceLandmarker.createFromOptions(fileset, {
            baseOptions: {
              modelAssetPath:
                'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task',
            },
            runningMode: 'VIDEO',
            numFaces: 1,
            minFaceDetectionConfidence: 0.65,
            minFacePresenceConfidence: 0.65,
            minTrackingConfidence: 0.65,
          });
        });
      }

      if (token !== sessionTokenRef.current) return;

      setInitializing(false);
      setCameraActive(true);
      setStatusMessage('Center your face inside the oval guide and hold steady.');

      const landmarker = landmarkerRef.current;
      let lastUiUpdate = 0;

      const loop = (now: number) => {
        if (token !== sessionTokenRef.current) return;

        let faceLandmarks: FaceLandmarkPoint[] | null = null;
        if (landmarker && videoRef.current && videoRef.current.readyState >= 2) {
          const tsMs = Math.max(Math.round(now), lastDetectTsRef.current + 1);
          lastDetectTsRef.current = tsMs;
          const result = runSyncWithTfliteLogFilter(() =>
            landmarker.detectForVideo(videoRef.current!, tsMs)
          );
          faceLandmarks = result.faceLandmarks?.[0] ?? null;
        }

        const quality = assessFaceAlignment(faceLandmarks);
        const canvas = canvasRef.current;
        const ctx = canvas?.getContext('2d');
        const mirror = shouldMirrorCamera('camera', facingModeRef.current);

        if (canvas && ctx) {
          drawFrame(ctx, canvas.width, canvas.height, videoRef.current, faceLandmarks, quality.valid, mirror);
        }

        if (quality.valid && faceLandmarks && !capturedDoneRef.current) {
          if (now - lastSampleTimeRef.current >= 220) {
            const desc = extractFaceDescriptor(faceLandmarks);
            if (desc) {
              lastSampleTimeRef.current = now;
              samplesRef.current.push(desc);
              const count = samplesRef.current.length;
              setSamplesCollected(count);

              if (count >= sampleTarget) {
                capturedDoneRef.current = true;
                const averaged = averageFaceDescriptors(samplesRef.current);
                if (averaged) {
                  setStatusMessage(
                    purpose === 'enroll'
                      ? 'Face geometry captured — saving encrypted template...'
                      : 'Face captured — verifying identity with server...'
                  );
                  onCapturedRef.current(averaged);
                } else {
                  capturedDoneRef.current = false;
                  samplesRef.current = [];
                  setSamplesCollected(0);
                }
              }
            }
          }
        }

        if (now - lastUiUpdate > 160) {
          lastUiUpdate = now;
          setFaceAligned(quality.valid);
          if (!capturedDoneRef.current) {
            if (!quality.valid) {
              setStatusMessage(quality.reason ?? 'Center your face inside the frame.');
            } else {
              const count = samplesRef.current.length;
              setStatusMessage(
                `Face aligned — hold steady (${count}/${sampleTarget} frames captured)`
              );
            }
          }
        }

        rafRef.current = requestAnimationFrame(loop);
      };

      rafRef.current = requestAnimationFrame(loop);
    } catch {
      if (token !== sessionTokenRef.current) return;
      stopCamera();
      const msg =
        'Unable to start face scanner. Check camera permissions or internet access for the face model.';
      setScannerError(msg);
      onErrorRef.current?.(msg);
    }
  }

  function handleRetryScan() {
    samplesRef.current = [];
    setSamplesCollected(0);
    capturedDoneRef.current = false;
    setScannerError(null);
    if (!cameraActive) {
      void startScanner(facingMode);
    } else {
      setStatusMessage('Center your face inside the oval guide and hold steady.');
    }
  }

  function handleSwitchLens() {
    const next = toggleFacingMode(facingMode);
    void startScanner(next);
  }

  const progressPct = Math.min(100, Math.round((samplesCollected / sampleTarget) * 100));

  return (
    <div className="space-y-3" data-testid="face-scanner">
      <div className="relative overflow-hidden rounded-xl border border-slate-200 bg-[#0F172A]">
        <video ref={videoRef} playsInline muted className="hidden" />
        <canvas
          ref={canvasRef}
          width={480}
          height={320}
          data-testid="face-canvas"
          data-active={cameraActive ? 'true' : 'false'}
          data-aligned={faceAligned ? 'true' : 'false'}
          className="block aspect-[3/2] w-full"
        />

        {!cameraActive && !initializing && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-slate-950/70 p-4 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-full border border-white/20 bg-slate-900 text-emerald-400">
              <ScanFace className="h-6 w-6" aria-hidden="true" />
            </div>
            <p className="max-w-xs text-xs text-slate-200">
              {purpose === 'enroll'
                ? '468-point facial geometry verification runs locally in your browser; only an irreversible normalized vector is stored.'
                : 'Look straight into the camera for hands-free biometric sign-in.'}
            </p>
            <button
              type="button"
              disabled={busy}
              onClick={() => void startScanner(facingMode)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#1F4E3D] px-4 py-2 text-xs font-semibold text-white hover:bg-[#193F31] disabled:opacity-60"
            >
              <Camera className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{purpose === 'enroll' ? 'Start Face Scan' : 'Start Camera & Verify'}</span>
            </button>
          </div>
        )}

        {initializing && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-slate-950/80 p-4 text-center">
            <ScanFace className="h-6 w-6 animate-pulse text-emerald-400" aria-hidden="true" />
            <p className="text-xs font-medium text-slate-200">Loading Face ID scanner...</p>
          </div>
        )}
      </div>

      {/* Capture Progress */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2 text-xs">
          <span
            className={`font-medium ${
              faceAligned ? 'text-emerald-700' : 'text-slate-600'
            }`}
          >
            {statusMessage}
          </span>
          <span className="font-mono text-[11px] text-slate-500 whitespace-nowrap">
            {getCameraLabel(facingMode)}
          </span>
        </div>
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
          <div
            className="h-full rounded-full bg-[#1F4E3D] transition-all duration-150"
            style={{ width: `${progressPct}%` }}
          />
        </div>
      </div>

      {cameraActive && (
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={handleSwitchLens}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <SwitchCamera className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Switch Camera</span>
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={handleRetryScan}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Rescan</span>
            </button>
            <button
              type="button"
              onClick={stopCamera}
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
            >
              Stop Camera
            </button>
          </div>
        </div>
      )}

      {scannerError && (
        <div
          role="alert"
          className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900"
        >
          {scannerError}
        </div>
      )}
    </div>
  );
}
