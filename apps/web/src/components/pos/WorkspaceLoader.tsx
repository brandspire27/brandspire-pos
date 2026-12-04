'use client';

import WorkspaceLogo from '@/components/pos/WorkspaceLogo';
import { useEffect, useState } from 'react';
import { getCachedOrganization } from '@/lib/pos';
import { posText, type PosLanguage } from '@/lib/pos-i18n';
import { uiText } from '@/lib/pos-language';

type Props = { language?: PosLanguage; compact?: boolean; failed?: boolean; onRetry?: () => void };

export default function WorkspaceLoader({ language, compact = false, failed = false, onRetry }: Props) {
  const [cachedLanguage, setCachedLanguage] = useState<PosLanguage>('en');
  const [waiting, setWaiting] = useState(false);

  useEffect(() => {
    const cached = getCachedOrganization()?.preferredLanguage;
    if (cached === 'en' || cached === 'hi' || cached === 'hinglish') setCachedLanguage(cached);
  }, []);

  useEffect(() => {
    if (failed) return;
    const timer = window.setTimeout(() => setWaiting(true), 8_000);
    return () => window.clearTimeout(timer);
  }, [failed]);

  const activeLanguage = language ?? cachedLanguage;
  const t = posText(activeLanguage);
  const text = (en: string, hi: string, hinglish: string) => uiText(activeLanguage, en, hi, hinglish);
  const unavailable = text('Workspace could not load', 'वर्कस्पेस लोड नहीं हुआ', 'Workspace load nahi hua');

  return <main className={`workspace-loader ${compact ? 'workspace-loader-compact' : ''}`}>
    <div className="workspace-loader-card">
      <div className="loader-brand-row"><WorkspaceLogo className="loader-brand-mark"/><div><strong>Brandspire POS</strong><small>{failed ? unavailable : t.preparingWorkspace}</small></div></div>
      {failed ? <>
        <p className="muted" role="alert">{text('Check your internet connection and try again.', 'इंटरनेट कनेक्शन जाँचें और दोबारा कोशिश करें।', 'Internet check karein aur dobara try karein.')}</p>
        {onRetry && <button className="btn btn-primary" type="button" onClick={() => { setWaiting(false); onRetry(); }}>{text('Try again', 'दोबारा कोशिश करें', 'Dobara try karein')}</button>}
      </> : <div className="loader-status top-gap" role="status">
        <span className="loader-dot" aria-hidden="true"/>
        {waiting ? text('Still connecting. This can take longer after a quiet period.', 'कनेक्ट हो रहा है। कुछ समय बाद खोलने पर थोड़ा अधिक समय लग सकता है।', 'Abhi connect ho raha hai. Kuch der baad kholne par zyada samay lag sakta hai.') : t.loadingBusiness}
      </div>}
    </div>
  </main>;
}
