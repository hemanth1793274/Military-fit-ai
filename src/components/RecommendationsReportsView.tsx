import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Check, Download, Printer } from 'lucide-react';
import { api } from '../api/client';
import { invalidateAllMilitaryFitQueries, queryClient, queryKeys } from '../api/queryClient';
import type { AgentDispatchCommand, ReportsAgentCommand } from '../agent/agentActions';
import type { AuthUser, OverviewAnalytics, TrainingRecommendation } from '../types/domain';

interface RecommendationsReportsViewProps {
  overview: OverviewAnalytics | null;
  user: AuthUser | null;
  onRequireAuth: () => void;
  agentCommand?: AgentDispatchCommand<ReportsAgentCommand> | null;
}

export function RecommendationsReportsView({
  overview,
  user,
  onRequireAuth,
  agentCommand,
}: RecommendationsReportsViewProps) {
  const recsQuery = useQuery({
    queryKey: queryKeys.recommendations,
    queryFn: api.getRecommendations,
  });
  const recommendations = recsQuery.data?.recommendations ?? [];
  const loading = recsQuery.isLoading;
  const loadError = recsQuery.error
    ? recsQuery.error instanceof Error
      ? recsQuery.error.message
      : 'Unable to load training prescriptions.'
    : null;
  const [categoryFilter, setCategoryFilter] = useState('All');
  const [priorityFilter, setPriorityFilter] = useState('All');
  const lastCommandIdRef = useRef<number>(0);

  useEffect(() => {
    if (!agentCommand || agentCommand.id === lastCommandIdRef.current) return;
    lastCommandIdRef.current = agentCommand.id;
    if (agentCommand.payload.category !== undefined) {
      setCategoryFilter(agentCommand.payload.category);
    }
    if (agentCommand.payload.priority !== undefined) {
      setPriorityFilter(agentCommand.payload.priority);
    }
  }, [agentCommand]);

  async function handleToggle(rec: TrainingRecommendation) {
    if (!user) {
      onRequireAuth();
      return;
    }
    const next = !rec.completed;
    queryClient.setQueryData<{ recommendations: TrainingRecommendation[] }>(
      queryKeys.recommendations,
      (prev) =>
        prev
          ? {
              recommendations: prev.recommendations.map((item) =>
                item.id === rec.id ? { ...item, completed: next } : item
              ),
            }
          : prev
    );
    try {
      await api.toggleRecommendation(rec.id, next);
      await invalidateAllMilitaryFitQueries();
    } catch {
      await recsQuery.refetch();
    }
  }

  const visible = recommendations.filter((r) => {
    if (categoryFilter !== 'All' && r.category !== categoryFilter) return false;
    if (priorityFilter !== 'All' && r.priority !== priorityFilter) return false;
    return true;
  });

  const completedCount = recommendations.filter((r) => r.completed).length;

  return (
    <div className="space-y-6">
      {/* Executive Export & Report Summary Bar */}
      <section className="rounded-xl border border-slate-200 bg-white p-6">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <h2 className="font-display text-lg font-semibold text-slate-900">
              Command Readiness Report &amp; Training Prescriptions
            </h2>
            <p className="mt-1 text-xs text-slate-600">
              {overview
                ? `${overview.totalTrainees} personnel evaluated · ${overview.combatReadyCount} Combat Ready · ${completedCount} of ${recommendations.length} prescribed interventions completed`
                : 'ML-generated conditioning plans and exportable readiness reports'}
            </p>
          </div>

          <div className="no-print flex flex-wrap items-center gap-2.5">
            <a
              href="/api/reports/export?format=csv"
              download="military-fit-readiness-report.csv"
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#1F4E3D] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#193F31] whitespace-nowrap"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Export CSV</span>
            </a>
            <a
              href="/api/reports/export?format=json"
              download="military-fit-readiness-report.json"
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 whitespace-nowrap"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Export JSON</span>
            </a>
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 whitespace-nowrap"
            >
              <Printer className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Print Brief</span>
            </button>
          </div>
        </div>
      </section>

      {/* Filter Controls */}
      <div className="no-print flex flex-wrap items-center justify-between gap-3">
        <div
          className="flex max-w-full items-center gap-1 overflow-x-auto rounded-lg bg-slate-200/70 p-1"
          role="group"
          aria-label="Filter prescriptions by category"
        >
          {['All', 'Injury Prevention', 'Endurance', 'Strength', 'Core & Mobility'].map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setCategoryFilter(cat)}
              className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                categoryFilter === cat
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {cat}
            </button>
          ))}
        </div>

        <select
          aria-label="Filter prescriptions by priority"
          value={priorityFilter}
          onChange={(e) => setPriorityFilter(e.target.value)}
          className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 focus:border-[#1F4E3D] focus:outline-none"
        >
          <option value="All">All Priorities</option>
          <option value="High">High Priority</option>
          <option value="Medium">Medium Priority</option>
          <option value="Routine">Routine Maintenance</option>
        </select>
      </div>

      {/* Recommendations List */}
      <section className="rounded-xl border border-slate-200 bg-white">
        {loadError && (
          <div
            role="alert"
            className="flex items-center justify-between gap-3 border-b border-red-200 bg-red-50 px-5 py-3 text-xs text-red-800"
          >
            <span>{loadError}</span>
            <button
              type="button"
              onClick={() => void recsQuery.refetch()}
              className="font-semibold underline whitespace-nowrap"
            >
              Retry
            </button>
          </div>
        )}
        {loading ? (
          <div className="p-10 text-center text-sm text-slate-500">
            Generating personalized prescriptions...
          </div>
        ) : visible.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-500">
            No training prescriptions match the selected filters.
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {visible.map((rec) => (
              <div
                key={rec.id}
                className={`flex flex-col gap-4 p-5 sm:flex-row sm:items-start sm:justify-between ${
                  rec.completed ? 'bg-slate-50/70 opacity-75' : ''
                }`}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                    <span className="font-semibold text-slate-900">{rec.traineeName}</span>
                    <span aria-hidden="true">·</span>
                    <span>{rec.platoon} Platoon</span>
                    <span aria-hidden="true">·</span>
                    <span>{rec.category}</span>
                    <span aria-hidden="true">·</span>
                    <span
                      className={`font-semibold ${
                        rec.priority === 'High'
                          ? 'text-red-700'
                          : rec.priority === 'Medium'
                            ? 'text-amber-700'
                            : 'text-emerald-700'
                      }`}
                    >
                      {rec.priority} Priority
                    </span>
                  </div>

                  <h3 className="mt-1.5 font-display text-sm font-semibold text-slate-900">
                    {rec.title}
                  </h3>
                  <p className="mt-1 text-xs text-slate-600">{rec.rationale}</p>
                  <p className="mt-2 text-xs text-slate-800">
                    <span className="font-semibold">Protocol:</span> {rec.protocol}
                  </p>
                  <p className="mt-1 font-mono text-[11px] text-slate-500">
                    Target: {rec.targetMetric}
                  </p>
                </div>

                <div className="no-print shrink-0">
                  <button
                    type="button"
                    onClick={() => handleToggle(rec)}
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                      rec.completed
                        ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                        : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <Check className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{rec.completed ? 'Completed' : 'Mark Complete'}</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
