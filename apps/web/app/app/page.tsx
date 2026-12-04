'use client';

import WorkspaceLogo from '@/components/pos/WorkspaceLogo';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { ApiRequestError, getFirebaseAuth, wakeApiForSignIn } from '@/lib/firebase';
import { withRequestDeadline } from '@/lib/request-deadline';
import { getPostLoginRoute } from '@/lib/auth-routing';

export default function AppEntry() {
  const [status, setStatus] = useState<'loading' | 'slow' | 'failed'>('loading');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(() => { if (active) setStatus('slow'); }, 6_000);
    async function open() {
      try {
        const auth = getFirebaseAuth();
        await withRequestDeadline(async () => auth.authStateReady(), 15_000);
        const user = auth.currentUser;
        if (user) wakeApiForSignIn();
        const route = user ? await getPostLoginRoute() : '/auth/login';
        if (active) window.location.replace(auth.currentUser === user ? route : '/auth/login');
      } catch (error) {
        if (active && error instanceof ApiRequestError && [401, 403].includes(error.status)) window.location.replace('/auth/login');
        else if (active) setStatus('failed');
      } finally {
        window.clearTimeout(timer);
      }
    }
    void open();
    return () => { active = false; window.clearTimeout(timer); };
  }, [attempt]);

  return <main className="auth-wrap">
    <section className="card auth-card narrow">
      <div className="auth-head">
        <WorkspaceLogo/>
        <h1>Brandspire POS</h1>
        <p role="status">{status === 'failed' ? 'Your workspace could not open. Check your connection and try again.' : status === 'slow' ? 'The workspace is taking longer to respond. This can happen after a quiet period.' : 'Opening your workspace…'}</p>
      </div>
      <div className="form-actions">
        {status === 'failed' && <button className="btn btn-primary" type="button" onClick={() => { setStatus('loading'); setAttempt(current => current + 1); }}>Try again</button>}
        <Link className="btn" href="/auth/login">Go to sign-in</Link>
      </div>
    </section>
  </main>;
}
