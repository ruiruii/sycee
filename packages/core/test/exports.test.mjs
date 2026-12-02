import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SIGNATURE_TRUST,
  SIGNATURE_TRUST_VALUES,
  isSignatureTrust,
  canonicalJSON,
  canonicalBytes,
  generateKeyPair,
  generateKeyPairFromSeed,
  loadPrivateKey,
  nowISO,
  freshnessSeconds,
  attemptIdentity,
  isAttemptIdentity,
  checkAttemptIdentity,
  sha256,
} from '../src/index.mjs';

/**
 * The exports that the exit gate (conformance/exits) flags when no test names
 * them. Each is a small, self-contained decision or helper; the test that names
 * it is what turns "it exists" into "it is correct".
 */

test('isSignatureTrust recognises exactly the vocabulary it defines', () => {
  for (const value of SIGNATURE_TRUST_VALUES) {
    assert.equal(isSignatureTrust(value), true, value);
  }
  assert.equal(isSignatureTrust('bogus'), false);
  assert.equal(isSignatureTrust(''), false);
  assert.equal(isSignatureTrust(SIGNATURE_TRUST.VERIFIED), true);
});

test('canonicalBytes is the UTF-8 form of canonicalJSON', () => {
  const value = { b: 2, a: 1, s: 'x' };
  const bytes = canonicalBytes(value);
  assert.ok(Buffer.isBuffer(bytes));
  assert.equal(bytes.toString('utf8'), canonicalJSON(value));
});

test('generateKeyPairFromSeed is deterministic and shaped like generateKeyPair', () => {
  const seed = 'ab'.repeat(32); // 32 bytes -> 64 hex chars
  const a = generateKeyPairFromSeed(seed);
  const b = generateKeyPairFromSeed(seed);
  assert.deepEqual(a, b, 'the same seed must derive the same keypair');
  assert.match(a.publicKey, /^ed25519:/);
  assert.match(a.privateKey, /^ed25519-priv:/);
  assert.notEqual(a.publicKey, generateKeyPair().publicKey, 'a fresh key must not collide');
  assert.throws(() => generateKeyPairFromSeed('ff'), /32 bytes/);
});

test('loadPrivateKey turns a private reference back into a usable key', () => {
  const kp = generateKeyPair();
  const key = loadPrivateKey(kp.privateKey);
  assert.equal(key.type, 'private');
  assert.equal(key.asymmetricKeyType, 'ed25519');
});

test('nowISO returns a millisecond-precision ISO-8601 timestamp', () => {
  assert.match(nowISO(), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
});

test('freshnessSeconds is the clamped whole-second gap', () => {
  const t0 = '2026-01-01T00:00:00.000Z';
  const t5 = '2026-01-01T00:00:05.000Z';
  assert.equal(freshnessSeconds(t0, t5), 5);
  assert.equal(freshnessSeconds(t5, t0), 0, 'a negative gap clamps to 0');
  assert.equal(freshnessSeconds('not a time', t5), 0, 'an unparseable time clamps to 0');
});

test('isAttemptIdentity accepts only sha256:<64 hex>', () => {
  const hex64 = 'a'.repeat(64);
  assert.equal(isAttemptIdentity(`sha256:${hex64}`), true);
  assert.equal(isAttemptIdentity(`sha256:${'g'.repeat(64)}`), false, 'g is not hex');
  assert.equal(isAttemptIdentity(`sha256:${'a'.repeat(63)}`), false, 'too short');
  assert.equal(isAttemptIdentity(`sha1:${hex64}`), false, 'wrong prefix');
  assert.equal(isAttemptIdentity(123), false, 'not a string');
});

test('checkAttemptIdentity distinguishes matches, mismatch, malformed, not_measured', () => {
  const request = {
    method: 'POST',
    origin: 'https://api.example.com',
    path: '/search',
    query: 'q=x402',
    payTo: '0x1234567890abcdef1234567890abcdef12345678',
    asset: 'USDC',
    network: 'base',
    amount: '0.010000',
    scheme: 'exact',
  };
  const identity = attemptIdentity(request, sha256);

  const matches = checkAttemptIdentity({ claimed: identity, request, hash: sha256 });
  assert.equal(matches.ok, true);
  assert.equal(matches.code, 'matches');

  const mismatch = checkAttemptIdentity({
    claimed: identity,
    request: { ...request, amount: '0.020000' },
    hash: sha256,
  });
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.code, 'mismatch');

  const malformed = checkAttemptIdentity({ claimed: 'not-an-identity', request, hash: sha256 });
  assert.equal(malformed.ok, false);
  assert.equal(malformed.code, 'malformed');

  const notMeasured = checkAttemptIdentity({ claimed: identity, request: null, hash: sha256 });
  assert.equal(notMeasured.ok, true);
  assert.equal(notMeasured.code, 'not_measured');
});
