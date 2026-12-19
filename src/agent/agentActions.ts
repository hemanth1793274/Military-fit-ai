import { z } from 'zod';
import type { ExerciseType, PlatoonName, TraineeEnriched } from '../types/domain.ts';
import type { NavSection } from '../components/Sidebar.tsx';

export const AgentActionStepSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('navigate'),
    section: z.enum(['overview', 'trainees', 'assessments', 'ml', 'pose', 'reports']),
  }),
  z.object({
    type: z.literal('filter_trainees'),
    platoon: z.enum(['All', 'Alpha', 'Bravo', 'Charlie']).optional(),
    tier: z.enum(['All', 'Combat Ready', 'Borderline', 'At Risk']).optional(),
    search: z.string().max(80).optional(),
  }),
  z.object({
    type: z.literal('inspect_trainee'),
    traineeId: z.string().max(60).optional(),
    traineeName: z.string().max(100).optional(),
    selector: z.enum(['highest_risk', 'lowest_readiness', 'highest_readiness']).optional(),
  }),
  z.object({
    type: z.literal('open_add_trainee'),
  }),
  z.object({
    type: z.literal('create_trainee'),
    serviceId: z.string().trim().min(3).max(24),
    fullName: z.string().trim().min(2).max(100),
    rank: z.string().trim().min(2).max(20).default('E-3'),
    platoon: z.enum(['Alpha', 'Bravo', 'Charlie']).default('Alpha'),
    specialty: z.string().trim().min(2).max(80).default('Infantry'),
    age: z.number().int().min(18).max(55).default(24),
    heightCm: z.number().min(140).max(220).default(178),
    weightKg: z.number().min(42).max(160).default(76),
    restingHr: z.number().int().min(40).max(110).default(58),
    attendancePct: z.number().min(0).max(100).default(92),
    notes: z.string().max(400).default(''),
  }),
  z.object({
    type: z.literal('prefill_assessment'),
    traineeName: z.string().max(100).optional(),
    pushups: z.number().int().min(0).max(150).optional(),
    situps: z.number().int().min(0).max(150).optional(),
    pullups: z.number().int().min(0).max(50).optional(),
    plankSec: z.number().int().min(10).max(600).optional(),
    runMinutes: z.number().int().min(9).max(28).optional(),
    runSeconds: z.number().int().min(0).max(59).optional(),
    notes: z.string().max(300).optional(),
    submit: z.boolean().optional(),
  }),
  z.object({
    type: z.literal('filter_assessments'),
    traineeName: z.string().max(100).optional(),
  }),
  z.object({
    type: z.literal('run_ml_prediction'),
    preset: z.enum(['elite', 'at_risk']).optional(),
    pushups: z.number().min(0).max(150).optional(),
    situps: z.number().min(0).max(150).optional(),
    pullups: z.number().min(0).max(50).optional(),
    plankSec: z.number().min(10).max(600).optional(),
    run2MileSec: z.number().min(540).max(1800).optional(),
    bmi: z.number().min(15).max(42).optional(),
    restingHr: z.number().min(38).max(115).optional(),
    attendancePct: z.number().min(0).max(100).optional(),
    age: z.number().min(18).max(55).optional(),
  }),
  z.object({
    type: z.literal('set_kmeans_clusters'),
    k: z.number().int().min(2).max(6),
  }),
  z.object({
    type: z.literal('control_pose_studio'),
    exercise: z.enum(['pushups', 'squats', 'plank', 'pullups']).optional(),
    action: z
      .enum([
        'start_simulation',
        'start_camera',
        'stop',
        'reset',
        'switch_camera',
        'enter_fullscreen',
        'exit_fullscreen',
      ])
      .optional(),
    facingMode: z.enum(['user', 'environment']).optional(),
    traineeName: z.string().max(100).optional(),
  }),
  z.object({
    type: z.literal('filter_reports'),
    category: z
      .enum(['All', 'Injury Prevention', 'Endurance', 'Strength', 'Core & Mobility'])
      .optional(),
    priority: z.enum(['All', 'High', 'Medium', 'Routine']).optional(),
  }),
  z.object({
    type: z.literal('export_report'),
    format: z.enum(['csv', 'json']),
  }),
  z.object({
    type: z.literal('open_auth'),
    tab: z.enum(['login', 'face', 'register', 'setup']).optional(),
  }),
  z.object({
    type: z.literal('open_face_enroll'),
  }),
  z.object({
    type: z.literal('call_trainee'),
    traineeId: z.string().max(60).optional(),
    traineeName: z.string().max(100).optional(),
    selector: z.enum(['highest_risk', 'lowest_readiness', 'highest_readiness']).optional(),
    mode: z.literal('mobile').optional(),
    phoneNumber: z.string().max(24).optional(),
    focusTopic: z.string().max(240).optional(),
    voiceName: z.enum(['Charon', 'Fenrir', 'Zephyr', 'Kore', 'Puck']).optional(),
  }),
  z.object({
    type: z.literal('wait'),
    ms: z.number().int().min(200).max(3000),
  }),
]);

export type AgentActionStep = z.infer<typeof AgentActionStepSchema>;

export const AgentPlanResponseSchema = z.object({
  reply: z.string().min(1).max(800),
  steps: z.array(AgentActionStepSchema).max(12),
});

export type AgentPlanResponse = z.infer<typeof AgentPlanResponseSchema>;

export interface AutonomousMission {
  id: string;
  label: string;
  description: string;
  reply: string;
  steps: AgentActionStep[];
}

export const AUTONOMOUS_MISSIONS: AutonomousMission[] = [
  {
    id: 'full-tour',
    label: 'Full App Tour',
    description: 'Walk through Overview, Risk Profile, ML Lab, Pose Sim & Reports',
    reply: 'Running an autonomous end-to-end tour across all command modules.',
    steps: [
      { type: 'navigate', section: 'overview' },
      { type: 'wait', ms: 700 },
      { type: 'filter_trainees', tier: 'At Risk', platoon: 'All', search: '' },
      { type: 'inspect_trainee', selector: 'highest_risk' },
      { type: 'wait', ms: 1000 },
      { type: 'run_ml_prediction', preset: 'at_risk' },
      { type: 'wait', ms: 900 },
      { type: 'control_pose_studio', exercise: 'pushups', action: 'start_simulation' },
      { type: 'wait', ms: 1400 },
      { type: 'control_pose_studio', action: 'stop' },
      { type: 'filter_reports', priority: 'High', category: 'All' },
    ],
  },
  {
    id: 'top-risk',
    label: 'Inspect Top Risk',
    description: 'Filter At-Risk personnel and open highest injury-risk dossier',
    reply: 'Filtering At-Risk trainees and opening the highest injury-risk profile for review.',
    steps: [
      { type: 'filter_trainees', platoon: 'All', tier: 'At Risk', search: '' },
      { type: 'inspect_trainee', selector: 'highest_risk' },
    ],
  },
  {
    id: 'pose-sim',
    label: 'Run Pose Sim',
    description: 'Open Pose Studio, select Squats, and launch live tracking',
    reply: 'Opening Pose Studio and starting autonomous squat form tracking simulation.',
    steps: [
      { type: 'control_pose_studio', exercise: 'squats', action: 'start_simulation' },
    ],
  },
  {
    id: 'ml-compare',
    label: 'ML Stress Test',
    description: 'Compare At-Risk vs Elite Random Forest forecasts and K=5 clusters',
    reply: 'Running Random Forest At-Risk vs Elite stress test and evaluating K=5 cohorts.',
    steps: [
      { type: 'run_ml_prediction', preset: 'at_risk' },
      { type: 'wait', ms: 1000 },
      { type: 'run_ml_prediction', preset: 'elite' },
      { type: 'wait', ms: 700 },
      { type: 'set_kmeans_clusters', k: 5 },
    ],
  },
  {
    id: 'call-top-risk',
    label: 'Call Top Risk',
    description: 'Place a direct AI mobile call to the highest-risk trainee',
    reply: 'Opening a direct AI mobile coaching call for the highest injury-risk trainee to discuss performance and optimization methods.',
    steps: [
      { type: 'inspect_trainee', selector: 'highest_risk' },
      {
        type: 'call_trainee',
        selector: 'highest_risk',
        mode: 'mobile',
        focusTopic: 'Review readiness gaps, reduce injury risk, and agree on a 2-week optimization plan',
      },
    ],
  },
];

export function resolveTraineeTarget(
  trainees: TraineeEnriched[],
  target: {
    traineeId?: string;
    traineeName?: string;
    selector?: 'highest_risk' | 'lowest_readiness' | 'highest_readiness';
  }
): TraineeEnriched | null {
  if (trainees.length === 0) return null;

  if (target.traineeId) {
    const byId = trainees.find((t) => t.id === target.traineeId);
    if (byId) return byId;
  }

  if (target.traineeName && target.traineeName.trim()) {
    const q = target.traineeName.trim().toLowerCase();
    const exact = trainees.find((t) => t.fullName.toLowerCase() === q);
    if (exact) return exact;
    const partial = trainees.find(
      (t) => t.fullName.toLowerCase().includes(q) || t.serviceId.toLowerCase().includes(q)
    );
    if (partial) return partial;
  }

  if (target.selector === 'highest_risk') {
    return [...trainees].sort(
      (a, b) => b.prediction.injuryRiskPct - a.prediction.injuryRiskPct
    )[0];
  }
  if (target.selector === 'lowest_readiness') {
    return [...trainees].sort(
      (a, b) => a.prediction.readinessScore - b.prediction.readinessScore
    )[0];
  }
  if (target.selector === 'highest_readiness') {
    return [...trainees].sort(
      (a, b) => b.prediction.readinessScore - a.prediction.readinessScore
    )[0];
  }

  return null;
}

const SECTION_NAMES: Record<NavSection, string> = {
  overview: 'Command Overview',
  trainees: 'Trainee Roster',
  assessments: 'Fitness Assessments',
  ml: 'ML Analytics Lab',
  pose: 'Pose Studio',
  reports: 'Reports & Plans',
};

const EXERCISE_NAMES: Record<ExerciseType, string> = {
  pushups: 'Push-ups',
  squats: 'Squats',
  plank: 'Plank Hold',
  pullups: 'Pull-ups',
};

export function describeAgentStep(step: AgentActionStep): string {
  switch (step.type) {
    case 'navigate':
      return `Navigate to ${SECTION_NAMES[step.section]}`;
    case 'filter_trainees': {
      const parts: string[] = [];
      if (step.platoon) parts.push(`Platoon: ${step.platoon}`);
      if (step.tier) parts.push(`Tier: ${step.tier}`);
      if (step.search) parts.push(`Search: "${step.search}"`);
      return `Filter trainees (${parts.join(', ') || 'reset'})`;
    }
    case 'inspect_trainee':
      if (step.traineeName) return `Inspect trainee ${step.traineeName}`;
      if (step.selector === 'highest_risk') return 'Inspect highest injury-risk trainee';
      if (step.selector === 'lowest_readiness') return 'Inspect lowest readiness trainee';
      if (step.selector === 'highest_readiness') return 'Inspect top combat-ready trainee';
      return 'Inspect trainee profile';
    case 'open_add_trainee':
      return 'Open Add Trainee modal';
    case 'create_trainee':
      return `Create trainee ${step.fullName} (${step.platoon})`;
    case 'prefill_assessment':
      return `${step.submit ? 'Record' : 'Prepare'} assessment${step.traineeName ? ` for ${step.traineeName}` : ''}`;
    case 'filter_assessments':
      return `Filter assessments (${step.traineeName || 'All'})`;
    case 'run_ml_prediction':
      return step.preset
        ? `Run Random Forest ${step.preset === 'elite' ? 'Elite' : 'At-Risk'} forecast`
        : 'Run custom Random Forest prediction';
    case 'set_kmeans_clusters':
      return `Run K-Means++ clustering with K=${step.k}`;
    case 'control_pose_studio': {
      const bits: string[] = [];
      if (step.exercise) bits.push(EXERCISE_NAMES[step.exercise]);
      if (step.facingMode) bits.push(step.facingMode === 'environment' ? 'Back camera' : 'Front camera');
      if (step.action) bits.push(step.action.replace(/_/g, ' '));
      return `Pose Studio: ${bits.join(' · ') || 'configure'}`;
    }
    case 'filter_reports':
      return `Filter prescriptions (${[step.category, step.priority].filter(Boolean).join(', ') || 'All'})`;
    case 'export_report':
      return `Download ${step.format.toUpperCase()} readiness report`;
    case 'open_auth':
      return `Open ${step.tab === 'face' ? 'Face ID Sign In' : step.tab === 'register' ? 'Registration' : 'Sign In'} modal`;
    case 'open_face_enroll':
      return 'Open Face ID enrollment modal';
    case 'call_trainee': {
      const targetLabel = step.traineeName
        ? step.traineeName
        : step.selector === 'highest_risk'
          ? 'highest injury-risk trainee'
          : step.selector === 'lowest_readiness'
            ? 'lowest readiness trainee'
            : step.selector === 'highest_readiness'
              ? 'top combat-ready trainee'
              : 'selected trainee';
      const channelLabel = step.phoneNumber ? ` on mobile (${step.phoneNumber})` : ' on mobile';
      return step.focusTopic
        ? `Call ${targetLabel}${channelLabel} for live AI performance coaching (${step.focusTopic})`
        : `Call ${targetLabel}${channelLabel} for live AI performance coaching`;
    }
    case 'wait':
      return `Pause ${(step.ms / 1000).toFixed(1)}s for review`;
  }
}

export function sanitizeRawPlan(raw: unknown): AgentPlanResponse {
  const obj = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  const reply =
    typeof obj.reply === 'string' && obj.reply.trim().length > 0
      ? obj.reply.trim().slice(0, 800)
      : 'Executing requested command.';
  const rawSteps = Array.isArray(obj.steps) ? obj.steps : [];
  const validSteps: AgentActionStep[] = [];

  for (const candidate of rawSteps.slice(0, 12)) {
    const parsed = AgentActionStepSchema.safeParse(candidate);
    if (parsed.success) {
      validSteps.push(parsed.data);
    }
  }

  return { reply, steps: validSteps };
}

export interface AgentDispatchCommand<T> {
  id: number;
  payload: T;
}

export type TraineesAgentCommand =
  | { kind: 'filter'; platoon?: 'All' | PlatoonName; tier?: string; search?: string };

export type AssessmentsAgentCommand =
  | {
      kind: 'prefill';
      traineeId?: string;
      pushups?: number;
      situps?: number;
      pullups?: number;
      plankSec?: number;
      runMinutes?: number;
      runSeconds?: number;
      notes?: string;
      submit?: boolean;
    }
  | { kind: 'filter'; traineeId: string };

export type MlAgentCommand =
  | {
      kind: 'predict';
      preset?: 'elite' | 'at_risk';
      metrics?: {
        pushups?: number;
        situps?: number;
        pullups?: number;
        plankSec?: number;
        run2MileSec?: number;
        bmi?: number;
        restingHr?: number;
        attendancePct?: number;
        age?: number;
      };
    }
  | { kind: 'cluster'; k: number };

export type PoseAgentCommand = {
  exercise?: ExerciseType;
  action?:
    | 'start_simulation'
    | 'start_camera'
    | 'stop'
    | 'reset'
    | 'switch_camera'
    | 'enter_fullscreen'
    | 'exit_fullscreen';
  facingMode?: 'user' | 'environment';
  traineeId?: string;
};

export type ReportsAgentCommand = {
  category?: 'All' | 'Injury Prevention' | 'Endurance' | 'Strength' | 'Core & Mobility';
  priority?: 'All' | 'High' | 'Medium' | 'Routine';
};
