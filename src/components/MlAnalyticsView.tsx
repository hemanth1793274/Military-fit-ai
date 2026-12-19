import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis,
  ZAxis,
} from 'recharts';
import { RefreshCw, Sliders } from 'lucide-react';
import { api, type MlInsightsResponse } from '../api/client';
import { invalidateAllMilitaryFitQueries, queryClient, queryKeys } from '../api/queryClient';
import type { AgentDispatchCommand, MlAgentCommand } from '../agent/agentActions';
import { formatRunTime } from '../ml/scoring';
import type { AuthUser, RandomForestPrediction } from '../types/domain';

interface MlAnalyticsViewProps {
  user: AuthUser | null;
  onRequireAuth: () => void;
  onRefreshAll: () => Promise<void>;
  agentCommand?: AgentDispatchCommand<MlAgentCommand> | null;
}

const CLUSTER_COLORS = ['#1F4E3D', '#0284C7', '#D97706', '#DC2626', '#7C3AED', '#475569'];

export function MlAnalyticsView({
  user,
  onRequireAuth,
  onRefreshAll,
  agentCommand,
}: MlAnalyticsViewProps) {
  const [requestedK, setRequestedK] = useState<number | undefined>(undefined);
  const [retraining, setRetraining] = useState(false);
  const [clusterStatus, setClusterStatus] = useState<string | null>(null);
  const lastCommandIdRef = useRef<number>(0);

  const insightsQuery = useQuery({
    queryKey: queryKeys.mlInsights(requestedK),
    queryFn: () => api.getMlInsights(requestedK),
  });
  const insights = insightsQuery.data ?? null;
  const selectedK = requestedK ?? insights?.clustering.k ?? 4;

  // What-If Random Forest inputs
  const [pushups, setPushups] = useState(58);
  const [situps, setSitups] = useState(68);
  const [pullups, setPullups] = useState(12);
  const [plankSec, setPlankSec] = useState(172);
  const [run2MileSec, setRun2MileSec] = useState(855);
  const [bmi, setBmi] = useState(24.2);
  const [restingHr, setRestingHr] = useState(58);
  const [attendancePct, setAttendancePct] = useState(92);
  const [age, setAge] = useState(25);
  const [prediction, setPrediction] = useState<RandomForestPrediction | null>(null);
  const [predicting, setPredicting] = useState(false);

  async function runPrediction(override?: {
    pushups: number;
    situps: number;
    pullups: number;
    plankSec: number;
    run2MileSec: number;
    bmi: number;
    restingHr: number;
    attendancePct: number;
    age: number;
  }) {
    setPredicting(true);
    try {
      const res = await api.predictReadiness(
        override ?? {
          pushups,
          situps,
          pullups,
          plankSec,
          run2MileSec,
          bmi,
          restingHr,
          attendancePct,
          age,
        }
      );
      setPrediction(res.prediction);
    } catch (err) {
      setClusterStatus(err instanceof Error ? err.message : 'Unable to run Random Forest prediction.');
    } finally {
      setPredicting(false);
    }
  }

  useEffect(() => {
    void runPrediction();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function handlePredictSubmit(e: FormEvent) {
    e.preventDefault();
    await runPrediction();
  }

  async function handleClusterChange(nextK: number) {
    setClusterStatus(null);
    if (user) {
      setRetraining(true);
      try {
        const res = await api.retrainClusters(nextK);
        setRequestedK(undefined);
        queryClient.setQueryData<MlInsightsResponse | undefined>(
          queryKeys.mlInsights(undefined),
          (prev) => (prev ? { ...prev, clustering: res.clustering } : prev)
        );
        setClusterStatus(`Saved K=${nextK} clustering model across unit roster.`);
        await Promise.all([invalidateAllMilitaryFitQueries(), onRefreshAll()]);
      } catch (err) {
        setClusterStatus(err instanceof Error ? err.message : 'Unable to update cluster count.');
      } finally {
        setRetraining(false);
      }
    } else {
      // Preview clustering without saving when read-only (cached per K via React Query)
      setRequestedK(nextK);
      setClusterStatus(`Previewing K=${nextK} clusters. Sign in to save as unit default.`);
    }
  }

  useEffect(() => {
    if (!agentCommand || agentCommand.id === lastCommandIdRef.current) return;
    lastCommandIdRef.current = agentCommand.id;
    const cmd = agentCommand.payload;

    if (cmd.kind === 'cluster') {
      void handleClusterChange(cmd.k);
      return;
    }

    if (cmd.kind === 'predict') {
      const next =
        cmd.preset === 'elite'
          ? {
              pushups: 70,
              situps: 78,
              pullups: 17,
              plankSec: 210,
              run2MileSec: 750,
              bmi: 23.4,
              restingHr: 52,
              attendancePct: 97,
              age,
            }
          : cmd.preset === 'at_risk'
            ? {
                pushups: 32,
                situps: 42,
                pullups: 4,
                plankSec: 92,
                run2MileSec: 1080,
                bmi: 29.2,
                restingHr: 77,
                attendancePct: 74,
                age,
              }
            : {
                pushups: cmd.metrics?.pushups ?? pushups,
                situps: cmd.metrics?.situps ?? situps,
                pullups: cmd.metrics?.pullups ?? pullups,
                plankSec: cmd.metrics?.plankSec ?? plankSec,
                run2MileSec: cmd.metrics?.run2MileSec ?? run2MileSec,
                bmi: cmd.metrics?.bmi ?? bmi,
                restingHr: cmd.metrics?.restingHr ?? restingHr,
                attendancePct: cmd.metrics?.attendancePct ?? attendancePct,
                age: cmd.metrics?.age ?? age,
              };

      setPushups(next.pushups);
      setSitups(next.situps);
      setPullups(next.pullups);
      setPlankSec(next.plankSec);
      setRun2MileSec(next.run2MileSec);
      setBmi(next.bmi);
      setRestingHr(next.restingHr);
      setAttendancePct(next.attendancePct);
      setAge(next.age);
      void runPrediction(next);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agentCommand]);

  return (
    <div className="space-y-8">
      {/* Section 1: Random Forest What-If Predictor */}
      <section className="rounded-xl border border-slate-200 bg-white p-6">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-100 pb-4">
          <div>
            <h2 className="font-display text-lg font-semibold text-slate-900">
              Random Forest Readiness &amp; Injury Risk Predictor
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Simulate physiological improvements to forecast combat readiness scores and injury probability
            </p>
          </div>
          {insights && (
            <div className="text-right font-mono text-xs text-slate-600 tabular-nums">
              {insights.randomForest.metrics.treeCount} Decision Trees · OOB R²{' '}
              {insights.randomForest.metrics.oobR2.toFixed(3)} · RMSE{' '}
              {insights.randomForest.metrics.rmse.toFixed(2)}
            </div>
          )}
        </div>

        <div className="mt-6 grid grid-cols-1 gap-8 xl:grid-cols-12">
          <form onSubmit={handlePredictSubmit} className="space-y-4 xl:col-span-7">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <div className="flex justify-between text-xs">
                  <label htmlFor="rf-run" className="font-medium text-slate-700">
                    2-Mile Run Time
                  </label>
                  <span className="font-mono font-semibold text-slate-900 tabular-nums">
                    {formatRunTime(run2MileSec)}
                  </span>
                </div>
                <input
                  id="rf-run"
                  type="range"
                  min={690}
                  max={1200}
                  step={5}
                  value={run2MileSec}
                  onChange={(e) => setRun2MileSec(Number(e.target.value))}
                  className="mt-1.5 w-full accent-[#1F4E3D]"
                />
              </div>

              <div>
                <div className="flex justify-between text-xs">
                  <label htmlFor="rf-pushups" className="font-medium text-slate-700">
                    Push-ups (2 min)
                  </label>
                  <span className="font-mono font-semibold text-slate-900 tabular-nums">
                    {pushups} reps
                  </span>
                </div>
                <input
                  id="rf-pushups"
                  type="range"
                  min={20}
                  max={90}
                  value={pushups}
                  onChange={(e) => setPushups(Number(e.target.value))}
                  className="mt-1.5 w-full accent-[#1F4E3D]"
                />
              </div>

              <div>
                <div className="flex justify-between text-xs">
                  <label htmlFor="rf-pullups" className="font-medium text-slate-700">
                    Pull-ups (Max)
                  </label>
                  <span className="font-mono font-semibold text-slate-900 tabular-nums">
                    {pullups} reps
                  </span>
                </div>
                <input
                  id="rf-pullups"
                  type="range"
                  min={1}
                  max={25}
                  value={pullups}
                  onChange={(e) => setPullups(Number(e.target.value))}
                  className="mt-1.5 w-full accent-[#1F4E3D]"
                />
              </div>

              <div>
                <div className="flex justify-between text-xs">
                  <label htmlFor="rf-plank" className="font-medium text-slate-700">
                    Plank Hold
                  </label>
                  <span className="font-mono font-semibold text-slate-900 tabular-nums">
                    {plankSec}s
                  </span>
                </div>
                <input
                  id="rf-plank"
                  type="range"
                  min={50}
                  max={260}
                  step={5}
                  value={plankSec}
                  onChange={(e) => setPlankSec(Number(e.target.value))}
                  className="mt-1.5 w-full accent-[#1F4E3D]"
                />
              </div>

              <div>
                <div className="flex justify-between text-xs">
                  <label htmlFor="rf-situps" className="font-medium text-slate-700">
                    Sit-ups (2 min)
                  </label>
                  <span className="font-mono font-semibold text-slate-900 tabular-nums">
                    {situps} reps
                  </span>
                </div>
                <input
                  id="rf-situps"
                  type="range"
                  min={25}
                  max={95}
                  value={situps}
                  onChange={(e) => setSitups(Number(e.target.value))}
                  className="mt-1.5 w-full accent-[#1F4E3D]"
                />
              </div>

              <div>
                <div className="flex justify-between text-xs">
                  <label htmlFor="rf-attendance" className="font-medium text-slate-700">
                    Training Attendance
                  </label>
                  <span className="font-mono font-semibold text-slate-900 tabular-nums">
                    {attendancePct}%
                  </span>
                </div>
                <input
                  id="rf-attendance"
                  type="range"
                  min={60}
                  max={100}
                  value={attendancePct}
                  onChange={(e) => setAttendancePct(Number(e.target.value))}
                  className="mt-1.5 w-full accent-[#1F4E3D]"
                />
              </div>
            </div>

            <div className="grid grid-cols-3 gap-3 pt-1">
              <div>
                <label htmlFor="rf-bmi" className="block text-xs font-medium text-slate-700">
                  BMI
                </label>
                <input
                  id="rf-bmi"
                  type="number"
                  step="0.1"
                  min={16}
                  max={38}
                  value={bmi}
                  onChange={(e) => setBmi(Number(e.target.value))}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 font-mono text-sm focus:border-[#1F4E3D] focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="rf-rhr" className="block text-xs font-medium text-slate-700">
                  Resting HR
                </label>
                <input
                  id="rf-rhr"
                  type="number"
                  min={42}
                  max={100}
                  value={restingHr}
                  onChange={(e) => setRestingHr(Number(e.target.value))}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 font-mono text-sm focus:border-[#1F4E3D] focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="rf-age" className="block text-xs font-medium text-slate-700">
                  Age
                </label>
                <input
                  id="rf-age"
                  type="number"
                  min={18}
                  max={50}
                  value={age}
                  onChange={(e) => setAge(Number(e.target.value))}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 font-mono text-sm focus:border-[#1F4E3D] focus:outline-none"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3 pt-2">
              <button
                type="submit"
                disabled={predicting}
                className="inline-flex items-center gap-2 rounded-lg bg-[#1F4E3D] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#193F31] disabled:opacity-60"
              >
                <Sliders className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{predicting ? 'Running Forest...' : 'Run Prediction'}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const preset = {
                    pushups: 32,
                    situps: 42,
                    pullups: 4,
                    plankSec: 92,
                    run2MileSec: 1080,
                    bmi: 29.2,
                    restingHr: 77,
                    attendancePct: 74,
                    age,
                  };
                  setPushups(preset.pushups);
                  setSitups(preset.situps);
                  setPullups(preset.pullups);
                  setPlankSec(preset.plankSec);
                  setRun2MileSec(preset.run2MileSec);
                  setBmi(preset.bmi);
                  setRestingHr(preset.restingHr);
                  setAttendancePct(preset.attendancePct);
                  runPrediction(preset);
                }}
                className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Load At-Risk Preset
              </button>
              <button
                type="button"
                onClick={() => {
                  const preset = {
                    pushups: 70,
                    situps: 78,
                    pullups: 17,
                    plankSec: 210,
                    run2MileSec: 750,
                    bmi: 23.4,
                    restingHr: 52,
                    attendancePct: 97,
                    age,
                  };
                  setPushups(preset.pushups);
                  setSitups(preset.situps);
                  setPullups(preset.pullups);
                  setPlankSec(preset.plankSec);
                  setRun2MileSec(preset.run2MileSec);
                  setBmi(preset.bmi);
                  setRestingHr(preset.restingHr);
                  setAttendancePct(preset.attendancePct);
                  runPrediction(preset);
                }}
                className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Load Elite Preset
              </button>
            </div>
          </form>

          {/* Prediction Result Readout */}
          <div className="flex flex-col justify-between rounded-xl bg-slate-50 p-5 xl:col-span-5">
            {prediction ? (
              <div className="space-y-5">
                <div className="flex items-baseline justify-between border-b border-slate-200 pb-4">
                  <div>
                    <p className="text-xs font-medium text-slate-500">Predicted Readiness</p>
                    <p
                      data-testid="rf-predicted-score"
                      className="mt-1 font-mono text-4xl font-semibold text-slate-900 tabular-nums"
                    >
                      {prediction.readinessScore.toFixed(1)}
                    </p>
                  </div>
                  <div className="text-right">
                    <p
                      className={`text-sm font-semibold ${
                        prediction.tier === 'Combat Ready'
                          ? 'text-emerald-700'
                          : prediction.tier === 'Borderline'
                            ? 'text-amber-700'
                            : 'text-red-700'
                      }`}
                    >
                      {prediction.tier}
                    </p>
                    <p className="mt-1 font-mono text-xs text-slate-500 tabular-nums">
                      80% CI [{prediction.confidenceInterval[0]} – {prediction.confidenceInterval[1]}]
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <p className="text-xs text-slate-500">Pass Probability</p>
                    <p className="mt-1 font-mono text-xl font-semibold text-slate-900 tabular-nums">
                      {prediction.passProbabilityPct.toFixed(1)}%
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-slate-500">Injury Risk Index</p>
                    <p
                      className={`mt-1 font-mono text-xl font-semibold tabular-nums ${
                        prediction.injuryRiskPct >= 35
                          ? 'text-red-700'
                          : prediction.injuryRiskPct >= 24
                            ? 'text-amber-700'
                            : 'text-emerald-700'
                      }`}
                    >
                      {prediction.injuryRiskPct.toFixed(1)}%
                    </p>
                  </div>
                </div>

                <div className="border-t border-slate-200 pt-4">
                  <p className="text-xs font-semibold text-slate-800">Key Influencing Factors</p>
                  <ul className="mt-2 space-y-2">
                    {(prediction.topDrivers ?? []).map((d, i) => (
                      <li key={i} className="text-xs text-slate-600">
                        <span
                          className={`font-semibold ${
                            d.impact === 'positive'
                              ? 'text-emerald-700'
                              : d.impact === 'negative'
                                ? 'text-red-700'
                                : 'text-slate-700'
                          }`}
                        >
                          {d.label}:
                        </span>{' '}
                        {d.detail}
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            ) : (
              <div className="py-12 text-center text-sm text-slate-500">
                Adjust metrics and run prediction.
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Section 2: K-Means++ Clustering */}
      <section className="rounded-xl border border-slate-200 bg-white p-6">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-100 pb-4">
          <div>
            <h2 className="font-display text-lg font-semibold text-slate-900">
              K-Means++ Trainee Cohort Clustering
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Unsupervised segmentation on standardized strength, aerobic pace, core stamina, and attendance
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1" role="group" aria-label="Select cluster count K">
              {[2, 3, 4, 5, 6].map((k) => (
                <button
                  key={k}
                  type="button"
                  disabled={retraining}
                  onClick={() => handleClusterChange(k)}
                  className={`rounded-md px-2.5 py-1 font-mono text-xs font-medium transition-colors whitespace-nowrap ${
                    selectedK === k
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  K={k}
                </button>
              ))}
            </div>

            {!user && (
              <button
                type="button"
                onClick={onRequireAuth}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap"
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Sign in to save K</span>
              </button>
            )}
          </div>
        </div>

        {clusterStatus && (
          <p className="mt-3 text-xs font-medium text-[#1F4E3D]">{clusterStatus}</p>
        )}

        {insights && (
          <div className="mt-6 grid grid-cols-1 gap-8 xl:grid-cols-12">
            {/* Scatter Plot */}
            <div className="xl:col-span-7">
              <div className="mb-2 flex items-center justify-between text-xs text-slate-500">
                <span>Strength &amp; Core Index (X) vs. Aerobic Endurance Index (Y)</span>
                <span className="font-mono tabular-nums">
                  Silhouette {insights.clustering.silhouetteScore.toFixed(3)} · Inertia{' '}
                  {insights.clustering.inertia.toFixed(1)}
                </span>
              </div>

              <div className="h-80 w-full rounded-lg border border-slate-100 bg-slate-50/40 p-2">
                <ResponsiveContainer width="100%" height="100%">
                  <ScatterChart margin={{ top: 14, right: 16, bottom: 14, left: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                    <XAxis
                      type="number"
                      dataKey="x"
                      name="Strength Index"
                      domain={[0, 100]}
                      ticks={[0, 25, 50, 75, 100]}
                      tick={{ fontSize: 11, fill: '#475569' }}
                    />
                    <YAxis
                      type="number"
                      dataKey="y"
                      name="Endurance Index"
                      domain={[0, 100]}
                      ticks={[0, 25, 50, 75, 100]}
                      tick={{ fontSize: 11, fill: '#475569' }}
                    />
                    <ZAxis type="number" dataKey="compositeScore" range={[55, 160]} name="Readiness" />
                    <Tooltip
                      cursor={{ strokeDasharray: '3 3' }}
                      content={({ active, payload }) => {
                        if (!active || !payload || payload.length === 0) return null;
                        const p = payload[0].payload as {
                          traineeName: string;
                          platoon: string;
                          clusterName: string;
                          compositeScore: number;
                        };
                        return (
                          <div className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs shadow-sm">
                            <p className="font-semibold text-slate-900">{p.traineeName}</p>
                            <p className="text-slate-500">
                              {p.platoon} · {p.clusterName}
                            </p>
                            <p className="mt-1 font-mono font-semibold text-slate-900">
                              Readiness {p.compositeScore.toFixed(1)}
                            </p>
                          </div>
                        );
                      }}
                    />
                    <Legend wrapperStyle={{ fontSize: 11 }} />
                    {(insights.clustering?.clusters ?? []).map((cluster, idx) => (
                      <Scatter
                        key={cluster.clusterId}
                        name={cluster.name}
                        data={(insights.clustering?.assignments ?? []).filter(
                          (a) => a.clusterId === cluster.clusterId
                        )}
                        fill={CLUSTER_COLORS[idx % CLUSTER_COLORS.length]}
                      />
                    ))}
                  </ScatterChart>
                </ResponsiveContainer>
              </div>
            </div>

            {/* Cluster Centroid Summaries */}
            <div className="divide-y divide-slate-100 xl:col-span-5">
              {(insights.clustering?.clusters ?? []).map((c, idx) => (
                <div key={c.clusterId} className="py-3.5 first:pt-0 last:pb-0">
                  <div className="flex items-baseline justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span
                        className="inline-block h-2.5 w-2.5 rounded-xs shrink-0"
                        style={{ backgroundColor: CLUSTER_COLORS[idx % CLUSTER_COLORS.length] }}
                        aria-hidden="true"
                      />
                      <h3 className="text-sm font-semibold text-slate-900">{c.name}</h3>
                    </div>
                    <span className="font-mono text-xs font-semibold text-slate-700 tabular-nums">
                      {c.count} trainees · {c.avgReadiness.toFixed(1)} avg
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-slate-600">{c.description}</p>
                  <p className="mt-1.5 font-mono text-[11px] text-slate-500 tabular-nums">
                    Push-ups {c.avgPushups} · Run {formatRunTime(c.avgRun2MileSec)} · Plank{' '}
                    {c.avgPlankSec}s · Attend {c.avgAttendancePct}%
                  </p>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
