import { withRequestDeadline } from './request-deadline.ts';

export function apiBaseUrl() {
  return (process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001').replace(/\/$/, '');
}

let wakeInProgress = false;
let nextWakeAt = 0;

/** Start the API in parallel with sign-in and browser startup. */
export function wakeApiForSignIn() {
  if (typeof navigator === 'undefined' || !navigator.onLine || wakeInProgress || Date.now() < nextWakeAt) return;
  wakeInProgress = true;
  nextWakeAt = Date.now() + 5_000;
  void withRequestDeadline(signal => fetch(`${apiBaseUrl()}/api/health`, {
    cache: 'no-store', credentials: 'omit', signal, headers: { Accept: 'application/json' }
  }), 75_000).then(response => {
    if (response.ok && response.headers.get('content-type')?.includes('application/json')) {
      nextWakeAt = Date.now() + 60_000;
    }
  }).catch(() => undefined).finally(() => { wakeInProgress = false; });
}

function retryDelay(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, ms);
    signal.addEventListener('abort', abort, { once: true });
  });
}

/** Retry an interrupted startup read under the caller's single deadline. */
export async function retryStartupRead<T>(
  read: () => Promise<T>, isTransient: (error: unknown) => boolean, signal: AbortSignal
): Promise<T> {
  let delay = 500;
  for (;;) {
    signal.throwIfAborted();
    try {
      const result = await read();
      signal.throwIfAborted();
      return result;
    } catch (error) {
      if (signal.aborted || !isTransient(error) || (typeof navigator !== 'undefined' && navigator.onLine === false)) throw error;
      await retryDelay(delay, signal);
      delay = Math.min(delay * 2, 8_000);
    }
  }
}
