import { useRef, useState, type FormEvent } from 'react';
import { adminDate } from '@/lib/admin-api';
import { readSalesAdmin, salesAdmin, salesError } from './sales-client';
import { salesMoney, type Installation, type Partner, type Payout } from './sales-model';
import { SalesNotice, type Notice } from './sales-operations';
import styles from './sales.module.css';

export default function SalesPayoutPanel({ partner, installations, onRecorded, refresh }: {
  partner: Partner;
  installations: Installation[];
  onRecorded: (installationIds: string[], paidAt: string) => void;
  refresh: () => Promise<void>;
}) {
  const [payout, setPayout] = useState<Payout | null>(null);
  const [selection, setSelection] = useState<string[]>([]);
  const [reference, setReference] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const busyRef = useRef(false);
  const unpaid = installations.filter(row => row.partnerId === partner.id && !row.paidAt);
  const selected = unpaid.filter(row => selection.includes(row.id));
  const amount = selected.reduce((total, row) => total + row.commissionPaise, 0);
  const details = payout?.details;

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
    if (busyRef.current || !confirmed || !payout?.version || !selected.length) return;
    const transferReference = reference.trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9 /._-]{4,79}$/.test(transferReference)) {
      setNotice({ kind: 'error', message: 'Enter a valid bank or UPI transfer reference of 5 to 80 characters.' });
      return;
    }
    busyRef.current = true;
    setBusy(true);
    setNotice(null);
    try {
      const installationIds = selected.map(row => row.id);
      const result = await salesAdmin<{ paidAt: string }>('/payouts', {
        method: 'POST',
        body: JSON.stringify({
          partnerId: partner.id, installationIds,
          destinationVersion: payout.version, reference: transferReference
        })
      });
      onRecorded(installationIds, result.paidAt);
      setSelection([]);
      setReference('');
      setConfirmed(false);
      setPayout(null);
      setNotice({ kind: 'ok', message: `Recorded ${salesMoney(amount)} for ${partner.name}.` });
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
    <p className="muted">Transfer the commission from your bank or UPI app, then record the transfer reference here.</p>
    <SalesNotice notice={notice} />
    {!payout ? <button type="button" className="btn" disabled={busy} onClick={() => void revealDestination()}>{busy ? 'Loading…' : 'View payout details and history'}</button> :
      <div className={styles.reviewBox}>
        <div className={styles.rowBetween}>
          <h3>Payment destination</h3>
          <button className="btn" type="button" disabled={busy} onClick={() => { setPayout(null); setConfirmed(false); }}>Hide details</button>
        </div>
        {!payout.configured && <p role="status">Secure payout setup is pending.</p>}
        {payout.configured && !details && <p role="status">This partner has yet to provide a payout method.</p>}
        {details?.method === 'BANK' && <dl className={styles.destination}>
          <div><dt>Account name</dt><dd>{details.accountName}</dd></div>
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
        <legend>Unpaid installations</legend>
        {!unpaid.length && <p className="muted">All credited installations are paid.</p>}
        {unpaid.map(row => <label className={styles.choice} key={row.id}>
          <input type="checkbox" checked={selection.includes(row.id)}
            disabled={!selection.includes(row.id) && selected.length >= 100}
            onChange={event => {
              const checked = event.currentTarget.checked;
              setSelection(current => checked ? [...current, row.id] : current.filter(id => id !== row.id));
              setConfirmed(false);
            }} />
          <span>{row.businessName}<small>{adminDate(row.installedAt)}</small></span>
          <strong>{salesMoney(row.commissionPaise)}</strong>
        </label>)}
      </fieldset>
      {selected.length > 0 && <>
        <div className={styles.rowBetween}><strong>{selected.length} selected</strong><strong>{salesMoney(amount)}</strong></div>
        {details ? <>
          <label className={styles.field}>Transfer reference<input className="input" required minLength={5} maxLength={80} disabled={busy} value={reference}
            onChange={event => { setReference(event.target.value); setConfirmed(false); }} placeholder="Bank or UPI transaction reference" /></label>
          <label className={styles.check}><input type="checkbox" checked={confirmed} disabled={busy} onChange={event => setConfirmed(event.target.checked)} /> I transferred {salesMoney(amount)} to the destination shown above.</label>
          <button type="submit" className="btn btn-primary" disabled={!confirmed || !reference.trim() || busy}>{busy ? 'Recording…' : 'Record completed payout'}</button>
        </> : <p className="muted">View the payment destination to record this payout.</p>}
      </>}
    </form>
  </section>;
}
