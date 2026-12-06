'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { salesInstallerLink, salesInviteLink } from '@/lib/sales-partner-code';
import { rupees, salesDate, type SalesDashboard } from './sales-api';
import styles from './portal.module.css';

function ShareSignupLink({ label, link, message }: { label: string; link: string; message: string }) {
  const [copyStatus, setCopyStatus] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const id = useId();

  async function copyInviteLink() {
    try {
      await navigator.clipboard.writeText(link);
      setCopyStatus('Invite link copied.');
    } catch {
      input.current?.focus();
      input.current?.select();
      setCopyStatus('Copy the selected link to share it.');
    }
  }

  async function shareInvite() {
    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({ title: label, text: message, url: link });
        return;
      } catch (error) {
        if (error instanceof Error && error.name === 'AbortError') return;
      }
    }
    await copyInviteLink();
  }

  return <div className={styles.form}>
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input className="input" id={id} ref={input} value={link} readOnly />
    </div>
    <div className={styles.actions}>
      <button type="button" className="btn btn-primary" onClick={() => void shareInvite()}>Share link</button>
      <button type="button" className="btn" onClick={() => void copyInviteLink()}>Copy link</button>
      <a className="btn" href={`https://wa.me/?text=${encodeURIComponent(`${message} ${link}`)}`} target="_blank" rel="noreferrer">WhatsApp</a>
    </div>
    {copyStatus && <p className={styles.muted} role="status">{copyStatus}</p>}
  </div>;
}

export default function PartnerReferrals({ data }: { data: SalesDashboard }) {
  const [copyStatus, setCopyStatus] = useState('');
  const [origin, setOrigin] = useState('');
  const { summary, partner, referralRewards } = data;
  const earned = summary.referralEarnedPaise ?? 0;
  const paid = summary.referralPaidPaise ?? 0;
  useEffect(() => setOrigin(window.location.origin), []);

  async function copyCode() {
    if (!partner.partnerCode) return;
    try {
      await navigator.clipboard.writeText(partner.partnerCode);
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
    {origin && partner.partnerCode && <>
      <ShareSignupLink label="Shop Owner signup link" link={salesInstallerLink(origin, partner.partnerCode)} message="Register your shop with Brandspire POS." />
      <ShareSignupLink label="Sales Partner invite link" link={salesInviteLink(origin, partner.partnerCode)} message="Join Brandspire POS as a Sales Partner." />
    </>}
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
