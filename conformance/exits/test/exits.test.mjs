/**
 * Every exit has an oracle — as a test that fails, not a promise to remember.
 *
 * The previous rounds closed gaps one producer at a time, and each round could
 * still name "two more" because the set of exits was whatever the author had
 * thought to enumerate. This suite turns that around: it enumerates every
 * public decision point in scope (every `export function` in the published
 * packages, every public `def` in the Python verifier, every CLI exit code),
 * and fails if any of them is not named by a test.
 *
 * A newly added `verifySomething` with no test now fails the build here. A
 * renamed export fails here too, because its old oracle stops matching. The
 * list of exits is not a memory; it is the output of `scan.mjs`.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

import { ROOT, libraryExits, testCorpus } from '../scan.mjs';

const corpus = testCorpus();

/**
 * Exits whose oracle is indirect and documented. Keep this empty when possible:
 * an exemption is a place the gate has agreed not to look. Each value must say
 * *where* the symbol is covered instead, so a reader can audit the claim.
 */
const EXEMPT = new Map([
  // Symbol              -> where it is covered instead
]);

test('every public library function is named by at least one test', () => {
  const orphans = [];
  for (const exit of libraryExits()) {
    if (EXEMPT.has(exit.symbol)) continue;
    if (!corpus.includes(exit.symbol)) orphans.push(`${exit.lang} ${exit.file}:${exit.symbol}`);
  }
  assert.deepEqual(
    orphans,
    [],
    `these exits have no test that names them:\n  ${orphans.join('\n  ')}\n\n`
      + `add a test, or (only with a written reason) register it in EXEMPT`,
  );
});

test('every exemption names a symbol that actually exists in scope', () => {
  const present = new Set(libraryExits().map((e) => e.symbol));
  const dangling = [...EXEMPT.keys()].filter((symbol) => !present.has(symbol));
  assert.deepEqual(dangling, [], 'these exemptions match no exit and should be removed');
});

/* ------------------------------------------------------------------ *
 * CLI exit codes are exits too. A script reads $?, not the prose, so the
 * whole set of codes the binary can return has to be asserted somewhere.
 * ------------------------------------------------------------------ */

test('every CLI exit code is asserted by the exit-code suite', () => {
  const bin = readFileSync(join(ROOT, 'packages/cli/bin/sycee-verify.mjs'), 'utf8');
  const suite = readFileSync(join(ROOT, 'packages/cli/test/exit-code.test.mjs'), 'utf8');

  // The binary's decision exit can return 0 or 1, help returns 0, misuse 2.
  const produced = new Set([0, 1, 2]);
  const asserted = new Set([...suite.matchAll(/status,\s*(\d+)/g)].map((m) => Number(m[1])));

  for (const code of produced) {
    assert.ok(asserted.has(code), `exit code ${code} is produced but never asserted`);
  }
  // Guard the reverse direction too: a test claiming a code the binary cannot
  // return is testing a fiction.
  const reachable = new Set();
  if (/process\.exit\(0\)/.test(bin)) reachable.add(0);
  if (/process\.exit\(2\)/.test(bin)) reachable.add(2);
  if (/process\.exit\(\(failed\.length/.test(bin)) { reachable.add(0); reachable.add(1); }
  for (const code of asserted) {
    assert.ok(reachable.has(code), `exit code ${code} is asserted but the binary cannot produce it`);
  }
});
