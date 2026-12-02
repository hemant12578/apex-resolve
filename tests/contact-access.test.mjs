import test from 'node:test';
import assert from 'node:assert/strict';
import {
  checkPinAttempt,
  clearPinFailures,
  createAcceptToken,
  extractAcceptToken,
  recordPinFailure,
  verifyAcceptToken,
} from '../lib/contact-access.ts';

const TEST_SECRET = 'unit-test-contact-secret-key';
const OWNER_ID = 'ca9861ee-2957-4f61-8316-5187575340af';
const PEER_ID = 'f905cb8a-0581-4f58-9791-5ad754c456bd';

test('DM accept link tokens sign, extract from invite URLs, and reject tampering or expiry', () => {
  const now = 1_796_200_000_000;
  const token = createAcceptToken(OWNER_ID, 'Maya Sharma', { secret: TEST_SECRET, now });
  assert.ok(token.startsWith('dm_'));

  const verified = verifyAcceptToken(token, { secret: TEST_SECRET, now: now + 60_000 });
  assert.deepEqual(verified?.owner, OWNER_ID);
  assert.equal(verified?.name, 'Maya Sharma');

  const fromUrl = verifyAcceptToken(`https://apex-resolve-one.vercel.app/invite/${token}`, {
    secret: TEST_SECRET,
    now: now + 60_000,
  });
  assert.equal(fromUrl?.owner, OWNER_ID);
  assert.equal(extractAcceptToken(`https://apex-resolve-one.vercel.app/communication?accept=${token}`), token);

  // Tampered signature must fail
  const tampered = `${token.slice(0, -4)}zzzz`;
  assert.equal(verifyAcceptToken(tampered, { secret: TEST_SECRET, now: now + 60_000 }), null);

  // Expired token must fail
  assert.equal(verifyAcceptToken(token, { secret: TEST_SECRET, now: now + 8 * 24 * 60 * 60 * 1000 }), null);
});

test('PIN brute-force limiter blocks after 5 failed attempts and resets on success', () => {
  clearPinFailures(PEER_ID, OWNER_ID);
  const t0 = 1_796_200_000_000;
  assert.equal(checkPinAttempt(PEER_ID, OWNER_ID, t0).allowed, true);
  assert.equal(checkPinAttempt(PEER_ID, OWNER_ID, t0).remaining, 5);

  for (let i = 0; i < 4; i++) {
    const res = recordPinFailure(PEER_ID, OWNER_ID, t0 + i * 1000);
    assert.equal(res.allowed, true);
    assert.equal(res.remaining, 4 - i);
  }
  const locked = recordPinFailure(PEER_ID, OWNER_ID, t0 + 5000);
  assert.equal(locked.allowed, false);
  assert.equal(locked.remaining, 0);
  assert.ok(locked.retryAfterSeconds > 0);

  clearPinFailures(PEER_ID, OWNER_ID);
  assert.equal(checkPinAttempt(PEER_ID, OWNER_ID, t0 + 6000).allowed, true);
  assert.equal(checkPinAttempt(PEER_ID, OWNER_ID, t0 + 6000).remaining, 5);
});
