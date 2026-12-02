'use client';

import WorkspaceLogo from '@/components/pos/WorkspaceLogo';
import Link from 'next/link';
import { FormEvent, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { getFirebaseAuth } from '@/lib/firebase';
import { signInWithEmailAndPassword, signOut } from 'firebase/auth';
import { getPostLoginRoute } from '@/lib/auth-routing';
import PasswordInput from '@/components/auth/PasswordInput';
import { signInErrorMessage, type SignInErrorMessage, type SignInPhase } from '@/lib/auth-error-message';

export default function LoginPage() {
  const router = useRouter();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<SignInErrorMessage | null>(null);
  const submitting = useRef(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) return;
    submitting.current = true;
    setLoading(true); setError(null);
    const form = new FormData(event.currentTarget);
    const email = String(form.get('email') ?? '').trim();
    const password = String(form.get('password') ?? '');
    let auth: ReturnType<typeof getFirebaseAuth> | undefined;
    let phase: SignInPhase = 'credentials';
    try {
      auth = getFirebaseAuth();
      await signInWithEmailAndPassword(auth, email, password);
      phase = 'workspace';
      const route = await getPostLoginRoute();
      router.push(route);
    } catch (reason) {
      if (auth) await signOut(auth).catch(() => undefined);
      setError(signInErrorMessage(reason, phase));
    } finally {
      submitting.current = false;
      setLoading(false);
    }
  }

  return (
    <main className="auth-wrap">
      <section className="card auth-card narrow">
        <div className="auth-head">
          <div className="brand-lockup"><WorkspaceLogo/><div className="brand-copy"><strong>Brandspire POS</strong><small>Secure workspace</small></div></div>
          <h1>Welcome back.</h1>
          <p>Sign in once. Brandspire POS automatically takes you to the correct Admin, Owner or Staff workspace.</p>
        </div>
        <form onSubmit={handleSubmit} aria-busy={loading}>
          <div className="field"><label htmlFor="email">Email address</label><input autoFocus className="input" id="email" name="email" type="email" autoComplete="email" required /></div>
          <div className="field" style={{ marginTop: 14 }}><label htmlFor="password">Password</label><PasswordInput id="password" name="password" autoComplete="current-password" required /></div>
          <div style={{ marginTop: 10, textAlign: 'right' }}><Link href="/auth/forgot-password" style={{ fontWeight: 700, color: '#2343af' }}>Forgot password?</Link></div>
          {error && <div className="form-error" role="alert"><strong>{error.title}</strong><p>{error.message}</p></div>}
          <div className="form-actions"><Link className="btn" href="/">Back</Link><button className="btn btn-primary" disabled={loading} type="submit">{loading ? 'Signing in…' : 'Login securely'}</button></div>
        </form>
        <div className="auth-split-note">Owner applications are reviewed by the Brandspire Admin Team before business access is activated.</div>
        <p className="center muted" style={{ marginTop: 20 }}>New business owner? <Link href="/auth/signup" style={{ fontWeight: 800, color: '#2343af' }}>Apply for access</Link></p>
      </section>
    </main>
  );
}
