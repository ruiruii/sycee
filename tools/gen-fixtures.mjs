#!/usr/bin/env node
/**
 * Generate the cross-language fixture corpus.
 *
 * The fixtures are committed, not generated at test time: a fixture that is
 * rebuilt from the code under test on every run cannot catch a change in that
 * code. Running this script is a deliberate act that shows up as a diff.
 *
 * Two corpora:
 *
 *   specs/fixtures/attempt-identity.json   the §5.5.4 vectors, preimage and digest
 *   specs/fixtures/refusal-cases/          signed claims plus hand-written verdicts
 *
 * The refusal verdicts are written by hand from SPEC §5.5 and §15 — `why` says
 * which sentence each one tests. They are not computed from `verifyClaim`,
 * because a verdict computed from the implementation agrees with the
 * implementation by construction, which is the failure mode this corpus exists
 * to avoid.
 */

import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

import {
  ATTEMPT_IDENTITY_VECTORS,
  ATTEMPT_IDENTITY_SPEC,
  IDENTITY_MEMBERS,
  IDENTITY_SEPARATOR,
  generateKeyPairFromSeed,
  signRefusal,
  canonicalJSON,
  attemptIdentity,
  sha256,
} from '@sycee/core';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const FIXTURES = join(ROOT, 'specs', 'fixtures');
const CASES = join(FIXTURES, 'refusal-cases');

/* ------------------------------------------------------------------ *
 * 1. Attempt identity
 * ------------------------------------------------------------------ */

const identityCorpus = {
  spec: ATTEMPT_IDENTITY_SPEC,
  separator: IDENTITY_SEPARATOR,
  members: [...IDENTITY_MEMBERS],
  note:
    'Every implementation reproduces these digits from the request and the §5.5.4 composition, '
    + 'or it is a different mapping. The preimage is included so a mismatch is readable.',
  vectors: ATTEMPT_IDENTITY_VECTORS.map((v) => ({
    label: v.label,
    request: v.request,
    preimage: v.preimage,
    digest: v.expect,
  })),
};

mkdirSync(FIXTURES, { recursive: true });
writeFileSync(
  join(FIXTURES, 'attempt-identity.json'),
  `${canonicalJSON(identityCorpus)}\n`,
);

/* ------------------------------------------------------------------ *
 * 2. Refusal claims
 * ------------------------------------------------------------------ */

// One key for the whole corpus, derived from a public seed so anyone can
// reproduce the signatures. It signs test claims and nothing else.
const KEYS = generateKeyPairFromSeed('00'.repeat(32));
const PAYEE = '0x1111111111111111111111111111111111111111';
const OTHER_PAYEE = '0x2222222222222222222222222222222222222222';

const REQUEST = {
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
const ID = attemptIdentity(REQUEST, sha256);
const OTHER_REQUEST = { ...REQUEST, amount: '0.020000' };

function baseRow(over = {}) {
  return {
    schema_version: 'sycee/refusal/v0.2',
    decision: 'refused',
    reason: 'wrong_amount',
    reason_detail: 'the authorized amount differs from the price',
    evidence_class: 'client_verifiable',
    attempt_identity: ID,
    resource_id: 'res_search',
    protocol: 'x402',
    settlement: 'not_submitted',
    final: true,
    observed_at: '2026-12-01T00:00:00.000Z',
    signer: { public_key: KEYS.publicKey, role: 'merchant' },
    key_check: 'payee_checked',
    presentation: 1,
    ...over,
  };
}

function claimFrom(row, { tamper = false } = {}) {
  const { refusal, signature } = signRefusal(row, KEYS.privateKey);
  // Built here rather than through exportClaim: that helper stamps an
  // `issued_at`, which would make every regeneration a diff full of timestamps.
  const claim = { type: 'x402-refusal-claim', version: 1, refusal, signature };
  if (tamper) {
    claim.signature = (signature[0] === 'A' ? 'B' : 'A') + signature.slice(1);
  }
  return claim;
}

const cases = [
  {
    file: 'valid-wrong-amount.json',
    why: 'The ordinary case: a client-verifiable reason at its ceiling, a frozen identity that re-derives, a payee distinct from the signing key.',
    row: baseRow(),
    opts: { payTo: PAYEE, request: REQUEST },
    expect: { valid: true, codes: [], signatureTrust: 'not_pinned', notMeasured: [] },
  },
  {
    file: 'ceiling-transfer-chain.json',
    why: '§15.5: "transfer_leg_failed" may not claim chain_verifiable. The row was re-signed outside the constructor, which is exactly how an issuer would edit it after the fact.',
    row: baseRow({
      reason: 'transfer_leg_failed',
      evidence_class: 'chain_verifiable',
      settlement: 'not_submitted',
      legs: { authorization: 'executed', transfer: 'failed' },
    }),
    opts: { payTo: PAYEE, request: REQUEST },
    expect: { valid: false, codes: ['evidence_class'], signatureTrust: 'not_pinned', notMeasured: [] },
  },
  {
    file: 'ceiling-transfer-honest.json',
    why: 'The same event recorded at the class it can support: issuer_asserted.',
    row: baseRow({
      reason: 'transfer_leg_failed',
      evidence_class: 'issuer_asserted',
      legs: { authorization: 'executed', transfer: 'failed' },
    }),
    opts: { payTo: PAYEE, request: REQUEST },
    expect: { valid: true, codes: [], signatureTrust: 'not_pinned', notMeasured: [] },
  },
  {
    file: 'repeat-settlement-mismatch.json',
    why: '§5.5.3: replay_already_settled claims settled. Recording pending is a different statement, not a weaker one.',
    row: baseRow({ reason: 'replay_already_settled', evidence_class: 'issuer_asserted', settlement: 'pending', final: false }),
    opts: { payTo: PAYEE, request: REQUEST },
    expect: { valid: false, codes: ['settlement_contradicts_reason'], signatureTrust: 'not_pinned', notMeasured: [] },
  },
  {
    file: 'pending-marked-final.json',
    why: '§5.5.1: settlement = pending requires final = false. A row that marks it final claims a verdict it does not have.',
    row: baseRow({ reason: 'replay_in_flight', evidence_class: 'issuer_asserted', settlement: 'pending', final: true }),
    opts: { payTo: PAYEE, request: REQUEST },
    expect: { valid: false, codes: ['finality_pending_is_not_final'], signatureTrust: 'not_pinned', notMeasured: [] },
  },
  {
    file: 'identity-mismatch.json',
    why: '§5.5.4: the row carries the identity of a different request (amount 0.010000 vs the 0.020000 presented). A number nobody can re-derive is not an identity.',
    row: baseRow(),
    opts: { payTo: PAYEE, request: OTHER_REQUEST },
    expect: { valid: false, codes: ['attempt_identity'], signatureTrust: 'not_pinned', notMeasured: [] },
  },
  {
    file: 'identity-malformed.json',
    why: 'An identity that is not sha256:<64 hex> is malformed, not merely unverifiable.',
    row: baseRow({ attempt_identity: 'sha256:not-a-digest' }),
    opts: { payTo: PAYEE, request: REQUEST },
    expect: { valid: false, codes: ['attempt_identity'], signatureTrust: 'not_pinned', notMeasured: [] },
  },
  {
    file: 'unknown-reason.json',
    why: '§5.5.2: an unreviewed reason has no ceiling to bound it, so it cannot appear on a row at all.',
    row: baseRow({ reason: 'a_reason_nobody_reviewed', evidence_class: 'issuer_asserted' }),
    opts: { payTo: PAYEE, request: REQUEST },
    expect: { valid: false, codes: ['reason'], signatureTrust: 'not_pinned', notMeasured: [] },
  },
  {
    file: 'signing-key-is-payee.json',
    why: '§5.5.6: one compromise must not both authenticate records and move money.',
    row: baseRow(),
    opts: { payTo: KEYS.publicKey, request: REQUEST },
    expect: { valid: false, codes: ['signing_key_is_payee'], signatureTrust: 'not_pinned', notMeasured: [] },
  },
  {
    file: 'tampered-signature.json',
    why: '§7.3: the bytes no longer match the signature. Nothing else about the row changed.',
    row: baseRow(),
    tamper: true,
    opts: { payTo: PAYEE, request: REQUEST },
    expect: { valid: false, codes: ['signature'], signatureTrust: 'failed', notMeasured: [] },
  },
  {
    file: 'settlement-leg-contradiction.json',
    why: '§15.4: transfer = failed means the transfer did not execute, so nothing can have settled. The two fields describe different events.',
    row: baseRow({
      reason: 'transfer_leg_failed',
      evidence_class: 'issuer_asserted',
      settlement: 'settled',
      legs: { authorization: 'executed', transfer: 'failed' },
    }),
    opts: { payTo: PAYEE, request: REQUEST },
    expect: { valid: false, codes: ['settlement_contradicts_leg'], signatureTrust: 'not_pinned', notMeasured: [] },
  },
  {
    file: 'valid-no-payee.json',
    why: '§5.5.6: without a payee the comparison did not happen. The row is valid, and the check is reported as not measured — not as passed.',
    row: baseRow(),
    opts: { request: REQUEST },
    expect: { valid: true, codes: [], signatureTrust: 'not_pinned', notMeasured: ['signing_key_vs_payee'] },
  },
];

rmSync(CASES, { recursive: true, force: true });
mkdirSync(CASES, { recursive: true });

const manifest = {
  note:
    'Verdicts are written from SPEC §5.5 and §15, not computed from verifyClaim. '
    + 'Both implementations read this file; a disagreement is a bug in one of them.',
  signer: KEYS.publicKey,
  payee: PAYEE,
  otherPayee: OTHER_PAYEE,
  cases: [],
};

for (const item of cases) {
  writeFileSync(join(CASES, item.file), `${canonicalJSON(claimFrom(item.row, { tamper: item.tamper }))}\n`);
  manifest.cases.push({
    file: item.file,
    why: item.why,
    opts: item.opts,
    expect: item.expect,
  });
}

writeFileSync(join(CASES, 'manifest.json'), `${canonicalJSON(manifest)}\n`);

console.log(`wrote ${identityCorpus.vectors.length} identity vectors and ${cases.length} refusal cases`);
