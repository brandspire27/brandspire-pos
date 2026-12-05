import assert from 'node:assert/strict';
import { optionalSalesPartnerCode } from '../src/lib/sales-partner-code.ts';

assert.equal(optionalSalesPartnerCode(null, 'installer'), undefined);
assert.equal(optionalSalesPartnerCode('  ', 'referral'), undefined);
assert.equal(optionalSalesPartnerCode('  sp-1234abcdef901234  ', 'installer'), 'SP-1234ABCDEF901234');
assert.equal(optionalSalesPartnerCode('sp-000000000000000a', 'referral'), 'SP-000000000000000A');
assert.throws(() => optionalSalesPartnerCode('SP-00000000000000', 'installer'), /complete installer code/);
assert.throws(() => optionalSalesPartnerCode('SP-1234ABCD EF901234', 'referral'), /complete referral code/);
assert.throws(() => optionalSalesPartnerCode('SP-1234ABCDEG901234', 'installer'), /complete installer code/);
console.log('Optional installer and referral codes accept valid input and reject incomplete or mistyped codes.');
