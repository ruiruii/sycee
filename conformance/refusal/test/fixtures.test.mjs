// The shared corpus, run against the JavaScript verifier.
//
// The verdicts in `specs/fixtures/refusal-cases/manifest.json` are written from
// the specification, not produced by `verifyClaim`. That is what makes them an
// oracle: a test that compares an implementation with itself is green by
// construction, and stays green when both sides are wrong.
//
// The Python verifier reads the same files. A disagreement between the two runs
// is a bug in one of them, and neither can resolve it by appeal to the other.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { verifyClaim } from '@sycee/core';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const CASES = `${HERE}../../../specs/fixtures/refusal-cases/`;
const manifest = JSON.parse(readFileSync(`${CASES}manifest.json`, 'utf8'));

const claim = (file) => JSON.parse(readFileSync(`${CASES}${file}`, 'utf8'));

/** The code before the first colon, e.g. `evidence_class: ...` -> `evidence_class`. */
const codeOf = (error) => error.split(':', 1)[0].trim();

test('the corpus has cases, and every case carries a reason', () => {
  assert.ok(manifest.cases.length >= 10, 'the corpus shrank; a smaller corpus checks less');
  for (const item of manifest.cases) {
    assert.ok(item.why && item.why.length > 20, `${item.file}: a verdict without a reason is not reviewable`);
  }
});

for (const item of manifest.cases) {
  test(`${item.file}: the verifier returns the recorded verdict`, () => {
    const report = verifyClaim(claim(item.file), item.opts);
    assert.equal(
      report.valid,
      item.expect.valid,
      `${item.file}: expected valid=${item.expect.valid}, got ${report.valid}\n  ${report.errors.join('\n  ')}`,
    );
    const codes = new Set(report.errors.map(codeOf));
    for (const expected of item.expect.codes) {
      assert.ok(
        codes.has(expected),
        `${item.file}: expected a ${expected} failure, got ${[...codes].join(', ') || 'none'}`,
      );
    }
    assert.equal(
      report.signatureTrust,
      item.expect.signatureTrust,
      `${item.file}: signature trust`,
    );
    for (const measured of item.expect.notMeasured) {
      assert.ok(
        report.notMeasured.includes(measured),
        `${item.file}: expected ${measured} to be reported as not measured`,
      );
    }
  });
}

test('the corpus is not vacuous: it contains failing and passing cases', () => {
  const passing = manifest.cases.filter((c) => c.expect.valid).length;
  const failing = manifest.cases.length - passing;
  assert.ok(passing > 0, 'a corpus of only failures would pass a verifier that rejects everything');
  assert.ok(failing > 0, 'a corpus of only passes would pass a verifier that accepts everything');
});

/* ------------------------------------------------------------------ *
 * Pinning: the same bytes, two different answers about who signed
 * ------------------------------------------------------------------ */

test('pinning the expected key reports verified; pinning another reports a failure', () => {
  const item = manifest.cases.find((c) => c.file === 'valid-wrong-amount.json');
  const bytes = claim(item.file);

  const verified = verifyClaim(bytes, { ...item.opts, signingPublicKey: manifest.signer });
  assert.equal(verified.valid, true, verified.errors.join('; '));
  assert.equal(verified.signatureTrust, 'verified');

  const other = verifyClaim(bytes, { ...item.opts, signingPublicKey: manifest.otherPayee });
  assert.equal(other.valid, false, 'a pin that names another key must fail, not warn');
  assert.ok(other.errors.some((e) => e.startsWith('signer:')), other.errors.join('; '));
});
