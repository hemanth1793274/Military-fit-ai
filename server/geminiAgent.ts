import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import { sanitizeRawPlan, type AgentPlanResponse } from '../src/agent/agentActions.ts';

export interface AgentPlanContext {
  prompt: string;
  currentSection: string;
  isAuthenticated: boolean;
  userRole: string | null;
  overviewSummary: string;
  traineesSummary: string;
}

const SYSTEM_INSTRUCTION = `You are the Autonomous Command Agent embedded inside MILITARY-FIT AI, a military training and physical readiness platform.
Your job is to translate the user's natural-language goal into a concise reply AND an ordered list of UI/API control steps that autonomously navigate and operate the entire web app without manual clicking.

Supported step objects (each step MUST have a valid "type" matching one of these exact schemas):
1. {"type":"navigate","section":"overview"|"trainees"|"assessments"|"ml"|"pose"|"reports"}
2. {"type":"filter_trainees","platoon":"All"|"Alpha"|"Bravo"|"Charlie","tier":"All"|"Combat Ready"|"Borderline"|"At Risk","search":"string"}
3. {"type":"inspect_trainee","traineeName":"optional name","selector":"highest_risk"|"lowest_readiness"|"highest_readiness"}
4. {"type":"open_add_trainee"}
5. {"type":"create_trainee","serviceId":"MF-401","fullName":"...","rank":"E-3","platoon":"Alpha"|"Bravo"|"Charlie","specialty":"Infantry","age":24,"heightCm":178,"weightKg":76,"restingHr":58,"attendancePct":92,"notes":""}
6. {"type":"prefill_assessment","traineeName":"...","pushups":60,"situps":70,"pullups":12,"plankSec":180,"runMinutes":14,"runSeconds":0,"notes":"...","submit":false}
7. {"type":"filter_assessments","traineeName":"name or All"}
8. {"type":"run_ml_prediction","preset":"elite"|"at_risk" OR numeric metrics pushups,situps,pullups,plankSec,run2MileSec,bmi,restingHr,attendancePct,age}
9. {"type":"set_kmeans_clusters","k":2..6}
10. {"type":"control_pose_studio","exercise":"pushups"|"squats"|"plank"|"pullups","action":"start_simulation"|"start_camera"|"stop"|"reset"|"switch_camera"|"enter_fullscreen"|"exit_fullscreen","facingMode":"user"|"environment","traineeName":"optional"}
11. {"type":"filter_reports","category":"All"|"Injury Prevention"|"Endurance"|"Strength"|"Core & Mobility","priority":"All"|"High"|"Medium"|"Routine"}
12. {"type":"export_report","format":"csv"|"json"}
13. {"type":"open_auth","tab":"login"|"face"|"register"|"setup"}
14. {"type":"open_face_enroll"}
15. {"type":"call_trainee","traineeName":"optional name","selector":"highest_risk"|"lowest_readiness"|"highest_readiness","mode":"mobile","phoneNumber":"optional E.164 mobile number","focusTopic":"optional coaching focus","voiceName":"Charon"|"Zephyr"|"Fenrir"|"Kore"|"Puck"}
16. {"type":"wait","ms":500..2000}

Rules:
- Keep "reply" to 1-2 crisp, natural spoken sentences (no markdown bullets, asterisks, or raw code) explaining what you are doing or answering data questions directly using the provided roster/overview context, since the Agent reads replies aloud to the user during voice commands.
- When the user asks to call, phone, dial mobile, speak with, or voice-coach a trainee about their performance or how to optimize/improve it, emit {"type":"inspect_trainee", ...} followed by {"type":"call_trainee", "mode":"mobile", ...} with a concise "focusTopic" describing what to discuss and optimize, and include "phoneNumber" if given.
- For multi-step tours or comparisons, insert short {"type":"wait","ms":900} steps so the user can watch each screen update.
- Only include optional fields that actually apply to a step (do not include empty strings or invalid enum values).
- If the user asks a pure analytical question (e.g., "Who is at highest risk?"), answer directly in "reply" AND also navigate/inspect the relevant screen so the user immediately sees the proof.
- If the user asks for an authenticated mutation (like creating a trainee or saving an assessment) while isAuthenticated is false, include {"type":"open_auth","tab":"login"} or mention sign-in is required.`;

function isTransientUnavailable(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return (
    msg.includes('503') ||
    msg.includes('UNAVAILABLE') ||
    msg.includes('high demand') ||
    msg.includes('overloaded')
  );
}

function formatGeminiError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (raw.includes('GEMINI_API_KEY')) return raw;

  try {
    const jsonStart = raw.indexOf('{');
    if (jsonStart !== -1) {
      const parsed = JSON.parse(raw.slice(jsonStart)) as {
        error?: { message?: string; status?: string; code?: number };
      };
      if (parsed?.error?.message) {
        const code = parsed.error.code ? ` (${parsed.error.code})` : '';
        return `AI planner temporarily unavailable${code}: ${parsed.error.message}`;
      }
    }
  } catch {
    // Fall back to raw message cleanup below
  }

  return raw.length > 220 ? `${raw.slice(0, 217)}...` : raw;
}

const PLAN_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    reply: {
      type: Type.STRING,
      description: 'Concise 1-2 sentence confirmation or answer to the user.',
    },
    steps: {
      type: Type.ARRAY,
      description: 'Ordered sequence of autonomous app control steps to execute.',
      items: {
        type: Type.OBJECT,
        properties: {
          type: { type: Type.STRING },
          section: { type: Type.STRING },
          platoon: { type: Type.STRING },
          tier: { type: Type.STRING },
          search: { type: Type.STRING },
          traineeId: { type: Type.STRING },
          traineeName: { type: Type.STRING },
          selector: { type: Type.STRING },
          serviceId: { type: Type.STRING },
          fullName: { type: Type.STRING },
          rank: { type: Type.STRING },
          specialty: { type: Type.STRING },
          age: { type: Type.INTEGER },
          heightCm: { type: Type.NUMBER },
          weightKg: { type: Type.NUMBER },
          restingHr: { type: Type.INTEGER },
          attendancePct: { type: Type.NUMBER },
          notes: { type: Type.STRING },
          pushups: { type: Type.NUMBER },
          situps: { type: Type.NUMBER },
          pullups: { type: Type.NUMBER },
          plankSec: { type: Type.NUMBER },
          runMinutes: { type: Type.INTEGER },
          runSeconds: { type: Type.INTEGER },
          run2MileSec: { type: Type.NUMBER },
          bmi: { type: Type.NUMBER },
          submit: { type: Type.BOOLEAN },
          preset: { type: Type.STRING },
          k: { type: Type.INTEGER },
          exercise: { type: Type.STRING },
          action: { type: Type.STRING },
          facingMode: { type: Type.STRING },
          category: { type: Type.STRING },
          priority: { type: Type.STRING },
          format: { type: Type.STRING },
          tab: { type: Type.STRING },
          focusTopic: { type: Type.STRING },
          voiceName: { type: Type.STRING },
          mode: { type: Type.STRING },
          phoneNumber: { type: Type.STRING },
          ms: { type: Type.INTEGER },
        },
        required: ['type'],
      },
    },
  },
  required: ['reply', 'steps'],
};

export async function generateAutonomousAgentPlan(
  ctx: AgentPlanContext
): Promise<AgentPlanResponse> {
  const apiKey = (process.env.GEMINI_API_KEY ?? '').trim();
  if (!apiKey) {
    throw new Error(
      'GEMINI_API_KEY is not configured on the server. Add it in Settings > Secrets to enable AI natural-language autopilot.'
    );
  }

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });

  const userContent = [
    `Current section: ${ctx.currentSection}`,
    `Signed in: ${ctx.isAuthenticated ? `yes (${ctx.userRole ?? 'user'})` : 'no (read-only mode)'}`,
    `Unit overview: ${ctx.overviewSummary}`,
    `Roster snapshot: ${ctx.traineesSummary}`,
    `User command: ${ctx.prompt}`,
  ].join('\n');

  const attempts: Array<{
    model: string;
    useThinkingLevel: boolean;
    timeoutMs: number;
    delayBeforeMs?: number;
  }> = [
    { model: 'gemini-4-hydrogen', useThinkingLevel: true, timeoutMs: 8000 },
    { model: 'gemini-3.5-flash-lite', useThinkingLevel: false, timeoutMs: 12000 },
    {
      model: 'gemini-3.5-flash-lite',
      useThinkingLevel: false,
      timeoutMs: 15000,
      delayBeforeMs: 900,
    },
  ];

  let responseText = '';
  let lastError: unknown = null;

  for (const attempt of attempts) {
    if (attempt.delayBeforeMs) {
      await new Promise((resolve) => setTimeout(resolve, attempt.delayBeforeMs));
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), attempt.timeoutMs);
    try {
      const response = await ai.models.generateContent({
        model: attempt.model,
        contents: userContent,
        config: {
          abortSignal: controller.signal,
          systemInstruction: SYSTEM_INSTRUCTION,
          ...(attempt.useThinkingLevel
            ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
            : {}),
          responseMimeType: 'application/json',
          responseSchema: PLAN_RESPONSE_SCHEMA,
        },
      });
      responseText = (response.text ?? '').trim();
      if (responseText) {
        lastError = null;
        break;
      }
      lastError = new Error('AI agent returned an empty plan. Please try rephrasing your command.');
    } catch (err) {
      lastError = err;
      const aborted = controller.signal.aborted;
      if (!aborted && !isTransientUnavailable(err)) {
        break;
      }
    } finally {
      clearTimeout(timer);
    }
  }

  if (lastError) {
    throw new Error(formatGeminiError(lastError));
  }

  if (!responseText) {
    throw new Error('AI agent returned an empty plan. Please try rephrasing your command.');
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(responseText);
  } catch {
    throw new Error('AI agent returned malformed structured output. Please try again.');
  }

  return sanitizeRawPlan(parsedJson);
}
