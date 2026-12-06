'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import OwnerShell from '@/components/pos/OwnerShell';
import SubscriptionBanner from '@/components/pos/SubscriptionBanner';
import WorkspaceLoader from '@/components/pos/WorkspaceLoader';
import OfflineBillingSetup from '@/components/pos/OfflineBillingSetup';
import { formatINR, getCurrentOrganization, isSubscriptionUsable, type CurrentOrganization } from '@/lib/pos';
import { localizedStatus, posText } from '@/lib/pos-i18n';
import { getOwnerDashboard } from '@/lib/pos-api';
import { uiText } from '@/lib/pos-language';
import { withRequestDeadline } from '@/lib/request-deadline';
import styles from './dashboard.module.css';

type DashboardData = {
  todaySales: number;
  todayBills: number;
  lowStock: number;
  outstanding: number;
  recentInvoices: Array<{ id: string; invoice_number: string; grand_total: number; payment_status: string; created_at: string }>;
};

export default function OwnerDashboard() {
  const router = useRouter();
  const [org, setOrg] = useState<CurrentOrganization | null>(null);
  const [workspaceFailed, setWorkspaceFailed] = useState(false);
  const [workspaceAttempt, setWorkspaceAttempt] = useState(0);
  const [data, setData] = useState<DashboardData | null>(null);
  const [dashboardFailed, setDashboardFailed] = useState(false);
  const [dashboardAttempt, setDashboardAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    void getCurrentOrganization().then(current => {
      if (!active) return;
      if (!current) { router.replace('/auth/login'); return; }
      if (current.role !== 'OWNER') { router.replace('/staff'); return; }
      setOrg(current);
    }).catch(() => { if (active) setWorkspaceFailed(true); });
    return () => { active = false; };
  }, [router, workspaceAttempt]);

  useEffect(() => {
    if (!org) return;
    let active = true;
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    void withRequestDeadline(signal => getOwnerDashboard(start.toISOString(), signal), 20_000).then(response => {
      if (active) setData(response.data);
    }).catch(() => {
      if (active) setDashboardFailed(true);
    });
    return () => { active = false; };
  }, [org, dashboardAttempt]);

  if (!org) return <WorkspaceLoader failed={workspaceFailed} onRetry={() => {
    setWorkspaceFailed(false);
    setWorkspaceAttempt(value => value + 1);
  }}/>;

  const usable = isSubscriptionUsable(org.subscriptionStatus, org.endsAt);
  const t = posText(org.preferredLanguage);
  const text = (en: string, hi: string, hinglish: string) => uiText(org.preferredLanguage, en, hi, hinglish);
  const loading = !data && !dashboardFailed;
  const unavailable = text('Unavailable', 'उपलब्ध नहीं', 'Available nahi');

  return (
    <OwnerShell businessName={org.organizationName} language={org.preferredLanguage}>
      <div className="content-head pos-page-head">
        <div><span className="page-kicker">{t.dashboard}</span><h1>{t.dashboardGreeting}</h1><p>{t.dashboardSub.replace('your business', org.organizationName)}</p></div>
        {usable && <Link className="btn btn-primary pos-primary-action" href="/owner/billing">+ {t.createBill}</Link>}
      </div>

      <SubscriptionBanner status={org.subscriptionStatus} endsAt={org.endsAt} adminMessage={org.adminMessage} language={org.preferredLanguage} />
      {dashboardFailed && <div className="form-error" role="alert">
        <p>{text('Sales summary could not load. You can still use the workspace.', 'बिक्री का सारांश लोड नहीं हुआ। आप वर्कस्पेस उपयोग कर सकते हैं।', 'Sales summary load nahi hui. Workspace abhi bhi use kar sakte hain.')}</p>
        <button className="btn" type="button" onClick={() => { setDashboardFailed(false); setDashboardAttempt(value => value + 1); }}>{text('Retry sales summary', 'बिक्री का सारांश फिर लोड करें', 'Sales summary dobara load karein')}</button>
      </div>}

      <Link className={styles.referralBanner} href="/owner/referrals#share-referral" prefetch={false}>
        <span className={styles.referralGift} aria-hidden="true">🎁</span>
        <span className={styles.referralText}>
          <strong>{text('Get 1 month of your subscription free', 'सब्सक्रिप्शन का 1 महीना मुफ़्त पाएँ', 'Subscription ka 1 mahina free paayein')}</strong>
          <span>{text(
            'Invite a shop owner. Earn your free month once their installation and payment are verified.',
            'किसी दुकान के मालिक को बुलाएँ। उनका इंस्टॉलेशन और भुगतान सत्यापित होने पर आपको मुफ़्त महीना मिलेगा।',
            'Ek dukaan ke owner ko invite karein. Unka installation aur payment verify hone par aapko free mahina milega.'
          )}</span>
        </span>
        <span className={styles.referralAction}>{text('Share referral link', 'रेफ़रल लिंक शेयर करें', 'Referral link share karein')} <span aria-hidden="true">→</span></span>
      </Link>

      <div className="metric-grid">
        <article className="metric-card"><span>{t.todaySales}</span>{loading?<i className="skeleton-value"/>:<strong>{data ? formatINR(data.todaySales) : unavailable}</strong>}<small>{t.salesHint}</small></article>
        <article className="metric-card"><span>{t.todayBills}</span>{loading?<i className="skeleton-value short"/>:<strong>{data?.todayBills ?? unavailable}</strong>}<small>{t.billsHint}</small></article>
        <article className="metric-card"><span>{t.outstanding}</span>{loading?<i className="skeleton-value"/>:<strong>{data ? formatINR(data.outstanding) : unavailable}</strong>}<small>{t.duesHint}</small></article>
        <article className="metric-card"><span>{t.lowStock}</span>{loading?<i className="skeleton-value short"/>:<strong>{data?.lowStock ?? unavailable}</strong>}<small>{t.stockHint}</small></article>
      </div>

      <div className="owner-grid-2">
        <section className="card pos-panel">
          <div className="panel-head"><div><span className="page-kicker">{t.quickActions}</span><h2>{t.runCounter}</h2></div></div>
          <div className="quick-actions-grid">
            <Link className="quick-action quick-action-primary" href="/owner/billing"><b>01</b><span><strong>{t.createBill}</strong><small>{t.searchTakeFinish}</small></span></Link>
            <Link className="quick-action" href="/owner/customers"><b>02</b><span><strong>{t.addCustomer}</strong><small>{t.saveCustomerDues}</small></span></Link>
            <Link className="quick-action" href="/owner/products"><b>03</b><span><strong>{t.addProduct}</strong><small>{t.addStockGstPrice}</small></span></Link>
          </div>
        </section>

        <section className="card pos-panel">
          <div className="panel-head"><div><span className="page-kicker">{t.recentBills}</span><h2>{t.latestActivity}</h2></div><Link href="/owner/invoices">{t.viewAll}</Link></div>
          <div className="compact-list">
            {loading?<div className="skeleton-list"><i/><i/><i/></div>:!data ? <div className="empty-state">{unavailable}</div> : data.recentInvoices.length === 0 ? <div className="empty-state">{t.noBillsDashboard}</div> : data.recentInvoices.map((invoice) => (
              <div className="compact-row" key={invoice.id}>
                <div><strong>{invoice.invoice_number}</strong><small>{new Date(invoice.created_at).toLocaleString('en-IN')}</small></div>
                <div className="compact-row-right"><strong>{formatINR(invoice.grand_total)}</strong><small>{localizedStatus(org.preferredLanguage,invoice.payment_status)}</small></div>
              </div>
            ))}
          </div>
        </section>
      </div>
      {usable && <OfflineBillingSetup organization={org} portal="owner" />}
    </OwnerShell>
  );
}
