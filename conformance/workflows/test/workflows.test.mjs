/**
 * A workflow that cannot go red is not a check.
 *
 * `real-world-conformance.yml` carried `continue-on-error: true` on the job and
 * `rw001.yml` carried it on the step. Four Monday runs in a row died on
 * `404 /v2/pubkey` and every one of them reported success — the job-level flag
 * turned the whole run green, the step-level one turned the step green. The
 * origin half of RW-001 had been dead for a month with nothing but a stack
 * trace inside a passing check.
 *
 * So: any construct that discards a command's exit status is a failure here,
 * unless it is written down in EXEMPT with the reason it is safe. Same rule as
 * `conformance/scripts` applies to package scripts — an exemption has to be
 * argued for, in the file, once, rather than assumed at the point of use.
 *
 * This is static. It cannot tell whether a workflow does the right thing, only
 * whether it has kept the ability to say no.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const WORKFLOWS = fileURLToPath(new URL('../../../.github/workflows/', import.meta.url));

/**
 * Constructs that swallow an exit status, and why each one is a problem.
 * `continue-on-error` is the flag that hid a month-long outage; the shell forms
 * do the same thing with less ceremony.
 */
const SWALLOWERS = [
  { re: /^\s*continue-on-error:\s*true\b/m, what: 'continue-on-error: true' },
  { re: /\|\|\s*true\b/, what: '|| true' },
  { re: /\bexit\s+0\s*(;|$)/m, what: 'exit 0 after a command' },
  { re: /set\s+\+e\b/, what: 'set +e' },
];

/**
 * File → the reason the swallow is safe. Empty: nothing here needs one today,
 * which is the point. If a future job genuinely must not block a merge, the
 * reason goes here and a reader can disagree with it.
 */
const EXEMPT = new Map();

const files = readdirSync(WORKFLOWS).filter((f) => f.endsWith('.yml') || f.endsWith('.yaml'));

test('there is more than one workflow to check', () => {
  assert.ok(files.length >= 3, `expected several workflows, found ${files.join(', ')}`);
});

test('no workflow discards the exit status of the command it runs', () => {
  const problems = [];

  for (const file of files) {
    if (EXEMPT.has(file)) continue;
    const text = readFileSync(join(WORKFLOWS, file), 'utf8');
    const lines = text.split('\n');

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      // Comments explain history, including the construct being banned. Only
      // live YAML counts — otherwise the note about what was removed would trip
      // the check that keeps it removed.
      if (/^\s*#/.test(line)) continue;
      for (const { re, what } of SWALLOWERS) {
        if (re.test(line)) problems.push(`${file}:${i + 1} uses ${what} — ${line.trim()}`);
      }
    }
  }

  assert.deepEqual(problems, [], [
    'these workflows cannot fail:',
    ...problems,
    '',
    'If a job genuinely must not block a merge, register it in EXEMPT with the',
    'reason. Making the job honest (distinct exit codes, an ::error annotation)',
    'is almost always the better answer than making it quiet.',
  ].join('\n'));
});

test('every workflow that runs the RW-001 harness surfaces its exit code', () => {
  // The specific regression: a workflow invoking the harness while a flag turns
  // the result green. Any caller has to propagate the code — the harness now
  // emits 0/1/2 for pass/fail/upstream-gone, and those mean different things.
  const callers = files.filter((f) => readFileSync(join(WORKFLOWS, f), 'utf8').includes('verify-rw001.mjs'));
  assert.ok(callers.length >= 1, 'something should be running the RW-001 harness');

  for (const file of callers) {
    const text = readFileSync(join(WORKFLOWS, file), 'utf8');
    assert.ok(
      /exit\s+"?\$?\{?code\}?"?/.test(text) || /exit\s+"\$\{PIPESTATUS/.test(text),
      `${file} runs the harness but never re-exits with its code — a red result would be swallowed`,
    );
    assert.ok(
      /steps\.verify\.outputs\.exit/.test(text),
      `${file} must record the exit code as a step output, so the summary can say which of 0/1/2 happened`,
    );
  }
});

test('the RW-001 harness documents the exit codes it uses', () => {
  const src = readFileSync(
    fileURLToPath(new URL('../../real-world/verify-rw001.mjs', import.meta.url)),
    'utf8',
  );
  // 0 is the useful one to pin: "all asserted checks passed" must stay distinct
  // from "the origin is gone", which is what a single 0/1 contract could not say.
  assert.match(src, /process\.exit\(exitCode\)/, 'must exit with the computed code');
  assert.match(src, /failures > 0 \? 1 : \(upstream \? 2 : 0\)/, 'the precedence between 1 and 2 must be explicit');
});
