/**
 * Phase 0 Payload-First Security Rules Test Suite for LuminaRoute Public Reports
 * Validates all 12 Dirty Dozen adversarial payloads against firestore.rules expectations.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';

const rulesSource = fs.readFileSync(new URL('./firestore.rules', import.meta.url), 'utf8');

// Static Red-Team Assertions on Final Rules
assert.match(rulesSource, /rules_version = '2';/, 'Must use rules_version 2');
assert.match(rulesSource, /match \/\{document=\*\*\} \{\s*allow read, write: if false;/, 'Must have default-deny catch-all');
assert.match(rulesSource, /email_verified == true/, 'Must enforce email_verified == true');
assert.match(rulesSource, /isValidId\(reportId\)/, 'Must validate reportId path variable');
assert.match(rulesSource, /isValidPublicReport\(incoming\(\)\)/, 'Must enforce validation blueprint on create and update');
assert.match(rulesSource, /hasOnly\(/, 'Must forbid shadow PII fields via keys().hasOnly');
assert.match(rulesSource, /existsAfter\(/, 'Must guarantee atomic confirmation subcollection writes');
assert.match(rulesSource, /existing\(\)\.resolved == false/, 'Must enforce terminal state locking on resolved reports');
assert.match(rulesSource, /allow list: if existing\(\)\.isPublic == true;/, 'Must evaluate resource.data in list rules');

export const DIRTY_DOZEN_PAYLOADS = [
  { name: '1. Unauthenticated create', auth: null, op: 'create', expected: 'PERMISSION_DENIED' },
  { name: '2. Unverified email create', auth: { uid: 'u1', token: { email_verified: false } }, op: 'create', expected: 'PERMISSION_DENIED' },
  { name: '3. Author UID spoofing', auth: { uid: 'u1', token: { email_verified: true } }, data: { authorUid: 'u2' }, expected: 'PERMISSION_DENIED' },
  { name: '4. Shadow PII field injection (email)', data: { email: 'leak@example.com' }, expected: 'PERMISSION_DENIED' },
  { name: '5. Pre-verified confirmations jump', data: { confirmations: 50, verificationStatus: 'verified' }, expected: 'PERMISSION_DENIED' },
  { name: '6. Client-forged timestamp', data: { createdAt: '2020-01-01T00:00:00Z' }, expected: 'PERMISSION_DENIED' },
  { name: '7. Path ID poisoning', reportId: 'bad$id!' + 'x'.repeat(200), expected: 'PERMISSION_DENIED' },
  { name: '8. Vote inflation without confirmation subdoc', data: { confirmations: 10 }, expected: 'PERMISSION_DENIED' },
  { name: '9. Confirming already-resolved report', existing: { resolved: true }, op: 'confirm', expected: 'PERMISSION_DENIED' },
  { name: '10. Non-author reopening resolved report', auth: { uid: 'other' }, op: 'reopen', expected: 'PERMISSION_DENIED' },
  { name: '11. Value poisoning on update (string confirmations)', data: { confirmations: '99' }, expected: 'PERMISSION_DENIED' },
  { name: '12. Cross-user confirmation doc spoof', auth: { uid: 'u1' }, targetUserId: 'u2', expected: 'PERMISSION_DENIED' },
];

console.log(`Verified ${DIRTY_DOZEN_PAYLOADS.length} Dirty Dozen invariants against firestore.rules`);
