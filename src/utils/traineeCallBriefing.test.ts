import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildTraineeCallBriefing,
  computeAudioRmsLevel,
  float32ToPcm16Base64,
  formatCallDuration,
  isValidAgentCallVoice,
  pcm16Base64ToFloat32,
} from './traineeCallBriefing';
import type { ExerciseSession, FitnessAssessment, TraineeEnriched } from '../types/domain';

function makeSampleTrainee(overrides: Partial<TraineeEnriched> = {}): TraineeEnriched {
  return {
    id: 'trn-test-1',
    serviceId: 'MF-305',
    fullName: 'PV2 Owen Kowalski',
    rank: 'E-2',
    platoon: 'Charlie',
    specialty: 'Infantry',
    age: 22,
    heightCm: 176,
    weightKg: 88,
    bmi: 28.4,
    restingHr: 74,
    attendancePct: 76,
    status: 'Recovery',
    whatsappNumber: '+15551234567',
    email: 'owen@example.com',
    joinedDate: '2026-01-10',
    notes: 'Mild shin splints last month',
    latestAssessment: {
      id: 'asm-1',
      traineeId: 'trn-test-1',
      assessedAt: '2026-04-01',
      weekNumber: 4,
      pushups: 34,
      situps: 44,
      pullups: 4,
      plankSec: 95,
      run2MileSec: 1030,
      vo2Max: 41.2,
      compositeScore: 31.5,
      evaluator: 'SGT Reyes',
      notes: 'Fatigued on mile 2',
    },
    assessmentCount: 4,
    prediction: {
      readinessScore: 28.4,
      confidenceInterval: [24, 33],
      tier: 'At Risk',
      injuryRiskPct: 40.8,
      passProbabilityPct: 18,
      treeCount: 35,
      oobR2: 0.96,
      topDrivers: [
        { label: '2-Mile Run', impact: 'negative', detail: '17:10 pace lags standard' },
        { label: 'Attendance', impact: 'negative', detail: '76% limits progression' },
      ],
    },
    clusterId: 3,
    clusterName: 'Remedial Conditioning',
    trendDelta: -2.4,
    ...overrides,
  };
}

test('buildTraineeCallBriefing generates targeted optimization methods and grounded systemInstruction', () => {
  const trainee = makeSampleTrainee();
  const assessments: FitnessAssessment[] = [trainee.latestAssessment!];
  const sessions: ExerciseSession[] = [
    {
      id: 'ex-1',
      traineeId: trainee.id,
      exercise: 'pushups',
      reps: 28,
      durationSec: 65,
      avgFormScore: 74,
      cues: ['Keep hips level', 'Lower chest closer to deck'],
      mode: 'camera',
      recordedAt: '2026-04-03T10:00:00.000Z',
    },
  ];

  const briefing = buildTraineeCallBriefing({
    trainee,
    assessments,
    sessions,
    recommendations: [],
    focusTopic: 'Cut 2-mile run time safely without aggravating shin splints',
  });

  assert.equal(briefing.traineeId, 'trn-test-1');
  assert.equal(briefing.phoneNumber, '+15551234567');
  assert.ok(briefing.optimizationMethods.length >= 5);
  assert.ok(briefing.optimizationMethods.some((m) => m.domain === 'Injury Prevention'));
  assert.ok(briefing.optimizationMethods.some((m) => m.domain === 'Endurance'));
  assert.ok(briefing.optimizationMethods.some((m) => m.domain === 'Strength'));
  assert.ok(briefing.optimizationMethods.some((m) => m.domain === 'Biomechanics'));
  assert.ok(briefing.systemInstruction.includes('PV2 Owen Kowalski'));
  assert.ok(briefing.systemInstruction.includes('40.8%'));
  assert.ok(briefing.systemInstruction.includes('shin splints'));
  assert.ok(briefing.openingTrigger.includes('Cut 2-mile run time safely'));
});

test('float32ToPcm16Base64 and pcm16Base64ToFloat32 round-trip PCM audio accurately', () => {
  const input = new Float32Array([0, 0.5, -0.5, 0.99, -0.99, 0.125]);
  const encoded = float32ToPcm16Base64(input);
  assert.ok(encoded.length > 0);
  const decoded = pcm16Base64ToFloat32(encoded);
  assert.equal(decoded.length, input.length);
  for (let i = 0; i < input.length; i++) {
    assert.ok(Math.abs(decoded[i] - input[i]) < 0.001, `Sample ${i} drifted`);
  }
  assert.ok(computeAudioRmsLevel(decoded) > 0.5);
  assert.equal(computeAudioRmsLevel(new Float32Array(0)), 0);
});

test('formatCallDuration and voice validator behave deterministically', () => {
  assert.equal(formatCallDuration(0), '00:00');
  assert.equal(formatCallDuration(65), '01:05');
  assert.equal(formatCallDuration(605), '10:05');
  assert.equal(isValidAgentCallVoice('Charon'), true);
  assert.equal(isValidAgentCallVoice('Zephyr'), true);
  assert.equal(isValidAgentCallVoice('InvalidVoice'), false);
});
