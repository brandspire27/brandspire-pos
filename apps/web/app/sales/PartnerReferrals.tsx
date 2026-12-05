'use client';

import { useState } from 'react';
import { rupees, salesDate, type SalesDashboard } from './sales-api';
import styles from './portal.module.css';

export default function PartnerReferrals({ data }: { data: SalesDashboard }) {
  const [copyStatus, setCopyStatus] = useState('');
  const { summary, partner, referralRewards } = data;
  const earned = summary.referralEarnedPaise ?? 0;
  const paid = summary.referralPaidPaise ?? 0;

  async function copyCode() {
    if (!partner.partnerCode) return;
    try {
      await window.navigator.clipboard.writeText(partner.partnerCode);
      setCopyStatus('Partner code copied.');
    } catch {
      setCopyStatus('Select and copy the code shown above.');
    }
  }

  return <section className={styles.section} aria-labelledby="referrals-title">
    <div className={styles.sectionHead}>
      <h2 id="referrals-title">Partner code and referrals</h2>
      <p>Earn ₹100 when a new Sales Partner who used your code completes their first verified installation.</p>
    </div>
    {partner.partnerCode && <div className={styles.destination}>
      <div><strong>Your partner code</strong><p className={styles.partnerCode}>{partner.partnerCode}</p>
        <p>Owners use it as their installer code. New partners use it as their referral code.</p>
      </div>
      <div className={styles.actions}><button type="button" className="btn btn-primary" onClick={() => void copyCode()}>Copy code</button></div>
    </div>}
    {copyStatus && <p className={styles.muted} role="status">{copyStatus}</p>}
    <dl className={styles.metrics}>
      <div><dt>Referral rewards earned</dt><dd>{rupees(earned)}</dd></div>
      <div><dt>Referral rewards paid</dt><dd>{rupees(paid)}</dd></div>
      <div><dt>Referral rewards pending</dt><dd>{rupees(earned - paid)}</dd></div>
    </dl>
    {!referralRewards?.length ? <p className={styles.empty}>Your referral rewards will appear after the new partner’s first verified installation.</p> :
      <ul className={styles.plainList}>{referralRewards.map(reward => <li className={styles.listRow} key={reward.id}>
        <div><strong>{reward.referredPartnerName}</strong><p>First verified installation · {salesDate(reward.createdAt)}</p></div>
        <div className={styles.actions}><strong>{rupees(reward.amountPaise)}</strong>
          <span className={reward.paidAt ? styles.goodStatus : styles.status}>{reward.paidAt ? 'Paid' : 'Awaiting payout'}</span>
        </div>
      </li>)}</ul>}
  </section>;
}
