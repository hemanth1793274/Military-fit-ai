import { useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { ArrowRight, Crosshair, Shield } from 'lucide-react';
import { formatRunTime } from '../ml/scoring';
import {
  computeScopedOverviewStats,
  type OverviewPlatoonScope,
} from '../utils/tacticalMetrics';
import type { OverviewAnalytics, TraineeEnriched } from '../types/domain';
import type { NavSection } from './Sidebar';
import { AnimatedCounter, TacticalCard } from './TacticalPrimitives';

interface OverviewDashboardProps {
  overview: OverviewAnalytics | null;
  trainees: TraineeEnriched[];
  loading: boolean;
  onNavigate: (section: NavSection) => void;
  onInspectTrainee: (traineeId: string) => void;
}

const PLATOON_SCOPES: Array<{ id: OverviewPlatoonScope; label: string }> = [
  { id: 'All', label: 'All Platoons' },
  { id: 'Alpha', label: 'Alpha' },
  { id: 'Bravo', label: 'Bravo' },
  { id: 'Charlie', label: 'Charlie' },
];

export function OverviewDashboard({
  overview,
  trainees,
  loading,
  onNavigate,
  onInspectTrainee,
}: OverviewDashboardProps) {
  const [selectedScope, setSelectedScope] = useState<OverviewPlatoonScope>('All');

  const scoped = useMemo(
    () => (overview ? computeScopedOverviewStats(overview, trainees, selectedScope) : null),
    [overview, trainees, selectedScope]
  );

  if (loading || !overview || !scoped) {
    return (
      <div className="space-y-6">
        <div className="h-44 rounded-xl border border-[#24322A] bg-[#16201A]" />
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <div
              key={i}
              className="h-28 rounded-xl border border-[#D5DDD2] bg-white p-5"
            />
          ))}
        </div>
        <div className="h-80 rounded-xl border border-[#D5DDD2] bg-white p-6" />
      </div>
    );
  }

  const featureChartData = (overview.featureImportances ?? []).slice(0, 6).map((item) => ({
    name: item.label,
    weightPct: Number((item.importance * 100).toFixed(1)),
  }));

  return (
    <div className="space-y-7">
      {/* Tactical Unit Command Deck (Focal Anchor with Interactive Radar & Platoon Scope) */}
      <section
        aria-label="Unit tactical readiness deck"
        data-testid="tactical-command-deck"
        className="tactical-armor-surface relative overflow-hidden rounded-xl border border-[#2B3D32] p-5 text-white shadow-sm sm:p-6"
      >
        <div className="flex flex-col items-start justify-between gap-6 md:flex-row md:items-center">
          <div className="min-w-0 flex-1 space-y-4">
            <div>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[#C6D2C8]">
                <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                  <Shield className="h-3.5 w-3.5 shrink-0 text-[#D6A34A]" aria-hidden="true" />
                  <span>Unit Readiness Command</span>
                </span>
                <span className="text-[#5B6E62]" aria-hidden="true">·</span>
                <span className="font-mono whitespace-nowrap tabular-nums text-[#E3B866]">
                  {scoped.scopeLabel}
                </span>
              </div>
              <h2 className="mt-1.5 font-display text-2xl font-semibold tracking-tight text-white sm:text-[26px]">
                {scoped.scopeLabel} Combat Readiness
              </h2>
              <p className="mt-1 max-w-2xl text-xs leading-relaxed text-slate-300 sm:text-sm">
                Select a platoon below to isolate physical benchmarks, readiness trajectories, and priority interventions.
              </p>
            </div>

            {/* Interactive Platoon Focus Segmented Control */}
            <div className="flex flex-wrap items-center gap-3">
              <div
                role="tablist"
                aria-label="Filter dashboard by platoon"
                className="inline-flex items-center gap-1 rounded-lg border border-[#2B3E33] bg-[#0D1310]/85 p-1"
              >
                {PLATOON_SCOPES.map((tab) => {
                  const active = selectedScope === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      data-testid={`scope-tab-${tab.id.toLowerCase()}`}
                      onClick={() => setSelectedScope(tab.id)}
                      className={`rounded-md border px-3 py-1.5 text-xs font-semibold whitespace-nowrap ${
                        active
                          ? 'border-[#3E7257] bg-[#1F4E3D] text-white'
                          : 'border-transparent text-slate-300 hover:text-white'
                      }`}
                    >
                      {tab.label}
                    </button>
                  );
                })}
              </div>

              <div className="flex items-center gap-4 text-xs text-slate-300">
                <span>
                  Ready{' '}
                  <strong className="font-mono tabular-nums text-emerald-300">
                    {scoped.combatReadyCount}/{scoped.totalTrainees}
                  </strong>
                </span>
                <span aria-hidden="true" className="text-slate-600">
                  ·
                </span>
                <span>
                  At Risk{' '}
                  <strong className="font-mono tabular-nums text-amber-300">
                    {scoped.atRiskCount}
                  </strong>
                </span>
              </div>
            </div>
          </div>

          {/* Compact Interactive Platoon Readiness Summary */}
          <div className="hidden min-w-[180px] flex-col gap-1.5 border-l border-[#26362C] pl-5 text-xs md:flex">
            <p className="font-mono text-[11px] text-slate-400">Platoon Averages</p>
            {(overview.platoonBreakdown ?? []).map((p) => {
              const isSelected = selectedScope === p.platoon;
              return (
                <button
                  key={p.platoon}
                  type="button"
                  onClick={() =>
                    setSelectedScope(isSelected ? 'All' : p.platoon)
                  }
                  className={`flex items-center justify-between gap-6 rounded-md px-2.5 py-1.5 text-left transition-colors ${
                    isSelected
                      ? 'bg-[#1E3529] text-white'
                      : 'text-slate-300 hover:bg-[#19251E] hover:text-white'
                  }`}
                >
                  <span className="font-medium">{p.platoon}</span>
                  <span className="font-mono tabular-nums text-[#E3B866]">
                    {p.avgReadiness.toFixed(1)}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </section>

      {/* Interactive Animated KPI Strip */}
      <section
        aria-label="Unit readiness key metrics"
        className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4"
      >
        <TacticalCard
          delay={0.04}
          interactive
          onClick={() => onNavigate('assessments')}
          ariaLabel="Open fitness assessments"
          testId="kpi-card-readiness"
          className="group p-5"
        >
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-medium text-[#4D5D52]">Unit Readiness Average</p>
            <ArrowRight
              className="h-3.5 w-3.5 text-[#8A9A8E] group-hover:text-[#1F4E3D]"
              aria-hidden="true"
            />
          </div>
          <div className="mt-2 flex items-baseline justify-between gap-2">
            <AnimatedCounter
              value={scoped.avgReadiness}
              decimals={1}
              className="text-3xl font-semibold text-[#121A15]"
            />
            <span className="text-xs text-slate-500">/ 100 composite</span>
          </div>
          <p className="mt-2 text-xs text-slate-600">
            {selectedScope === 'All'
              ? `${overview.totalAssessments} assessments across ${scoped.totalTrainees} trainees`
              : `${scoped.totalTrainees} personnel in ${scoped.scopeLabel}`}
          </p>
        </TacticalCard>

        <TacticalCard
          delay={0.08}
          interactive
          onClick={() => onNavigate('trainees')}
          ariaLabel="Open trainee roster"
          testId="kpi-card-combat-ready"
          className="group p-5"
        >
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-medium text-[#4D5D52]">Combat Ready Rate</p>
            <ArrowRight
              className="h-3.5 w-3.5 text-[#8A9A8E] group-hover:text-[#1F4E3D]"
              aria-hidden="true"
            />
          </div>
          <div className="mt-2 flex items-baseline justify-between gap-2">
            <AnimatedCounter
              value={scoped.readyPct}
              suffix="%"
              className="text-3xl font-semibold text-[#1F4E3D]"
            />
            <span className="font-mono text-xs text-slate-600 tabular-nums">
              {scoped.combatReadyCount} / {scoped.totalTrainees}
            </span>
          </div>
          <p className="mt-2 text-xs text-slate-600">
            {scoped.borderlineCount} Borderline · {scoped.atRiskCount} At Risk
          </p>
        </TacticalCard>

        <TacticalCard
          delay={0.12}
          interactive
          onClick={() => onNavigate('pose')}
          ariaLabel="Open Pose Studio"
          testId="kpi-card-run"
          className="group p-5"
        >
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-medium text-[#4D5D52]">Unit 2-Mile Run Avg</p>
            <ArrowRight
              className="h-3.5 w-3.5 text-[#8A9A8E] group-hover:text-[#1F4E3D]"
              aria-hidden="true"
            />
          </div>
          <div className="mt-2 flex items-baseline justify-between gap-2">
            <span className="font-mono text-3xl font-semibold text-[#121A15] tabular-nums">
              {formatRunTime(scoped.avgRun2MileSec)}
            </span>
            <span className="font-mono text-xs text-slate-600 tabular-nums">
              {scoped.avgPushups} push-ups
            </span>
          </div>
          <p className="mt-2 text-xs text-slate-600">
            Attendance average {scoped.avgAttendancePct}%
          </p>
        </TacticalCard>

        <TacticalCard
          delay={0.16}
          interactive
          onClick={() => onNavigate('ml')}
          ariaLabel="Open Machine Learning Lab"
          testId="kpi-card-ml"
          className="group p-5"
        >
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-medium text-[#4D5D52]">ML Predictive Fit</p>
            <ArrowRight
              className="h-3.5 w-3.5 text-[#8A9A8E] group-hover:text-[#1F4E3D]"
              aria-hidden="true"
            />
          </div>
          <div className="mt-2 flex items-baseline justify-between gap-2">
            <AnimatedCounter
              value={overview.modelMetrics.oobR2}
              decimals={2}
              className="text-3xl font-semibold text-[#121A15]"
            />
            <span className="text-xs text-slate-500">RF OOB R²</span>
          </div>
          <p className="mt-2 text-xs text-slate-600">
            {overview.modelMetrics.treeCount} trees · {overview.modelMetrics.kClusters} clusters (Silhouette{' '}
            <span className="font-mono tabular-nums">
              {overview.modelMetrics.silhouetteScore.toFixed(2)}
            </span>
            )
          </p>
        </TacticalCard>
      </section>

      {/* Primary Charts Split */}
      <section className="grid grid-cols-1 gap-6 xl:grid-cols-12">
        <TacticalCard delay={0.18} className="p-6 xl:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-base font-semibold text-[#121A15]">
                Longitudinal Readiness Progression
              </h2>
              <p className="text-xs text-slate-500">
                Composite readiness trajectory by platoon across evaluation cycles
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('assessments')}
              className="group inline-flex items-center gap-1 text-xs font-semibold text-[#1F4E3D] hover:underline whitespace-nowrap"
            >
              <span>View assessments</span>
              <ArrowRight
                className="h-3.5 w-3.5 transition-transform duration-150 group-hover:translate-x-0.5"
                aria-hidden="true"
              />
            </button>
          </div>

          <div className="mt-5 h-72 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart
                data={overview.weeklyTrend}
                margin={{ top: 8, right: 16, left: -12, bottom: 0 }}
              >
                <CartesianGrid strokeDasharray="3 3" stroke="#DCE3DA" />
                <XAxis dataKey="week" tick={{ fontSize: 12, fill: '#475569' }} />
                <YAxis
                  domain={[40, 100]}
                  ticks={[40, 55, 70, 85, 100]}
                  tick={{ fontSize: 12, fill: '#475569' }}
                />
                <Tooltip
                  contentStyle={{
                    borderRadius: 8,
                    border: '1px solid #CFD9CD',
                    fontSize: 12,
                  }}
                />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Line
                  type="monotone"
                  dataKey="alpha"
                  name="Alpha Platoon"
                  stroke="#1F4E3D"
                  strokeWidth={selectedScope === 'Alpha' ? 3.5 : 2.25}
                  strokeOpacity={selectedScope === 'All' || selectedScope === 'Alpha' ? 1 : 0.25}
                  dot={{ r: selectedScope === 'Alpha' ? 4.5 : 3 }}
                  isAnimationActive={false}
                />
                <Line
                  type="monotone"
                  dataKey="bravo"
                  name="Bravo Platoon"
                  stroke="#0284C7"
                  strokeWidth={selectedScope === 'Bravo' ? 3.5 : 2}
                  strokeOpacity={selectedScope === 'All' || selectedScope === 'Bravo' ? 1 : 0.25}
                  dot={{ r: selectedScope === 'Bravo' ? 4.5 : 3 }}
                  isAnimationActive={false}
                />
                <Line
                  type="monotone"
                  dataKey="charlie"
                  name="Charlie Platoon"
                  stroke="#B47B2B"
                  strokeWidth={selectedScope === 'Charlie' ? 3.5 : 2}
                  strokeOpacity={selectedScope === 'All' || selectedScope === 'Charlie' ? 1 : 0.25}
                  dot={{ r: selectedScope === 'Charlie' ? 4.5 : 3 }}
                  isAnimationActive={false}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </TacticalCard>

        <TacticalCard delay={0.22} className="p-6 xl:col-span-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-base font-semibold text-[#121A15]">
                Random Forest Drivers
              </h2>
              <p className="text-xs text-slate-500">
                Normalized feature weight in predicting readiness score
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('ml')}
              className="group inline-flex items-center gap-1 text-xs font-semibold text-[#1F4E3D] hover:underline whitespace-nowrap"
            >
              <span>Open ML lab</span>
              <ArrowRight
                className="h-3.5 w-3.5 transition-transform duration-150 group-hover:translate-x-0.5"
                aria-hidden="true"
              />
            </button>
          </div>

          <div className="mt-5 h-72 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={featureChartData}
                layout="vertical"
                margin={{ top: 4, right: 18, left: 8, bottom: 0 }}
              >
                <CartesianGrid strokeDasharray="3 3" stroke="#DCE3DA" horizontal={false} />
                <XAxis type="number" unit="%" tick={{ fontSize: 11, fill: '#475569' }} />
                <YAxis
                  type="category"
                  dataKey="name"
                  width={138}
                  tick={{ fontSize: 11, fill: '#334155' }}
                />
                <Tooltip
                  formatter={(v) => [`${v}%`, 'Importance']}
                  contentStyle={{ borderRadius: 8, border: '1px solid #CFD9CD', fontSize: 12 }}
                />
                <Bar
                  dataKey="weightPct"
                  fill="#1F4E3D"
                  radius={[0, 4, 4, 0]}
                  barSize={18}
                  isAnimationActive={false}
                />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </TacticalCard>
      </section>

      {/* Interactive Platoon Readiness Bars & Priority Watchlist */}
      <section className="grid grid-cols-1 gap-6 xl:grid-cols-12">
        <TacticalCard delay={0.26} className="p-6 xl:col-span-5">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-base font-semibold text-[#121A15]">
                Platoon Readiness
              </h2>
              <p className="mt-0.5 text-xs text-slate-500">
                Click any platoon to isolate benchmarks across the dashboard
              </p>
            </div>
            {selectedScope !== 'All' && (
              <button
                type="button"
                onClick={() => setSelectedScope('All')}
                className="text-xs font-semibold text-[#1F4E3D] hover:underline whitespace-nowrap"
              >
                Reset filter
              </button>
            )}
          </div>

          <div className="mt-5 space-y-3">
            {(overview.platoonBreakdown ?? []).map((p) => {
              const isSelected = selectedScope === p.platoon;
              const pct = Math.max(8, Math.min(100, p.avgReadiness));
              return (
                <button
                  key={p.platoon}
                  type="button"
                  onClick={() => setSelectedScope(isSelected ? 'All' : p.platoon)}
                  data-testid={`platoon-row-${p.platoon.toLowerCase()}`}
                  className={`w-full rounded-lg border p-3.5 text-left ${
                    isSelected
                      ? 'border-[#1F4E3D] bg-[#F1F6F2]'
                      : 'border-[#E2E8E0] bg-[#FAFCF9] hover:border-[#B6C5B9] hover:bg-white'
                  }`}
                >
                  <div className="flex items-center justify-between gap-4">
                    <div className="min-w-0">
                      <p className="flex items-center gap-1.5 text-sm font-semibold text-[#121A15]">
                        <span>{p.platoon} Platoon</span>
                        {isSelected && (
                          <Crosshair className="h-3.5 w-3.5 text-[#B47B2B]" aria-hidden="true" />
                        )}
                      </p>
                      <p className="mt-0.5 text-xs text-slate-500">
                        {p.traineeCount} trainees · Avg {p.avgPushups} push-ups ·{' '}
                        {formatRunTime(p.avgRun2MileSec)} run
                      </p>
                    </div>
                    <div className="shrink-0 text-right">
                      <p className="font-mono text-base font-semibold text-[#121A15] tabular-nums">
                        {p.avgReadiness.toFixed(1)}
                      </p>
                      <p className="font-mono text-xs text-[#1F4E3D] tabular-nums">
                        {p.combatReadyPct}% ready
                      </p>
                    </div>
                  </div>

                  {/* Static Tactical Fill Gauge */}
                  <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-[#DCE4DB]">
                    <div
                      style={{ width: `${pct}%` }}
                      className={`h-full rounded-full ${
                        p.platoon === 'Alpha'
                          ? 'bg-[#1F4E3D]'
                          : p.platoon === 'Bravo'
                            ? 'bg-[#0284C7]'
                            : 'bg-[#B47B2B]'
                      }`}
                    />
                  </div>
                </button>
              );
            })}
          </div>
        </TacticalCard>

        <TacticalCard delay={0.3} className="p-6 xl:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-base font-semibold text-[#121A15]">
                Priority Intervention Watchlist
              </h2>
              <p className="mt-0.5 text-xs text-slate-500">
                Lowest predicted readiness scores in {scoped.scopeLabel.toLowerCase()} requiring follow-up
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('reports')}
              className="group inline-flex items-center gap-1 text-xs font-semibold text-[#1F4E3D] hover:underline whitespace-nowrap"
            >
              <span>Training plans</span>
              <ArrowRight
                className="h-3.5 w-3.5 transition-transform duration-150 group-hover:translate-x-0.5"
                aria-hidden="true"
              />
            </button>
          </div>

          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-[#DCE3DA] text-xs font-medium text-slate-500">
                  <th className="py-2.5 pr-4">Trainee</th>
                  <th className="py-2.5 pr-4">Cluster</th>
                  <th className="py-2.5 pr-4 text-right">Predicted</th>
                  <th className="py-2.5 pr-4 text-right">Injury Risk</th>
                  <th className="py-2.5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EEF2EC]">
                {scoped.filteredWatchlist.map((t) => (
                  <tr
                    key={t.id}
                    className="group hover:bg-[#F3F7F3]"
                  >
                    <td className="py-3 pr-4">
                      <p className="font-medium text-[#121A15]">{t.fullName}</p>
                      <p className="text-xs text-slate-500">
                        {t.platoon} · {t.rank} · {t.prediction.tier}
                      </p>
                    </td>
                    <td className="py-3 pr-4 text-xs text-slate-600">{t.clusterName}</td>
                    <td className="py-3 pr-4 text-right font-mono font-semibold text-[#121A15] tabular-nums">
                      {t.prediction.readinessScore.toFixed(1)}
                    </td>
                    <td className="py-3 pr-4 text-right font-mono text-xs font-medium tabular-nums">
                      <div className="inline-flex flex-col items-end gap-1">
                        <span
                          className={
                            t.prediction.injuryRiskPct >= 35
                              ? 'text-red-700'
                              : t.prediction.injuryRiskPct >= 24
                                ? 'text-amber-700'
                                : 'text-emerald-700'
                          }
                        >
                          {t.prediction.injuryRiskPct.toFixed(1)}%
                        </span>
                        <span className="block h-1 w-14 overflow-hidden rounded-full bg-[#E3EAE1]">
                          <span
                            style={{ width: `${Math.min(100, (t.prediction.injuryRiskPct / 50) * 100)}%` }}
                            className={`block h-full rounded-full ${
                              t.prediction.injuryRiskPct >= 35
                                ? 'bg-red-600'
                                : t.prediction.injuryRiskPct >= 24
                                  ? 'bg-amber-600'
                                  : 'bg-emerald-600'
                            }`}
                          />
                        </span>
                      </div>
                    </td>
                    <td className="py-3 text-right">
                      <button
                        type="button"
                        onClick={() => onInspectTrainee(t.id)}
                        className="inline-flex items-center gap-1 rounded-md border border-transparent px-2 py-1 text-xs font-semibold text-[#1F4E3D] group-hover:border-[#C5D5C8] group-hover:bg-white whitespace-nowrap"
                      >
                        <span>Inspect</span>
                        <ArrowRight
                          className="h-3 w-3"
                          aria-hidden="true"
                        />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </TacticalCard>
      </section>
    </div>
  );
}
