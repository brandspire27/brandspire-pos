'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { uiText } from '@/lib/pos-language';
import type { PosLanguage } from '@/lib/pos-i18n';
import { parseUnitPrice } from '@/lib/billing-price';
import styles from './BillPriceInput.module.css';

type Props = { name: string; value: number; language: PosLanguage; disabled?: boolean;
  onChange: (price: number) => void; onValidityChange?: (valid: boolean) => void };

export default function BillPriceInput({ name, value, language, disabled, onChange, onValidityChange }: Props) {
  const id = useId();
  const [draft, setDraft] = useState(String(value));
  const lastValue = useRef(value);
  const validityCallback = useRef(onValidityChange);
  validityCallback.current = onValidityChange;
  const valid = parseUnitPrice(draft) !== null;
  useEffect(() => {
    if (value !== lastValue.current) { setDraft(String(value)); lastValue.current = value; validityCallback.current?.(true); }
  }, [value]);
  useEffect(() => () => validityCallback.current?.(true), []);
  const label = uiText(language, 'Price per unit (₹)', 'प्रति इकाई कीमत (₹)', 'Har unit ka price (₹)');
  return <div className={styles.field}>
    <label htmlFor={id}>{label}</label>
    <input id={id} className="input" type="text" inputMode="decimal" autoComplete="off"
      disabled={disabled} value={draft} aria-label={`${name}: ${label}`} aria-invalid={!valid}
      aria-describedby={!valid ? `${id}-error` : undefined}
      onChange={event => {
        const text = event.target.value; setDraft(text);
        const price = parseUnitPrice(text); validityCallback.current?.(price !== null);
        if (price !== null) { lastValue.current = price; onChange(price); }
      }} onBlur={() => { const price = parseUnitPrice(draft); if (price !== null) setDraft(price.toFixed(2)); }} />
    {!valid && <span id={`${id}-error`} role="status">{uiText(language, 'Enter 0 or more, with up to 2 decimals.', '0 या अधिक कीमत भरें, अधिकतम 2 दशमलव अंक।', '0 ya zyada price bharein, maximum 2 decimal digits.')}</span>}
  </div>;
}
