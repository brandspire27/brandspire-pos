'use client';

import { useId, useRef, useState, type FormEvent } from 'react';
import { ApiRequestError } from '@/lib/firebase';
import { formatINR } from '@/lib/pos';
import { updateProductPrice } from '@/lib/pos-api';
import { uiText, usePosLanguage } from '@/lib/pos-language';
import styles from './ProductPriceEditor.module.css';

type Props = {
  productId: string;
  name: string;
  price: number;
  canEdit: boolean;
  onSaved: (price: number) => void;
};

export default function ProductPriceEditor({ productId, name, price, canEdit, onSaved }: Props) {
  const language = usePosLanguage();
  const tr = (en: string, hi: string, hinglish: string) => uiText(language, en, hi, hinglish);
  const inputId = useId();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState('');
  const [expectedPrice, setExpectedPrice] = useState(price);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const lock = useRef(false);
  const attempt = useRef<{ key: string; id: string } | null>(null);

  function startEdit() {
    setExpectedPrice(Number(price));
    setValue(Number(price).toFixed(2));
    setError('');
    setSaved(false);
    setEditing(true);
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (lock.current || !canEdit) return;
    const amount = Number(value);
    if (!/^\d+(?:\.\d{1,2})?$/.test(value.trim()) || !Number.isFinite(amount) || amount < 0 || amount > Number.MAX_SAFE_INTEGER / 100) {
      setError(tr('Enter a valid price with up to 2 decimal places.', 'अधिकतम 2 दशमलव अंकों वाली सही कीमत भरें।', 'Sahi price bharein, decimal ke baad 2 ank tak.'));
      return;
    }
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      const key = `${productId}:${expectedPrice}:${amount}`;
      if (attempt.current?.key !== key) attempt.current = { key, id: crypto.randomUUID() };
      const result = await updateProductPrice(productId, amount, expectedPrice, attempt.current.id);
      onSaved(Number(result.data.selling_price));
      attempt.current = null;
      setEditing(false);
      setSaved(true);
    } catch (reason) {
      setError(reason instanceof ApiRequestError && reason.status === 409
        ? tr('This price has changed. Refresh the products and try again.', 'यह कीमत बदल चुकी है। उत्पादों को रीफ़्रेश करके फिर कोशिश करें।', 'Yeh price badal chuki hai. Products refresh karke phir try karein.')
        : tr('Price could not be saved. Check your connection and try again.', 'कीमत सेव नहीं हुई। इंटरनेट जाँचकर फिर कोशिश करें।', 'Price save nahi hui. Internet check karke phir try karein.'));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  if (!editing) return <div className={styles.display}>
    <strong>{formatINR(price)}</strong>
    {canEdit && <button type="button" className={styles.edit} onClick={startEdit} aria-label={`${tr('Edit price', 'कीमत बदलें', 'Price badlein')}: ${name}`}>{tr('Edit price', 'कीमत बदलें', 'Price badlein')}</button>}
    {saved && <span className={styles.saved} role="status">{tr('Price saved', 'कीमत सेव हो गई', 'Price save ho gayi')}</span>}
  </div>;

  return <form className={styles.editor} onSubmit={save} aria-busy={busy}>
    <label htmlFor={inputId}>{tr('Selling price (₹)', 'बिक्री कीमत (₹)', 'Selling price (₹)')}</label>
    <input id={inputId} className="input" type="text" inputMode="decimal" autoFocus required value={value} maxLength={17} disabled={busy} aria-label={`${tr('Selling price', 'बिक्री कीमत', 'Selling price')}: ${name}`} aria-invalid={Boolean(error)} aria-describedby={error ? `${inputId}-error` : `${inputId}-help`} onChange={event => { setValue(event.target.value); setError(''); }} onKeyDown={event => { if (event.key === 'Escape' && !busy) setEditing(false); }} />
    <small id={`${inputId}-help`}>{tr('Saved for future bills.', 'आगे बनने वाले बिलों के लिए सेव होगा।', 'Aage ke bills ke liye save hoga.')}</small>
    <div className={styles.actions}>
      <button type="submit" className="btn btn-primary" disabled={busy || !canEdit}>{busy ? tr('Saving…', 'सेव हो रहा है…', 'Save ho raha hai…') : tr('Save price', 'कीमत सेव करें', 'Price save karein')}</button>
      <button type="button" className="btn" disabled={busy} onClick={() => setEditing(false)}>{tr('Cancel', 'रद्द करें', 'Cancel')}</button>
    </div>
    {error && <p id={`${inputId}-error`} className={styles.error} role="alert">{error}</p>}
  </form>;
}
