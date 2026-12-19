import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { PhoneCall, Search, Trash2, X } from 'lucide-react';
import { api } from '../api/client';
import { queryKeys } from '../api/queryClient';
import type { AgentDispatchCommand, TraineesAgentCommand } from '../agent/agentActions';
import { formatRunTime } from '../ml/scoring';
import type { AuthUser, PlatoonName, TraineeEnriched } from '../types/domain';

interface TraineesViewProps {
  trainees: TraineeEnriched[];
  user: AuthUser | null;
  selectedTraineeId: string | null;
  onSelectTrainee: (id: string | null) => void;
  onCallTrainee: (traineeId: string) => void;
  onRequireAuth: () => void;
  onRefresh: () => Promise<void>;
  openCreateTrigger: number;
  agentCommand?: AgentDispatchCommand<TraineesAgentCommand> | null;
}

export function TraineesView({
  trainees,
  user,
  selectedTraineeId,
  onSelectTrainee,
  onCallTrainee,
  onRequireAuth,
  onRefresh,
  openCreateTrigger,
  agentCommand,
}: TraineesViewProps) {
  const [search, setSearch] = useState('');
  const [platoonFilter, setPlatoonFilter] = useState<string>('All');
  const [tierFilter, setTierFilter] = useState<string>('All');
  const lastCommandIdRef = useRef<number>(0);

  useEffect(() => {
    if (!agentCommand || agentCommand.id === lastCommandIdRef.current) return;
    lastCommandIdRef.current = agentCommand.id;
    const cmd = agentCommand.payload;
    if (cmd.kind === 'filter') {
      if (cmd.platoon !== undefined) setPlatoonFilter(cmd.platoon);
      if (cmd.tier !== undefined) setTierFilter(cmd.tier);
      if (cmd.search !== undefined) setSearch(cmd.search);
    }
  }, [agentCommand]);

  // Create modal state
  const [showCreate, setShowCreate] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [serviceId, setServiceId] = useState('');
  const [fullName, setFullName] = useState('');
  const [rank, setRank] = useState('E-3');
  const [platoon, setPlatoon] = useState<PlatoonName>('Alpha');
  const [specialty, setSpecialty] = useState('Infantry');
  const [age, setAge] = useState('24');
  const [heightCm, setHeightCm] = useState('178');
  const [weightKg, setWeightKg] = useState('77');
  const [restingHr, setRestingHr] = useState('58');
  const [attendancePct, setAttendancePct] = useState('92');
  const [email, setEmail] = useState('');
  const [whatsappNumber, setWhatsappNumber] = useState('');
  const [notes, setNotes] = useState('');

  // Detail drawer cached query
  const detailQuery = useQuery({
    queryKey: queryKeys.traineeDetail(selectedTraineeId ?? ''),
    queryFn: () => api.getTraineeDetail(selectedTraineeId!),
    enabled: Boolean(selectedTraineeId),
  });
  const detailLoading = detailQuery.isLoading;
  const detailData = selectedTraineeId ? (detailQuery.data ?? null) : null;

  useEffect(() => {
    if (openCreateTrigger > 0) {
      if (!user) {
        onRequireAuth();
      } else {
        setShowCreate(true);
      }
    }
  }, [openCreateTrigger, user, onRequireAuth]);

  const filtered = trainees.filter((t) => {
    if (platoonFilter !== 'All' && t.platoon !== platoonFilter) return false;
    if (tierFilter !== 'All' && t.prediction.tier !== tierFilter) return false;
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      return (
        t.fullName.toLowerCase().includes(q) ||
        t.serviceId.toLowerCase().includes(q) ||
        t.specialty.toLowerCase().includes(q) ||
        t.clusterName.toLowerCase().includes(q)
      );
    }
    return true;
  });

  async function handleCreateSubmit(e: FormEvent) {
    e.preventDefault();
    setFormError(null);

    if (!user) {
      onRequireAuth();
      return;
    }

    if (!serviceId.trim() || !fullName.trim()) {
      setFormError('Service ID and Full Name are required.');
      return;
    }

    setSaving(true);
    try {
      await api.createTrainee({
        serviceId: serviceId.trim(),
        fullName: fullName.trim(),
        rank: rank.trim(),
        platoon,
        specialty: specialty.trim(),
        age: Number(age),
        heightCm: Number(heightCm),
        weightKg: Number(weightKg),
        restingHr: Number(restingHr),
        attendancePct: Number(attendancePct),
        status: 'Active',
        email: email.trim() || undefined,
        whatsappNumber: whatsappNumber.trim() || undefined,
        notes: notes.trim(),
      });
      setServiceId('');
      setFullName('');
      setEmail('');
      setWhatsappNumber('');
      setNotes('');
      setShowCreate(false);
      await onRefresh();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to add trainee.');
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(id: string) {
    if (!user) {
      onRequireAuth();
      return;
    }
    try {
      await api.deleteTrainee(id);
      if (selectedTraineeId === id) onSelectTrainee(null);
      await onRefresh();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to delete trainee.');
    }
  }

  return (
    <div className="space-y-6">
      {/* Toolbar */}
      <div className="flex flex-col gap-4 rounded-xl border border-slate-200 bg-white p-4 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-1 flex-col gap-3 sm:flex-row sm:items-center">
          <div className="relative flex-1 max-w-sm">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
              aria-hidden="true"
            />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              aria-label="Search trainees"
              placeholder="Search name, ID, specialty, or cluster..."
              className="w-full rounded-lg border border-slate-300 py-2 pl-9 pr-3 text-sm text-slate-900 focus:border-[#1F4E3D] focus:outline-none"
            />
          </div>

          <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1" role="group" aria-label="Filter by platoon">
            {['All', 'Alpha', 'Bravo', 'Charlie'].map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => setPlatoonFilter(p)}
                className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                  platoonFilter === p
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {p}
              </button>
            ))}
          </div>

          <select
            aria-label="Filter by readiness tier"
            value={tierFilter}
            onChange={(e) => setTierFilter(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 focus:border-[#1F4E3D] focus:outline-none"
          >
            <option value="All">All Readiness Tiers</option>
            <option value="Combat Ready">Combat Ready</option>
            <option value="Borderline">Borderline</option>
            <option value="At Risk">At Risk</option>
          </select>
        </div>
      </div>

      {/* Main Content: Table + Optional Side Profile */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
        <div
          className={`rounded-xl border border-slate-200 bg-white ${
            selectedTraineeId ? 'xl:col-span-7' : 'xl:col-span-12'
          }`}
        >
          <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
            <h2 className="font-display text-sm font-semibold text-slate-900">
              Personnel Roster ({filtered.length})
            </h2>
            <span className="text-xs text-slate-500">
              Select a trainee to inspect assessments and ML profile
            </span>
          </div>

          {filtered.length === 0 ? (
            <div className="p-10 text-center">
              <p className="text-sm font-medium text-slate-700">No trainees match the current filter.</p>
              <button
                type="button"
                onClick={() => {
                  setSearch('');
                  setPlatoonFilter('All');
                  setTierFilter('All');
                }}
                className="mt-3 text-xs font-semibold text-[#1F4E3D] hover:underline"
              >
                Reset filters
              </button>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                    <th className="px-4 py-3">Trainee</th>
                    <th className="px-3 py-3">Platoon / Cluster</th>
                    {!selectedTraineeId && <th className="px-4 py-3 text-right">Composite</th>}
                    <th className="px-3 py-3 text-right">RF Prediction</th>
                    {!selectedTraineeId && <th className="px-4 py-3 text-right">2-Mile Run</th>}
                    <th className="px-3 py-3 text-right">Injury Risk</th>
                    <th className="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filtered.map((t) => {
                    const isSelected = selectedTraineeId === t.id;
                    return (
                      <tr
                        key={t.id}
                        className={isSelected ? 'bg-emerald-50/40' : 'hover:bg-slate-50/80'}
                      >
                        <td className="px-4 py-3">
                          <button
                            type="button"
                            onClick={() => onSelectTrainee(t.id)}
                            className="text-left hover:underline"
                          >
                            <p className="font-medium text-slate-900">{t.fullName}</p>
                            <p className="text-xs text-slate-500">
                              <span className="font-mono">{t.serviceId}</span> · {t.rank} · {t.specialty}
                            </p>
                          </button>
                        </td>
                        <td className="px-3 py-3">
                          <p className="text-xs font-medium text-slate-800">{t.platoon} Platoon</p>
                          <p className="text-xs text-slate-500">{t.clusterName}</p>
                        </td>
                        {!selectedTraineeId && (
                          <td className="px-4 py-3 text-right font-mono font-semibold text-slate-900 tabular-nums">
                            {t.latestAssessment ? t.latestAssessment.compositeScore.toFixed(1) : '—'}
                          </td>
                        )}
                        <td className="px-3 py-3 text-right">
                          <p className="font-mono font-semibold text-slate-900 tabular-nums">
                            {t.prediction.readinessScore.toFixed(1)}
                          </p>
                          <p
                            className={`text-xs font-medium ${
                              t.prediction.tier === 'Combat Ready'
                                ? 'text-emerald-700'
                                : t.prediction.tier === 'Borderline'
                                  ? 'text-amber-700'
                                  : 'text-red-700'
                            }`}
                          >
                            {t.prediction.tier}
                          </p>
                        </td>
                        {!selectedTraineeId && (
                          <td className="px-4 py-3 text-right font-mono text-xs text-slate-700 tabular-nums">
                            {t.latestAssessment ? formatRunTime(t.latestAssessment.run2MileSec) : '—'}
                          </td>
                        )}
                        <td className="px-3 py-3 text-right font-mono text-xs font-medium tabular-nums">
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
                        </td>
                        <td className="px-4 py-3 text-right">
                          <div className="inline-flex items-center gap-3">
                            <button
                              type="button"
                              onClick={() => onCallTrainee(t.id)}
                              aria-label={`AI Voice Call ${t.fullName}`}
                              data-testid={`call-trainee-${t.id}`}
                              className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-xs font-semibold text-slate-800 transition-colors hover:border-[#1F4E3D] hover:bg-emerald-50/50 hover:text-[#1F4E3D] whitespace-nowrap"
                            >
                              <PhoneCall className="h-3 w-3" aria-hidden="true" />
                              <span>AI Call</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => onSelectTrainee(t.id)}
                              className="text-xs font-semibold text-[#1F4E3D] hover:underline whitespace-nowrap"
                            >
                              Details
                            </button>
                            {user && (user.role === 'commander' || user.role === 'instructor') && (
                              <button
                                type="button"
                                onClick={() => handleDelete(t.id)}
                                aria-label={`Delete ${t.fullName}`}
                                className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-700"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Trainee Detail Panel */}
        {selectedTraineeId && (
          <div className="rounded-xl border border-slate-200 bg-white p-6 xl:col-span-5">
            <div className="flex items-start justify-between gap-4 border-b border-slate-100 pb-4">
              <div>
                <h3 className="font-display text-lg font-semibold text-slate-900">
                  {detailData?.trainee.fullName ?? 'Loading profile...'}
                </h3>
                {detailData && (
                  <p className="mt-0.5 text-xs text-slate-500">
                    {detailData.trainee.serviceId} · {detailData.trainee.rank} ·{' '}
                    {detailData.trainee.platoon} Platoon · {detailData.trainee.status}
                  </p>
                )}
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {detailData && (
                  <button
                    type="button"
                    onClick={() => onCallTrainee(detailData.trainee.id)}
                    data-testid="detail-start-ai-call"
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#1F4E3D] px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-[#193F31] whitespace-nowrap"
                  >
                    <PhoneCall className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>AI Coaching Call</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onSelectTrainee(null)}
                  aria-label="Close trainee details"
                  className="rounded-md p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            {detailLoading || !detailData ? (
              <div className="py-12 text-center text-sm text-slate-500">
                Loading trainee analytics...
              </div>
            ) : (
              <div className="mt-5 space-y-6">
                {/* Biometrics & Prediction Summary */}
                <div className="grid grid-cols-3 gap-4 border-b border-slate-100 pb-5">
                  <div>
                    <p className="text-xs text-slate-500">Predicted Readiness</p>
                    <p className="mt-1 font-mono text-xl font-semibold text-slate-900 tabular-nums">
                      {detailData.trainee.prediction.readinessScore.toFixed(1)}
                    </p>
                    <p className="font-mono text-[11px] text-slate-500 tabular-nums">
                      CI {detailData.trainee.prediction.confidenceInterval[0]}–
                      {detailData.trainee.prediction.confidenceInterval[1]}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-slate-500">Injury Risk</p>
                    <p className="mt-1 font-mono text-xl font-semibold text-slate-900 tabular-nums">
                      {detailData.trainee.prediction.injuryRiskPct.toFixed(1)}%
                    </p>
                    <p className="text-[11px] text-slate-500">
                      BMI {detailData.trainee.bmi} · HR {detailData.trainee.restingHr}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-slate-500">Cluster Archetype</p>
                    <p className="mt-1 text-sm font-semibold text-slate-900">
                      {detailData.trainee.clusterName}
                    </p>
                    <p className="font-mono text-[11px] text-slate-500 tabular-nums">
                      Attendance {detailData.trainee.attendancePct}%
                    </p>
                  </div>
                </div>

                {/* Random Forest Drivers */}
                <div>
                  <h4 className="text-xs font-semibold text-slate-900">Model Factor Breakdown</h4>
                  <ul className="mt-2 space-y-2">
                    {(detailData.trainee?.prediction?.topDrivers ?? []).map((d, idx) => (
                      <li key={idx} className="text-xs text-slate-600">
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

                {/* Recent Assessments */}
                <div>
                  <h4 className="text-xs font-semibold text-slate-900">
                    Assessment History ({(detailData.assessments ?? []).length})
                  </h4>
                  {(detailData.assessments ?? []).length === 0 ? (
                    <p className="mt-2 text-xs text-slate-500">No assessments logged yet.</p>
                  ) : (
                    <div className="mt-2 divide-y divide-slate-100 text-xs">
                      {(detailData.assessments ?? []).slice(0, 4).map((a) => (
                        <div key={a.id} className="flex items-center justify-between py-2">
                          <div>
                            <span className="font-mono text-slate-700">{a.assessedAt}</span>
                            <span className="ml-2 text-slate-500">
                              PU {a.pushups} · Pull {a.pullups} · Plank {a.plankSec}s · Run{' '}
                              {formatRunTime(a.run2MileSec)}
                            </span>
                          </div>
                          <span className="font-mono font-semibold text-slate-900 tabular-nums">
                            {a.compositeScore.toFixed(1)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Active Recommendations */}
                <div>
                  <h4 className="text-xs font-semibold text-slate-900">Prescribed Protocols</h4>
                  <div className="mt-2 space-y-2.5">
                    {(detailData.recommendations ?? []).map((rec) => (
                      <div key={rec.id} className="border-t border-slate-100 pt-2.5 first:border-t-0 first:pt-0">
                        <p className="text-xs font-semibold text-slate-900">
                          {rec.title}{' '}
                          <span className="font-normal text-slate-500">· {rec.priority} priority</span>
                        </p>
                        <p className="mt-0.5 text-xs text-slate-600">{rec.protocol}</p>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Add Trainee Modal */}
      {showCreate && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="add-trainee-title"
        >
          <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-xl border border-slate-200 bg-white p-6 shadow-lg">
            <div className="flex items-center justify-between">
              <h2 id="add-trainee-title" className="font-display text-lg font-semibold text-slate-900">
                Add New Trainee
              </h2>
              <button
                type="button"
                onClick={() => setShowCreate(false)}
                aria-label="Close add trainee modal"
                className="rounded-md p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleCreateSubmit} noValidate className="mt-4 space-y-4">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="trn-service-id" className="block text-xs font-medium text-slate-700">
                    Service ID *
                  </label>
                  <input
                    id="trn-service-id"
                    type="text"
                    required
                    value={serviceId}
                    onChange={(e) => setServiceId(e.target.value)}
                    placeholder="MF-401"
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-[#1F4E3D] focus:outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="trn-fullname" className="block text-xs font-medium text-slate-700">
                    Full Name *
                  </label>
                  <input
                    id="trn-fullname"
                    type="text"
                    required
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="SPC Jordan Ramirez"
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-[#1F4E3D] focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label htmlFor="trn-rank" className="block text-xs font-medium text-slate-700">
                    Rank
                  </label>
                  <input
                    id="trn-rank"
                    type="text"
                    value={rank}
                    onChange={(e) => setRank(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-[#1F4E3D] focus:outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="trn-platoon" className="block text-xs font-medium text-slate-700">
                    Platoon
                  </label>
                  <select
                    id="trn-platoon"
                    value={platoon}
                    onChange={(e) => setPlatoon(e.target.value as PlatoonName)}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-[#1F4E3D] focus:outline-none"
                  >
                    <option value="Alpha">Alpha</option>
                    <option value="Bravo">Bravo</option>
                    <option value="Charlie">Charlie</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="trn-specialty" className="block text-xs font-medium text-slate-700">
                    Specialty
                  </label>
                  <input
                    id="trn-specialty"
                    type="text"
                    value={specialty}
                    onChange={(e) => setSpecialty(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-[#1F4E3D] focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
                <div>
                  <label htmlFor="trn-age" className="block text-xs font-medium text-slate-700">
                    Age
                  </label>
                  <input
                    id="trn-age"
                    type="number"
                    min={18}
                    max={55}
                    value={age}
                    onChange={(e) => setAge(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-2 font-mono text-sm focus:border-[#1F4E3D] focus:outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="trn-height" className="block text-xs font-medium text-slate-700">
                    Height (cm)
                  </label>
                  <input
                    id="trn-height"
                    type="number"
                    min={140}
                    max={220}
                    value={heightCm}
                    onChange={(e) => setHeightCm(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-2 font-mono text-sm focus:border-[#1F4E3D] focus:outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="trn-weight" className="block text-xs font-medium text-slate-700">
                    Weight (kg)
                  </label>
                  <input
                    id="trn-weight"
                    type="number"
                    min={42}
                    max={160}
                    value={weightKg}
                    onChange={(e) => setWeightKg(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-2 font-mono text-sm focus:border-[#1F4E3D] focus:outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="trn-hr" className="block text-xs font-medium text-slate-700">
                    Rest HR
                  </label>
                  <input
                    id="trn-hr"
                    type="number"
                    min={40}
                    max={110}
                    value={restingHr}
                    onChange={(e) => setRestingHr(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-2 font-mono text-sm focus:border-[#1F4E3D] focus:outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="trn-att" className="block text-xs font-medium text-slate-700">
                    Attend %
                  </label>
                  <input
                    id="trn-att"
                    type="number"
                    min={0}
                    max={100}
                    value={attendancePct}
                    onChange={(e) => setAttendancePct(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-2 font-mono text-sm focus:border-[#1F4E3D] focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="trn-email" className="block text-xs font-medium text-slate-700">
                    Gmail / Email (for reports)
                  </label>
                  <input
                    id="trn-email"
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="trainee@gmail.com"
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-[#1F4E3D] focus:outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="trn-whatsapp" className="block text-xs font-medium text-slate-700">
                    WhatsApp Number (with country code)
                  </label>
                  <input
                    id="trn-whatsapp"
                    type="tel"
                    value={whatsappNumber}
                    onChange={(e) => setWhatsappNumber(e.target.value)}
                    placeholder="+1 555 234 5678"
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm focus:border-[#1F4E3D] focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="trn-notes" className="block text-xs font-medium text-slate-700">
                  Instructor Notes
                </label>
                <textarea
                  id="trn-notes"
                  rows={2}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Initial conditioning notes or medical clearance..."
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-[#1F4E3D] focus:outline-none"
                />
              </div>

              {formError && (
                <div
                  role="alert"
                  className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800"
                >
                  {formError}
                </div>
              )}

              <div className="flex justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setShowCreate(false)}
                  className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="rounded-lg bg-[#1F4E3D] px-4 py-2 text-xs font-semibold text-white hover:bg-[#193F31] disabled:opacity-60"
                >
                  {saving ? 'Saving...' : 'Save Trainee'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
