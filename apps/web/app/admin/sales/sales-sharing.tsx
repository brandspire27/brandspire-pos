import { useRef, useState } from 'react';
import { downloadSalesFile, installationsCsv, partnersCsv, type Installation, type Partner } from './sales-model';
import { SalesNotice, type Notice } from './sales-operations';
import styles from './sales.module.css';

function partnerDraft(partner: Partner, portal: string) {
  const welcome = `Hi ${partner.name}, this is the Brandspire POS team.`;
  switch (partner.status) {
    case 'APPROVED': return `${welcome} Your Sales Partner access is approved. Sign in and complete your required training at ${portal}.`;
    case 'PENDING': return `${welcome} We received your Sales Partner application and will let you know after review. Check its status at ${portal}.`;
    case 'REJECTED': return `${welcome} Our team has reviewed your Sales Partner application. You can see the decision at ${portal}.`;
    case 'SUSPENDED': return `${welcome} Your Sales Partner access is paused. Please reply to this message if you need assistance.`;
  }
}

export default function SalesSharing({ partners, installations }: { partners: Partner[]; installations: Installation[] }) {
  const [recipient, setRecipient] = useState('');
  const [draft, setDraft] = useState('');
  const [notice, setNotice] = useState<Notice | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);

  function chooseRecipient(value: string) {
    setRecipient(value);
    setNotice(null);
    const partner = partners.find(row => `partner/${row.id}` === value);
    const installation = installations.find(row => `owner/${row.id}` === value);
    if (partner) {
      setDraft(partnerDraft(partner, new URL('/sales', window.location.origin).href));
    } else if (installation) {
      setDraft(`Hi ${installation.ownerName || 'there'}, this is the Brandspire POS team. Your installation for ${installation.businessName} has been recorded. If you need help getting started, please reply to this message.`);
    } else setDraft('');
  }

  async function copyDraft() {
    if (!draft.trim()) return;
    try {
      await navigator.clipboard.writeText(draft);
      setNotice({ kind: 'ok', message: 'Draft copied. Paste it into your WhatsApp conversation when ready.' });
    } catch {
      input.current?.focus();
      input.current?.select();
      setNotice({ kind: 'error', message: 'Copy the selected text to use it in WhatsApp.' });
    }
  }

  return <>
    <section className="admin-panel" aria-labelledby="sales-draft-heading">
      <div className="admin-panel-head"><h2 id="sales-draft-heading">WhatsApp draft</h2></div>
      <div className={styles.stack}>
        <label className={styles.field}>Recipient<select className="select" value={recipient} onChange={event => chooseRecipient(event.target.value)}>
          <option value="">Write your own message</option>
          {partners.length > 0 && <optgroup label="Sales partners">{partners.map(partner => <option key={partner.id} value={`partner/${partner.id}`}>{partner.name} · {partner.phone}</option>)}</optgroup>}
          {installations.length > 0 && <optgroup label="Installed businesses">{installations.map(row => <option key={row.id} value={`owner/${row.id}`}>{row.businessName} · {row.ownerName || row.ownerPhone || 'Owner'}</option>)}</optgroup>}
        </select></label>
        <label className={styles.field}>Message<textarea ref={input} className="admin-message" rows={5} maxLength={2000} value={draft}
          onChange={event => setDraft(event.target.value)} placeholder="Write a message or choose a recipient to start with a draft." /></label>
        <div className={styles.actions}><button type="button" className="btn btn-primary" disabled={!draft.trim()} onClick={() => void copyDraft()}>Copy draft</button></div>
      </div>
      <SalesNotice notice={notice} />
    </section>
    <section className="admin-panel" aria-labelledby="sales-export-heading">
      <div className="admin-panel-head"><h2 id="sales-export-heading">Export for Google Sheets</h2></div>
      <p className="muted">Download a CSV, then choose File → Import in Google Sheets.</p>
      <div className={styles.actions}>
        <button type="button" className="btn" onClick={() => downloadSalesFile('brandspire-sales-partners.csv', partnersCsv(partners), 'text/csv;charset=utf-8')}>Download partners CSV</button>
        <button type="button" className="btn" onClick={() => downloadSalesFile('brandspire-sales-installations.csv', installationsCsv(installations), 'text/csv;charset=utf-8')}>Download installations CSV</button>
      </div>
    </section>
  </>;
}
