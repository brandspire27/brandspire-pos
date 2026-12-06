'use client';

import WorkspaceLogo from '@/components/pos/WorkspaceLogo';
import Link from 'next/link';
import { FormEvent, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ApiRequestError, getFirebaseAuth, wakeApiForSignIn } from '@/lib/firebase';
import { onAuthStateChanged, signInWithEmailAndPassword, signOut, type User } from 'firebase/auth';
import { getPostLoginRoute } from '@/lib/auth-routing';
import PasswordInput from '@/components/auth/PasswordInput';
import { signInErrorMessage, type SignInErrorMessage, type SignInPhase } from '@/lib/auth-error-message';

export default function LoginPage() {
  const router = useRouter();
  const [phase, setPhase] = useState<SignInPhase | null>(null);
  const [takingLonger, setTakingLonger] = useState(false);
  const [savedUser, setSavedUser] = useState<User | null>(null);
  const [showCredentials, setShowCredentials] = useState(false);
  const [error, setError] = useState<SignInErrorMessage | null>(null);
  const request = useRef<AbortController | null>(null);
  const loading = phase !== null;
  const canContinue = savedUser && !showCredentials;

  useEffect(() => {
    wakeApiForSignIn();
    try { return onAuthStateChanged(getFirebaseAuth(), setSavedUser); }
    catch { /* Display setup failures only when the user signs in. */ }
  }, []);

  useEffect(() => () => request.current?.abort(), []);

  useEffect(() => {
    setTakingLonger(false);
    if (!phase) return;
    const timer = window.setTimeout(() => setTakingLonger(true), 6_000);
    return () => window.clearTimeout(timer);
  }, [phase]);

  async function openWorkspace(emailAndPassword?: { email: string; password: string; clearPassword: () => void }) {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    const signal = controller.signal;
    let step: SignInPhase = emailAndPassword ? 'credentials' : 'workspace';
    let uid = emailAndPassword ? null : savedUser?.uid;
    setPhase(step);
    setError(null);
    wakeApiForSignIn();
    try {
      const auth = getFirebaseAuth();
      if (emailAndPassword) {
        const credential = await signInWithEmailAndPassword(auth, emailAndPassword.email, emailAndPassword.password);
        if (signal.aborted) return;
        uid = credential.user.uid;
        emailAndPassword.clearPassword();
        setSavedUser(credential.user);
        setShowCredentials(false);
        step = 'workspace';
        setPhase(step);
      }
      if (!uid || auth.currentUser?.uid !== uid) throw new ApiRequestError(401);
      const route = await getPostLoginRoute(signal);
      if (signal.aborted) return;
      if (auth.currentUser?.uid !== uid) throw new ApiRequestError(401);
      router.replace(route);
    } catch (reason) {
      if (signal.aborted) return;
      const copy = signInErrorMessage(reason, step);
      const sessionRejected = reason instanceof ApiRequestError && [401, 403].includes(reason.status);
      if (uid && !sessionRejected) {
        setError(reason instanceof ApiRequestError && reason.status === 429 ? copy : {
          ...copy, message: 'Your sign-in was confirmed. Try opening the workspace again without re-entering your password.'
        });
      } else {
        if (sessionRejected && uid) {
          const auth = getFirebaseAuth();
          if (auth.currentUser?.uid === uid) await signOut(auth).catch(() => undefined);
          if (signal.aborted) return;
          setShowCredentials(true);
        }
        setError(copy);
      }
    } finally {
      if (request.current === controller) request.current = null;
      if (!signal.aborted) setPhase(null);
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const passwordField = event.currentTarget.elements.namedItem('password');
    void openWorkspace({
      email: String(form.get('email') ?? '').trim(),
      password: String(form.get('password') ?? ''),
      clearPassword: () => { if (passwordField instanceof HTMLInputElement) passwordField.value = ''; }
    });
  }

  const busyCopy = phase === 'credentials'
    ? (takingLonger ? 'Checking your sign-in is taking a little longer…' : 'Checking your sign-in…')
    : (takingLonger ? 'Your sign-in is confirmed. The workspace is still connecting…' : 'Opening your workspace…');

  return (
    <main className="auth-wrap">
      <section className="card auth-card narrow">
        <div className="auth-head">
          <div className="brand-lockup"><WorkspaceLogo/><div className="brand-copy"><strong>Brandspire POS</strong><small>Secure workspace</small></div></div>
          <h1>Welcome back.</h1>
          <p>Sign in once. Brandspire POS automatically takes you to the correct Admin, Owner or Staff workspace.</p>
        </div>
        {loading && <p className="muted" role="status" aria-live="polite">{busyCopy}</p>}
        {error && <div className="form-error" role="alert"><strong>{error.title}</strong><p>{error.message}</p></div>}
        {canContinue ? <div aria-busy={loading}>
          {savedUser.email && <p className="muted">Continue as <strong>{savedUser.email}</strong>.</p>}
          <div className="form-actions">
            <button className="btn" type="button" disabled={loading} onClick={() => { setShowCredentials(true); setError(null); }}>Use another account</button>
            <button className="btn btn-primary" type="button" disabled={loading} onClick={() => void openWorkspace()}>
              {loading ? 'Opening…' : error ? 'Try opening workspace again' : 'Continue to workspace'}
            </button>
          </div>
        </div> : <form onSubmit={handleSubmit} aria-busy={loading}>
          <div className="field"><label htmlFor="email">Email address</label><input autoFocus className="input" id="email" name="email" type="email" autoComplete="email" required /></div>
          <div className="field" style={{ marginTop: 14 }}><label htmlFor="password">Password</label><PasswordInput id="password" name="password" autoComplete="current-password" required /></div>
          <div style={{ marginTop: 10, textAlign: 'right' }}><Link href="/auth/forgot-password" style={{ fontWeight: 700, color: '#2343af' }}>Forgot password?</Link></div>
          <div className="form-actions"><Link className="btn" href="/">Back</Link><button className="btn btn-primary" disabled={loading} type="submit">{phase === 'workspace' ? 'Opening…' : loading ? 'Signing in…' : 'Login securely'}</button></div>
        </form>}
        <div className="auth-split-note">Owner applications are reviewed by the Brandspire Admin Team before business access is activated.</div>
        <p className="center muted" style={{ marginTop: 20 }}>New business owner? <Link href="/auth/signup" style={{ fontWeight: 800, color: '#2343af' }}>Apply for access</Link></p>
      </section>
    </main>
  );
}
