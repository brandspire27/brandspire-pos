'use client';
import { useEffect, useId, useRef, useState } from 'react';
import { authenticatedApiRequest, getFirebaseAuth } from '@/lib/firebase';
import { getCurrentOrganization } from '@/lib/pos';
import { photoBatchKey } from '@/lib/product-photo-batch';
import ProductBatchReview from './ProductBatchReview';
import ProductPhotoInput from './ProductPhotoInput';
import BillingQuickAdd, { type QuickAddedProduct } from './BillingQuickAdd';
import BillPriceInput from './BillPriceInput';
import { usePosLanguage, uiText } from '@/lib/pos-language';
import styles from './PosAssist.module.css';

type SpeechResult = { 0?: { transcript: string }; isFinal?: boolean };
type BillPreviewItem = { product: { id: string; name: string; selling_price: number }; quantity: number; unitPrice?: number };
type Speech = {
  lang: string; continuous: boolean; interimResults: boolean; maxAlternatives: number;
  onresult: ((e: { resultIndex?: number; results: ArrayLike<SpeechResult> }) => void) | null;
  onerror: ((e: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start(): void; abort(): void;
};
export default function PosAssist({ mode, onDraft, onConfirm, confirmLabel, printTargetLabel, reviewContext, getBillReview, onBatchSaved, active = true, onBusyChange, onCatalogProduct, editableItemPrices = false }: { mode: 'product' | 'bill'; active?: boolean; editableItemPrices?: boolean; onBusyChange?: (busy: boolean) => void; onCatalogProduct?: (product: QuickAddedProduct) => void; onBatchSaved?: () => void | Promise<void>; onDraft: (value: Record<string, unknown>) => void; onConfirm?: (value: Record<string, unknown>, printAfterSave: boolean) => Promise<void>; confirmLabel?: string; printTargetLabel?: string; reviewContext?: string; getBillReview?: (value:Record<string,unknown>,hindi:boolean)=>{text:string;signature:string;total:number} }) {
  const uiLanguage = usePosLanguage();
  const t = (en: string, hi: string, hinglish: string) => uiText(uiLanguage, en, hi, hinglish);
  const [text, setText] = useState('');
  const [image, setImage] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [listening, setListening] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');
  const [speechLanguage,setSpeechLanguage] = useState('hi-IN');
  const [preview, setPreview] = useState<Record<string, unknown> | null>(null);
  const invalidBillPrices = useRef(new Set<number>());
  const [invalidPriceCount, setInvalidPriceCount] = useState(0);
  function clearPriceValidity() {
    invalidBillPrices.current.clear();
    setInvalidPriceCount(0);
  }
  function setPriceValidity(index: number, valid: boolean) {
    if (valid) invalidBillPrices.current.delete(index);
    else {
      invalidBillPrices.current.add(index);
      reviewed.current = '';
      window.speechSynthesis?.cancel();
    }
    setInvalidPriceCount(invalidBillPrices.current.size);
  }
  const [addingMissing, setAddingMissing] = useState<string | null>(null);
  const missingProducts = Array.isArray(preview?.missingProducts) ? preview.missingProducts as {name:string;quantity:number}[] : [];
  const missingNames = [...new Set(missingProducts.map(item=>item.name))];
  const missingQuantity = missingProducts.filter(item=>item.name===addingMissing).reduce((sum,item)=>sum+item.quantity,0);
  const inFlight = useRef(false);
  const pending = useRef<Record<string, unknown> | null>(null);
  const batchOpen = mode === 'product' && Array.isArray(preview?.products);
  const speech = useRef<Speech | null>(null);
  const speechAttempt = useRef(0);
  const speechTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);
  const textInput = useRef<HTMLTextAreaElement>(null);
  const [voiceAvailable,setVoiceAvailable] = useState<boolean | null>(null);
  const [showTextFallback,setShowTextFallback] = useState(false);
  const [photoOpen, setPhotoOpen] = useState(false);
  const photoPanelId = useId();
  const typingPanelId = useId();
  const mounted = useRef(true);
  const activeRef = useRef(active); activeRef.current = active;
  const busyCallback = useRef(onBusyChange); busyCallback.current = onBusyChange;
  const operation = useRef<'draft' | 'save' | 'product' | null>(null);
  const draftAttempt = useRef(0);
  const draftController = useRef<AbortController | null>(null);
  const hindi = speechLanguage === 'hi-IN';
  const reviewFn=useRef(getBillReview);reviewFn.current=getBillReview;
  const reviewed=useRef('');
  let billReview:{text:string;signature:string;total:number}|undefined;let reviewError='';
  if(preview&&mode==='bill'&&getBillReview&&!missingProducts.length&&!invalidPriceCount){try{billReview=getBillReview(preview,uiLanguage==='hi');}catch(e){reviewError=e instanceof Error?e.message:t('Please check the bill.','कृपया बिल जाँचें।','Bill check karein.');}}
  const [audioHelp, setAudioHelp] = useState(true);
  const [online, setOnline] = useState(true);
  function updateBusy(value: boolean) {
    if (!mounted.current) return;
    setBusy(value);
    busyCallback.current?.(value);
  }
  function cancelDraft() {
    draftAttempt.current++;
    draftController.current?.abort(); draftController.current = null;
    if (operation.current === 'draft') { operation.current = null; inFlight.current = false; updateBusy(false); }
  }
  function stopListening(updateState = true) {
    speechAttempt.current += 1;
    if (speechTimeout.current !== null) { clearTimeout(speechTimeout.current); speechTimeout.current = null; }
    const active = speech.current;
    speech.current = null;
    if (active) {
      // abort may emit onerror/onend; detach before aborting so a cancelled/older
      // attempt cannot reset a new attempt or send another draft request.
      active.onresult = null; active.onerror = null; active.onend = null;
      try { active.abort(); } catch { /* Some engines throw after they have already stopped. */ }
    }
    if (updateState) setListening(false);
  }
  function showTyping() {
    stopListening();
    setPhotoOpen(false);
    setShowTextFallback(true);
    window.setTimeout(()=>textInput.current?.focus(),0);
  }
  function say(message: string) {
    if (!activeRef.current || !mounted.current || !audioHelp || !('speechSynthesis' in window)) return;
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(message);
    utterance.lang = speechLanguage; utterance.rate = 0.9;
    window.speechSynthesis.speak(utterance);
  }
  function readPreview(value: Record<string, unknown>) {
    if (mode === 'bill' && invalidBillPrices.current.size) return;
    if(mode==='bill'&&Array.isArray(value.missingProducts)&&value.missingProducts.length){reviewed.current='';say(t('Some products are missing. Add them below before saving the bill.','कुछ सामान सूची में नहीं हैं। बिल सेव करने से पहले नीचे जोड़ें।','Kuch products list mein nahi hain. Bill save karne se pehle neeche jodein.'));return;}
    if(mode==='product'&&Array.isArray(value.products)){say(`${value.products.length} ${hindi?'उत्पाद मिले। हर लाइन की कीमत जाँचकर सेव करें।':'products found. Review each price, then save selected products.'}`);return;}
    if(mode==='bill'&&reviewFn.current){const review=reviewFn.current(value,hindi);reviewed.current=review.signature;say(`${review.text} ${hindi?'सही है तो केवल सेव करें या सेव और प्रिंट करें चुनें।':'If correct, choose Save Only or Save and Print.'}`);return;}
    const summary = mode === 'product'
      ? `${value.name}. ${hindi ? 'प्रति यूनिट कीमत' : 'Price per unit'} ${value.selling_price ?? (hindi ? 'नहीं मिली' : 'missing')}. ${hindi ? 'स्टॉक' : 'Stock'} ${value.stock ?? 0}. ${hindi ? 'टैक्स प्रतिशत' : 'Tax percent'} ${value.tax_rate ?? 0}.`
      : (value.items as {product:{name:string};quantity:number}[]).map(item=>`${item.product.name}, ${item.quantity}`).join('. ');
    say(`${summary} ${hindi ? 'सही है तो सेव करें दबाएं। गलत है तो सुधारें।' : 'Check the details, then confirm to save.'}`);
  }
  useEffect(() => {
    mounted.current = true;
    const browser = window as unknown as { SpeechRecognition?: new () => Speech; webkitSpeechRecognition?: new () => Speech };
    const available = !!(browser.SpeechRecognition ?? browser.webkitSpeechRecognition);
    setVoiceAvailable(available);
    if (!available) setShowTextFallback(true);
    const update = () => {
      setOnline(navigator.onLine);
      if (!navigator.onLine && speech.current) { stopListening(); setShowTextFallback(true); }
    };
    const visibility = () => { if (document.hidden && speech.current) { stopListening(); setShowTextFallback(true); } };
    update(); window.addEventListener('online',update); window.addEventListener('offline',update);
    document.addEventListener('visibilitychange',visibility);
    return () => { mounted.current = false; cancelDraft(); busyCallback.current?.(false); stopListening(false); window.speechSynthesis?.cancel(); window.removeEventListener('online',update); window.removeEventListener('offline',update); document.removeEventListener('visibilitychange',visibility); };
  }, []);
  useEffect(() => {
    if (active) return;
    stopListening();
    window.speechSynthesis?.cancel();
    cancelDraft();
  }, [active]);
  useEffect(() => {
    if (mode !== 'product') return;
    let active = true;
    void (async () => {
      try {
        const organization = await getCurrentOrganization();
        const uid = getFirebaseAuth().currentUser?.uid;
        if (active && !pending.current && !inFlight.current && organization && uid && localStorage.getItem(photoBatchKey(uid, organization.organizationId))) {
          const restored = { products: [], unresolved: [] };
          pending.current = restored; setPreview(restored);
        }
      } catch { /* A new import still checks storage before sending any product. */ }
    })();
    return () => { active = false; };
  }, [mode]);
  function listen() {
    if (!activeRef.current || inFlight.current || batchOpen || !navigator.onLine) return;
    stopListening();
    window.speechSynthesis?.cancel();
    pending.current=null;setPreview(null);clearPriceValidity();reviewed.current='';
    const browser = window as unknown as { SpeechRecognition?: new () => Speech; webkitSpeechRecognition?: new () => Speech };
    const Constructor = browser.SpeechRecognition ?? browser.webkitSpeechRecognition;
    if (!Constructor) { setVoiceAvailable(false); setShowTextFallback(true); return; }
    const attempt = speechAttempt.current;
    const currentAttempt = () => activeRef.current && mounted.current && attempt === speechAttempt.current;
    const fail = (code?:string) => {
      if (!currentAttempt()) return;
      stopListening(); setShowTextFallback(true);
      const message = code==='not-allowed'||code==='service-not-allowed'
        ? t('Voice permission or the speech service is blocked. Allow microphone/speech access in browser settings, or type below.','आवाज़ की अनुमति या पहचान सेवा बंद है। ब्राउज़र सेटिंग्स में माइक्रोफ़ोन/आवाज़ की अनुमति दें या नीचे लिखें।','Voice permission ya speech service blocked hai. Browser settings mein microphone/speech access allow karein ya neeche likhein.')
        : code==='network'
        ? t('The speech service could not connect. Check the internet, try again, or type below.','आवाज़ पहचान सेवा से कनेक्शन नहीं हुआ। इंटरनेट जाँचें, फिर कोशिश करें या नीचे लिखें।','Speech service connect nahi hui. Internet check karein, phir try karein ya neeche likhein.')
        : code==='audio-capture'
        ? t('The microphone is unavailable or busy. Close another recording app, try again, or type below.','माइक्रोफ़ोन उपलब्ध नहीं या व्यस्त है। दूसरी रिकॉर्डिंग ऐप बंद करके कोशिश करें या नीचे लिखें।','Microphone available nahi ya busy hai. Doosri recording app band karke try karein ya neeche likhein.')
        : code==='no-speech'
        ? t('No speech was recognized. Tap the microphone to try again, or type below.','आवाज़ समझ नहीं आई। फिर बोलने के लिए माइक्रोफ़ोन दबाएँ या नीचे लिखें।','Awaaz samajh nahi aayi. Phir bolne ke liye microphone dabayein ya neeche likhein.')
        : code==='language-not-supported'
        ? t('This speech service does not support the selected voice language. Choose another voice language or type below.','इस आवाज़ सेवा में चुनी हुई भाषा उपलब्ध नहीं है। बोलने की दूसरी भाषा चुनें या नीचे लिखें।','Is speech service mein chuni hui voice language available nahi hai. Doosri voice language chunein ya neeche likhein.')
        : code==='timeout'
        ? t('Voice recognition took too long. Try a shorter sentence, or type below. Nothing has been saved.','आवाज़ पहचान में अधिक समय लगा। छोटा वाक्य बोलें या नीचे लिखें। कुछ सेव नहीं हुआ है।','Voice recognition mein zyada time laga. Chhota sentence bolein ya neeche likhein. Kuch save nahi hua hai.')
        : t('Voice could not start or stopped unexpectedly. Try again, or type below.','आवाज़ शुरू नहीं हुई या अचानक बंद हुई। फिर कोशिश करें या नीचे लिखें।','Voice shuru nahi hui ya achanak band hui. Phir try karein ya neeche likhein.');
      setError(message);
    };
    try {
      const next = new Constructor();
      next.lang = speechLanguage; next.continuous = false; next.interimResults = false; next.maxAlternatives = 1;
      next.onresult = e => {
        if (!currentAttempt()) return;
        const finals = Array.from(e.results).slice(e.resultIndex ?? 0).filter(result=>result.isFinal!==false);
        if (!finals.length) return;
        const transcript = finals.map(result=>result[0]?.transcript ?? '').join(' ').trim();
        if (!transcript) { fail('no-speech'); return; }
        // End microphone capture before reading the preview aloud. Accept only one
        // final result per tap, even if the browser sends duplicate callbacks.
        stopListening(); setText(transcript);
        if (transcript.length>2000) {
          setShowTextFallback(true);
          setError(t('Instructions are too long. Shorten the text below before previewing.','निर्देश बहुत लंबे हैं। देखने से पहले नीचे का टेक्स्ट छोटा करें।','Instructions bahut lambe hain. Preview se pehle neeche ka text chhota karein.'));
          return;
        }
        void draft(transcript, mode === 'product' ? null : image);
      };
      next.onerror = e => fail(e.error);
      next.onend = () => fail('no-speech');
      speech.current = next;
      // Some installed browsers expose the constructor but never deliver a result,
      // error or end event. Always give the shopkeeper a way back to editable text.
      speechTimeout.current = setTimeout(()=>fail('timeout'),45_000);
      setListening(true); setError('');
      next.start();
    } catch { fail(); }
  }
  async function draft(instructions = text, selectedImage: string | null | undefined = image) {
    if (!activeRef.current || inFlight.current) return;
    inFlight.current = true;
    operation.current = 'draft';
    const attempt = ++draftAttempt.current;
    const controller = new AbortController(); draftController.current = controller;
    const currentAttempt = () => mounted.current && activeRef.current && draftAttempt.current === attempt;
    pending.current = null; setPreview(null); clearPriceValidity(); setAddingMissing(null);
    updateBusy(true); setError(''); setSaved('');
    try {
      const result = await authenticatedApiRequest<{ data: Record<string, unknown> }>('/pos/assist/draft', { method: 'POST', signal: controller.signal, body: JSON.stringify({ mode, text: instructions, image: selectedImage ?? undefined, batch: mode === 'product' && !!selectedImage, allowMissingProducts: mode === 'bill' }) });
      if (!currentAttempt()) return;
      if(mode==='product'&&selectedImage&&!Array.isArray(result.data.products))throw new Error(t('The server returned a single product instead of the full list. Wait for the API update, then try again. No products were saved.','पूरी सूची की जगह केवल एक उत्पाद मिला। सर्वर अपडेट के बाद फिर कोशिश करें। कोई उत्पाद सेव नहीं हुआ।','Poori list ki jagah sirf ek product mila. Server update ke baad phir koshish karein. Koi product save nahi hua.'));
      pending.current = result.data; setPreview(result.data);
      readPreview(result.data);
    } catch (e) { if (currentAttempt()) setError(e instanceof Error ? e.message : t('Could not prepare draft.','ड्राफ्ट तैयार नहीं हुआ।','Draft taiyar nahi hua.')); }
    finally { if (draftAttempt.current === attempt) { draftController.current = null; operation.current = null; inFlight.current = false; updateBusy(false); } }
  }
  async function confirm(printAfterSave = false) {
    if (!activeRef.current || !pending.current || !onConfirm || inFlight.current) return;
    if (mode === 'bill' && invalidBillPrices.current.size) return;
    if (Array.isArray(pending.current.missingProducts) && pending.current.missingProducts.length) return;
    inFlight.current = true; operation.current = 'save'; updateBusy(true); setError('');
    try {
      if(mode==='bill'&&reviewFn.current){const review=reviewFn.current(pending.current,hindi);if(review.signature!==reviewed.current){readPreview(pending.current);setError(t('Bill changed. Review the updated total, then press Save again.','बिल बदला है। नई रकम जाँचकर फिर सेव करें दबाएँ।','Bill badla hai. Nayi rakam check karke phir Save dabayein.'));return;}}
      await onConfirm(pending.current, printAfterSave);
      pending.current = null;
      if (!mounted.current) return;
      setPreview(null); clearPriceValidity(); setText(''); setImage(undefined);
      setSaved(mode === 'product' ? t('Product saved.','उत्पाद सेव हो गया।','Product save ho gaya.') : t('Bill saved.','बिल सेव हो गया।','Bill save ho gaya.'));
      say(hindi ? (mode === 'product' ? 'माल सेव हो गया।' : 'बिल सेव हो गया।') : 'Saved successfully.');
    } catch (e) { if (mounted.current) setError(e instanceof Error ? e.message : t('Could not save.','सेव नहीं हुआ।','Save nahi hua.')); }
    finally { operation.current = null; inFlight.current = false; updateBusy(false); }
  }
  function editPreview(key: string, value: unknown) {
    const next = { ...pending.current, [key]: value }; pending.current = next; setPreview(next);
  }
  function editBillPrice(index: number, unitPrice: number) {
    if (!activeRef.current || inFlight.current || !editableItemPrices || !pending.current || !Array.isArray(pending.current.items)) return;
    const items = (pending.current.items as BillPreviewItem[]).map((item, position) => position === index ? { ...item, unitPrice } : item);
    const next = { ...pending.current, items };
    pending.current = next; setPreview(next); reviewed.current = ''; setError('');
    window.speechSynthesis?.cancel();
  }
  function applyDraft() {
    if (missingProducts.length) return;
    if (mode === 'bill' && invalidBillPrices.current.size) return;
    if (!activeRef.current || inFlight.current) return;
    const value = pending.current;
    if (!value) return;
    pending.current = null;
    try {
      onDraft(value);
      setPreview(null); clearPriceValidity(); setText(''); setImage(undefined); setError('');
    } catch (e) {
      pending.current = value;
      setError(e instanceof Error ? e.message : t('Could not apply draft.','ड्राफ्ट लागू नहीं हुआ।','Draft apply nahi hua.'));
    }
  }
  const instructionsField = <div className="field"><label htmlFor={`assist-${mode}`}>{mode === 'bill' ? t('Your instructions','आपके निर्देश','Aapke instructions') : t('Instructions','क्या करना है?','Kya karna hai?')}</label><textarea ref={textInput} id={`assist-${mode}`} className="input" rows={3} maxLength={2000} value={text} disabled={!active || busy || listening || batchOpen} onChange={e => { setText(e.target.value); pending.current = null; setPreview(null); }} /></div>;
  const saveDisabled = !active || busy || listening || !online || !!reviewError || missingProducts.length > 0 || invalidPriceCount > 0;
  const previewDisabled = !active || busy || listening || !online || batchOpen || (!text.trim() && !image);
  const languageControl = <label className="voice-counter-language">{t('Voice language','बोलने की भाषा','Bolne ki bhasha')} <select className="select" value={speechLanguage} disabled={!active||listening||busy||batchOpen} onChange={e=>setSpeechLanguage(e.target.value)}><option value="hi-IN">{t('Hindi / Hinglish','हिंदी / हिंग्लिश','Hindi / Hinglish')}</option><option value="en-IN">{t('English (India)','अंग्रेज़ी (भारत)','English (India)')}</option></select></label>;
  const microphone = <button type="button" className="voice-counter-mic" aria-pressed={listening} disabled={!active || busy || !online || batchOpen || voiceAvailable===false} onClick={()=>listening ? stopListening() : listen()}>{listening ? t('⏹ Listening… Stop','⏹ सुन रहे हैं… रोकें','⏹ Sun rahe hain… Rokein') : t('🎙 Tap and speak','🎙 यहाँ दबाकर बोलें','🎙 Yahan dabakar bolein')}</button>;
  const photoInput = <ProductPhotoInput disabled={!active || busy || listening || batchOpen} onError={message=>{if(activeRef.current&&mounted.current)setError(message);}} onPhoto={data => { if(!activeRef.current||!mounted.current)return; setImage(data); setError(''); pending.current = null; setPreview(null); }} />;
  const photoStatus = image && <p role="status">{t('Photo selected. Press Preview below.','फोटो चुनी गई है। नीचे देखें दबाएँ।','Photo chun li hai. Neeche Preview dabayein.')} <button type="button" className="btn" disabled={!active || busy || listening || batchOpen} onClick={() => { setImage(undefined); pending.current = null; setPreview(null); }}>{t('Remove photo','फोटो हटाएँ','Photo hatayein')}</button></p>;
  const privacyNote = <p className="muted">{t('Photos and complex requests are sent to the configured AI provider. Voice may use your browser’s speech service.','फोटो और जटिल अनुरोध आपके चुने हुए AI प्रदाता को भेजे जाते हैं। आवाज़ के लिए ब्राउज़र की सेवा इस्तेमाल हो सकती है।','Photos aur complex requests chune hue AI provider ko bheji jaati hain. Voice ke liye browser ki speech service istemal ho sakti hai.')}</p>;
  const guidance = <label className="voice-counter-guidance"><input type="checkbox" checked={audioHelp} onChange={e=>{setAudioHelp(e.target.checked);if(!e.target.checked)window.speechSynthesis?.cancel();}} />{t('Spoken guidance','बोलकर मदद करें','Bolkar madad karein')}</label>;
  const photoToggle = <button type="button" className="btn voice-photo-toggle" aria-expanded={photoOpen} aria-controls={photoPanelId} disabled={!active||busy||listening||batchOpen} onClick={()=>setPhotoOpen(open=>!open)}>{image ? t('📷 Photo ready','📷 फोटो तैयार','📷 Photo taiyar') : t('📷 Photo','📷 फोटो','📷 Photo')}</button>;
  const showTypingPanel = showTextFallback && (mode === 'bill' || !photoOpen);
  const showTranscript = !showTextFallback && text.trim() && (mode === 'bill' || !photoOpen);
  return <section className={`card inline-form-panel voice-counter ${mode === 'bill' ? 'voice-counter--bill' : styles.productCard}`} hidden={!active} aria-label={t('AI assistant','AI सहायक','AI madad')}>
    <div className="voice-counter-head">
      <div>
        <h2>{mode === 'bill' ? t('🧾 Make a bill','🧾 बिल बनाएँ','🧾 Bill banayein') : t('📦 Add stock','📦 माल जोड़ें','📦 Maal jodein')}</h2>
        <p>{t('Speak → Check → Save','बोलिए → जाँचिए → सेव कीजिए','Boliye → Check karein → Save karein')}</p>
      </div>
      {languageControl}
    </div>
    {!online && <p role="alert">{t('Internet is disconnected. AI and saving through this assistant need a connection.','इंटरनेट बंद है। AI और इस सहायक से सेव करने के लिए इंटरनेट चाहिए।','Internet band hai. AI aur is assistant se save karne ke liye internet chahiye.')}</p>}
    <div className="voice-counter-input-row">
      {microphone}
      {mode === 'bill' ? photoToggle : <div className={styles.productActions}>
        <button type="button" className="btn voice-photo-toggle" aria-expanded={showTypingPanel} aria-controls={typingPanelId} disabled={!active||busy||batchOpen} onClick={()=>showTypingPanel ? setShowTextFallback(false) : showTyping()}>{t('⌨ Type','⌨ लिखें','⌨ Likhein')}</button>
        {photoToggle}
      </div>}
    </div>
    {photoOpen && active && <div id={photoPanelId} className="voice-photo-panel">
      {mode === 'product' && <p>{t('Photograph a list of up to 30 products with prices. Review each row before saving.','कीमतों सहित अधिकतम 30 उत्पादों की सूची की फोटो लें। सेव करने से पहले हर पंक्ति जाँचें।','Prices ke saath 30 tak products ki list ki photo lein. Save karne se pehle har line check karein.')}</p>}
      {photoInput}{photoStatus}{privacyNote}
      <button type="button" className="btn" disabled={previewDisabled || (mode === 'product' && !image)} onClick={()=>void draft()}>{t('Preview','देखें','Preview dekhein')}</button>
    </div>}
    {showTypingPanel&&<div id={typingPanelId} className="voice-text-fallback">
      <p role="status">{voiceAvailable===false?t('Voice is unavailable in this browser. Type your instructions below; you can still preview and check the draft.','इस ब्राउज़र में आवाज़ उपलब्ध नहीं है। नीचे निर्देश लिखें; ड्राफ्ट बनाकर जाँच सकते हैं।','Is browser mein voice available nahi hai. Neeche instructions likhein; draft banakar check kar sakte hain.'):t('Type or edit your instructions below, then preview. You can also try the microphone again.','नीचे निर्देश लिखें या सुधारें, फिर देखें दबाएँ। माइक्रोफ़ोन से फिर कोशिश भी कर सकते हैं।','Neeche instructions likhein ya sudharein, phir Preview dabayein. Microphone se phir try bhi kar sakte hain.')} {t('Your keyboard’s microphone can also dictate into this box.','कीबोर्ड के माइक्रोफ़ोन से भी इस बॉक्स में बोलकर लिख सकते हैं।','Keyboard ke microphone se bhi is box mein bolkar likh sakte hain.')}</p>
      {instructionsField}
      {mode === 'product' && privacyNote}
      <button type="button" className="btn btn-primary" disabled={previewDisabled || (mode === 'product' && !text.trim())} onClick={()=>void draft(text, mode === 'product' ? null : image)}>{t('Preview instructions','निर्देश का ड्राफ्ट देखें','Instructions ka preview dekhein')}</button>
    </div>}
    {showTranscript && <div className="voice-counter-transcript">{instructionsField}<button type="button" className="btn" disabled={previewDisabled} onClick={()=>void draft(text, mode === 'product' ? null : image)}>{t('Update preview','ड्राफ्ट अपडेट करें','Preview update karein')}</button></div>}
    <p>{mode==='product' ? t('For example: Add twenty biscuit packets, ten rupees per packet.','जैसे: बीस पैकेट बिस्कुट जोड़ो, एक पैकेट दस रुपये।','Jaise: bees packet biscuit jodo, ek packet das rupaye.') : t('For example: Make a bill for two kilos of flour and one bottle of oil.','जैसे: दो किलो आटा और एक बोतल तेल का बिल बनाओ।','Jaise: do kilo aata aur ek bottle tel ka bill banao.')}</p>
    {guidance}
    {error && <div className="form-error" role="alert">{error}</div>}
    {saved && <p role="status">{saved}</p>}
    {batchOpen && preview && <ProductBatchReview products={preview.products as Record<string,unknown>[]} unresolved={Array.isArray(preview.unresolved) ? preview.unresolved as string[] : []} onSaved={onBatchSaved} onClose={() => { pending.current = null; setPreview(null); setImage(undefined); setText(''); }} />}
    {preview && !batchOpen && <div aria-label={t('Review draft','ड्राफ्ट जाँचें','Draft check karein')} aria-live="polite">
      <h3>{t('Is this correct?','क्या यह सही है?','Kya yeh sahi hai?')}</h3>
      {mode==='bill'&&missingNames.length>0&&<div className="missing-products-panel">
        <p>{t('Not in your catalog. Add these products before saving the complete bill.','ये सामान सूची में नहीं हैं। पूरा बिल सेव करने से पहले इन्हें जोड़ें।','Yeh products catalog mein nahi hain. Poora bill save karne se pehle inhein jodein.')}</p>
        {missingNames.map(name=><div className="billing-search-result" key={name}><strong>{name}</strong><button type="button" className="btn btn-primary" disabled={busy||listening||!online||!active} onClick={()=>setAddingMissing(name)}>{t('Add product','सामान जोड़ें','Product jodein')}</button></div>)}
        {addingMissing&&active&&<BillingQuickAdd key={addingMissing} barcodeDraft={{name:addingMissing,barcode:'',nonce:0}} minimumStock={missingQuantity} disabled={!online||listening}
          onClose={()=>setAddingMissing(null)}
          onBusyChange={value=>{inFlight.current=value;operation.current=value?'product':null;updateBusy(value);}}
          onProduct={product=>{
            onCatalogProduct?.(product);
            if(!mounted.current||!pending.current)return;
            const next={...pending.current,items:[...(Array.isArray(pending.current.items)?pending.current.items:[]),{product,quantity:missingQuantity}],missingProducts:missingProducts.filter(item=>item.name!==addingMissing)};
            pending.current=next;setPreview(next);setAddingMissing(null);setError('');
            readPreview(next);
          }}/ >}
      </div>}
      <button type="button" className="btn" disabled={!!reviewError||busy||listening||invalidPriceCount>0} onClick={()=>{try{readPreview(preview);}catch(e){setError(e instanceof Error?e.message:t('Please check details.','कृपया जानकारी जाँचें।','Jaankari check karein.'));}}}>{t('🔊 Listen again','🔊 फिर सुनें','🔊 Phir sunein')}</button>
      {mode === 'product' ? <p>{String(preview.name)} · {preview.selling_price == null ? t('Price missing — enter manually','कीमत नहीं मिली — खुद भरें','Price nahi mila — khud bharein') : `₹${Number(preview.selling_price).toFixed(2)}`}</p>
        : <><ul>{(preview.items as BillPreviewItem[]).map((item,index) => <li key={`${item.product.id}:${index}`} style={{marginBlock:'0.75rem'}}><strong>{item.product.name}</strong> × {item.quantity}
          {editableItemPrices ? <BillPriceInput name={item.product.name} language={uiLanguage} value={Number(item.unitPrice ?? item.product.selling_price)} disabled={!active||busy||listening} onChange={price=>editBillPrice(index,price)} onValidityChange={valid=>setPriceValidity(index,valid)}/>
            : <> · ₹{Number(item.unitPrice ?? item.product.selling_price).toFixed(2)} {t('each','प्रति इकाई','prati unit')}</>}
        </li>)}</ul>{editableItemPrices&&<p className="muted">{t('Changed prices apply to this bill only.','बदली हुई कीमतें केवल इस बिल पर लागू होंगी।','Badle hue prices sirf is bill par lagenge.')}</p>}</>}
      {mode === 'product' && onConfirm && <fieldset disabled={busy} style={{border:0,padding:0}}>
        <label>{t('Name','नाम','Naam')}<input className="input" value={String(preview.name ?? '')} onChange={e=>editPreview('name',e.target.value)} /></label>
        <label>{t('Price per unit (₹)','प्रति इकाई कीमत (₹)','Har unit ka price (₹)')}<input className="input" type="number" min="0" step="0.01" value={preview.selling_price == null ? '' : Number(preview.selling_price)} onChange={e=>editPreview('selling_price',e.target.value === '' ? null : Number(e.target.value))} /></label>
        <label>{t('Opening stock','शुरुआती स्टॉक','Shuru ka stock')}<input className="input" type="number" min="0" step="0.001" value={Number(preview.stock ?? 0)} onChange={e=>editPreview('stock',Number(e.target.value))} /></label>
        <label>{t('Unit','इकाई','Unit')}<input className="input" value={String(preview.unit ?? 'pcs')} onChange={e=>editPreview('unit',e.target.value)} /></label>
        <label>{t('GST %','GST %','GST %')}<input className="input" type="number" min="0" max="100" value={Number(preview.tax_rate ?? 0)} onChange={e=>editPreview('tax_rate',Number(e.target.value))} /></label>
        <label><input type="checkbox" checked={Boolean(preview.tax_inclusive)} onChange={e=>editPreview('tax_inclusive',e.target.checked)} />{t('Price includes GST','कीमत में GST शामिल है','Price mein GST shaamil hai')}</label>
      </fieldset>}
      {billReview&&<div className="card"><strong>{t('Total','कुल','Kul')} ₹{billReview.total.toFixed(2)}</strong><p>{billReview.text}</p></div>}{reviewError&&<p role="alert" className="form-error">{reviewError}</p>}
      <p>{reviewContext || t('Check the price per unit, stock and tax before saving.','सेव करने से पहले प्रति इकाई कीमत, स्टॉक और टैक्स जाँचें।','Save karne se pehle har unit ka price, stock aur tax check karein.')}</p>
      {onConfirm && (mode === 'bill' ? <>
        {printTargetLabel && <p className="muted">{t('Print to','प्रिंटर','Printer')}: {printTargetLabel}</p>}
        <div className="billing-save-actions">
          <button type="button" className="btn" disabled={saveDisabled} onClick={()=>void confirm()}>{t('Save Only','केवल सेव करें','Sirf save karein')}</button>
          <button type="button" className="btn btn-primary" disabled={saveDisabled} onClick={()=>void confirm(true)}>{t('Save & Print','सेव और प्रिंट करें','Save aur print karein')}</button>
        </div>
      </> : <button type="button" className="btn btn-primary voice-counter-save" disabled={saveDisabled || preview.selling_price == null || !String(preview.name??'').trim()} onClick={()=>void confirm()}>{busy ? t('Saving…','सेव हो रहा है…','Save ho raha hai…') : confirmLabel ?? t('✓ Confirm & save product','✓ सही है, माल सेव करें','✓ Sahi hai, maal save karein')}</button>)}
      <button type="button" className="btn" disabled={busy || listening || missingProducts.length>0 || invalidPriceCount>0} onClick={applyDraft}>{t('✎ Edit details','✎ सुधारें','✎ Sudharein')}</button>
      <button type="button" className="btn" disabled={busy} onClick={() => { pending.current = null; setPreview(null); clearPriceValidity(); }}>{t('Discard draft','रद्द करें','Radd karein')}</button>
    </div>}
    {busy && <p role="status">{t('Please wait…','थोड़ा रुकिए…','Thoda rukiye…')}</p>}
  </section>;
}
