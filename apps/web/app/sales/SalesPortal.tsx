'use client';

import Link from 'next/link';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { createUserWithEmailAndPassword, onAuthStateChanged, sendEmailVerification, signInWithEmailAndPassword, signOut, type User } from 'firebase/auth';
import PasswordInput from '@/components/auth/PasswordInput';
import SalesPartnerCodeField from '@/components/auth/SalesPartnerCodeField';
import WorkspaceLogo from '@/components/pos/WorkspaceLogo';
import { signInErrorMessage } from '@/lib/auth-error-message';
import { retryStartupRead } from '@/lib/api-startup';
import { ApiRequestError, authenticatedApiRequest, getFirebaseAuth, isTransientStartupRequest, wakeApiForSignIn } from '@/lib/firebase';
import { withRequestDeadline } from '@/lib/request-deadline';
import { optionalSalesPartnerCode, salesInviteCode } from '@/lib/sales-partner-code';
import PartnerGuides from './PartnerGuides';
import PartnerPayout from './PartnerPayout';
import PartnerReferrals from './PartnerReferrals';
import PartnerTraining from './PartnerTraining';
import { rupees, salesDate, salesError, salesRequest, type Partner, type SalesDashboard } from './sales-api';
import styles from './portal.module.css';

const statusCopy = {
  PENDING: ['Application under review', 'Brandspire will review your application after you verify your email. Check back here for the decision.'],
  APPROVED: ['Application approved', 'Verify your email to open your partner workspace.'],
  REJECTED: ['Application declined', 'Contact Brandspire support if you have questions about the decision.'],
  SUSPENDED: ['Partner access paused', 'Contact Brandspire support for help with your account.']
};

type Mode = 'signup' | 'login';
type Tab = 'Overview' | 'Referrals' | 'Training' | 'Guides' | 'Payouts';
const tabs: Tab[] = ['Overview', 'Referrals', 'Training', 'Guides', 'Payouts'];

function inputValue(form: FormData, name: string) {
  return String(form.get(name) ?? '').trim();
}

function applicationFrom(form: FormData) {
  const name = inputValue(form, 'name');
  const rawPhone = inputValue(form, 'phone').replace(/[\s-]/g, '');
  const phone = rawPhone.replace(/^\+91(?=\d{10}$)/, '');
  if (name.length < 2) throw new Error('Enter your full name.');
  if (!/^[6-9]\d{9}$/.test(phone)) throw new Error('Enter a 10-digit Indian mobile number.');
  return { name, phone, referralCode: optionalSalesPartnerCode(form.get('referralCode'), 'referral') };
}

type ReferralField = { referralCode: string; setReferralCode: (code: string) => void };

function ProfileFields({ referralCode, setReferralCode }: ReferralField) {
  return <>
    <div className="field"><label htmlFor="sales-name">Full name</label><input id="sales-name" name="name" className="input" minLength={2} maxLength={120} autoComplete="name" required /></div>
    <div className="field"><label htmlFor="sales-phone">Mobile number</label><input id="sales-phone" name="phone" className="input" type="tel" inputMode="tel" autoComplete="tel-national" maxLength={18} required /></div>
    <SalesPartnerCodeField field="referralCode" value={referralCode} onChange={setReferralCode} />
  </>;
}

type AccessProps = ReferralField & { onNotice: (notice: string) => void; setSignupRunning: (running: boolean) => void };

function AccessForm({ onNotice, setSignupRunning, referralCode, setReferralCode }: AccessProps) {
  const [mode, setMode] = useState<Mode>('signup');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);

  async function enter(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) return;
    const form = new FormData(event.currentTarget);
    let application: ReturnType<typeof applicationFrom> | null = null;
    try {
      if (mode === 'signup') application = applicationFrom(form);
    } catch (reason) {
      setError(salesError(reason, 'Check your application details.'));
      return;
    }
    const email = inputValue(form, 'email');
    const password = String(form.get('password') ?? '');
    submitting.current = true;
    setBusy(true);
    setError('');
    onNotice('');
    if (application) setSignupRunning(true);
    try {
      const auth = getFirebaseAuth();
      if (!application) {
        await signInWithEmailAndPassword(auth, email, password);
        return;
      }
      const credential = await createUserWithEmailAndPassword(auth, email, password);
      try {
        await salesRequest<Partner>('/application', { method: 'POST', body: JSON.stringify(application) });
      } catch (reason) {
        onNotice(salesError(reason, 'Your account was created. Complete your application below.'));
        return;
      }
      try {
        await sendEmailVerification(credential.user);
        onNotice('Application submitted. We sent you an email verification link.');
      } catch {
        onNotice('Application submitted. Use Send verification email to request your link.');
      }
    } catch (reason) {
      const code = reason && typeof reason === 'object' && 'code' in reason ? reason.code : '';
      if (code === 'auth/email-already-in-use') {
        setMode('login');
        setError('This email already has an account. Sign in to continue or use a separate partner email.');
      } else if (code === 'auth/weak-password' || code === 'auth/password-does-not-meet-requirements') {
        setError('Choose a stronger password and try again.');
      } else {
        setError(signInErrorMessage(reason).message);
      }
    } finally {
      if (application) setSignupRunning(false);
      submitting.current = false;
      setBusy(false);
    }
  }

  return <section className={styles.accessCard} aria-labelledby="sales-access-title">
    <div className={styles.modeSwitch} aria-label="Account actions">
      <button type="button" aria-pressed={mode === 'signup'} disabled={busy} onClick={() => { setMode('signup'); setError(''); }}>Sign up</button>
      <button type="button" aria-pressed={mode === 'login'} disabled={busy} onClick={() => { setMode('login'); setError(''); }}>Sign in</button>
    </div>
    <h2 id="sales-access-title">{mode === 'signup' ? 'Apply as a Sales Partner' : 'Sign in to Sales Partners'}</h2>
    {mode === 'signup' && <p className={styles.muted}>Use an email separate from any BSP POS Owner or Staff account.</p>}
    <form onSubmit={event => void enter(event)} aria-busy={busy}>
      <fieldset className={styles.fieldset} disabled={busy}>
        {mode === 'signup' && <ProfileFields referralCode={referralCode} setReferralCode={setReferralCode} />}
        <div className="field"><label htmlFor="sales-email">Email address</label><input id="sales-email" className="input" name="email" type="email" autoComplete="username" required /></div>
        <div className="field"><label htmlFor="sales-password">{mode === 'signup' ? 'Create password' : 'Password'}</label><PasswordInput key={mode} id="sales-password" name="password" minLength={mode === 'signup' ? 8 : undefined} autoComplete={mode === 'signup' ? 'new-password' : 'current-password'} required /></div>
        {error && <p role="alert" className="form-error">{error}</p>}
        <button type="submit" className="btn btn-primary">{busy ? 'Please wait…' : mode === 'signup' ? 'Submit application' : 'Sign in'}</button>
        {mode === 'login' && <Link href="/auth/forgot-password">Forgot password?</Link>}
      </fieldset>
    </form>
  </section>;
}

function PublicHome(props: AccessProps) {
  return <main className={styles.publicGrid}>
    <div className={styles.intro}>
      <h1>Set up shops with Brandspire POS.</h1>
      <p>Help shopkeepers start billing and track your installations and commission in one place.</p>
      <ol className={styles.steps}>
        <li><strong>Apply for approval</strong><span>Sign up and verify your email.</span></li>
        <li><strong>Complete your training</strong><span>Learn installation, billing and printer setup.</span></li>
        <li><strong>Track your earnings</strong><span>See verified installations and recorded payouts.</span></li>
      </ol>
    </div>
    <AccessForm {...props}/>
  </main>;
}

function Overview({ data, openReferrals }: { data: SalesDashboard; openReferrals: () => void }) {
  const { summary, installations } = data;
  return <section className={styles.section} aria-labelledby="installation-title">
    <div className={styles.sectionHead}><h2 id="installation-title">Verified installations</h2><p>Commission appears here after Brandspire verifies and credits a shop installation.</p></div>
    <button type="button" className="btn" onClick={openReferrals}>View installer code and referral rewards</button>
    <dl className={styles.metrics}>
      <div><dt>Installations</dt><dd>{summary.installations}</dd></div>
      <div><dt>Total earned</dt><dd>{rupees(summary.earnedPaise)}</dd></div>
      <div><dt>Paid out</dt><dd>{rupees(summary.paidPaise)}</dd></div>
      <div><dt>Awaiting payout</dt><dd>{rupees(summary.balancePaise)}</dd></div>
    </dl>
    {installations.length === 0 ? <p className={styles.empty}>Your first verified installation will appear here.</p>
      : <ul className={styles.plainList}>{installations.map(installation => <li className={styles.listRow} key={installation.id}>
        <div><strong>{installation.businessName}</strong><p>{salesDate(installation.installedAt)} · {installation.reference}</p></div>
        <div className={styles.actions}><strong>{rupees(installation.commissionPaise)}</strong><span className={installation.paidAt ? styles.goodStatus : styles.status}>{installation.paidAt ? 'Paid' : 'Awaiting payout'}</span></div>
      </li>)}</ul>}
    {summary.installations > installations.length && <p className={styles.muted}>Showing your latest {installations.length} installations.</p>}
  </section>;
}

function readPartnerStartup<T>(route: '/me' | '/dashboard', userId: string, signal: AbortSignal) {
  const auth = getFirebaseAuth();
  return retryStartupRead(async () => {
    if (auth.currentUser?.uid !== userId) throw new ApiRequestError(401);
    const result = await authenticatedApiRequest<{ success: true; data: T }>(`/sales${route}`, { signal });
    if (auth.currentUser?.uid !== userId) throw new ApiRequestError(401);
    if (result?.success !== true || !Object.hasOwn(result, 'data')) throw new ApiRequestError(503);
    return result.data;
  }, isTransientStartupRequest, signal);
}

function PartnerWorkspace({ user, signupRunning, referralCode, setReferralCode }: ReferralField & { user: User; signupRunning: boolean }) {
  const [verified, setVerified] = useState(user.emailVerified);
  const [partner, setPartner] = useState<Partner | null | undefined>(undefined);
  const [data, setData] = useState<SalesDashboard | null>(null);
  const [tab, setTab] = useState<Tab>('Overview');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingSlow, setLoadingSlow] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const processing = useRef(false);

  useEffect(() => {
    if (signupRunning) return;
    const controller = new AbortController();
    wakeApiForSignIn();
    setLoadingSlow(false);
    const slowTimer = window.setTimeout(() => setLoadingSlow(true), 6_000);
    void withRequestDeadline(async signal => {
      const result = await readPartnerStartup<Partner | null>('/me', user.uid, signal);
      signal.throwIfAborted();
      setPartner(result);
      if (result?.status !== 'APPROVED' || !verified) return;
      const dashboard = await readPartnerStartup<SalesDashboard>('/dashboard', user.uid, signal);
      signal.throwIfAborted();
      setData(dashboard);
    }, 80_000, controller.signal).catch(reason => {
      if (!controller.signal.aborted) setError(salesError(reason, 'Could not open your partner workspace.'));
    }).finally(() => {
      window.clearTimeout(slowTimer);
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => { controller.abort(); window.clearTimeout(slowTimer); };
  }, [user.uid, verified, attempt, signupRunning]);

  async function run(action: () => Promise<void>) {
    if (processing.current) return;
    processing.current = true;
    setBusy(true);
    setError('');
    setMessage('');
    try { await action(); }
    catch (reason) { setError(salesError(reason, 'Could not complete this action. Try again.')); }
    finally { processing.current = false; setBusy(false); }
  }

  function refresh() {
    void run(async () => {
      try {
        await user.reload();
        await user.getIdToken(true);
      } catch {
        throw new Error('Could not check your account. Check your connection and try again.');
      }
      if (!user.emailVerified) setMessage('Open the verification link in your email, then check again.');
      setVerified(user.emailVerified);
      setData(null);
      setLoading(true);
      setAttempt(value => value + 1);
    });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    void run(async () => {
      const latest = await salesRequest<Partner>('/application', { method: 'POST', body: JSON.stringify(applicationFrom(form)) });
      setPartner(latest);
      if (user.emailVerified) {
        setMessage('Application submitted for review.');
        return;
      }
      try {
        await sendEmailVerification(user);
        setMessage('Application submitted. Check your email for the verification link.');
      } catch {
        setMessage('Application submitted. Use Send verification email to request your link.');
      }
    });
  }

  function sendVerification() {
    void run(async () => {
      try { await sendEmailVerification(user); }
      catch { throw new Error('Could not send another verification email. Wait a moment and try again.'); }
      setMessage('Verification email sent. Check your inbox and spam folder.');
    });
  }

  if (data && verified) return <main className={styles.workspace}>
    <div className={styles.workspaceHero}>
      <div><h1>Welcome, {data.partner.name}.</h1><p>Track shop installations, training and earnings.</p></div>
      <button type="button" className={styles.heroButton} disabled={busy} onClick={refresh}>Refresh</button>
    </div>
    <nav className={styles.tabs} aria-label="Partner workspace">
      {tabs.map(label => <button type="button" key={label} aria-pressed={tab === label} onClick={() => setTab(label)}>{label}</button>)}
    </nav>
    {error && <p className="form-error" role="alert">{error}</p>}
    {tab === 'Overview' && <Overview data={data} openReferrals={() => setTab('Referrals')} />}
    {tab === 'Referrals' && <PartnerReferrals data={data} />}
    {tab === 'Training' && <PartnerTraining />}
    {tab === 'Guides' && <PartnerGuides />}
    {tab === 'Payouts' && <PartnerPayout />}
  </main>;

  const waiting = loading || signupRunning;
  const status = partner ? statusCopy[partner.status] : null;
  const openFailed = !waiting && (partner === undefined || partner?.status === 'APPROVED' && verified);
  return <main className={styles.statusLayout}>
    <section className={styles.accessCard} aria-busy={waiting || busy}>
      <h1>{waiting ? 'Opening your Sales Partner account…' : openFailed ? 'Could not open your account' : status?.[0] ?? 'Finish your application'}</h1>
      <p className={styles.accountEmail}>{user.email}</p>
      {loadingSlow && loading && !signupRunning && <p className={styles.muted} role="status">Your workspace is still connecting…</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
      {message && <p className={styles.success} role="status">{message}</p>}
      {!waiting && partner === null && <form onSubmit={submit}>
        <p className={styles.muted}>Complete these details to request access. Use an account dedicated to the sales portal.</p>
        <fieldset className={styles.fieldset} disabled={busy}>
          <ProfileFields referralCode={referralCode} setReferralCode={setReferralCode} />
          <button type="submit" className="btn btn-primary">{busy ? 'Submitting…' : 'Submit application'}</button>
        </fieldset>
      </form>}
      {!waiting && status && !openFailed && <div>
        <p className={styles.muted}>{verified && partner?.status === 'PENDING' ? 'Email verified. Brandspire is reviewing your application. Check your status here.' : status[1]}</p>
        {partner?.note && <p className={styles.reviewNote}>{partner.note}</p>}
      </div>}
      {!waiting && partner && !verified && <div className={styles.destination}>
        <div><strong>Verify your email</strong><p>Open the link we sent to your inbox.</p></div>
        <button type="button" className="btn" disabled={busy} onClick={sendVerification}>Send verification email</button>
      </div>}
      {!waiting && (partner !== null || openFailed) && <button type="button" className="btn btn-primary" disabled={busy} onClick={refresh}>{busy ? 'Checking…' : 'Check application status'}</button>}
    </section>
  </main>;
}

export default function SalesPortal() {
  const [user, setUser] = useState<User | null>(null);
  const [signupRunning, setSignupRunning] = useState(false);
  const [referralCode, setReferralCode] = useState('');
  const [notice, setNotice] = useState('');
  const [logoutError, setLogoutError] = useState('');

  useEffect(() => {
    wakeApiForSignIn();
    const invite = salesInviteCode(window.location.search);
    if (invite) setReferralCode(current => current || invite);
    try { return onAuthStateChanged(getFirebaseAuth(), setUser); }
    catch { /* The active account form shows a setup error if sign-in is attempted. */ }
  }, []);

  async function leave() {
    setLogoutError('');
    try {
      await signOut(getFirebaseAuth());
      setNotice('');
      setReferralCode('');
    } catch { setLogoutError('Could not sign out. Please try again.'); }
  }

  return <div className={styles.portal}>
    <header className={styles.header}>
      <Link href="/sales" className={styles.brand}><WorkspaceLogo /><span><strong>Brandspire POS</strong><span>Sales Partners</span></span></Link>
      {user ? <button type="button" className="btn" onClick={() => void leave()}>Sign out</button> : <Link href="/" className="btn">BSP POS home</Link>}
    </header>
    {notice && <p role="status" className={styles.notice}>{notice}</p>}
    {logoutError && <p role="alert" className={`form-error ${styles.notice}`}>{logoutError}</p>}
    {user ? <PartnerWorkspace key={user.uid} user={user} signupRunning={signupRunning} referralCode={referralCode} setReferralCode={setReferralCode} />
      : <PublicHome onNotice={setNotice} setSignupRunning={setSignupRunning} referralCode={referralCode} setReferralCode={setReferralCode} />}
  </div>;
}
