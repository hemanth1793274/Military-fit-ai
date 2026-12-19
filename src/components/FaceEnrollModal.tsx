import { useState } from 'react';
import { CheckCircle2, ScanFace, Trash2, X } from 'lucide-react';
import { api } from '../api/client';
import type { AuthUser } from '../types/domain';
import { FaceScanner } from './FaceScanner';

interface FaceEnrollModalProps {
  open: boolean;
  user: AuthUser | null;
  onClose: () => void;
  onUserUpdated: (user: AuthUser) => void;
}

export function FaceEnrollModal({
  open,
  user,
  onClose,
  onUserUpdated,
}: FaceEnrollModalProps) {
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  if (!open || !user) return null;

  async function handleCaptured(descriptor: number[]) {
    setError(null);
    setSuccess(null);
    setSaving(true);
    try {
      const res = await api.enrollFace(descriptor);
      onUserUpdated(res.user);
      setSuccess('Face ID enrolled successfully. You can now sign in using your camera.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save Face ID profile.');
    } finally {
      setSaving(false);
    }
  }

  async function handleRemove() {
    setError(null);
    setSuccess(null);
    setRemoving(true);
    try {
      const res = await api.removeFace();
      onUserUpdated(res.user);
      setSuccess('Face ID profile removed from your account.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to remove Face ID.');
    } finally {
      setRemoving(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-950/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="face-enroll-title"
    >
      <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-lg">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2
              id="face-enroll-title"
              className="flex items-center gap-2 font-display text-lg font-semibold text-slate-900"
            >
              <ScanFace className="h-5 w-5 text-[#1F4E3D]" aria-hidden="true" />
              <span>Face ID Authentication</span>
            </h2>
            <p className="mt-1 text-sm text-slate-600">
              {user.faceEnrolled
                ? `Enrolled for ${user.name}. Rescan to refresh your biometric template or remove it below.`
                : `Enroll your facial geometry for ${user.name} to enable camera sign-in.`}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Face ID settings"
            className="rounded-md p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-5">
          <FaceScanner
            purpose="enroll"
            busy={saving || removing}
            onCaptured={(descriptor) => void handleCaptured(descriptor)}
          />
        </div>

        {error && (
          <div
            role="alert"
            className="mt-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800"
          >
            {error}
          </div>
        )}

        {success && (
          <div
            role="status"
            className="mt-4 flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800"
          >
            <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{success}</span>
          </div>
        )}

        <div className="mt-5 flex items-center justify-between gap-3 border-t border-slate-100 pt-4">
          {user.faceEnrolled ? (
            <button
              type="button"
              disabled={removing || saving}
              onClick={() => void handleRemove()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-white px-3 py-2 text-xs font-semibold text-red-700 hover:bg-red-50 disabled:opacity-60"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{removing ? 'Removing...' : 'Remove Face ID'}</span>
            </button>
          ) : (
            <span className="text-xs text-slate-500">Status: Not enrolled</span>
          )}

          <button
            type="button"
            onClick={onClose}
            className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
