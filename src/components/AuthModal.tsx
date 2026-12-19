import { useEffect, useState, type FormEvent } from 'react';
import { Lock, ScanFace, X } from 'lucide-react';
import { api } from '../api/client';
import type { AuthUser, PlatoonName } from '../types/domain';
import { FaceScanner } from './FaceScanner';

interface AuthModalProps {
  open: boolean;
  initialMode?: AuthMode;
  onClose: () => void;
  onAuthenticated: (token: string, user: AuthUser) => void;
}

type AuthMode = 'setup' | 'login' | 'face' | 'register';

export function AuthModal({ open, initialMode, onClose, onAuthenticated }: AuthModalProps) {
  const [needsSetup, setNeedsSetup] = useState(false);
  const [enrolledFaceCount, setEnrolledFaceCount] = useState(0);
  const [mode, setMode] = useState<AuthMode>(initialMode ?? 'login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [rank, setRank] = useState('O-3');
  const [role, setRole] = useState<'instructor' | 'trainee'>('instructor');
  const [platoon, setPlatoon] = useState<PlatoonName>('Alpha');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open) return;
    setError(null);
    api
      .getAuthStatus()
      .then((res) => {
        setNeedsSetup(res.needsSetup);
        setEnrolledFaceCount(res.enrolledFaceCount ?? 0);
        if (initialMode && (initialMode !== 'setup' || res.needsSetup)) {
          setMode(initialMode);
        } else {
          setMode(res.needsSetup ? 'setup' : 'login');
        }
      })
      .catch(() => {
        setMode(initialMode ?? 'login');
      });
  }, [open, initialMode]);

  if (!open) return null;

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      if (mode === 'setup') {
        const res = await api.setupCommander({ name, email, rank, password });
        onAuthenticated(res.token, res.user);
        onClose();
      } else if (mode === 'register') {
        const res = await api.register({ name, email, rank, role, platoon, password });
        onAuthenticated(res.token, res.user);
        onClose();
      } else {
        const res = await api.login({ email, password });
        onAuthenticated(res.token, res.user);
        onClose();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setLoading(false);
    }
  }

  async function handleFaceLogin(descriptor: number[]) {
    setError(null);
    setLoading(true);
    try {
      const res = await api.faceLogin({
        email: email.trim() || undefined,
        descriptor,
      });
      onAuthenticated(res.token, res.user);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Face verification failed.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-[90] flex items-center justify-center bg-slate-950/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="auth-modal-title"
    >
      <div className="max-h-[92vh] w-full max-w-md overflow-y-auto rounded-xl border border-slate-200 bg-white p-6 shadow-lg">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 id="auth-modal-title" className="font-display text-lg font-semibold text-slate-900">
              {mode === 'setup'
                ? 'Initialize Commander Account'
                : mode === 'register'
                  ? 'Register Staff Account'
                  : mode === 'face'
                    ? 'Face ID Sign In'
                    : 'Sign In to MILITARY-FIT AI'}
            </h2>
            <p className="mt-1 text-sm text-slate-600">
              {mode === 'setup'
                ? 'First-run setup: claim the Unit Commander account to unlock roster and assessment updates.'
                : mode === 'face'
                  ? 'Verify your enrolled facial biometric profile to unlock command actions.'
                  : 'Authenticated sessions are required to modify trainees, assessments, or model settings.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close sign in dialog"
            className="rounded-md p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-5 flex gap-1 rounded-lg bg-slate-100 p-1">
          {needsSetup && (
            <button
              type="button"
              onClick={() => {
                setMode('setup');
                setRank('O-3');
                setError(null);
              }}
              className={`flex-1 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                mode === 'setup'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Setup
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setMode('login');
              setError(null);
            }}
            className={`flex-1 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
              mode === 'login'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Password
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('face');
              setError(null);
            }}
            className={`inline-flex flex-1 items-center justify-center gap-1 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
              mode === 'face'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <ScanFace className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Face ID</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('register');
              setRank('E-6');
              setError(null);
            }}
            className={`flex-1 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
              mode === 'register'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Register
          </button>
        </div>

        {mode === 'face' ? (
          <div className="mt-5 space-y-4">
            {enrolledFaceCount === 0 && (
              <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs text-slate-700">
                No Face ID profiles are enrolled yet. Sign in with your password or create an
                account first, then select <span className="font-semibold">Enroll Face ID</span> in
                the sidebar.
              </div>
            )}

            <div>
              <label htmlFor="auth-face-email" className="block text-xs font-medium text-slate-700">
                Account Email <span className="font-normal text-slate-500">(optional)</span>
              </label>
              <input
                id="auth-face-email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="Leave blank to match automatically"
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-[#1F4E3D] focus:outline-none"
              />
            </div>

            <FaceScanner
              purpose="login"
              busy={loading}
              onCaptured={(descriptor) => void handleFaceLogin(descriptor)}
            />

            {error && (
              <div
                role="alert"
                className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800"
              >
                {error}
              </div>
            )}
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="mt-5 space-y-4">
            {mode !== 'login' && (
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <div className="sm:col-span-2">
                  <label htmlFor="auth-name" className="block text-xs font-medium text-slate-700">
                    Full Name
                  </label>
                  <input
                    id="auth-name"
                    type="text"
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="CPT Elena Morales"
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-[#1F4E3D] focus:outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="auth-rank" className="block text-xs font-medium text-slate-700">
                    Rank
                  </label>
                  <input
                    id="auth-rank"
                    type="text"
                    required
                    value={rank}
                    onChange={(e) => setRank(e.target.value)}
                    placeholder="O-3"
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-[#1F4E3D] focus:outline-none"
                  />
                </div>
              </div>
            )}

            {mode === 'register' && (
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label htmlFor="auth-role" className="block text-xs font-medium text-slate-700">
                    Account Role
                  </label>
                  <select
                    id="auth-role"
                    value={role}
                    onChange={(e) => setRole(e.target.value as 'instructor' | 'trainee')}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-[#1F4E3D] focus:outline-none"
                  >
                    <option value="instructor">Instructor</option>
                    <option value="trainee">Trainee</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="auth-platoon" className="block text-xs font-medium text-slate-700">
                    Platoon
                  </label>
                  <select
                    id="auth-platoon"
                    value={platoon}
                    onChange={(e) => setPlatoon(e.target.value as PlatoonName)}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-[#1F4E3D] focus:outline-none"
                  >
                    <option value="Alpha">Alpha</option>
                    <option value="Bravo">Bravo</option>
                    <option value="Charlie">Charlie</option>
                  </select>
                </div>
              </div>
            )}

            <div>
              <label htmlFor="auth-email" className="block text-xs font-medium text-slate-700">
                Email Address
              </label>
              <input
                id="auth-email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="commander@unit.mil"
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-[#1F4E3D] focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="auth-password" className="block text-xs font-medium text-slate-700">
                Password {mode !== 'login' && '(min 8 characters)'}
              </label>
              <input
                id="auth-password"
                type="password"
                required
                minLength={mode === 'login' ? 1 : 8}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-[#1F4E3D] focus:outline-none"
              />
            </div>

            {error && (
              <div
                role="alert"
                className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800"
              >
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="flex w-full items-center justify-center gap-2 rounded-lg bg-[#1F4E3D] px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#193F31] disabled:opacity-60"
            >
              <Lock className="h-4 w-4" aria-hidden="true" />
              <span>
                {loading
                  ? 'Verifying...'
                  : mode === 'setup'
                    ? 'Claim Commander Account'
                    : mode === 'register'
                      ? 'Create Account'
                      : 'Sign In'}
              </span>
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
