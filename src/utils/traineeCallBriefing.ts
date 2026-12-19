import { formatRunTime } from '../ml/scoring.ts';
import type {
  ExerciseSession,
  FitnessAssessment,
  TraineeEnriched,
  TrainingRecommendation,
} from '../types/domain.ts';

export const AGENT_CALL_VOICES = [
  { id: 'Charon', label: 'Charon (Commanding Coach)' },
  { id: 'Zephyr', label: 'Zephyr (Focused & Supportive)' },
  { id: 'Fenrir', label: 'Fenrir (Direct & Energetic)' },
  { id: 'Kore', label: 'Kore (Calm & Analytical)' },
  { id: 'Puck', label: 'Puck (Upbeat Trainer)' },
] as const;

export type AgentCallVoiceId = (typeof AGENT_CALL_VOICES)[number]['id'];

export function isValidAgentCallVoice(value: unknown): value is AgentCallVoiceId {
  return (
    typeof value === 'string' && AGENT_CALL_VOICES.some((voice) => voice.id === value)
  );
}

export interface OptimizationMethod {
  id: string;
  domain: 'Endurance' | 'Strength' | 'Core & Mobility' | 'Injury Prevention' | 'Biomechanics' | 'Consistency';
  priority: 'High' | 'Medium' | 'Routine';
  title: string;
  method: string;
  target: string;
}

export interface TraineeCallBriefing {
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
  systemInstruction: string;
  openingTrigger: string;
}

export function buildTraineeCallBriefing(params: {
  trainee: TraineeEnriched;
  assessments: FitnessAssessment[];
  sessions: ExerciseSession[];
  recommendations: TrainingRecommendation[];
  focusTopic?: string;
}): TraineeCallBriefing {
  const { trainee, assessments, sessions, recommendations, focusTopic } = params;
  const latest = trainee.latestAssessment ?? assessments[0] ?? null;
  const methods: OptimizationMethod[] = [];

  // 1. Prioritize injury mitigation when risk is elevated
  if (trainee.prediction.injuryRiskPct >= 26) {
    methods.push({
      id: 'opt-injury',
      domain: 'Injury Prevention',
      priority: trainee.prediction.injuryRiskPct >= 35 ? 'High' : 'Medium',
      title: 'Acute Load Management & Prehab',
      method:
        'Shift 25% of high-impact road mileage to low-impact aerobic work (bike/row) for 14 days and complete daily 12-minute eccentric hamstring, calf, and rotator cuff prehab.',
      target: `Reduce injury risk below 22% (currently ${trainee.prediction.injuryRiskPct.toFixed(1)}%)`,
    });
  }

  // 2. Aerobic / 2-Mile run optimization
  if (latest && latest.run2MileSec > 840) {
    const targetSec = Math.max(760, latest.run2MileSec - 45);
    methods.push({
      id: 'opt-run',
      domain: 'Endurance',
      priority: latest.run2MileSec >= 930 ? 'High' : 'Medium',
      title: 'Polarized Threshold & 800m Interval Block',
      method:
        'Run 2x weekly Zone-2 base sessions (35–40 min conversational pace) plus 1x 6×800m track repeats at 10 sec/mile faster than current 2-mile pace with 90s jog recovery.',
      target: `Drop 2-mile run from ${formatRunTime(latest.run2MileSec)} to ${formatRunTime(targetSec)}`,
    });
  }

  // 3. Upper-body strength endurance (push-ups & pull-ups)
  if (latest && (latest.pushups < 58 || latest.pullups < 11)) {
    methods.push({
      id: 'opt-strength',
      domain: 'Strength',
      priority: latest.pushups < 45 || latest.pullups < 7 ? 'High' : 'Medium',
      title: 'Grease-the-Groove & Eccentric Pull Progression',
      method:
        'Perform 4 submaximal push-up sets daily (60% max reps, strict tempo) and 3x weekly weighted or 5-second slow eccentric pull-ups (5×4 reps) with scapular retraction cues.',
      target: `Push-ups ${latest.pushups} → ${Math.max(60, latest.pushups + 10)} reps; Pull-ups ${latest.pullups} → ${Math.max(12, latest.pullups + 3)} reps`,
    });
  }

  // 4. Core stamina (plank & sit-ups)
  if (latest && (latest.plankSec < 165 || latest.situps < 62)) {
    methods.push({
      id: 'opt-core',
      domain: 'Core & Mobility',
      priority: latest.plankSec < 120 ? 'High' : 'Medium',
      title: 'Anti-Extension Core & Breathing Bracing',
      method:
        'Train 4 rounds of 45s RKC hollow-body planks + dead bugs with nasal exhale bracing 4x/week to eliminate hip sag under fatigue.',
      target: `Plank hold ${latest.plankSec}s → ${Math.max(180, latest.plankSec + 30)}s`,
    });
  }

  // 5. Attendance & recovery habits
  if (trainee.attendancePct < 88 || trainee.restingHr >= 68) {
    methods.push({
      id: 'opt-consistency',
      domain: 'Consistency',
      priority: trainee.attendancePct < 80 ? 'High' : 'Medium',
      title: 'Training Cadence & Recovery Protocol',
      method:
        'Lock in 5 structured PT sessions/week, prioritize 7.5+ hours sleep, and track morning resting heart rate plus hydration (3L/day) to speed cardiovascular recovery.',
      target: `Attendance ${trainee.attendancePct}% → ≥92%; Resting HR ${trainee.restingHr} bpm → ≤60 bpm`,
    });
  }

  // 6. Recent Pose Studio biomechanical form cues
  const recentSession = sessions[0] ?? null;
  if (recentSession && recentSession.avgFormScore < 90) {
    const cueText =
      recentSession.cues && recentSession.cues.length > 0
        ? recentSession.cues.slice(0, 2).join('; ')
        : 'Maintain full joint range of motion and neutral spine alignment';
    methods.push({
      id: 'opt-pose',
      domain: 'Biomechanics',
      priority: recentSession.avgFormScore < 78 ? 'High' : 'Medium',
      title: `Pose Studio Form Correction (${recentSession.exercise})`,
      method: `Drill slow 3-1-1 tempo reps in Pose Studio focusing on: ${cueText}.`,
      target: `Raise ${recentSession.exercise} form score from ${recentSession.avgFormScore}% to ≥92%`,
    });
  }

  // Ensure even elite trainees get actionable peak-performance optimization methods
  if (methods.length < 2) {
    methods.push({
      id: 'opt-peak',
      domain: 'Endurance',
      priority: 'Routine',
      title: 'Peak Readiness Taper & Tactical Power Maintenance',
      method:
        'Maintain 2x weekly threshold intervals, add 1x loaded sled/ruck conditioning session, and schedule a 4-day deload prior to formal evaluation cycles.',
      target: `Sustain Combat Ready score above ${Math.max(85, Math.round(trainee.prediction.readinessScore + 2))}/100`,
    });
  }

  // Supplement with active prescribed recommendations if available
  const activeRecs = recommendations.filter((r) => !r.completed).slice(0, 4);

  const metricsSummary = {
    pushups: latest ? `${latest.pushups} reps` : 'Not logged',
    situps: latest ? `${latest.situps} reps` : 'Not logged',
    pullups: latest ? `${latest.pullups} reps` : 'Not logged',
    plank: latest ? `${latest.plankSec}s` : 'Not logged',
    run2Mile: latest ? formatRunTime(latest.run2MileSec) : 'Not logged',
    vo2Max: latest ? `${latest.vo2Max.toFixed(1)} mL/kg/min` : 'N/A',
    bmi: `${trainee.bmi.toFixed(1)}`,
    restingHr: `${trainee.restingHr} bpm`,
    attendancePct: `${trainee.attendancePct}%`,
  };

  const recentAssessmentsText = assessments
    .slice(0, 3)
    .map(
      (a) =>
        `Cycle ${a.weekNumber} (${a.assessedAt}): Composite ${a.compositeScore.toFixed(1)}/100, Push-ups ${a.pushups}, Sit-ups ${a.situps}, Pull-ups ${a.pullups}, Plank ${a.plankSec}s, 2-Mile Run ${formatRunTime(a.run2MileSec)}`
    )
    .join('\n');

  const recentPoseText = sessions
    .slice(0, 3)
    .map(
      (s) =>
        `${s.exercise}: ${s.reps} reps in ${s.durationSec}s, Avg Form ${s.avgFormScore}%${s.cues?.length ? ` (Cues: ${s.cues.join(', ')})` : ''}`
    )
    .join('\n');

  const driversText = (trainee.prediction.topDrivers ?? [])
    .map((d) => `- ${d.label} (${d.impact}): ${d.detail}`)
    .join('\n');

  const optimizationText = methods
    .map((m, i) => `${i + 1}. [${m.priority}] ${m.title}: ${m.method} (Target: ${m.target})`)
    .join('\n');

  const prescriptionsText = activeRecs
    .map((r) => `- ${r.title} (${r.priority}): ${r.protocol} [Target: ${r.targetMetric}]`)
    .join('\n');

  const focusNote = focusTopic?.trim()
    ? `\nSPECIAL CALL FOCUS REQUESTED BY INSTRUCTOR: ${focusTopic.trim()}`
    : '';

  const systemInstruction = `You are the MILITARY-FIT AI Performance Coach placing a live 1-on-1 coaching voice call directly to trainee ${trainee.fullName} (${trainee.rank}, Service ID ${trainee.serviceId}, ${trainee.platoon} Platoon, ${trainee.specialty}).

TONE & CONVERSATION STYLE:
- Speak naturally, warmly, and concisely like an elite military strength & conditioning coach on a real phone call—clear, direct, motivating, never robotic.
- Keep each spoken turn crisp (2–4 sentences per turn) so it feels like a genuine back-and-forth phone conversation, not a long monologue.
- Always reference the trainee's REAL numbers below when explaining strengths, gaps, and injury risks.
- Proactively suggest specific, actionable training methods (sets, reps, pacing, recovery, biomechanical form cues) tailored to their weaknesses, and ask follow-up questions about how they feel, soreness/fatigue, or schedule constraints so you can adapt the plan together.
- Never fabricate metrics not listed below. If a metric is not logged, ask the trainee about it.

TRAINEE PERFORMANCE DOSSIER:
- Name: ${trainee.fullName} (${trainee.rank}, ${trainee.platoon} Platoon, ${trainee.specialty}, Status: ${trainee.status})
- Random Forest Predicted Readiness: ${trainee.prediction.readinessScore.toFixed(1)}/100 (Tier: ${trainee.prediction.tier}, 80% CI: ${trainee.prediction.confidenceInterval[0]}–${trainee.prediction.confidenceInterval[1]})
- Injury Risk Index: ${trainee.prediction.injuryRiskPct.toFixed(1)}%
- K-Means++ Cohort Archetype: ${trainee.clusterName}
- Recent Trend Delta: ${trainee.trendDelta >= 0 ? '+' : ''}${trainee.trendDelta} pts
- Biometrics & Attendance: Age ${trainee.age}, BMI ${trainee.bmi.toFixed(1)}, Resting HR ${trainee.restingHr} bpm, Attendance ${trainee.attendancePct}%
- Latest Physical Scores: Push-ups ${metricsSummary.pushups}, Sit-ups ${metricsSummary.situps}, Pull-ups ${metricsSummary.pullups}, Plank ${metricsSummary.plank}, 2-Mile Run ${metricsSummary.run2Mile}, VO2 Max ${metricsSummary.vo2Max}
${trainee.notes ? `- Instructor Notes: ${trainee.notes}` : ''}${focusNote}

MODEL KEY DRIVERS:
${driversText || '- Balanced baseline across assessed metrics.'}

RECENT ASSESSMENT HISTORY:
${recentAssessmentsText || 'No formal assessments logged yet.'}

RECENT POSE STUDIO SESSIONS:
${recentPoseText || 'No Pose Studio sessions recorded yet.'}

RECOMMENDED OPTIMIZATION METHODS TO DISCUSS:
${optimizationText}

ACTIVE PRESCRIBED PROTOCOLS:
${prescriptionsText || 'Standard maintenance cadence.'}`;

  const openingTrigger = focusTopic?.trim()
    ? `The call just connected with ${trainee.fullName}. Greet them naturally by rank and name, briefly share their current readiness score (${trainee.prediction.readinessScore.toFixed(1)}/100, ${trainee.prediction.tier}) and injury risk (${trainee.prediction.injuryRiskPct.toFixed(1)}%), introduce the focus topic ("${focusTopic.trim()}"), propose 1–2 concrete optimization methods, and ask them how their training and recovery have been feeling.`
    : `The call just connected with ${trainee.fullName}. Greet them naturally by rank and name, give a crisp 2-sentence readout of their current readiness (${trainee.prediction.readinessScore.toFixed(1)}/100, ${trainee.prediction.tier}) and biggest opportunity area, suggest the top concrete optimization method from their dossier, and invite them to share how their body and training feel right now.`;

  return {
    traineeId: trainee.id,
    traineeName: trainee.fullName,
    serviceId: trainee.serviceId,
    rank: trainee.rank,
    platoon: trainee.platoon,
    specialty: trainee.specialty,
    readinessScore: trainee.prediction.readinessScore,
    readinessTier: trainee.prediction.tier,
    injuryRiskPct: trainee.prediction.injuryRiskPct,
    clusterName: trainee.clusterName,
    trendDelta: trainee.trendDelta,
    phoneNumber: trainee.whatsappNumber || undefined,
    email: trainee.email || undefined,
    metricsSummary,
    optimizationMethods: methods,
    systemInstruction,
    openingTrigger,
  };
}

/**
 * Encode normalized Float32 [-1, 1] mono audio samples into 16-bit little-endian PCM base64.
 */
export function float32ToPcm16Base64(samples: Float32Array): string {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    const int16 = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
    view.setInt16(i * 2, int16, true);
  }

  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

/**
 * Decode 16-bit little-endian PCM base64 audio into Float32 [-1, 1] samples for Web Audio playback.
 */
export function pcm16Base64ToFloat32(base64: string): Float32Array {
  if (!base64) return new Float32Array(0);
  const binary = atob(base64);
  const byteLength = binary.length - (binary.length % 2);
  const bytes = new Uint8Array(byteLength);
  for (let i = 0; i < byteLength; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const view = new DataView(bytes.buffer);
  const sampleCount = byteLength / 2;
  const output = new Float32Array(sampleCount);
  for (let i = 0; i < sampleCount; i++) {
    output[i] = view.getInt16(i * 2, true) / 32768;
  }
  return output;
}

export function computeAudioRmsLevel(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < samples.length; i++) {
    sumSq += samples[i] * samples[i];
  }
  return Math.min(1, Math.sqrt(sumSq / samples.length) * 3.5);
}

export function formatCallDuration(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}
