import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AUTONOMOUS_MISSIONS,
  AgentPlanResponseSchema,
  describeAgentStep,
  resolveTraineeTarget,
  sanitizeRawPlan,
} from './agentActions';
import type { TraineeEnriched } from '../types/domain';

function makeTrainee(overrides: Partial<TraineeEnriched>): TraineeEnriched {
  return {
    id: 'trn-1',
    serviceId: 'MF-101',
    fullName: 'SPC Jordan Hayes',
    rank: 'E-4',
    platoon: 'Alpha',
    specialty: 'Infantry',
    age: 24,
    heightCm: 178,
    weightKg: 76,
    bmi: 24,
    restingHr: 58,
    attendancePct: 92,
    status: 'Active',
    joinedDate: '2026-01-01',
    notes: '',
    latestAssessment: null,
    assessmentCount: 3,
    prediction: {
      readinessScore: 76,
      confidenceInterval: [72, 80],
      tier: 'Combat Ready',
      injuryRiskPct: 18,
      passProbabilityPct: 95,
      treeCount: 35,
      oobR2: 0.92,
      topDrivers: [],
    },
    clusterId: 0,
    clusterName: 'Combat Ready Vanguard',
    trendDelta: 2.1,
    ...overrides,
  };
}

test('sanitizeRawPlan keeps valid steps and discards malformed or unknown actions', () => {
  const plan = sanitizeRawPlan({
    reply: 'Navigating to Pose Studio and launching squats.',
    steps: [
      { type: 'navigate', section: 'pose' },
      { type: 'control_pose_studio', exercise: 'squats', action: 'start_simulation' },
      { type: 'exec_shell', cmd: 'rm -rf /' }, // unknown action must be dropped
      { type: 'set_kmeans_clusters', k: 99 }, // out-of-range k must be dropped
    ],
  });

  assert.equal(plan.steps.length, 2);
  assert.equal(plan.steps[0].type, 'navigate');
  assert.equal(plan.steps[1].type, 'control_pose_studio');
  assert.ok(describeAgentStep(plan.steps[1]).includes('Squats'));
});

test('resolveTraineeTarget finds trainees by name, serviceId, and risk/readiness selectors', () => {
  const roster: TraineeEnriched[] = [
    makeTrainee({
      id: 'trn-elite',
      serviceId: 'MF-101',
      fullName: 'SGT Elena Morales',
      prediction: { ...makeTrainee({}).prediction, readinessScore: 91, injuryRiskPct: 11 },
    }),
    makeTrainee({
      id: 'trn-risk',
      serviceId: 'MF-209',
      fullName: 'PV2 Owen Kowalski',
      prediction: { ...makeTrainee({}).prediction, readinessScore: 28, injuryRiskPct: 44 },
    }),
  ];

  assert.equal(resolveTraineeTarget(roster, { traineeName: 'kowalski' })?.id, 'trn-risk');
  assert.equal(resolveTraineeTarget(roster, { traineeName: 'MF-101' })?.id, 'trn-elite');
  assert.equal(resolveTraineeTarget(roster, { selector: 'highest_risk' })?.id, 'trn-risk');
  assert.equal(resolveTraineeTarget(roster, { selector: 'lowest_readiness' })?.id, 'trn-risk');
  assert.equal(resolveTraineeTarget(roster, { selector: 'highest_readiness' })?.id, 'trn-elite');
});

test('all built-in AUTONOMOUS_MISSIONS validate cleanly against AgentPlanResponseSchema', () => {
  assert.ok(AUTONOMOUS_MISSIONS.length >= 4);
  for (const mission of AUTONOMOUS_MISSIONS) {
    const parsed = AgentPlanResponseSchema.safeParse({
      reply: mission.reply,
      steps: mission.steps,
    });
    assert.equal(parsed.success, true, `Mission ${mission.id} failed validation`);
  }
});

test('sanitizeRawPlan safely handles empty, null, or missing-steps payloads without throwing on map', () => {
  for (const malformed of [undefined, null, {}, { reply: 'Status checked.' }, { steps: null }]) {
    const plan = sanitizeRawPlan(malformed);
    assert.equal(typeof plan.reply, 'string');
    assert.ok(plan.reply.length > 0);
    assert.ok(Array.isArray(plan.steps));
    assert.deepEqual(
      plan.steps.map((s) => s.type),
      []
    );
  }
});

test('sanitizeRawPlan accepts call_trainee steps and formats human-readable descriptions', () => {
  const plan = sanitizeRawPlan({
    reply: 'Calling Owen Kowalski to review run pacing and injury prevention.',
    steps: [
      {
        type: 'call_trainee',
        traineeName: 'Owen Kowalski',
        mode: 'mobile',
        phoneNumber: '+15552345678',
        focusTopic: '2-mile run pace optimization',
        voiceName: 'Charon',
      },
      {
        type: 'call_trainee',
        selector: 'highest_risk',
      },
    ],
  });

  assert.equal(plan.steps.length, 2);
  assert.equal(plan.steps[0].type, 'call_trainee');
  assert.ok(describeAgentStep(plan.steps[0]).includes('Owen Kowalski'));
  assert.ok(describeAgentStep(plan.steps[0]).includes('+15552345678'));
  assert.ok(describeAgentStep(plan.steps[0]).includes('2-mile run pace optimization'));
  assert.ok(describeAgentStep(plan.steps[1]).includes('highest injury-risk trainee'));
});
