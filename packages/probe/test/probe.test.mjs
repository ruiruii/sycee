import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EMPTY_DATA_HASH, deriveRedeemCount } from '@sycee/adapter-automaton';
import { generateKeyPair } from '@sycee/core';
import { readFileSync } from 'node:fs';
import {
  probe,
  signReport,
  verifyReport,
  runPredicates,
  TOOL,
} from '../src/index.mjs';
import {
  predicateHashIntegrity,
  predicateChainContinuity,
  predicateKeyHistoryAware,
  predicateContentBinding,
  predicateSettlementTrivalued,
} from '../src/predicates.mjs';

const reHash = (s) => createHash('sha256').update(s, 'utf8').digest('hex');
const SHA = (hex) => `sha256:${hex}`;
const FP = SHA('a'.repeat(64));
const ATTEMPTS = [{ txHash: SHA('b'.repeat(64)).replace('sha256:', '0x'), resourceId: 'search.v1', settled: true }];
const FORMS = deriveRedeemCount([], { fingerprint: FP, attempts: ATTEMPTS }).forms;

function entry(i, prevHash, dataHash, extra = {}) {
  const timestamp = new Date(Date.UTC(2026, 8, 30, 12, 21, i)).toISOString();
  return { index: i, prevHash, timestamp, dataHash, ...extra, hash: reHash(`${prevHash}|${timestamp}|${dataHash}`) };
}

/** A clean ledger: contiguous, hashes correct, history published, one bound entry. */
function goodLedger() {
  const e0 = entry(0, SHA('0'.repeat(64)), EMPTY_DATA_HASH, { keyId: 'k1', signature: 'x' });
  const e1 = entry(1, e0.hash, FORMS[0].dataHash, { keyId: 'k1', signature: 'x' });
  const e2 = entry(2, e1.hash, SHA('c'.repeat(64)), { keyId: 'k1', signature: 'x' });
  return {
    entries: [e0, e1, e2],
    pubkey: { keyId: 'k1', algorithm: 'ECDSA-P256-SHA256', history: [{ keyId: 'k0', publicKey: 'pem' }] },
    total: 3,
  };
}

const FIX = {
  async loadFile(p) {
    return JSON.parse(JSON.stringify(GOOD));
  },
};
const GOOD = goodLedger();

test('P1 hashIntegrity: passes on a correctly-constructed ledger', () => {
  const p = predicateHashIntegrity(GOOD.entries);
  assert.equal(p.status, 'pass');
  assert.equal(p.level, 'L0');
});

test('P1 hashIntegrity: fails when an entry hash is wrong', () => {
  const bad = GOOD.entries.map((e, i) => (i === 0 ? { ...e, hash: reHash('tampered') } : e));
  const p = predicateHashIntegrity(bad);
  assert.equal(p.status, 'fail');
});

test('P2 chainContinuity: detects a broken prevHash link', () => {
  const broken = GOOD.entries.map((e, i) => (i === 2 ? { ...e, prevHash: 'sha256:' + '9'.repeat(64) } : e));
  const p = predicateChainContinuity(broken);
  assert.equal(p.status, 'fail');
});

test('P3 keyHistoryAware: passes when history is published', () => {
  assert.equal(predicateKeyHistoryAware(GOOD.pubkey).status, 'pass');
});

test('P3 keyHistoryAware: pending without a pubkey document', () => {
  assert.equal(predicateKeyHistoryAware(null).status, 'pending');
});

test('P4 contentBinding: reports a gap when empty-object entries exist', () => {
  const p = predicateContentBinding(GOOD.entries);
  assert.equal(p.status, 'gap');
  assert.equal(p.evidence.empty, 1);
  assert.equal(p.evidence.total, 3);
});

test('P4 contentBinding: passes when no entry signs an empty object', () => {
  const clean = GOOD.entries.map((e) => ({ ...e, dataHash: SHA('d'.repeat(64)) }));
  assert.equal(predicateContentBinding(clean).status, 'pass');
});

test('P5/P6 settlement linkage: pending without a fingerprint', () => {
  const preds = runPredicates(GOOD, { fingerprint: null, attempts: [] });
  const link = preds.find((p) => p.id === 'evidence.settlementLinkage');
  const red = preds.find((p) => p.id === 'evidence.redeemCountDerivable');
  assert.equal(link.status, 'pending');
  assert.equal(red.status, 'pending');
});

test('P5/P6 settlement linkage: binds when a fingerprinted entry is present', () => {
  const preds = runPredicates(GOOD, { fingerprint: FP, attempts: ATTEMPTS });
  const link = preds.find((p) => p.id === 'evidence.settlementLinkage');
  const red = preds.find((p) => p.id === 'evidence.redeemCountDerivable');
  assert.equal(link.status, 'pass');
  assert.equal(red.status, 'pass');
  assert.equal(link.evidence.redeemCount, 1);
});

test('P7 settlement trivaluation: info when no status field exists', () => {
  const p = runPredicates(GOOD, {}).find((x) => x.id === 'evidence.settlementTrivalued');
  assert.equal(p.status, 'info');
});

test('P7 settlement trivaluation: pass when a settlement field is present', () => {
  const ents = [{ index: 0, prevHash: 'x', dataHash: 'y', settlementStatus: 'settled' }];
  const p = predicateSettlementTrivalued(ents);
  assert.equal(p.status, 'pass');
  assert.equal(p.evidence.distribution.settled, 1);
});

test('probe offline: runs all predicates and summarizes', async () => {
  const report = await probe({ fromFile: 'ledger.json', loadFile: FIX.loadFile });
  assert.equal(report.target.mode, 'offline');
  assert.equal(report.predicates.length, 7);
  assert.equal(report.summary.total, 7);
  // With our good ledger + fingerprint: linkage passes, so no failure.
  const withFp = await probe({ fromFile: 'ledger.json', fingerprint: FP, attempts: ATTEMPTS, loadFile: FIX.loadFile });
  assert.equal(withFp.summary.fail, 0);
  assert.ok(withFp.summary.levels.L2);
});

test('sign + verify round-trips; tampering breaks verification', () => {
  const report = {
    tool: 'gates-probe',
    version: '0.1.0',
    generated_at: new Date().toISOString(),
    target: { origin: 'x', protocol: 'x402', adapter: 'automaton', mode: 'offline', fingerprintSupplied: false },
    predicates: [{ id: 'p', status: 'pass', level: 'L0', message: 'ok' }],
    raw: { entryCount: 1 },
  };
  const kp = generateKeyPair();
  const signed = signReport(report, kp.privateKey);
  assert.equal(verifyReport(signed).valid, true);

  const tampered = JSON.parse(JSON.stringify(signed));
  tampered.report.predicates[0].status = 'fail';
  assert.equal(verifyReport(tampered).valid, false);

  assert.equal(verifyReport({ report, signature: 'x' }).valid, false);
});

/* ------------------------------------------------------------------ *
 * §7.3 for the probe: `valid` and `signatureTrust` are two dimensions.
 *
 * Until 0.5.2 this function returned only `{valid}` and the CLI printed
 * "signature verifies" for a check that had pinned nothing — the same shape of
 * finding Romeo raised against verifyClaim, in the one producer that had not
 * been brought into the vocabulary.
 * ------------------------------------------------------------------ */

function signedReport() {
  const report = {
    tool: 'gates-probe',
    version: '0.1.0',
    generated_at: new Date().toISOString(),
    target: { origin: 'x', protocol: 'x402', adapter: 'automaton', mode: 'offline', fingerprintSupplied: false },
    predicates: [{ id: 'p', status: 'pass', level: 'L0', message: 'ok' }],
    raw: { entryCount: 1 },
  };
  const kp = generateKeyPair();
  return signReport(report, kp.privateKey);
}

test('an unpinned report check reports not_pinned and keeps valid true', () => {
  const signed = signedReport();
  const r = verifyReport(signed);
  // The record is intact — that is a real, useful result. Reporting it as a
  // failure would break the case the tool exists for: a third party verifying
  // an observer's report without holding the observer's key.
  assert.equal(r.valid, true, 'an intact record is intact, pinned or not');
  assert.equal(r.signatureTrust, 'not_pinned');
  assert.ok(r.warning && r.warning.includes('not that the key belongs to'), 'the result must say what it did not establish');
});

test('pinning the signer reports verified', () => {
  const signed = signedReport();
  const r = verifyReport(signed, { signingPublicKey: signed.signer.public_key });
  assert.equal(r.valid, true);
  assert.equal(r.signatureTrust, 'verified');
  assert.equal(r.warning, undefined, 'a pinned check has nothing to disclaim');
});

test('a pinned key that did not sign is failed, not a weaker pass', () => {
  const signed = signedReport();
  const other = generateKeyPair();
  const r = verifyReport(signed, { signingPublicKey: other.publicKey });
  assert.equal(r.valid, false);
  assert.equal(r.signatureTrust, 'failed');
  assert.ok(r.error.includes('not the pinned'), 'the error must name the reason');
});

test('the pin-mismatch error shows keys short enough to compare by eye', () => {
  // Full SPKI keys are ~80 characters each and two of them side by side cannot
  // be compared in a terminal. A prefix taken from offset 0 is also useless:
  // every ed25519 SPKI shares the same leading bytes, so the first version of
  // this message showed "...MCowBQYD..." for both keys.
  const signed = signedReport();
  const other = generateKeyPair();
  const r = verifyReport(signed, { signingPublicKey: other.publicKey });
  assert.ok(r.error.length < 160, `error should be readable, got ${r.error.length} chars`);
  assert.ok(!r.error.includes('MCowBQYD'), 'must not print the common SPKI header');
  const shown = r.error.match(/ed25519:…[^,]+…[0-9A-Za-z_-]{6}/g) ?? [];
  assert.equal(shown.length, 2, 'both keys must be identifiable');
  assert.notEqual(shown[0], shown[1], 'the two keys must not look the same');
});

test('a tampered report is failed even when unpinned', () => {
  const signed = signedReport();
  signed.report.predicates[0].status = 'fail';
  const r = verifyReport(signed);
  assert.equal(r.valid, false);
  assert.equal(r.signatureTrust, 'failed');
});

test('a malformed envelope reports absent, not a missing field', () => {
  // The same shape rule as verifyClaim/verifyVSR: every path returns the trust
  // verdict, so a caller reading only that field never gets `undefined`.
  for (const input of [null, undefined, {}, { report: {} }, { report: {}, signature: 5 }]) {
    const r = verifyReport(input);
    assert.equal(r.valid, false);
    assert.equal(r.signatureTrust, 'absent', `verifyReport(${JSON.stringify(input)}) must report absent`);
  }
});

test('probe requires a target or a file', async () => {
  await assert.rejects(() => probe({}), /target|fromFile/);
});

test('the reported version is the package version, not a second copy of it', async () => {
  // It was a literal '0.1.0' while the package shipped 0.3.4, so every signed
  // report named a version that no longer existed. A report is evidence; a wrong
  // version in evidence is a defect, so the constant reads package.json.
  const { VERSION } = await import('../src/index.mjs');
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(VERSION, pkg.version);
});

test('a signed report carries the package version', async () => {
  const { VERSION } = await import('../src/index.mjs');
  const kp = generateKeyPair();
  const signed = signReport(
    { tool: TOOL, version: VERSION, generated_at: 'x', target: { origin: 'x' }, predicates: [], raw: {} },
    kp.privateKey,
  );
  assert.equal(signed.report.version, VERSION);
  assert.notEqual(signed.report.version, '0.1.0', 'the old hard-coded literal');
});
