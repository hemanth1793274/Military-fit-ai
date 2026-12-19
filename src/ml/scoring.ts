import type { ReadinessTier } from '../types/domain.ts';

export interface FitnessMetricsInput {
  pushups: number;
  situps: number;
  pullups: number;
  plankSec: number;
  run2MileSec: number;
  bmi: number;
  restingHr: number;
  attendancePct: number;
  age: number;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function calculateBmi(weightKg: number, heightCm: number): number {
  if (heightCm <= 0) return 0;
  const meters = heightCm / 100;
  return Number((weightKg / (meters * meters)).toFixed(1));
}

/**
 * Estimates VO2 Max (ml/kg/min) from 2-mile run completion time and resting HR.
 */
export function estimateVo2Max(run2MileSec: number, restingHr: number, age: number): number {
  const runMin = clamp(run2MileSec, 660, 1500) / 60;
  const speedComponent = 78 - (runMin - 11) * 3.6;
  const hrAdjustment = (62 - clamp(restingHr, 42, 95)) * 0.14;
  const ageAdjustment = (24 - clamp(age, 18, 48)) * 0.08;
  return Number(clamp(speedComponent + hrAdjustment + ageAdjustment, 32, 68).toFixed(1));
}

/**
 * Official military physical readiness composite score (0-100) weighted across
 * upper-body endurance, core stamina, pulling strength, plank stability, and 2-mile run.
 */
export function calculateCompositeScore(input: {
  pushups: number;
  situps: number;
  pullups: number;
  plankSec: number;
  run2MileSec: number;
}): number {
  const pushupPts = clamp(((input.pushups - 20) / 55) * 100, 0, 100);
  const situpPts = clamp(((input.situps - 30) / 55) * 100, 0, 100);
  const pullupPts = clamp(((input.pullups - 2) / 18) * 100, 0, 100);
  const plankPts = clamp(((input.plankSec - 60) / 160) * 100, 0, 100);
  // 2-mile run: 12:00 (720s) = 100, 19:30 (1170s) = 20
  const runPts = clamp(100 - ((input.run2MileSec - 720) / 450) * 80, 0, 100);

  const weighted =
    pushupPts * 0.22 +
    situpPts * 0.16 +
    pullupPts * 0.17 +
    plankPts * 0.15 +
    runPts * 0.30;

  return Number(clamp(weighted, 0, 100).toFixed(1));
}

export function classifyReadinessTier(score: number): ReadinessTier {
  if (score >= 78) return 'Combat Ready';
  if (score >= 62) return 'Borderline';
  return 'At Risk';
}

export function calculateInjuryRiskPct(input: FitnessMetricsInput): number {
  let risk = 14;
  if (input.bmi > 28.5) risk += (input.bmi - 28.5) * 4.5;
  if (input.bmi < 19.0) risk += (19.0 - input.bmi) * 3.5;
  if (input.restingHr > 72) risk += (input.restingHr - 72) * 0.95;
  if (input.attendancePct < 80) risk += (80 - input.attendancePct) * 0.65;
  if (input.plankSec < 110) risk += (110 - input.plankSec) * 0.22;
  if (input.run2MileSec > 1050) risk += (input.run2MileSec - 1050) * 0.06;
  if (input.pushups < 38) risk += (38 - input.pushups) * 0.45;
  if (input.age > 34) risk += (input.age - 34) * 0.7;

  return Number(clamp(risk, 5, 92).toFixed(1));
}

export function formatRunTime(seconds: number): string {
  const safe = Math.max(0, Math.round(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}
