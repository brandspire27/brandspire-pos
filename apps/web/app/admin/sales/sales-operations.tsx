'use client';

import Link from 'next/link';
import { useRef, useState, type FormEvent } from 'react';
import { adminDate } from '@/lib/admin-api';
import { parseCommission, salesMoney, type Business, type Installation, type Partner, type PartnerStatus } from './sales-model';
import { readSalesAdmin, salesAdmin, salesError } from './sales-client';
import styles from './sales.module.css';

export type Notice = { kind: 'ok' | 'error'; message: string };
export function SalesNotice({ notice }: { notice: Notice | null }) {
  if (!notice) return null;
  return <div className={notice.kind === 'ok' ? styles.notice : 'form-error'} role={notice.kind === 'error' ? 'alert' : 'status'}>{notice.message}</div>;
}

const statusLabels: Record<PartnerStatus, string> = {
  APPROVED: 'Approved', PENDING: 'Pending approval', REJECTED: 'Rejected', SUSPENDED: 'Suspended'
};
const installationLabels: Record<Business['eligibility'], string> = {
  ALREADY_ATTRIBUTED: 'Already credited',
  OWNER_REVIEW: 'Owner approval required',
  PAID: 'Payment verified',
  LEGACY_REVIEW: 'Older installation · verify proof',
  PAYMENT_PENDING: 'Payment verification pending'
};

export function SalesPartners({ partners, refresh, openPayout }: {
  partners: Partner[];
  refresh: () => Promise<void>;
  openPayout: (id: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<PartnerStatus | 'ALL'>('ALL');
  const [reviewId, setReviewId] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const needle = query.trim().toLowerCase();
  const filtered = partners.filter(partner => (filter === 'ALL' || partner.status === filter)
    && [partner.name, partner.email, partner.phone, partner.partnerCode].some(value => value?.toLowerCase().includes(needle)));
  const review = partners.find(partner => partner.id === reviewId);

  async function update(status: Exclude<PartnerStatus, 'PENDING'>) {
    if (!review || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setNotice(null);
    try {
      await salesAdmin(`/partners/${encodeURIComponent(review.id)}`, {
        method: 'PATCH', body: JSON.stringify({ status, ...(note.trim() ? { note: note.trim() } : {}) })
      });
      setReviewId('');
      setNotice({ kind: 'ok', message: `${review.name}: ${statusLabels[status]}.` });
      await refresh();
    } catch (reason) {
      setNotice({ kind: 'error', message: salesError(reason, 'The application could not be updated.') });
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  return <section className="admin-panel" aria-labelledby="sales-partners-heading">
    <div className="admin-panel-head"><h2 id="sales-partners-heading">Partner applications</h2></div>
    <div className={styles.filters}>
      <label className={styles.field}>Find a partner<input className="input" type="search" placeholder="Name, contact details, or partner code" value={query} onChange={e => setQuery(e.target.value)} /></label>
      <label className={styles.field}>Status<select className="select" value={filter} onChange={e => setFilter(e.target.value as PartnerStatus | 'ALL')}>
        <option value="ALL">All statuses</option>
        {Object.entries(statusLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></label>
    </div>
    <SalesNotice notice={notice} />
    {review && <section className={styles.reviewBox} aria-label={`Review ${review.name}`}>
      <div>
        <h3>Review {review.name}</h3>
        <p className="muted">{review.email} · {review.phone} · Applied {adminDate(review.createdAt)}</p>
        <p><strong>Referred by</strong>{' '}{review.referredByPartnerName
          ?? (review.referredByPartnerId ? 'Partner details unavailable' : 'Direct signup')}
          {review.referredByPartnerCode && <> · <code>{review.referredByPartnerCode}</code></>}
        </p>
      </div>
      <label className={styles.field}>Review note <textarea className="input" rows={2} maxLength={500} value={note} onChange={e => setNote(e.target.value)} placeholder="Optional, visible to the partner" disabled={busy} /></label>
      <div className={styles.actions}>
        {review.status !== 'APPROVED' && <button className="btn btn-primary" type="button" disabled={busy} onClick={() => void update('APPROVED')}>{busy ? 'Saving…' : review.status === 'SUSPENDED' ? 'Restore access' : 'Approve access'}</button>}
        {review.status === 'PENDING' && <button className="btn" type="button" disabled={busy} onClick={() => void update('REJECTED')}>Reject application</button>}
        {review.status === 'APPROVED' && <button className="btn" type="button" disabled={busy} onClick={() => void update('SUSPENDED')}>Suspend access</button>}
        <button className="btn" type="button" disabled={busy} onClick={() => setReviewId('')}>Close review</button>
      </div>
    </section>}
    {filtered.length === 0 ? <p className="admin-empty">{partners.length ? 'No partners match these filters.' : 'No sales partner applications yet.'}</p> : <div className="admin-table-wrap">
      <table className={`admin-table ${styles.table}`}>
        <thead><tr><th>Partner</th><th>Status</th><th>Required training</th><th>Installations</th><th>Earned</th><th>Paid</th><th>Balance</th><th>Actions</th></tr></thead>
        <tbody>{filtered.map(partner => <tr key={partner.id}>
          <td><strong>{partner.name}</strong><small>{partner.email}</small><small>{partner.phone}</small>{partner.partnerCode && <small>{partner.partnerCode}</small>}</td>
          <td><span className={`admin-status ${styles.status}`} data-status={partner.status}>{statusLabels[partner.status] ?? partner.status}</span></td>
          <td>{partner.trainingComplete ? 'Up to date' : 'Pending'}</td>
          <td>{partner.installations}</td><td>{salesMoney(partner.earnedPaise)}{partner.referralEarnedPaise > 0 && <small>{salesMoney(partner.referralEarnedPaise)} from referrals</small>}</td><td>{salesMoney(partner.paidPaise)}</td><td>{salesMoney(partner.balancePaise)}</td>
          <td><div className={styles.actions}>
            <button className="btn" type="button" disabled={busy} onClick={() => { setReviewId(partner.id); setNote(partner.note ?? ''); setNotice(null); }}>Review</button>
            {(partner.status === 'APPROVED' || partner.balancePaise > 0 || partner.paidPaise > 0) && <button className="btn" type="button" disabled={busy} onClick={() => openPayout(partner.id)}>Payouts</button>}
          </div></td>
        </tr>)}</tbody>
      </table>
    </div>}
  </section>;
}

export function SalesInstallations({ partners, installations, refresh }: {
  partners: Partner[];
  installations: Installation[];
  refresh: () => Promise<void>;
}) {
  const [organizationSearch, setOrganizationSearch] = useState('');
  const [matches, setMatches] = useState<Business[] | null>(null);
  const [organizationId, setOrganizationId] = useState('');
  const [partnerId, setPartnerId] = useState('');
  const [correctInstaller, setCorrectInstaller] = useState(false);
  const [installerOverrideReason, setInstallerOverrideReason] = useState('');
  const [amount, setAmount] = useState('');
  const [reference, setReference] = useState('');
  const [historySearch, setHistorySearch] = useState('');
  const [searching, setSearching] = useState(false);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const match = matches?.find(row => row.id === organizationId);
  const activePartners = partners.filter(partner => partner.status === 'APPROVED' && partner.trainingComplete);
  const attributedPartnerId = match?.installerPartnerId && !correctInstaller ? match.installerPartnerId : partnerId;
  const selectedPartner = activePartners.find(partner => partner.id === attributedPartnerId);
  const needsOverrideReason = !!match?.installerPartnerId && !!selectedPartner && match.installerPartnerId !== selectedPartner.id;
  const overrideReasonMissing = needsOverrideReason && installerOverrideReason.trim().length < 10;
  const needle = historySearch.trim().toLowerCase();
  const filtered = installations.filter(row => [row.businessName,row.ownerName,row.ownerEmail,row.ownerPhone,row.partnerName].some(value => value?.toLowerCase().includes(needle)));
  const commissionPaise = parseCommission(amount);

  async function findBusinesses(event: FormEvent) {
    event.preventDefault();
    if (searching || busy) return;
    setSearching(true);
    setOrganizationId('');
    setPartnerId('');
    setCorrectInstaller(false);
    setInstallerOverrideReason('');
    setMatches(null);
    setNotice(null);
    try {
      setMatches(await readSalesAdmin<Business[]>(`/organizations?search=${encodeURIComponent(organizationSearch.trim())}`));
    } catch (reason) {
      setNotice({ kind: 'error', message: salesError(reason, 'Business search failed.') });
    } finally { setSearching(false); }
  }

  async function attribute(event: FormEvent) {
    event.preventDefault();
    if (busyRef.current || !match?.eligible || !selectedPartner || commissionPaise === null || overrideReasonMissing) return;
    busyRef.current = true;
    setBusy(true);
    setNotice(null);
    try {
      await salesAdmin('/installations', {
        method: 'POST', body: JSON.stringify({
          partnerId: selectedPartner.id, organizationId, commissionPaise, reference: reference.trim(),
          installerOverrideReason: needsOverrideReason ? installerOverrideReason.trim() : undefined
        })
      });
      setMatches(current => current?.map(row => row.id === organizationId ? { ...row, alreadyAttributed: true, eligible: false, eligibility: 'ALREADY_ATTRIBUTED', partnerName: selectedPartner.name } : row) ?? null);
      setOrganizationId('');
      setAmount('');
      setReference('');
      setCorrectInstaller(false);
      setInstallerOverrideReason('');
      setNotice({ kind: 'ok', message: `Recorded ${match.businessName} with ${salesMoney(commissionPaise)} commission.` });
      await refresh();
    } catch (reason) { setNotice({ kind: 'error', message: salesError(reason, 'The installation could not be recorded.') }); }
    finally { busyRef.current = false; setBusy(false); }
  }

  return <>
    <section className="admin-panel" aria-labelledby="attribute-heading">
      <div className="admin-panel-head"><h2 id="attribute-heading">Attribute a verified installation</h2></div>
      <p className="muted">Verify the installation and credit the Sales Partner. The installer code from Owner signup selects the partner automatically.</p>
      <form className={styles.searchForm} onSubmit={findBusinesses}>
        <label className={styles.field}>Find an installed business<input className="input" type="search" maxLength={100} value={organizationSearch} onChange={e => setOrganizationSearch(e.target.value)} placeholder="Business or owner name, email, or phone" /></label>
        <button type="submit" className="btn" disabled={searching || busy}>{searching ? 'Searching…' : 'Search'}</button>
      </form>
      <SalesNotice notice={notice} />
      {matches && (matches.length ? <div className={styles.results}>
        {matches.map(row => <article className={styles.business} key={row.id} data-selected={row.id === organizationId}>
          <div>
            <strong>{row.businessName}</strong>
            <small>{[row.ownerName, row.ownerEmail, row.ownerPhone, row.state].filter(Boolean).join(' · ')}</small>
            <small>{installationLabels[row.eligibility]}{row.partnerName ? ` · ${row.partnerName}` : ''}</small>
            {row.installerCode && <small>Installer {row.installerPartnerName || row.installerCode}{row.installerPartnerName ? ` · ${row.installerCode}` : ''}</small>}
          </div>
          {row.eligible && <button className="btn" type="button" disabled={busy} aria-pressed={organizationId === row.id} onClick={() => {
            setOrganizationId(row.id); setPartnerId(''); setCorrectInstaller(false); setInstallerOverrideReason('');
          }}>{row.id === organizationId ? 'Selected' : 'Select'}</button>}
        </article>)}
      </div> : <p className="admin-empty">No businesses match your search.</p>)}
      {match?.eligible && <form className={styles.reviewBox} onSubmit={attribute}>
        <h3>{match.businessName}</h3>
        {match.eligibility === 'LEGACY_REVIEW' && <p className="muted">Confirm the installation against your records and enter its proof reference.</p>}
        <div className={styles.formGrid}>
          {match.installerPartnerId && <div className={styles.field}>
            <strong>Sales Partner from signup</strong>
            <span>{match.installerPartnerName || match.installerCode}</span>
            {!selectedPartner && !correctInstaller && <small>This partner must have active approval and complete required training before you can credit this installation.</small>}
            <div><button type="button" className="btn" disabled={busy} onClick={() => {
              setCorrectInstaller(working => !working); setPartnerId(''); setInstallerOverrideReason('');
            }}>{correctInstaller ? 'Use partner from signup' : 'Correct installer attribution'}</button></div>
          </div>}
          {(!match.installerPartnerId || correctInstaller) && <label className={styles.field}>Sales partner<select className="select" required value={partnerId} onChange={e => setPartnerId(e.target.value)} disabled={busy}>
            <option value="">{activePartners.length ? 'Choose a trained partner' : 'No trained and approved partners yet'}</option>
            {activePartners.map(partner => <option value={partner.id} key={partner.id}>{partner.name} · {partner.email}</option>)}
          </select></label>}
          {needsOverrideReason && <label className={styles.field}>Reason for changing Sales Partner
            <textarea className="input" required minLength={10} maxLength={240} rows={2} value={installerOverrideReason} onChange={e => setInstallerOverrideReason(e.target.value)} disabled={busy} />
            <small>Enter at least 10 characters for the audit record.</small>
          </label>}
          <label className={styles.field}>Commission (₹)<input className="input" inputMode="decimal" required maxLength={10} value={amount} onChange={e => setAmount(e.target.value)} placeholder="0.00" disabled={busy} />
            {amount && commissionPaise === null && <small>Enter a positive amount up to ₹10,00,000 with up to two decimal places.</small>}
          </label>
          <label className={styles.field}>Installation reference<input className="input" required minLength={3} maxLength={240} value={reference} onChange={e => setReference(e.target.value)} placeholder="Installation job or proof reference" disabled={busy} /></label>
        </div>
        <div className={styles.actions}><button className="btn btn-primary" type="submit" disabled={busy || commissionPaise === null || !selectedPartner || overrideReasonMissing}>{busy ? 'Recording…' : 'Record installation'}</button></div>
      </form>}
    </section>
    <section className="admin-panel" aria-labelledby="sales-installations-heading">
      <div className="admin-panel-head"><h2 id="sales-installations-heading">Installation ledger</h2></div>
      <label className={styles.field}>Find an installation<input className="input" type="search" placeholder="Business, owner, or sales partner" value={historySearch} onChange={e => setHistorySearch(e.target.value)} /></label>
      {!filtered.length ? <p className="admin-empty">No installations to show.</p> : <div className="admin-table-wrap">
        <table className={`admin-table ${styles.table}`}>
          <thead><tr><th>Business and owner</th><th>Sales partner</th><th>Installed</th><th>Commission</th><th>Payout</th></tr></thead>
          <tbody>{filtered.map(row => <tr key={row.id}>
            <td><Link className="admin-open" href={`/admin/organization?id=${encodeURIComponent(row.organizationId)}`}>{row.businessName}</Link><small>{[row.ownerName, row.ownerEmail, row.ownerPhone].filter(Boolean).join(' · ')}</small></td>
            <td>{row.partnerName}</td><td>{adminDate(row.installedAt)}<small>{row.reference}</small></td><td>{salesMoney(row.commissionPaise)}</td>
            <td><span className={`admin-status ${styles.status}`} data-status={row.paidAt ? 'APPROVED' : 'PENDING'}>{row.paidAt ? 'Paid' : 'Unpaid'}</span>{row.paidAt && <small>{adminDate(row.paidAt)}</small>}</td>
          </tr>)}</tbody>
        </table>
      </div>}
    </section>
  </>;
}
