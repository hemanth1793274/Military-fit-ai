import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computePlatoonRadarNodes,
  computeScopedOverviewStats,
} from './tacticalMetrics';
import type { OverviewAnalytics, TraineeEnriched } from '../types/domain';

const mockOverview: OverviewAnalytics = {
  totalTrainees: 3,
  combatReadyCount: 1,
  borderlineCount: 1,
  atRiskCount: 1,
  avgReadiness: 65.0,
  avgAttendancePct: 90.0,
  avgRun2MileSec: 880,
  avgPushups: 54,
  totalAssessments: 9,
  totalPoseSessions: 2,
  platoonBreakdown: [
    { platoon: 'Alpha', traineeCount: 2, avgReadiness: 78.0, avgRun2MileSec: 820, avgPushups: 62, combatReadyPct: 50 },
    { platoon: 'Bravo', traineeCount: 1, avgReadiness: 39.0, avgRun2MileSec: 1000, avgPushups: 38, combatReadyPct: 0 },
  ],
  weeklyTrend: [],
  featureImportances: [],
  modelMetrics: { treeCount: 35, oobR2: 0.98, rmse: 2.1, kClusters: 4, silhouetteScore: 0.37 },
};

const makeTrainee = (
  id: string,
  platoon: 'Alpha' | 'Bravo' | 'Charlie',
  score: number,
  tier: 'Combat Ready' | 'Borderline' | 'At Risk'
): TraineeEnriched => ({
  id,
  serviceId: `MF-${id}`,
  fullName: `Trainee ${id}`,
  rank: 'E-3',
  platoon,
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
  latestAssessment: {
    id: `asm-${id}`,
    traineeId: id,
    assessedAt: '2026-02-01',
    weekNumber: 4,
    pushups: 60,
    situps: 65,
    pullups: 10,
    plankSec: 160,
    run2MileSec: 850,
    vo2Max: 48,
    compositeScore: score,
    evaluator: 'Duty Instructor',
    notes: '',
  },
  assessmentCount: 3,
  prediction: {
    readinessScore: score,
    confidenceInterval: [Math.max(0, score - 4), Math.min(100, score + 4)],
    tier,
    injuryRiskPct: tier === 'At Risk' ? 38 : 12,
    passProbabilityPct: tier === 'Combat Ready' ? 96 : tier === 'Borderline' ? 68 : 28,
    treeCount: 35,
    oobR2: 0.98,
    topDrivers: [],
  },
  clusterId: 0,
  clusterName: 'Core',
  trendDelta: 2,
});

test('computeScopedOverviewStats filters metrics and watchlist accurately by platoon scope', () => {
  const trainees = [
    makeTrainee('1', 'Alpha', 86, 'Combat Ready'),
    makeTrainee('2', 'Alpha', 70, 'Borderline'),
    makeTrainee('3', 'Bravo', 39, 'At Risk'),
  ];

  const allStats = computeScopedOverviewStats(mockOverview, trainees, 'All');
  assert.equal(allStats.scopeLabel, 'All Platoons');
  assert.equal(allStats.totalTrainees, 3);
  assert.equal(allStats.filteredWatchlist[0].id, '3');

  const alphaStats = computeScopedOverviewStats(mockOverview, trainees, 'Alpha');
  assert.equal(alphaStats.scopeLabel, 'Alpha Platoon');
  assert.equal(alphaStats.totalTrainees, 2);
  assert.equal(alphaStats.combatReadyCount, 1);
  assert.equal(alphaStats.borderlineCount, 1);
  assert.equal(alphaStats.atRiskCount, 0);
  assert.equal(alphaStats.readyPct, 50);
  assert.equal(alphaStats.avgReadiness, 78);
  assert.equal(alphaStats.filteredWatchlist.length, 2);
  assert.equal(alphaStats.filteredWatchlist[0].id, '2');
});

test('computePlatoonRadarNodes positions higher-readiness platoons further from center within bounds', () => {
  const nodes = computePlatoonRadarNodes(mockOverview.platoonBreakdown, 80, 60);
  assert.equal(nodes.length, 2);
  const alphaDist = Math.hypot(nodes[0].x - 80, nodes[0].y - 80);
  const bravoDist = Math.hypot(nodes[1].x - 80, nodes[1].y - 80);
  assert.ok(alphaDist > bravoDist, 'Alpha (78) should sit further out than Bravo (39)');
  assert.ok(alphaDist <= 60 && bravoDist >= 12);
});
