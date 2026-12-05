'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import WorkspaceLoader from '@/components/pos/WorkspaceLoader';
import { readSalesAdmin, salesError } from './sales-client';
import { salesMoney, type Installation, type Partner } from './sales-model';
import { SalesInstallations, SalesNotice, SalesPartners } from './sales-operations';
import SalesPayoutPanel from './sales-payout-panel';
import SalesSharing from './sales-sharing';
import SalesTrainingPanel from './sales-training-panel';
import styles from './sales.module.css';

const sections = [
  ['partners', 'Partners'], ['installations', 'Installations'], ['training', 'Training'],
  ['payouts', 'Payouts'], ['sharing', 'Messages & exports']
] as const;
type Section = typeof sections[number][0];
type SalesLedger = { partners: Partner[]; installations: Installation[] };

export default function AdminSalesPage() {
  const router = useRouter();
  const [ledger, setLedger] = useState<SalesLedger | null>(null);
  const [section, setSection] = useState<Section>('partners');
  const [payoutId, setPayoutId] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const loadId = useRef(0);
  const payoutHeading = useRef<HTMLDivElement>(null);
  const load = useCallback(async () => {
    const requestId = ++loadId.current;
    setLoading(true);
    setError('');
    try {
      const [partners, installations] = await Promise.all([
        readSalesAdmin<Partner[]>('/partners'),
        readSalesAdmin<Installation[]>('/installations')
      ]);
      if (requestId === loadId.current) setLedger({ partners, installations });
    } catch (reason) {
      if (requestId !== loadId.current) return;
      if (reason instanceof Error && reason.message === 'ADMIN_SESSION_EXPIRED') {
        setLedger(null);
        router.replace('/auth/login');
      }
      setError(salesError(reason, 'Could not load the Sales workspace.'));
    } finally {
      if (requestId === loadId.current) setLoading(false);
    }
  }, [router]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => { if (section === 'payouts') payoutHeading.current?.focus(); }, [section]);

  const ledgerReady = ledger !== null;
  useEffect(() => {
    function openPartnerApplications() { setSection('partners'); }
    function followReviewLink() {
      if (window.location.hash === '#sales-partners-heading') openPartnerApplications();
    }
    function refreshPartnerApplications() {
      openPartnerApplications();
      void load();
    }
    followReviewLink();
    window.addEventListener('hashchange', followReviewLink);
    window.addEventListener('bsp-review-sales-access', refreshPartnerApplications);
    return () => {
      window.removeEventListener('hashchange', followReviewLink);
      window.removeEventListener('bsp-review-sales-access', refreshPartnerApplications);
    };
  }, [load]);
  useEffect(() => {
    if (ledgerReady && section === 'partners' && window.location.hash === '#sales-partners-heading') {
      document.getElementById('sales-partners-heading')?.scrollIntoView();
    }
  }, [ledgerReady, section]);

  if (!ledger && loading) return <WorkspaceLoader />;

  const partners = ledger?.partners ?? [];
  const installations = ledger?.installations ?? [];
  const payoutPartners = partners.filter(partner => partner.status === 'APPROVED' || partner.balancePaise > 0 || partner.paidPaise > 0);
  const payoutPartner = payoutPartners.find(partner => partner.id === payoutId);
  const pending = partners.filter(partner => partner.status === 'PENDING').length;
  const balance = partners.reduce((total, partner) => total + partner.balancePaise, 0);
  const paid = partners.reduce((total, partner) => total + partner.paidPaise, 0);

  function markPaid(installationIds: string[], paidAt: string, partnerId: string, referralPaise: number) {
    const ids = new Set(installationIds);
    setLedger(current => {
      if (!current) return current;
      let installationPaise = 0;
      const installations = current.installations.map(row => {
        if (row.partnerId !== partnerId || !ids.has(row.id) || row.paidAt) return row;
        installationPaise += row.commissionPaise;
        return { ...row, paidAt };
      });
      const partners = current.partners.map(partner => {
        if (partner.id !== partnerId) return partner;
        const unpaidReferralPaise = Math.max(0, partner.referralEarnedPaise - partner.referralPaidPaise);
        const appliedReferralPaise = Math.min(referralPaise, unpaidReferralPaise);
        const amount = installationPaise + appliedReferralPaise;
        return {
          ...partner,
          paidPaise: partner.paidPaise + amount,
          balancePaise: partner.balancePaise - amount,
          referralPaidPaise: partner.referralPaidPaise + appliedReferralPaise
        };
      });
      return { partners, installations };
    });
  }

  return <main className="admin-shell">
    <aside className="admin-nav">
      <div className="admin-brand"><b>Brandspire POS</b><span>Platform Control Center</span></div>
      <nav aria-label="Admin workspace">
        <Link href="/admin">Overview</Link>
        <Link href="/admin/organizations">Organizations</Link>
        <Link href="/admin/owner-referrals">Owner Referrals</Link>
        <Link href="/admin/sales" className="active" aria-current="page">Sales Partners</Link>
        <Link href="/admin/billing">Cashfree Billing</Link>
        <Link href="/admin/audit">Audit Trail</Link>
      </nav>
    </aside>
    <div className="admin-content">
      <header className="admin-page-head">
        <div><h1>Sales Partners</h1><p>Review applications, verify installations and manage training and commission payouts.</p></div>
        <div className={styles.actions}>
          <Link className="btn" href="/sales">Open partner portal</Link>
          <button type="button" className="btn" disabled={loading} onClick={() => void load()}>{loading ? 'Refreshing…' : 'Refresh'}</button>
        </div>
      </header>
      {error && <SalesNotice notice={{ kind: 'error', message: error }} />}
      {ledger && <>
        <section className="admin-metric-grid" aria-label="Sales overview">
          <article><span>Applications to review</span><strong>{pending}</strong></article>
          <article><span>Credited installations</span><strong>{installations.length}</strong></article>
          <article><span>Awaiting payout</span><strong>{salesMoney(balance)}</strong></article>
          <article><span>Total paid</span><strong>{salesMoney(paid)}</strong></article>
        </section>
        <nav className={styles.sectionNav} aria-label="Sales controls">
          {sections.map(([key, label]) => <button key={key} type="button" className="btn" aria-pressed={section === key} onClick={() => setSection(key)}>{label}</button>)}
        </nav>
        {section === 'partners' && <SalesPartners partners={partners} refresh={load} openPayout={id => { setPayoutId(id); setSection('payouts'); }} />}
        {section === 'installations' && <SalesInstallations partners={partners} installations={installations} refresh={load} />}
        {section === 'training' && <SalesTrainingPanel refresh={load} />}
        {section === 'payouts' && <>
          <div className="admin-panel" ref={payoutHeading} tabIndex={-1}>
            <label className={styles.field}>Sales partner<select className="select" value={payoutId} onChange={event => setPayoutId(event.target.value)}>
              <option value="">{payoutPartners.length ? 'Choose a partner' : 'No partners with payout access yet'}</option>
              {payoutPartners.map(partner => <option key={partner.id} value={partner.id}>{partner.name} · {salesMoney(partner.balancePaise)} pending</option>)}
            </select></label>
          </div>
          {payoutPartner && <SalesPayoutPanel key={payoutPartner.id} partner={payoutPartner} installations={installations} onRecorded={markPaid} refresh={load} />}
        </>}
        {section === 'sharing' && <SalesSharing partners={partners} installations={installations} />}
      </>}
    </div>
  </main>;
}
