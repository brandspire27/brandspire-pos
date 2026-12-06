'use client';

import { type FormEvent, useEffect, useRef, useState } from 'react';
import { rupees, salesDate, salesError, salesRequest, type PartnerPayoutData, type PayoutDestination, type PayoutHolderDetails } from './sales-api';
import styles from './portal.module.css';

const MAX_QR_SIZE = 350 * 1024;
const methods = { BANK: 'Bank account', UPI: 'UPI ID', QR: 'Payment QR' } as const;
type PayoutEdit = 'method' | 'holder' | null;

async function readQR(file: FormDataEntryValue | null, holder: PayoutHolderDetails): Promise<PayoutDestination> {
  if (!(file instanceof File) || !file.size) throw new Error('Choose your payment QR image.');
  if (file.type !== 'image/png' && file.type !== 'image/jpeg') throw new Error('Choose a PNG or JPG image.');
  if (file.size > MAX_QR_SIZE) throw new Error('Choose an image no larger than 350 KB.');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const chunks: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += 0x4000) {
    chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + 0x4000)));
  }
  return { ...holder, method: 'QR', imageBase64: btoa(chunks.join('')), mimeType: file.type };
}

export default function PartnerPayout() {
  const [data, setData] = useState<PartnerPayoutData | null>(null);
  const [method, setMethod] = useState<PayoutDestination['method']>('BANK');
  const [editing, setEditing] = useState<PayoutEdit>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const submitting = useRef(false);

  useEffect(() => {
    let active = true;
    void salesRequest<PartnerPayoutData>('/payout').then(result => {
      if (!active) return;
      setData(result);
      setMethod(result.method ?? 'BANK');
      if (result.configured) {
        setEditing(result.holderDetailsRequired && result.version ? 'holder' : result.method ? null : 'method');
      }
    }).catch(reason => {
      if (active) setError(salesError(reason, 'Could not load your payout details.'));
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [attempt]);

  function startEdit(next: PayoutEdit) {
    setError('');
    setMessage('');
    setMethod(data?.method ?? 'BANK');
    setEditing(next);
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current || !editing) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const field = (name: string) => String(fields.get(name) ?? '').trim();
    submitting.current = true;
    setSaving(true);
    setError('');
    setMessage('');
    try {
      const holder = { accountName: field('accountName'), mobileNumber: field('mobileNumber') };
      let result: PartnerPayoutData;
      if (editing === 'holder') {
        if (!data?.version) throw new Error('Reload payouts before updating your saved details.');
        result = await salesRequest<PartnerPayoutData>('/payout/holder', {
          method: 'PATCH',
          body: JSON.stringify({ ...holder, destinationVersion: data.version })
        });
      } else {
        let destination: PayoutDestination;
        if (method === 'BANK') {
          destination = { ...holder, method, accountNumber: field('accountNumber'), ifsc: field('ifsc').toUpperCase() };
        } else if (method === 'UPI') {
          destination = { ...holder, method, upiId: field('upiId') };
        } else {
          destination = await readQR(fields.get('qr'), holder);
        }
        result = await salesRequest<PartnerPayoutData>('/payout', { method: 'PUT', body: JSON.stringify(destination) });
      }
      form.reset();
      setData(result);
      setEditing(null);
      setMessage('Payout details saved.');
    } catch (reason) {
      setError(salesError(reason, 'Could not save your payout details.'));
    } finally {
      submitting.current = false;
      setSaving(false);
    }
  }

  return <section className={styles.section} aria-labelledby="payout-title" aria-busy={loading || saving}>
    <div className={styles.sectionHead}>
      <h2 id="payout-title">Payouts</h2>
      <p>Choose where Brandspire should send your earnings. Completed transfers appear in your payout history.</p>
    </div>
    {loading && <p role="status">Loading payouts…</p>}
    {error && <p className="form-error" role="alert">{error}</p>}
    {message && <p className={styles.success} role="status">{message}</p>}
    {!loading && !data && <button type="button" className="btn" onClick={() => { setLoading(true); setError(''); setAttempt(value => value + 1); }}>Retry payouts</button>}
    {data && <>
      {!data.configured && <p className={styles.empty}>Payout setup is currently unavailable. Contact Brandspire support for help.</p>}
      {data.method && <div className={styles.destination}>
        <div>
          <strong>{methods[data.method]}</strong><p>{data.masked} · Updated {salesDate(data.updatedAt)}</p>
          {data.holderMobileMasked && <p>Account holder mobile {data.holderMobileMasked}</p>}
        </div>
        {data.configured && !editing && <button type="button" className="btn" onClick={() => startEdit(data.holderDetailsRequired && data.version ? 'holder' : 'method')}>
          {data.holderDetailsRequired ? 'Add account holder details' : 'Change payout details'}
        </button>}
      </div>}
      {data.configured && data.holderDetailsRequired && <p role="status">Add the account holder’s full name and mobile number before your next payout.</p>}
      {data.configured && editing && <form onSubmit={event => void save(event)} className={styles.form} autoComplete="off">
        <fieldset disabled={saving} className={styles.fieldset}>
          {editing === 'method' && <div className="field"><label htmlFor="sales-payout-method">Payment method</label>
            <select className="select" id="sales-payout-method" value={method} onChange={event => { setMethod(event.target.value as PayoutDestination['method']); setError(''); }}>
              {Object.entries(methods).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </select>
          </div>}
          <div className={styles.formGrid}>
            <div className="field">
              <label htmlFor="sales-account-name">Account holder’s full name</label>
              <input className="input" id="sales-account-name" name="accountName" required minLength={2} maxLength={100} aria-describedby="sales-account-name-help"/>
              <small id="sales-account-name-help">Enter the name as it appears on the bank account.</small>
            </div>
            <div className="field">
              <label htmlFor="sales-account-mobile">Account holder’s mobile number</label>
              <input className="input" id="sales-account-mobile" name="mobileNumber" type="tel" inputMode="tel" required maxLength={20} aria-describedby="sales-account-mobile-help"/>
              <small id="sales-account-mobile-help">Enter a 10-digit Indian mobile number. You can include +91.</small>
            </div>
          </div>
          {editing === 'method' && method === 'BANK' && <div className={styles.formGrid}>
            <div className="field"><label htmlFor="sales-account-number">Account number</label><input className="input" id="sales-account-number" name="accountNumber" inputMode="numeric" pattern="[0-9]{8,24}" title="Enter 8 to 24 digits" required/></div>
            <div className="field"><label htmlFor="sales-ifsc">IFSC</label><input className="input" id="sales-ifsc" name="ifsc" pattern="[A-Za-z]{4}0[A-Za-z0-9]{6}" title="Enter the 11-character IFSC" autoCapitalize="characters" required/></div>
          </div>}
          {editing === 'method' && method === 'UPI' && <div className="field"><label htmlFor="sales-upi-id">UPI ID</label><input className="input" id="sales-upi-id" name="upiId" autoCapitalize="none" spellCheck={false} placeholder="name@provider" maxLength={100} required/></div>}
          {editing === 'method' && method === 'QR' && <div className="field"><label htmlFor="sales-qr">Upload payment QR</label><input className="input" id="sales-qr" name="qr" type="file" accept="image/png,image/jpeg" aria-describedby="sales-qr-help" required/><small id="sales-qr-help">PNG or JPG, up to 350 KB.</small></div>}
          <div className={styles.actions}>
            <button type="submit" className="btn btn-primary">{saving ? 'Saving…' : editing === 'holder' ? 'Save account holder details' : 'Save payout details'}</button>
            {editing === 'holder' && <button type="button" className="btn" onClick={() => startEdit('method')}>Change payment method</button>}
            {data.method && <button type="button" className="btn" onClick={() => startEdit(null)}>Cancel</button>}
          </div>
        </fieldset>
      </form>}
      <h3 className={styles.subheading}>Payout history</h3>
      {data.history.length === 0 ? <p className={styles.empty}>You have no recorded payouts yet.</p>
        : <ul className={styles.plainList}>{data.history.map(payout => <li className={styles.listRow} key={payout.id}>
          <div><strong>{rupees(payout.amountPaise)}</strong><p>Transfer reference {payout.reference}</p></div>
          <span>{salesDate(payout.paidAt)}</span>
        </li>)}</ul>}
    </>}
  </section>;
}
