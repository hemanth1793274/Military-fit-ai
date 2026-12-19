export type LocalVoiceControlIntent =
  | 'stop_listening'
  | 'abort_execution'
  | 'mute_voice'
  | 'unmute_voice'
  | 'close_agent';

export type AgentVoiceName = 'Charon' | 'Kore' | 'Zephyr' | 'Fenrir' | 'Puck';

const WAKE_PREFIX_REGEX =
  /^(?:(?:hey|ok|okay|yo|hi)\s+)?(?:command\s+agent|ai\s+agent|autopilot|agent|commander\s+ai)[\s,:-]+/i;

/**
 * Cleans up raw STT output by trimming whitespace and stripping optional wake prefixes
 * (e.g. "Hey Agent, show at-risk trainees" -> "show at-risk trainees").
 */
export function normalizeVoiceTranscript(raw: string): string {
  const collapsed = raw.replace(/\s+/g, ' ').trim();
  if (!collapsed) return '';
  const stripped = collapsed.replace(WAKE_PREFIX_REGEX, '').trim();
  return stripped || collapsed;
}

/**
 * Recognizes instant local voice control commands so the user can stop listening,
 * cancel an active autopilot run, mute/unmute spoken replies, or close the agent panel
 * without waiting on a server round-trip.
 */
export function detectLocalVoiceControlIntent(
  transcript: string
): LocalVoiceControlIntent | null {
  const normalized = normalizeVoiceTranscript(transcript)
    .toLowerCase()
    .replace(/[.!?]+$/g, '')
    .trim();

  if (!normalized) return null;

  if (
    normalized === 'stop listening' ||
    normalized === 'turn off microphone' ||
    normalized === 'turn off mic' ||
    normalized === 'mic off' ||
    normalized === 'stand down'
  ) {
    return 'stop_listening';
  }

  if (
    normalized === 'stop' ||
    normalized === 'cancel' ||
    normalized === 'abort' ||
    normalized === 'stop execution' ||
    normalized === 'halt'
  ) {
    return 'abort_execution';
  }

  if (
    normalized === 'mute' ||
    normalized === 'mute voice' ||
    normalized === 'quiet' ||
    normalized === 'silence' ||
    normalized === 'be quiet'
  ) {
    return 'mute_voice';
  }

  if (
    normalized === 'unmute' ||
    normalized === 'unmute voice' ||
    normalized === 'voice on' ||
    normalized === 'speak replies'
  ) {
    return 'unmute_voice';
  }

  if (
    normalized === 'close agent' ||
    normalized === 'close panel' ||
    normalized === 'hide agent'
  ) {
    return 'close_agent';
  }

  return null;
}

/**
 * Prepares an agent text reply for natural spoken delivery by stripping markdown syntax,
 * collapsing whitespace, and trimming cleanly at a sentence boundary when long.
 */
export function sanitizeTextForSpeech(text: string, maxChars = 380): string {
  const cleaned = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/#+\s*/g, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[•·]/g, ', ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) return '';
  if (cleaned.length <= maxChars) return cleaned;

  const slice = cleaned.slice(0, maxChars);
  const lastSentenceEnd = Math.max(
    slice.lastIndexOf('. '),
    slice.lastIndexOf('! '),
    slice.lastIndexOf('? ')
  );
  if (lastSentenceEnd >= Math.floor(maxChars * 0.5)) {
    return slice.slice(0, lastSentenceEnd + 1).trim();
  }
  return `${slice.trimEnd()}...`;
}

/**
 * Picks the best MediaRecorder audio MIME type supported by the current browser
 * (Chromium/Firefox -> webm/opus, Safari/iOS -> audio/mp4).
 */
export function selectSupportedAudioMimeType(
  isTypeSupported?: (mimeType: string) => boolean
): string {
  if (!isTypeSupported) return '';
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
    'audio/ogg',
  ];
  for (const mime of candidates) {
    try {
      if (isTypeSupported(mime)) return mime;
    } catch {
      // Ignore browser quirks
    }
  }
  return '';
}

export type MicrophoneErrorCode =
  | 'insecure_context'
  | 'unsupported'
  | 'permission_denied'
  | 'not_found'
  | 'in_use'
  | 'no_speech'
  | 'network'
  | 'unknown';

export interface ClassifiedMicrophoneError {
  code: MicrophoneErrorCode;
  message: string;
}

export function classifyMicrophoneError(
  err: unknown,
  context?: { isSecureContext?: boolean; hasMediaDevices?: boolean }
): ClassifiedMicrophoneError {
  if (context?.isSecureContext === false) {
    return {
      code: 'insecure_context',
      message: 'Voice commands require HTTPS. Open this app via HTTPS to use the microphone.',
    };
  }
  if (context?.hasMediaDevices === false) {
    return {
      code: 'unsupported',
      message: 'Microphone capture is unavailable in this browser. Type your command below.',
    };
  }

  const rawName =
    err && typeof err === 'object' && 'name' in err && typeof (err as { name: unknown }).name === 'string'
      ? (err as { name: string }).name
      : err && typeof err === 'object' && 'error' in err && typeof (err as { error: unknown }).error === 'string'
        ? (err as { error: string }).error
        : '';

  const rawMessage =
    err && typeof err === 'object' && 'message' in err && typeof (err as { message: unknown }).message === 'string'
      ? (err as { message: string }).message
      : '';

  if (
    rawName === 'NotAllowedError' ||
    rawName === 'PermissionDeniedError' ||
    rawName === 'not-allowed' ||
    rawName === 'service-not-allowed'
  ) {
    return {
      code: 'permission_denied',
      message: 'Microphone permission was blocked. Allow microphone access in browser settings and retry.',
    };
  }

  if (rawName === 'NotFoundError' || rawName === 'DevicesNotFoundError' || rawName === 'audio-capture') {
    return {
      code: 'not_found',
      message: 'No microphone was detected on this device. Connect a mic or type your command below.',
    };
  }

  if (rawName === 'NotReadableError' || rawName === 'TrackStartError') {
    return {
      code: 'in_use',
      message: 'Microphone is busy in another app or tab. Close it and tap the mic button again.',
    };
  }

  if (rawName === 'no-speech') {
    return {
      code: 'no_speech',
      message: 'No voice detected. Tap the mic and speak clearly.',
    };
  }

  if (rawName === 'network') {
    return {
      code: 'network',
      message: 'Browser speech service was unavailable. Switching to Gemini audio transcription.',
    };
  }

  return {
    code: 'unknown',
    message: rawMessage
      ? `Voice input error: ${rawMessage.slice(0, 90)}`
      : 'Unable to capture voice command. Please try again or type below.',
  };
}
