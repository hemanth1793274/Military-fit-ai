import type { ClusterPoint, ClusterSummary, ClusteringResult, PlatoonName } from '../types/domain.ts';
import { clamp } from './scoring.ts';

export interface ClusterInputRecord {
  traineeId: string;
  traineeName: string;
  platoon: PlatoonName;
  pushups: number;
  situps: number;
  pullups: number;
  plankSec: number;
  run2MileSec: number;
  attendancePct: number;
  compositeScore: number;
}

function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (1664525 * state + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function euclidean(a: number[], b: number[]): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    const d = a[i] - b[i];
    sum += d * d;
  }
  return Math.sqrt(sum);
}

const ARCHETYPE_PRESETS: Array<{ name: string; description: string }> = [
  {
    name: 'Elite Tactical',
    description: 'High across strength, aerobic speed, and core stability benchmarks.',
  },
  {
    name: 'High Endurance',
    description: 'Fast 2-mile pacing and cardiovascular stamina with moderate upper-body output.',
  },
  {
    name: 'Strength-Focused',
    description: 'Strong push-up, pull-up, and plank capacity with room to sharpen run pace.',
  },
  {
    name: 'Foundational Conditioning',
    description: 'Steady baseline readiness developing balanced endurance and strength.',
  },
  {
    name: 'Remedial Conditioning',
    description: 'Priority intervention group requiring structured progressive overload.',
  },
  {
    name: 'Recovery & Mobility',
    description: 'Lower-volume cohort emphasizing attendance consistency and injury mitigation.',
  },
];

export function runKMeansClustering(
  records: ClusterInputRecord[],
  requestedK = 4,
  seed = 108
): ClusteringResult {
  if (records.length === 0) {
    return {
      k: 0,
      iterations: 0,
      silhouetteScore: 0,
      inertia: 0,
      clusters: [],
      assignments: [],
    };
  }

  const k = clamp(Math.round(requestedK), 2, Math.min(6, records.length));
  const rng = createRng(seed);

  // Feature matrix: pushups, pullups, plankSec, inverted run time (faster = higher), attendance
  const rawVectors = records.map((r) => [
    r.pushups,
    r.pullups,
    r.plankSec,
    1400 - r.run2MileSec,
    r.attendancePct,
  ]);

  const dims = rawVectors[0].length;
  const means = new Array<number>(dims).fill(0);
  const stds = new Array<number>(dims).fill(1);

  for (let d = 0; d < dims; d++) {
    means[d] = rawVectors.reduce((acc, v) => acc + v[d], 0) / rawVectors.length;
    const varSum = rawVectors.reduce((acc, v) => acc + (v[d] - means[d]) ** 2, 0) / rawVectors.length;
    stds[d] = Math.sqrt(varSum) || 1;
  }

  const Z = rawVectors.map((v) => v.map((val, d) => (val - means[d]) / stds[d]));

  // K-Means++ initialization
  const centroids: number[][] = [];
  const firstIdx = Math.floor(rng() * Z.length);
  centroids.push([...Z[firstIdx]]);

  while (centroids.length < k) {
    const distSq = Z.map((point) => {
      let minD = Infinity;
      for (const c of centroids) {
        const d = euclidean(point, c);
        if (d < minD) minD = d;
      }
      return minD * minD;
    });
    const totalDist = distSq.reduce((a, b) => a + b, 0);
    if (totalDist <= 1e-9) {
      centroids.push([...Z[centroids.length % Z.length]]);
      continue;
    }
    let target = rng() * totalDist;
    let chosen = Z.length - 1;
    for (let i = 0; i < distSq.length; i++) {
      target -= distSq[i];
      if (target <= 0) {
        chosen = i;
        break;
      }
    }
    centroids.push([...Z[chosen]]);
  }

  const labels = new Array<number>(Z.length).fill(0);
  let iterations = 0;

  for (let iter = 0; iter < 40; iter++) {
    iterations = iter + 1;
    let changed = false;

    for (let i = 0; i < Z.length; i++) {
      let bestC = 0;
      let bestDist = Infinity;
      for (let c = 0; c < k; c++) {
        const d = euclidean(Z[i], centroids[c]);
        if (d < bestDist) {
          bestDist = d;
          bestC = c;
        }
      }
      if (labels[i] !== bestC) {
        labels[i] = bestC;
        changed = true;
      }
    }

    // Update centroids
    for (let c = 0; c < k; c++) {
      const members = Z.filter((_, idx) => labels[idx] === c);
      if (members.length === 0) continue;
      for (let d = 0; d < dims; d++) {
        centroids[c][d] = members.reduce((acc, m) => acc + m[d], 0) / members.length;
      }
    }

    if (!changed) break;
  }

  // Order clusters by descending mean composite score for deterministic, meaningful labels
  const rawOrder = Array.from({ length: k }, (_, c) => {
    const idxs = records.map((_, i) => i).filter((i) => labels[i] === c);
    const avgScore =
      idxs.length > 0
        ? idxs.reduce((sum, i) => sum + records[i].compositeScore, 0) / idxs.length
        : 0;
    const avgRun =
      idxs.length > 0
        ? idxs.reduce((sum, i) => sum + records[i].run2MileSec, 0) / idxs.length
        : 999;
    return { rawId: c, avgScore, avgRun, count: idxs.length };
  })
    .filter((entry) => entry.count > 0)
    .sort((a, b) => b.avgScore - a.avgScore);

  const idMap = new Map<number, number>();
  rawOrder.forEach((entry, newId) => idMap.set(entry.rawId, newId));

  const mappedLabels = labels.map((raw) => idMap.get(raw) ?? 0);
  const activeK = rawOrder.length;

  // Name clusters semantically based on rank and strength vs endurance skew
  const clusterNames = new Map<number, { name: string; description: string }>();
  rawOrder.forEach((entry, newId) => {
    if (newId === 0) {
      clusterNames.set(newId, ARCHETYPE_PRESETS[0]);
    } else if (newId === activeK - 1) {
      clusterNames.set(newId, ARCHETYPE_PRESETS[4]);
    } else if (entry.avgRun < 880) {
      clusterNames.set(newId, ARCHETYPE_PRESETS[1]);
    } else if (newId === 1) {
      clusterNames.set(newId, ARCHETYPE_PRESETS[2]);
    } else {
      clusterNames.set(newId, ARCHETYPE_PRESETS[Math.min(newId + 1, ARCHETYPE_PRESETS.length - 1)]);
    }
  });

  // Compute inertia & silhouette score
  let inertia = 0;
  for (let i = 0; i < Z.length; i++) {
    const rawC = labels[i];
    inertia += euclidean(Z[i], centroids[rawC]) ** 2;
  }

  let silSum = 0;
  for (let i = 0; i < Z.length; i++) {
    const myCluster = mappedLabels[i];
    const sameIdxs = mappedLabels
      .map((c, idx) => (c === myCluster && idx !== i ? idx : -1))
      .filter((idx) => idx >= 0);

    const a =
      sameIdxs.length > 0
        ? sameIdxs.reduce((sum, idx) => sum + euclidean(Z[i], Z[idx]), 0) / sameIdxs.length
        : 0;

    let b = Infinity;
    for (let c = 0; c < activeK; c++) {
      if (c === myCluster) continue;
      const otherIdxs = mappedLabels
        .map((cl, idx) => (cl === c ? idx : -1))
        .filter((idx) => idx >= 0);
      if (otherIdxs.length === 0) continue;
      const avgDist =
        otherIdxs.reduce((sum, idx) => sum + euclidean(Z[i], Z[idx]), 0) / otherIdxs.length;
      if (avgDist < b) b = avgDist;
    }

    const denom = Math.max(a, b);
    const s = denom > 0 && Number.isFinite(b) ? (b - a) / denom : 0;
    silSum += s;
  }

  const silhouetteScore = Number((silSum / Z.length).toFixed(3));

  const clusters: ClusterSummary[] = Array.from({ length: activeK }, (_, clusterId) => {
    const members = records.filter((_, idx) => mappedLabels[idx] === clusterId);
    const meta = clusterNames.get(clusterId) ?? ARCHETYPE_PRESETS[3];
    const count = members.length || 1;
    return {
      clusterId,
      name: meta.name,
      description: meta.description,
      count: members.length,
      avgReadiness: Number(
        (members.reduce((s, m) => s + m.compositeScore, 0) / count).toFixed(1)
      ),
      avgPushups: Math.round(members.reduce((s, m) => s + m.pushups, 0) / count),
      avgRun2MileSec: Math.round(members.reduce((s, m) => s + m.run2MileSec, 0) / count),
      avgPlankSec: Math.round(members.reduce((s, m) => s + m.plankSec, 0) / count),
      avgAttendancePct: Number(
        (members.reduce((s, m) => s + m.attendancePct, 0) / count).toFixed(1)
      ),
    };
  });

  const assignments: ClusterPoint[] = records.map((rec, i) => {
    const clusterId = mappedLabels[i];
    const meta = clusterNames.get(clusterId) ?? ARCHETYPE_PRESETS[3];
    // 2D interpretable projection:
    // X = Strength & Core Index (z-score composite of pushups, pullups, plank)
    // Y = Aerobic & Consistency Index (z-score composite of run speed + attendance)
    const x = Number((((Z[i][0] + Z[i][1] + Z[i][2]) / 3) * 18 + 50).toFixed(1));
    const y = Number((((Z[i][3] * 0.75 + Z[i][4] * 0.25)) * 18 + 50).toFixed(1));
    const rawC = labels[i];
    return {
      traineeId: rec.traineeId,
      traineeName: rec.traineeName,
      platoon: rec.platoon,
      clusterId,
      clusterName: meta.name,
      x: clamp(x, 8, 96),
      y: clamp(y, 8, 96),
      compositeScore: rec.compositeScore,
      distanceToCentroid: Number(euclidean(Z[i], centroids[rawC]).toFixed(3)),
    };
  });

  return {
    k: activeK,
    iterations,
    silhouetteScore,
    inertia: Number(inertia.toFixed(2)),
    clusters,
    assignments,
  };
}
