#!/usr/bin/env node
/**
 * Mutation check: does the test suite notice when a rule stops being true?
 *
 * A passing suite proves the code does what the tests expect. It does not prove
 * the tests expect the right thing — and it certainly does not prove they would
 * notice a change. This script changes one rule at a time and requires the suite
 * to go red. A mutant that survives is a rule with no test standing behind it.
 *
 * The mutants are deliberately of the kind that a consistent refactor produces:
 * a table entry, a comparison, a default. They are applied to the real files,
 * the relevant suite is run, and the file is restored in a `finally` — followed
 * by a byte comparison, so a crash mid-run cannot leave a mutant in the tree.
 *
 * A mutation applied to *both* implementations at once is the interesting case:
 * every consistency test still passes, and only the spec-table test notices.
 * Mutants 1, 2 and 6 are that shape.
 */

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));

const NODE = ['node', '--test', 'conformance/spec-parity/test/spec-parity.test.mjs', 'conformance/refusal/test/fixtures.test.mjs', 'conformance/shapes/test/shapes.test.mjs', 'packages/core/test/legs.test.mjs', 'packages/core/test/refusal.test.mjs', 'packages/cli/test/exit-code.test.mjs'];
const PY = ['python3', '-m', 'pytest', '-q', 'python/tests/test_refusal.py'];
const PY_IDENTITY = ['python3', '-m', 'pytest', '-q', 'python/tests/test_refusal.py', '-k', 'AttemptIdentity'];
const EXITS = ['node', '--test', 'conformance/exits/test/exits.test.mjs'];
const CONTRACT = ['node', '--test', 'packages/agent-sdk/test/signature-contract.test.mjs'];
const PROBE = ['node', '--test', 'packages/probe/test/probe.test.mjs'];
const PUBLISH = ['node', '--test', 'conformance/publish/test/publish.test.mjs'];
const WORKFLOWS = ['node', '--test', 'conformance/workflows/test/workflows.test.mjs'];
const RW001 = ['node', '--test', 'conformance/real-world/test/rw001-exit-codes.test.mjs'];

const mutants = [
  {
    id: 'js-ceiling-narrowing-dropped',
    rule: '§15.5: transfer_leg_failed closes at issuer_asserted',
    file: 'packages/core/src/refusal.mjs',
    find: "const UNATTRIBUTABLE_LEGS = Object.freeze(['transfer']);",
    replace: 'const UNATTRIBUTABLE_LEGS = Object.freeze([]);',
    run: NODE,
  },
  {
    id: 'js-ceiling-table-raised',
    rule: '§5.5.2: commercial_refusal may not claim chain_verifiable',
    file: 'packages/core/src/refusal.mjs',
    find: "  commercial_refusal: 'issuer_asserted',",
    replace: "  commercial_refusal: 'chain_verifiable',",
    run: NODE,
  },
  {
    id: 'js-repeat-settlement-changed',
    rule: '§5.5.3: replay_in_flight claims pending',
    file: 'packages/core/src/refusal.mjs',
    find: "  replay_in_flight: ['pending'],",
    replace: "  replay_in_flight: ['settled'],",
    run: NODE,
  },
  {
    id: 'js-finality-check-removed',
    rule: '§5.5.1: pending settlement may not be final',
    file: 'packages/core/src/refusal.mjs',
    find: "  if (settlement === 'pending' && final) {",
    replace: '  if (false) {',
    run: NODE,
  },
  {
    id: 'js-identity-order-swapped',
    rule: '§5.5.4: the member order is part of the mapping',
    file: 'packages/core/src/attempt-identity.mjs',
    find: "  'method', 'origin', 'path', 'query', 'payTo', 'asset', 'network', 'amount', 'scheme',",
    replace: "  'method', 'origin', 'path', 'query', 'asset', 'payTo', 'network', 'amount', 'scheme',",
    run: NODE,
  },
  {
    id: 'js-settlement-matrix-reverted',
    rule: '§6.1.1: absent + failed is coherent, not incomplete',
    file: 'packages/core/src/index.mjs',
    find: `  if (settlementStatus === 'absent') {
    return deliveryStatus === 'delivered' ? 'contradiction' : 'ok';
  }
  if (settlementStatus !== 'settled') return 'incomplete';`,
    replace: `  if (settlementStatus === 'absent' && deliveryStatus === 'delivered') return 'contradiction';
  if (settlementStatus !== 'settled') return 'incomplete';`,
    run: NODE,
  },
  {
    id: 'js-unpinned-reported-verified',
    rule: '§7.3: an unpinned check is not_pinned, never verified',
    file: 'packages/core/src/refusal.mjs',
    find: '      ? SIGNATURE_TRUST.VERIFIED\n      : SIGNATURE_TRUST.NOT_PINNED;',
    replace: '      ? SIGNATURE_TRUST.VERIFIED\n      : SIGNATURE_TRUST.VERIFIED;',
    run: NODE,
  },
  {
    id: 'js-pinned-mismatch-reported-verified',
    rule: '§7.3: a pinned key that did not sign is failed, never verified',
    file: 'packages/core/src/refusal.mjs',
    find: '  const signatureTrust = !signatureOk || pinMismatch\n    ? SIGNATURE_TRUST.FAILED',
    replace: '  const signatureTrust = !signatureOk\n    ? SIGNATURE_TRUST.FAILED',
    run: NODE,
  },
  {
    id: 'js-cli-require-pinned-exits-zero',
    rule: '§7.3 CLI: --require-pinned turns an unpinned check into exit 1',
    file: 'packages/cli/bin/sycee-verify.mjs',
    find: "process.exit((failed.length || unpinned.length) && !opts.example ? 1 : 0);",
    replace: "process.exit((failed.length) && !opts.example ? 1 : 0);",
    run: NODE,
  },
  {
    id: 'js-verifyclaim-field-renamed',
    rule: '§7.3: verifyClaim names its verdict signatureTrust, like verifyVSR',
    file: 'packages/core/src/refusal.mjs',
    find: 'checks, signatureTrust };',
    replace: 'checks, signature: signatureTrust };',
    run: CONTRACT,
  },
  {
    id: 'js-unguarded-export-added',
    rule: 'exit gate: a new public function with no test must fail the build',
    file: 'packages/core/src/index.mjs',
    find: 'export function nowISO() {',
    replace: 'export function unguardedProbeExit() { return true; }\n\nexport function nowISO() {',
    run: EXITS,
  },
  {
    id: 'py-ceiling-narrowing-dropped',
    rule: '§15.5, second implementation',
    file: 'python/sycee_verify/refusal.py',
    find: '_UNATTRIBUTABLE_LEGS = ("transfer",)',
    replace: '_UNATTRIBUTABLE_LEGS = ()',
    run: PY,
  },
  {
    id: 'py-settlement-matrix-reverted',
    rule: '§6.1.1, second implementation',
    file: 'python/sycee_verify/verify.py',
    find: `    if settlement_status == "absent":
        return "contradiction" if delivery_status == "delivered" else "ok"
    if settlement_status != "settled":
        return "incomplete"`,
    replace: `    if settlement_status == "absent" and delivery_status == "delivered":
        return "contradiction"
    if settlement_status != "settled":
        return "incomplete"`,
    run: PY,
  },
  {
    id: 'py-identity-skips-empty-member',
    rule: '§5.5.4: an absent query holds its position',
    file: 'python/sycee_verify/attempt_identity.py',
    find: `        if value == "" and member != "query":
            raise AttemptIdentityError(f"{member}_required: must not be empty")`,
    replace: `        if value == "" and member != "query":
            raise AttemptIdentityError(f"{member}_required: must not be empty")
        if value == "":
            continue`,
    run: PY_IDENTITY,
  },
  {
    id: 'py-unpinned-reported-verified',
    rule: '§7.3, second implementation',
    file: 'python/sycee_verify/refusal.py',
    find: '            signature_trust = "not_pinned"',
    replace: '            signature_trust = "verified"',
    run: PY,
  },
  {
    id: 'js-vsr-early-return-drops-trust',
    rule: 'shape gate: every verifyVSR path carries signatureTrust',
    file: 'packages/core/src/index.mjs',
    find: "return { valid: false, errors: ['vsr: missing or not an object'], warnings, notMeasured, level: 'invalid', signatureTrust: SIGNATURE_TRUST.ABSENT };",
    replace: "return { valid: false, errors: ['vsr: missing or not an object'], warnings, level: 'invalid' };",
    run: NODE,
  },
  {
    id: 'js-claim-early-return-drops-trust',
    rule: 'shape gate: every verifyClaim path carries signatureTrust',
    file: 'packages/core/src/refusal.mjs',
    find: '      checks: {},\n      signatureTrust: SIGNATURE_TRUST.ABSENT,\n    };',
    replace: '      checks: {},\n    };',
    run: NODE,
  },
  {
    id: 'py-pinned-mismatch-reported-verified',
    rule: '§7.3, pinned mismatch is failed, second implementation',
    file: 'python/sycee_verify/refusal.py',
    find: '    if signature_ok and not pin_mismatch:',
    replace: '    if signature_ok:',
    run: PY,
  },
  {
    id: 'probe-unpinned-reported-verified',
    rule: '§7.3: the probe reports not_pinned, never verified, for an unpinned check',
    file: 'packages/probe/src/index.mjs',
    find: '      : { valid: true, signatureTrust: SIGNATURE_TRUST.NOT_PINNED, warning: NOT_PINNED_WARNING };',
    replace: '      : { valid: true, signatureTrust: SIGNATURE_TRUST.VERIFIED };',
    run: PROBE,
  },
  {
    id: 'probe-pinned-mismatch-reported-verified',
    rule: '§7.3: the probe fails a pinned key that did not sign',
    file: 'packages/probe/src/index.mjs',
    find: '  if (pinned && claimedKey !== pinned) {',
    replace: '  if (false) {',
    run: PROBE,
  },
  {
    id: 'probe-valid-collapses-with-not-pinned',
    rule: '§10: an unpinned check of an intact record stays valid',
    file: 'packages/probe/src/index.mjs',
    find: '      : { valid: true, signatureTrust: SIGNATURE_TRUST.NOT_PINNED, warning: NOT_PINNED_WARNING };',
    replace: '      : { valid: false, signatureTrust: SIGNATURE_TRUST.NOT_PINNED, warning: NOT_PINNED_WARNING };',
    run: PROBE,
  },
  {
    id: 'publish-dep-version-drifts-from-workspace',
    rule: 'a published package must not declare a dependency version the workspace cannot satisfy',
    file: 'packages/probe/package.json',
    find: '"@sycee/adapter-automaton": "^0.3.0"',
    replace: '"@sycee/adapter-automaton": "^0.9.0"',
    run: PUBLISH,
  },
  {
    id: 'publish-dep-points-at-a-private-package',
    rule: 'a published package must not depend on a workspace package that is private',
    file: 'packages/adapter-automaton/package.json',
    find: '"license": "Apache-2.0",',
    replace: '"license": "Apache-2.0",\n  "private": true,',
    run: PUBLISH,
  },
  {
    id: 'probe-pin-error-shows-indistinguishable-keys',
    rule: 'a pin-mismatch message must identify two different keys, not the shared SPKI header',
    file: 'packages/probe/src/index.mjs',
    find: 'return `${prefix}…${body.slice(12, 20)}…${body.slice(-6)}`;',
    replace: 'return `${prefix}…${body.slice(0, 8)}…${body.slice(-6)}`;',
    run: PROBE,
  },
  {
    id: 'workflow-swallows-the-exit-status-again',
    rule: 'a workflow that cannot go red is not a check',
    file: '.github/workflows/real-world-conformance.yml',
    find: '  rw001:\n    runs-on: ubuntu-latest',
    replace: '  rw001:\n    runs-on: ubuntu-latest\n    continue-on-error: true',
    run: WORKFLOWS,
  },
  {
    id: 'rw001-upstream-outranks-a-failed-assertion',
    rule: 'a failed assertion is the more specific fact and must survive a dead origin',
    file: 'conformance/real-world/verify-rw001.mjs',
    find: 'const exitCode = failures > 0 ? 1 : (upstream ? 2 : 0);',
    replace: 'const exitCode = upstream ? 2 : (failures > 0 ? 1 : 0);',
    run: RW001,
  },
  {
    id: 'rw001-collapses-unreachable-into-a-verdict',
    rule: 'exit 2 (origin gone) must stay distinct from exit 1 (assertion failed)',
    file: 'conformance/real-world/verify-rw001.mjs',
    find: 'const exitCode = failures > 0 ? 1 : (upstream ? 2 : 0);',
    replace: 'const exitCode = failures > 0 ? 1 : (upstream ? 1 : 0);',
    run: RW001,
  },
  {
    id: 'probe-version-hardcoded-again',
    rule: 'a signed report must carry the version that actually shipped',
    file: 'packages/probe/src/index.mjs',
    find: 'export const VERSION = JSON.parse(',
    replace: "export const VERSION = '0.1.0'; const _unused = JSON.parse(",
    run: PROBE,
  },
];

const digest = (text) => createHash('sha256').update(text).digest('hex');

function run(command) {
  const [program, ...args] = command;
  const result = spawnSync(program, args, {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...process.env, PYTHONPATH: join(ROOT, 'python') },
  });
  return { status: result.status, output: `${result.stdout ?? ''}${result.stderr ?? ''}` };
}

const results = [];

for (const mutant of mutants) {
  const path = join(ROOT, mutant.file);
  const original = readFileSync(path, 'utf8');
  const before = digest(original);
  const hits = original.split(mutant.find).length - 1;
  if (hits !== 1) {
    results.push({ ...mutant, outcome: 'BAD MUTANT', note: `pattern matched ${hits} times, expected 1` });
    continue;
  }

  try {
    writeFileSync(path, original.replace(mutant.find, mutant.replace));
    const { status, output } = run(mutant.run);
    const killed = status !== 0;
    results.push({
      ...mutant,
      outcome: killed ? 'killed' : 'SURVIVED',
      note: killed ? 'the suite went red' : 'no test noticed — this rule is unguarded',
    });
  } finally {
    writeFileSync(path, original);
    if (digest(readFileSync(path, 'utf8')) !== before) {
      throw new Error(`${mutant.file} was not restored; refusing to continue`);
    }
  }
}

const width = Math.max(...results.map((r) => r.id.length));
for (const r of results) {
  console.log(`${r.outcome.padEnd(12)} ${r.id.padEnd(width)}  ${r.rule}`);
  if (r.outcome !== 'killed') console.log(`${' '.repeat(13)}${r.note}`);
}

const survived = results.filter((r) => r.outcome !== 'killed');
console.log(`\n${results.length - survived.length}/${results.length} mutants killed`);
if (survived.length) {
  console.log('\nA surviving mutant is a rule nobody tests. Add the test; do not delete the mutant.');
  process.exit(1);
}
