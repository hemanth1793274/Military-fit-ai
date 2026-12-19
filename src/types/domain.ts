export type UserRole = 'commander' | 'instructor' | 'trainee';

export type PlatoonName = 'Alpha' | 'Bravo' | 'Charlie';

export type ReadinessTier = 'Combat Ready' | 'Borderline' | 'At Risk';

export type ExerciseType = 'pushups' | 'squats' | 'plank' | 'pullups';

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  rank: string;
  platoon?: PlatoonName;
  faceEnrolled?: boolean;
  faceEnrolledAt?: string;
  createdAt: string;
}

export interface Trainee {
  id: string;
  serviceId: string;
  fullName: string;
  rank: string;
  platoon: PlatoonName;
  specialty: string;
  age: number;
  heightCm: number;
  weightKg: number;
  bmi: number;
  restingHr: number;
  attendancePct: number;
  status: 'Active' | 'Modified Duty' | 'Recovery';
  email?: string;
  whatsappNumber?: string;
  joinedDate: string;
  notes: string;
}

export interface FitnessAssessment {
  id: string;
  traineeId: string;
  assessedAt: string; // ISO date YYYY-MM-DD
  weekNumber: number;
  pushups: number; // reps in 2 min
  situps: number; // reps in 2 min
  pullups: number; // max unbroken reps
  plankSec: number; // hold seconds
  run2MileSec: number; // 2-mile run in seconds
  vo2Max: number; // estimated ml/kg/min
  compositeScore: number; // 0-100 official physical readiness composite
  evaluator: string;
  notes: string;
}

export interface ExerciseSession {
  id: string;
  traineeId: string;
  exercise: ExerciseType;
  reps: number;
  durationSec: number;
  avgFormScore: number; // 0-100
  cues: string[];
  mode: 'camera' | 'simulation';
  recordedAt: string;
}

export interface FeatureImportance {
  feature: string;
  label: string;
  importance: number; // 0-1 normalized
}

export interface RandomForestPrediction {
  readinessScore: number; // 0-100
  confidenceInterval: [number, number];
  tier: ReadinessTier;
  injuryRiskPct: number; // 0-100
  passProbabilityPct: number; // 0-100
  treeCount: number;
  oobR2: number;
  topDrivers: Array<{ label: string; impact: 'positive' | 'negative' | 'neutral'; detail: string }>;
}

export interface ClusterPoint {
  traineeId: string;
  traineeName: string;
  platoon: PlatoonName;
  clusterId: number;
  clusterName: string;
  x: number; // Strength & Core Index (standardized)
  y: number; // Aerobic Endurance Index (standardized)
  compositeScore: number;
  distanceToCentroid: number;
}

export interface ClusterSummary {
  clusterId: number;
  name: string;
  description: string;
  count: number;
  avgReadiness: number;
  avgPushups: number;
  avgRun2MileSec: number;
  avgPlankSec: number;
  avgAttendancePct: number;
}

export interface ClusteringResult {
  k: number;
  iterations: number;
  silhouetteScore: number;
  inertia: number;
  clusters: ClusterSummary[];
  assignments: ClusterPoint[];
}

export interface TrainingRecommendation {
  id: string;
  traineeId: string;
  traineeName: string;
  platoon: PlatoonName;
  category: 'Strength' | 'Endurance' | 'Core & Mobility' | 'Injury Prevention';
  priority: 'High' | 'Medium' | 'Routine';
  title: string;
  rationale: string;
  protocol: string;
  targetMetric: string;
  completed: boolean;
  updatedAt: string;
}

export interface TraineeEnriched extends Trainee {
  latestAssessment: FitnessAssessment | null;
  assessmentCount: number;
  prediction: RandomForestPrediction;
  clusterId: number;
  clusterName: string;
  trendDelta: number;
}

export interface OverviewAnalytics {
  totalTrainees: number;
  combatReadyCount: number;
  borderlineCount: number;
  atRiskCount: number;
  avgReadiness: number;
  avgAttendancePct: number;
  avgRun2MileSec: number;
  avgPushups: number;
  totalAssessments: number;
  totalPoseSessions: number;
  platoonBreakdown: Array<{
    platoon: PlatoonName;
    traineeCount: number;
    avgReadiness: number;
    avgRun2MileSec: number;
    avgPushups: number;
    combatReadyPct: number;
  }>;
  weeklyTrend: Array<{
    week: string;
    avgScore: number;
    alpha: number;
    bravo: number;
    charlie: number;
  }>;
  featureImportances: FeatureImportance[];
  modelMetrics: {
    treeCount: number;
    oobR2: number;
    rmse: number;
    kClusters: number;
    silhouetteScore: number;
  };
}
