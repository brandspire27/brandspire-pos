'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { addProduct } from '@/lib/pos-api';
import { uiText, usePosLanguage } from '@/lib/pos-language';

export type QuickAddedProduct = {
  id: string;
  name: string;
  selling_price: number;
  stock: number;
  tax_rate: number;
  tax_inclusive: boolean;
  unit: string;
  sku: string | null;
  barcode: string | null;
};

type Props = {
  barcodeDraft: { barcode: string; name: string; nonce: number };
  disabled: boolean;
  onProduct: (value: QuickAddedProduct) => void;
  onClose: () => void;
  minimumStock?: number;
  onBusyChange?: (busy: boolean) => void;
};

// The parent mounts this form only for an unknown scanned barcode and keys it by nonce.
export default function BillingQuickAdd({ barcodeDraft, disabled, onProduct, onClose, minimumStock = 0.001, onBusyChange }: Props) {
  const language = usePosLanguage();
  const tr = (en: string, hi: string, hinglish: string) => uiText(language, en, hi, hinglish);
  const panel = useRef<HTMLElement>(null);
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [name, setName] = useState(barcodeDraft.name);
  const [price, setPrice] = useState('');
  const [barcode, setBarcode] = useState(barcodeDraft.barcode);

  useEffect(() => {
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    panel.current?.scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth', block: 'center' });
  }, []);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (lock.current || disabled) return;
    const data = new FormData(event.currentTarget);
    lock.current = true;
    setBusy(true);
    onBusyChange?.(true);
    setError('');
    try {
      const product = {
        name: name.trim(),
        selling_price: Number(price),
        stock: Number(data.get('stock')),
        tax_rate: Number(data.get('tax')),
        tax_inclusive: data.get('inclusive') === 'on',
        unit: String(data.get('unit') || 'pcs'),
        sku: String(data.get('sku') || '').trim() || null,
        barcode: barcode.trim() || null
      };
      if (!product.name || !Number.isFinite(product.selling_price) || product.selling_price < 0 || !Number.isFinite(product.stock) || product.stock < minimumStock) throw new Error(tr('Enter a name, valid selling price and enough stock for this bill.', 'नाम, सही बिक्री कीमत और इस बिल के लिए पर्याप्त स्टॉक भरें।', 'Naam, sahi selling price aur is bill ke liye kaafi stock bharein.'));
      const result = await addProduct(product);
      onProduct({ ...product, id: result.data.id });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : tr('Could not save.', 'सेव नहीं हो सका।', 'Save nahi ho saka.'));
    } finally {
      lock.current = false;
      setBusy(false);
      onBusyChange?.(false);
    }
  }

  return <section ref={panel} id="quick-product-panel" className="card inline-form-panel" aria-labelledby="quick-product-title">
    <h2 id="quick-product-title">{tr('Add product to bill', 'बिल में नया सामान जोड़ें', 'Bill mein naya product jodein')}</h2>
    <p>{tr('Check the product details, then save it and add it to this bill.', 'सामान की जानकारी जाँचें, फिर सेव करके इस बिल में जोड़ें।', 'Product ki details check karein, phir save karke is bill mein jodein.')}</p>
    <form onSubmit={save}>
      <fieldset disabled={busy || disabled} style={{ border: 0, padding: 0, margin: 0 }}>
        <div className="grid-2">
          <div className="field"><label htmlFor="quick-name">{tr('Product name', 'सामान का नाम', 'Product ka naam')} *</label><input id="quick-name" className="input" required maxLength={160} value={name} onChange={e => setName(e.target.value)} /></div>
          <div className="field"><label htmlFor="quick-price">{tr('Selling price (₹)', 'बेचने की कीमत (₹)', 'Bechne ki price (₹)')} *</label><input id="quick-price" className="input" type="number" min="0" step="0.01" required value={price} onChange={e => setPrice(e.target.value)} /></div>
          <div className="field"><label htmlFor="quick-stock">{tr('Stock available', 'उपलब्ध स्टॉक', 'Available stock')} *</label><input id="quick-stock" name="stock" className="input" type="number" min={minimumStock} step="0.001" placeholder="0" required /></div>
        </div>
        <details className="quick-product-options"><summary>{tr('More details · GST, unit, barcode', 'और जानकारी · GST, इकाई, बारकोड', 'Aur details · GST, unit, barcode')}</summary><div className="grid-2">
          <div className="field"><label htmlFor="quick-barcode">{tr('Barcode', 'बारकोड', 'Barcode')}</label><input id="quick-barcode" className="input" maxLength={100} value={barcode} onChange={e => setBarcode(e.target.value)} /></div>
          <div className="field"><label htmlFor="quick-sku">{tr('SKU (shop code)', 'SKU (दुकान का कोड)', 'SKU (dukaan ka code)')}</label><input id="quick-sku" name="sku" className="input" maxLength={100} /></div>
          <div className="field"><label htmlFor="quick-unit">{tr('Unit', 'इकाई', 'Unit')}</label><input id="quick-unit" name="unit" className="input" defaultValue="pcs" maxLength={30} required /></div>
          <div className="field"><label htmlFor="quick-tax">{tr('GST (%)', 'GST (%)', 'GST (%)')}</label><input id="quick-tax" name="tax" className="input" type="number" min="0" max="100" step="0.01" defaultValue="0" required /></div>
          <label className="checkbox-row"><input name="inclusive" type="checkbox" />{tr('Price includes GST', 'कीमत में GST शामिल है', 'Price mein GST shamil hai')}</label>
        </div></details>
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="form-actions">
          <button type="button" className="btn" onClick={onClose}>{tr('Cancel', 'रद्द करें', 'Radd karein')}</button>
          <button type="submit" className="btn btn-primary">{busy ? tr('Saving…', 'सेव हो रहा है…', 'Save ho raha hai…') : tr('Save & add to bill', 'सेव करके बिल में जोड़ें', 'Save karke bill mein jodein')}</button>
        </div>
      </fieldset>
    </form>
  </section>;
}
