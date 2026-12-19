import type http from 'node:http';
import { GoogleGenAI, Modality, ThinkingLevel, Type, type LiveServerMessage } from '@google/genai';
import { WebSocket, WebSocketServer } from 'ws';
import {
  isValidAgentCallVoice,
  type AgentCallVoiceId,
  type TraineeCallBriefing,
} from '../src/utils/traineeCallBriefing.ts';

let cachedLiveAi: GoogleGenAI | null = null;
let cachedLiveApiKey = '';

let cachedSummaryAi: GoogleGenAI | null = null;
let cachedSummaryApiKey = '';

export function getLiveAiClient(): GoogleGenAI | null {
  const apiKey = (process.env.GEMINI_API_KEY ?? '').trim();
  if (!apiKey) return null;
  if (!cachedLiveAi || cachedLiveApiKey !== apiKey) {
    // Live API (BidiGenerateContent) requires apiVersion: "v1beta"
    cachedLiveAi = new GoogleGenAI({
      apiKey,
      apiVersion: 'v1beta',
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
    cachedLiveApiKey = apiKey;
  }
  return cachedLiveAi;
}

function getSummaryAiClient(): GoogleGenAI | null {
  const apiKey = (process.env.GEMINI_API_KEY ?? '').trim();
  if (!apiKey) return null;
  if (!cachedSummaryAi || cachedSummaryApiKey !== apiKey) {
    cachedSummaryAi = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
    cachedSummaryApiKey = apiKey;
  }
  return cachedSummaryAi;
}

function sendWsJson(ws: WebSocket, payload: Record<string, unknown>): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function formatBridgeError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (raw.includes('GEMINI_API_KEY')) return raw;
  try {
    const idx = raw.indexOf('{');
    if (idx !== -1) {
      const parsed = JSON.parse(raw.slice(idx)) as { error?: { message?: string } };
      if (parsed?.error?.message) return parsed.error.message;
    }
  } catch {
    // fallback to cleaned message
  }
  return raw.length > 220 ? `${raw.slice(0, 217)}...` : raw;
}

const MAX_CALL_DURATION_MS = 15 * 60 * 1000;

export function attachTraineeVoiceCallWebSocket(
  httpServer: http.Server,
  resolveBriefing: (traineeId: string, focusTopic?: string) => TraineeCallBriefing | null
): void {
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 512 * 1024, // 512 KB max frame size
  });

  httpServer.on('upgrade', (request, socket, head) => {
    try {
      const parsedUrl = new URL(request.url ?? '/', 'http://localhost');
      if (parsedUrl.pathname !== '/api/agent/call/live') {
        return;
      }
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit('connection', ws, request, parsedUrl);
      });
    } catch {
      socket.destroy();
    }
  });

  wss.on('connection', async (clientWs: WebSocket, _request: http.IncomingMessage, parsedUrl: URL) => {
    const traineeId = (parsedUrl.searchParams.get('traineeId') ?? '').trim();
    const rawVoice = parsedUrl.searchParams.get('voice');
    const voiceName: AgentCallVoiceId = isValidAgentCallVoice(rawVoice) ? rawVoice : 'Charon';
    const focusTopic = (parsedUrl.searchParams.get('focus') ?? '').trim().slice(0, 240);

    if (!traineeId) {
      sendWsJson(clientWs, { type: 'error', message: 'Missing traineeId for voice call.' });
      clientWs.close(1008, 'Missing traineeId');
      return;
    }

    const briefing = resolveBriefing(traineeId, focusTopic || undefined);
    if (!briefing) {
      sendWsJson(clientWs, { type: 'error', message: 'Selected trainee could not be found.' });
      clientWs.close(1008, 'Trainee not found');
      return;
    }

    const liveAi = getLiveAiClient();
    if (!liveAi) {
      sendWsJson(clientWs, {
        type: 'error',
        message: 'GEMINI_API_KEY is not configured on the server. Add it in Settings > Secrets to enable live AI voice calls.',
      });
      clientWs.close(1011, 'API key missing');
      return;
    }

    let liveSession: Awaited<ReturnType<typeof liveAi.live.connect>> | null = null;
    let closed = false;

    const cleanup = () => {
      if (closed) return;
      closed = true;
      clearTimeout(maxDurationTimer);
      if (liveSession) {
        try {
          liveSession.close();
        } catch {
          // ignore close errors
        }
        liveSession = null;
      }
    };

    const maxDurationTimer = setTimeout(() => {
      sendWsJson(clientWs, {
        type: 'status',
        state: 'ended',
        reason: 'Maximum 15-minute coaching call duration reached.',
      });
      cleanup();
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.close(1000, 'Max duration reached');
      }
    }, MAX_CALL_DURATION_MS);

    try {
      sendWsJson(clientWs, {
        type: 'status',
        state: 'connecting',
        traineeName: briefing.traineeName,
        voiceName,
      });

      const session = await liveAi.live.connect({
        model: 'gemini-4-live',
        config: {
          responseModalities: [Modality.AUDIO],
          inputAudioTranscription: {},
          outputAudioTranscription: {},
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName },
            },
          },
          systemInstruction: briefing.systemInstruction,
        },
        callbacks: {
          onopen: () => {
            sendWsJson(clientWs, {
              type: 'status',
              state: 'connected',
              traineeName: briefing.traineeName,
              voiceName,
            });
          },
          onmessage: (message: LiveServerMessage) => {
            if (closed) return;
            const content = message.serverContent;
            if (!content) return;

            if (content.inputTranscription?.text) {
              sendWsJson(clientWs, {
                type: 'input_transcript',
                text: content.inputTranscription.text,
              });
            }

            if (content.outputTranscription?.text) {
              sendWsJson(clientWs, {
                type: 'output_transcript',
                text: content.outputTranscription.text,
              });
            }

            for (const part of content.modelTurn?.parts ?? []) {
              if (part.inlineData?.data) {
                sendWsJson(clientWs, {
                  type: 'audio',
                  data: part.inlineData.data,
                });
              }
            }

            if (content.interrupted) {
              sendWsJson(clientWs, { type: 'interrupted' });
            }

            if (content.turnComplete) {
              sendWsJson(clientWs, { type: 'turn_complete' });
            }
          },
          onerror: (event: unknown) => {
            const msg =
              event && typeof event === 'object' && 'message' in event
                ? String((event as { message: unknown }).message)
                : 'Live voice session encountered a connection error.';
            sendWsJson(clientWs, { type: 'error', message: msg });
          },
          onclose: () => {
            if (!closed) {
              sendWsJson(clientWs, { type: 'status', state: 'ended' });
              cleanup();
              if (clientWs.readyState === WebSocket.OPEN) {
                clientWs.close(1000, 'Live session closed');
              }
            }
          },
        },
      });

      if (closed) {
        session.close();
        return;
      }

      liveSession = session;

      // Prompt the AI coach to greet the trainee out loud immediately once the call connects
      session.sendClientContent({
        turns: [
          {
            role: 'user',
            parts: [{ text: briefing.openingTrigger }],
          },
        ],
        turnComplete: true,
      });
    } catch (err) {
      sendWsJson(clientWs, {
        type: 'error',
        message: `Unable to start live voice call: ${formatBridgeError(err)}`,
      });
      cleanup();
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.close(1011, 'Gemini Live connection failed');
      }
      return;
    }

    clientWs.on('message', (raw) => {
      if (!liveSession || closed) return;
      try {
        const msg = JSON.parse(raw.toString()) as {
          type?: string;
          data?: string;
          text?: string;
        };
        if (msg.type === 'audio' && typeof msg.data === 'string' && msg.data.length > 0) {
          liveSession.sendRealtimeInput({
            audio: { data: msg.data, mimeType: 'audio/pcm;rate=16000' },
          });
        } else if (msg.type === 'text' && typeof msg.text === 'string' && msg.text.trim()) {
          liveSession.sendClientContent({
            turns: [
              {
                role: 'user',
                parts: [{ text: msg.text.trim().slice(0, 1000) }],
              },
            ],
            turnComplete: true,
          });
        } else if (msg.type === 'end') {
          cleanup();
          if (clientWs.readyState === WebSocket.OPEN) {
            clientWs.close(1000, 'Call ended by user');
          }
        }
      } catch {
        // Ignore malformed client frames
      }
    });

    clientWs.on('close', () => cleanup());
    clientWs.on('error', () => cleanup());
  });
}

export interface CallSummaryTranscriptEntry {
  speaker: 'agent' | 'trainee';
  text: string;
}

export interface PostCallOptimizationSummary {
  headline: string;
  keyTakeaways: string[];
  actionPlan: Array<{
    title: string;
    protocol: string;
    timeframe: string;
  }>;
  followUpFocus: string;
}

const CALL_SUMMARY_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    headline: { type: Type.STRING },
    keyTakeaways: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
    },
    actionPlan: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          title: { type: Type.STRING },
          protocol: { type: Type.STRING },
          timeframe: { type: Type.STRING },
        },
        required: ['title', 'protocol', 'timeframe'],
      },
    },
    followUpFocus: { type: Type.STRING },
  },
  required: ['headline', 'keyTakeaways', 'actionPlan', 'followUpFocus'],
};

export async function generatePostCallSummary(params: {
  briefing: TraineeCallBriefing;
  transcript: CallSummaryTranscriptEntry[];
}): Promise<PostCallOptimizationSummary> {
  const ai = getSummaryAiClient();
  if (!ai) {
    throw new Error('GEMINI_API_KEY is not configured on the server.');
  }

  const transcriptText =
    params.transcript.length > 0
      ? params.transcript
          .slice(-40)
          .map((t) => `${t.speaker === 'agent' ? 'AI Coach' : params.briefing.traineeName}: ${t.text}`)
          .join('\n')
      : 'Call connected briefly; summarize the priority performance optimization methods for this trainee.';

  const prompt = `Summarize this MILITARY-FIT AI coaching phone call with ${params.briefing.traineeName} (${params.briefing.rank}, ${params.briefing.platoon} Platoon).

Trainee Baseline:
- Predicted Readiness: ${params.briefing.readinessScore.toFixed(1)}/100 (${params.briefing.readinessTier})
- Injury Risk: ${params.briefing.injuryRiskPct.toFixed(1)}%
- Latest Metrics: Run ${params.briefing.metricsSummary.run2Mile}, Push-ups ${params.briefing.metricsSummary.pushups}, Pull-ups ${params.briefing.metricsSummary.pullups}, Plank ${params.briefing.metricsSummary.plank}, Attendance ${params.briefing.metricsSummary.attendancePct}

Call Transcript:
${transcriptText}

Produce a concise, actionable post-call optimization brief with:
- headline (1 crisp sentence)
- keyTakeaways (3 concise bullet points)
- actionPlan (3 concrete training/recovery optimization methods with title, specific protocol, and timeframe)
- followUpFocus (1 sentence for the next check-in call).`;

  const attempts: Array<{
    model: string;
    useThinking: boolean;
    timeoutMs: number;
    delayBeforeMs?: number;
  }> = [
    { model: 'gemini-4-hydrogen', useThinking: true, timeoutMs: 8000 },
    { model: 'gemini-3.5-flash-lite', useThinking: false, timeoutMs: 10000 },
    { model: 'gemini-4-helium', useThinking: false, timeoutMs: 12000, delayBeforeMs: 600 },
    { model: 'gemini-3.5-flash-lite', useThinking: false, timeoutMs: 12000, delayBeforeMs: 900 },
  ];

  let lastErr: unknown = null;
  for (const attempt of attempts) {
    if (attempt.delayBeforeMs) {
      await new Promise((resolve) => setTimeout(resolve, attempt.delayBeforeMs));
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), attempt.timeoutMs);
    try {
      const response = await ai.models.generateContent({
        model: attempt.model,
        contents: prompt,
        config: {
          abortSignal: controller.signal,
          ...(attempt.useThinking ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } } : {}),
          responseMimeType: 'application/json',
          responseSchema: CALL_SUMMARY_SCHEMA,
        },
      });
      const text = (response.text ?? '').trim();
      if (text) {
        const parsed = JSON.parse(text) as Partial<PostCallOptimizationSummary>;
        return {
          headline: parsed.headline || `Performance optimization brief for ${params.briefing.traineeName}`,
          keyTakeaways: Array.isArray(parsed.keyTakeaways) ? parsed.keyTakeaways.slice(0, 5) : [],
          actionPlan: Array.isArray(parsed.actionPlan) ? parsed.actionPlan.slice(0, 5) : [],
          followUpFocus: parsed.followUpFocus || 'Re-evaluate progress after the next assessment cycle.',
        };
      }
    } catch (err) {
      lastErr = err;
    } finally {
      clearTimeout(timer);
    }
  }

  throw new Error(`Unable to generate post-call summary: ${formatBridgeError(lastErr)}`);
}
