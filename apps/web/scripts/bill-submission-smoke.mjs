import assert from 'node:assert/strict';
import {prepareBillSubmission,originalBillInput,canReleaseBillSubmission} from '../src/lib/bill-submission.ts';
import {readRecovery,saveRecovery,recoveryKey} from '../src/lib/billing-recovery.ts';
const data=new Map();globalThis.localStorage={getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)};
const input={customerDetails:{name:'Buyer',phone:'9876543210'},items:[{productId:'p1',quantity:2,unitPrice:80,expectedPrice:100}],discountType:'FLAT',discountValue:5,serviceCharge:10,serviceChargeTaxRate:18,paymentMethod:'CASH',amountPaid:null};
let ids=0;const id=()=>`id-${++ids}`;
const pending=prepareBillSubmission(null,input,id);pending.sent=true;
assert.equal(prepareBillSubmission(pending,structuredClone(input),id),pending);
assert.throws(()=>prepareBillSubmission(pending,{...input,amountPaid:10},id),/awaiting confirmation/);
assert.throws(()=>prepareBillSubmission(pending,{...input,items:[{productId:'p2',quantity:1}]},id));
assert.equal(ids,1,'edits after a lost response must not allocate another bill ID');
input.customerDetails.name='Edited';input.items[0].unitPrice=50;
assert.equal(originalBillInput(pending).customerDetails.name,'Buyer');
assert.equal(originalBillInput(pending).items[0].unitPrice,80,'retry retains original rate and customer');
for(const status of [0,408,500,502,503])assert.equal(canReleaseBillSubmission(false,true,{status}),false);
for(const status of [400,401,403,409,422,429])assert.equal(canReleaseBillSubmission(false,true,{status}),true);
assert.equal(canReleaseBillSubmission(true,true,{status:400}),false,'later rejection cannot erase an earlier unknown outcome');
assert.equal(canReleaseBillSubmission(false,false,new Error()),true,'pre-send validation can be corrected');
const product={id:'p1',name:'Milk',selling_price:100,tax_rate:18,tax_inclusive:false,unit:'ltr',stock:10,quantity:2,unitPrice:80};
const draft={version:1,savedAt:Date.now(),cart:[product],customerId:'',discountType:'FLAT',discountValue:'5',paymentMethod:'CASH',amountPaid:'',pendingInvoice:pending};
const key=recoveryKey('user','shop');readRecovery(key);saveRecovery(key,draft);
assert.deepEqual(readRecovery(key).pendingInvoice,pending,'reload retains immutable original input and invoice ID');
for(const invalid of [{unitPrice:'wrong'},{unitPrice:1.001},{selling_price:null},{tax_rate:101},{quantity:-1}]){
 data.set(key,JSON.stringify({...draft,cart:[{...product,...invalid}]}));assert.throws(()=>readRecovery(key));
}
data.set(key,JSON.stringify(draft));readRecovery(key);data.set(key,'changed elsewhere');assert.throws(()=>saveRecovery(key,draft),/another tab/);
console.log('Save retry passed: immutable input/ID, lost responses, rejected requests, reload recovery, corrupt prices and cross-tab draft conflicts.');
