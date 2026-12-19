import type {
  AuthUser,
  ClusteringResult,
  ExerciseSession,
  ExerciseType,
  FeatureImportance,
  FitnessAssessment,
  OverviewAnalytics,
  PlatoonName,
  RandomForestPrediction,
  Trainee,
  TraineeEnriched,
  TrainingRecommendation,
} from '../types/domain';
import type { AgentPlanResponse } from '../agent/agentActions';
import type { NavSection } from '../components/Sidebar';
import type { OptimizationMethod } from '../utils/traineeCallBriefing';

let inMemoryToken: string | null = null;

export function setAuthToken(token: string | null): void {
  inMemoryToken = token;
}

export function getAuthToken(): string | null {
  return inMemoryToken;
}

async function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function request<T>(url: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers);
  if (!headers.has('Content-Type') && options.body) {
    headers.set('Content-Type', 'application/json');
  }
  if (inMemoryToken) {
    headers.set('Authorization', `Bearer ${inMemoryToken}`);
  }

  const method = (options.method ?? 'GET').toUpperCase();
  const maxAttempts = method === 'GET' ? 3 : 1;
  let res: Response | null = null;
  let lastNetworkError: unknown = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      res = await fetch(url, { ...options, headers });
      lastNetworkError = null;
      break;
    } catch (err) {
      lastNetworkError = err;
      if (attempt < maxAttempts) {
        await delay(attempt * 350);
      }
    }
  }

  if (!res) {
    throw new Error(
      lastNetworkError instanceof Error
        ? `Unable to connect to the server (${lastNetworkError.message}). Please retry.`
        : 'Unable to connect to the server. Please retry.'
    );
  }

  const rawText = await res.text().catch(() => '');
  let data: unknown = null;
  if (rawText) {
    try {
      data = JSON.parse(rawText);
    } catch {
      data = null;
    }
  }

  if (!res.ok) {
    const errorObj =
      typeof data === 'object' && data !== null ? (data as { error?: unknown }) : null;
    const message =
      typeof errorObj?.error === 'string'
        ? errorObj.error
        : `Request failed with status ${res.status}`;
    throw new Error(message);
  }

  if (res.status !== 204 && data === null) {
    throw new Error(
      'Server returned an unexpected non-JSON response. Please refresh the page and try again.'
    );
  }

  return data as T;
}

export interface HydratedAssessment extends FitnessAssessment {
  traineeName: string;
  platoon: PlatoonName;
  serviceId: string;
}

export interface HydratedExerciseSession extends ExerciseSession {
  traineeName: string;
  platoon: PlatoonName;
}

export interface MlInsightsResponse {
  randomForest: {
    metrics: { treeCount: number; oobR2: number; rmse: number };
    featureImportances: FeatureImportance[];
  };
  clustering: ClusteringResult;
}

export const api = {
  getAuthStatus: () =>
    request<{ needsSetup: boolean; hasEnvPasscode: boolean; enrolledFaceCount: number }>(
      '/api/auth/status'
    ),

  setupCommander: (payload: { name: string; email: string; rank: string; password: string }) =>
    request<{ token: string; user: AuthUser }>('/api/auth/setup', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  register: (payload: {
    name: string;
    email: string;
    rank: string;
    role: 'instructor' | 'trainee';
    platoon?: PlatoonName;
    password: string;
  }) =>
    request<{ token: string; user: AuthUser }>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  login: (payload: { email: string; password: string }) =>
    request<{ token: string; user: AuthUser }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  enrollFace: (descriptor: number[]) =>
    request<{ user: AuthUser }>('/api/auth/face/enroll', {
      method: 'POST',
      body: JSON.stringify({ descriptor }),
    }),

  removeFace: () =>
    request<{ user: AuthUser }>('/api/auth/face', {
      method: 'DELETE',
    }),

  faceLogin: (payload: { email?: string; descriptor: number[] }) =>
    request<{ token: string; user: AuthUser; matchConfidencePct: number }>('/api/auth/face/login', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getOverview: () => request<OverviewAnalytics>('/api/overview'),

  getTrainees: (params?: { platoon?: string; q?: string; tier?: string }) => {
    const qs = new URLSearchParams();
    if (params?.platoon && params.platoon !== 'All') qs.set('platoon', params.platoon);
    if (params?.tier && params.tier !== 'All') qs.set('tier', params.tier);
    if (params?.q?.trim()) qs.set('q', params.q.trim());
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<{ trainees: TraineeEnriched[] }>(`/api/trainees${suffix}`);
  },

  getTraineeDetail: (id: string) =>
    request<{
      trainee: TraineeEnriched;
      assessments: FitnessAssessment[];
      sessions: ExerciseSession[];
      recommendations: TrainingRecommendation[];
    }>(`/api/trainees/${encodeURIComponent(id)}`),

  createTrainee: (payload: Omit<Trainee, 'id' | 'bmi' | 'joinedDate'>) =>
    request<{ trainee: Trainee }>('/api/trainees', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateTrainee: (id: string, payload: Partial<Trainee>) =>
    request<{ trainee: Trainee }>(`/api/trainees/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  deleteTrainee: (id: string) =>
    request<{ deleted: boolean; id: string }>(`/api/trainees/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  getAssessments: (traineeId?: string) => {
    const suffix = traineeId ? `?traineeId=${encodeURIComponent(traineeId)}` : '';
    return request<{ assessments: HydratedAssessment[] }>(`/api/assessments${suffix}`);
  },

  createAssessment: (payload: {
    traineeId: string;
    assessedAt: string;
    pushups: number;
    situps: number;
    pullups: number;
    plankSec: number;
    run2MileSec: number;
    evaluator: string;
    notes: string;
  }) =>
    request<{ assessment: FitnessAssessment }>('/api/assessments', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getMlInsights: (k?: number) => {
    const suffix = k ? `?k=${k}` : '';
    return request<MlInsightsResponse>(`/api/ml/insights${suffix}`);
  },

  predictReadiness: (payload: {
    pushups: number;
    situps: number;
    pullups: number;
    plankSec: number;
    run2MileSec: number;
    bmi: number;
    restingHr: number;
    attendancePct: number;
    age: number;
  }) =>
    request<{ prediction: RandomForestPrediction }>('/api/ml/predict', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  retrainClusters: (k: number) =>
    request<{ clustering: ClusteringResult }>('/api/ml/cluster/retrain', {
      method: 'POST',
      body: JSON.stringify({ k }),
    }),

  getExerciseSessions: (traineeId?: string) => {
    const suffix = traineeId ? `?traineeId=${encodeURIComponent(traineeId)}` : '';
    return request<{ sessions: HydratedExerciseSession[] }>(`/api/exercises/sessions${suffix}`);
  },

  saveExerciseSession: (payload: {
    traineeId: string;
    exercise: ExerciseType;
    reps: number;
    durationSec: number;
    avgFormScore: number;
    cues: string[];
    mode: 'camera' | 'simulation';
  }) =>
    request<{ session: ExerciseSession }>('/api/exercises/sessions', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getRecommendations: () =>
    request<{ recommendations: TrainingRecommendation[] }>('/api/recommendations'),

  toggleRecommendation: (id: string, completed: boolean) =>
    request<{ id: string; completed: boolean }>(`/api/recommendations/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ completed }),
    }),

  planAgentCommand: (payload: { prompt: string; currentSection: NavSection }) =>
    request<AgentPlanResponse>('/api/agent/plan', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  transcribeAgentVoice: (payload: { audioBase64: string; mimeType: string }) =>
    request<{ transcript: string }>('/api/agent/voice/transcribe', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  speakAgentReply: (payload: {
    text: string;
    voiceName?: 'Charon' | 'Kore' | 'Zephyr' | 'Fenrir' | 'Puck';
  }) =>
    request<{ audioBase64: string; mimeType: 'audio/wav'; voiceName: string }>(
      '/api/agent/voice/speak',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  getReportChannels: () =>
    request<{ whatsappCloudConfigured: boolean }>('/api/reports/channels'),

  sendWhatsAppCloudReport: (payload: { to: string; message: string }) =>
    request<{ sent: boolean; messageId: string }>('/api/reports/whatsapp', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getTraineeCallBriefing: (traineeId: string, focusTopic?: string) => {
    const suffix = focusTopic?.trim() ? `?focus=${encodeURIComponent(focusTopic.trim())}` : '';
    return request<{
      briefing: {
        traineeId: string;
        traineeName: string;
        serviceId: string;
        rank: string;
        platoon: string;
        specialty: string;
        readinessScore: number;
        readinessTier: string;
        injuryRiskPct: number;
        clusterName: string;
        trendDelta: number;
        phoneNumber?: string;
        email?: string;
        metricsSummary: {
          pushups: string;
          situps: string;
          pullups: string;
          plank: string;
          run2Mile: string;
          vo2Max: string;
          bmi: string;
          restingHr: string;
          attendancePct: string;
        };
        optimizationMethods: OptimizationMethod[];
      };
      twilioConfigured: boolean;
      twilioStatus?: {
        hasAccountSid: boolean;
        hasPhoneNumber: boolean;
        hasAuthToken: boolean;
        hasApiKeySid: boolean;
        hasApiKeySecret: boolean;
        hasValidAccountSidPrefix: boolean;
        error: string | null;
      };
    }>(`/api/agent/call/briefing/${encodeURIComponent(traineeId)}${suffix}`);
  },

  generateCallSummary: (payload: {
    traineeId: string;
    focusTopic?: string;
    transcript: Array<{ speaker: 'agent' | 'trainee'; text: string }>;
  }) =>
    request<{
      summary: {
        headline: string;
        keyTakeaways: string[];
        actionPlan: Array<{ title: string; protocol: string; timeframe: string }>;
        followUpFocus: string;
      };
    }>('/api/agent/call/summary', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  placeTraineePhoneCall: (payload: {
    traineeId: string;
    to: string;
    voiceName?: 'Charon' | 'Fenrir' | 'Zephyr' | 'Kore' | 'Puck';
    focusTopic?: string;
    saveNumberToProfile?: boolean;
  }) =>
    request<{
      placed: boolean;
      callSid: string;
      session: {
        sessionId: string;
        traineeId: string;
        traineeName: string;
        toNumber: string;
        voiceName: 'Charon' | 'Fenrir' | 'Zephyr' | 'Kore' | 'Puck';
        focusTopic?: string;
        status:
          | 'initiating'
          | 'ringing'
          | 'in-progress'
          | 'completed'
          | 'failed'
          | 'no-answer'
          | 'busy'
          | 'canceled';
        callSid?: string;
        errorMessage?: string;
        durationSec: number;
        transcript: Array<{
          id: string;
          speaker: 'agent' | 'trainee';
          text: string;
          timestamp: string;
        }>;
      };
    }>('/api/agent/call/phone', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getMobileCallSession: (sessionId: string) =>
    request<{
      session: {
        sessionId: string;
        traineeId: string;
        traineeName: string;
        toNumber: string;
        voiceName: 'Charon' | 'Fenrir' | 'Zephyr' | 'Kore' | 'Puck';
        focusTopic?: string;
        status:
          | 'initiating'
          | 'ringing'
          | 'in-progress'
          | 'completed'
          | 'failed'
          | 'no-answer'
          | 'busy'
          | 'canceled';
        callSid?: string;
        errorMessage?: string;
        durationSec: number;
        transcript: Array<{
          id: string;
          speaker: 'agent' | 'trainee';
          text: string;
          timestamp: string;
        }>;
      };
    }>(`/api/agent/call/mobile/${encodeURIComponent(sessionId)}`),

  hangupMobileCallSession: (sessionId: string) =>
    request<{
      ended: boolean;
      session: {
        sessionId: string;
        status: string;
        durationSec: number;
        transcript: Array<{
          id: string;
          speaker: 'agent' | 'trainee';
          text: string;
          timestamp: string;
        }>;
      };
    }>(`/api/agent/call/mobile/${encodeURIComponent(sessionId)}/hangup`, {
      method: 'POST',
    }),
};
