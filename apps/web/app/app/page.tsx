'use client';

import WorkspaceLogo from '@/components/pos/WorkspaceLogo';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { signOut } from 'firebase/auth';
import { ApiRequestError, getFirebaseAuth, wakeApiForSignIn } from '@/lib/firebase';
import { withRequestDeadline } from '@/lib/request-deadline';
import { getPostLoginRoute } from '@/lib/auth-routing';

export default function AppEntry() {
  const router = useRouter();
  const [phase, setPhase] = useState<'session' | 'workspace' | 'failed'>('session');
  const [slow, setSlow] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;
    const timer = window.setTimeout(() => setSlow(true), 6_000);
    wakeApiForSignIn();
    async function open() {
      let uid: string | undefined;
      try {
        const auth = getFirebaseAuth();
        await withRequestDeadline(async () => auth.authStateReady(), 15_000);
        if (signal.aborted) return;
        uid = auth.currentUser?.uid;
        if (!uid) {
          router.replace('/auth/login');
          return;
        }
        setPhase('workspace');
        const route = await getPostLoginRoute(signal);
        if (!signal.aborted) router.replace(auth.currentUser?.uid === uid ? route : '/auth/login');
      } catch (error) {
        if (signal.aborted) return;
        if (error instanceof ApiRequestError && [401, 403].includes(error.status)) {
          const auth = getFirebaseAuth();
          if (uid && auth.currentUser?.uid === uid) await signOut(auth).catch(() => undefined);
          if (!signal.aborted) router.replace('/auth/login');
        } else setPhase('failed');
      } finally {
        window.clearTimeout(timer);
      }
    }
    void open();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [attempt, router]);

  const statusText = phase === 'failed' ? 'Your workspace could not open. Check your connection and try again.'
    : phase === 'session' ? (slow ? 'Checking your saved sign-in is taking a little longer…' : 'Checking your saved sign-in…')
    : (slow ? 'Your sign-in is confirmed. The workspace is still connecting…' : 'Opening your workspace…');

  return <main className="auth-wrap">
    <section className="card auth-card narrow">
      <div className="auth-head">
        <WorkspaceLogo/>
        <h1>Brandspire POS</h1>
        <p role="status">{statusText}</p>
      </div>
      <div className="form-actions">
        {phase === 'failed' && <button className="btn btn-primary" type="button" onClick={() => {
          setPhase('session');
          setSlow(false);
          setAttempt(current => current + 1);
        }}>Try again</button>}
        <Link className="btn" href="/auth/login">Go to sign-in</Link>
      </div>
    </section>
  </main>;
}
