import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import {pendingBills,pendingBill,queueBill,archivePendingBill,archivedBills,restoreArchivedBill,removePendingBill,validateOfflineBillInput} from '../src/lib/offline-bill.ts';
import {billingQuantity} from '../src/lib/billing-quantity.ts';
globalThis.window=new EventTarget();
const row={key:'user-a:shop-a',id:'request-1',createdAt:1,input:{clientInvoiceId:'request-1',paymentMethod:'CASH'},lines:[{name:'Rice',quantity:0.5}]};
// Exercise both deployed schemas, including archive preservation on v2.
const legacyVersion=Number(process.env.LEGACY_DB_VERSION??1);
await new Promise((resolve,reject)=>{const req=indexedDB.open('brandspire-offline-bills',legacyVersion);req.onupgradeneeded=()=>{req.result.createObjectStore('pending',{keyPath:'key'});if(legacyVersion===2)req.result.createObjectStore('archive',{keyPath:'id'});};req.onsuccess=()=>{const db=req.result;const tx=db.transaction(legacyVersion===2?['pending','archive']:['pending'],'readwrite');tx.objectStore('pending').add(row);if(legacyVersion===2)tx.objectStore('archive').add({...row,id:'old-archive'});tx.oncomplete=()=>{db.close();resolve();};tx.onabort=()=>reject(tx.error);};req.onerror=()=>reject(req.error);});
assert.deepEqual(await pendingBill(row.key),row);
if(legacyVersion===2){assert.equal((await archivedBills(row.key))[0].id,'old-archive');await restoreArchivedBill(row.key,'old-archive');await removePendingBill(row.key,'old-archive');}
assert.equal(await pendingBill('user-b:shop-a'),null);
await assert.rejects(queueBill(row));
await queueBill({...row,id:'request-2'});
assert.equal((await pendingBills(row.key)).length,2);
await removePendingBill(row.key,'request-2');
await removePendingBill(row.key,'wrong-id');assert.deepEqual(await pendingBill(row.key),row);
await archivePendingBill(row.key,row.id);assert.equal(await pendingBill(row.key),null);
assert.equal((await archivedBills(row.key))[0].input.clientInvoiceId,row.id);
assert.equal((await archivedBills('user-b:shop-a')).length,0);
await assert.rejects(restoreArchivedBill('user-b:shop-a',row.id));
await restoreArchivedBill(row.key,row.id);assert.equal((await pendingBill(row.key)).id,row.id);
assert.equal((await archivedBills(row.key)).length,0);
await removePendingBill(row.key,row.id);
const concurrent=await Promise.allSettled([queueBill(row),queueBill({...row,id:'request-2'})]);
assert.equal(concurrent.filter(x=>x.status==='fulfilled').length,2);
assert.equal(concurrent.filter(x=>x.status==='rejected').length,0);
await removePendingBill(row.key,row.id);
await removePendingBill(row.key,'request-2');
// A charge must survive save/reload, archive/restore, and the exact sync input.
const charged={...row,id:'charged-request',input:{clientInvoiceId:'charged-request',paymentMethod:'CASH',serviceCharge:125.50,serviceChargeTaxRate:18}};
await queueBill(charged);
assert.deepEqual((await pendingBill(row.key)).input,charged.input);
await archivePendingBill(row.key,charged.id);
assert.deepEqual((await archivedBills(row.key))[0].input,charged.input);
await restoreArchivedBill(row.key,charged.id);
const restoredCharge=await pendingBill(row.key);
assert.deepEqual(validateOfflineBillInput(restoredCharge.input),charged.input,'sync forwards the complete original charge and GST rate');
await removePendingBill(row.key,charged.id);
assert.equal(validateOfflineBillInput(row.input),row.input,'legacy input without a charge stays unchanged');
for(const input of [
  {serviceCharge:-1},{serviceCharge:NaN},{serviceCharge:Infinity},{serviceCharge:1e20},{serviceCharge:'20'},{serviceCharge:null},
  {serviceCharge:20,serviceChargeTaxRate:-1},{serviceCharge:20,serviceChargeTaxRate:101},{serviceCharge:20,serviceChargeTaxRate:NaN},{serviceCharge:20,serviceChargeTaxRate:'18'}
]){
  assert.throws(()=>validateOfflineBillInput(input),/Service charge/);
  await assert.rejects(queueBill({...row,id:'invalid-charge',input}),/Service charge/);
}
assert.equal((await pendingBills(row.key)).length,0,'invalid service charges never enter the queue');
const sale=id=>({...row,id,input:{clientInvoiceId:id,items:[{productId:'rice',quantity:0.75}]}});
const stockRace=await Promise.allSettled([queueBill(sale('stock-1'),{rice:1}),queueBill(sale('stock-2'),{rice:1})]);
assert.equal(stockRace.filter(x=>x.status==='fulfilled').length,1);
assert.equal(stockRace.filter(x=>x.status==='rejected').length,1);
assert.equal((await pendingBills(row.key)).length,1);
await queueBill({...sale('other-account'),key:'user-b:shop-a'},{rice:1});
assert.equal((await pendingBills('user-b:shop-a')).length,1);
assert.equal(billingQuantity(0.5,10),0.5);
assert.equal(billingQuantity(1,0.25),0.25);
for(const value of [0,-1,NaN,Infinity])assert.equal(billingQuantity(value,10),null);
console.log(`Offline store tests passed: v${legacyVersion} upgrade, account scope, duplicate preservation, archive/restore, multiple bills, concurrent stock reservation fractional quantities, and service-charge persistence/validation. Simulated IndexedDB; physical restart testing remains separate.`);
