import type {
  FitnessAssessment,
  RandomForestPrediction,
  Trainee,
  TrainingRecommendation,
} from '../types/domain.ts';
import { formatRunTime } from './scoring.ts';

export function generateRecommendationsForTrainee(
  trainee: Trainee,
  assessment: FitnessAssessment | null,
  prediction: RandomForestPrediction,
  clusterName: string,
  completedIds: Set<string>
): TrainingRecommendation[] {
  const recs: TrainingRecommendation[] = [];
  const today = new Date().toISOString().slice(0, 10);

  if (!assessment) {
    const id = `rec-${trainee.id}-baseline`;
    return [
      {
        id,
        traineeId: trainee.id,
        traineeName: trainee.fullName,
        platoon: trainee.platoon,
        category: 'Core & Mobility',
        priority: 'High',
        title: 'Complete Baseline Physical Readiness Assessment',
        rationale: 'No recent physical assessment recorded in the system.',
        protocol: 'Schedule full 5-event baseline evaluation (push-ups, sit-ups, pull-ups, plank, 2-mile run).',
        targetMetric: 'Establish composite readiness score',
        completed: completedIds.has(id),
        updatedAt: today,
      },
    ];
  }

  // 1. High Injury Risk Prescription
  if (prediction.injuryRiskPct >= 32 || trainee.status !== 'Active') {
    const id = `rec-${trainee.id}-injury`;
    recs.push({
      id,
      traineeId: trainee.id,
      traineeName: trainee.fullName,
      platoon: trainee.platoon,
      category: 'Injury Prevention',
      priority: 'High',
      title: 'Load Management & Joint Resilience Protocol',
      rationale: `Predicted injury risk is ${prediction.injuryRiskPct}% (BMI ${trainee.bmi}, resting HR ${trainee.restingHr} bpm).`,
      protocol:
        'Replace 1 high-impact sprint session with 35 min Zone-2 cycling/rowing + 15 min eccentric hamstring and shoulder stability work.',
      targetMetric: 'Reduce injury risk below 28% and resting HR by 4 bpm',
      completed: completedIds.has(id),
      updatedAt: today,
    });
  }

  // 2. Aerobic Endurance Prescription
  if (assessment.run2MileSec > 900) {
    const id = `rec-${trainee.id}-endurance`;
    const targetSec = Math.max(780, assessment.run2MileSec - 45);
    recs.push({
      id,
      traineeId: trainee.id,
      traineeName: trainee.fullName,
      platoon: trainee.platoon,
      category: 'Endurance',
      priority: assessment.run2MileSec > 1000 ? 'High' : 'Medium',
      title: 'Lactate Threshold & 800m Interval Progression',
      rationale: `Current 2-mile run is ${formatRunTime(assessment.run2MileSec)} (VO2 Max est. ${assessment.vo2Max} ml/kg/min) in ${clusterName} cohort.`,
      protocol:
        'Execute 6 x 800m repeats at 5K goal pace (90s jog recovery) Tuesday + 35 min steady Zone-2 aerobic base run Friday.',
      targetMetric: `Cut 2-mile run to ${formatRunTime(targetSec)} within 4 weeks`,
      completed: completedIds.has(id),
      updatedAt: today,
    });
  }

  // 3. Upper-Body Strength Prescription
  if (assessment.pushups < 52 || assessment.pullups < 10) {
    const id = `rec-${trainee.id}-strength`;
    recs.push({
      id,
      traineeId: trainee.id,
      traineeName: trainee.fullName,
      platoon: trainee.platoon,
      category: 'Strength',
      priority: assessment.pushups < 40 || assessment.pullups < 6 ? 'High' : 'Medium',
      title: 'Upper-Body Hypertrophy & Calisthenic Volume Block',
      rationale: `Current output (${assessment.pushups} push-ups, ${assessment.pullups} pull-ups) is limiting composite readiness (${prediction.readinessScore}).`,
      protocol:
        '3x weekly EMOM push-up ladders (10 min), weighted inverted rows (4x10), and eccentric negative pull-ups (5x4 @ 5s tempo).',
      targetMetric: `Reach ${Math.min(72, assessment.pushups + 8)} push-ups and ${Math.min(18, assessment.pullups + 3)} pull-ups`,
      completed: completedIds.has(id),
      updatedAt: today,
    });
  }

  // 4. Core Stability Prescription
  if (assessment.plankSec < 150 || recs.length === 0) {
    const id = `rec-${trainee.id}-core`;
    recs.push({
      id,
      traineeId: trainee.id,
      traineeName: trainee.fullName,
      platoon: trainee.platoon,
      category: 'Core & Mobility',
      priority: assessment.plankSec < 115 ? 'Medium' : 'Routine',
      title:
        assessment.plankSec < 150
          ? 'Isometric Trunk Bracing & Loaded Carry Progression'
          : 'Tactical Maintenance & Peak Readiness Taper',
      rationale:
        assessment.plankSec < 150
          ? `Plank hold of ${assessment.plankSec}s falls below the 160s combat-ready benchmark.`
          : `Strong ${clusterName} profile (${prediction.readinessScore} predicted readiness). Maintain peak output without overreaching.`,
      protocol:
        assessment.plankSec < 150
          ? '4x45s RKC front planks, 3x30s side planks per side, and 4x40m heavy farmer carries 3x weekly.'
          : '2x weekly anaerobic power intervals, 2x full-body strength maintenance, and 20 min mobility cooldown.',
      targetMetric:
        assessment.plankSec < 150
          ? `Extend plank hold to ${Math.min(210, assessment.plankSec + 30)}s`
          : 'Sustain readiness score above 85.0 with injury risk under 20%',
      completed: completedIds.has(id),
      updatedAt: today,
    });
  }

  return recs;
}
