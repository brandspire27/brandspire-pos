'use client';
import { useEffect, useState } from 'react';
import WorkspaceLogo from '@/components/pos/WorkspaceLogo';
import PrinterAppReceipt from '@/components/pos/PrinterAppReceipt';
import { printSc03Receipt, supportsSc03Printing, getSc03Speed, setSc03Speed, type Sc03Speed } from '@/lib/sc03-printer';
import { readPrinterPreferences, savePrinterPreferences, printPageSize, type PrinterPreferences, type PaperFormat } from '@/lib/printer-preferences';
import { uiText } from '@/lib/pos-language';
import type { PosLanguage } from '@/lib/pos-i18n';
import styles from './printer.module.css';

const receipt=['BSP POS - TEST ONLY','Not a sale / Koi bill save nahi hua','Milk 0.5 x Rs.60 = Rs.30','Rice 1.25 x Rs.40 = Rs.50','TOTAL: Rs.80.00'];
export default function PrinterTestPage(){
  const [language,setLanguage]=useState<PosLanguage>('en');
  const [portal,setPortal]=useState('owner');
  const [preferences,setPreferences]=useState<PrinterPreferences>({target:'system',format:'THERMAL_58MM'});
  const [bluetooth,setBluetooth]=useState(false);
  const [busy,setBusy]=useState(false);
  const [speed,setSpeed]=useState<Sc03Speed>('balanced');
  const [status,setStatus]=useState('');
  const [storageWarning,setStorageWarning]=useState(false);
  const u=(en:string,hi:string,hinglish:string)=>uiText(language,en,hi,hinglish);
  useEffect(()=>{
    const params=new URLSearchParams(window.location.search),lang=params.get('lang');
    if(lang==='hi'||lang==='hinglish')setLanguage(lang);
    if(params.get('portal')==='staff')setPortal('staff');
    const supported=supportsSc03Printing(),saved=readPrinterPreferences();setBluetooth(supported);
    setPreferences({...saved,target:supported?saved.target:'system'});setSpeed(getSc03Speed());
  },[]);
  function choose(value:Partial<PrinterPreferences>){const next={...preferences,...value};setPreferences(next);setStorageWarning(!savePrinterPreferences(next));setStatus('');}
  async function test(){
    if(busy)return;
    if(preferences.target==='system'){window.print();setStatus(u('Print dialog opened. Check the paper; cancelling does not save a bill.','प्रिंट विंडो खुली। कागज़ जाँचें; रद्द करने पर बिल सेव नहीं होगा।','Print window khuli. Paper check karein; cancel karne par bill save nahi hoga.'));return;}
    setBusy(true);
    try{await printSc03Receipt([...receipt,u('Thank you!','धन्यवाद!','Dhanyavaad!')],()=>setStatus(u('Connecting / sending receipt…','प्रिंटर जोड़कर रसीद भेज रहे हैं…','Printer jodkar receipt bhej rahe hain…')),{speed});setStatus(u('Receipt sent. Check the paper before printing again.','रसीद भेज दी। दोबारा प्रिंट से पहले कागज़ जाँचें।','Receipt bhej di. Dobara print se pehle paper check karein.'));}
    catch(error){setStatus(error instanceof Error?error.message:'Could not print.');}finally{setBusy(false);}
  }
  return <>
    <main className={`screen-only ${styles.page}`}><header className={styles.header}><a className={styles.brand} href={`/${portal}/billing`}><WorkspaceLogo/><strong>Brandspire POS</strong></a><label>{u('Language','भाषा','Bhasha')}<select className="select" value={language} onChange={e=>setLanguage(e.target.value as PosLanguage)}><option value="en">English</option><option value="hi">हिन्दी</option><option value="hinglish">Hinglish</option></select></label></header>
      <section className={`card ${styles.card}`}><span className="page-kicker">{u('COUNTER SETUP','काउंटर सेटअप','COUNTER SETUP')}</span><h1>{u('Printer setup & test','प्रिंटर सेटअप और जाँच','Printer setup aur test')}</h1><p>{u('Choose how this device prints. Test receipts do not create sales, payments or stock changes.','यह डिवाइस कैसे प्रिंट करे, चुनें। टेस्ट रसीद से बिक्री, भुगतान या स्टॉक नहीं बदलता।','Is device ka printer chunein. Test receipt se sale, payment ya stock nahi badalta.')}</p>
      <fieldset disabled={busy} className={styles.fields}><legend>{u('Connection','कनेक्शन','Connection')}</legend>
        <label className={styles.choice}><input type="radio" name="printer" checked={preferences.target==='system'} onChange={()=>choose({target:'system'})}/><span><strong>{u('System printer / PDF','सिस्टम प्रिंटर / PDF','System printer / PDF')}</strong><small>{u('USB, Wi-Fi or Bluetooth printers installed on your phone or computer.','फोन या कंप्यूटर पर इंस्टॉल किए USB, Wi-Fi या Bluetooth प्रिंटर।','Phone ya computer par installed USB, Wi-Fi ya Bluetooth printer.')}</small></span></label>
        <label className={styles.choice}><input type="radio" name="printer" disabled={!bluetooth} checked={preferences.target==='sc03'} onChange={()=>choose({target:'sc03'})}/><span><strong>SC03h · Bluetooth</strong><small>{u('Direct connection for SC03h. Other models need system printing or a matching adapter.','SC03h का सीधा कनेक्शन। दूसरे मॉडल के लिए सिस्टम प्रिंट या अनुकूल कनेक्शन चाहिए।','SC03h ka direct connection. Doosre models ke liye system print ya matching adapter chahiye.')}</small></span></label>
        {!bluetooth&&<p>{u('Direct Bluetooth is unavailable here. On iPhone/iPad use a compatible AirPrint printer or the printer maker’s app.','यहाँ सीधा Bluetooth उपलब्ध नहीं है। iPhone/iPad पर अनुकूल AirPrint प्रिंटर या निर्माता का ऐप उपयोग करें।','Yahan direct Bluetooth available nahi hai. iPhone/iPad par compatible AirPrint printer ya printer maker ka app use karein.')}</p>}
        {preferences.target==='system'?<><label htmlFor="paper-format">{u('Paper size','कागज़ का आकार','Paper size')}</label><select id="paper-format" className="select" value={preferences.format} onChange={e=>choose({format:e.target.value as PaperFormat})}><option value="THERMAL_58MM">58 mm / 2-inch</option><option value="THERMAL_80MM">80 mm / 3-inch</option><option value="A4">A4</option></select><p className="muted">{u('Select the same paper in the print dialog, use 100% scale and turn off browser headers/footers. Set copies there, or choose Save as PDF when available.','प्रिंट विंडो में भी यही कागज़ चुनें, स्केल 100% रखें और ब्राउज़र हेडर/फुटर बंद करें। कॉपियाँ वहीं चुनें या उपलब्ध हो तो Save as PDF चुनें।','Print window mein bhi yahi paper chunein, scale 100% rakhein aur browser header/footer band karein. Copies wahin chunein, ya available ho to Save as PDF chunein.')}</p></>:<><label htmlFor="print-speed">{u('Print speed','प्रिंट की गति','Print speed')}</label><select id="print-speed" className="select" value={speed} onChange={e=>{const value=e.target.value as Sc03Speed;setSpeed(value);setSc03Speed(value);}}><option value="balanced">{u('Faster','तेज़','Tez')}</option><option value="compatible">{u('Compatible (slower)','अनुकूल (धीमा)','Compatible (dheere)')}</option></select><p>{u('Turn on the printer and disconnect iPrint first. SC03 uses its mini roll. If lines are missing, try Compatible speed.','प्रिंटर चालू करें और पहले iPrint से डिस्कनेक्ट करें। SC03 अपना मिनी रोल उपयोग करता है। लाइनें छूटें तो अनुकूल गति चुनें।','Printer on karein aur pehle iPrint disconnect karein. SC03 apna mini roll use karta hai. Lines chhootein to Compatible speed chunein.')}</p></>}
      </fieldset>
      {storageWarning&&<p role="alert">{u('Settings could not be remembered. Choose the printer again in billing.','सेटिंग याद नहीं रख सके। बिलिंग में प्रिंटर फिर चुनें।','Settings yaad nahi rakh sake. Billing mein printer phir chunein.')}</p>}
      <div className={styles.actions}><button className="btn btn-primary" type="button" disabled={busy} onClick={()=>void test()}>{busy?u('Sending…','भेज रहे हैं…','Bhej rahe hain…'):u('Print test receipt','टेस्ट रसीद प्रिंट करें','Test receipt print karein')}</button><a className="btn" href={`/${portal}/billing`}>{u('Back to billing','बिलिंग पर वापस जाएँ','Billing par wapas jayein')}</a></div>{status&&<p role="status" aria-live="polite">{status}</p>}
      <PrinterAppReceipt
        language={language}
        fileName="brandspire-test-receipt"
        width={preferences.format==='THERMAL_80MM'?576:384}
        disabled={busy}
        lines={()=>[{text:receipt[0],style:'heading'},...receipt.slice(1),u('Thank you!','धन्यवाद!','Dhanyavaad!')]}
      />
      </section>
    </main>
    <div className="print-only-shell"><style media="print">{`@page { size: ${printPageSize(preferences.format)}; margin: ${preferences.format==='A4'?'12mm':'3mm'}; }`}</style><article className={`print-document receipt ${preferences.format==='A4'?'receipt-a4':preferences.format==='THERMAL_80MM'?'receipt-80':'receipt-58'}`}>{receipt.map(line=><p key={line}>{line}</p>)}<p>{u('Thank you!','धन्यवाद!','Dhanyavaad!')}</p></article></div>
  </>;
}
