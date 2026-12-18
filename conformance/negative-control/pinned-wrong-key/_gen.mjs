/**
 * One-shot generator for the `pinned-wrong-key` negative control.
 *
 * Produces fixed bytes so the fixture is reproducible by anyone, independent of
 * this repository's runtime. The canonical bytes and the signature are written
 * out as base64; `checker.mjs` verifies against those fixed bytes with only
 * node:crypto, so a third party can ingest the fixture without depending on
 * @sycee/core.
 *
 * Re-run this only to audit the bytes; do not change the seeds or the inputs,
 * or the fixture stops being the vector it documents.
 */
import { writeFileSync } from 'node:fs';
import { generateKeyPairFromSeed, buildVSR, signVSR, canonicalBytes } from '../../../packages/core/src/index.mjs';

const SIGNER_SEED = '00'.repeat(31) + '01'; // 32 bytes, deterministic
const WRONG_SEED = '00'.repeat(31) + '02';  // a key that did NOT sign

const signer = generateKeyPairFromSeed(SIGNER_SEED);
const wrong = generateKeyPairFromSeed(WRONG_SEED);

const vsr = buildVSR({
  protocol: 'x402',
  resourceId: 'fixture.pinned-wrong-key.v1',
  proofHash: 'sha256:' + 'ab'.repeat(32),
  redeemCount: 1,
  redeemResources: ['fixture.pinned-wrong-key.v1'],
  publicKey: signer.publicKey,
  agentId: 'fixture:merchant',
  keyId: 'fixture-key',
  role: 'merchant',
  completeness: 'unilateral_merchant',
  deliveredAt: '2026-12-18T00:00:00.000Z',
});

const envelope = signVSR(vsr, signer.privateKey);
const canonical = canonicalBytes(vsr);

const manifest = {
  id: 'pinned-wrong-key',
  kind: 'negative-control',
  layer: 'signature-trust',
  assertion:
    'A verifier that pins a key which did NOT sign the record MUST report `failed`, never `verified` (SYCEE SPEC §7.3; the vocabulary is verified / not_pinned / failed / absent).',
  reference: 'SYCEE SPEC §7.3 / §5.5.7; sycee-verify 0.3.7 regression fixed in core 0.5.1 / sycee-verify 0.3.9',
  // The correct pin: the key that actually signed.
  pinned_key_correct: signer.publicKey,
  // The attacker pin: a key that did not sign. 0.3.7 reported this as `verified`.
  pinned_key_wrong: wrong.publicKey,
  signing_key_seed_note: 'SIGNER_SEED = 00..01 (32 bytes), WRONG_SEED = 00..02 (32 bytes); both Ed25519.',
  expected: {
    pin_correct: 'verified',
    pin_wrong: 'failed',
  },
  files: {
    canonical_bytes_b64: 'receipt.canonical.b64',
    signature_b64: 'receipt.signature.b64',
    vsr: 'receipt.vsr.json',
  },
};

writeFileSync('manifest.json', JSON.stringify(manifest, null, 2) + '\n');
writeFileSync('receipt.canonical.b64', canonical.toString('base64') + '\n');
writeFileSync('receipt.signature.b64', envelope.signature + '\n');
writeFileSync('receipt.vsr.json', JSON.stringify(vsr, null, 2) + '\n');

console.log('signer key :', signer.publicKey);
console.log('wrong key  :', wrong.publicKey);
console.log('canonical  :', canonical.toString('base64').slice(0, 48) + '...');
console.log('signature  :', envelope.signature.slice(0, 48) + '...');
console.log('wrote manifest.json, receipt.canonical.b64, receipt.signature.b64, receipt.vsr.json');
