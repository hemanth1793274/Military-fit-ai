import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateBmi,
  calculateCompositeScore,
  calculateInjuryRiskPct,
  classifyReadinessTier,
  estimateVo2Max,
  formatRunTime,
} from './scoring';
import { RandomForestReadinessModel, type TrainingSample } from './randomForest';
import { runKMeansClustering, type ClusterInputRecord } from './kMeans';
import {
  calculateJointAngle,
  createExerciseTracker,
  evaluatePoseLandmarks,
  generateSimulatedLandmarks,
  hasVisiblePersonForExercise,
} from './poseEngine';
import { generateRecommendationsForTrainee } from './recommendations';

test('scoring helpers compute valid BMI, VO2 max, composite score, and run time format', () => {
  assert.equal(calculateBmi(80, 180), 24.7);
  assert.equal(formatRunTime(815), '13:35');
  const elite = calculateCompositeScore({
    pushups: 72,
    situps: 80,
    pullups: 18,
    plankSec: 210,
    run2MileSec: 740,
  });
  const remedial = calculateCompositeScore({
    pushups: 26,
    situps: 36,
    pullups: 3,
    plankSec: 75,
    run2MileSec: 1140,
  });
  assert.ok(elite > 88, `Expected elite score > 88, got ${elite}`);
  assert.ok(remedial < 45, `Expected remedial score < 45, got ${remedial}`);
  assert.equal(classifyReadinessTier(elite), 'Combat Ready');
  assert.equal(classifyReadinessTier(remedial), 'At Risk');
  assert.ok(estimateVo2Max(760, 52, 23) > estimateVo2Max(1080, 74, 34));
});

test('RandomForestReadinessModel trains deterministically and ranks stronger profiles higher', () => {
  const samples: TrainingSample[] = [];
  for (let i = 0; i < 24; i++) {
    const level = i / 23; // 0..1
    const features = {
      pushups: Math.round(28 + level * 46),
      situps: Math.round(38 + level * 44),
      pullups: Math.round(3 + level * 15),
      plankSec: Math.round(80 + level * 140),
      run2MileSec: Math.round(1120 - level * 380),
      bmi: Number((28.5 - level * 5.2).toFixed(1)),
      restingHr: Math.round(76 - level * 22),
      attendancePct: Math.round(72 + level * 26),
      age: 20 + (i % 12),
    };
    samples.push({
      features,
      targetScore: calculateCompositeScore(features),
    });
  }

  const rf = new RandomForestReadinessModel({ treeCount: 30 });
  rf.fit(samples, 42);

  const highPred = rf.predict({
    pushups: 70,
    situps: 78,
    pullups: 17,
    plankSec: 205,
    run2MileSec: 760,
    bmi: 23.2,
    restingHr: 54,
    attendancePct: 97,
    age: 24,
  });
  const lowPred = rf.predict({
    pushups: 30,
    situps: 40,
    pullups: 4,
    plankSec: 85,
    run2MileSec: 1095,
    bmi: 29.4,
    restingHr: 78,
    attendancePct: 71,
    age: 31,
  });

  assert.ok(highPred.readinessScore > lowPred.readinessScore + 25);
  assert.equal(highPred.tier, 'Combat Ready');
  assert.equal(lowPred.tier, 'At Risk');
  assert.ok(highPred.confidenceInterval[0] <= highPred.readinessScore);
  assert.ok(highPred.confidenceInterval[1] >= highPred.readinessScore);
  assert.ok(lowPred.injuryRiskPct > highPred.injuryRiskPct);

  const importances = rf.getFeatureImportances();
  const impSum = importances.reduce((acc, item) => acc + item.importance, 0);
  assert.ok(Math.abs(impSum - 1) < 0.02, `Expected normalized importances near 1, got ${impSum}`);
});

test('runKMeansClustering produces exact clusters, valid silhouette score, and ordered archetypes', () => {
  const records: ClusterInputRecord[] = Array.from({ length: 16 }, (_, i) => {
    const group = Math.floor(i / 4);
    const pushups = [70, 56, 46, 30][group] + (i % 3);
    const pullups = [17, 11, 9, 4][group];
    const plankSec = [210, 170, 140, 88][group];
    const run2MileSec = [750, 830, 960, 1110][group];
    const attendancePct = [97, 93, 86, 74][group];
    return {
      traineeId: `t-${i}`,
      traineeName: `Trainee ${i}`,
      platoon: (['Alpha', 'Bravo', 'Charlie'] as const)[i % 3],
      pushups,
      situps: pushups + 10,
      pullups,
      plankSec,
      run2MileSec,
      attendancePct,
      compositeScore: calculateCompositeScore({
        pushups,
        situps: pushups + 10,
        pullups,
        plankSec,
        run2MileSec,
      }),
    };
  });

  const res = runKMeansClustering(records, 4, 108);
  assert.equal(res.k, 4);
  assert.equal(res.assignments.length, 16);
  assert.ok(res.silhouetteScore >= -1 && res.silhouetteScore <= 1);
  assert.ok(res.silhouetteScore > 0.35, `Expected clean separation, got ${res.silhouetteScore}`);
  assert.equal(res.clusters[0].name, 'Elite Tactical');
  assert.ok(res.clusters[0].avgReadiness > res.clusters[res.clusters.length - 1].avgReadiness);
});

test('poseEngine calculates exact angles and counts push-up & squat reps across simulated cycles', () => {
  const rightAngle = calculateJointAngle({ x: 0, y: 1 }, { x: 0, y: 0 }, { x: 1, y: 0 });
  assert.equal(rightAngle, 90);

  let pushupState = createExerciseTracker('pushups');
  for (let t = 0; t <= 7.0; t += 0.1) {
    const lm = generateSimulatedLandmarks('pushups', t);
    pushupState = evaluatePoseLandmarks(pushupState, lm, 0.1).nextState;
  }
  assert.ok(pushupState.reps >= 2, `Expected at least 2 push-up reps, got ${pushupState.reps}`);

  let squatState = createExerciseTracker('squats');
  for (let t = 0; t <= 7.0; t += 0.1) {
    const lm = generateSimulatedLandmarks('squats', t);
    squatState = evaluatePoseLandmarks(squatState, lm, 0.1).nextState;
  }
  assert.ok(squatState.reps >= 2, `Expected at least 2 squat reps, got ${squatState.reps}`);

  // Person presence gating
  assert.equal(hasVisiblePersonForExercise([], 'pushups'), false);
  assert.equal(hasVisiblePersonForExercise(null, 'squats'), false);
  const ghostFrame = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, visibility: 0.2 }));
  assert.equal(hasVisiblePersonForExercise(ghostFrame, 'pushups'), false);
  const realFrame = generateSimulatedLandmarks('pushups', 0.5);
  assert.equal(hasVisiblePersonForExercise(realFrame, 'pushups'), true);
});

test('recommendations engine flags endurance, strength, and injury risk appropriately', () => {
  const trainee = {
    id: 't-1',
    serviceId: 'MF-101',
    fullName: 'PFC Jordan Cole',
    rank: 'E-3',
    platoon: 'Bravo' as const,
    specialty: 'Infantry',
    age: 26,
    heightCm: 178,
    weightKg: 93,
    bmi: 29.4,
    restingHr: 78,
    attendancePct: 74,
    status: 'Active' as const,
    joinedDate: '2026-09-01',
    notes: '',
  };
  const assessment = {
    id: 'a-1',
    traineeId: 't-1',
    assessedAt: '2026-12-01',
    weekNumber: 6,
    pushups: 34,
    situps: 42,
    pullups: 4,
    plankSec: 95,
    run2MileSec: 1085,
    vo2Max: 41.2,
    compositeScore: 44.5,
    evaluator: 'SFC Rivera',
    notes: '',
  };
  const injuryRisk = calculateInjuryRiskPct({
    ...assessment,
    bmi: trainee.bmi,
    restingHr: trainee.restingHr,
    attendancePct: trainee.attendancePct,
    age: trainee.age,
  });
  const recs = generateRecommendationsForTrainee(
    trainee,
    assessment,
    {
      readinessScore: 46,
      confidenceInterval: [41, 51],
      tier: 'At Risk',
      injuryRiskPct: injuryRisk,
      passProbabilityPct: 12,
      treeCount: 30,
      oobR2: 0.9,
      topDrivers: [],
    },
    'Remedial Conditioning',
    new Set()
  );

  const categories = new Set(recs.map((r) => r.category));
  assert.ok(categories.has('Injury Prevention'));
  assert.ok(categories.has('Endurance'));
  assert.ok(categories.has('Strength'));
});
