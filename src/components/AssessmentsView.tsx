import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { api } from '../api/client';
import { invalidateAllMilitaryFitQueries, queryKeys } from '../api/queryClient';
import type { AgentDispatchCommand, AssessmentsAgentCommand } from '../agent/agentActions';
import { calculateCompositeScore, formatRunTime } from '../ml/scoring';
import type { AuthUser, TraineeEnriched } from '../types/domain';

interface AssessmentsViewProps {
  trainees: TraineeEnriched[];
  user: AuthUser | null;
  onRequireAuth: () => void;
  onRefreshAll: () => Promise<void>;
  agentCommand?: AgentDispatchCommand<AssessmentsAgentCommand> | null;
}

export function AssessmentsView({
  trainees,
  user,
  onRequireAuth,
  onRefreshAll,
  agentCommand,
}: AssessmentsViewProps) {
  const assessmentsQuery = useQuery({
    queryKey: queryKeys.assessments(),
    queryFn: () => api.getAssessments(),
  });
  const assessments = assessmentsQuery.data?.assessments ?? [];
  const loading = assessmentsQuery.isLoading;
  const [filterTrainee, setFilterTrainee] = useState('All');
  const lastCommandIdRef = useRef<number>(0);

  // Form state
  const [traineeId, setTraineeId] = useState('');
  const [assessedAt, setAssessedAt] = useState(new Date().toISOString().slice(0, 10));
  const [pushups, setPushups] = useState('56');
  const [situps, setSitups] = useState('68');
  const [pullups, setPullups] = useState('12');
  const [plankSec, setPlankSec] = useState('170');
  const [runMinutes, setRunMinutes] = useState('14');
  const [runSeconds, setRunSeconds] = useState('15');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const displayError =
    error ??
    (assessmentsQuery.error instanceof Error
      ? assessmentsQuery.error.message
      : assessmentsQuery.error
        ? 'Unable to load assessment records.'
        : null);

  useEffect(() => {
    if (!traineeId && trainees.length > 0) {
      setTraineeId(trainees[0].id);
    }
  }, [trainees, traineeId]);

  useEffect(() => {
    if (!agentCommand || agentCommand.id === lastCommandIdRef.current) return;
    lastCommandIdRef.current = agentCommand.id;
    const cmd = agentCommand.payload;
    if (cmd.kind === 'filter') {
      setFilterTrainee(cmd.traineeId);
      return;
    }
    if (cmd.kind === 'prefill') {
      const nextTraineeId = cmd.traineeId ?? traineeId ?? trainees[0]?.id ?? '';
      const nextPushups = cmd.pushups ?? Number(pushups);
      const nextSitups = cmd.situps ?? Number(situps);
      const nextPullups = cmd.pullups ?? Number(pullups);
      const nextPlank = cmd.plankSec ?? Number(plankSec);
      const nextRunMin = cmd.runMinutes ?? Number(runMinutes);
      const nextRunSec = cmd.runSeconds ?? Number(runSeconds);
      const nextNotes = cmd.notes ?? notes;

      if (cmd.traineeId) setTraineeId(cmd.traineeId);
      if (cmd.pushups !== undefined) setPushups(String(cmd.pushups));
      if (cmd.situps !== undefined) setSitups(String(cmd.situps));
      if (cmd.pullups !== undefined) setPullups(String(cmd.pullups));
      if (cmd.plankSec !== undefined) setPlankSec(String(cmd.plankSec));
      if (cmd.runMinutes !== undefined) setRunMinutes(String(cmd.runMinutes));
      if (cmd.runSeconds !== undefined) setRunSeconds(String(cmd.runSeconds));
      if (cmd.notes !== undefined) setNotes(cmd.notes);

      if (cmd.submit) {
        if (!user) {
          onRequireAuth();
          return;
        }
        if (nextTraineeId) {
          setSaving(true);
          setError(null);
          setSuccessMsg(null);
          void api
            .createAssessment({
              traineeId: nextTraineeId,
              assessedAt,
              pushups: nextPushups,
              situps: nextSitups,
              pullups: nextPullups,
              plankSec: nextPlank,
              run2MileSec: Math.max(540, nextRunMin * 60 + nextRunSec),
              evaluator: user.name,
              notes: nextNotes,
            })
            .then(async () => {
              setSuccessMsg('Assessment recorded autonomously and predictions updated.');
              await Promise.all([invalidateAllMilitaryFitQueries(), onRefreshAll()]);
            })
            .catch((err) => {
              setError(err instanceof Error ? err.message : 'Unable to save assessment.');
            })
            .finally(() => setSaving(false));
        }
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agentCommand]);

  const totalRunSec = Math.max(540, Number(runMinutes || 0) * 60 + Number(runSeconds || 0));
  const livePreviewScore = calculateCompositeScore({
    pushups: Number(pushups || 0),
    situps: Number(situps || 0),
    pullups: Number(pullups || 0),
    plankSec: Number(plankSec || 0),
    run2MileSec: totalRunSec,
  });

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSuccessMsg(null);

    if (!user) {
      onRequireAuth();
      return;
    }
    if (!traineeId) {
      setError('Please select a trainee.');
      return;
    }

    setSaving(true);
    try {
      await api.createAssessment({
        traineeId,
        assessedAt,
        pushups: Number(pushups),
        situps: Number(situps),
        pullups: Number(pullups),
        plankSec: Number(plankSec),
        run2MileSec: totalRunSec,
        evaluator: user.name,
        notes: notes.trim(),
      });
      setNotes('');
      setSuccessMsg('Assessment recorded and readiness predictions updated.');
      await Promise.all([invalidateAllMilitaryFitQueries(), onRefreshAll()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save assessment.');
    } finally {
      setSaving(false);
    }
  }

  const visibleAssessments =
    filterTrainee === 'All'
      ? assessments
      : assessments.filter((a) => a.traineeId === filterTrainee);

  return (
    <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
      {/* Log Assessment Form */}
      <section className="rounded-xl border border-slate-200 bg-white p-6 xl:col-span-4">
        <h2 className="font-display text-base font-semibold text-slate-900">
          Log Physical Assessment
        </h2>
        <p className="mt-0.5 text-xs text-slate-500">
          Enter 5-event physical test scores to recalculate readiness and retrain models.
        </p>

        <form onSubmit={handleSubmit} className="mt-5 space-y-4">
          <div>
            <label htmlFor="asm-trainee" className="block text-xs font-medium text-slate-700">
              Trainee
            </label>
            <select
              id="asm-trainee"
              value={traineeId}
              onChange={(e) => setTraineeId(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-[#1F4E3D] focus:outline-none"
            >
              {trainees.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.fullName} ({t.serviceId} · {t.platoon})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="asm-date" className="block text-xs font-medium text-slate-700">
              Assessment Date
            </label>
            <input
              id="asm-date"
              type="date"
              required
              value={assessedAt}
              onChange={(e) => setAssessedAt(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900 focus:border-[#1F4E3D] focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="asm-pushups" className="block text-xs font-medium text-slate-700">
                Push-ups (2 min)
              </label>
              <input
                id="asm-pushups"
                type="number"
                min={0}
                max={150}
                required
                value={pushups}
                onChange={(e) => setPushups(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm focus:border-[#1F4E3D] focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="asm-situps" className="block text-xs font-medium text-slate-700">
                Sit-ups (2 min)
              </label>
              <input
                id="asm-situps"
                type="number"
                min={0}
                max={150}
                required
                value={situps}
                onChange={(e) => setSitups(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm focus:border-[#1F4E3D] focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="asm-pullups" className="block text-xs font-medium text-slate-700">
                Pull-ups (Max)
              </label>
              <input
                id="asm-pullups"
                type="number"
                min={0}
                max={50}
                required
                value={pullups}
                onChange={(e) => setPullups(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm focus:border-[#1F4E3D] focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="asm-plank" className="block text-xs font-medium text-slate-700">
                Plank Hold (sec)
              </label>
              <input
                id="asm-plank"
                type="number"
                min={10}
                max={600}
                required
                value={plankSec}
                onChange={(e) => setPlankSec(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm focus:border-[#1F4E3D] focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="asm-run-min" className="block text-xs font-medium text-slate-700">
                2-Mile Run (min)
              </label>
              <input
                id="asm-run-min"
                type="number"
                min={9}
                max={28}
                required
                value={runMinutes}
                onChange={(e) => setRunMinutes(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm focus:border-[#1F4E3D] focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="asm-run-sec" className="block text-xs font-medium text-slate-700">
                2-Mile Run (sec)
              </label>
              <input
                id="asm-run-sec"
                type="number"
                min={0}
                max={59}
                required
                value={runSeconds}
                onChange={(e) => setRunSeconds(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm focus:border-[#1F4E3D] focus:outline-none"
              />
            </div>
          </div>

          <div className="flex items-center justify-between border-y border-slate-100 py-3">
            <span className="text-xs font-medium text-slate-600">Calculated Composite Score</span>
            <span className="font-mono text-lg font-semibold text-[#1F4E3D] tabular-nums">
              {livePreviewScore.toFixed(1)} / 100
            </span>
          </div>

          <div>
            <label htmlFor="asm-notes" className="block text-xs font-medium text-slate-700">
              Evaluator Remarks
            </label>
            <input
              id="asm-notes"
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Weather, pacing notes, or form checks..."
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-[#1F4E3D] focus:outline-none"
            />
          </div>

          {displayError && (
            <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
              {displayError}
            </div>
          )}

          {successMsg && (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
              {successMsg}
            </div>
          )}

          <button
            type="submit"
            disabled={saving}
            className="flex w-full items-center justify-center gap-2 rounded-lg bg-[#1F4E3D] px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#193F31] disabled:opacity-60"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            <span>{saving ? 'Recording...' : 'Record Assessment'}</span>
          </button>
        </form>
      </section>

      {/* Assessments History Ledger */}
      <section className="rounded-xl border border-slate-200 bg-white xl:col-span-8">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-6 py-4">
          <div>
            <h2 className="font-display text-base font-semibold text-slate-900">
              Assessment Ledger ({visibleAssessments.length})
            </h2>
            <p className="text-xs text-slate-500">
              Verified multi-cycle physical readiness evaluations
            </p>
          </div>

          <select
            aria-label="Filter assessments by trainee"
            value={filterTrainee}
            onChange={(e) => setFilterTrainee(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 focus:border-[#1F4E3D] focus:outline-none"
          >
            <option value="All">All Trainees</option>
            {trainees.map((t) => (
              <option key={t.id} value={t.id}>
                {t.fullName}
              </option>
            ))}
          </select>
        </div>

        {loading ? (
          <div className="p-10 text-center text-sm text-slate-500">Loading assessment records...</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="px-5 py-3">Date / Trainee</th>
                  <th className="px-3 py-3 text-right">Push-ups</th>
                  <th className="px-3 py-3 text-right">Sit-ups</th>
                  <th className="px-3 py-3 text-right">Pull-ups</th>
                  <th className="px-3 py-3 text-right">Plank</th>
                  <th className="px-3 py-3 text-right">2-Mile Run</th>
                  <th className="px-3 py-3 text-right">VO2 Max</th>
                  <th className="px-5 py-3 text-right">Composite</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {visibleAssessments.slice(0, 30).map((a) => (
                  <tr key={a.id} className="hover:bg-slate-50">
                    <td className="px-5 py-3">
                      <p className="font-medium text-slate-900">{a.traineeName}</p>
                      <p className="font-mono text-xs text-slate-500">
                        {a.assessedAt} · Cycle {a.weekNumber} · {a.platoon}
                      </p>
                    </td>
                    <td className="px-3 py-3 text-right font-mono text-xs text-slate-800 tabular-nums">
                      {a.pushups}
                    </td>
                    <td className="px-3 py-3 text-right font-mono text-xs text-slate-800 tabular-nums">
                      {a.situps}
                    </td>
                    <td className="px-3 py-3 text-right font-mono text-xs text-slate-800 tabular-nums">
                      {a.pullups}
                    </td>
                    <td className="px-3 py-3 text-right font-mono text-xs text-slate-800 tabular-nums">
                      {a.plankSec}s
                    </td>
                    <td className="px-3 py-3 text-right font-mono text-xs text-slate-800 tabular-nums">
                      {formatRunTime(a.run2MileSec)}
                    </td>
                    <td className="px-3 py-3 text-right font-mono text-xs text-slate-600 tabular-nums">
                      {a.vo2Max.toFixed(1)}
                    </td>
                    <td className="px-5 py-3 text-right font-mono text-sm font-semibold text-slate-900 tabular-nums">
                      {a.compositeScore.toFixed(1)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
