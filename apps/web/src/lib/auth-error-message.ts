export type SignInPhase = 'credentials' | 'workspace';
export type SignInErrorMessage = { title: string; message: string };

/** Only return approved copy; provider/API messages may include internal details. */
export function signInErrorMessage(reason: unknown, phase: SignInPhase = 'credentials'): SignInErrorMessage {
  const value = reason && typeof reason === 'object' ? reason as { code?: unknown; status?: unknown; name?: unknown; message?: unknown } : {};
  const code = typeof value.code === 'string' ? value.code.toLowerCase() : '';
  const status = typeof value.status === 'number' ? value.status : 0;
  if (code === 'auth/too-many-requests' || status === 429) {
    return { title: 'Please wait a moment', message: 'There have been too many sign-in attempts. Wait a few minutes, then try again.' };
  }
  if (code === 'auth/network-request-failed' || value.name === 'AbortError' || value.name === 'TimeoutError' || status === 408 || status === 504 ||
      (value.name === 'TypeError' && typeof value.message === 'string' && /failed to fetch|networkerror|network request failed|load failed/i.test(value.message))) {
    return { title: 'Connection interrupted', message: 'We could not connect. Check your internet connection and try signing in again.' };
  }
  if (phase === 'credentials' && ['auth/invalid-credential', 'auth/invalid-login-credentials', 'auth/wrong-password', 'auth/user-not-found', 'auth/invalid-email', 'auth/missing-password', 'auth/user-disabled'].includes(code)) {
    return { title: 'Check your sign-in details', message: 'We could not sign you in with that email and password. Check both and try again, or use Forgot password.' };
  }
  if (phase === 'workspace') {
    if (status === 401 || status === 403 || code === 'auth/user-token-expired' || code === 'auth/invalid-user-token') {
      return { title: 'Please sign in again', message: 'Your workspace access could not be verified. Sign in again. If this continues, contact Brandspire support.' };
    }
    return { title: 'Workspace could not open', message: 'Please try signing in again in a moment. If this continues, contact Brandspire support.' };
  }
  // Unknown codes, configuration failures and auth/404 are service errors,
  // not evidence that an email address or password is incorrect.
  return { title: 'Sign-in is temporarily unavailable', message: 'Please try again in a moment. If this continues, contact Brandspire support.' };
}
