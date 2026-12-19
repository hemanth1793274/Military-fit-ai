import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  Copy,
  FileText,
  Loader2,
  Phone,
  PhoneCall,
  PhoneOff,
  RefreshCw,
  Smartphone,
  X,
} from 'lucide-react';
import { api } from '../api/client';
import type { AuthUser, TraineeEnriched } from '../types/domain';
import { normalizeE164PhoneNumber } from '../utils/telephonyAudio';
import {
  AGENT_CALL_VOICES,
  formatCallDuration,
  type AgentCallVoiceId,
  type OptimizationMethod,
} from '../utils/traineeCallBriefing';

export interface TraineeCallLaunchConfig {
  traineeId: string;
  phoneNumber?: string;
  focusTopic?: string;
  voiceName?: AgentCallVoiceId;
  autoConnect?: boolean;
}

interface TraineeVoiceCallModalProps {
  open: boolean;
  config: TraineeCallLaunchConfig | null;
  trainees: TraineeEnriched[];
  user: AuthUser | null;
  onRequireAuth: () => void;
  onRefresh?: () => Promise<void>;
  onClose: () => void;
}

interface TranscriptMessage {
  id: string;
  speaker: 'agent' | 'trainee';
  text: string;
  timestamp: string;
}

interface CallBriefingState {
  traineeId: string;
  traineeName: string;
  serviceId: string;
  rank: string;
  platoon: string;
  specialty: string;
  readinessScore: number;
  readinessTier: string;
  injuryRiskPct: number;
  clusterName: string;
  trendDelta: number;
  phoneNumber?: string;
  email?: string;
  metricsSummary: {
    pushups: string;
    situps: string;
    pullups: string;
    plank: string;
    run2Mile: string;
    vo2Max: string;
    bmi: string;
    restingHr: string;
    attendancePct: string;
  };
  optimizationMethods: OptimizationMethod[];
}

interface PostCallSummaryState {
  headline: string;
  keyTakeaways: string[];
  actionPlan: Array<{ title: string; protocol: string; timeframe: string }>;
  followUpFocus: string;
}

type MobileCallStatus =
  | 'idle'
  | 'initiating'
  | 'ringing'
  | 'in-progress'
  | 'completed'
  | 'failed'
  | 'no-answer'
  | 'busy'
  | 'canceled';

export function TraineeVoiceCallModal({
  open,
  config,
  trainees,
  user,
  onRequireAuth,
  onRefresh,
  onClose,
}: TraineeVoiceCallModalProps) {
  const [selectedTraineeId, setSelectedTraineeId] = useState<string>('');
  const [mobileNumber, setMobileNumber] = useState<string>('');
  const [saveNumberToProfile, setSaveNumberToProfile] = useState<boolean>(true);
  const [voiceName, setVoiceName] = useState<AgentCallVoiceId>('Charon');
  const [focusTopic, setFocusTopic] = useState<string>('');
  const [briefing, setBriefing] = useState<CallBriefingState | null>(null);
  const [twilioConfigured, setTwilioConfigured] = useState(false);
  const [twilioStatus, setTwilioStatus] = useState<{
    hasAccountSid: boolean;
    hasPhoneNumber: boolean;
    hasAuthToken: boolean;
    hasApiKeySid: boolean;
    hasApiKeySecret: boolean;
    hasValidAccountSidPrefix: boolean;
    error: string | null;
  } | null>(null);
  const [loadingBriefing, setLoadingBriefing] = useState(false);
  const [recheckingEnv, setRecheckingEnv] = useState(false);

  const [durationSec, setDurationSec] = useState(0);
  const [callError, setCallError] = useState<string | null>(null);
  const [statusNote, setStatusNote] = useState<string | null>(null);

  const [transcript, setTranscript] = useState<TranscriptMessage[]>([]);
  const [summary, setSummary] = useState<PostCallSummaryState | null>(null);
  const [generatingSummary, setGeneratingSummary] = useState(false);
  const [copiedSummary, setCopiedSummary] = useState(false);
  const [placingPhoneCall, setPlacingPhoneCall] = useState(false);
  const [hangingUpMobile, setHangingUpMobile] = useState(false);
  const [phoneCallNotice, setPhoneCallNotice] = useState<string | null>(null);
  const [mobileSessionId, setMobileSessionId] = useState<string | null>(null);
  const [mobileCallStatus, setMobileCallStatus] = useState<MobileCallStatus>('idle');

  const mobilePollRef = useRef<number | null>(null);
  const mobileNumberDirtyRef = useRef<boolean>(false);
  const mobileInputRef = useRef<HTMLInputElement | null>(null);
  const pendingMobileCallRef = useRef<string | null>(null);
  const transcriptEndRef = useRef<HTMLDivElement | null>(null);
  const autoConnectHandledRef = useRef<string | null>(null);

  useEffect(() => {
    transcriptEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [transcript]);

  function stopMobilePolling() {
    if (mobilePollRef.current !== null) {
      window.clearInterval(mobilePollRef.current);
      mobilePollRef.current = null;
    }
  }

  // Sync incoming launch config when modal opens/closes
  useEffect(() => {
    if (!open) {
      stopMobilePolling();
      setMobileSessionId(null);
      setMobileCallStatus('idle');
      autoConnectHandledRef.current = null;
      pendingMobileCallRef.current = null;
      return;
    }

    const nextTraineeId = config?.traineeId || trainees[0]?.id || '';
    setSelectedTraineeId(nextTraineeId);
    mobileNumberDirtyRef.current = Boolean(config?.phoneNumber);
    setMobileNumber(config?.phoneNumber ?? '');
    setFocusTopic(config?.focusTopic ?? '');
    setVoiceName(config?.voiceName ?? 'Charon');
    setTranscript([]);
    setSummary(null);
    setCallError(null);
    setStatusNote(null);
    setPhoneCallNotice(null);
    setMobileSessionId(null);
    setMobileCallStatus('idle');
    setDurationSec(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, config]);

  // Cleanup polling on unmount
  useEffect(() => {
    return () => {
      stopMobilePolling();
    };
  }, []);

  // Ensure a trainee is selected if the roster finishes loading after modal opens
  useEffect(() => {
    if (open && !selectedTraineeId && trainees.length > 0) {
      setSelectedTraineeId(config?.traineeId || trainees[0].id);
    }
  }, [open, selectedTraineeId, trainees, config]);

  // Resume a pending direct mobile call automatically after the user signs in
  useEffect(() => {
    if (!open || !user || !pendingMobileCallRef.current) return;
    const queuedNumber = pendingMobileCallRef.current;
    pendingMobileCallRef.current = null;
    setStatusNote(null);
    void handleStartMobileCall(queuedNumber);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, user]);

  const refreshCallBriefing = (traineeId: string) => {
    setLoadingBriefing(true);
    setCallError(null);
    return api
      .getTraineeCallBriefing(traineeId)
      .then((res) => {
        setBriefing(res.briefing);
        setTwilioConfigured(res.twilioConfigured);
        setTwilioStatus(res.twilioStatus ?? null);
        if (!mobileNumberDirtyRef.current) {
          setMobileNumber(res.briefing.phoneNumber ?? '');
        }
      })
      .catch((err) => {
        setCallError(err instanceof Error ? err.message : 'Unable to load trainee call briefing.');
      })
      .finally(() => {
        setLoadingBriefing(false);
      });
  };

  // Load trainee performance briefing whenever selectedTraineeId changes while open
  useEffect(() => {
    if (!open || !selectedTraineeId) return;
    let cancelled = false;
    setLoadingBriefing(true);
    setCallError(null);
    api
      .getTraineeCallBriefing(selectedTraineeId)
      .then((res) => {
        if (cancelled) return;
        setBriefing(res.briefing);
        setTwilioConfigured(res.twilioConfigured);
        setTwilioStatus(res.twilioStatus ?? null);
        if (!mobileNumberDirtyRef.current) {
          setMobileNumber(res.briefing.phoneNumber ?? '');
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setCallError(err instanceof Error ? err.message : 'Unable to load trainee call briefing.');
      })
      .finally(() => {
        if (!cancelled) setLoadingBriefing(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, selectedTraineeId]);

  // Auto-dial trainee mobile when launched directly by the AI Command Agent (if ready)
  useEffect(() => {
    if (!open || !config?.autoConnect || !briefing) return;
    const launchKey = `${config.traineeId}:${config.phoneNumber ?? ''}:${config.focusTopic ?? ''}:${config.voiceName ?? ''}`;
    if (autoConnectHandledRef.current === launchKey) return;
    if (briefing.traineeId !== config.traineeId) return;
    autoConnectHandledRef.current = launchKey;

    const targetMobile = (config.phoneNumber || briefing.phoneNumber || '').trim();
    if (targetMobile) {
      setMobileNumber(targetMobile);
    }
    if (twilioConfigured && user && normalizeE164PhoneNumber(targetMobile)) {
      void handleStartMobileCall(targetMobile);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, config, briefing, twilioConfigured, user]);

  async function handleGenerateSummary() {
    if (!briefing || generatingSummary) return;
    setGeneratingSummary(true);
    setCallError(null);
    try {
      const res = await api.generateCallSummary({
        traineeId: briefing.traineeId,
        focusTopic: focusTopic || undefined,
        transcript: transcript.map((t) => ({ speaker: t.speaker, text: t.text })),
      });
      setSummary(res.summary);
    } catch (err) {
      setCallError(
        err instanceof Error ? err.message : 'Unable to generate post-call optimization plan.'
      );
    } finally {
      setGeneratingSummary(false);
    }
  }

  async function handleCopySummary() {
    if (!summary || !briefing) return;
    const text = [
      `MILITARY-FIT AI — Direct Mobile Coaching Summary (${briefing.traineeName})`,
      summary.headline,
      '',
      'Key Takeaways:',
      ...summary.keyTakeaways.map((k) => `- ${k}`),
      '',
      'Optimization Action Plan:',
      ...summary.actionPlan.map((a, i) => `${i + 1}. ${a.title} (${a.timeframe}): ${a.protocol}`),
      '',
      `Next Follow-Up: ${summary.followUpFocus}`,
    ].join('\n');
    try {
      await navigator.clipboard.writeText(text);
      setCopiedSummary(true);
      setTimeout(() => setCopiedSummary(false), 2200);
    } catch {
      // Clipboard blocked
    }
  }

  function startMobileCallPolling(sessionId: string) {
    stopMobilePolling();
    mobilePollRef.current = window.setInterval(() => {
      void api
        .getMobileCallSession(sessionId)
        .then((res) => {
          const s = res.session;
          setMobileCallStatus(s.status);
          setDurationSec(s.durationSec);
          if (s.transcript.length > 0) {
            setTranscript(s.transcript);
          }
          if (s.errorMessage) {
            setCallError(s.errorMessage);
          }
          if (
            s.status === 'completed' ||
            s.status === 'failed' ||
            s.status === 'no-answer' ||
            s.status === 'busy' ||
            s.status === 'canceled'
          ) {
            stopMobilePolling();
          }
        })
        .catch(() => {
          // Transient poll hiccup — will retry on next tick
        });
    }, 1200);
  }

  async function handleStartMobileCall(overrideNumber?: string) {
    const targetTraineeId = briefing?.traineeId || selectedTraineeId;
    if (!targetTraineeId) {
      setCallError('Select a trainee before placing a mobile call.');
      return;
    }

    const rawTarget = (overrideNumber ?? mobileNumber).trim();
    const normalized = normalizeE164PhoneNumber(rawTarget);
    if (!normalized) {
      setCallError(
        'Enter a valid trainee mobile number with country code (e.g. +91 98765 43210 or +1 555 234 5678).'
      );
      mobileInputRef.current?.focus();
      return;
    }

    if (briefing && !twilioConfigured) {
      setCallError(
        'Direct AI mobile calling requires TWILIO_ACCOUNT_SID (AC...), TWILIO_PHONE_NUMBER, and either TWILIO_AUTH_TOKEN or TWILIO_API_KEY_SID + TWILIO_API_KEY_SECRET in Settings > Secrets. You can also use "Dial from Device" right now.'
      );
      return;
    }

    if (!user) {
      pendingMobileCallRef.current = normalized;
      setCallError(null);
      setStatusNote('Sign in to place the direct outbound mobile call — dialing will start once authenticated.');
      onRequireAuth();
      return;
    }

    setPlacingPhoneCall(true);
    setPhoneCallNotice(null);
    setStatusNote(null);
    setCallError(null);
    setSummary(null);
    setTranscript([]);
    setDurationSec(0);
    const targetTraineeName =
      briefing?.traineeName ?? trainees.find((t) => t.id === targetTraineeId)?.fullName ?? 'the trainee';

    try {
      const res = await api.placeTraineePhoneCall({
        traineeId: targetTraineeId,
        to: normalized,
        voiceName,
        focusTopic: focusTopic || undefined,
        saveNumberToProfile: saveNumberToProfile && normalized !== briefing?.phoneNumber,
      });
      setMobileNumber(normalized);
      setMobileSessionId(res.session.sessionId);
      setMobileCallStatus(res.session.status);
      setPhoneCallNotice(
        `Dialing ${normalized} — when ${targetTraineeName} answers, the AI Performance Coach will engage live on their mobile.`
      );
      startMobileCallPolling(res.session.sessionId);
      if (saveNumberToProfile && normalized !== briefing?.phoneNumber && onRefresh) {
        void onRefresh();
      }
    } catch (err) {
      setCallError(err instanceof Error ? err.message : 'Unable to place direct mobile call.');
    } finally {
      setPlacingPhoneCall(false);
    }
  }

  async function handleHangupMobileCall() {
    if (!mobileSessionId || hangingUpMobile) return;
    setHangingUpMobile(true);
    try {
      const res = await api.hangupMobileCallSession(mobileSessionId);
      stopMobilePolling();
      setMobileCallStatus('completed');
      setDurationSec(res.session.durationSec);
      if (res.session.transcript.length > 0) {
        setTranscript(res.session.transcript);
      }
      setPhoneCallNotice('Mobile coaching call ended.');
    } catch (err) {
      setCallError(err instanceof Error ? err.message : 'Unable to hang up mobile call.');
    } finally {
      setHangingUpMobile(false);
    }
  }

  if (!open) return null;

  const isMobileActive =
    mobileCallStatus === 'initiating' ||
    mobileCallStatus === 'ringing' ||
    mobileCallStatus === 'in-progress';
  const normalizedMobileInput = normalizeE164PhoneNumber(mobileNumber);
  const barMultipliers = [0.45, 0.78, 1.0, 0.88, 0.62, 0.94, 0.72, 0.42];

  const headerStatusText =
    mobileCallStatus === 'in-progress'
      ? `Mobile Live · ${formatCallDuration(durationSec)}`
      : mobileCallStatus === 'ringing' || mobileCallStatus === 'initiating'
        ? 'Ringing Mobile...'
        : mobileCallStatus === 'completed'
          ? `Mobile Ended · ${formatCallDuration(durationSec)}`
          : mobileCallStatus !== 'idle'
            ? `${mobileCallStatus} · ${formatCallDuration(durationSec)}`
            : 'Ready to dial';

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/65 p-3 sm:p-5"
      role="dialog"
      aria-modal="true"
      aria-labelledby="trainee-call-title"
      data-testid="trainee-voice-call-modal"
    >
      <div className="flex max-h-[92dvh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
        {/* Top Call Header */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 bg-[#0F172A] px-5 py-4 text-white">
          <div className="flex items-center gap-3 min-w-0">
            <div
              className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
                mobileCallStatus === 'in-progress'
                  ? 'bg-emerald-600 text-white'
                  : 'bg-[#1F4E3D] text-emerald-200'
              }`}
            >
              <Smartphone className="h-5 w-5" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h2 id="trainee-call-title" className="truncate font-display text-base font-semibold text-white">
                Direct Mobile AI Call
                {briefing ? ` · ${briefing.traineeName}` : ''}
              </h2>
              <p className="truncate text-xs text-slate-300">
                {briefing
                  ? `${briefing.serviceId} · ${briefing.rank} · ${briefing.platoon} Platoon · ${briefing.readinessTier}`
                  : 'Select a trainee and enter their mobile number to start a direct AI coaching call'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <span
              data-testid="call-status-label"
              className="font-mono text-xs text-slate-200 tabular-nums"
            >
              {headerStatusText}
            </span>
            <button
              type="button"
              onClick={() => {
                stopMobilePolling();
                onClose();
              }}
              aria-label="Close direct mobile call console"
              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Main Split Body */}
        <div className="grid min-h-0 flex-1 grid-cols-1 overflow-y-auto lg:grid-cols-12 lg:overflow-hidden">
          {/* Left: Direct Mobile Dialer & Live Transcript (7 cols) */}
          <div className="flex min-h-0 flex-col border-b border-slate-200 lg:col-span-7 lg:border-b-0 lg:border-r">
            {/* Configuration Strip */}
            <div className="shrink-0 space-y-3 border-b border-slate-200 bg-slate-50/70 px-5 py-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="call-trainee-select" className="block text-[11px] font-medium text-slate-600">
                    Trainee
                  </label>
                  <select
                    id="call-trainee-select"
                    disabled={isMobileActive}
                    value={selectedTraineeId}
                    onChange={(e) => {
                      mobileNumberDirtyRef.current = false;
                      setSelectedTraineeId(e.target.value);
                    }}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-900 focus:border-[#1F4E3D] focus:outline-none disabled:bg-slate-100"
                  >
                    {trainees.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.fullName} ({t.platoon} · {t.prediction.readinessScore.toFixed(0)}/100)
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor="call-voice-select" className="block text-[11px] font-medium text-slate-600">
                    AI Coach Voice
                  </label>
                  <select
                    id="call-voice-select"
                    disabled={isMobileActive}
                    value={voiceName}
                    onChange={(e) => setVoiceName(e.target.value as AgentCallVoiceId)}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-900 focus:border-[#1F4E3D] focus:outline-none disabled:bg-slate-100"
                  >
                    {AGENT_CALL_VOICES.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-12 sm:items-end">
                <div className="sm:col-span-8">
                  <label htmlFor="call-mobile-number" className="block text-[11px] font-medium text-slate-600">
                    Trainee Mobile Number (with country code)
                  </label>
                  <input
                    ref={mobileInputRef}
                    id="call-mobile-number"
                    type="tel"
                    disabled={isMobileActive}
                    value={mobileNumber}
                    onChange={(e) => {
                      mobileNumberDirtyRef.current = true;
                      setMobileNumber(e.target.value);
                    }}
                    data-testid="call-mobile-input"
                    placeholder="+91 98765 43210 or +1 555 234 5678"
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-mono text-xs text-slate-900 placeholder:font-sans placeholder:text-slate-400 focus:border-[#1F4E3D] focus:outline-none disabled:bg-slate-100"
                  />
                </div>
                <label className="flex items-center gap-1.5 pb-1.5 text-[11px] text-slate-600 sm:col-span-4">
                  <input
                    type="checkbox"
                    disabled={isMobileActive}
                    checked={saveNumberToProfile}
                    onChange={(e) => setSaveNumberToProfile(e.target.checked)}
                    className="h-3.5 w-3.5 rounded border-slate-300 accent-[#1F4E3D]"
                  />
                  <span>Save to trainee profile</span>
                </label>
              </div>

              <div>
                <label htmlFor="call-focus-input" className="block text-[11px] font-medium text-slate-600">
                  Coaching Discussion Focus (optional)
                </label>
                <input
                  id="call-focus-input"
                  type="text"
                  disabled={isMobileActive}
                  value={focusTopic}
                  onChange={(e) => setFocusTopic(e.target.value)}
                  placeholder="e.g. Improve 2-mile run pace, lower injury risk, refine push-up depth..."
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-[#1F4E3D] focus:outline-none disabled:bg-slate-100"
                />
              </div>
            </div>

            {/* Direct Mobile Call Controls */}
            <div className="shrink-0 border-b border-slate-200 bg-white px-5 py-4">
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <div
                      aria-hidden="true"
                      className="flex h-10 items-center gap-1 rounded-lg bg-slate-900 px-3"
                    >
                      {barMultipliers.map((mult, idx) => {
                        const activeHeight =
                          mobileCallStatus === 'in-progress'
                            ? Math.max(24, Math.min(92, Math.round(74 * mult)))
                            : mobileCallStatus === 'ringing' || mobileCallStatus === 'initiating'
                              ? Math.max(20, Math.round(45 * mult))
                              : 18;
                        return (
                          <span
                            key={idx}
                            className={`w-1 rounded-full transition-all duration-300 ${
                              mobileCallStatus === 'in-progress'
                                ? 'bg-emerald-400'
                                : mobileCallStatus === 'ringing' || mobileCallStatus === 'initiating'
                                  ? 'bg-amber-400'
                                  : 'bg-slate-600'
                            }`}
                            style={{ height: `${activeHeight}%` }}
                          />
                        );
                      })}
                    </div>

                    <div>
                      <p className="text-xs font-semibold text-slate-900">
                        {mobileCallStatus === 'in-progress'
                          ? `AI Coach live on mobile with ${briefing?.traineeName ?? 'trainee'}`
                          : mobileCallStatus === 'ringing' || mobileCallStatus === 'initiating'
                            ? `Ringing ${mobileNumber}...`
                            : mobileCallStatus === 'completed'
                              ? 'Direct mobile coaching call completed'
                              : mobileCallStatus === 'no-answer'
                                ? 'Trainee did not answer mobile call'
                                : mobileCallStatus === 'busy'
                                  ? 'Trainee mobile line was busy'
                                  : 'Dial trainee mobile for live two-way AI coaching'}
                      </p>
                      <p className="mt-0.5 text-[11px] text-slate-500">
                        {twilioConfigured
                          ? 'Twilio Media Streams + Gemini Live two-way mobile voice ready'
                          : 'Add Twilio secrets in Settings > Secrets for automated mobile calls'}
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {!isMobileActive ? (
                      <button
                        type="button"
                        disabled={!selectedTraineeId || placingPhoneCall}
                        onClick={() => void handleStartMobileCall()}
                        data-testid="call-mobile-btn"
                        className="inline-flex items-center gap-1.5 rounded-lg bg-[#1F4E3D] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#193F31] disabled:opacity-50"
                      >
                        {placingPhoneCall ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                        ) : (
                          <PhoneCall className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                        <span>
                          {placingPhoneCall
                            ? 'Dialing Mobile...'
                            : mobileCallStatus === 'completed'
                              ? 'Call Mobile Again'
                              : 'Call Trainee Mobile'}
                        </span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={hangingUpMobile}
                        onClick={() => void handleHangupMobileCall()}
                        data-testid="hangup-mobile-btn"
                        className="inline-flex items-center gap-1.5 rounded-lg bg-red-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-red-800 disabled:opacity-50"
                      >
                        <PhoneOff className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>{hangingUpMobile ? 'Ending...' : 'End Mobile Call'}</span>
                      </button>
                    )}

                    {normalizedMobileInput && !isMobileActive && (
                      <a
                        href={`tel:${normalizedMobileInput}`}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                      >
                        <Phone className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Dial from Device</span>
                      </a>
                    )}
                  </div>
                </div>

                {!twilioConfigured && (
                  <div
                    data-testid="twilio-setup-notice"
                    className="rounded-lg border border-amber-200 bg-amber-50/70 px-3 py-2.5 text-xs text-amber-900"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="font-semibold">
                        {twilioStatus?.hasAccountSid || twilioStatus?.hasPhoneNumber || twilioStatus?.hasAuthToken
                          ? 'Finish Twilio environment setup'
                          : 'Twilio environment variables not detected on server yet'}
                      </p>
                      <button
                        type="button"
                        disabled={recheckingEnv || !selectedTraineeId}
                        onClick={() => {
                          if (!selectedTraineeId) return;
                          setRecheckingEnv(true);
                          void refreshCallBriefing(selectedTraineeId).finally(() =>
                            setRecheckingEnv(false)
                          );
                        }}
                        className="inline-flex items-center gap-1 rounded border border-amber-300 bg-white px-2 py-0.5 text-[11px] font-semibold text-amber-900 hover:bg-amber-100 disabled:opacity-50"
                      >
                        <RefreshCw
                          className={`h-3 w-3 ${recheckingEnv ? 'animate-spin' : ''}`}
                          aria-hidden="true"
                        />
                        <span>Re-check Env</span>
                      </button>
                    </div>
                    {twilioStatus && (
                      <div className="mt-2 grid grid-cols-1 gap-1.5 font-mono text-[11px] sm:grid-cols-3">
                        <span
                          className={`rounded px-2 py-1 ${
                            twilioStatus.hasAccountSid && twilioStatus.hasValidAccountSidPrefix
                              ? 'bg-emerald-100 text-emerald-900'
                              : 'bg-white/80 text-amber-900'
                          }`}
                        >
                          TWILIO_ACCOUNT_SID: {twilioStatus.hasAccountSid ? (twilioStatus.hasValidAccountSidPrefix ? 'Set' : 'Invalid (AC...)') : 'Missing'}
                        </span>
                        <span
                          className={`rounded px-2 py-1 ${
                            twilioStatus.hasPhoneNumber
                              ? 'bg-emerald-100 text-emerald-900'
                              : 'bg-white/80 text-amber-900'
                          }`}
                        >
                          TWILIO_PHONE_NUMBER: {twilioStatus.hasPhoneNumber ? 'Set' : 'Missing'}
                        </span>
                        <span
                          className={`rounded px-2 py-1 ${
                            twilioStatus.hasAuthToken || (twilioStatus.hasApiKeySid && twilioStatus.hasApiKeySecret)
                              ? 'bg-emerald-100 text-emerald-900'
                              : 'bg-white/80 text-amber-900'
                          }`}
                        >
                          {twilioStatus.hasAuthToken || (twilioStatus.hasApiKeySid && twilioStatus.hasApiKeySecret)
                            ? 'Auth Token / API Key: Set'
                            : twilioStatus.hasApiKeySecret && !twilioStatus.hasApiKeySid
                              ? 'TWILIO_API_KEY_SID: Missing (Secret Set)'
                              : twilioStatus.hasApiKeySid && !twilioStatus.hasApiKeySecret
                                ? 'TWILIO_API_KEY_SECRET: Missing (SID Set)'
                                : 'Auth Token / API Key: Missing'}
                        </span>
                      </div>
                    )}
                    <p className="mt-2 leading-relaxed text-amber-800">
                      Save them in AI Studio <strong>Settings &gt; Secrets</strong> (and refresh preview) or create a local <span className="font-mono">.env</span> file in the project root, then click <strong>Re-check Env</strong>.
                    </p>
                  </div>
                )}
              </div>

              {callError && (
                <div
                  role="alert"
                  className="mt-3 flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800"
                >
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>{callError}</span>
                </div>
              )}

              {statusNote && !callError && (
                <p className="mt-2.5 text-xs text-amber-800">{statusNote}</p>
              )}

              {phoneCallNotice && (
                <p className="mt-2.5 text-xs font-medium text-emerald-700">{phoneCallNotice}</p>
              )}
            </div>

            {/* Live Mobile Call Transcript Feed */}
            <div className="flex-1 space-y-3 overflow-y-auto bg-slate-50/50 p-5" data-testid="call-transcript">
              {transcript.length === 0 ? (
                <div className="flex h-full min-h-[180px] flex-col items-center justify-center text-center">
                  <p className="text-sm font-medium text-slate-700">
                    {mobileCallStatus === 'ringing' || mobileCallStatus === 'initiating'
                      ? `Ringing ${mobileNumber}...`
                      : mobileCallStatus === 'in-progress'
                        ? 'Trainee answered — AI Coach is speaking live on their mobile...'
                        : 'Live Mobile Call Transcript'}
                  </p>
                  <p className="mt-1 max-w-sm text-xs text-slate-500">
                    When the trainee picks up their mobile phone, the AI coach greets them by name, discusses their metrics, and engages in a live two-way voice conversation.
                  </p>
                </div>
              ) : (
                transcript.map((item) => (
                  <div
                    key={item.id}
                    className={`flex flex-col ${item.speaker === 'trainee' ? 'items-end' : 'items-start'}`}
                  >
                    <span className="mb-1 text-[11px] font-medium text-slate-500">
                      {item.speaker === 'agent' ? 'AI Performance Coach' : briefing?.traineeName ?? 'Trainee'} ·{' '}
                      {item.timestamp}
                    </span>
                    <div
                      className={`max-w-[88%] rounded-xl px-3.5 py-2.5 text-xs leading-relaxed ${
                        item.speaker === 'agent'
                          ? 'border border-slate-200 bg-white text-slate-800'
                          : 'bg-[#1F4E3D] text-white'
                      }`}
                    >
                      {item.text}
                    </div>
                  </div>
                ))
              )}
              <div ref={transcriptEndRef} />
            </div>

            <div className="flex shrink-0 items-center justify-between gap-2 border-t border-slate-200 bg-white px-5 py-3 text-[11px] text-slate-500">
              <span>
                Two-way voice streams directly to the trainee&apos;s mobile phone; transcript syncs here live.
              </span>
            </div>
          </div>

          {/* Right: Trainee Performance Dossier & Optimization Methods (5 cols) */}
          <div className="flex min-h-0 flex-col overflow-y-auto bg-white p-5 lg:col-span-5">
            {loadingBriefing || !briefing ? (
              <div className="flex flex-1 items-center justify-center py-12 text-xs text-slate-500">
                <Loader2 className="mr-2 h-4 w-4 animate-spin text-[#1F4E3D]" aria-hidden="true" />
                Loading trainee performance dossier...
              </div>
            ) : (
              <div className="space-y-6">
                {/* Performance Baseline */}
                <div>
                  <h3 className="font-display text-sm font-semibold text-slate-900">
                    Live Performance Snapshot
                  </h3>
                  <div className="mt-3 grid grid-cols-3 gap-3 border-y border-slate-100 py-3.5">
                    <div>
                      <p className="text-[11px] text-slate-500">Readiness</p>
                      <p className="mt-0.5 font-mono text-lg font-semibold text-slate-900 tabular-nums">
                        {briefing.readinessScore.toFixed(1)}
                      </p>
                      <p
                        className={`text-[11px] font-medium ${
                          briefing.readinessTier === 'Combat Ready'
                            ? 'text-emerald-700'
                            : briefing.readinessTier === 'Borderline'
                              ? 'text-amber-700'
                              : 'text-red-700'
                        }`}
                      >
                        {briefing.readinessTier}
                      </p>
                    </div>
                    <div>
                      <p className="text-[11px] text-slate-500">Injury Risk</p>
                      <p
                        className={`mt-0.5 font-mono text-lg font-semibold tabular-nums ${
                          briefing.injuryRiskPct >= 35
                            ? 'text-red-700'
                            : briefing.injuryRiskPct >= 24
                              ? 'text-amber-700'
                              : 'text-emerald-700'
                        }`}
                      >
                        {briefing.injuryRiskPct.toFixed(1)}%
                      </p>
                      <p className="font-mono text-[11px] text-slate-500 tabular-nums">
                        HR {briefing.metricsSummary.restingHr}
                      </p>
                    </div>
                    <div>
                      <p className="text-[11px] text-slate-500">2-Mile Run</p>
                      <p className="mt-0.5 font-mono text-lg font-semibold text-slate-900 tabular-nums">
                        {briefing.metricsSummary.run2Mile}
                      </p>
                      <p className="font-mono text-[11px] text-slate-500 tabular-nums">
                        Attend {briefing.metricsSummary.attendancePct}
                      </p>
                    </div>
                  </div>
                  <p className="mt-2.5 font-mono text-[11px] text-slate-500 tabular-nums">
                    Push-ups {briefing.metricsSummary.pushups} · Pull-ups {briefing.metricsSummary.pullups} · Plank{' '}
                    {briefing.metricsSummary.plank} · BMI {briefing.metricsSummary.bmi}
                  </p>
                </div>

                {/* Suggested Optimization Methods */}
                <div>
                  <h3 className="font-display text-sm font-semibold text-slate-900">
                    Optimization Methods for This Call
                  </h3>
                  <p className="mt-0.5 text-xs text-slate-500">
                    Evidence-based protocols loaded directly into the AI coach briefing
                  </p>

                  <div className="mt-3 divide-y divide-slate-100">
                    {briefing.optimizationMethods.map((method) => (
                      <div key={method.id} className="py-3 first:pt-0 last:pb-0">
                        <div className="flex items-baseline justify-between gap-2">
                          <p className="text-xs font-semibold text-slate-900">{method.title}</p>
                          <span
                            className={`shrink-0 text-[11px] font-semibold ${
                              method.priority === 'High'
                                ? 'text-red-700'
                                : method.priority === 'Medium'
                                  ? 'text-amber-700'
                                  : 'text-emerald-700'
                            }`}
                          >
                            {method.priority}
                          </span>
                        </div>
                        <p className="mt-1 text-xs leading-relaxed text-slate-600">{method.method}</p>
                        <p className="mt-1 font-mono text-[11px] text-[#1F4E3D]">{method.target}</p>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Post-Call Optimization Plan Generator */}
                <div className="border-t border-slate-200 pt-4">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="font-display text-sm font-semibold text-slate-900">
                      Post-Call Optimization Brief
                    </h3>
                    <button
                      type="button"
                      disabled={generatingSummary}
                      onClick={() => void handleGenerateSummary()}
                      data-testid="generate-call-summary-btn"
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50"
                    >
                      {generatingSummary ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      ) : (
                        <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                      <span>{generatingSummary ? 'Synthesizing...' : summary ? 'Refresh Brief' : 'Generate Brief'}</span>
                    </button>
                  </div>

                  {summary && (
                    <div className="mt-3 space-y-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
                      <div className="flex items-start justify-between gap-2">
                        <p className="text-xs font-semibold text-slate-900">{summary.headline}</p>
                        <button
                          type="button"
                          onClick={() => void handleCopySummary()}
                          className="inline-flex shrink-0 items-center gap-1 text-[11px] font-semibold text-[#1F4E3D] hover:underline"
                        >
                          {copiedSummary ? (
                            <>
                              <Check className="h-3 w-3" aria-hidden="true" />
                              <span>Copied</span>
                            </>
                          ) : (
                            <>
                              <Copy className="h-3 w-3" aria-hidden="true" />
                              <span>Copy</span>
                            </>
                          )}
                        </button>
                      </div>

                      {summary.keyTakeaways.length > 0 && (
                        <ul className="list-disc space-y-1 pl-4 text-xs text-slate-700">
                          {summary.keyTakeaways.map((point, idx) => (
                            <li key={idx}>{point}</li>
                          ))}
                        </ul>
                      )}

                      {summary.actionPlan.length > 0 && (
                        <div className="space-y-2 border-t border-slate-200 pt-2.5">
                          {summary.actionPlan.map((step, idx) => (
                            <div key={idx} className="text-xs">
                              <p className="font-semibold text-slate-900">
                                {idx + 1}. {step.title}{' '}
                                <span className="font-normal text-slate-500">· {step.timeframe}</span>
                              </p>
                              <p className="mt-0.5 text-slate-600">{step.protocol}</p>
                            </div>
                          ))}
                        </div>
                      )}

                      <p className="border-t border-slate-200 pt-2 text-[11px] text-slate-600">
                        <span className="font-semibold text-slate-800">Next Check-In:</span>{' '}
                        {summary.followUpFocus}
                      </p>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
