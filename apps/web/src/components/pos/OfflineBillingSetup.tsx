'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import { authenticatedApiRequest, getFirebaseAuth } from '@/lib/firebase';
import { isSubscriptionUsable, type CurrentOrganization } from '@/lib/pos';
import { getBillingPolicy, listCustomers, listProducts } from '@/lib/pos-api';
import { prepareOfflineShell, saveOfflineWorkspace } from '@/lib/offline-workspace';
import { uiText } from '@/lib/pos-language';

export default function OfflineBillingSetup({ organization, portal }: { organization: CurrentOrganization; portal: 'owner' | 'staff' }) {
  const [online, setOnline] = useState(true);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const generation = useRef(0);
  const mounted = useRef(false);
  const inFlight = useRef(false);
  const tr = (en: string, hi: string, hinglish: string) => uiText(organization.preferredLanguage, en, hi, hinglish);
  const role = portal === 'owner' ? 'OWNER' : 'STAFF';

  useEffect(() => {
    mounted.current = true;
    generation.current++;
    const auth = getFirebaseAuth();
    let observedUser = auth.currentUser;
    const unsubscribe = onAuthStateChanged(auth, user => {
      if (user === observedUser) return;
      observedUser = user;
      generation.current++;
      inFlight.current = false;
      setBusy(false); setNotice(''); setError('');
    });
    const update = () => setOnline(navigator.onLine);
    update();
    window.addEventListener('online', update); window.addEventListener('offline', update);
    return () => {
      mounted.current = false;
      generation.current++;
      inFlight.current = false;
      unsubscribe();
      window.removeEventListener('online', update); window.removeEventListener('offline', update);
    };
  }, [portal, organization.organizationId]);

  async function prepare() {
    if (inFlight.current || !navigator.onLine) return;
    inFlight.current = true;
    setBusy(true); setNotice(''); setError('');
    const attempt = generation.current;
    const active = () => mounted.current && generation.current === attempt;
    try {
      const auth = getFirebaseAuth();
      await auth.authStateReady();
      const user = auth.currentUser;
      const ensureLogin = () => {
        if (!active() || !user || auth.currentUser !== user) throw new Error(tr('Login changed. Reload and try again.', 'लॉगिन बदल गया। पेज दोबारा खोलकर कोशिश करें।', 'Login badal gaya. Page dobara kholkar try karein.'));
      };
      const validate = (current: CurrentOrganization | null) => {
        ensureLogin();
        if (!current || current.organizationId !== organization.organizationId || current.role !== role || !isSubscriptionUsable(current.subscriptionStatus, current.endsAt)) {
          throw new Error(tr('Reload and verify your shop access first.', 'पहले पेज दोबारा खोलकर दुकान का एक्सेस जाँचें।', 'Pehle page dobara kholkar dukaan ka access check karein.'));
        }
        return current;
      };
      ensureLogin();
      // Avoid the shared workspace UI cache: a late response after switching
      // accounts must never publish another account's workspace into that cache.
      validate((await authenticatedApiRequest<{ data: CurrentOrganization | null }>('/pos/workspace')).data);
      const [catalog, people, settings] = await Promise.all([
        listProducts('', true, 500), listCustomers('', true, 500), getBillingPolicy(),
      ]);
      ensureLogin();
      await prepareOfflineShell(portal);
      ensureLogin();
      // Recheck membership, organization and expiry after downloads, before any
      // snapshot is committed. Auth changes/unmounts invalidate the whole run.
      const current = validate((await authenticatedApiRequest<{ data: CurrentOrganization | null }>('/pos/workspace')).data);
      saveOfflineWorkspace({ version: 1, uid: user!.uid, portal, savedAt: Date.now(), organization: current, products: catalog.data, customers: people.data, policy: settings.data });
      setNotice(`${tr('Ready for up to 24 hours', '24 घंटे तक तैयार', '24 ghante tak taiyar')}: ${catalog.data.length} ${tr('products', 'उत्पाद', 'products')}, ${people.data.length} ${tr('customers', 'ग्राहक', 'customers')}. ${tr('Open Create Bill and bookmark that page for offline use.', 'बिल बनाएँ खोलें और ऑफलाइन उपयोग के लिए उस पेज को बुकमार्क करें।', 'Create Bill kholein aur offline use ke liye us page ko bookmark karein.')}`);
    } catch (reason) {
      if (active()) setError(reason instanceof Error ? reason.message : tr('Offline preparation failed. Try again while online.', 'ऑफलाइन तैयारी पूरी नहीं हुई। इंटरनेट रहते फिर कोशिश करें।', 'Offline taiyari poori nahi hui. Internet rehte phir try karein.'));
    } finally {
      if (active()) { inFlight.current = false; setBusy(false); }
    }
  }

  if (organization.role !== role || !isSubscriptionUsable(organization.subscriptionStatus, organization.endsAt)) return null;

  return <details className="card pos-panel" aria-busy={busy}>
    <summary>{tr('Offline billing setup', 'इस डिवाइस पर ऑफलाइन बिलिंग', 'Is device par offline billing')}</summary>
    <p className="muted">{tr('Prepare while connected. Save Only can then queue cash/credit bills using up to 500 saved products and 500 customers for up to 24 hours. Refresh after stock changes; reconnect and sync pending bills before the next online sale.', 'इंटरनेट रहते तैयारी करें। फिर केवल सेव से अधिकतम 500 सेव किए उत्पादों और 500 ग्राहकों के नकद/उधार बिल 24 घंटे तक डिवाइस पर रख सकते हैं। स्टॉक बदलने पर दोबारा तैयार करें; अगली ऑनलाइन बिक्री से पहले इंटरनेट जोड़कर लंबित बिल सिंक करें।', 'Internet rehte taiyari karein. Phir Save Only se 500 tak saved products aur 500 customers ke cash/credit bills 24 ghante tak device par rakh sakte hain. Stock badalne par dobara taiyar karein; agli online sale se pehle internet jodkar pending bills sync karein.')}</p>
    <button type="button" className="btn" disabled={busy || !online} onClick={() => void prepare()}>{busy ? tr('Preparing…', 'तैयार हो रहा है…', 'Taiyar ho raha hai…') : tr('Prepare this device', 'इस डिवाइस को तैयार करें', 'Is device ko taiyar karein')}</button>
    {!online && <p role="status">{tr('Connect to the internet to prepare or refresh.', 'तैयार करने या अपडेट के लिए इंटरनेट जोड़ें।', 'Taiyar ya refresh karne ke liye internet jodein.')}</p>}
    {error && <p className="form-error" role="alert">{error}</p>}
    {notice && <p role="status">{notice} <Link href={`/${portal}/billing`}>{tr('Open Create Bill', 'बिल बनाएँ खोलें', 'Create Bill kholein')} →</Link></p>}
  </details>;
}
