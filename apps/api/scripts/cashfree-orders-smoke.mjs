import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {createClient} from '@libsql/client';
import {fileURLToPath} from 'node:url';
import {applyMigrations} from './db-migrate.mjs';
const require=createRequire(import.meta.url);
Object.assign(process.env,{APP_ENV:'development',FIREBASE_PROJECT_ID:'test',TURSO_DATABASE_URL:'file::memory:',TURSO_AUTH_TOKEN:'test',API_PUBLIC_URL:'https://api.example.test'});
const {CashfreeOrdersService,addBillingPeriod}=require('../dist/payments/cashfree-orders.service.js');
const {CashfreeService}=require('../dist/payments/cashfree.service.js');
const client=createClient({url:'file::memory:'});
let failWrite=false;
const database={execute:(sql,args=[])=>client.execute({sql,args}),async transaction(work){const tx=await client.transaction('write');try{const out=await work({execute:async query=>{if(failWrite&&query.sql.includes('INSERT INTO payment_transactions'))throw Error('simulated disk failure');return tx.execute(query);}});await tx.commit();return out;}catch(e){await tx.rollback();throw e;}finally{tx.close();}}};
let status='ACTIVE',amount=100,currency='INR',paymentStatus='SUCCESS',providerDown=false;
let requests=[], createRequests=[], loseCreateResponse=false, paymentOverrides={}, createOrderOverrides={};
const provider={
 isConfigured:()=>true, getEnvironment:()=> 'sandbox',
 async request(path,init) {
   requests.push(path);
   if(providerDown)throw Error('provider unavailable');
   if(init){
     const body=JSON.parse(init.body);
     createRequests.push({key:init.headers['x-idempotency-key'],body:init.body});
     if(loseCreateResponse){loseCreateResponse=false;throw Error('lost create response');}
     assert.equal(body.order_amount,amount);
     return {order_id:body.order_id,order_status:'ACTIVE',order_amount:body.order_amount,order_currency:body.order_currency,
       payment_session_id:'session_'+body.order_id,...createOrderOverrides};
   }
   const orderId=path.split('/')[2];
   return path.endsWith('/payments') ? [{cf_payment_id:'pay_'+orderId,order_id:orderId,is_captured:true,
     payment_status:paymentStatus,payment_amount:amount,payment_currency:currency,payment_time:'2026-11-13T00:00:00Z',...paymentOverrides}]
     : {order_id:orderId,order_status:status,order_amount:amount,order_currency:currency};
 }
};
try{
 await applyMigrations(client,fileURLToPath(new URL('../migrations',import.meta.url)));
 await database.execute("INSERT INTO user_profiles(firebase_uid,email) VALUES ('owner','owner@example.test')");
 await database.execute("INSERT INTO organizations(id,name,slug,owner_user_id,phone) VALUES ('org','Test','test','owner','9876543210')");
 await database.execute("INSERT INTO plans(id,code,name,monthly_price,yearly_price) VALUES ('plan','TEST','Test',100,1000)");
 const service=new CashfreeOrdersService(database,provider);
 createOrderOverrides={order_amount:99};
 await assert.rejects(service.checkout('org','owner','owner@example.test','plan','MONTHLY'),/mismatch/);
 assert.equal((await database.execute('SELECT provider_session_id FROM subscription_checkout_sessions')).rows[0].provider_session_id,null,
   'unmatched checkout details never return or persist a provider session');
 createOrderOverrides={};
 const checkout=await service.checkout('org','owner','owner@example.test','plan','MONTHLY');
 const order=checkout.orderId;
 const duplicate=await service.checkout('org','owner','owner@example.test','plan','MONTHLY');
 assert.equal(duplicate.orderId,order,'Repeated checkout reuses the existing provider order');
 assert.equal((await database.execute('SELECT count(*) AS n FROM subscription_checkout_sessions')).rows[0].n,1);
 await assert.rejects(service.verify('other','owner',order),/not found/);
 assert.equal((await service.verify('org','owner',order)).verified,false);
 assert.equal((await database.execute('SELECT count(*) AS n FROM subscriptions')).rows[0].n,0);
 status='PAID';amount=1;await assert.rejects(service.verify('org','owner',order),/mismatch/);
 amount=100;currency='USD';await assert.rejects(service.verify('org','owner',order),/mismatch/);
 currency='INR';paymentStatus='FAILED';await assert.rejects(service.verify('org','owner',order),/not confirmed/);
 paymentStatus='SUCCESS';
 for(const badRecord of [{order_id:'other-order'},{is_captured:false},{is_captured:undefined},{payment_amount:99.999},{cf_payment_id:''}]){
   paymentOverrides=badRecord;
   await assert.rejects(service.verify('org','owner',order),/not confirmed/);
   assert.equal((await database.execute('SELECT count(*) AS n FROM subscriptions')).rows[0].n,0);
 }
 paymentOverrides={};
 const body=Buffer.from(JSON.stringify({type:'PAYMENT_SUCCESS_WEBHOOK',data:{order:{order_id:order}}}));
 status='ACTIVE';
 await assert.rejects(service.webhook(body),/confirmation is pending/);
 assert.equal((await database.execute('SELECT count(*) AS n FROM subscriptions')).rows[0].n,0);
 status='PAID';
 failWrite=true;await assert.rejects(service.webhook(body),/disk failure/);
 assert.equal((await database.execute('SELECT count(*) AS n FROM subscriptions')).rows[0].n,0);
 assert.equal((await database.execute('SELECT processing_status FROM payment_webhook_events')).rows[0].processing_status,'FAILED');
 failWrite=false;await service.webhook(body);
 const end=(await database.execute('SELECT ends_at FROM subscriptions')).rows[0].ends_at;
 await service.webhook(body);await service.verify('org','owner',order);
 assert.equal((await database.execute('SELECT count(*) AS n FROM subscriptions')).rows[0].n,1);
 assert.equal((await database.execute('SELECT ends_at FROM subscriptions')).rows[0].ends_at,end);
 assert.equal((await database.execute('SELECT count(*) AS n FROM payment_transactions')).rows[0].n,1);
 assert.equal((await database.execute('SELECT processing_status FROM payment_webhook_events')).rows[0].processing_status,'PROCESSED');
 // Late failed events and differently formatted duplicates cannot undo or extend a paid order.
 await service.webhook(Buffer.from(JSON.stringify({type:'PAYMENT_FAILED_WEBHOOK',data:{order:{order_id:order}}})));
 await service.webhook(Buffer.from(JSON.stringify({type:'PAYMENT_SUCCESS_WEBHOOK',data:{order:{order_id:order}},event_time:'later'})));
 assert.equal((await database.execute('SELECT ends_at FROM subscriptions')).rows[0].ends_at,end);
 assert.equal((await database.execute('SELECT count(*) AS n FROM payment_transactions')).rows[0].n,1);
 await assert.rejects(service.verify('org','another-owner',order),/not found/);
 await assert.rejects(service.webhook(Buffer.from('null')),/Invalid webhook payload/);
 await assert.rejects(service.webhook(Buffer.from('{')),/Invalid webhook JSON/);
 assert.deepEqual(await service.webhook(Buffer.from(JSON.stringify({data:{order:{order_id:'unknown'}}}))),{ignored:true});
 const renewal=await service.checkout('org','owner','owner@example.test','plan','MONTHLY');
 providerDown=true;await assert.rejects(service.verify('org','owner',renewal.orderId),/unavailable/);providerDown=false;
 await service.verify('org','owner',renewal.orderId);
 const renewed=(await database.execute('SELECT ends_at FROM subscriptions ORDER BY created_at DESC LIMIT 1')).rows[0].ends_at;
 assert.equal(renewed,addBillingPeriod(new Date(end),'MONTHLY'));
 assert.deepEqual(await service.webhook(Buffer.from(JSON.stringify({data:{subscription_details:{subscription_id:'old'}}}))),{ignored:true});
 assert.equal(addBillingPeriod(new Date('2026-01-31T10:00:00Z'),'MONTHLY'),'2026-02-28T10:00:00.000Z');
 assert.equal(addBillingPeriod(new Date('2024-02-29T10:00:00Z'),'YEARLY'),'2025-02-28T10:00:00.000Z');
 await database.execute("UPDATE plans SET monthly_price=399,half_yearly_price=1799,yearly_price=3499 WHERE id='plan'");
 for(const [cycle,price,months] of [['MONTHLY',399,1],['HALF_YEARLY',1799,6],['YEARLY',3499,12]]){
   amount=price;
   const previousEnd=(await database.execute('SELECT ends_at FROM subscriptions ORDER BY created_at DESC LIMIT 1')).rows[0].ends_at;
   const term=await service.checkout('org','owner','owner@example.test','plan',cycle);
   assert.equal(term.amount,price);
   await service.verify('org','owner',term.orderId);
   const latest=(await database.execute('SELECT ends_at,term_months FROM subscriptions ORDER BY created_at DESC LIMIT 1')).rows[0];
   assert.equal(latest.term_months,months);
   assert.equal(latest.ends_at,addBillingPeriod(new Date(previousEnd),cycle));
   await service.verify('org','owner',term.orderId);
   assert.equal((await database.execute('SELECT ends_at FROM subscriptions ORDER BY created_at DESC LIMIT 1')).rows[0].ends_at,latest.ends_at);
 }
 assert.equal(addBillingPeriod(new Date('2026-08-31T10:00:00Z'),'HALF_YEARLY'),'2027-02-28T10:00:00.000Z');
 amount=399;
 const raced=await service.checkout('org','owner','owner@example.test','plan','MONTHLY');
 const raceBefore=Number((await database.execute('SELECT count(*) AS n FROM payment_transactions')).rows[0].n);
 const racedBody=Buffer.from(JSON.stringify({type:'PAYMENT_SUCCESS_WEBHOOK',data:{order:{order_id:raced.orderId}}}));
 // A contending SQLite writer may need retry; it must never double-activate.
 await Promise.allSettled([service.verify('org','owner',raced.orderId),service.webhook(racedBody),service.verify('org','owner',raced.orderId)]);
 await service.verify('org','owner',raced.orderId);
 await service.webhook(racedBody);
 assert.equal(Number((await database.execute('SELECT count(*) AS n FROM payment_transactions')).rows[0].n),raceBefore+1);
 const wrongMode=await service.checkout('org','owner','owner@example.test','plan','MONTHLY');
 await database.execute("UPDATE subscription_checkout_sessions SET metadata=? WHERE provider_order_id=?",[JSON.stringify({mode:'production'}),wrongMode.orderId]);
 await assert.rejects(service.verify('org','owner',wrongMode.orderId),/environment does not match/);
 const testOrder=await service.checkout('org','owner','owner@example.test','plan','MONTHLY');
 providerDown=true;
 const failedRecovery=await service.recoverPending();
 assert.ok(failedRecovery.failed>=1);
 providerDown=false;
 await database.execute('UPDATE subscription_checkout_sessions SET last_reconciled_at=NULL WHERE provider_order_id=?',[testOrder.orderId]);
 const recovered=await service.recoverPending();
 assert.ok(recovered.recovered>=1,'Worker recovers payment with no redirect or webhook');
 const recoveryCount=Number((await database.execute('SELECT count(*) AS n FROM payment_transactions')).rows[0].n);
 await service.recoverPending();
 assert.equal(Number((await database.execute('SELECT count(*) AS n FROM payment_transactions')).rows[0].n),recoveryCount);
 // Exact provider request/key survives an ambiguous creation timeout.
 loseCreateResponse=true;
 await assert.rejects(service.checkout('org','owner','owner@example.test','plan','MONTHLY'),/lost create response/);
 const lostRequest=createRequests.at(-1);
 const resumed=await service.checkout('org','owner','owner@example.test','plan','MONTHLY');
 assert.deepEqual(createRequests.at(-1),lostRequest);
 assert.equal(resumed.orderId,JSON.parse(lostRequest.body).order_id);
 // Provider expiry closes the reservation; a later retry can start a new order.
 status='EXPIRED';
 await assert.rejects(service.checkout('org','owner','owner@example.test','plan','MONTHLY'),/checkout has closed/);
 status='PAID';
 const sandboxOnlyOrder=await service.checkout('org','owner','owner@example.test','plan','MONTHLY');
 require('../dist/config/runtime-config.js').getRuntimeConfig().appEnv='production';
 const before=(await database.execute('SELECT count(*) AS n FROM subscriptions')).rows[0].n;
 const requestCount=requests.length;
 await assert.rejects(service.checkout('org','owner','owner@example.test','plan','MONTHLY'),/unavailable in this environment/);
 await assert.rejects(service.verify('org','owner',sandboxOnlyOrder.orderId),/unavailable in this environment/);
 await assert.rejects(service.verify('org','owner',order),/unavailable in this environment/);
 assert.deepEqual(await service.recoverPending(),{checked:0,recovered:0,failed:0});
 assert.equal(requests.length,requestCount,'wrong-environment checkout, verification and recovery do not reach Cashfree');
 assert.equal((await database.execute('SELECT count(*) AS n FROM subscriptions')).rows[0].n,before);
 process.env.CASHFREE_CLIENT_SECRET='test-secret';const verifier=new CashfreeService(database);
 assert.equal(verifier.verifyWebhookSignature(body,'123','forged'),false);
 console.log('Cashfree PG passed: ownership, captured payment/order identity, exact amount/currency, environment isolation, atomic rollback, webhook retry, duplicates, renewal, legacy mandate ignored, signature rejection, and recovery.');
}finally{client.close();}
