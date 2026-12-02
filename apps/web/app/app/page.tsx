'use client';

import WorkspaceLogo from '@/components/pos/WorkspaceLogo';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { getFirebaseAuth } from '@/lib/firebase';
import { getPostLoginRoute } from '@/lib/auth-routing';

const allowedRoutes = new Set(['/', '/owner', '/staff', '/admin', '/auth/status', '/auth/login']);

export default function AppEntry() {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(() => { if (active) setFailed(true); }, 10000);
    async function open() {
      try {
        const auth = getFirebaseAuth();
        await auth.authStateReady();
        const route = auth.currentUser ? await getPostLoginRoute() : '/auth/login';
        if (active) window.location.replace(allowedRoutes.has(route) ? route : '/auth/login');
      } catch {
        if (active) setFailed(true);
      } finally {
        window.clearTimeout(timer);
      }
    }
    void open();
    return () => { active = false; window.clearTimeout(timer); };
  }, []);

  return <main className="auth-wrap">
    <section className="card auth-card narrow">
      <div className="auth-head">
        <WorkspaceLogo/>
        <h1>Brandspire POS</h1>
        <p role="status">{failed ? 'Your workspace is taking longer to open.' : 'Opening your workspace…'}</p>
      </div>
      <Link className="btn btn-primary" href="/auth/login">Go to sign-in</Link>
    </section>
  </main>;
}
