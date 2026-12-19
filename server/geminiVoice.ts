import { GoogleGenAI } from '@google/genai';
import {
  normalizeVoiceTranscript,
  sanitizeTextForSpeech,
  type AgentVoiceName,
} from '../src/utils/agentVoiceCommands.ts';

const ALLOWED_AUDIO_MIME_TYPES = new Set([
  'audio/webm',
  'audio/mp4',
  'audio/mpeg',
  'audio/mp3',
  'audio/ogg',
  'audio/wav',
  'audio/aac',
  'audio/flac',
]);

const VALID_VOICE_NAMES = new Set<AgentVoiceName>([
  'Charon',
  'Kore',
  'Zephyr',
  'Fenrir',
  'Puck',
]);

let cachedKey = '';
let sharedAi: GoogleGenAI | null = null;
let sharedTtsAi: GoogleGenAI | null = null;

function getGeminiClients(): { ai: GoogleGenAI; ttsAi: GoogleGenAI } {
  const apiKey = (process.env.GEMINI_API_KEY ?? '').trim();
  if (!apiKey) {
    throw new Error(
      'GEMINI_API_KEY is not configured on the server. Add it in Settings > Secrets to enable Gemini voice commands and speech.'
    );
  }
  if (!sharedAi || !sharedTtsAi || cachedKey !== apiKey) {
    cachedKey = apiKey;
    sharedAi = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
    // speechMetadata and speechConfig require v1beta on @google/genai >= 3.0.0
    sharedTtsAi = new GoogleGenAI({
      apiKey,
      apiVersion: 'v1beta',
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return { ai: sharedAi, ttsAi: sharedTtsAi };
}

export function normalizeAudioMimeType(rawMime: string): string {
  const base = rawMime.split(';')[0].trim().toLowerCase();
  if (base === 'audio/x-m4a' || base === 'audio/m4a') return 'audio/mp4';
  if (base === 'audio/x-wav') return 'audio/wav';
  if (ALLOWED_AUDIO_MIME_TYPES.has(base)) return base;
  return 'audio/webm';
}

export function resolveAgentVoiceName(voice?: string): AgentVoiceName {
  if (voice && VALID_VOICE_NAMES.has(voice as AgentVoiceName)) {
    return voice as AgentVoiceName;
  }
  return 'Kore';
}

export async function transcribeAgentVoiceCommand(params: {
  audioBase64: string;
  mimeType: string;
}): Promise<{ transcript: string }> {
  const { ai } = getGeminiClients();
  const cleanMime = normalizeAudioMimeType(params.mimeType);

  const response = await ai.models.generateContent({
    model: 'gemini-3.5-transcribe',
    contents: {
      parts: [
        {
          inlineData: {
            mimeType: cleanMime,
            data: params.audioBase64,
          },
        },
        {
          text: 'Transcribe this spoken user voice command accurately into plain text. Return only the spoken command without quotation marks or commentary.',
        },
      ],
    },
  });

  const transcript = normalizeVoiceTranscript(response.text ?? '');
  return { transcript };
}

export async function synthesizeAgentReplySpeech(params: {
  text: string;
  voiceName?: string;
}): Promise<{ audioBase64: string; mimeType: 'audio/wav'; voiceName: AgentVoiceName }> {
  const { ttsAi } = getGeminiClients();
  const spokenText = sanitizeTextForSpeech(params.text, 380);
  if (!spokenText) {
    throw new Error('No speakable text provided.');
  }

  const voiceName = resolveAgentVoiceName(params.voiceName);
  const response = await ttsAi.models.generateContent({
    model: 'gemini-3.8-flash-lite-tts',
    contents: [
      {
        role: 'user',
        parts: [
          {
            text: spokenText,
            speechMetadata: {
              style: 'Clear, crisp, natural tactical AI command assistant',
            },
          },
        ],
      },
    ],
    config: {
      responseModalities: ['AUDIO'],
      speechConfig: {
        voiceConfig: {
          prebuiltVoiceConfig: { voiceName },
        },
      },
    },
  });

  const audioBase64 =
    response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data ?? '';

  if (!audioBase64) {
    throw new Error('Gemini speech synthesis returned empty audio.');
  }

  return {
    audioBase64,
    mimeType: 'audio/wav',
    voiceName,
  };
}
