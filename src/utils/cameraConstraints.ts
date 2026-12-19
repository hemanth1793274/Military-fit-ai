export type CameraFacingMode = 'user' | 'environment';

export function toggleFacingMode(current: CameraFacingMode): CameraFacingMode {
  return current === 'user' ? 'environment' : 'user';
}

export function getCameraLabel(facing: CameraFacingMode): string {
  return facing === 'user' ? 'Front Camera' : 'Back Camera';
}

export function shouldMirrorCamera(
  mode: 'idle' | 'simulation' | 'camera',
  facing: CameraFacingMode
): boolean {
  return mode === 'camera' && facing === 'user';
}

/**
 * Builds ordered getUserMedia constraint attempts for switching between front ("user")
 * and back ("environment") cameras across mobile devices and multi-webcam desktops.
 */
export function buildCameraConstraintAttempts(
  targetFacing: CameraFacingMode,
  alternateDeviceId?: string
): MediaStreamConstraints[] {
  const attempts: MediaStreamConstraints[] = [
    {
      video: {
        width: { ideal: 640 },
        height: { ideal: 360 },
        facingMode: { exact: targetFacing },
      },
      audio: false,
    },
  ];

  if (alternateDeviceId) {
    attempts.push({
      video: {
        width: { ideal: 640 },
        height: { ideal: 360 },
        deviceId: { exact: alternateDeviceId },
      },
      audio: false,
    });
  }

  attempts.push({
    video: {
      width: { ideal: 640 },
      height: { ideal: 360 },
      facingMode: { ideal: targetFacing },
    },
    audio: false,
  });

  return attempts;
}

/**
 * Builds mobile- and desktop-safe getUserMedia constraint attempts for Hand Control.
 * On initial open, avoids `exact` facingMode and rigid 16:9 dimensions so iOS Safari,
 * Android Chrome portrait sensors, and desktop webcams without facingMode metadata all succeed
 * on the first attempt. When explicitly switching lenses, tries exact facingMode / alternate deviceId first.
 */
export function buildHandCameraConstraintAttempts(
  targetFacing: CameraFacingMode,
  options?: { isSwitching?: boolean; alternateDeviceId?: string }
): MediaStreamConstraints[] {
  const isSwitching = options?.isSwitching ?? false;
  const alternateDeviceId = options?.alternateDeviceId;

  if (isSwitching) {
    const attempts: MediaStreamConstraints[] = [
      { video: { facingMode: { exact: targetFacing } }, audio: false },
    ];
    if (alternateDeviceId) {
      attempts.push({
        video: { deviceId: { exact: alternateDeviceId } },
        audio: false,
      });
    }
    attempts.push({ video: { facingMode: { ideal: targetFacing } }, audio: false });
    attempts.push({ video: true, audio: false });
    return attempts;
  }

  return [
    { video: { facingMode: { ideal: targetFacing } }, audio: false },
    { video: { facingMode: targetFacing }, audio: false },
    { video: true, audio: false },
  ];
}

/**
 * Returns true when retrying fallback getUserMedia constraints cannot succeed
 * (for example, explicit user permission denial or insecure context) so the
 * original browser error is preserved instead of masked by a later attempt.
 */
export function shouldAbortCameraFallback(err: unknown): boolean {
  const name = extractErrorName(err);
  return (
    name === 'NotAllowedError' ||
    name === 'PermissionDeniedError' ||
    name === 'SecurityError'
  );
}

export type CameraErrorCode =
  | 'insecure_context'
  | 'unsupported'
  | 'permission_denied'
  | 'in_use'
  | 'not_found'
  | 'overconstrained'
  | 'aborted'
  | 'unknown';

export interface ClassifiedCameraError {
  code: CameraErrorCode;
  message: string;
}

function extractErrorName(err: unknown): string {
  if (err && typeof err === 'object' && 'name' in err && typeof (err as { name: unknown }).name === 'string') {
    return (err as { name: string }).name;
  }
  return '';
}

function extractErrorMessage(err: unknown): string {
  if (err && typeof err === 'object' && 'message' in err && typeof (err as { message: unknown }).message === 'string') {
    return (err as { message: string }).message;
  }
  return '';
}

export function classifyCameraError(
  err: unknown,
  context?: {
    isSecureContext?: boolean;
    hasMediaDevices?: boolean;
    facingMode?: CameraFacingMode;
  }
): ClassifiedCameraError {
  if (context?.isSecureContext === false) {
    return {
      code: 'insecure_context',
      message:
        'Camera access requires HTTPS. Open this app via its HTTPS URL or use Demo Pad below.',
    };
  }

  if (context?.hasMediaDevices === false) {
    return {
      code: 'unsupported',
      message:
        'Camera API is unavailable in this browser view. Open in Safari or Chrome directly, or use Demo Pad below.',
    };
  }

  const name = extractErrorName(err);
  const rawMessage = extractErrorMessage(err);
  const lower = rawMessage.toLowerCase();
  const lensLabel = getCameraLabel(context?.facingMode ?? 'user').toLowerCase();

  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || lower.includes('permission')) {
    return {
      code: 'permission_denied',
      message:
        'Camera permission was blocked. Allow camera access in browser/site settings, then tap Retry Camera.',
    };
  }

  if (name === 'SecurityError') {
    return {
      code: 'insecure_context',
      message:
        'Camera access was blocked by browser security policy. Open this app in a full HTTPS tab or use Demo Pad.',
    };
  }

  if (
    name === 'NotReadableError' ||
    name === 'TrackStartError' ||
    lower.includes('in use') ||
    lower.includes('could not start video source')
  ) {
    return {
      code: 'in_use',
      message:
        'Camera is busy in another app or tab (such as Pose Studio). Close the other camera view and tap Retry Camera.',
    };
  }

  if (
    name === 'NotFoundError' ||
    name === 'DevicesNotFoundError' ||
    lower.includes('requested device not found')
  ) {
    return {
      code: 'not_found',
      message: `No ${lensLabel} was found on this device. Connect a camera, check device permissions, or use Demo Pad below.`,
    };
  }

  if (name === 'OverconstrainedError' || name === 'ConstraintNotSatisfiedError') {
    return {
      code: 'overconstrained',
      message: `Your camera did not match the requested ${lensLabel} settings. Tap Retry Camera or switch cameras.`,
    };
  }

  if (name === 'AbortError') {
    return {
      code: 'aborted',
      message: 'Camera startup was interrupted. Tap Retry Camera to reconnect.',
    };
  }

  const detail = name || rawMessage;
  return {
    code: 'unknown',
    message: detail
      ? `Unable to start camera (${detail.slice(0, 48)}). Tap Retry Camera or use Demo Pad below.`
      : 'Unable to start camera. Tap Retry Camera or switch to Demo Pad below.',
  };
}

