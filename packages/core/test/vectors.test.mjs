import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
  ATTEMPT_IDENTITY_SPEC,
  ATTEMPT_IDENTITY_VECTORS,
  IDENTITY_MEMBERS,
  IDENTITY_SEPARATOR,
  attemptIdentity,
  attemptIdentityPreimage,
  sha256,
} from '../src/index.mjs';

/**
 * The published corpus and the module must say the same thing.
 *
 * The Python verifier reads `specs/fixtures/attempt-identity.json`, not this
 * module. That makes the file the contract between the two implementations, and
 * a contract that one side can edit without the other noticing is not one — so
 * this test fails the moment the inline vectors and the published file differ.
 */
const CORPUS = JSON.parse(
  readFileSync(fileURLToPath(new URL('../../../specs/fixtures/attempt-identity.json', import.meta.url)), 'utf8'),
);

test('the published corpus names the same spec, separator, and members', () => {
  assert.equal(CORPUS.spec, ATTEMPT_IDENTITY_SPEC);
  assert.equal(CORPUS.separator, IDENTITY_SEPARATOR);
  assert.deepEqual(CORPUS.members, [...IDENTITY_MEMBERS]);
});

test('the published corpus is the inline vector set, value for value', () => {
  assert.deepEqual(
    CORPUS.vectors.map((v) => ({ label: v.label, request: v.request, preimage: v.preimage, digest: v.digest })),
    ATTEMPT_IDENTITY_VECTORS.map((v) => ({
      label: v.label,
      request: v.request,
      preimage: v.preimage,
      digest: v.expect,
    })),
    'regenerate with `node tools/gen-fixtures.mjs` if the mapping changed on purpose',
  );
});

test('every published vector recomputes from its request', () => {
  for (const vector of CORPUS.vectors) {
    assert.equal(attemptIdentityPreimage(vector.request), vector.preimage, vector.label);
    assert.equal(attemptIdentity(vector.request, sha256), vector.digest, vector.label);
  }
});
