'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import OwnerShell from '@/components/pos/OwnerShell';
import WorkspaceLoader from '@/components/pos/WorkspaceLoader';
import { ApiRequestError, authenticatedApiRequest } from '@/lib/firebase';
import { ownerReferralSignupPath } from '@/lib/owner-referral-code';
import { formatDateTime, getCurrentOrganization, type CurrentOrganization } from '@/lib/pos';
import { uiText } from '@/lib/pos-language';
import { withRequestDeadline } from '@/lib/request-deadline';
import styles from './referrals.module.css';

type ReferralStatus = 'PENDING' | 'AWARDED' | 'DEFERRED' | 'REJECTED';
type Referrals = {
  code: string | null;
  shareable: boolean;
  summary: { invitedCount: number; pendingCount: number; awardedCount: number; deferredCount: number; rejectedCount: number };
  items: {
    id: string;
    status: ReferralStatus;
    submittedAt: string;
    awardedAt: string | null;
    rewardStartsAt: string | null;
    rewardEndsAt: string | null;
  }[];
};

export default function OwnerReferralsPage() {
  const router = useRouter();
  const [org, setOrg] = useState<CurrentOrganization | null>(null);
  const [referrals, setReferrals] = useState<Referrals | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [copyStatus, setCopyStatus] = useState('');
  const [reload, setReload] = useState(0);
  const u = (en: string, hi: string, hinglish: string) => uiText(org?.preferredLanguage ?? 'en', en, hi, hinglish);

  useEffect(() => {
    let active = true;
    async function load() {
      setLoading(true);
      setError('');
      setReferrals(null);
      setCopyStatus('');
      try {
        const current = await getCurrentOrganization();
        if (!active) return;
        if (!current) { router.replace('/auth/login'); return; }
        if (current.role !== 'OWNER') { router.replace('/staff'); return; }
        setOrg(current);
        const response = await withRequestDeadline(signal =>
          authenticatedApiRequest<{ success: true; data: Referrals }>('/owner/referrals', { signal, cache: 'no-store' })
        );
        if (response?.success !== true || !response.data) throw new ApiRequestError(503);
        if (active) setReferrals(response.data);
      } catch (err) {
        if (!active) return;
        if (err instanceof ApiRequestError && err.status === 401) {
          router.replace('/auth/login');
          return;
        }
        setError(err instanceof Error ? err.message : 'Could not load referrals.');
      } finally {
        if (active) setLoading(false);
      }
    }
    void load();
    return () => { active = false; };
  }, [router, reload]);

  const retry = () => setReload(value => value + 1);
  const retryLabel = u('Try again', 'दोबारा कोशिश करें', 'Dobara try karo');
  if (!org) {
    return error
      ? <main className="auth-wrap"><section className="card auth-card narrow"><p className="form-error" role="alert">{error}</p>
          <button type="button" className="btn" onClick={retry}>{retryLabel}</button>
        </section></main>
      : <WorkspaceLoader />;
  }

  const code = referrals?.shareable ? referrals.code : null;
  const signupUrl = code ? new URL(ownerReferralSignupPath(code), window.location.origin).href : '';
  const statusText: Record<ReferralStatus, string> = {
    PENDING: u('Awaiting verification', 'जाँच बाकी है', 'Verification baaki hai'),
    AWARDED: u('Free month added', 'एक मुफ़्त महीना जुड़ा', 'Free mahina jud gaya'),
    DEFERRED: u('Bonus earned · awaiting activation', 'बोनस मिला · चालू होना बाकी है', 'Bonus mila · activate hona baaki hai'),
    REJECTED: u('Application declined', 'आवेदन अस्वीकार', 'Application decline hui')
  };

  async function copy(value: string, kind: 'link' | 'code') {
    try {
      await navigator.clipboard.writeText(value);
      setCopyStatus(kind === 'link'
        ? u('Signup link copied.', 'साइनअप लिंक कॉपी हो गया।', 'Signup link copy ho gaya.')
        : u('Referral code copied.', 'रेफ़रल कोड कॉपी हो गया।', 'Referral code copy ho gaya.'));
    } catch {
      setCopyStatus(u('Select and copy the text above.', 'ऊपर दिया टेक्स्ट चुनकर कॉपी करें।', 'Upar ka text select karke copy karo.'));
    }
  }

  return <OwnerShell businessName={org.organizationName} language={org.preferredLanguage}>
    <div className="content-head pos-page-head">
      <div><h1>{u('Referrals', 'रेफ़रल', 'Referrals')}</h1><p>{u(
        'Earn one free month for each new shop you refer after Brandspire verifies its completed installation and payment.',
        'आपके रेफ़रल से जुड़ी हर नई दुकान का इंस्टॉलेशन और भुगतान सत्यापित होने पर आपको एक महीना मुफ़्त मिलेगा।',
        'Aapke referral se judi har nayi dukaan ka installation aur payment verify hone par aapko ek mahina free milega.'
      )}</p></div>
      <button type="button" className="btn btn-secondary" disabled={loading} onClick={retry}>
        {u('Refresh', 'रीफ़्रेश करें', 'Refresh karo')}
      </button>
    </div>
    {error && <div className="form-error" role="alert"><p>{error}</p><button type="button" className="btn" onClick={retry}>{retryLabel}</button></div>}
    {loading && !referrals && <p role="status">{u('Loading referrals…', 'रेफ़रल लोड हो रहे हैं…', 'Referrals load ho rahe hain…')}</p>}
    {referrals && <>
      <section className="card pos-panel">
        <div className="panel-head"><h2>{u('Invite a shop owner', 'दुकान के मालिक को बुलाएँ', 'Dukaan ke owner ko invite karo')}</h2></div>
        {code ? <>
          <div className={styles.shareFields}>
            <div className="field">
              <label htmlFor="invite-code">{u('Your referral code', 'आपका रेफ़रल कोड', 'Aapka referral code')}</label>
              <input className="input" id="invite-code" value={code} readOnly />
            </div>
            <button type="button" className="btn btn-secondary" onClick={() => void copy(code, 'code')}>
              {u('Copy code', 'कोड कॉपी करें', 'Code copy karo')}
            </button>
            <div className="field">
              <label htmlFor="invite-link">{u('Owner signup link', 'मालिक का साइनअप लिंक', 'Owner signup link')}</label>
              <input className="input" id="invite-link" value={signupUrl} readOnly />
            </div>
            <button type="button" className="btn btn-primary" onClick={() => void copy(signupUrl, 'link')}>
              {u('Copy link', 'लिंक कॉपी करें', 'Link copy karo')}
            </button>
          </div>
          {copyStatus && <p className="muted" role="status">{copyStatus}</p>}
        </> : <p className="muted">{u('Sharing is currently unavailable for this workspace.', 'इस वर्कस्पेस में अभी लिंक शेयर नहीं कर सकते।', 'Is workspace me abhi link share karna available nahi hai.')}</p>}
      </section>
      <section className="card pos-panel top-gap">
        <div className="panel-head"><h2>{u('Referral history', 'रेफ़रल का रिकॉर्ड', 'Referral history')}</h2></div>
        <dl className={styles.totals}>
          <div><dt>{u('Signups', 'साइनअप', 'Signups')}</dt><dd>{referrals.summary.invitedCount}</dd></div>
          <div><dt>{u('Awaiting verification', 'जाँच बाकी है', 'Verification baaki')}</dt><dd>{referrals.summary.pendingCount}</dd></div>
          <div><dt>{u('Months added', 'महीने जुड़े', 'Mahine jud gaye')}</dt><dd>{referrals.summary.awardedCount}</dd></div>
          {referrals.summary.deferredCount > 0 && <div>
            <dt>{u('Months awaiting activation', 'महीने चालू होना बाकी', 'Mahine activate hona baaki')}</dt><dd>{referrals.summary.deferredCount}</dd>
          </div>}
        </dl>
        {referrals.items.length === 0
          ? <div className="empty-state">{u('Signups that use your link or code will appear here.', 'आपके लिंक या कोड से हुए साइनअप यहाँ दिखेंगे।', 'Aapke link ya code se hue signups yahan dikhenge.')}</div>
          : <ul className={styles.history}>{referrals.items.map(item =>
            <li className="compact-row" key={item.id}>
              <div><strong>{statusText[item.status]}</strong><small>{u('Applied', 'आवेदन', 'Apply kiya')} · {formatDateTime(item.submittedAt)}</small></div>
              {item.rewardEndsAt && <div className="compact-row-right">
                <strong>{u('Extended until', 'इस तारीख तक बढ़ा', 'Is date tak badha')}</strong><small>{formatDateTime(item.rewardEndsAt)}</small>
              </div>}
            </li>
          )}</ul>}
      </section>
    </>}
  </OwnerShell>;
}
