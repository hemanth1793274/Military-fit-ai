import { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Loader2,
  LogOut,
  Mail,
  MessageCircle,
  Save,
  Send,
  X,
} from 'lucide-react';
import { api } from '../api/client';
import {
  getGmailAuthSnapshot,
  initGmailAuth,
  sendReportViaGmail,
  signInWithGoogleForGmail,
  signOutGoogleGmail,
} from '../services/gmailWorkspace';
import {
  buildWhatsAppShareUrl,
  formatPosePerformanceReport,
  isValidEmailAddress,
  normalizeWhatsAppNumber,
  type PosePerformanceReportInput,
} from '../utils/poseReport';
import type { AuthUser, TraineeEnriched } from '../types/domain';

export interface CompletedPoseReportPayload {
  trainee: TraineeEnriched | null;
  reportInput: PosePerformanceReportInput;
  savedToRoster?: boolean;
}

interface PoseReportDispatchModalProps {
  open: boolean;
  payload: CompletedPoseReportPayload | null;
  user: AuthUser | null;
  onClose: () => void;
  onRefreshTrainees: () => Promise<void>;
}

export function PoseReportDispatchModal({
  open,
  payload,
  user,
  onClose,
  onRefreshTrainees,
}: PoseReportDispatchModalProps) {
  const [recipientEmail, setRecipientEmail] = useState('');
  const [recipientWhatsApp, setRecipientWhatsApp] = useState('');
  const [customMessage, setCustomMessage] = useState('');
  const [copied, setCopied] = useState(false);

  // Google Workspace Gmail OAuth state (token stays strictly in memory inside gmailWorkspace)
  const [gmailConnected, setGmailConnected] = useState(false);
  const [gmailSenderEmail, setGmailSenderEmail] = useState<string | null>(null);
  const [gmailConnecting, setGmailConnecting] = useState(false);
  const [gmailConfirmOpen, setGmailConfirmOpen] = useState(false);
  const [gmailSending, setGmailSending] = useState(false);
  const [gmailResult, setGmailResult] = useState<{ sent: boolean; detail: string } | null>(null);
  const [gmailError, setGmailError] = useState<string | null>(null);

  // WhatsApp delivery state
  const [whatsappCloudConfigured, setWhatsappCloudConfigured] = useState(false);
  const [whatsappConfirmOpen, setWhatsappConfirmOpen] = useState(false);
  const [whatsappSending, setWhatsappSending] = useState(false);
  const [whatsappResult, setWhatsappResult] = useState<string | null>(null);
  const [whatsappError, setWhatsappError] = useState<string | null>(null);

  // Save contact info to trainee record
  const [savingContact, setSavingContact] = useState(false);
  const [contactSavedMsg, setContactSavedMsg] = useState<string | null>(null);

  const formattedReport = useMemo(() => {
    if (!payload) return null;
    return formatPosePerformanceReport(payload.reportInput);
  }, [payload]);

  useEffect(() => {
    if (!open || !payload || !formattedReport) return;

    setRecipientEmail(payload.trainee?.email ?? '');
    setRecipientWhatsApp(payload.trainee?.whatsappNumber ?? '');
    setCustomMessage(formattedReport.plainText);
    setCopied(false);
    setGmailConfirmOpen(false);
    setGmailResult(null);
    setGmailError(null);
    setWhatsappConfirmOpen(false);
    setWhatsappResult(null);
    setWhatsappError(null);
    setContactSavedMsg(null);

    const snap = getGmailAuthSnapshot();
    setGmailConnected(snap.connected);
    setGmailSenderEmail(snap.email);

    api
      .getReportChannels()
      .then((res) => setWhatsappCloudConfigured(res.whatsappCloudConfigured))
      .catch(() => setWhatsappCloudConfigured(false));
  }, [open, payload, formattedReport]);

  useEffect(() => {
    if (!open) return;
    const unsubscribe = initGmailAuth(
      (gUser) => {
        setGmailConnected(true);
        setGmailSenderEmail(gUser.email);
      },
      () => {
        setGmailConnected(false);
        setGmailSenderEmail(null);
      }
    );
    return unsubscribe;
  }, [open]);

  if (!open || !payload || !formattedReport) return null;

  const emailValid = isValidEmailAddress(recipientEmail);
  const normalizedPhone = normalizeWhatsAppNumber(recipientWhatsApp);
  const whatsappUrl = buildWhatsAppShareUrl(recipientWhatsApp, customMessage);
  const canEditTraineeContact = Boolean(
    payload.trainee && user && (user.role === 'commander' || user.role === 'instructor')
  );
  const contactChanged = Boolean(
    payload.trainee &&
      (recipientEmail.trim() !== (payload.trainee.email ?? '') ||
        recipientWhatsApp.trim() !== (payload.trainee.whatsappNumber ?? ''))
  );

  async function handleGoogleSignIn() {
    setGmailError(null);
    setGmailConnecting(true);
    try {
      const { user: gUser } = await signInWithGoogleForGmail();
      setGmailConnected(true);
      setGmailSenderEmail(gUser.email);
    } catch (err) {
      setGmailError(
        err instanceof Error
          ? err.message
          : 'Google sign-in was cancelled or blocked. Please try again.'
      );
    } finally {
      setGmailConnecting(false);
    }
  }

  async function handleGoogleSignOut() {
    setGmailConfirmOpen(false);
    setGmailError(null);
    await signOutGoogleGmail();
    setGmailConnected(false);
    setGmailSenderEmail(null);
  }

  async function handleConfirmSendGmail() {
    if (!formattedReport || !emailValid) return;
    setGmailError(null);
    setGmailSending(true);
    try {
      const res = await sendReportViaGmail({
        to: recipientEmail.trim(),
        subject: formattedReport.subject,
        plainText: customMessage,
        htmlBody: formattedReport.htmlBody,
      });
      setGmailConfirmOpen(false);
      setGmailResult({
        sent: true,
        detail: `Delivered to ${recipientEmail.trim()} (Message ID: ${res.id})`,
      });
    } catch (err) {
      setGmailConfirmOpen(false);
      setGmailError(err instanceof Error ? err.message : 'Unable to send email via Gmail.');
      const snap = getGmailAuthSnapshot();
      setGmailConnected(snap.connected);
    } finally {
      setGmailSending(false);
    }
  }

  async function handleConfirmSendWhatsAppApi() {
    if (!normalizedPhone) return;
    setWhatsappError(null);
    setWhatsappSending(true);
    try {
      const res = await api.sendWhatsAppCloudReport({
        to: normalizedPhone,
        message: customMessage,
      });
      setWhatsappConfirmOpen(false);
      setWhatsappResult(`Delivered via WhatsApp API to +${normalizedPhone} (ID: ${res.messageId})`);
    } catch (err) {
      setWhatsappConfirmOpen(false);
      setWhatsappError(
        err instanceof Error ? err.message : 'Unable to send via WhatsApp Cloud API.'
      );
    } finally {
      setWhatsappSending(false);
    }
  }

  async function handleSaveContactToTrainee() {
    if (!payload?.trainee || !canEditTraineeContact) return;
    setSavingContact(true);
    setContactSavedMsg(null);
    try {
      await api.updateTrainee(payload.trainee.id, {
        email: recipientEmail.trim(),
        whatsappNumber: recipientWhatsApp.trim(),
      });
      setContactSavedMsg('Contact info saved to trainee profile.');
      await onRefreshTrainees();
    } catch (err) {
      setContactSavedMsg(
        err instanceof Error ? err.message : 'Unable to update trainee contact info.'
      );
    } finally {
      setSavingContact(false);
    }
  }

  async function handleCopyReport() {
    try {
      await navigator.clipboard.writeText(customMessage);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard API unavailable
    }
  }

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="pose-report-modal-title"
      data-testid="pose-report-modal"
    >
      <div className="flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between gap-3 bg-[#0F172A] px-6 py-4 text-white">
          <div className="min-w-0">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-emerald-300">
              Session Complete · Performance Dispatch
            </p>
            <h2
              id="pose-report-modal-title"
              className="truncate font-display text-base font-semibold text-white"
            >
              Send Performance Report — {payload.reportInput.traineeName}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close performance report dialog"
            className="rounded-md p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-5 overflow-y-auto p-6">
          {/* Performance Summary Metrics */}
          <div className="grid grid-cols-2 gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4 sm:grid-cols-4">
            <div>
              <p className="text-[11px] font-medium text-slate-500">Exercise</p>
              <p className="mt-0.5 text-sm font-semibold capitalize text-slate-900">
                {payload.reportInput.exercise === 'plank'
                  ? 'Plank Hold'
                  : payload.reportInput.exercise}
              </p>
            </div>
            <div>
              <p className="text-[11px] font-medium text-slate-500">Output</p>
              <p className="mt-0.5 font-mono text-sm font-semibold text-slate-900 tabular-nums">
                {payload.reportInput.exercise === 'plank'
                  ? `${payload.reportInput.reps}s hold`
                  : `${payload.reportInput.reps} reps`}
              </p>
            </div>
            <div>
              <p className="text-[11px] font-medium text-slate-500">Duration</p>
              <p className="mt-0.5 font-mono text-sm font-semibold text-slate-900 tabular-nums">
                {payload.reportInput.durationSec}s
              </p>
            </div>
            <div>
              <p className="text-[11px] font-medium text-slate-500">Form Quality</p>
              <p className="mt-0.5 font-mono text-sm font-semibold text-[#1F4E3D] tabular-nums">
                {Math.round(payload.reportInput.avgFormScore)}% · {formattedReport.performanceRating}
              </p>
            </div>
          </div>

          {payload.savedToRoster && (
            <div className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
              <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Session recorded in trainee roster. Review and send the report below.</span>
            </div>
          )}

          {/* Trainee Recipient Details */}
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                Trainee Contact Recipients
              </h3>
              {canEditTraineeContact && contactChanged && (
                <button
                  type="button"
                  disabled={savingContact}
                  onClick={() => void handleSaveContactToTrainee()}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                >
                  <Save className="h-3 w-3" aria-hidden="true" />
                  <span>{savingContact ? 'Saving...' : 'Save Contact to Profile'}</span>
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="report-trainee-email"
                  className="block text-xs font-medium text-slate-700"
                >
                  Trainee Gmail / Email
                </label>
                <input
                  id="report-trainee-email"
                  type="email"
                  value={recipientEmail}
                  onChange={(e) => {
                    setRecipientEmail(e.target.value);
                    setGmailConfirmOpen(false);
                    setGmailResult(null);
                  }}
                  placeholder="trainee@gmail.com"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-[#1F4E3D] focus:outline-none"
                />
              </div>
              <div>
                <label
                  htmlFor="report-trainee-whatsapp"
                  className="block text-xs font-medium text-slate-700"
                >
                  Trainee WhatsApp Number (with country code)
                </label>
                <input
                  id="report-trainee-whatsapp"
                  type="tel"
                  value={recipientWhatsApp}
                  onChange={(e) => {
                    setRecipientWhatsApp(e.target.value);
                    setWhatsappConfirmOpen(false);
                    setWhatsappResult(null);
                  }}
                  placeholder="+1 555 234 5678"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900 focus:border-[#1F4E3D] focus:outline-none"
                />
              </div>
            </div>

            {contactSavedMsg && (
              <p className="text-xs font-medium text-emerald-700">{contactSavedMsg}</p>
            )}
          </div>

          {/* Delivery Channels Grid */}
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {/* Gmail Channel Card */}
            <div className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-4">
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-red-50 text-red-700">
                      <Mail className="h-4 w-4" aria-hidden="true" />
                    </div>
                    <div>
                      <h4 className="text-sm font-semibold text-slate-900">Gmail Delivery</h4>
                      <p className="text-[11px] text-slate-500">
                        Send formatted report via Google Workspace
                      </p>
                    </div>
                  </div>
                  {gmailConnected && (
                    <button
                      type="button"
                      onClick={() => void handleGoogleSignOut()}
                      title="Disconnect Google account"
                      className="rounded-md p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                    >
                      <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  )}
                </div>

                {!gmailConnected ? (
                  <div className="space-y-2.5 pt-1">
                    <p className="text-xs text-slate-600">
                      Connect your Google account to send this performance report directly through
                      Gmail.
                    </p>
                    <button
                      type="button"
                      disabled={gmailConnecting}
                      onClick={() => void handleGoogleSignIn()}
                      data-testid="gmail-google-signin-btn"
                      className="inline-flex w-full items-center justify-center gap-2.5 rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-800 shadow-2xs transition-colors hover:bg-slate-50 disabled:opacity-60"
                    >
                      <svg
                        version="1.1"
                        xmlns="http://www.w3.org/2000/svg"
                        viewBox="0 0 48 48"
                        className="h-4 w-4 shrink-0"
                        aria-hidden="true"
                      >
                        <path
                          fill="#EA4335"
                          d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
                        />
                        <path
                          fill="#4285F4"
                          d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
                        />
                        <path
                          fill="#FBBC05"
                          d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
                        />
                        <path
                          fill="#34A853"
                          d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
                        />
                        <path fill="none" d="M0 0h48v48H0z" />
                      </svg>
                      <span>{gmailConnecting ? 'Connecting...' : 'Sign in with Google'}</span>
                    </button>
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    <p className="text-xs text-slate-600">
                      Connected as{' '}
                      <span className="font-semibold text-slate-900">
                        {gmailSenderEmail ?? 'Google Account'}
                      </span>
                    </p>

                    {gmailConfirmOpen ? (
                      <div
                        data-testid="gmail-confirm-box"
                        className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-950"
                      >
                        <p className="font-semibold">Confirm Gmail Dispatch</p>
                        <p>
                          Send performance report email to{' '}
                          <span className="font-mono font-semibold">{recipientEmail.trim()}</span>{' '}
                          from <span className="font-semibold">{gmailSenderEmail}</span>?
                        </p>
                        <div className="flex items-center gap-2 pt-1">
                          <button
                            type="button"
                            disabled={gmailSending}
                            onClick={() => void handleConfirmSendGmail()}
                            className="inline-flex items-center gap-1.5 rounded-md bg-[#1F4E3D] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#193F31] disabled:opacity-60"
                          >
                            {gmailSending ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                            ) : (
                              <Send className="h-3.5 w-3.5" aria-hidden="true" />
                            )}
                            <span>{gmailSending ? 'Sending...' : 'Confirm & Send Email'}</span>
                          </button>
                          <button
                            type="button"
                            disabled={gmailSending}
                            onClick={() => setGmailConfirmOpen(false)}
                            className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    ) : (
                      <button
                        type="button"
                        disabled={!emailValid || gmailSending}
                        onClick={() => {
                          setGmailError(null);
                          setGmailConfirmOpen(true);
                        }}
                        data-testid="gmail-send-btn"
                        className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#1F4E3D] px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#193F31] disabled:opacity-50"
                      >
                        <Mail className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Send Report via Gmail</span>
                      </button>
                    )}

                    {!emailValid && (
                      <p className="text-[11px] text-amber-700">
                        Enter a valid trainee email address above to send via Gmail.
                      </p>
                    )}
                  </div>
                )}

                {gmailError && (
                  <div
                    role="alert"
                    className="flex items-start gap-1.5 rounded-lg border border-red-200 bg-red-50 px-2.5 py-2 text-[11px] text-red-800"
                  >
                    <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>{gmailError}</span>
                  </div>
                )}

                {gmailResult?.sent && (
                  <div className="flex items-start gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-2 text-[11px] text-emerald-800">
                    <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>{gmailResult.detail}</span>
                  </div>
                )}
              </div>
            </div>

            {/* WhatsApp Channel Card */}
            <div className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-4">
              <div className="space-y-3">
                <div className="flex items-center gap-2">
                  <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-50 text-emerald-700">
                    <MessageCircle className="h-4 w-4" aria-hidden="true" />
                  </div>
                  <div>
                    <h4 className="text-sm font-semibold text-slate-900">WhatsApp Delivery</h4>
                    <p className="text-[11px] text-slate-500">
                      {whatsappCloudConfigured
                        ? 'Direct WhatsApp app or Cloud API dispatch'
                        : 'Pre-filled message ready for trainee WhatsApp'}
                    </p>
                  </div>
                </div>

                {whatsappUrl ? (
                  <div className="space-y-2">
                    <a
                      href={whatsappUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      data-testid="whatsapp-send-link"
                      className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-emerald-700 px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-emerald-800"
                    >
                      <MessageCircle className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Open &amp; Send in WhatsApp</span>
                      <ExternalLink className="h-3 w-3" aria-hidden="true" />
                    </a>

                    {whatsappCloudConfigured && user && (
                      <>
                        {whatsappConfirmOpen ? (
                          <div className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-950">
                            <p className="font-semibold">Confirm WhatsApp Cloud Dispatch</p>
                            <p>
                              Send automated WhatsApp message to{' '}
                              <span className="font-mono font-semibold">+{normalizedPhone}</span>?
                            </p>
                            <div className="flex items-center gap-2 pt-1">
                              <button
                                type="button"
                                disabled={whatsappSending}
                                onClick={() => void handleConfirmSendWhatsAppApi()}
                                className="inline-flex items-center gap-1.5 rounded-md bg-emerald-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-60"
                              >
                                {whatsappSending ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                                ) : (
                                  <Send className="h-3.5 w-3.5" aria-hidden="true" />
                                )}
                                <span>{whatsappSending ? 'Sending...' : 'Confirm & Send'}</span>
                              </button>
                              <button
                                type="button"
                                disabled={whatsappSending}
                                onClick={() => setWhatsappConfirmOpen(false)}
                                className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                              >
                                Cancel
                              </button>
                            </div>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              setWhatsappError(null);
                              setWhatsappConfirmOpen(true);
                            }}
                            className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-900 hover:bg-emerald-100"
                          >
                            <Send className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Send Automatically via WhatsApp API</span>
                          </button>
                        )}
                      </>
                    )}
                  </div>
                ) : (
                  <p className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs text-slate-600">
                    Enter a valid international WhatsApp number (10–15 digits, e.g.{' '}
                    <span className="font-mono">+15552345678</span> or{' '}
                    <span className="font-mono">+919876543210</span>) to enable one-click WhatsApp
                    delivery.
                  </p>
                )}

                {whatsappError && (
                  <div
                    role="alert"
                    className="flex items-start gap-1.5 rounded-lg border border-red-200 bg-red-50 px-2.5 py-2 text-[11px] text-red-800"
                  >
                    <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>{whatsappError}</span>
                  </div>
                )}

                {whatsappResult && (
                  <div className="flex items-start gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-2 text-[11px] text-emerald-800">
                    <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>{whatsappResult}</span>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Report Message Preview */}
          <div>
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="pose-report-message"
                className="text-xs font-semibold uppercase tracking-wider text-slate-500"
              >
                Performance Report Message
              </label>
              <button
                type="button"
                onClick={() => void handleCopyReport()}
                className="inline-flex items-center gap-1 text-xs font-semibold text-[#1F4E3D] hover:underline"
              >
                {copied ? (
                  <>
                    <Check className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Copy Report</span>
                  </>
                )}
              </button>
            </div>
            <textarea
              id="pose-report-message"
              rows={8}
              value={customMessage}
              onChange={(e) => setCustomMessage(e.target.value)}
              className="mt-1.5 w-full rounded-xl border border-slate-300 bg-slate-50 px-3.5 py-2.5 font-mono text-xs leading-relaxed text-slate-800 focus:border-[#1F4E3D] focus:bg-white focus:outline-none"
            />
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between border-t border-slate-200 bg-slate-50 px-6 py-3.5">
          <span className="text-xs text-slate-500">
            Gmail subject: <span className="font-medium text-slate-700">{formattedReport.subject}</span>
          </span>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
