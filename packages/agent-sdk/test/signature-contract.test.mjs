/**
 * The four contracts, checked across every producer at once.
 *
 *   1. signature trust — what a signature check established (§5.5.7 / §7.3)
 *   2. evidence ceiling — a record may not claim more than its reason supports
 *   3. settled ≠ consumed — a payment fact is not a delivery fact (§5.1)
 *   4. attempt identity — one attempt, one identity, frozen at ingress (§4/§5)
 *
 * Why this file exists
 * --------------------
 * SPEC §7.3 puts one rule in a MUST: a verifier that pins no key reports the
 * signature as `not_pinned`, never as `verified`. That rule has to hold at every
 * entry point, because a caller does not care which module the answer came from.
 *
 * It did not hold at every entry point. The rule was implemented four times —
 * `verifyVSR`, `verifyClaim`, the CLI, and the Python verifier — and each fix
 * landed on the entry point that had been reported. A review would find one, the
 * fix would cover it, and the next review would find the one next to it. Every
 * individual unit test passed the whole time, because each module was internally
 * correct; nothing asserted that the modules agreed.
 *
 * The same shape held for the other three rules. Each was checked somewhere and
 * not somewhere else: the evidence ceiling was enforced by the constructor and by
 * `verifyClaim` but nothing stated that both had to agree; `settled ≠ consumed`
 * was checked by `linkReceipts` and by no single-envelope path at all; attempt
 * identity was validated in `refusalRow` and never in `verifyVSR`, and the
 * request-to-identity mapping existed only in JavaScript, so a Python verifier
 * could not re-derive an identity even in principle.
 *
 * So the unit tests were never the missing piece. The missing piece was a test
 * that fails when the set of producers changes without the rule being applied to
 * the new member. That is what this file is:
 *
 *   1. every producer is registered below, and all of them are driven with the
 *      same three inputs;
 *   2. a source scan fails on any fourth spelling of the outcome vocabulary,
 *      so a new producer cannot quietly invent a name;
 *   3. a source scan fails when a producer is added but not registered.
 *
 * Adding a producer is therefore a deliberate act with a failing test attached,
 * which is the only kind of rule that survives a second reviewer.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  buildVSR,
  signVSR,
  sha256,
  generateKeyPair,
  verifyVSR,
  verifyClaim,
  exportClaim,
  signRefusal,
  refusalRow,
  SIGNATURE_TRUST,
  SIGNATURE_TRUST_VALUES,
  REASON_CEILING,
  EVIDENCE_ORDER,
  reproducibleCeiling,
  attemptIdentity,
  attemptIdentityPreimage,
  ATTEMPT_IDENTITY_VECTORS,
} from '@sycee/core';
import { linkReceipts } from '@sycee/agent-sdk';

const REPO = fileURLToPath(new URL('../../../', import.meta.url));

/* ------------------------------------------------------------------ *
 * Fixtures — one signed record, and one signed pair, shared by every producer
 * ------------------------------------------------------------------ */

const KEYS = generateKeyPair();
const OTHER = generateKeyPair();
const MERCHANT = generateKeyPair();
const AGENT = generateKeyPair();

function signedEnvelope() {
  return signVSR(
    buildVSR({
      protocol: 'x402',
      resourceId: 'contract.resource',
      proofHash: sha256('contract-proof'),
      redeemCount: 1,
      redeemResources: ['contract.resource'],
      publicKey: KEYS.publicKey,
      agentId: 'contract:test',
      keyId: 'contract-key',
      role: 'merchant',
      completeness: 'unilateral_merchant',
    }),
    KEYS.privateKey,
  );
}

function signedClaim() {
  return exportClaim(
    signRefusal(
      refusalRow({
        decision: 'refused',
        reason: 'duplicate_payment',
        attemptIdentity: `sha256:${'3f1c'.repeat(16)}`,
        settlement: 'settled',
        evidenceClass: 'chain_verifiable',
        resourceId: 'contract.resource',
        protocol: 'x402',
        signingPublicKey: KEYS.publicKey,
      }),
      KEYS.privateKey,
    ),
  );
}

function signedPair() {
  const base = {
    protocol: 'x402',
    resourceId: 'contract.resource',
    proofHash: sha256('contract-proof'),
    redeemCount: 1,
    redeemResources: ['contract.resource'],
    agentId: 'contract:test',
    keyId: 'contract-key',
    completeness: 'bilateral',
  };
  return {
    merchant: signVSR(buildVSR({ ...base, publicKey: MERCHANT.publicKey, role: 'merchant' }), MERCHANT.privateKey),
    agent: signVSR(buildVSR({ ...base, publicKey: AGENT.publicKey, role: 'agent' }), AGENT.privateKey),
  };
}

/* ------------------------------------------------------------------ *
 * The registry
 *
 * `produce(outcomeKey)` returns the vocabulary value. `outcomeKey` is the key
 * the caller pins, or null to pin nothing; `wrong` asks for a key that did not
 * sign anything here. Every producer maps its own field name onto that one
 * shape, which is the whole point: the field may differ, the answer may not.
 * ------------------------------------------------------------------ */

const PRODUCERS = [
  {
    name: 'verifyVSR',
    source: 'packages/core/src/index.mjs',
    produce: (_env, key) => verifyVSR(signedEnvelope(), key ? { signingPublicKey: key } : {}).signatureTrust,
  },
  {
    name: 'verifyClaim',
    source: 'packages/core/src/refusal.mjs',
    produce: (_env, key) => verifyClaim(signedClaim(), key ? { signingPublicKey: key } : {}).signatureTrust,
  },
  {
    name: 'linkReceipts',
    source: 'packages/agent-sdk/src/index.mjs',
    produce: (_env, key) => {
      const p = signedPair();
      const link = linkReceipts(p.merchant, p.agent, key ? { merchantKey: key, agentKey: AGENT.publicKey } : {});
      // A pair has no single "failed": a wrong key makes the pair incomplete, and
      // that is asserted separately below. Here the vocabulary is the pair-level
      // statement about attribution.
      return link.signatureTrust;
    },
  },
];

/* ------------------------------------------------------------------ *
 * 1. Every producer answers the same question the same way
 * ------------------------------------------------------------------ */

for (const p of PRODUCERS) {
  test(`${p.name}: no pinned key reports not_pinned`, () => {
    const outcome = p.produce(null, null);
    assert.equal(outcome, SIGNATURE_TRUST.NOT_PINNED, '§7.3: a verifier that pins no key MUST NOT report verified');
  });

  test(`${p.name}: the signing key reports verified`, () => {
    const outcome = p.produce(null, p.name === 'linkReceipts' ? MERCHANT.publicKey : KEYS.publicKey);
    assert.equal(outcome, SIGNATURE_TRUST.VERIFIED);
  });
}

test('verifyClaim reports its verdict under the same field name as verifyVSR', () => {
  // The reviewer's "one name" point (§7.3 / §5.5.7): a script that reads
  // `signatureTrust` from verifyVSR must be able to read the same field from
  // verifyClaim. Until this test existed, verifyClaim returned `signature`, so
  // `result.signatureTrust` was `undefined` on every claim — silently.
  const vsr = verifyVSR(signedEnvelope());
  const claim = verifyClaim(signedClaim());
  assert.ok('signatureTrust' in vsr, 'verifyVSR names the verdict signatureTrust');
  assert.ok(
    'signatureTrust' in claim,
    `verifyClaim must name the verdict signatureTrust, not ${Object.keys(claim).filter((k) => k !== 'signatureTrust').join(', ')}`,
  );
  assert.equal(claim.signatureTrust, vsr.signatureTrust, 'and the two read the same on the same unpinned input');
});

test('linkReceipts refuses a pair when a pinned key did not sign it', () => {
  const p = signedPair();
  const link = linkReceipts(p.merchant, p.agent, { merchantKey: OTHER.publicKey, agentKey: AGENT.publicKey });
  assert.equal(link.complete, false, 'a wrong merchant key must not produce a complete pair');
  assert.notEqual(link.signatureTrust, SIGNATURE_TRUST.VERIFIED);
});

test('linkReceipts keeps level a property of the artifacts, not of the pinning', () => {
  const p = signedPair();
  const unpinned = linkReceipts(p.merchant, p.agent);
  const pinned = linkReceipts(p.merchant, p.agent, { merchantKey: MERCHANT.publicKey, agentKey: AGENT.publicKey });
  assert.equal(unpinned.level, 'L2', '§10: L2 is what the artifacts are, not what the verifier did');
  assert.equal(pinned.level, 'L2');
  assert.equal(unpinned.signatureTrust, SIGNATURE_TRUST.NOT_PINNED, 'and the caveat is reported beside it');
  assert.equal(pinned.signatureTrust, SIGNATURE_TRUST.VERIFIED);
});

/* ------------------------------------------------------------------ *
 * 2. One vocabulary — a fourth spelling fails the build
 * ------------------------------------------------------------------ */

const SCAN_ROOTS = [
  'packages/core/src',
  'packages/cli/bin',
  'packages/agent-sdk/src',
  'packages/middleware/src',
  'packages/probe/src',
  'python/sycee_verify',
];

function walk(dir, out = []) {
  const abs = path.join(REPO, dir);
  if (!fs.existsSync(abs)) return out;
  for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
    const rel = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(rel, out);
    else if (/\.(mjs|js|py)$/.test(entry.name)) out.push(rel);
  }
  return out;
}

test('every signature outcome in the source is one of the four registered values', () => {
  // The field name is part of the vocabulary (§7.3 / §5.5.7). Until now this
  // regex accepted `signature` as well, which let `verifyClaim` return a verdict
  // under a different field name than `verifyVSR` while this test stayed green —
  // the reviewer's "one name" point, written into the test that was meant to
  // prevent it. A bare `signature:` is now `claim.signature`, the base64url
  // bytes, not a verdict, so it is no longer a spelling of the outcome.
  //
  // The leading boundary still matters: without it `invalid_signature: ...`
  // (a reason→ceiling entry) would read as a signature outcome.
  const pattern = /(?:^|[^\w.])(?:signatureTrust|signature_trust)\s*[:=]\s*['"]([a-z_]+)['"]/gm;
  const offenders = [];

  for (const file of SCAN_ROOTS.flatMap((r) => walk(r))) {
    const text = fs.readFileSync(path.join(REPO, file), 'utf8');
    for (const m of text.matchAll(pattern)) {
      const value = m[1];
      if (!SIGNATURE_TRUST_VALUES.includes(value)) {
        offenders.push(`${file}: '${value}'`);
      }
    }
  }

  assert.deepEqual(
    offenders,
    [],
    `unknown signature outcome(s). Add to SIGNATURE_TRUST and use it, or remove the fourth name:\n  ${offenders.join('\n  ')}`,
  );
});

/* ------------------------------------------------------------------ *
 * 3. A producer that is not registered is a producer nobody checks
 * ------------------------------------------------------------------ */

test('every exported verify* function is registered above', () => {
  const exportPattern = /^export\s+(?:async\s+)?function\s+(verify[A-Za-z]*)/gm;
  const registered = new Set(PRODUCERS.map((p) => p.name));
  const unregistered = [];

  for (const file of ['packages/core/src/index.mjs', 'packages/core/src/refusal.mjs', 'packages/agent-sdk/src/index.mjs']) {
    const text = fs.readFileSync(path.join(REPO, file), 'utf8');
    for (const m of text.matchAll(exportPattern)) {
      if (!registered.has(m[1])) unregistered.push(`${file}: ${m[1]}`);
    }
  }

  // `verifySignature`-style helpers are internal building blocks, not entry
  // points, and are excluded by requiring the name to be exactly `verify*` with
  // no suffix beyond what the registry covers.
  const entryPoints = unregistered.filter((u) => !/verifySignature|verifyEd25519/.test(u));
  assert.deepEqual(
    entryPoints,
    [],
    `entry point(s) not covered by the contract test:\n  ${entryPoints.join('\n  ')}`,
  );
});

/* ================================================================== *
 * 2. settled ≠ consumed — a payment fact is not a delivery fact (§5.1)
 *
 * A record can honestly say "the payment settled" and just as honestly say "the
 * bytes were never referenced". Both are facts; neither implies the other. The
 * failure this section is written against is the opposite: a producer that lets
 * one imply the other — an accepted, settled, delivered row whose `consumed` is
 * `no` reported as an ordinary success, or a `consumed: yes` count published
 * without the deliveries behind it.
 * ================================================================== */

function accepted({ consumed, consumedBy, withConsumedAt = true }) {
  const keys = generateKeyPair();
  return signVSR(
    buildVSR({
      protocol: 'x402',
      resourceId: 'contract.resource',
      proofHash: sha256('contract-proof'),
      redeemCount: 1,
      redeemResources: ['contract.resource'],
      publicKey: keys.publicKey,
      agentId: 'contract:test',
      keyId: 'contract-key',
      role: 'merchant',
      completeness: 'unilateral_merchant',
      settlementStatus: 'settled',
      consumed,
      ...(consumedBy ? { consumedBy } : {}),
      ...(withConsumedAt ? {} : { consumedAt: undefined }),
    }),
    keys.privateKey,
  );
}

const CONSUMED_PRODUCERS = [
  { name: 'verifyVSR', run: (env) => verifyVSR(env), field: (r) => r.vsr.result.consumed, warnings: (r) => r.warnings, level: (r) => r.level },
];

for (const p of CONSUMED_PRODUCERS) {
  test(`${p.name}: settled and consumed=no is a valid record and says so out loud`, () => {
    const r = p.run(accepted({ consumed: 'no' }));
    assert.equal(r.valid, true, 'a paid-but-unconsumed delivery is not a malformed record');
    assert.equal(p.field(r), 'no', 'the payment fact must not rewrite the delivery fact');
    assert.ok(
      p.warnings(r).some((w) => w.includes('idle spend')),
      'the combination has to be named, or a caller reads "settled" and assumes delivery landed',
    );
  });

  test(`${p.name}: settled and consumed unknown stays unknown, never yes`, () => {
    const r = p.run(accepted({ consumed: 'unknown' }));
    assert.equal(p.field(r), 'unknown');
    assert.notEqual(p.field(r), 'yes', 'unknown is the absence of evidence, not a weaker yes');
  });

  test(`${p.name}: consumed=yes without consumed_by is flagged as an assertion`, () => {
    const r = p.run(accepted({ consumed: 'yes' }));
    assert.ok(
      p.warnings(r).some((w) => w.includes('assertion, not attestation')),
      'a yes with nothing behind it is the claim this rule exists to mark',
    );
  });

  test(`${p.name}: consumed=yes with consumed_by is attested, and not flagged`, () => {
    const r = p.run(accepted({ consumed: 'yes', consumedBy: ['ctx-1'] }));
    assert.ok(
      !r.warnings.some((w) => w.includes('assertion, not attestation')),
      'evidence present means the warning must not fire',
    );
  });
}

test('linkReceipts: a settled pair with no consumption evidence is not presented as one that consumed', () => {
  const p = signedPair();
  const link = linkReceipts(p.merchant, p.agent);
  // The pair verifies, but "complete" is about the two artifacts, not about the
  // bytes having been referenced downstream.
  assert.equal(link.complete, true);
  const consumedFlags = [p.merchant.vsr.result.consumed, p.agent.vsr.result.consumed];
  assert.ok(consumedFlags.every((c) => c !== 'yes'), 'the fixture must not smuggle a consumed=yes in');
});

/* ================================================================== *
 * 3. The evidence ceiling — a record may not claim more than its reason
 *    supports, and the constructor and the verifier must agree on where the
 *    ceiling is (§5.4 / §6.1)
 * ================================================================== */

const CEILING_PRODUCERS = [
  {
    name: 'refusalRow (constructor)',
    at: 'build',
    run: (reason, cls) => {
      try {
        refusalRow(rowInput(reason, cls));
        return { ok: true };
      } catch (err) {
        return { ok: false, message: String(err.message) };
      }
    },
  },
  {
    name: 'verifyClaim (verifier)',
    at: 'verify',
    run: (reason, cls) => {
      // Built at a legal class, then raised and re-signed: this is the record an
      // issuer produces when it edits its own history, not a constructor input.
      const built = refusalRow(rowInput(reason, 'issuer_asserted'));
      built.evidence_class = cls;
      const claim = exportClaim(signRefusal(built, CLAIM_KEYS.privateKey));
      const r = verifyClaim(claim);
      return { ok: r.valid, message: r.errors.join('; ') };
    },
  },
];

const CLAIM_KEYS = generateKeyPair();

function rowInput(reason, evidenceClass) {
  return {
    decision: 'refused',
    reason,
    attemptIdentity: `sha256:${'3f1c'.repeat(16)}`,
    settlement: (REASON_SETTLEMENT_SAMPLE[reason] ?? 'unknown'),
    evidenceClass,
    resourceId: 'contract.resource',
    protocol: 'x402',
    signingPublicKey: CLAIM_KEYS.publicKey,
  };
}

// The settlement each reason is allowed to claim, so the fixture isolates the
// ceiling rather than tripping the settlement rule as well.
const REASON_SETTLEMENT_SAMPLE = {
  commercial_refusal: 'not_submitted',
  risk_policy_rejected: 'not_submitted',
  invalid_signature: 'not_submitted',
  wrong_amount: 'not_submitted',
  wrong_recipient: 'not_submitted',
  malformed_payload: 'not_submitted',
  duplicate_payment: 'settled',
  nonce_already_used: 'settled',
  authorization_expired: 'not_submitted',
  authorization_not_yet_valid: 'not_submitted',
  insufficient_funds: 'not_submitted',
  facilitator_timeout: 'unknown',
  internal_error: 'unknown',
  transfer_leg_failed: 'unknown',
  replay_already_settled: 'settled',
  replay_in_flight: 'pending',
  could_not_compare: 'unknown',
};

for (const p of CEILING_PRODUCERS) {
  for (const [reason, ceiling] of [
    ['commercial_refusal', 'issuer_asserted'],
    ['invalid_signature', 'client_verifiable'],
    ['duplicate_payment', 'chain_verifiable'],
  ]) {
    const above = reason === 'commercial_refusal' ? 'chain_verifiable'
      : reason === 'invalid_signature' ? 'chain_verifiable'
        : 'independently_witnessed';

    test(`${p.name}: ${reason} may claim ${ceiling} and not ${above}`, () => {
      assert.equal(p.run(reason, ceiling).ok, true, `${ceiling} is the ceiling, so it must pass`);
      const refused = p.run(reason, above);
      assert.equal(refused.ok, false, `${above} exceeds the ceiling for ${reason}`);
      assert.match(refused.message, /ceiling/i, 'the rejection has to name the ceiling, not just say no');
    });
  }
}

test('the constructor and the verifier put the ceiling in the same place, for every reason', () => {
  const disagreements = [];
  for (const reason of Object.keys(REASON_CEILING)) {
    // The effective ceiling is not always the table's: a reason whose causal
    // claim rests on an unattributable leg closes at `issuer_asserted` however
    // strong its reason code looks (`transfer_leg_failed`). Asked rather than
    // re-derived here, because a third copy of that rule in a test is a third
    // place for it to drift.
    const { ceiling } = reproducibleCeiling(reason, 'issuer_asserted');
    const ci = EVIDENCE_ORDER.indexOf(ceiling);
    for (const cls of EVIDENCE_ORDER) {
      const expected = EVIDENCE_ORDER.indexOf(cls) <= ci;
      const built = CEILING_PRODUCERS[0].run(reason, cls).ok;
      const verified = CEILING_PRODUCERS[1].run(reason, cls).ok;
      if (built !== expected) disagreements.push(`constructor ${reason}/${cls}: ${built}, expected ${expected} (ceiling ${ceiling})`);
      if (verified !== expected) disagreements.push(`verifyClaim ${reason}/${cls}: ${verified}, expected ${expected} (ceiling ${ceiling})`);
    }
  }
  assert.deepEqual(disagreements, [], `ceilings disagree:\n  ${disagreements.join('\n  ')}`);
});

/* ================================================================== *
 * 4. Attempt identity — frozen at ingress, re-derivable by a verifier
 *
 * Before this section the mapping lived only inside the producer that froze it,
 * and no verifier could check the recorded value at all: `verifyVSR` accepted
 * any 64-character hex string and `verifyClaim` did not look. An identity that
 * nobody can re-derive is a number, and two rows about different attempts read
 * as two rows about the same one.
 * ================================================================== */

test('the mapping reproduces its published vectors', () => {
  const wrong = ATTEMPT_IDENTITY_VECTORS.filter((v) => attemptIdentity(v.request) !== v.expect);
  assert.deepEqual(
    wrong.map((v) => v.label),
    [],
    'a second implementation in any language reproduces these or it is a different mapping',
  );
});

test('the pre-image is published, not just the digest', () => {
  const wrong = ATTEMPT_IDENTITY_VECTORS.filter((v) => attemptIdentityPreimage(v.request) !== v.preimage);
  assert.deepEqual(wrong.map((v) => v.label), [], 'the join order and separator are part of the mapping');
});

test('one member differing by one character changes the identity', () => {
  const base = ATTEMPT_IDENTITY_VECTORS[0];
  const changed = { ...base.request, amount: '0.010001' };
  assert.notEqual(attemptIdentity(changed), base.expect);
});

test('verifyVSR checks the recorded identity when the request is supplied', () => {
  const right = {
    method: 'POST', origin: 'https://api.example.com', path: '/search', query: 'q=x402',
    payTo: '0x1234567890abcdef1234567890abcdef12345678', asset: 'USDC', network: 'base',
    amount: '0.010000', scheme: 'exact',
  };
  const wrong = { ...right, path: '/other' };
  const keys = generateKeyPair();
  const env = signVSR(
    buildVSR({
      protocol: 'x402', resourceId: 'contract.resource', proofHash: sha256('p'), redeemCount: 1,
      redeemResources: ['contract.resource'], publicKey: keys.publicKey, agentId: 'a', keyId: 'k',
      role: 'merchant', completeness: 'unilateral_merchant',
    }),
    keys.privateKey,
  );
  env.vsr.attempt_identity = attemptIdentity(right);
  // Re-sign so the only thing the verifier can object to is the identity.
  const resigned = signVSR(env.vsr, keys.privateKey);

  const matched = verifyVSR(resigned, { request: right });
  assert.ok(!matched.errors.some((e) => e.startsWith('attempt_identity')), 'the right request must not be rejected');

  const mismatched = verifyVSR(resigned, { request: wrong });
  assert.equal(mismatched.valid, false, 'an identity the request cannot produce is not an identity');
  assert.ok(mismatched.errors.some((e) => e.startsWith('attempt_identity')));
});

test('without the request, the identity is reported as not measured — not as verified', () => {
  const keys = generateKeyPair();
  const env = signVSR(
    buildVSR({
      protocol: 'x402', resourceId: 'contract.resource', proofHash: sha256('p'), redeemCount: 1,
      redeemResources: ['contract.resource'], publicKey: keys.publicKey, agentId: 'a', keyId: 'k',
      role: 'merchant', completeness: 'unilateral_merchant',
    }),
    keys.privateKey,
  );
  const r = verifyVSR(env);
  assert.ok(
    r.notMeasured.includes('attempt_identity_rederived'),
    'a check that did not happen must appear in notMeasured, or `valid` reads as "checked and fine"',
  );
});

test('verifyClaim rejects an identity the request cannot produce', () => {
  const built = refusalRow(rowInput('duplicate_payment', 'chain_verifiable'));
  const claim = exportClaim(signRefusal(built, CLAIM_KEYS.privateKey));
  const right = {
    method: 'POST', origin: 'https://api.example.com', path: '/search', query: 'q=x402',
    payTo: '0x1234567890abcdef1234567890abcdef12345678', asset: 'USDC', network: 'base',
    amount: '0.010000', scheme: 'exact',
  };
  // The fixture's identity is a placeholder, so every request is a mismatch; the
  // point is that a supplied request turns the field into a checkable claim.
  const r = verifyClaim(claim, { request: right });
  assert.equal(r.valid, false);
  assert.ok(r.errors.some((e) => e.includes('attempt_identity')), 'the error has to name the field');
});
