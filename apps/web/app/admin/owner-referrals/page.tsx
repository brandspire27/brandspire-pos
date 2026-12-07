'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { adminDate, adminRequest } from '@/lib/admin-api';
import { withRequestDeadline } from '@/lib/request-deadline';
import styles from './owner-referrals.module.css';

type ReferralStatus = 'PENDING' | 'AWARDED' | 'DEFERRED' | 'REJECTED';
type ApplicationStatus = 'PENDING' | 'APPROVED' | 'REJECTED';

type Referral = {
  id: string;
  code: string;
  referrerOrganizationId: string;
  referrerBusinessName: string;
  referrerOwnerName: string | null;
  referredOrganizationId: string | null;
  referredBusinessName: string;
  referredOwnerName: string;
  referredOwnerEmail: string;
  referredOwnerPhone: string | null;
  applicationStatus: ApplicationStatus;
  status: ReferralStatus;
  submittedAt: string;
  awardedAt: string | null;
  rewardStartsAt: string | null;
  rewardEndsAt: string | null;
  previousAccessEndsAt?: string | null;
  installationPaymentMethod: string | null;
  installationPaymentStatus: string | null;
  installationPaymentVerifiedAt: string | null;
  readyToComplete: boolean;
  installationCompletedAt: string | null;
  deferredReason: string | null;
};

type ReferralData = {
  page: number;
  pageSize: number;
  matchedCount: number;
  summary: {
    invitedCount: number;
    pendingCount: number;
    awardedCount: number;
    deferredCount: number;
    rejectedCount: number;
  };
  items: Referral[];
};

type ApiResult<T> = { success: true; data: T };
type Completion = { id: string; status: 'AWARDED' | 'DEFERRED' };
type StatusFilter = 'ALL' | ReferralStatus;
type ReferralQuery = { page: number; search: string; status: StatusFilter };

const statusLabels: Record<ApplicationStatus | ReferralStatus, string> = {
  PENDING: 'Pending',
  APPROVED: 'Approved',
  AWARDED: 'Month granted',
  DEFERRED: 'Reward on hold',
  REJECTED: 'Rejected'
};

const statusClasses: Partial<Record<ApplicationStatus | ReferralStatus, string>> = {
  PENDING: 'admin-status-warn',
  APPROVED: 'admin-status-good',
  AWARDED: 'admin-status-good',
  DEFERRED: 'admin-status-warn',
  REJECTED: 'admin-status-bad'
};

const holdReasons: Record<string, string> = {
  INVITER_INACTIVE: 'The referring shop must be active before this reward can be granted.',
  INVITER_SUBSCRIPTION_SUSPENDED: 'The referring shop’s subscription access must be restored before this reward can be granted.',
  RECURRING_SUBSCRIPTION: 'The referring shop’s subscription renews automatically. Review its access before retrying the reward.'
};

function Status({ status }: { status: ApplicationStatus | ReferralStatus }) {
  return <span className={`admin-status ${statusClasses[status] ?? ''}`}>{statusLabels[status]}</span>;
}

function DateValue({ value }: { value: string | null }) {
  return value ? <time dateTime={value}>{adminDate(value)}</time> : <span>—</span>;
}

function paymentText(referral: Referral) {
  const method = referral.installationPaymentMethod;
  if (referral.installationPaymentVerifiedAt) {
    return method === 'CASH_ON_INSTALLATION' ? 'Cash collected' : 'Payment verified';
  }
  if (referral.installationPaymentStatus === 'UNVERIFIED') return 'Recorded payment needs verification';
  if (method === 'CASH_ON_INSTALLATION') return 'Cash collection not verified';
  if (method === 'CASHFREE' || method === 'CASHFREE_PG') return 'Cashfree confirmation pending';
  return 'Payment evidence pending';
}

function rewardProgressText(referral: Referral) {
  if (referral.status === 'REJECTED') return 'The invited application was rejected.';
  if (referral.status === 'DEFERRED') {
    return holdReasons[referral.deferredReason ?? ''] ?? 'The installation is confirmed. Review the referring shop’s access and retry the reward.';
  }
  if (referral.readyToComplete) return 'Approval and payment are verified. Confirm the shop’s installation to grant the free month.';
  return 'Waiting for an approved application and verified installation payment.';
}

function ReferralCard({ referral, busy, submitting, onComplete }: {
  referral: Referral;
  busy: boolean;
  submitting: boolean;
  onComplete: (id: string) => Promise<void>;
}) {
  const [confirmed, setConfirmed] = useState(false);
  const awaitingConfirmation = referral.status === 'PENDING' && referral.readyToComplete;
  const canRetry = referral.status === 'DEFERRED' && Boolean(referral.installationCompletedAt);

  return <li className={`admin-panel ${styles.referral}`}>
    <header className={styles.referralHeader}>
      <div className={styles.identity}>
        <span className={styles.label}>Invited shop</span>
        <h3>{referral.referredOrganizationId
          ? <Link className="admin-open" href={{ pathname: '/admin/organization', query: { id: referral.referredOrganizationId } }}>{referral.referredBusinessName}</Link>
          : referral.referredBusinessName}</h3>
        <p>{referral.referredOwnerName}</p>
        <p>{referral.referredOwnerEmail}{referral.referredOwnerPhone ? ` · ${referral.referredOwnerPhone}` : ''}</p>
      </div>
      <Status status={referral.status} />
    </header>

    <div className={styles.details}>
      <section>
        <h4>Referring shop</h4>
        <Link className="admin-open" href={{ pathname: '/admin/organization', query: { id: referral.referrerOrganizationId } }}>{referral.referrerBusinessName}</Link>
        {referral.referrerOwnerName && <p>{referral.referrerOwnerName}</p>}
        <p>Code <code>{referral.code}</code></p>
      </section>
      <section>
        <h4>Approval and installation</h4>
        <dl className={styles.facts}>
          <dt>Application</dt><dd><Status status={referral.applicationStatus} /></dd>
          <dt>Submitted</dt><dd><DateValue value={referral.submittedAt} /></dd>
          <dt>Installation payment</dt><dd>{paymentText(referral)}{referral.installationPaymentVerifiedAt && <><br /><DateValue value={referral.installationPaymentVerifiedAt} /></>}</dd>
          <dt>Installation confirmed</dt><dd><DateValue value={referral.installationCompletedAt} /></dd>
        </dl>
      </section>
      <section>
        <h4>Referring shop’s free month</h4>
        {referral.status === 'AWARDED' ? <dl className={styles.facts}>
          <dt>Granted</dt><dd><DateValue value={referral.awardedAt} /></dd>
          {referral.previousAccessEndsAt && <><dt>Previous access ends</dt><dd><DateValue value={referral.previousAccessEndsAt} /></dd></>}
          <dt>Free month starts</dt><dd><DateValue value={referral.rewardStartsAt} /></dd>
          <dt>New access ends</dt><dd><DateValue value={referral.rewardEndsAt} /></dd>
        </dl> : <p>{rewardProgressText(referral)}</p>}
      </section>
    </div>

    {awaitingConfirmation && <div className={styles.action}>
      <label className={styles.check}>
        <input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} disabled={busy} />
        <span>I confirm the invited shop’s installation is complete.</span>
      </label>
      <button className="btn btn-primary" type="button" disabled={busy || !confirmed} onClick={() => void onComplete(referral.id)}>
        {submitting ? 'Confirming…' : 'Confirm installation and grant month'}
      </button>
    </div>}
    {canRetry && <div className={styles.action}>
      <button className="btn btn-primary" type="button" disabled={busy} onClick={() => void onComplete(referral.id)}>
        {submitting ? 'Retrying…' : 'Retry reward'}
      </button>
    </div>}
  </li>;
}

export default function AdminOwnerReferralsPage() {
  const router = useRouter();
  const [data, setData] = useState<ReferralData | null>(null);
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState<ReferralQuery>({ page: 1, search: '', status: 'ALL' });
  const [loading, setLoading] = useState(true);
  const [workingId, setWorkingId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const showError = useCallback((reason: unknown, fallback: string) => {
    if (reason instanceof Error && reason.message === 'ADMIN_SESSION_EXPIRED') {
      setData(null);
      router.replace('/auth/login');
      return;
    }
    setError(reason instanceof Error ? reason.message : fallback);
  }, [router]);

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ page: String(query.page) });
    if (query.search) params.set('search', query.search);
    if (query.status !== 'ALL') params.set('status', query.status);

    void withRequestDeadline(signal => adminRequest<ApiResult<ReferralData>>(
      `/owner-referrals?${params}`, { signal, cache: 'no-store' }
    ), 70_000, controller.signal).then(result => {
      controller.signal.throwIfAborted();
      if (!result?.data?.summary || !Array.isArray(result.data.items) || !Number.isInteger(result.data.matchedCount)) {
        throw new Error('Could not load Owner Referrals. Try again.');
      }
      setData(result.data);
    }).catch(reason => {
      if (controller.signal.aborted) return;
      setData(null);
      showError(reason, 'Could not load Owner Referrals.');
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [query, showError]);

  function load(next: ReferralQuery) {
    setLoading(true);
    setError('');
    setQuery(next);
  }

  function submitSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!loading && workingId === null) load({ ...query, page: 1, search: search.trim() });
  }

  function loadPage(page: number) {
    load({ ...query, page });
  }

  async function complete(id: string) {
    if (workingId || loading) return;
    setWorkingId(id);
    setError('');
    setNotice('');
    try {
      const result = await withRequestDeadline(signal => adminRequest<ApiResult<Completion>>(`/owner-referrals/${encodeURIComponent(id)}/complete`, {
        method: 'POST',
        body: JSON.stringify({ installationComplete: true }),
        signal
      }));
      setNotice(result.data.status === 'AWARDED'
        ? 'One free month granted to the referring shop.'
        : 'Installation confirmed. The reward remains on hold.');
      loadPage(data?.page ?? 1);
    } catch (reason) {
      showError(reason, 'Could not confirm the installation. Refresh before retrying.');
    } finally {
      setWorkingId(null);
    }
  }

  const pageCount = data ? Math.max(1, Math.ceil(data.matchedCount / data.pageSize)) : 1;
  const busy = loading || workingId !== null;

  return <main className="admin-shell">
    <aside className="admin-nav">
      <div className="admin-brand"><b>Brandspire POS</b><span>Platform Control Center</span></div>
      <nav aria-label="Admin workspace">
        <Link href="/admin">Overview</Link>
        <Link href="/admin/organizations">Organizations</Link>
        <Link href="/admin#applications">Owner Applications</Link>
        <Link href="/admin/owner-referrals" className="active" aria-current="page">Owner Referrals</Link>
        <Link href="/admin/sales">Sales Partners</Link>
        <Link href="/admin/billing">Cashfree Billing</Link>
        <Link href="/admin/audit">Audit Trail</Link>
      </nav>
    </aside>
    <section className={`admin-content ${styles.content}`} aria-labelledby="owner-referrals-title" aria-busy={loading}>
      <header className="admin-page-head">
        <div><h1 id="owner-referrals-title">Owner Referrals</h1>
          <p>The referring shop earns one free month when the invited shop is approved, its installation charge is verified and installation is confirmed.</p></div>
        <button className="btn btn-secondary" type="button" onClick={() => loadPage(data?.page ?? query.page)} disabled={busy}>
          {loading ? 'Refreshing…' : 'Refresh'}
        </button>
      </header>
      {error && <p className="form-error admin-error" role="alert">{error}</p>}
      {notice && <p className={styles.notice} role="status">{notice}</p>}
      {!data && loading && <p className="admin-panel admin-empty" role="status">Loading Owner Referrals…</p>}
      {data && <section className="admin-metric-grid" aria-label="Referral totals">
          <article><span>Invited applications</span><strong>{data.summary.invitedCount}</strong></article>
          <article><span>Pending</span><strong>{data.summary.pendingCount}</strong></article>
          <article><span>Months granted</span><strong>{data.summary.awardedCount}</strong></article>
          <article><span>Rewards on hold</span><strong>{data.summary.deferredCount}</strong></article>
      </section>}
      <form className={`admin-toolbar ${styles.searchBar}`} role="search" aria-label="Owner referral records" onSubmit={submitSearch}>
          <input type="search" aria-label="Search all referrals" placeholder="Search shop, owner, contact or code" value={search} maxLength={120} onChange={event => setSearch(event.target.value)} />
          <button type="submit" className="btn btn-primary" disabled={busy}>Search</button>
          <select aria-label="Filter by reward status" value={query.status} disabled={busy} onChange={event => load({
            page: 1, search: search.trim(), status: event.target.value as StatusFilter
          })}>
            <option value="ALL">All statuses</option>
            <option value="PENDING">Pending</option>
            <option value="AWARDED">Month granted</option>
            <option value="DEFERRED">On hold</option>
            <option value="REJECTED">Rejected</option>
          </select>
      </form>
      {data && <>
        <p className={styles.matchCount} role="status">{loading ? 'Finding referrals…' : `${data.matchedCount} matching ${data.matchedCount === 1 ? 'referral' : 'referrals'}`}</p>
        {data.items.length ? <ul className={styles.list} aria-label="Owner referral records">
          {data.items.map(referral => <ReferralCard key={referral.id} referral={referral} busy={busy} submitting={workingId === referral.id} onComplete={complete} />)}
        </ul> : <p className="admin-panel admin-empty">
          {data.summary.invitedCount ? 'No referrals match your search and status.' : 'No owner referral applications yet.'}
        </p>}
        {pageCount > 1 && <nav className={styles.pagination} aria-label="Owner referral pages">
          <button className="btn btn-secondary" type="button" disabled={data.page <= 1 || busy}
            onClick={() => loadPage(data.page - 1)}>Previous</button>
          <span aria-live="polite">Page {data.page} of {pageCount}</span>
          <button className="btn btn-secondary" type="button" disabled={data.page >= pageCount || busy}
            onClick={() => loadPage(data.page + 1)}>Next</button>
        </nav>}
      </>}
    </section>
  </main>;
}
