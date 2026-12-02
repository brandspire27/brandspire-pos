import assert from 'node:assert/strict';
import { signInErrorMessage } from '../src/lib/auth-error-message.ts';

const credentials = signInErrorMessage({ code: 'auth/invalid-credential' });
for (const code of ['auth/wrong-password', 'auth/user-not-found', 'auth/invalid-login-credentials', 'auth/user-disabled']) {
  assert.deepEqual(signInErrorMessage({ code }), credentials, 'Credential errors must not disclose whether an account exists.');
}
assert.match(credentials.message, /Forgot password/);
assert.equal(signInErrorMessage({ code: 'auth/network-request-failed' }).title, 'Connection interrupted');
assert.equal(signInErrorMessage(new TypeError('Failed to fetch'), 'credentials').title, 'Connection interrupted');
assert.equal(signInErrorMessage({ status: 504 }, 'workspace').title, 'Connection interrupted');
assert.equal(signInErrorMessage({ code: 'auth/too-many-requests' }).title, 'Please wait a moment');
assert.equal(signInErrorMessage({ status: 429 }, 'workspace').title, 'Please wait a moment');
assert.equal(signInErrorMessage({ code: 'auth/404' }).title, 'Sign-in is temporarily unavailable');
assert.equal(signInErrorMessage({ status: 404 }, 'workspace').title, 'Workspace could not open');
assert.equal(signInErrorMessage({ status: 403 }, 'workspace').title, 'Please sign in again');
for (const phase of ['credentials', 'workspace']) {
  for (const reason of [null, undefined, 'Firebase: auth/404', new Error('Firebase auth/404 internal endpoint bearer-secret'), { code: 'auth/unknown', message: 'stack trace bearer-secret' }]) {
    const copy = JSON.stringify(signInErrorMessage(reason, phase));
    assert.doesNotMatch(copy, /Firebase|auth\/|404|endpoint|stack|bearer-secret/i, 'Provider and server details must stay out of customer-facing errors.');
  }
}
console.log('Auth error copy tests passed: credential privacy, network/rate limits, routing failures and internal-detail redaction.');
