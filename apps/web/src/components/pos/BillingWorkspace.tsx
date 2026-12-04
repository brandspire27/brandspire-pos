'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useRouter } from 'next/navigation';
import OwnerShell from '@/components/pos/OwnerShell';
import StaffShell from '@/components/pos/StaffShell';
import WorkspaceLoader from '@/components/pos/WorkspaceLoader';
import PosAssist from '@/components/pos/PosAssist';
import CheckoutCustomer, { type CustomerDetails } from '@/components/pos/CheckoutCustomer';
import CameraBarcodeScanner from '@/components/pos/CameraBarcodeScanner';
import { lookupBarcodeName } from '@/lib/barcode-lookup';
import { connectSc03Printer, prepareSc03Printer, queueSc03Print, supportsSc03Printing } from '@/lib/sc03-printer';
import BillingQuickAdd from '@/components/pos/BillingQuickAdd';
import { formatINR, getCurrentOrganization, isSubscriptionUsable, type CurrentOrganization } from '@/lib/pos';
import { createInvoice, getBillingPolicy, listCustomers, listProducts } from '@/lib/pos-api';
import { posText } from '@/lib/pos-i18n';
import { uiText } from '@/lib/pos-language';
import { getFirebaseAuth } from '@/lib/firebase';
import { clearRecovery, readRecovery, recoveryKey, saveRecovery, type BillingRecovery } from '@/lib/billing-recovery';
import { readOfflineWorkspace,clearOfflineWorkspace } from '@/lib/offline-workspace';
import { pendingBills,queueBill } from '@/lib/offline-bill';
import PendingOfflineBill from './PendingOfflineBill';
import { mergeVoiceBill,voiceBillReview } from '@/lib/voice-bill-review';
import QuantityInput from './QuantityInput';
import BillPriceInput from './BillPriceInput';
import { billUnitPrice, billItemInput } from '@/lib/billing-price';
import { readPrinterPreferences, savePrinterPreferences } from '@/lib/printer-preferences';
import { prepareBillSubmission, originalBillInput, canReleaseBillSubmission, type PendingBillSubmission } from '@/lib/bill-submission';
import { billingQuantity } from '@/lib/billing-quantity';

type Product={id:string;name:string;sku:string|null;barcode:string|null;selling_price:number;tax_rate:number;tax_inclusive:boolean;stock:number;unit:string};
type Customer={id:string;name:string;phone:string|null};
type CartItem=Product&{quantity:number;unitPrice?:number};
type Props={portal:'owner'|'staff'};
const dismissedDraftNotice = 'brandspire.billing.dismissedDraftNotice';
type BillingPolicy={allowStaffDiscount:boolean;staffDiscountLimit:number;defaultPayment:string;serviceCharges?:boolean;editableItemPrices?:boolean};

function mergeProducts(...lists:Product[][]){
  const byId=new Map<string,Product>();
  for(const list of lists)for(const product of list)byId.set(product.id,product);
  return [...byId.values()];
}

function productMatchRank(product:Product,search:string){
  const [name,sku,barcode]=[product.name,product.sku,product.barcode].map(value=>String(value??'').toLowerCase());
  if(sku===search||barcode===search)return 0;
  if(name===search)return 1;
  if(name.startsWith(search)||sku.startsWith(search)||barcode.startsWith(search))return 2;
  return name.includes(search)||sku.includes(search)||barcode.includes(search)?3:-1;
}

export default function BillingWorkspace({portal}:Props){
  const router=useRouter();
  const [billingMode,setBillingMode]=useState<'manual'|'ai'>('manual');
  const [aiOpened,setAiOpened]=useState(false);
  const [assistantBusy,setAssistantBusy]=useState(false);
  const [online,setOnline]=useState(true);
  const [offlineLoaded,setOfflineLoaded]=useState(false);
  const [offlineNotice,setOfflineNotice]=useState('');
  useEffect(()=>{const refresh=()=>setOnline(navigator.onLine);refresh();window.addEventListener('online',refresh);window.addEventListener('offline',refresh);return()=>{window.removeEventListener('online',refresh);window.removeEventListener('offline',refresh);};},[]);
  const[org,setOrg]=useState<CurrentOrganization|null>(null);
  const language=org?.preferredLanguage??'en';
  const tr=(en:string,hi:string,hinglish:string)=>uiText(language,en,hi,hinglish);
  const[products,setProducts]=useState<Product[]>([]);
  const[remoteSearch,setRemoteSearch]=useState<{query:string;products:Product[];failed?:boolean}|null>(null);
  const[customers,setCustomers]=useState<Customer[]>([]);
  const[cart,setCart]=useState<CartItem[]>([]);
  const[query,setQuery]=useState('');
  const[invalidPrices,setInvalidPrices]=useState<Record<string,boolean>>({});
  const hasInvalidPrices=cart.some(item=>invalidPrices[item.id]);
  function priceValidity(id:string,valid:boolean){setInvalidPrices(current=>{
    if(Boolean(current[id])===!valid)return current;
    const next={...current};if(valid)delete next[id];else next[id]=true;return next;
  });}
  function setItemPrice(id:string,unitPrice:number){
    if(submitting.current)return;
    setCart(current=>current.map(item=>item.id===id?{...item,unitPrice}:item));
  }
  const productSearch=useRef<HTMLInputElement>(null);
  const[customerId,setCustomerId]=useState('');
  const [customerDetails,setCustomerDetails]=useState<CustomerDetails>({name:'',phone:''});
  const updateCustomerDetails=useCallback((value:CustomerDetails)=>{
    setCustomerDetails(value);
    if(value.name.trim()||value.phone.trim())setCustomerId('');
  },[]);
  const [selectedPrinter,setPrintTarget]=useState<'sc03'|'system'>('system');
  const [bluetoothPrinting,setBluetoothPrinting]=useState(false);
  const printTarget=bluetoothPrinting?selectedPrinter:'system';
  const [barcodeDraft,setBarcodeDraft]=useState<{barcode:string;name:string;nonce:number}>();
  const [scanNotice,setScanNotice]=useState('');
  const scanBusy=useRef(false);
  const draftGeneration=useRef(0);
  const renderedGeneration=draftGeneration.current;
  const[discountType,setDiscountType]=useState<'PERCENT'|'FLAT'>('PERCENT');
  const[discountValue,setDiscountValue]=useState('0');
  const [serviceCharge,setServiceCharge]=useState('0');
  const [serviceChargeTaxRate,setServiceChargeTaxRate]=useState('0');
  const [quickAddBusy,setQuickAddBusy]=useState(false);
  const[paymentMethod,setPaymentMethod]=useState('CASH');
  const[amountPaid,setAmountPaid]=useState('');
  const[policy,setPolicy]=useState<BillingPolicy>({allowStaffDiscount:false,staffDiscountLimit:0,defaultPayment:'CASH'});
  const[creating,setCreating]=useState(false);
  const pendingInvoice=useRef<PendingBillSubmission|null>(null);
  const submitting=useRef(false);
  const workspaceUid=useRef<string|null>(null);
  const[error,setError]=useState('');
  const[printerNotice,setPrinterNotice]=useState('');
  const[success,setSuccess]=useState<{id:string;invoiceNumber:string;total:number}|null>(null);
  const [recovery,setRecovery]=useState<BillingRecovery|null>(null);
  const [draftNoticeHidden,setDraftNoticeHidden]=useState(false);
  const draftNoticeToken=useRef<string|null>(null);
  const [recoveryReady,setRecoveryReady]=useState(false);
  const [storageError,setStorageError]=useState('');
  const recoveryStorageKey=useRef<string|null>(null);
  useEffect(()=>{
    const supported=supportsSc03Printing();
    setPrintTarget(readPrinterPreferences().target);
    setBluetoothPrinting(supported);
    if(!supported)return;
    let active=true;
    void prepareSc03Printer().catch(reason=>{
      if(active)setPrinterNotice(reason instanceof Error?reason.message:tr('Saved printer could not be restored. Select it once using Bluetooth.','सेव किया प्रिंटर वापस नहीं जुड़ा। Bluetooth से एक बार चुनें।','Saved printer restore nahi ho saka. Bluetooth se ek baar chunein.'));
    });
    return()=>{active=false;};
  },[language]);
  const snapshot=():BillingRecovery=>({version:1,savedAt:Date.now(),cart,customerId,customerDetails,discountType,discountValue,serviceCharge,serviceChargeTaxRate,paymentMethod,amountPaid,pendingInvoice:pendingInvoice.current});
  useEffect(()=>{
    if(!org)return;
    const user=getFirebaseAuth().currentUser;
    if(!user)return;
    const key=recoveryKey(user.uid,org.organizationId);recoveryStorageKey.current=key;
    try{
      const saved=readRecovery(key);
      if(saved&&(saved.cart.length||saved.customerDetails?.name||saved.customerDetails?.phone)){
        const lastSignIn = user.metadata.lastSignInTime;
        draftNoticeToken.current = lastSignIn ? JSON.stringify([key, lastSignIn, saved.savedAt]) : null;
        let dismissed = false;
        try { dismissed = !!draftNoticeToken.current && sessionStorage.getItem(dismissedDraftNotice) === draftNoticeToken.current; }
        catch { /* The notice can still be hidden for the current page. */ }
        setDraftNoticeHidden(dismissed);
        setRecovery(saved);
        return;
      }
      setRecoveryReady(true);
    }
    catch{setStorageError(tr("Device storage could not be read. Keep this page open until your bill is saved.","डिवाइस स्टोरेज नहीं खुला। बिल सेव होने तक यह पेज खुला रखें।","Device storage nahi khula. Bill save hone tak yeh page khula rakhein."));}
  },[org]);
  useEffect(()=>{
    if(!recoveryReady||!recoveryStorageKey.current)return;
    try{saveRecovery(recoveryStorageKey.current,snapshot());setStorageError('');}
    catch{setStorageError(tr("Draft could not be saved on this device. Do not close this page.","अधूरा बिल डिवाइस पर सेव नहीं हुआ। यह पेज बंद न करें।","Adhoora bill device par save nahi hua. Yeh page band na karein."));}
  },[cart,customerId,customerDetails,discountType,discountValue,serviceCharge,serviceChargeTaxRate,paymentMethod,amountPaid,recoveryReady]);
  function setDraftNoticeDismissed(hidden:boolean) {
    setDraftNoticeHidden(hidden);
    const token = draftNoticeToken.current;
    if (!token) return;
    try {
      if (hidden) sessionStorage.setItem(dismissedDraftNotice, token);
      else if (sessionStorage.getItem(dismissedDraftNotice) === token) sessionStorage.removeItem(dismissedDraftNotice);
    } catch { /* Hiding a notice never changes saved billing data. */ }
  }
  function restoreDraft(){
    if(!recovery)return;
    setDraftNoticeDismissed(false);
    draftGeneration.current++;
    setCart(recovery.cart as CartItem[]);setCustomerId(recovery.customerId);setCustomerDetails(recovery.customerDetails??{name:'',phone:''});setDiscountType(recovery.discountType);setDiscountValue(recovery.discountValue);setServiceCharge(recovery.serviceCharge??'0');setServiceChargeTaxRate(recovery.serviceChargeTaxRate??'0');setPaymentMethod(recovery.paymentMethod);setAmountPaid(recovery.amountPaid);pendingInvoice.current=recovery.pendingInvoice;
    setRecovery(null);setRecoveryReady(true);
  }

  useEffect(()=>{
    async function load(){
      try {
      const auth=getFirebaseAuth();await auth.authStateReady();
      const uid=auth.currentUser?.uid;
      workspaceUid.current=uid??null;
      if(!navigator.onLine){
        const saved=uid?readOfflineWorkspace(uid,portal):null;
        if(!saved)throw new Error('Offline billing is not ready for this login. Reconnect and open Offline billing setup on your Dashboard.');
        setOrg(saved.organization);setProducts(saved.products as unknown as Product[]);setCustomers(saved.customers as unknown as Customer[]);setPolicy(saved.policy);setPaymentMethod('CASH');setOfflineLoaded(true);
        setOfflineNotice(`${uiText(saved.organization.preferredLanguage,'Offline catalog','ऑफलाइन सूची','Offline list')}: ${new Date(saved.savedAt).toLocaleString()}. ${uiText(saved.organization.preferredLanguage,'Only saved products and customers are available.','केवल सेव किए प्रोडक्ट और ग्राहक उपलब्ध हैं।','Sirf save kiye products aur customers available hain.')}`);return;
      }
      const current=await getCurrentOrganization();
      const expected=portal==='owner'?'OWNER':'STAFF';
      if(!current){
        if(uid)clearOfflineWorkspace(uid);
        return router.replace('/auth/login');
      }
      if(current.role!==expected){
        if(uid)clearOfflineWorkspace(uid,portal);
        return router.replace(current.role==='OWNER'?'/owner/billing':'/staff/billing');
      }
      if(!isSubscriptionUsable(current.subscriptionStatus,current.endsAt)){
        if(uid)clearOfflineWorkspace(uid);
        return router.replace(current.role==='OWNER'?'/owner':'/staff');
      }
      if(uid){
        const prepared=readOfflineWorkspace(uid,portal);
        if(prepared&&prepared.organization.organizationId!==current.organizationId)clearOfflineWorkspace(uid,portal);
        clearOfflineWorkspace(uid,portal==='owner'?'staff':'owner');
      }
      setOrg(current);
      try {
        const [productResult, customerResult, settingsResult] = await Promise.all([
          listProducts('', true, 250), listCustomers('', true, 400), getBillingPolicy()
        ]);
        setProducts(productResult.data as unknown as Product[]);
        setCustomers(customerResult.data as unknown as Customer[]);
        const next = settingsResult.data;
        setPolicy(next); setPaymentMethod(next.defaultPayment);
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : tr("Could not load products and customers.","प्रोडक्ट और ग्राहक नहीं खुल सके।","Products aur customers nahi khul sake."));
      }
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : tr("Could not load your workspace.","आपकी दुकान नहीं खुल सकी।","Aapki dukaan nahi khul saki."));
      }
    }
    load();
  },[portal,router]);

  const searchText=query.trim();
  const searchOnline=!!org&&online&&!offlineLoaded&&!!searchText;
  const remoteMatches=searchOnline&&remoteSearch?.query===searchText?remoteSearch:null;
  const catalogBusy=searchOnline&&!remoteMatches;

  useEffect(()=>{
    if(!searchOnline)return;
    let active=true;
    const timer=window.setTimeout(async()=>{
      try {
        const result=await listProducts(searchText,true,50);
        if(active)setRemoteSearch({query:searchText,products:result.data as unknown as Product[]});
      } catch {
        if(active)setRemoteSearch({query:searchText,products:[],failed:true});
      }
    },240);
    return()=>{active=false;window.clearTimeout(timer);};
  },[searchText,searchOnline]);

  const filteredProducts=useMemo(()=>{
    if(!searchText)return [];
    const search=searchText.toLowerCase();
    return mergeProducts(products,remoteMatches?.products??[])
      .map(product=>({product,rank:productMatchRank(product,search)}))
      .filter(match=>match.rank>=0)
      .sort((a,b)=>a.rank-b.rank||a.product.name.localeCompare(b.product.name,undefined,{numeric:true}))
      .slice(0,50)
      .map(match=>match.product);
  },[products,remoteMatches,searchText]);

  function changeProductQuery(value:string){
    if(value.trim()!==searchText)setRemoteSearch(null);
    setQuery(value);
    setScanNotice('');
  }

  const effectiveDiscount=portal==='staff'?(policy.allowStaffDiscount?Math.min(Number(discountValue||0),policy.staffDiscountLimit):0):Number(discountValue||0);
  const effectiveType=portal==='staff'?'PERCENT':discountType;
  const estimated=useMemo(()=>{
    let base=0,tax=0;
    for(const item of cart){
      const gross=billUnitPrice(item)*item.quantity;const rate=Number(item.tax_rate)/100;
      if(item.tax_inclusive&&rate>0){const taxable=gross/(1+rate);base+=taxable;tax+=gross-taxable;}else{base+=gross;tax+=gross*rate;}
    }
    const rawDiscount=effectiveType==='PERCENT'?base*Math.min(Math.max(effectiveDiscount,0),100)/100:Math.min(Math.max(effectiveDiscount,0),base);
    const ratio=base>0?(base-rawDiscount)/base:1;
    const charge=Math.round(Number(serviceCharge||0)*100)/100, chargeTax=charge*Number(serviceChargeTaxRate||0)/100;
    return{base,discount:rawDiscount,serviceCharge:charge,tax:tax*ratio+chargeTax,total:(base-rawDiscount)+tax*ratio+charge+chargeTax};
  },[cart,effectiveDiscount,effectiveType,serviceCharge,serviceChargeTaxRate]);

  function addProduct(product:Product){
    if(submitting.current||Number(product.stock)<=0)return;
    setSuccess(null);
    setCart(current=>{
      const existing=current.find(item=>item.id===product.id);
      if(existing)return current.map(item=>item.id===product.id?{...item,quantity:Math.min(item.quantity+1,Number(product.stock))}:item);
      return[...current,{...product,quantity:Math.min(1,Number(product.stock))}];
    });
    setQuery('');setRemoteSearch(null);
  }

  function setQuantity(productId:string,quantity:number){
    if(submitting.current)return;
    setCart(current=>current.map(item=>{
      if(item.id!==productId)return item;
      const next=billingQuantity(quantity,Number(item.stock));
      return next===null?item:{...item,quantity:next};
    }));
  }

  async function scannedBarcode(raw:string){
    if(submitting.current||scanBusy.current)return;
    const code=raw.trim();if(!code)return;
    const generation=draftGeneration.current;
    scanBusy.current=true;setScanNotice(tr('Searching barcode…','बारकोड खोज रहे हैं…','Barcode dhoondh rahe hain…'));setError('');
    try{
      let exact=mergeProducts(products,remoteMatches?.products??[]).find(p=>p.barcode===code||p.sku===code);
      if(!exact&&online&&!offlineLoaded){
        const result=await listProducts(code,true,50);
        exact=(result.data as unknown as Product[]).find(p=>p.barcode===code||p.sku===code);
      }
      if(generation!==draftGeneration.current)return;
      if(exact){
        setProducts(current=>mergeProducts(current,[exact!]));
        if(Number(exact.stock)<=0){setScanNotice(`${exact.name}: ${tr('Out of stock. Update inventory before billing.','स्टॉक खत्म है। बिल बनाने से पहले स्टॉक अपडेट करें।','Stock khatam hai. Bill banane se pehle stock update karein.')}`);return;}
        addProduct(exact);setScanNotice(`${exact.name}: ${tr('Added to bill.','बिल में जोड़ा गया।','Bill mein joda gaya.')}`);return;
      }
      if(!online||offlineLoaded){setScanNotice(tr("Barcode is not in this device’s offline catalog. Connect to add a new product.","बारकोड इस डिवाइस की सूची में नहीं है। नया प्रोडक्ट जोड़ने के लिए इंटरनेट जोड़ें।","Barcode is device ki list mein nahi hai. Naya product jodne ke liye internet jodein."));return;}
      let name='';let source='';
      try{const found=await lookupBarcodeName(code);if(found){name=found.name;source=found.source;}}catch{/* Manual name entry remains available. */}
      if(generation!==draftGeneration.current)return;
      setBarcodeDraft({barcode:code,name,nonce:Date.now()});
      setScanNotice(name?`${tr('Suggested name','सुझाया गया नाम','Sujhaya gaya naam')} (${source}): ${name}.`:tr('Barcode captured. No online product name found.','बारकोड मिला, लेकिन ऑनलाइन प्रोडक्ट नाम नहीं मिला।','Barcode mil gaya, lekin online product name nahi mila.'));
    }catch(reason){setError(reason instanceof Error?reason.message:tr("Could not search the shop catalog. Try again before adding a new product.","दुकान की सूची नहीं खोज सके। नया प्रोडक्ट जोड़ने से पहले दोबारा कोशिश करें।","Dukaan ki list nahi khoj sake. Naya product jodne se pehle dobara koshish karein."));}
    finally{scanBusy.current=false;}
  }

  async function handleSearchKeyDown(event:KeyboardEvent<HTMLInputElement>){
    if(event.key!=='Enter'||event.nativeEvent.isComposing||submitting.current)return;
    event.preventDefault();
    const raw=searchText;
    if(!raw)return;
    if(/^\d{8,14}$/.test(raw)){await scannedBarcode(raw);return;}
    const lowered=raw.toLowerCase();
    const exact=filteredProducts.find(p=>productMatchRank(p,lowered)===0);
    if(exact){addProduct(exact);return;}
    if(!catalogBusy){
      if(filteredProducts.length===1&&!remoteMatches?.failed)addProduct(filteredProducts[0]);
      return;
    }
    const generation=draftGeneration.current;
    try {
      const result=await listProducts(raw,true,30);
      if(generation!==draftGeneration.current||productSearch.current?.value.trim()!==raw)return;
      const found=(result.data as unknown as Product[]).find(product=>productMatchRank(product,lowered)===0);
      if(found){setProducts(current=>mergeProducts(current,[found]));addProduct(found);}
    } catch (reason) {
      if(generation===draftGeneration.current&&productSearch.current?.value.trim()===raw)
        setError(reason instanceof Error?reason.message:tr("Could not search products.","प्रोडक्ट नहीं खोज सके।","Products nahi khoj sake."));
    }
  }

  async function createBill(items=cart, fromAssistant=false, printAfterSave=false, retryOriginal=false){
    if(pendingInvoice.current && pendingInvoice.current.sent!==false && !retryOriginal){
      const message=tr("Confirm the previous bill using Retry original bill first.","पहले मूल बिल दोबारा भेजकर पिछले बिल की पुष्टि करें।","Pehle Retry original bill se pichhle bill ki pushti karein.");
      setError(message);if(fromAssistant)throw new Error(message);return;
    }
    if(recovery){setDraftNoticeDismissed(false);setError(tr("Restore the saved draft before creating a new bill.","नया बिल बनाने से पहले पिछला अधूरा बिल खोलें।","Naya bill banane se pehle pichhla adhoora bill kholein."));if(fromAssistant)throw new Error(tr("Restore the saved draft first.","पहले अधूरा बिल खोलें।","Pehle adhoora bill kholein."));return;}
    if(!org||(!retryOriginal&&items.length===0)||submitting.current){if(fromAssistant)throw new Error(tr("Wait for the current bill to finish.","मौजूदा बिल पूरा होने तक रुकें।","Abhi ka bill poora hone tak rukein."));return;}
    if(hasInvalidPrices&&!retryOriginal){setError(tr('Check the item prices before saving.','सेव करने से पहले सामान की कीमत जाँचें।','Save karne se pehle item prices check karein.'));if(fromAssistant)throw new Error('Check the item prices before saving.');return;}
    submitting.current=true;
    draftGeneration.current++;
    setCreating(true);setError('');setSuccess(null);
    const paid=amountPaid===''?null:Number(amountPaid);
    const previouslyUncertain=!!pendingInvoice.current && pendingInvoice.current.sent!==false;
    let requestStarted=false;
    try {
      // Open the Bluetooth chooser from the click, before a customer lookup or save can consume activation.
      const printerReady = printAfterSave && printTarget === 'sc03' && navigator.onLine && !offlineLoaded
        ? (async () => {
            try { await connectSc03Printer(); setPrinterNotice(''); return true; }
            catch { return false; }
          })()
        : undefined;
      let input:Record<string,unknown>;
      if(retryOriginal){
        if(!pendingInvoice.current)throw new Error('No pending bill to retry.');
        if(!navigator.onLine||offlineLoaded)throw new Error(tr('Reconnect and reload to confirm the original bill.','मूल बिल की पुष्टि के लिए इंटरनेट जोड़कर पेज दोबारा खोलें।','Original bill confirm karne ke liye internet jodkar reload karein.'));
        if(!workspaceUid.current||getFirebaseAuth().currentUser?.uid!==workspaceUid.current)throw new Error('Your login changed. Reload before billing.');
        input=originalBillInput(pendingInvoice.current);
      }else{
      if(!Number.isFinite(Number(serviceCharge))||Number(serviceCharge)<0||!Number.isFinite(Number(serviceChargeTaxRate))||Number(serviceChargeTaxRate)<0||Number(serviceChargeTaxRate)>100)throw new Error(tr('Enter a valid service charge and GST rate.','सही सेवा शुल्क और GST दर भरें।','Sahi service charge aur GST rate bharein.'));
      if(Number(serviceCharge)>0&&!policy.serviceCharges)throw new Error(tr('Service charges are not available yet. Reconnect and refresh.','सेवा शुल्क अभी उपलब्ध नहीं है। इंटरनेट जोड़कर रिफ्रेश करें।','Service charges abhi available nahi hain. Internet jodkar refresh karein.'));
      if(!workspaceUid.current||getFirebaseAuth().currentUser?.uid!==workspaceUid.current)throw new Error(tr("Your login changed. Reload before billing.","आपका लॉगिन बदल गया। बिल बनाने से पहले पेज दोबारा खोलें।","Aapka login badal gaya. Bill banane se pehle page dobara kholein."));
      if(items.some(item=>item.unitPrice!==undefined)&&!policy.editableItemPrices)throw new Error(tr('Reconnect and refresh to edit bill prices.','बिल की कीमत बदलने के लिए इंटरनेट जोड़कर रिफ्रेश करें।','Bill prices edit karne ke liye reconnect aur refresh karein.'));
      const customerName=customerDetails.name.trim();
      const customerPhone=customerDetails.phone.replace(/[\s().-]/g,'');
      if(Boolean(customerName)!==Boolean(customerPhone))throw new Error(tr("Enter both the customer name and mobile number, or leave both blank for Walk-in.","ग्राहक का नाम और मोबाइल नंबर दोनों भरें, या Walk-in के लिए दोनों खाली छोड़ें।","Customer ka naam aur mobile number dono bharein, ya Walk-in ke liye dono khaali chhodein."));
      if(customerPhone&&!/^\+?\d{7,15}$/.test(customerPhone))throw new Error(tr("Check the mobile number: use 7–15 digits.","मोबाइल नंबर जाँचें: 7–15 अंक लिखें।","Mobile number check karein: 7–15 ank likhein."));
      const invoiceCustomerDetails=customerName?{name:customerName,phone:customerPhone}:undefined;
      const invoiceCustomerId=invoiceCustomerDetails?null:customerId||null;
      if(customerName){
        if(!online||offlineLoaded)throw new Error(tr("Reconnect to save a new customer. Offline bills can use a saved customer or Walk-in.","नया ग्राहक सेव करने के लिए इंटरनेट जोड़ें। ऑफलाइन बिल में सेव ग्राहक या Walk-in चुनें।","Naya customer save karne ke liye internet jodein. Offline bill mein saved customer ya Walk-in chunein."));
        const comparablePhone=(value:string|null)=>String(value??'').replace(/[\s().+-]/g,'');
        let matches=customers.filter(customer=>comparablePhone(customer.phone)===comparablePhone(customerPhone));
        if(matches.length===0){
          const result=await listCustomers(customerPhone,true,100);
          matches=(result.data as unknown as Customer[]).filter(customer=>comparablePhone(customer.phone)===comparablePhone(customerPhone));
        }
        if(matches.length>0){
          setCustomers(current=>[...matches.filter(match=>!current.some(customer=>customer.id===match.id)),...current]);
          if(matches.length>1)throw new Error(tr("Several saved customers use this mobile number. Choose one from the customer list and leave the new details blank.","कई सेव ग्राहकों का मोबाइल नंबर यह है। ग्राहक सूची से सही ग्राहक चुनें और नया विवरण खाली छोड़ें।","Is mobile number par kai saved customers hain. Customer list se sahi customer chunein aur nayi details khaali chhodein."));
          const match=matches[0];
          if(match.name.trim().toLowerCase()!==customerName.toLowerCase()){
            setCustomerId(match.id);setCustomerDetails({name:'',phone:''});
            throw new Error(tr(`This mobile number is already saved as ${match.name}. It has been selected; review the bill and save again.`,`यह मोबाइल नंबर ${match.name} के नाम से सेव है। उसे चुन लिया है; बिल जाँचकर फिर सेव करें।`,`Yeh mobile number ${match.name} ke naam se saved hai. Use select kar liya hai; bill check karke phir save karein.`));
          }
          // Keep the original typed details on retries. The API resolves an existing
          // customer, and this keeps the bill ID stable if a previous response was lost.
        }
      }
      input={
        customerId:invoiceCustomerId,
        customerDetails:invoiceCustomerDetails,
        items:items.map(billItemInput),
        discountType:effectiveType,
        discountValue:effectiveDiscount,
        ...(Number(serviceCharge||0)>0?{serviceCharge:Math.round(Number(serviceCharge)*100)/100,serviceChargeTaxRate:Number(serviceChargeTaxRate||0)}:{}),
        paymentMethod,
        amountPaid:paid
      };
      }
      pendingInvoice.current=prepareBillSubmission(pendingInvoice.current,input,()=>crypto.randomUUID());
      if(!recoveryStorageKey.current)throw new Error(tr("Device recovery is not ready. Please reload and sign in again.","डिवाइस रिकवरी तैयार नहीं है। पेज दोबारा खोलकर साइन इन करें।","Device recovery taiyar nahi hai. Page dobara kholkar sign in karein."));
      saveRecovery(recoveryStorageKey.current,{...snapshot(),cart:items,pendingInvoice:pendingInvoice.current});
      const offlineKey=recoveryStorageKey.current;
      if(!navigator.onLine||offlineLoaded){
        if(!isSubscriptionUsable(org.subscriptionStatus,org.endsAt))throw new Error(tr("Subscription expired. Reconnect to verify access.","सब्सक्रिप्शन खत्म हो गया। एक्सेस जाँचने के लिए इंटरनेट जोड़ें।","Subscription khatam ho gaya. Access check karne ke liye internet jodein."));
        const uid=getFirebaseAuth().currentUser?.uid;
        if(offlineLoaded&&(!uid||!readOfflineWorkspace(uid,portal)))throw new Error(tr("Offline access expired. Connect and reload before another sale.","ऑफलाइन एक्सेस खत्म हो गया। अगली बिक्री से पहले इंटरनेट जोड़कर पेज दोबारा खोलें।","Offline access khatam ho gaya. Agli sale se pehle internet jodkar page dobara kholein."));
        if(!['CASH','CREDIT'].includes(paymentMethod))throw new Error(tr("Offline saving supports cash or credit only. Online payments need a connection.","ऑफलाइन केवल नकद या उधार सेव कर सकते हैं। ऑनलाइन भुगतान के लिए इंटरनेट चाहिए।","Offline sirf cash ya udhaar save kar sakte hain. Online payment ke liye internet chahiye."));
        if(items.some(item=>item.quantity>Number(item.stock)))throw new Error(tr("Insufficient cached stock.","सेव की गई सूची में पर्याप्त स्टॉक नहीं है।","Save ki gayi list mein kaafi stock nahi hai."));
        await queueBill({key:offlineKey,id:pendingInvoice.current.id,createdAt:Date.now(),lines:items.map(item=>({name:item.name,quantity:item.quantity})),input:{...input,clientInvoiceId:pendingInvoice.current.id,items:items.map(billItemInput)}},Object.fromEntries(items.map(item=>[item.id,Number(item.stock)])));
        if(!fromAssistant)setAiOpened(false);
        clearRecovery(offlineKey);pendingInvoice.current=null;setCart([]);setCustomerId('');setCustomerDetails({name:'',phone:''});setDiscountValue('0');setServiceCharge('0');setServiceChargeTaxRate('0');setAmountPaid('');
        setError(tr("Bill is safe on this device. Confirmation is pending; sync when internet returns.","बिल इस डिवाइस पर सुरक्षित है। अभी पुष्टि बाकी है; इंटरनेट आने पर सिंक करें।","Bill is device par surakshit hai. Abhi confirmation baaki hai; internet aane par sync karein."));
        return;
      }
      if((await pendingBills(offlineKey)).length)throw new Error(tr("Sync pending device bills before creating an online bill so stock stays correct.","स्टॉक सही रखने के लिए ऑनलाइन बिल बनाने से पहले डिवाइस के बाकी बिल सिंक करें।","Stock sahi rakhne ke liye online bill banane se pehle device ke baaki bills sync karein."));
      const uid=getFirebaseAuth().currentUser?.uid;if(uid)clearOfflineWorkspace(uid);
      pendingInvoice.current={...pendingInvoice.current,sent:true};
      saveRecovery(recoveryStorageKey.current,{...snapshot(),cart:items,pendingInvoice:pendingInvoice.current});
      requestStarted=true;
      const response=await createInvoice({...input,clientInvoiceId:pendingInvoice.current.id});
      try{clearRecovery(recoveryStorageKey.current);}catch{setStorageError(tr("Bill saved, but the local recovery copy could not be cleared. Retry will use the same invoice ID.","बिल सेव हो गया, लेकिन डिवाइस की रिकवरी कॉपी नहीं हट सकी। दोबारा कोशिश में वही बिल आईडी उपयोग होगी।","Bill save ho gaya, lekin device ki recovery copy nahi hat saki. Dobara koshish mein wahi bill ID use hogi."));}
      pendingInvoice.current=null;
      const result=response.data;
      if(!fromAssistant)setAiOpened(false);
      setSuccess({id:result.invoice_id,invoiceNumber:result.invoice_number,total:Number(result.grand_total??estimated.total)});
      setCart([]);setCustomerId('');setCustomerDetails({name:'',phone:''});setDiscountValue('0');setServiceCharge('0');setServiceChargeTaxRate('0');setAmountPaid('');
      try {
        const refreshed=await listProducts('',true,250);
        setProducts(refreshed.data as unknown as Product[]);
      } catch { setError(tr("Bill saved successfully. Refresh the catalog before creating another bill.","बिल सेव हो गया। अगला बिल बनाने से पहले प्रोडक्ट सूची रिफ्रेश करें।","Bill save ho gaya. Agla bill banane se pehle product list refresh karein.")); }
      if (printAfterSave) {
        // Invoice already exists; a cancelled or failed print must never create another sale.
        let printQuery='autoprint=1';
        if(printTarget==='sc03'){
          if (!printerReady || !(await printerReady)) {
            setError(tr('Bill saved. The printer could not connect. Open View Receipt to retry printing.', 'बिल सेव है। प्रिंटर से कनेक्शन नहीं हुआ। दोबारा प्रिंट के लिए रसीद खोलें।', 'Bill save hai. Printer connect nahi hua. Dobara print ke liye receipt kholein.'));
            return;
          }
          try{printQuery=`autoprint=sc03&print_token=${encodeURIComponent(queueSc03Print(result.invoice_id))}`;}
          catch{setError(tr("Bill saved. Automatic print could not be prepared. Open View Receipt and tap Print SC03 once.","बिल सेव हो गया। अपने आप प्रिंट नहीं हो सका। रसीद देखें खोलकर SC03 प्रिंट एक बार दबाएँ।","Bill save ho gaya. Auto print nahi ho saka. Receipt dekhein kholkar Print SC03 ek baar dabayein."));return;}
        }
        try {
          router.push(`${portal==='owner'?'/owner':'/staff'}/invoice?id=${encodeURIComponent(result.invoice_id)}&${printQuery}`);
        } catch {
          setError(tr('Bill saved. Open View Receipt to print it.', 'बिल सेव है। प्रिंट करने के लिए रसीद खोलें।', 'Bill save hai. Print karne ke liye receipt kholein.'));
        }
      }
    } catch (reason) {
      if(canReleaseBillSubmission(previouslyUncertain,requestStarted,reason)){
        pendingInvoice.current=null;
        try{if(recoveryStorageKey.current)saveRecovery(recoveryStorageKey.current,{...snapshot(),cart:items,pendingInvoice:null});}catch{setStorageError(tr('Draft storage is unavailable. Keep this page open.','ड्राफ्ट स्टोरेज उपलब्ध नहीं है। यह पेज खुला रखें।','Draft storage available nahi hai. Yeh page khula rakhein.'));}
      }
      if(pendingInvoice.current)setCart(items);
      setError(reason instanceof Error?reason.message:tr("Bill could not be created. Please check stock/network and retry.","बिल नहीं बन सका। स्टॉक और इंटरनेट जाँचकर दोबारा कोशिश करें।","Bill nahi ban saka. Stock aur internet check karke dobara koshish karein."));
      if(fromAssistant)throw reason;
    } finally {
      setCreating(false);
      submitting.current=false;
    }
  }

  if(!org)return error?<main className="card"><p className="form-error" role="alert">{error}</p><button className="btn" onClick={()=>window.location.reload()}>Retry</button></main>:<WorkspaceLoader/>;
  const Shell=portal==='owner'?OwnerShell:StaffShell;
  const base=portal==='owner'?'/owner':'/staff';
  const t=posText(org.preferredLanguage);
  const searchStatus=org.preferredLanguage==='hi'?'पूरे कैटलॉग में खोज रहे हैं…':org.preferredLanguage==='hinglish'?'Poore catalog mein search ho raha hai…':'Searching the full catalog…';

  const customerPanel=(<section className="card billing-customer-panel" aria-labelledby="billing-customer-title">
      <div className="billing-step-heading"><span className="billing-step-index">01</span><div><h2 id="billing-customer-title">{tr('Customer details','ग्राहक का विवरण','Customer details')}</h2><p>{tr('Optional — choose a saved customer or enter a new name and mobile number.','वैकल्पिक — सेव ग्राहक चुनें या नया नाम और मोबाइल नंबर भरें।','Optional — saved customer chunein ya naya naam aur mobile number bharein.')}</p></div></div>
      <div className="billing-customer-layout">
        <div className="field"><label htmlFor="billing-customer-select">{t.customer}</label><select id="billing-customer-select" className="select" value={customerId} onChange={event=>{setCustomerId(event.target.value);if(event.target.value)setCustomerDetails({name:'',phone:''});}}><option value="">{t.walkInCustomer}</option>{customers.map(customer=><option key={customer.id} value={customer.id}>{customer.name}{customer.phone?` · ${customer.phone}`:''}</option>)}</select></div>
        <CheckoutCustomer value={customerDetails} onChange={updateCustomerDetails} disabled={creating} offline={!online||offlineLoaded}/>
      </div>
    </section>);
  const paymentOptions=(<div className="bill-options">
          <div className="discount-row service-charge-row">
            <div className="field"><label htmlFor="bill-service-charge">{tr('Service charge (₹)','सेवा शुल्क (₹)','Service charge (₹)')}</label><input id="bill-service-charge" className="input" type="number" min="0" step="0.01" disabled={!policy.serviceCharges} value={serviceCharge} onChange={e=>setServiceCharge(e.target.value)}/></div>
            <div className="field"><label htmlFor="bill-service-tax">{tr('Service GST % (optional)','सेवा GST % (वैकल्पिक)','Service GST % (optional)')}</label><input id="bill-service-tax" className="input" type="number" min="0" max="100" step="0.01" disabled={!policy.serviceCharges} value={serviceChargeTaxRate} onChange={e=>setServiceChargeTaxRate(e.target.value)}/></div>
          </div>
          {!policy.serviceCharges&&<p className="muted">{tr('Service charges become available after the server update.','सर्वर अपडेट के बाद सेवा शुल्क उपलब्ध होगा।','Server update ke baad service charges available honge.')}</p>}

          {portal==='owner'?<div className="discount-row"><div className="field"><label>{t.discount}</label><select className="select" value={discountType} onChange={e=>setDiscountType(e.target.value as 'PERCENT'|'FLAT')}><option value="PERCENT">{t.percentage}</option><option value="FLAT">{t.flat}</option></select></div><div className="field"><label>{t.value}</label><input className="input" type="number" min="0" step="0.01" value={discountValue} onChange={e=>setDiscountValue(e.target.value)}/></div></div>:policy.allowStaffDiscount?<div className="field"><label>{t.discount} % <span className="muted">({t.ownerDiscountLimit} {policy.staffDiscountLimit}%)</span></label><input className="input" type="number" min="0" max={policy.staffDiscountLimit} step="0.5" value={discountValue} onChange={e=>setDiscountValue(e.target.value)}/></div>:<div className="staff-policy-note">{t.discountOwnerOnly}</div>}
          {portal==='staff'&&policy.editableItemPrices&&<p className="muted">{policy.allowStaffDiscount?tr(`Lower item prices and discounts share the owner's ${policy.staffDiscountLimit}% limit.`,`घटी हुई कीमत और छूट दोनों मिलकर मालिक की ${policy.staffDiscountLimit}% सीमा के अंदर होनी चाहिए।`,`Kam item price aur discount dono mila kar owner ki ${policy.staffDiscountLimit}% limit mein rehne chahiye.`):tr('Only the owner can reduce item prices or give discounts.','केवल मालिक कीमत घटा सकते हैं या छूट दे सकते हैं।','Sirf owner price ghata ya discount de sakte hain.')}</p>}
          <div className="payment-methods" aria-label={t.paymentMethod}>{['CASH','UPI','CARD','CREDIT'].map(method=><button type="button" aria-pressed={paymentMethod===method} className={paymentMethod===method?'active':''} key={method} onClick={()=>setPaymentMethod(method)}>{method==='CASH'?tr('Cash','नकद','Cash'):method==='CREDIT'?tr('Credit','उधार','Udhaar'):method==='CARD'?tr('Card','कार्ड','Card'):method}</button>)}</div>
          <div className="field"><label>{t.amountPaid} <span className="muted">({t.amountPaidHint})</span></label><input className="input" type="number" inputMode="decimal" min="0" step="0.01" placeholder={paymentMethod==='CREDIT'?'0':estimated.total.toFixed(2)} value={amountPaid} onChange={e=>setAmountPaid(e.target.value)}/></div>
        </div>);
  const printerOptions=(<><div className="field"><label htmlFor="billing-printer">{tr('Print to','प्रिंटर चुनें','Printer chunein')}</label><select id="billing-printer" className="select" value={printTarget} onChange={e=>{const target=e.target.value as 'sc03'|'system';setPrintTarget(target);savePrinterPreferences({target});}}>{bluetoothPrinting&&<option value="sc03">{tr('SC03h Bluetooth mini printer','SC03h ब्लूटूथ मिनी प्रिंटर','SC03h Bluetooth mini printer')}</option>}<option value="system">{tr('System printer / PDF','सिस्टम प्रिंटर / PDF','System printer / PDF')}</option></select>{!bluetoothPrinting&&<small className="muted">{tr('Direct Bluetooth is unavailable in this browser. Use system printing or save a PDF.','इस ब्राउज़र में सीधे Bluetooth प्रिंट उपलब्ध नहीं है। सिस्टम प्रिंट या PDF चुनें।','Is browser mein direct Bluetooth print available nahi hai. System print ya PDF use karein.')}</small>}</div>
        {printerNotice&&<p role="status">{printerNotice}</p>}
        <div className="billing-print-guide"><span className="billing-print-guide-mark" aria-hidden="true">i</span><p><strong>{tr('Quick print guide','प्रिंट करने का तरीका','Print karne ka tareeka')}</strong><br/>{tr('Choose SC03 for direct Bluetooth printing or System/PDF for the browser dialog. Save & Print stores the bill first; if printing is interrupted, reopen the receipt instead of creating the bill again.','सीधे Bluetooth प्रिंट के लिए SC03 या ब्राउज़र डायलॉग के लिए System/PDF चुनें। Save & Print पहले बिल सेव करता है; प्रिंट रुकने पर नया बिल बनाने के बजाय रसीद फिर खोलें।','Direct Bluetooth print ke liye SC03 ya browser dialog ke liye System/PDF chunein. Save & Print pehle bill save karta hai; print ruk jaaye to naya bill banane ke bajay receipt dobara kholein.')}</p></div></>);

  return <Shell businessName={org.organizationName} language={org.preferredLanguage}>
    <fieldset disabled={creating||quickAddBusy} style={{border:0,padding:0,margin:0,minWidth:0}}>
    <div className="content-head pos-page-head billing-mode-header">
      <div><h1>{billingMode==='manual'?(portal==='staff'?t.counterStaffTitle:t.counterOwnerTitle):tr('AI billing','AI बिलिंग','AI billing')}</h1></div>
      <div className="billing-header-actions">
        <a className="btn billing-printer-setup" href={`/printer-test?lang=${language}&portal=${portal}`}
          aria-disabled={creating||assistantBusy||quickAddBusy}
          onClick={event=>{if(creating||submitting.current||assistantBusy||quickAddBusy)event.preventDefault();}}>
          {tr('Printer setup & test','प्रिंटर सेटअप और जाँच','Printer setup aur test')}
        </a>
        <button type="button" className="btn billing-mode-switch" disabled={creating||assistantBusy||quickAddBusy} onClick={()=>{
        if(submitting.current||assistantBusy||quickAddBusy)return;
        draftGeneration.current++;
        setAiOpened(true);
        setBillingMode(current=>current==='manual'?'ai':'manual');
      }}>{billingMode==='manual'?tr('Switch to AI billing','AI बिलिंग खोलें','AI billing par jayein'):tr('Switch to manual billing','मैन्युअल बिलिंग खोलें','Manual billing par jayein')}</button>
      </div>
    </div>
    {(!online||offlineLoaded)&&<section className="card offline-preparation">
      <h2>{online?tr('Connection restored','इंटरनेट वापस आ गया','Internet wapas aa gaya'):tr('You are offline','इंटरनेट बंद है','Internet band hai')}</h2>
      {offlineNotice&&<p role="status">{offlineNotice}</p>}
      {online&&<button type="button" className="btn" onClick={()=>window.location.reload()}>{tr('Reload billing','बिलिंग दोबारा खोलें','Billing dobara kholein')}</button>}
      {!online&&<p>{tr('Cash and credit bills stay on this device until you sync.','सिंक करने तक नकद और उधार बिल इस डिवाइस पर रहेंगे।','Sync karne tak cash aur udhaar bills is device par rahenge.')}</p>}
    </section>}
    <PendingOfflineBill organizationId={org.organizationId} onSynced={()=>{const uid=getFirebaseAuth().currentUser?.uid;if(uid)clearOfflineWorkspace(uid);setError(tr("Bill synced. Reload the catalog before the next sale.","बिल सिंक हो गया। अगली बिक्री से पहले प्रोडक्ट सूची रिफ्रेश करें।","Bill sync ho gaya. Agli sale se pehle product list refresh karein."));void listProducts('',true,250).then(result=>setProducts(result.data as unknown as Product[])).catch(()=>setError(tr("Bill synced, but catalog refresh failed. Reload before another sale.","बिल सिंक हो गया, लेकिन सूची रिफ्रेश नहीं हुई। अगली बिक्री से पहले पेज दोबारा खोलें।","Bill sync ho gaya, lekin list refresh nahi hui. Agli sale se pehle page dobara kholein.")));}} />
    {storageError&&<p className="form-error" role="alert">{storageError}</p>}
    {recovery && (draftNoticeHidden ? (
      <div className="billing-draft-compact">
        <button type="button" className="btn" onClick={()=>setDraftNoticeDismissed(false)}>
          {tr('View saved draft','सेव किया ड्राफ्ट देखें','Saved draft dekhein')}
        </button>
      </div>
    ) : (
      <section className="card billing-draft-notice" aria-labelledby="saved-billing-draft-title">
        <div className="billing-draft-heading">
          <h2 id="saved-billing-draft-title">{tr('Saved draft found','पिछला अधूरा बिल मिला','Pichhla adhoora bill mila')}</h2>
          <button type="button" className="btn billing-draft-dismiss"
            aria-label={tr('Hide saved draft notice','सेव ड्राफ्ट की सूचना छुपाएँ','Saved draft notice chhupayein')}
            title={tr('Hide saved draft notice','सेव ड्राफ्ट की सूचना छुपाएँ','Saved draft notice chhupayein')}
            onClick={()=>setDraftNoticeDismissed(true)}><span aria-hidden="true">×</span></button>
        </div>
        <p>{recovery.cart.length>0&&`${recovery.cart.length} ${recovery.cart.length===1?t.item:t.items} · `}{new Date(recovery.savedAt).toLocaleString(language==='hi'?'hi-IN':'en-IN')}. {tr('Restore the draft to review and safely finish the bill.','बिल जाँचकर सुरक्षित रूप से पूरा करने के लिए ड्राफ्ट खोलें।','Bill check karke safely poora karne ke liye draft kholein.')}</p>
        <button type="button" className="btn btn-primary" onClick={restoreDraft}>{tr('Restore draft','अधूरा बिल खोलें','Adhoora bill kholein')}</button>
      </section>
    ))}
    {recoveryReady&&cart.length>0&&!storageError&&<p role="status">{tr('Draft saved on this device. The bill is final only after server confirmation.','अधूरा बिल इस डिवाइस पर सुरक्षित है। सर्वर की पुष्टि के बाद ही बिल पूरा होगा।','Adhoora bill is device par surakshit hai. Server ki pushti ke baad hi bill poora hoga.')}</p>}
    {error&&<div className="form-error" role="alert">{error}</div>}
    {success&&<div className="bill-success" role="status"><div><span>{t.billCreated}</span><h2>{success.invoiceNumber}</h2><p>{formatINR(success.total)} · {t.stockUpdated}</p></div><div className="hero-actions" style={{marginTop:0}}>{success.id&&<button className="btn btn-primary" onClick={()=>router.push(`${base}/invoice?id=${success.id}`)}>{tr('View receipt','रसीद देखें','Receipt dekhein')}</button>}<button className="btn" onClick={()=>setSuccess(null)}>{t.newBill}</button></div></div>}
    {!recovery&&pendingInvoice.current&&<section className="card" role="status"><h2>{tr('Confirm the previous bill','पिछले बिल की पुष्टि करें','Pichhle bill ki pushti karein')}</h2><p>{tr('A save is awaiting confirmation. Retry sends the original bill once with the same reference. It does not create a second sale.','बिल सेव होने की पुष्टि बाकी है। दोबारा कोशिश में वही मूल बिल और पहचान भेजी जाएगी। दूसरी बिक्री नहीं बनेगी।','Bill save hone ki pushti baaki hai. Retry mein wahi original bill aur reference jayega. Doosri sale nahi banegi.')}</p><button type="button" className="btn btn-primary" disabled={creating} onClick={()=>void createBill(cart,false,false,true)}>{creating?tr('Checking…','जाँच रहे हैं…','Check ho raha hai…'):tr('Retry original bill','मूल बिल दोबारा भेजें','Retry original bill')}</button></section>}
    {!pendingInvoice.current&&aiOpened&&<div hidden={billingMode!=='ai'}><PosAssist mode="bill" editableItemPrices={!!policy.editableItemPrices} active={billingMode==='ai'} onBusyChange={setAssistantBusy} onCatalogProduct={product=>setProducts(current=>mergeProducts(current,[product]))} getBillReview={(draft,hindi)=>voiceBillReview(mergeVoiceBill(cart,draft),{customer:customerDetails.name.trim()||customers.find(c=>c.id===customerId)?.name||(hindi?'बिना नाम के ग्राहक':'Walk-in'),customerId,customerPhone:customerDetails.phone,payment:paymentMethod,paid:amountPaid,discountType:effectiveType,discount:effectiveDiscount,serviceCharge:Number(serviceCharge||0),serviceChargeTaxRate:Number(serviceChargeTaxRate||0)},hindi)} printTargetLabel={printTarget==='sc03'?'SC03h Bluetooth':tr('System printer / PDF','सिस्टम प्रिंटर / PDF','System printer / PDF')} reviewContext={`${tr('Adds to current cart','मौजूदा बिल में जुड़ेंगे','Abhi ke bill mein judenge')} (${cart.length}). ${t.customer}: ${customerDetails.name.trim()||customers.find(c=>c.id===customerId)?.name||t.walkInCustomer}. ${t.payment}: ${paymentMethod}. ${t.amountPaid}: ${amountPaid||(paymentMethod==='CREDIT'?'0':tr('Full amount','पूरी रकम','Poori rakam'))}. ${t.discount}: ${effectiveDiscount}${effectiveType==='PERCENT'?'%':' INR'}. ${tr('Open Customer, payment & printer below to change these details.','इन्हें बदलने के लिए नीचे ग्राहक, भुगतान और प्रिंटर खोलें।','Inhein badalne ke liye neeche Customer, payment aur printer kholein.')}`} onConfirm={(draft, printAfterSave)=>{
      const next=mergeVoiceBill(cart,draft);
      return createBill(next,true,printAfterSave);
    }} onDraft={draft=>{
      if(creating)throw new Error(tr("Wait for the current bill to finish saving.","मौजूदा बिल सेव होने तक रुकें।","Abhi ka bill save hone tak rukein."));
      const next=mergeVoiceBill(cart,draft);
      setCart(next);
      setSuccess(null);setError('');
      setBillingMode('manual');
    }}/></div>}
    {!pendingInvoice.current&&billingMode==='ai'&&<details className="card billing-ai-options">
      <summary>{tr('Customer, payment & printer','ग्राहक, भुगतान और प्रिंटर','Customer, payment aur printer')}</summary>
      <div className="billing-ai-options-body">{customerPanel}{paymentOptions}{printerOptions}</div>
    </details>}
    {!pendingInvoice.current&&billingMode==='manual'&&<>
    {customerPanel}
    {online&&!offlineLoaded&&barcodeDraft&&<BillingQuickAdd
      key={barcodeDraft.nonce}
      barcodeDraft={barcodeDraft}
      disabled={creating}
      onBusyChange={setQuickAddBusy}
      onClose={()=>{setBarcodeDraft(undefined);setScanNotice('');}}
      onProduct={product=>{
        setProducts(current=>mergeProducts(current,[product]));
        setBarcodeDraft(current=>current?.nonce===barcodeDraft.nonce?undefined:current);
        if(renderedGeneration===draftGeneration.current&&!submitting.current){
          addProduct(product);
          setScanNotice(`${product.name}: ${tr('Added to bill.','बिल में जोड़ा गया।','Bill mein joda gaya.')}`);
        }else{
          setScanNotice(tr('Product saved. Select it for the current bill.','प्रोडक्ट सेव हो गया। मौजूदा बिल के लिए इसे चुनें।','Product save ho gaya. Abhi ke bill ke liye ise chunein.'));
        }
      }}
    />}
    <div className="billing-grid premium-counter">
      <section className="card billing-products" aria-label={tr('Add products','प्रोडक्ट जोड़ें','Product jodein')}>
        <div className="billing-search">
          <div className="billing-search-field">
            <span className="search-mark" aria-hidden="true">⌕</span>
            <input
              ref={productSearch} autoFocus autoComplete="off" className="input"
              aria-label={tr('Search by product name, SKU or barcode','प्रोडक्ट का नाम, SKU या बारकोड खोजें','Product name, SKU ya barcode se search karein')}
              placeholder={tr('Search products','प्रोडक्ट खोजें','Product search karein')}
              value={query} onChange={event=>changeProductQuery(event.target.value)} onKeyDown={handleSearchKeyDown}
            />
          </div>
          <CameraBarcodeScanner
            label={tr('Scan','स्कैन','Scan')} triggerClassName="btn btn-primary billing-scan-button"
            disabled={creating} onScan={scannedBarcode}
          />
        </div>
        {scanNotice&&<p className="catalog-search-state" role="status">{scanNotice}</p>}
        {searchText&&<>
          {catalogBusy&&<p className="catalog-search-state" role="status">{searchStatus}</p>}
          {remoteMatches?.failed&&<p className="catalog-search-state" role="status">{tr('Could not search the full catalog. Try again.','पूरी प्रोडक्ट सूची नहीं खोज सके। दोबारा कोशिश करें।','Poori product list search nahi hui. Dobara try karein.')}</p>}
          {filteredProducts.length>0?<ul className="product-picker billing-search-results" aria-label={tr('Matching products','मिलते-जुलते प्रोडक्ट','Matching products')}>
            {filteredProducts.map(product=><li className="billing-search-result" key={product.id}>
              <span className="billing-result-name"><strong>{product.name}</strong><small>{product.sku||product.barcode||`${Number(product.tax_rate)}% GST`}</small></span>
              <span className="billing-result-price"><strong>{formatINR(product.selling_price)}</strong><small className={Number(product.stock)<=5?'stock-low':''}>{Number(product.stock)} {product.unit}</small></span>
              <button
                type="button" className="btn billing-result-add" disabled={creating||Number(product.stock)<=0}
                aria-label={tr(`Add ${product.name}`,`${product.name} जोड़ें`,`${product.name} add karein`)}
                onClick={()=>addProduct(product)}
              >{tr('Add','जोड़ें','Add')}</button>
            </li>)}
          </ul>:!catalogBusy&&!remoteMatches?.failed&&<div className="catalog-search-state" role="status"><p>{t.noMatchingProducts}</p>{online&&!offlineLoaded?<button type="button" className="btn btn-primary" disabled={creating||quickAddBusy} onClick={()=>setBarcodeDraft({name:searchText,barcode:'',nonce:Date.now()})}>{tr('Add','जोड़ें','Add')} “{searchText}”</button>:<p>{tr('Connect to the internet to save a new catalog product.','नया सामान सूची में सेव करने के लिए इंटरनेट जोड़ें।','Naya product catalog mein save karne ke liye internet jodein.')}</p>}</div>}
        </>}
      </section>
      <section className="card bill-cart"><div className="bill-cart-head"><div><span className="page-kicker">{t.currentBill}</span><h2>{cart.length} {cart.length===1?t.item:t.items}</h2></div><button type="button" className="text-danger" onClick={()=>{draftGeneration.current++;setCart([]);}}>{t.clear}</button></div><div className="cart-list">{cart.length===0?<div className="empty-state bill-empty"><span className="empty-receipt" aria-hidden="true">▤</span><strong>{t.startProduct}</strong><br/>{t.searchTapAdd}</div>:cart.map(item=><div className="cart-row" key={item.id}><div><strong>{item.name}</strong><small>{Number(item.tax_rate)}% GST</small>{policy.editableItemPrices?<BillPriceInput name={item.name} value={billUnitPrice(item)} language={language} disabled={creating} onChange={price=>setItemPrice(item.id,price)} onValidityChange={valid=>priceValidity(item.id,valid)}/>:<small>{formatINR(billUnitPrice(item))}</small>}</div><div className="qty-control" aria-label={`${item.name}: ${t.quantity}`}><button type="button" aria-label={`${tr('Reduce quantity','मात्रा घटाएँ','Matra ghatayein')}: ${item.name}`} onClick={()=>setQuantity(item.id,item.quantity-1)}>-</button><QuantityInput name={item.name} value={item.quantity} stock={Number(item.stock)} onCommit={quantity=>setQuantity(item.id,quantity)}/><button type="button" aria-label={`${tr('Increase quantity','मात्रा बढ़ाएँ','Matra badhayein')}: ${item.name}`} onClick={()=>setQuantity(item.id,item.quantity+1)}>+</button></div><strong>{formatINR(billUnitPrice(item)*item.quantity)}</strong><button type="button" aria-label={`${t.remove}: ${item.name}`} className="cart-remove" onClick={()=>setCart(c=>c.filter(x=>x.id!==item.id))}>×</button></div>)}</div>
        {paymentOptions}
        <div className="bill-totals"><div><span>{t.taxable}</span><strong>{formatINR(estimated.base)}</strong></div><div><span>{t.discount}</span><strong>- {formatINR(estimated.discount)}</strong></div><div><span>{tr('Service charge','सेवा शुल्क','Service charge')}</span><strong>{formatINR(estimated.serviceCharge)}</strong></div><div><span>GST</span><strong>{formatINR(estimated.tax)}</strong></div><div className="bill-grand"><span>{t.total}</span><strong>{formatINR(estimated.total)}</strong></div></div>
        {printerOptions}
        <div className="billing-save-actions">
          <button type="button" className="btn" style={{width:'100%'}} disabled={creating||hasInvalidPrices||cart.length===0} onClick={()=>void createBill(cart,false,false)}>{creating?t.creatingBill:(tr('Save only','केवल सेव करें','Sirf save karein'))}</button>
          <button type="button" className="btn btn-primary" style={{width:'100%'}} disabled={creating||hasInvalidPrices||cart.length===0||!online||offlineLoaded} onClick={()=>void createBill(cart,false,true)}>{creating?t.creatingBill:(tr('Save & print','सेव और प्रिंट करें','Save aur print karein'))}</button>
        </div>
        {(!online||offlineLoaded)&&<p className="billing-note">{tr('Web printing needs an online invoice. Save only keeps eligible offline bills queued safely.','वेब प्रिंटिंग के लिए ऑनलाइन बिल चाहिए। केवल सेव करें से योग्य ऑफलाइन बिल सुरक्षित बाकी रहते हैं।','Web printing ke liye online bill chahiye. Sirf save karein se eligible offline bills surakshit pending rehte hain.')}</p>}
      </section>
    </div>
    </>}
    </fieldset>
  </Shell>;
}
