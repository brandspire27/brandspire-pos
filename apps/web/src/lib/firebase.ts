import { getApp, getApps, initializeApp } from 'firebase/app';
import { getAuth } from 'firebase/auth';
import { withRequestDeadline } from './request-deadline.ts';

const required = (name: string, value: string | undefined) => {
  const result = (value ?? '').trim();
  if (!result) throw new Error(`${name} is required`);
  return result;
};

export function getFirebaseAuth() {
  const config = {
    apiKey: required('NEXT_PUBLIC_FIREBASE_API_KEY', process.env.NEXT_PUBLIC_FIREBASE_API_KEY),
    authDomain: required('NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN', process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN),
    projectId: required('NEXT_PUBLIC_FIREBASE_PROJECT_ID', process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID),
    appId: required('NEXT_PUBLIC_FIREBASE_APP_ID', process.env.NEXT_PUBLIC_FIREBASE_APP_ID)
  };
  const app = getApps().length ? getApp() : initializeApp(config);
  return getAuth(app);
}

export async function getFirebaseIdToken() {
  const auth = getFirebaseAuth();
  await auth.authStateReady();
  const user = auth.currentUser;
  if (!user) return null;
  const token = await user.getIdToken();
  return auth.currentUser === user ? token : null;
}

function apiBaseUrl() {
  return (process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001').replace(/\/$/, '');
}

let lastWake = 0;

/** Start the API while the visitor enters their details. Never gate sign-in on this request. */
export function wakeApiForSignIn() {
  if (!navigator.onLine || Date.now() - lastWake < 60_000) return;
  lastWake = Date.now();
  void withRequestDeadline(signal => fetch(`${apiBaseUrl()}/api/health`, {
    cache: 'no-store', credentials: 'omit', signal
  })).catch(() => undefined);
}

export class ApiRequestError extends Error {
  constructor(public readonly status: number, detail: unknown = null) {
    super(apiErrorMessage(status, detail));
  }
}

function apiErrorMessage(status: number, detail: unknown) {
  const first = Array.isArray(detail) ? detail[0] : detail;
  const message = typeof first === 'string' ? first.trim() : '';

  if (status === 401) return 'Your session has expired. Please log in again.';
  if (status === 429) return 'Too many requests. Wait a moment and try again.';
  if (status === 408 || status === 504) return 'The request took too long. Check your connection and try again.';
  if (status >= 500) {
    if (/^Successful (?:installation )?payment is not confirmed yet\./i.test(message)) {
      return 'Payment confirmation is still pending. Check the payment status again before paying.';
    }
    return 'The service is temporarily unavailable. Please try again in a moment.';
  }
  if (status === 404 && /^(?:404\b|Not Found\.?$|Cannot (?:GET|POST|PUT|PATCH|DELETE)\b)/i.test(message)) {
    return 'This page or action is unavailable. Reopen the page and try again.';
  }

  // Keep business rules the user can act on, while removing deployment details.
  const customerMessage = message.split(/\s*Backend settings:/i)[0];
  if (!customerMessage || /firebase|\bauth\/|\b(?:NEXT_PUBLIC|CASHFREE|API_PUBLIC|AI_PROVIDER|GROQ)_[A-Z_]+\b|sqlite|sqlstate|\bECONN\w+\b|\bENOTFOUND\b|^Public backend URL is missing|\n\s*at\s/im.test(customerMessage)) {
    return 'We couldn’t complete this action. Please try again.';
  }
  return customerMessage.replace(/Free-form AI is not configured\./i, 'Online assistance is unavailable right now.');
}

export async function authenticatedApiRequest<T>(path: string, init?: RequestInit): Promise<T> {
  let token: string | null;
  try {
    token = await getFirebaseIdToken();
  } catch (error) {
    const code = error instanceof Object && 'code' in error ? error.code : '';
    if (code === 'auth/network-request-failed') {
      throw new TypeError('Network request failed. Check your internet connection and try again.');
    }
    if (code === 'auth/user-token-expired' || code === 'auth/invalid-user-token' || code === 'auth/user-disabled') {
      throw new ApiRequestError(401);
    }
    throw new Error('We couldn’t verify your sign-in. Please try again in a moment.');
  }
  if (!token) throw new ApiRequestError(401);
  init?.signal?.throwIfAborted();
  const headers = new Headers(init?.headers);
  if (typeof init?.body === 'string' && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  headers.set('Authorization', `Bearer ${token}`);
  let response: Response;
  try {
    response = await fetch(`${apiBaseUrl()}/api${path}`, {
      ...init,
      headers
    });
  } catch (error) {
    if (init?.signal?.aborted) throw error;
    throw new TypeError('Network request failed. Check your internet connection and try again.');
  }
  const body = await response.json().catch(() => ({}));
  init?.signal?.throwIfAborted();
  if (!response.ok) {
    throw new ApiRequestError(response.status, body?.message ?? body?.error?.message);
  }
  return body as T;
}
