import { getApp, getApps, initializeApp, type FirebaseApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  type Auth,
  type User,
} from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';
import { buildGmailRawMimeMessage } from '../utils/poseReport';

export const SCOPES = ['https://www.googleapis.com/auth/gmail.send'] as const;

let firebaseApp: FirebaseApp | null = null;
let firebaseAuth: Auth | null = null;

function getFirebaseAuth(): Auth {
  if (!firebaseApp) {
    firebaseApp = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
  }
  if (!firebaseAuth) {
    firebaseAuth = getAuth(firebaseApp);
  }
  return firebaseAuth;
}

function createGoogleGmailProvider(): GoogleAuthProvider {
  const provider = new GoogleAuthProvider();
  for (const scope of SCOPES) {
    provider.addScope(scope);
  }
  provider.setCustomParameters({ prompt: 'select_account' });
  return provider;
}

// Access token cached strictly in memory (never stored in localStorage or sessionStorage)
let isSigningIn = false;
let cachedAccessToken: string | null = null;

export interface GmailAuthState {
  connected: boolean;
  email: string | null;
  displayName: string | null;
}

export function getGmailAuthSnapshot(): GmailAuthState {
  try {
    const auth = getFirebaseAuth();
    const user = auth.currentUser;
    if (user && cachedAccessToken) {
      return {
        connected: true,
        email: user.email,
        displayName: user.displayName,
      };
    }
  } catch {
    // Ignore init errors until triggered
  }
  return { connected: false, email: null, displayName: null };
}

export function initGmailAuth(
  onAuthSuccess?: (user: User, token: string) => void,
  onAuthFailure?: () => void
): () => void {
  const auth = getFirebaseAuth();
  return onAuthStateChanged(auth, (user: User | null) => {
    if (user) {
      if (cachedAccessToken) {
        onAuthSuccess?.(user, cachedAccessToken);
      } else if (!isSigningIn) {
        cachedAccessToken = null;
        onAuthFailure?.();
      }
    } else {
      cachedAccessToken = null;
      onAuthFailure?.();
    }
  });
}

export async function signInWithGoogleForGmail(): Promise<{
  user: User;
  accessToken: string;
}> {
  const auth = getFirebaseAuth();
  const provider = createGoogleGmailProvider();
  try {
    isSigningIn = true;
    const result = await signInWithPopup(auth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error('Google sign-in completed, but no Gmail send permission token was returned.');
    }
    cachedAccessToken = credential.accessToken;
    return { user: result.user, accessToken: cachedAccessToken };
  } finally {
    isSigningIn = false;
  }
}

export async function getGmailAccessToken(): Promise<string | null> {
  return cachedAccessToken;
}

export async function signOutGoogleGmail(): Promise<void> {
  const auth = getFirebaseAuth();
  cachedAccessToken = null;
  await auth.signOut();
}

export async function sendReportViaGmail(params: {
  to: string;
  subject: string;
  plainText: string;
  htmlBody: string;
}): Promise<{ id: string; threadId?: string }> {
  const accessToken = await getGmailAccessToken();
  if (!accessToken) {
    throw new Error('Please sign in with Google to authorize sending via Gmail.');
  }

  const raw = buildGmailRawMimeMessage(params);
  const res = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ raw }),
  });

  if (res.status === 401 || res.status === 403) {
    cachedAccessToken = null;
    throw new Error(
      'Your Google Gmail session expired or lacks send permission. Please click "Sign in with Google" again.'
    );
  }

  const data = (await res.json().catch(() => ({}))) as {
    id?: string;
    threadId?: string;
    error?: { message?: string };
  };

  if (!res.ok) {
    throw new Error(
      data.error?.message || `Gmail send failed with status ${res.status}.`
    );
  }

  return {
    id: data.id ?? 'sent',
    threadId: data.threadId,
  };
}
