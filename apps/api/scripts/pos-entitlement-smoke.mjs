import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {PosAuthGuard}=require('../dist/pos/pos-auth.guard.js');
let membership={organization_id:'shop',role:'OWNER'};
const expiry=new Date(Date.now()+60000).toISOString();
let subscription={status:'ACTIVE',ends_at:expiry};
const guard=new PosAuthGuard({verifyIdToken:async()=>({uid:'owner'})},{execute:async sql=>({rows:sql.includes('organization_members')?(membership?[membership]:[]):(subscription?[subscription]:[])})});
const request=method=>({method,headers:{authorization:'Bearer test-token'}});
const check=method=>guard.canActivate({switchToHttp:()=>({getRequest:()=>request(method)})});
for(const status of ['ACTIVE','TRIAL','GRACE_PERIOD']){subscription={status,ends_at:new Date(Date.now()+60000).toISOString()};assert.equal(await check('POST'),true);}
subscription={status:'GRACE_PERIOD',ends_at:'2000-01-01T00:00:00Z',grace_ends_at:expiry};
assert.equal(await check('PATCH'),true,'An explicit current grace period is honored');
for(const value of [
  null, {status:'ACTIVE',ends_at:null}, {status:'ACTIVE',ends_at:'invalid'},
  {status:'TRIAL',ends_at:'2000-01-01T00:00:00Z'},
  {status:'ACTIVE',starts_at:expiry,ends_at:expiry},
  {status:'ACTIVE',starts_at:'invalid',ends_at:expiry},
  {status:'GRACE_PERIOD',ends_at:expiry,grace_ends_at:'invalid'},
  {status:'CANCELLED',ends_at:expiry}
]){
  subscription=value;for(const method of ['POST','PUT','PATCH','DELETE'])await assert.rejects(check(method),/Subscription expired/);
  assert.equal(await check('GET'),true,'Historical records must remain readable');
}
membership=null;await assert.rejects(check('GET'),/membership/);
console.log('Entitlement checks passed: allowed states, expired/invalid dates, mutations blocked, historical reads and inactive membership.');
