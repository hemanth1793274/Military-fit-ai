import crypto from 'node:crypto';
import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import dotenv from 'dotenv';
import { Modality, type LiveServerMessage } from '@google/genai';
import { WebSocket, WebSocketServer } from 'ws';
import {
  isValidAgentCallVoice,
  type AgentCallVoiceId,
  type TraineeCallBriefing,
} from '../src/utils/traineeCallBriefing.ts';
import {
  transcodeMulaw8kToPcm16kBase64,
  transcodePcm24kToMulaw8kBase64,
} from '../src/utils/telephonyAudio.ts';
import { getLiveAiClient } from './voiceCallBridge.ts';

export interface TwilioEnvDiagnostics {
  hasAccountSid: boolean;
  hasPhoneNumber: boolean;
  hasAuthToken: boolean;
  hasApiKeySid: boolean;
  hasApiKeySecret: boolean;
  hasValidAccountSidPrefix: boolean;
}

export interface TwilioCredentialsResult {
  configured: boolean;
  accountSid?: string;
  fromNumber?: string;
  authHeader?: string;
  authMode?: 'auth_token' | 'api_key';
  error?: string;
  diagnostics: TwilioEnvDiagnostics;
}

function readLocalDotEnvFallbacks(): Record<string, string> {
  const merged: Record<string, string> = {};
  for (const filename of ['.env', '.env.local']) {
    try {
      const fullPath = path.resolve(process.cwd(), filename);
      if (fs.existsSync(fullPath)) {
        const parsed = dotenv.parse(fs.readFileSync(fullPath, 'utf8'));
        Object.assign(merged, parsed);
      }
    } catch {
      // Ignore unreadable optional env files
    }
  }
  return merged;
}

/**
 * Resolves Twilio REST credentials from environment variables (and live .env / .env.local if edited without restart).
 * Supports both:
 *  - Standard Account SID (AC...) + Auth Token
 *  - Account SID (AC...) + API Key SID (SK...) + API Key Secret
 */
export function resolveTwilioCredentials(
  env?: Record<string, string | undefined>
): TwilioCredentialsResult {
  const sourceEnv: Record<string, string | undefined> =
    env ?? { ...readLocalDotEnvFallbacks(), ...process.env };

  const accountSid = (sourceEnv.TWILIO_ACCOUNT_SID ?? '').trim();
  const authToken = (sourceEnv.TWILIO_AUTH_TOKEN ?? '').trim();
  const apiKeySid = (sourceEnv.TWILIO_API_KEY_SID ?? '').trim();
  const apiKeySecret = (sourceEnv.TWILIO_API_KEY_SECRET ?? '').trim();
  const fromNumber = (sourceEnv.TWILIO_PHONE_NUMBER ?? '').trim();

  const diagnostics: TwilioEnvDiagnostics = {
    hasAccountSid: Boolean(accountSid),
    hasPhoneNumber: Boolean(fromNumber),
    hasAuthToken: Boolean(authToken),
    hasApiKeySid: Boolean(apiKeySid),
    hasApiKeySecret: Boolean(apiKeySecret),
    hasValidAccountSidPrefix: !accountSid || accountSid.startsWith('AC'),
  };

  if (accountSid && accountSid.startsWith('SK')) {
    return {
      configured: false,
      diagnostics: { ...diagnostics, hasValidAccountSidPrefix: false },
      error:
        'TWILIO_ACCOUNT_SID must start with "AC..." (from Twilio Console > Account Info). Put your "SK..." API Key SID in TWILIO_API_KEY_SID and its secret in TWILIO_API_KEY_SECRET.',
    };
  }

  if (!accountSid || !fromNumber) {
    return {
      configured: false,
      diagnostics,
      error:
        'Direct mobile calling requires TWILIO_ACCOUNT_SID (AC...), TWILIO_PHONE_NUMBER, and either TWILIO_AUTH_TOKEN or TWILIO_API_KEY_SID + TWILIO_API_KEY_SECRET in Settings > Secrets or a project .env file.',
    };
  }

  if (apiKeySid && apiKeySecret) {
    return {
      configured: true,
      accountSid,
      fromNumber,
      authHeader: Buffer.from(`${apiKeySid}:${apiKeySecret}`).toString('base64'),
      authMode: 'api_key',
      diagnostics,
    };
  }

  if (authToken) {
    return {
      configured: true,
      accountSid,
      fromNumber,
      authHeader: Buffer.from(`${accountSid}:${authToken}`).toString('base64'),
      authMode: 'auth_token',
      diagnostics,
    };
  }

  return {
    configured: false,
    diagnostics,
    error:
      'Direct mobile calling requires TWILIO_AUTH_TOKEN or TWILIO_API_KEY_SID + TWILIO_API_KEY_SECRET in Settings > Secrets or a project .env file.',
  };
}

export type MobileCallStatus =
  | 'initiating'
  | 'ringing'
  | 'in-progress'
  | 'completed'
  | 'failed'
  | 'no-answer'
  | 'busy'
  | 'canceled';

export interface MobileCallTranscriptEntry {
  id: string;
  speaker: 'agent' | 'trainee';
  text: string;
  timestamp: string;
}

export interface MobileCallSession {
  sessionId: string;
  sig: string;
  traineeId: string;
  traineeName: string;
  toNumber: string;
  voiceName: AgentCallVoiceId;
  focusTopic?: string;
  briefing: TraineeCallBriefing;
  status: MobileCallStatus;
  callSid?: string;
  streamSid?: string;
  errorMessage?: string;
  startedAt: number;
  answeredAt?: number;
  endedAt?: number;
  transcript: MobileCallTranscriptEntry[];
  activeLiveSession?: { close: () => void } | null;
  activeTwilioWs?: WebSocket | null;
}

export interface SerializedMobileCallSession {
  sessionId: string;
  traineeId: string;
  traineeName: string;
  toNumber: string;
  voiceName: AgentCallVoiceId;
  focusTopic?: string;
  status: MobileCallStatus;
  callSid?: string;
  errorMessage?: string;
  durationSec: number;
  transcript: MobileCallTranscriptEntry[];
}

const EPHEMERAL_SIGNING_SECRET = crypto.randomBytes(32).toString('hex');
const MAX_MOBILE_CALL_DURATION_MS = 15 * 60 * 1000;
const SESSION_RETENTION_MS = 60 * 60 * 1000;
const MAX_SESSIONS = 100;

const mobileCallSessions = new Map<string, MobileCallSession>();

function getSigningKey(): string {
  const configured = (process.env.SESSION_SECRET ?? '').trim();
  return configured.length >= 16 ? configured : EPHEMERAL_SIGNING_SECRET;
}

export function signMobileSession(sessionId: string): string {
  return crypto.createHmac('sha256', getSigningKey()).update(`twilio-call:${sessionId}`).digest('base64url');
}

export function verifyMobileSessionSignature(sessionId: string, sig: string): boolean {
  if (!sessionId || !sig) return false;
  const expected = signMobileSession(sessionId);
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(sig, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function pruneOldSessions(): void {
  const now = Date.now();
  for (const [id, session] of mobileCallSessions.entries()) {
    const isTerminal =
      session.status === 'completed' ||
      session.status === 'failed' ||
      session.status === 'no-answer' ||
      session.status === 'busy' ||
      session.status === 'canceled';
    if (isTerminal && now - (session.endedAt ?? session.startedAt) > SESSION_RETENTION_MS) {
      mobileCallSessions.delete(id);
    }
  }
  while (mobileCallSessions.size > MAX_SESSIONS) {
    const oldestKey = mobileCallSessions.keys().next().value;
    if (!oldestKey) break;
    mobileCallSessions.delete(oldestKey);
  }
}

export function createMobileCallSession(params: {
  traineeId: string;
  toNumber: string;
  voiceName?: string;
  focusTopic?: string;
  briefing: TraineeCallBriefing;
}): MobileCallSession {
  pruneOldSessions();
  const sessionId = `mcall-${crypto.randomUUID().slice(0, 12)}`;
  const sig = signMobileSession(sessionId);
  const voiceName: AgentCallVoiceId = isValidAgentCallVoice(params.voiceName)
    ? params.voiceName
    : 'Charon';

  const session: MobileCallSession = {
    sessionId,
    sig,
    traineeId: params.traineeId,
    traineeName: params.briefing.traineeName,
    toNumber: params.toNumber,
    voiceName,
    focusTopic: params.focusTopic,
    briefing: params.briefing,
    status: 'initiating',
    startedAt: Date.now(),
    transcript: [],
    activeLiveSession: null,
    activeTwilioWs: null,
  };
  mobileCallSessions.set(sessionId, session);
  return session;
}

export function getMobileCallSession(sessionId: string): MobileCallSession | null {
  return mobileCallSessions.get(sessionId) ?? null;
}

export function appendMobileCallTranscript(
  sessionId: string,
  speaker: 'agent' | 'trainee',
  chunk: string
): void {
  const session = mobileCallSessions.get(sessionId);
  if (!session) return;
  const trimmed = chunk.replace(/\s+/g, ' ').trim();
  if (!trimmed) return;

  const nowTime = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const last = session.transcript[session.transcript.length - 1];
  if (last && last.speaker === speaker && last.text.length < 700) {
    const joiner = last.text.endsWith(' ') || /^[,.;!?']/.test(trimmed) ? '' : ' ';
    last.text = `${last.text}${joiner}${trimmed}`.trim();
    return;
  }

  session.transcript.push({
    id: `${speaker}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    speaker,
    text: trimmed,
    timestamp: nowTime,
  });
  if (session.transcript.length > 100) {
    session.transcript.splice(0, session.transcript.length - 100);
  }
}

export function mapTwilioStatus(raw: string | undefined): MobileCallStatus | null {
  switch ((raw ?? '').toLowerCase().trim()) {
    case 'queued':
    case 'initiated':
      return 'initiating';
    case 'ringing':
      return 'ringing';
    case 'in-progress':
    case 'answered':
      return 'in-progress';
    case 'completed':
      return 'completed';
    case 'busy':
      return 'busy';
    case 'no-answer':
      return 'no-answer';
    case 'canceled':
      return 'canceled';
    case 'failed':
      return 'failed';
    default:
      return null;
  }
}

export function updateMobileCallStatus(
  sessionId: string,
  status: MobileCallStatus,
  extra?: { callSid?: string; errorMessage?: string }
): MobileCallSession | null {
  const session = mobileCallSessions.get(sessionId);
  if (!session) return null;

  session.status = status;
  if (extra?.callSid) session.callSid = extra.callSid;
  if (extra?.errorMessage) session.errorMessage = extra.errorMessage;
  if (status === 'in-progress' && !session.answeredAt) {
    session.answeredAt = Date.now();
  }
  if (
    status === 'completed' ||
    status === 'failed' ||
    status === 'no-answer' ||
    status === 'busy' ||
    status === 'canceled'
  ) {
    if (!session.endedAt) session.endedAt = Date.now();
  }
  return session;
}

export function serializeMobileCallSession(session: MobileCallSession): SerializedMobileCallSession {
  const endRef = session.endedAt ?? Date.now();
  const startRef = session.answeredAt ?? session.startedAt;
  const durationSec =
    session.status === 'initiating' || session.status === 'ringing'
      ? 0
      : Math.max(0, Math.floor((endRef - startRef) / 1000));

  return {
    sessionId: session.sessionId,
    traineeId: session.traineeId,
    traineeName: session.traineeName,
    toNumber: session.toNumber,
    voiceName: session.voiceName,
    focusTopic: session.focusTopic,
    status: session.status,
    callSid: session.callSid,
    errorMessage: session.errorMessage,
    durationSec,
    transcript: session.transcript,
  };
}

export async function hangupMobileCallSession(sessionId: string): Promise<boolean> {
  const session = mobileCallSessions.get(sessionId);
  if (!session) return false;

  if (session.activeLiveSession) {
    try {
      session.activeLiveSession.close();
    } catch {
      // ignore close errors
    }
    session.activeLiveSession = null;
  }

  if (session.activeTwilioWs && session.activeTwilioWs.readyState === WebSocket.OPEN) {
    try {
      session.activeTwilioWs.close(1000, 'Ended by operator');
    } catch {
      // ignore close errors
    }
  }
  session.activeTwilioWs = null;

  const twilioCreds = resolveTwilioCredentials();
  if (twilioCreds.configured && twilioCreds.accountSid && twilioCreds.authHeader && session.callSid) {
    try {
      await fetch(
        `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(twilioCreds.accountSid)}/Calls/${encodeURIComponent(session.callSid)}.json`,
        {
          method: 'POST',
          headers: {
            Authorization: `Basic ${twilioCreds.authHeader}`,
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: new URLSearchParams({ Status: 'completed' }).toString(),
        }
      );
    } catch {
      // Best-effort remote carrier hangup
    }
  }

  updateMobileCallStatus(sessionId, 'completed');
  return true;
}

interface TwilioStreamMessage {
  event?: string;
  streamSid?: string;
  start?: {
    streamSid?: string;
    callSid?: string;
    customParameters?: Record<string, string>;
  };
  media?: {
    track?: string;
    payload?: string;
  };
}

/**
 * Attaches the Twilio Bidirectional Media Streams WebSocket server at `/api/agent/call/twilio/stream`.
 * Bridges live 8kHz G.711 mu-law mobile phone audio <-> Gemini Live API (16kHz PCM in / 24kHz PCM out)
 * with instant barge-in clearing and real-time transcript capture for the dashboard.
 */
export function attachTwilioMediaStreamWebSocket(httpServer: http.Server): void {
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 512 * 1024,
  });

  httpServer.on('upgrade', (request, socket, head) => {
    try {
      const parsedUrl = new URL(request.url ?? '/', 'http://localhost');
      if (parsedUrl.pathname !== '/api/agent/call/twilio/stream') {
        return;
      }
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit('connection', ws, request);
      });
    } catch {
      socket.destroy();
    }
  });

  wss.on('connection', (twilioWs: WebSocket) => {
    let sessionId = '';
    let streamSid = '';
    let liveSession: Awaited<ReturnType<NonNullable<ReturnType<typeof getLiveAiClient>>['live']['connect']>> | null = null;
    let closed = false;
    let maxDurationTimer: ReturnType<typeof setTimeout> | null = null;

    const cleanup = (markCompleted = true) => {
      if (closed) return;
      closed = true;
      if (maxDurationTimer) {
        clearTimeout(maxDurationTimer);
        maxDurationTimer = null;
      }
      if (liveSession) {
        try {
          liveSession.close();
        } catch {
          // ignore close errors
        }
        liveSession = null;
      }
      if (sessionId) {
        const session = getMobileCallSession(sessionId);
        if (session) {
          session.activeLiveSession = null;
          session.activeTwilioWs = null;
          if (markCompleted && (session.status === 'in-progress' || session.status === 'ringing' || session.status === 'initiating')) {
            updateMobileCallStatus(sessionId, 'completed');
          }
        }
      }
    };

    twilioWs.on('message', async (raw) => {
      if (closed) return;
      let msg: TwilioStreamMessage;
      try {
        msg = JSON.parse(raw.toString()) as TwilioStreamMessage;
      } catch {
        return;
      }

      if (msg.event === 'start') {
        streamSid = msg.start?.streamSid ?? msg.streamSid ?? '';
        const params = msg.start?.customParameters ?? {};
        sessionId = (params.sessionId ?? '').trim();
        const sig = (params.sig ?? '').trim();

        if (!sessionId || !verifyMobileSessionSignature(sessionId, sig)) {
          twilioWs.close(1008, 'Invalid mobile call signature');
          cleanup(false);
          return;
        }

        const session = getMobileCallSession(sessionId);
        if (!session) {
          twilioWs.close(1008, 'Mobile call session not found');
          cleanup(false);
          return;
        }

        session.streamSid = streamSid;
        session.activeTwilioWs = twilioWs;
        updateMobileCallStatus(sessionId, 'in-progress', {
          callSid: msg.start?.callSid ?? session.callSid,
        });

        const liveAi = getLiveAiClient();
        if (!liveAi) {
          updateMobileCallStatus(sessionId, 'failed', {
            errorMessage: 'GEMINI_API_KEY is not configured on the server.',
          });
          twilioWs.close(1011, 'Gemini API key missing');
          cleanup(false);
          return;
        }

        maxDurationTimer = setTimeout(() => {
          cleanup(true);
          if (twilioWs.readyState === WebSocket.OPEN) {
            twilioWs.close(1000, 'Max call duration reached');
          }
        }, MAX_MOBILE_CALL_DURATION_MS);

        const phoneCoachingInstruction = `${session.briefing.systemInstruction}

MOBILE PHONE CALL DELIVERY:
- You are live on a real mobile phone call directly with ${session.traineeName}.
- Speak naturally with clear, crisp cadence suited for phone audio (2 to 4 sentences per turn).
- Always pause after your question so the trainee can speak back, share how their body feels, and commit to an optimization step.`;

        try {
          const connectedLive = await liveAi.live.connect({
            model: 'gemini-4-live',
            config: {
              responseModalities: [Modality.AUDIO],
              inputAudioTranscription: {},
              outputAudioTranscription: {},
              speechConfig: {
                voiceConfig: {
                  prebuiltVoiceConfig: { voiceName: session.voiceName },
                },
              },
              systemInstruction: phoneCoachingInstruction,
            },
            callbacks: {
              onmessage: (message: LiveServerMessage) => {
                if (closed) return;
                const content = message.serverContent;
                if (!content) return;

                if (content.inputTranscription?.text) {
                  appendMobileCallTranscript(sessionId, 'trainee', content.inputTranscription.text);
                }
                if (content.outputTranscription?.text) {
                  appendMobileCallTranscript(sessionId, 'agent', content.outputTranscription.text);
                }

                if (content.interrupted && streamSid && twilioWs.readyState === WebSocket.OPEN) {
                  twilioWs.send(JSON.stringify({ event: 'clear', streamSid }));
                }

                for (const part of content.modelTurn?.parts ?? []) {
                  if (part.inlineData?.data && streamSid && twilioWs.readyState === WebSocket.OPEN) {
                    const mulawPayload = transcodePcm24kToMulaw8kBase64(part.inlineData.data);
                    if (mulawPayload) {
                      twilioWs.send(
                        JSON.stringify({
                          event: 'media',
                          streamSid,
                          media: { payload: mulawPayload },
                        })
                      );
                    }
                  }
                }
              },
              onerror: (errEvent: unknown) => {
                const errMsg =
                  errEvent && typeof errEvent === 'object' && 'message' in errEvent
                    ? String((errEvent as { message: unknown }).message)
                    : 'Gemini Live mobile voice stream encountered an error.';
                updateMobileCallStatus(sessionId, 'failed', { errorMessage: errMsg });
              },
              onclose: () => {
                cleanup(true);
                if (twilioWs.readyState === WebSocket.OPEN) {
                  twilioWs.close(1000, 'AI coaching session ended');
                }
              },
            },
          });

          if (closed) {
            connectedLive.close();
            return;
          }

          liveSession = connectedLive;
          session.activeLiveSession = connectedLive;

          // Prompt the AI coach to greet the trainee immediately upon answering their phone
          connectedLive.sendClientContent({
            turns: [
              {
                role: 'user',
                parts: [{ text: session.briefing.openingTrigger }],
              },
            ],
            turnComplete: true,
          });
        } catch (err) {
          updateMobileCallStatus(sessionId, 'failed', {
            errorMessage:
              err instanceof Error ? err.message : 'Unable to connect Gemini Live to mobile stream.',
          });
          cleanup(false);
          if (twilioWs.readyState === WebSocket.OPEN) {
            twilioWs.close(1011, 'Gemini Live failed');
          }
        }
        return;
      }

      if (msg.event === 'media' && msg.media?.payload && liveSession) {
        if (msg.media.track && msg.media.track !== 'inbound') return;
        const pcm16k = transcodeMulaw8kToPcm16kBase64(msg.media.payload);
        if (pcm16k) {
          liveSession.sendRealtimeInput({
            audio: { data: pcm16k, mimeType: 'audio/pcm;rate=16000' },
          });
        }
        return;
      }

      if (msg.event === 'stop') {
        cleanup(true);
        if (twilioWs.readyState === WebSocket.OPEN) {
          twilioWs.close(1000, 'Twilio stream stopped');
        }
      }
    });

    twilioWs.on('close', () => cleanup(true));
    twilioWs.on('error', () => cleanup(true));
  });
}
