#!/usr/bin/env node
/**
 * Differential check: the same claim, two implementations, one answer.
 *
 * The shared corpus already gives both suites the same verdicts, but a verdict
 * is coarse — `valid: false` can hide two different reasons, and two
 * implementations can disagree about `notMeasured` while both call the claim
 * invalid. This runs both and compares the whole answer: validity, the set of
 * failure codes, the signature verdict, and what each said it could not check.
 *
 * Disagreement never resolves itself. Neither implementation is the reference;
 * SPEC.md is, and a difference means at least one of them misread it.
 */

import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { verifyClaim } from '@sycee/core';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const CASES = join(ROOT, 'specs', 'fixtures', 'refusal-cases');
const manifest = JSON.parse(readFileSync(join(CASES, 'manifest.json'), 'utf8'));
const scratch = mkdtempSync(join(tmpdir(), 'sycee-parity-'));

const codeOf = (error) => error.split(':', 1)[0].trim();

function runPython(caseFile, opts) {
  const args = ['-m', 'sycee_verify', '--claim', '--json', join(CASES, caseFile)];
  if (opts.payTo) args.push('--pay-to', opts.payTo);
  if (opts.request) {
    const requestPath = join(scratch, `${caseFile}.request.json`);
    writeFileSync(requestPath, JSON.stringify(opts.request));
    args.push('--request', requestPath);
  }
  if (opts.signingPublicKey) args.push('--signing-key', opts.signingPublicKey);
  const result = spawnSync('python3', args, {
    cwd: ROOT,
    env: { ...process.env, PYTHONPATH: join(ROOT, 'python') },
    encoding: 'utf8',
  });
  if (result.status !== 0 && !result.stdout.trim()) {
    throw new Error(`python exited ${result.status}: ${result.stderr}`);
  }
  return JSON.parse(result.stdout.trim().split('\n').pop());
}

const differences = [];
let compared = 0;

for (const item of manifest.cases) {
  for (const pinned of [false, true]) {
    const opts = pinned
      ? { ...item.opts, signingPublicKey: manifest.signer }
      : { ...item.opts };
    const claim = JSON.parse(readFileSync(join(CASES, item.file), 'utf8'));
    const js = verifyClaim(claim, opts);
    const py = runPython(item.file, opts);
    compared++;

    const label = `${item.file}${pinned ? ' [pinned]' : ''}`;
    const jsCodes = [...new Set(js.errors.map(codeOf))].sort();
    const pyCodes = [...new Set(py.errors.map(codeOf))].sort();
    const jsMeasured = [...new Set(js.notMeasured)].sort();
    const pyMeasured = [...new Set(py.not_measured)].sort();

    if (js.valid !== py.valid) differences.push(`${label}: valid ${js.valid} vs ${py.valid}`);
    if (jsCodes.join(',') !== pyCodes.join(',')) {
      differences.push(`${label}: codes [${jsCodes}] vs [${pyCodes}]`);
    }
    if (js.signatureTrust !== py.signature_trust) {
      differences.push(`${label}: signature ${js.signatureTrust} vs ${py.signature_trust}`);
    }
    if (jsMeasured.join(',') !== pyMeasured.join(',')) {
      differences.push(`${label}: not measured [${jsMeasured}] vs [${pyMeasured}]`);
    }
  }
}

if (differences.length) {
  console.log(`parity: ${differences.length} disagreement(s) across ${compared} runs\n`);
  for (const difference of differences) console.log(`  ${difference}`);
  console.log('\nNeither implementation is the reference. SPEC.md is.');
  process.exit(1);
}

console.log(`parity: ok — ${compared} runs, both implementations agree on every field compared`);
