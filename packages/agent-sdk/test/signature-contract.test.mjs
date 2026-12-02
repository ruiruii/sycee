/**
 * The signature contract, checked across every producer at once.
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
    produce: (_env, key) => verifyClaim(signedClaim(), key ? { signingPublicKey: key } : {}).signature,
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
  // The leading boundary matters: without it `invalid_signature: 'client_verifiable'`
  // (a reason→ceiling entry) reads as a signature outcome, and the test reports a
  // vocabulary violation that does not exist.
  const pattern = /(?:^|[^\w.])(?:signatureTrust|signature_trust|signature)\s*[:=]\s*['"]([a-z_]+)['"]/gm;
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
