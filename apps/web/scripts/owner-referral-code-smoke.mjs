import assert from 'node:assert/strict';
import { normalizeOwnerReferralCode, optionalOwnerReferralCode, ownerReferralSignupPath } from '../src/lib/owner-referral-code.ts';

const code = 'OWN-AF0199EE3210';
assert.equal(optionalOwnerReferralCode(), undefined);
assert.equal(optionalOwnerReferralCode('   '), undefined);
assert.equal(optionalOwnerReferralCode('  own-af0199ee3210 '), code);
assert.throws(() => optionalOwnerReferralCode('OWN-123'), /complete Owner referral code/);
assert.throws(() => optionalOwnerReferralCode('SP-AF0199EE3210ABCD'), /complete Owner referral code/);
assert.throws(() => optionalOwnerReferralCode(code + '9'), /complete Owner referral code/);

const inviteUrl = new URL(ownerReferralSignupPath(code), 'https://brandspire.example.test');
assert.equal(inviteUrl.pathname, '/auth/signup');
assert.equal(optionalOwnerReferralCode(normalizeOwnerReferralCode(inviteUrl.searchParams.get('ref'))), code);
assert.equal(ownerReferralSignupPath(), '/auth/signup');
assert.equal(new URL(ownerReferralSignupPath('bad&next=/elsewhere'), inviteUrl).searchParams.has('next'), false);

console.log('Owner referral signup codes normalize, remain optional, and are isolated from installer codes.');
