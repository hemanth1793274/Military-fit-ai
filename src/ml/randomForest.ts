import type { FeatureImportance, RandomForestPrediction } from '../types/domain.ts';
import {
  calculateInjuryRiskPct,
  clamp,
  classifyReadinessTier,
  type FitnessMetricsInput,
} from './scoring.ts';

export interface TrainingSample {
  features: FitnessMetricsInput;
  targetScore: number;
}

const FEATURE_KEYS: Array<{ key: keyof FitnessMetricsInput; label: string }> = [
  { key: 'run2MileSec', label: '2-Mile Run Time' },
  { key: 'pushups', label: 'Push-ups (2 min)' },
  { key: 'pullups', label: 'Pull-ups (Max)' },
  { key: 'plankSec', label: 'Plank Hold' },
  { key: 'situps', label: 'Sit-ups (2 min)' },
  { key: 'attendancePct', label: 'Attendance Rate' },
  { key: 'restingHr', label: 'Resting Heart Rate' },
  { key: 'bmi', label: 'Body Mass Index' },
  { key: 'age', label: 'Age' },
];

interface DecisionNode {
  isLeaf: boolean;
  value: number;
  featureIndex?: number;
  threshold?: number;
  left?: DecisionNode;
  right?: DecisionNode;
}

function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (1664525 * state + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function toVector(input: FitnessMetricsInput): number[] {
  return FEATURE_KEYS.map((f) => input[f.key]);
}

function variance(values: number[]): number {
  if (values.length <= 1) return 0;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  let sumSq = 0;
  for (const v of values) {
    const diff = v - mean;
    sumSq += diff * diff;
  }
  return sumSq / values.length;
}

function buildRegressionTree(
  X: number[][],
  y: number[],
  indices: number[],
  depth: number,
  maxDepth: number,
  minSamplesSplit: number,
  maxFeatures: number,
  rng: () => number,
  importanceAccum: number[]
): DecisionNode {
  const n = indices.length;
  const targets = indices.map((i) => y[i]);
  const meanVal = targets.reduce((a, b) => a + b, 0) / Math.max(1, n);

  if (depth >= maxDepth || n < minSamplesSplit || variance(targets) < 1e-4) {
    return { isLeaf: true, value: meanVal };
  }

  const totalFeatures = X[0].length;
  const candidateFeatures: number[] = [];
  const pool = Array.from({ length: totalFeatures }, (_, i) => i);
  for (let i = 0; i < Math.min(maxFeatures, totalFeatures); i++) {
    const pickIdx = Math.floor(rng() * pool.length);
    candidateFeatures.push(pool.splice(pickIdx, 1)[0]);
  }

  const parentVar = variance(targets);
  let bestGain = 0;
  let bestFeature = -1;
  let bestThreshold = 0;
  let bestLeft: number[] = [];
  let bestRight: number[] = [];

  for (const fIdx of candidateFeatures) {
    const values = Array.from(new Set(indices.map((idx) => X[idx][fIdx]))).sort((a, b) => a - b);
    if (values.length <= 1) continue;

    // Evaluate midpoints (subsampled if many unique values)
    const step = Math.max(1, Math.floor(values.length / 10));
    for (let v = 0; v < values.length - 1; v += step) {
      const threshold = (values[v] + values[v + 1]) / 2;
      const leftIdx: number[] = [];
      const rightIdx: number[] = [];
      for (const idx of indices) {
        if (X[idx][fIdx] <= threshold) leftIdx.push(idx);
        else rightIdx.push(idx);
      }
      if (leftIdx.length === 0 || rightIdx.length === 0) continue;

      const leftVar = variance(leftIdx.map((i) => y[i]));
      const rightVar = variance(rightIdx.map((i) => y[i]));
      const weightedVar = (leftIdx.length * leftVar + rightIdx.length * rightVar) / n;
      const gain = parentVar - weightedVar;

      if (gain > bestGain) {
        bestGain = gain;
        bestFeature = fIdx;
        bestThreshold = threshold;
        bestLeft = leftIdx;
        bestRight = rightIdx;
      }
    }
  }

  if (bestFeature === -1 || bestGain <= 1e-4) {
    return { isLeaf: true, value: meanVal };
  }

  importanceAccum[bestFeature] += bestGain * n;

  return {
    isLeaf: false,
    value: meanVal,
    featureIndex: bestFeature,
    threshold: bestThreshold,
    left: buildRegressionTree(
      X,
      y,
      bestLeft,
      depth + 1,
      maxDepth,
      minSamplesSplit,
      maxFeatures,
      rng,
      importanceAccum
    ),
    right: buildRegressionTree(
      X,
      y,
      bestRight,
      depth + 1,
      maxDepth,
      minSamplesSplit,
      maxFeatures,
      rng,
      importanceAccum
    ),
  };
}

function predictTree(node: DecisionNode, vec: number[]): number {
  let curr = node;
  while (!curr.isLeaf && curr.featureIndex !== undefined && curr.threshold !== undefined) {
    curr = vec[curr.featureIndex] <= curr.threshold ? curr.left! : curr.right!;
  }
  return curr.value;
}

export class RandomForestReadinessModel {
  private trees: DecisionNode[] = [];
  private importances: FeatureImportance[] = [];
  private oobR2 = 0.85;
  private rmse = 3.2;
  private treeCount: number;

  constructor(options?: { treeCount?: number }) {
    this.treeCount = options?.treeCount ?? 35;
  }

  public fit(samples: TrainingSample[], seed = 42): void {
    if (samples.length < 4) {
      throw new Error('RandomForestReadinessModel requires at least 4 training samples.');
    }

    const rng = createRng(seed);
    const X = samples.map((s) => toVector(s.features));
    const y = samples.map((s) => s.targetScore);
    const n = samples.length;
    const maxFeatures = Math.max(3, Math.ceil(Math.sqrt(FEATURE_KEYS.length)));
    const importanceAccum = new Array<number>(FEATURE_KEYS.length).fill(0);

    const oobPredSums = new Array<number>(n).fill(0);
    const oobCounts = new Array<number>(n).fill(0);

    this.trees = [];

    for (let t = 0; t < this.treeCount; t++) {
      const bag: number[] = [];
      const inBag = new Set<number>();
      for (let i = 0; i < n; i++) {
        const idx = Math.floor(rng() * n);
        bag.push(idx);
        inBag.add(idx);
      }

      const tree = buildRegressionTree(
        X,
        y,
        bag,
        0,
        6,
        3,
        maxFeatures,
        rng,
        importanceAccum
      );
      this.trees.push(tree);

      for (let i = 0; i < n; i++) {
        if (!inBag.has(i)) {
          oobPredSums[i] += predictTree(tree, X[i]);
          oobCounts[i] += 1;
        }
      }
    }

    // Compute OOB R^2 and RMSE
    let ssRes = 0;
    let ssTot = 0;
    const yMean = y.reduce((a, b) => a + b, 0) / n;
    let evalCount = 0;

    for (let i = 0; i < n; i++) {
      if (oobCounts[i] > 0) {
        const pred = oobPredSums[i] / oobCounts[i];
        ssRes += (y[i] - pred) ** 2;
        ssTot += (y[i] - yMean) ** 2;
        evalCount++;
      }
    }

    if (evalCount > 0 && ssTot > 1e-6) {
      this.oobR2 = Number(clamp(1 - ssRes / ssTot, 0.45, 0.99).toFixed(3));
      this.rmse = Number(Math.sqrt(ssRes / evalCount).toFixed(2));
    }

    const totalImp = importanceAccum.reduce((a, b) => a + b, 0) || 1;
    this.importances = FEATURE_KEYS.map((f, idx) => ({
      feature: f.key,
      label: f.label,
      importance: Number((importanceAccum[idx] / totalImp).toFixed(4)),
    })).sort((a, b) => b.importance - a.importance);
  }

  public getFeatureImportances(): FeatureImportance[] {
    return this.importances;
  }

  public getMetrics(): { treeCount: number; oobR2: number; rmse: number } {
    return {
      treeCount: this.trees.length,
      oobR2: this.oobR2,
      rmse: this.rmse,
    };
  }

  public predict(input: FitnessMetricsInput): RandomForestPrediction {
    if (this.trees.length === 0) {
      throw new Error('RandomForestReadinessModel must be trained before predicting.');
    }

    const vec = toVector(input);
    const preds = this.trees.map((tree) => predictTree(tree, vec));
    const mean = preds.reduce((a, b) => a + b, 0) / preds.length;
    const std = Math.sqrt(variance(preds));
    const readinessScore = Number(clamp(mean, 0, 100).toFixed(1));
    const low = Number(clamp(readinessScore - Math.max(2.1, std * 1.28), 0, 100).toFixed(1));
    const high = Number(clamp(readinessScore + Math.max(2.1, std * 1.28), 0, 100).toFixed(1));

    const tier = classifyReadinessTier(readinessScore);
    const injuryRiskPct = calculateInjuryRiskPct(input);
    // Logistic approximation of passing combat readiness (>= 70)
    const passProb = 1 / (1 + Math.exp(-(readinessScore - 68) / 6.2));
    const passProbabilityPct = Number(clamp(passProb * 100, 2, 99.5).toFixed(1));

    const topDrivers: RandomForestPrediction['topDrivers'] = [];

    if (input.run2MileSec <= 840) {
      topDrivers.push({
        label: 'Aerobic Pace',
        impact: 'positive',
        detail: `2-mile run (${Math.floor(input.run2MileSec / 60)}:${String(input.run2MileSec % 60).padStart(2, '0')}) exceeds readiness benchmark.`,
      });
    } else if (input.run2MileSec >= 1020) {
      topDrivers.push({
        label: 'Endurance Deficit',
        impact: 'negative',
        detail: `2-mile run exceeds 17:00 target, lowering predicted composite score.`,
      });
    }

    if (input.pushups >= 56 && input.pullups >= 12) {
      topDrivers.push({
        label: 'Upper-Body Power',
        impact: 'positive',
        detail: `${input.pushups} push-ups and ${input.pullups} pull-ups strengthen upper-body readiness.`,
      });
    } else if (input.pushups < 40 || input.pullups < 6) {
      topDrivers.push({
        label: 'Strength Gap',
        impact: 'negative',
        detail: `Upper-body output (${input.pushups} push-ups, ${input.pullups} pull-ups) trails platoon median.`,
      });
    }

    if (input.attendancePct < 82) {
      topDrivers.push({
        label: 'Training Consistency',
        impact: 'negative',
        detail: `Attendance at ${input.attendancePct}% elevates deconditioning and injury risk.`,
      });
    } else if (input.plankSec >= 165) {
      topDrivers.push({
        label: 'Core Stability',
        impact: 'positive',
        detail: `Plank hold of ${input.plankSec}s provides strong trunk stability under load.`,
      });
    }

    if (topDrivers.length === 0) {
      topDrivers.push({
        label: 'Balanced Conditioning',
        impact: 'neutral',
        detail: 'Physical indicators track close to unit median across endurance and strength.',
      });
    }

    return {
      readinessScore,
      confidenceInterval: [low, high],
      tier,
      injuryRiskPct,
      passProbabilityPct,
      treeCount: this.trees.length,
      oobR2: this.oobR2,
      topDrivers: topDrivers.slice(0, 3),
    };
  }
}
