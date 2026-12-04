'use client';

import { useState } from 'react';
import { renderThermalReceiptCanvas, type Sc03ReceiptLine } from '@/lib/sc03-printer';
import { uiText } from '@/lib/pos-language';
import type { PosLanguage } from '@/lib/pos-i18n';

type Props = {
  language: PosLanguage;
  lines: () => Sc03ReceiptLine[];
  fileName: string;
  width?: 384 | 576;
  disabled?: boolean;
};

export default function PrinterAppReceipt({ language, lines, fileName, width = 384, disabled = false }: Props) {
  const [status, setStatus] = useState('');
  const t = (en: string, hi: string, hinglish: string) => uiText(language, en, hi, hinglish);

  function downloadImage() {
    setStatus('');
    try {
      const canvas = renderThermalReceiptCanvas(lines(), width);
      canvas.toBlob((blob) => {
        if (!blob) {
          setStatus(t('Could not make a receipt image. Try printing or saving a PDF.', 'रसीद की तस्वीर नहीं बन सकी। प्रिंट करें या PDF सेव करें।', 'Receipt image nahi ban saki. Print ya PDF save karke dekhein.'));
          return;
        }
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `${fileName.replace(/[^a-z0-9_-]/gi, '-') || 'receipt'}.png`;
        document.body.append(link);
        link.click();
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
        setStatus(t('Open the downloaded image in your printer app and select Print.', 'डाउनलोड की गई तस्वीर प्रिंटर ऐप में खोलें और प्रिंट करें।', 'Downloaded image apni printer app mein kholein aur Print dabayein.'));
      }, 'image/png');
    } catch {
      setStatus(t('This receipt could not be exported as an image. Use system printing or PDF.', 'यह रसीद तस्वीर के रूप में सेव नहीं हो सकी। सिस्टम प्रिंट या PDF चुनें।', 'Yeh receipt image ke roop mein save nahi ho saki. System print ya PDF chunein.'));
    }
  }

  return <div className="sharing-note">
    <strong>{t('Printer missing from the list?', 'प्रिंटर सूची में नहीं है?', 'Printer list mein nahi hai?')}</strong>
    <span>{t('If your printer uses its own app, download this thermal receipt and import it there as a photo.', 'अगर प्रिंटर का अपना ऐप है, यह थर्मल रसीद डाउनलोड करके उसमें फोटो की तरह खोलें।', 'Agar printer ki apni app hai, yeh thermal receipt download karke usmein photo ki tarah kholein.')}</span>
    <button type="button" className="btn" disabled={disabled} onClick={downloadImage}>
      {t('Download receipt image', 'रसीद की तस्वीर डाउनलोड करें', 'Receipt image download karein')}
    </button>
    {status && <span role="status">{status}</span>}
  </div>;
}
