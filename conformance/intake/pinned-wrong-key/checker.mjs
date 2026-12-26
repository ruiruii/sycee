/**
 * Deterministic checker for the `pinned-wrong-key` negative control.
 *
 * Zero dependencies — node:crypto only. It reads the fixed bytes and proves the
 * one property this vector exists to pin:
 *
 *   pin the key that signed   -> verified
 *   pin a key that did NOT sign -> failed  (0.3.7 wrongly reported `verified`)
 *
 * The key is resolved from `manifest.json` (an independent file), never from
 * inside the receipt — the same "resolve the key yourself" discipline as
 * `--signing-key <file|https URL>` in sycee-verify. A verifier that inherits the
 * record's own account of who signed it cannot catch this.
 *
 * Usage:
 *   node checker.mjs              # assert both outcomes match manifest.json
 *   node checker.mjs --verbose    # print the per-pin table
 */
import { readFileSync } from 'node:fs';
import { createPublicKey, verify as edVerify } from 'node:crypto';

const b64url = (s) => s.replace(/-/g, '+').replace(/_/g, '/');

function publicKeyFromRef(ref) {
  const raw = String(ref).replace(/^ed25519:/, '');
  const der = Buffer.from(b64url(raw), 'base64');
  return createPublicKey({ key: der, format: 'der', type: 'spki' });
}

function signatureFromRef(sig) {
  return Buffer.from(b64url(String(sig)), 'base64');
}

const manifest = JSON.parse(readFileSync('manifest.json', 'utf8'));
const canonical = Buffer.from(readFileSync(manifest.files.canonical_bytes_b64, 'utf8').trim(), 'base64');
const signature = signatureFromRef(readFileSync(manifest.files.signature_b64, 'utf8').trim());

const cases = [
  { label: 'pin correct key', pin: manifest.pinned_key_correct, expected: manifest.expected.pin_correct },
  { label: 'pin wrong key (0.3.7 regression)', pin: manifest.pinned_key_wrong, expected: manifest.expected.pin_wrong },
];

let failures = 0;
for (const c of cases) {
  let verdict;
  try {
    // Ed25519: a key that did not sign simply fails verification.
    verdict = edVerify(null, canonical, publicKeyFromRef(c.pin), signature) ? 'verified' : 'failed';
  } catch {
    verdict = 'failed';
  }
  const pass = verdict === c.expected;
  if (!pass) failures += 1;
  if (process.argv.includes('--verbose') || !pass) {
    console.log(
      `${pass ? 'PASS' : 'FAIL'}  ${c.label.padEnd(28)}  got=${verdict}  expected=${c.expected}`,
    );
  }
}

if (failures > 0) {
  console.error(`\n${failures} assertion(s) failed — the fixture is not self-consistent.`);
  process.exit(1);
}
console.log(`\nOK: both pins behave as asserted (${cases.length}/2). The wrong key reads \`failed\`, never \`verified\`.`);
