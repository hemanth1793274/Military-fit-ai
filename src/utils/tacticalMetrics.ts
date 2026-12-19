import type { OverviewAnalytics, PlatoonName, TraineeEnriched } from '../types/domain';

export type OverviewPlatoonScope = 'All' | PlatoonName;

export interface ScopedOverviewStats {
  scopeLabel: string;
  totalTrainees: number;
  combatReadyCount: number;
  borderlineCount: number;
  atRiskCount: number;
  readyPct: number;
  avgReadiness: number;
  avgRun2MileSec: number;
  avgPushups: number;
  avgAttendancePct: number;
  filteredWatchlist: TraineeEnriched[];
}

export interface PlatoonRadarNode {
  platoon: PlatoonName;
  avgReadiness: number;
  combatReadyPct: number;
  traineeCount: number;
  x: number;
  y: number;
  angleDeg: number;
}

/**
 * Computes live scoped KPI metrics and priority watchlist for either the full unit ("All")
 * or a specific selected platoon ("Alpha" | "Bravo" | "Charlie").
 */
export function computeScopedOverviewStats(
  overview: OverviewAnalytics,
  trainees: TraineeEnriched[],
  scope: OverviewPlatoonScope
): ScopedOverviewStats {
  if (scope === 'All') {
    const readyPct =
      overview.totalTrainees > 0
        ? Math.round((overview.combatReadyCount / overview.totalTrainees) * 100)
        : 0;
    const filteredWatchlist = [...trainees]
      .sort((a, b) => a.prediction.readinessScore - b.prediction.readinessScore)
      .slice(0, 5);

    return {
      scopeLabel: 'All Platoons',
      totalTrainees: overview.totalTrainees,
      combatReadyCount: overview.combatReadyCount,
      borderlineCount: overview.borderlineCount,
      atRiskCount: overview.atRiskCount,
      readyPct,
      avgReadiness: overview.avgReadiness,
      avgRun2MileSec: overview.avgRun2MileSec,
      avgPushups: overview.avgPushups,
      avgAttendancePct: overview.avgAttendancePct,
      filteredWatchlist,
    };
  }

  const members = trainees.filter((t) => t.platoon === scope);
  const count = members.length;
  const combatReadyCount = members.filter((t) => t.prediction.tier === 'Combat Ready').length;
  const borderlineCount = members.filter((t) => t.prediction.tier === 'Borderline').length;
  const atRiskCount = members.filter((t) => t.prediction.tier === 'At Risk').length;
  const readyPct = count > 0 ? Math.round((combatReadyCount / count) * 100) : 0;

  const avgReadiness =
    count > 0
      ? Number(
          (
            members.reduce(
              (sum, t) => sum + (t.latestAssessment?.compositeScore ?? t.prediction.readinessScore),
              0
            ) / count
          ).toFixed(1)
        )
      : 0;

  const avgRun2MileSec =
    count > 0
      ? Math.round(
          members.reduce((sum, t) => sum + (t.latestAssessment?.run2MileSec ?? 920), 0) / count
        )
      : 0;

  const avgPushups =
    count > 0
      ? Math.round(
          members.reduce((sum, t) => sum + (t.latestAssessment?.pushups ?? 48), 0) / count
        )
      : 0;

  const avgAttendancePct =
    count > 0
      ? Number((members.reduce((sum, t) => sum + t.attendancePct, 0) / count).toFixed(1))
      : 0;

  const filteredWatchlist = [...members]
    .sort((a, b) => a.prediction.readinessScore - b.prediction.readinessScore)
    .slice(0, 5);

  return {
    scopeLabel: `${scope} Platoon`,
    totalTrainees: count,
    combatReadyCount,
    borderlineCount,
    atRiskCount,
    readyPct,
    avgReadiness,
    avgRun2MileSec,
    avgPushups,
    avgAttendancePct,
    filteredWatchlist,
  };
}

/**
 * Maps each platoon's readiness score onto a 160x160 tactical SVG radar display.
 * Higher readiness positions the node closer to the outer 100% ring.
 */
export function computePlatoonRadarNodes(
  breakdown: OverviewAnalytics['platoonBreakdown'],
  center = 80,
  maxRadius = 60
): PlatoonRadarNode[] {
  const angles: Record<PlatoonName, number> = {
    Alpha: -55,
    Bravo: 65,
    Charlie: 185,
  };

  return (breakdown ?? []).map((item) => {
    const angleDeg = angles[item.platoon] ?? 0;
    const rad = (angleDeg * Math.PI) / 180;
    const clampedScore = Math.max(20, Math.min(100, item.avgReadiness));
    const r = (clampedScore / 100) * maxRadius;
    return {
      platoon: item.platoon,
      avgReadiness: item.avgReadiness,
      combatReadyPct: item.combatReadyPct,
      traineeCount: item.traineeCount,
      x: Number((center + Math.cos(rad) * r).toFixed(2)),
      y: Number((center + Math.sin(rad) * r).toFixed(2)),
      angleDeg,
    };
  });
}
