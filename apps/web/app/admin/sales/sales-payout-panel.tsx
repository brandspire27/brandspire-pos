import { useRef, useState, type FormEvent } from 'react';
import { adminDate } from '@/lib/admin-api';
import { readSalesAdmin, salesAdmin, salesError } from './sales-client';
import { salesMoney, type Installation, type Partner, type Payout } from './sales-model';
import { SalesNotice, type Notice } from './sales-operations';
import styles from './sales.module.css';

export default function SalesPayoutPanel({ partner, installations, onRecorded, refresh }: {
  partner: Partner;
  installations: Installation[];
  onRecorded: (installationIds: string[], paidAt: string, partnerId: string, referralPaise: number) => void;
  refresh: () => Promise<void>;
}) {
  const [payout, setPayout] = useState<Payout | null>(null);
  const [selection, setSelection] = useState<string[]>([]);
  const [reference, setReference] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const busyRef = useRef(false);
  const unpaid = [
    ...installations.filter(row => row.partnerId === partner.id && !row.paidAt).map(row => ({
      id: row.id, key: `installation/${row.id}`, kind: 'installation', label: row.businessName,
      date: row.installedAt, amountPaise: row.commissionPaise
    })),
    ...(payout?.referralRewards ?? []).filter(row => !row.paidAt).map(row => ({
      id: row.id, key: `referral/${row.id}`, kind: 'referral', label: `Referral reward · ${row.referredPartnerName}`,
      date: row.createdAt, amountPaise: row.amountPaise
    }))
  ];
  const selected = unpaid.filter(row => selection.includes(row.key));
  const amount = selected.reduce((total, row) => total + row.amountPaise, 0);
  const details = payout?.holderDetailsRequired ? null : payout?.details;

  async function revealDestination() {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setNotice(null);
    try {
      setPayout(await readSalesAdmin<Payout>(`/partners/${encodeURIComponent(partner.id)}/payout`));
      setConfirmed(false);
    } catch (reason) {
      setNotice({ kind: 'error', message: salesError(reason, 'Could not open payout details.') });
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function record(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busyRef.current || !confirmed || !payout?.version || !details || !selected.length) return;
    const transferReference = reference.trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9 /._-]{4,79}$/.test(transferReference)) {
      setNotice({ kind: 'error', message: 'Enter a valid bank or UPI transfer reference of 5 to 80 characters.' });
      return;
    }
    busyRef.current = true;
    setBusy(true);
    setNotice(null);
    try {
      const installationIds = selected.filter(row => row.kind === 'installation').map(row => row.id);
      const rewards = selected.filter(row => row.kind === 'referral');
      const referralPaise = rewards.reduce((total, row) => total + row.amountPaise, 0);
      const result = await salesAdmin<{ paidAt: string; amountPaise: number }>('/payouts', {
        method: 'POST',
        body: JSON.stringify({
          partnerId: partner.id, installationIds, rewardIds: rewards.map(row => row.id),
          destinationVersion: payout.version, reference: transferReference
        })
      });
      onRecorded(installationIds, result.paidAt, partner.id, referralPaise);
      setSelection([]);
      setReference('');
      setConfirmed(false);
      setPayout(null);
      setNotice({ kind: 'ok', message: `Recorded ${salesMoney(result.amountPaise)} for ${partner.name}.` });
      await refresh();
    } catch (reason) {
      const message = salesError(reason, 'Could not record the payout.');
      setNotice({ kind: 'error', message: `${message} If you already transferred the money, check the reference in your bank or UPI app before transferring again.` });
      if (message.includes('Payout details changed')) setPayout(null);
      setConfirmed(false);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  return <section className="admin-panel" aria-labelledby="payout-heading">
    <div className="admin-panel-head"><h2 id="payout-heading">Payouts for {partner.name}</h2>
      <strong>{salesMoney(partner.balancePaise)} pending</strong>
    </div>
    <p className="muted">Transfer the selected commissions and referral rewards from your bank or UPI app, then record the transfer reference here.</p>
    <SalesNotice notice={notice} />
    {!payout ? <button type="button" className="btn" disabled={busy} onClick={() => void revealDestination()}>{busy ? 'Loading…' : 'View payout details and history'}</button> :
      <div className={styles.reviewBox}>
        <div className={styles.rowBetween}>
          <h3>Payment destination</h3>
          <button className="btn" type="button" disabled={busy} onClick={() => { setPayout(null); setSelection([]); setConfirmed(false); }}>Hide details</button>
        </div>
        {!payout.configured && <p role="status">Secure payout setup is pending.</p>}
        {payout.configured && payout.holderDetailsRequired && <div>
          {payout.masked && <p>Saved destination: {payout.masked}</p>}
          <p role="status">Ask the partner to add the account holder’s full name and mobile number before a new payout.</p>
          <button type="button" className="btn" disabled={busy} onClick={() => void revealDestination()}>Refresh payout details</button>
        </div>}
        {payout.configured && !details && !payout.holderDetailsRequired && <p role="status">This partner has yet to provide a payout method.</p>}
        {details && <dl className={styles.destination}>
          <div><dt>Account holder’s full name</dt><dd>{details.accountName}</dd></div>
          <div><dt>Account holder’s mobile number</dt><dd>+91 {details.mobileNumber}</dd></div>
        </dl>}
        {details?.method === 'BANK' && <dl className={styles.destination}>
          <div><dt>Account number</dt><dd>{details.accountNumber}</dd></div>
          <div><dt>IFSC</dt><dd>{details.ifsc}</dd></div>
        </dl>}
        {details?.method === 'UPI' && <dl className={styles.destination}><div><dt>UPI ID</dt><dd>{details.upiId}</dd></div></dl>}
        {details?.method === 'QR' && details.imageBase64 && <img className={styles.qr} src={`data:${details.mimeType};base64,${details.imageBase64}`} alt="Sales partner payment QR" />}
        {payout.updatedAt && <p className="muted">Updated {adminDate(payout.updatedAt)}</p>}
        <h3>Recorded transfers</h3>
        {payout.history.length ? <ul className={styles.history}>{payout.history.map(transfer =>
          <li key={transfer.id}><strong>{salesMoney(transfer.amountPaise)}</strong><span>{transfer.reference}</span><time dateTime={transfer.paidAt}>{adminDate(transfer.paidAt)}</time></li>
        )}</ul> : <p className="muted">No transfers recorded yet.</p>}
      </div>}
    <form className={styles.reviewBox} onSubmit={record}>
      <fieldset className={styles.checklist} disabled={busy}>
        <legend>Unpaid commissions and referral rewards</legend>
        {!unpaid.length && <p className="muted">{payout ? 'Nothing to pay for this partner.' : 'View payout details to see any unpaid referral rewards.'}</p>}
        {unpaid.map(row => <label className={styles.choice} key={row.key}>
          <input type="checkbox" checked={selection.includes(row.key)}
            disabled={!selection.includes(row.key) && selected.length >= 100}
            onChange={event => {
              const checked = event.currentTarget.checked;
              setSelection(current => checked ? [...current, row.key] : current.filter(key => key !== row.key));
              setConfirmed(false);
            }} />
          <span>{row.label}<small>{adminDate(row.date)}</small></span>
          <strong>{salesMoney(row.amountPaise)}</strong>
        </label>)}
      </fieldset>
      {selected.length > 0 && <>
        <div className={styles.rowBetween}><strong>{selected.length} selected</strong><strong>{salesMoney(amount)}</strong></div>
        {details ? <>
          <label className={styles.field}>Transfer reference<input className="input" required minLength={5} maxLength={80} disabled={busy} value={reference}
            onChange={event => { setReference(event.target.value); setConfirmed(false); }} placeholder="Bank or UPI transaction reference" /></label>
          <label className={styles.check}><input type="checkbox" checked={confirmed} disabled={busy} onChange={event => setConfirmed(event.target.checked)} /> I transferred {salesMoney(amount)} to the destination shown above.</label>
          <button type="submit" className="btn btn-primary" disabled={!confirmed || !reference.trim() || busy}>{busy ? 'Recording…' : 'Record completed payout'}</button>
        </> : <p className="muted">{payout?.holderDetailsRequired ? 'The partner needs to complete the account holder details before you can record a payout.' : 'View the payment destination to record this payout.'}</p>}
      </>}
    </form>
  </section>;
}
