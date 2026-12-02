'use client';

import WorkspaceLogo from '@/components/pos/WorkspaceLogo';
import Link from 'next/link';
import { FormEvent, useEffect, useState } from 'react';
import { applyActionCode, confirmPasswordReset, verifyPasswordResetCode } from 'firebase/auth';
import PasswordInput from '@/components/auth/PasswordInput';
import { getFirebaseAuth } from '@/lib/firebase';

function actionError(reason: unknown, fallback: string) {
  const code = typeof reason === 'object' && reason !== null && 'code' in reason ? reason.code : '';
  if (['auth/expired-action-code', 'auth/invalid-action-code', 'auth/user-not-found', 'auth/user-disabled'].includes(String(code))) return 'This link is no longer valid. Request a new link and try again.';
  if (code === 'auth/weak-password' || code === 'auth/password-does-not-meet-requirements') return 'Choose a stronger password with at least eight characters, then try again.';
  if (code === 'auth/network-request-failed') return 'Connection interrupted. Check your internet connection and try again.';
  if (code === 'auth/too-many-requests') return 'There have been too many attempts. Wait a few minutes, then try again.';
  return fallback;
}

export default function ResetPasswordPage() {
  const [checking, setChecking] = useState(true);
  const [ready, setReady] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState(false);
  const [verification, setVerification] = useState(false);

  useEffect(() => {
    let active = true;
    const params = new URLSearchParams(window.location.search);
    const mode = params.get('mode');
    const code = params.get('oobCode');
    setVerification(mode === 'verifyEmail');
    void (async () => {
      try {
        if (!code || !mode) throw { code: 'auth/invalid-action-code' };
        const auth = getFirebaseAuth();
        if (mode === 'resetPassword') await verifyPasswordResetCode(auth, code);
        else if (mode === 'verifyEmail') await applyActionCode(auth, code);
        else throw { code: 'auth/invalid-action-code' };
        if (active) setReady(true);
      } catch (reason) {
        if (active) setError(actionError(reason, 'We could not check this link right now. Please refresh and try again.'));
      } finally {
        if (active) setChecking(false);
      }
    })();

    return () => {
      active = false;
    };
  }, []);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLoading(true);
    setError('');
    const form = new FormData(event.currentTarget);
    const password = String(form.get('password') ?? '');
    const confirmation = String(form.get('confirmPassword') ?? '');
    if (password !== confirmation) {
      setError('The passwords do not match.');
      setLoading(false);
      return;
    }

    try {
      const code = new URLSearchParams(window.location.search).get('oobCode');
      if (!code) throw { code: 'auth/invalid-action-code' };
      await confirmPasswordReset(getFirebaseAuth(), code, password);
      setSuccess(true);
    } catch (reason) {
      setError(actionError(reason, 'We could not update your password right now. Please try again in a moment.'));
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="auth-wrap">
      <section className="card auth-card narrow">
        <div className="auth-head">
          <div className="brand-lockup"><WorkspaceLogo/><div className="brand-copy"><strong>Brandspire POS</strong><small>Password recovery</small></div></div>
          <h1>{verification ? 'Verify your email.' : 'Reset your password.'}</h1>
          <p>{verification ? 'Confirm your email address for your Brandspire POS account.' : 'Choose a new password for your Brandspire POS account.'}</p>
        </div>
        {checking ? <p role="status">Checking your link…</p> : verification && ready ? (
          <>
            <div className="form-success" role="status">Your email address is verified. Sign in to continue.</div>
            <div className="form-actions"><Link className="btn btn-primary" href="/auth/login">Go to login</Link></div>
          </>
        ) : success ? (
          <>
            <div className="form-success" role="status">Your password has been updated. You can now sign in with your new password.</div>
            <div className="form-actions"><Link className="btn btn-primary" href="/auth/login">Go to login</Link></div>
          </>
        ) : !ready ? (
          <>
            <div className="form-error" role="alert">{error || 'This link is invalid or has expired. Request a new link to continue.'}</div>
            <div className="form-actions"><Link className="btn btn-primary" href={verification ? '/auth/login' : '/auth/forgot-password'}>{verification ? 'Go to login' : 'Request a new link'}</Link></div>
          </>
        ) : (
          <form onSubmit={handleSubmit} aria-busy={loading}>
            <div className="field"><label htmlFor="password">New password</label><PasswordInput id="password" name="password" autoComplete="new-password" minLength={8} required /></div>
            <div className="field" style={{ marginTop: 14 }}><label htmlFor="confirmPassword">Confirm new password</label><PasswordInput id="confirmPassword" name="confirmPassword" autoComplete="new-password" minLength={8} required /></div>
            {error && <div className="form-error" role="alert">{error}</div>}
            <div className="form-actions"><Link className="btn" href="/auth/login">Cancel</Link><button className="btn btn-primary" disabled={loading} type="submit">{loading ? 'Updating…' : 'Update password'}</button></div>
          </form>
        )}
      </section>
    </main>
  );
}
