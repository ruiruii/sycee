import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFile } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);

async function runAsync(args) {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [BIN, ...args], {
      encoding: 'utf8',
      maxBuffer: 1024 * 1024,
    });
    return { status: 0, stdout, stderr };
  } catch (e) {
    return { status: e.status ?? 1, stdout: e.stdout ?? '', stderr: e.stderr ?? '' };
  }
}

/**
 * The CLI's exit code is a rule, not an implementation detail.
 *
 * A script that calls `sycee-verify` does not parse its prose — it reads
 * `$?`. So the `--require-pinned` policy has to be expressible in the exit
 * code, and a test has to stand behind that fact. Before this file, the CLI
 * suite only checked that the bundled vectors stay in sync; the exit-code rule
 * was enforced by no test, which is how a wrong `exit 0` went unnoticed while
 * every other suite stayed green.
 *
 * §7.3: a verifier that pins no key MUST report `not_pinned`, not `verified`.
 * `--require-pinned` is the flag that turns that report into a non-zero exit,
 * because "checked against the key inside the record" proves self-consistency
 * and nothing about who signed.
 */

const HERE = fileURLToPath(new URL('.', import.meta.url));
const BIN = fileURLToPath(new URL('../bin/sycee-verify.mjs', import.meta.url));
const CASES = fileURLToPath(new URL('../../../specs/fixtures/refusal-cases/', import.meta.url));

const SIGNED = `${CASES}valid-wrong-amount.json`;
const TAMPERED = `${CASES}tampered-signature.json`;
const manifest = JSON.parse(readFileSync(`${CASES}manifest.json`, 'utf8'));

function run(args) {
  const result = spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8' });
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

test('an unpinned check exits 0 without the flag, and reports not_pinned', () => {
  const r = run([SIGNED]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /not_pinned/, 'the report must name what it did not establish');
});

test('--require-pinned turns an unpinned check into exit 1', () => {
  const r = run(['--require-pinned', SIGNED]);
  assert.equal(r.status, 1, 'a check that established nothing about who signed must fail the policy');
  assert.match(r.stdout, /not pinned/, 'the failure must say why');
});

test('--require-pinned does not print PASS for a claim that failed the policy', () => {
  const r = run(['--require-pinned', SIGNED]);
  // 0.5.1: the exit code was right, but the line above it said PASS — a caller
  // reading the report saw success while a caller reading $? saw failure.
  assert.doesNotMatch(r.stdout, /^PASS/m, 'a policy failure must not be rendered as a pass');
  assert.match(r.stdout, /FAIL/, 'the same line must name the failure');
  assert.match(r.stdout, /failed policy \(--require-pinned\)/, 'the summary must count it as a policy failure');
});

test('--require-pinned does not print the reassuring summary under a policy FAIL', () => {
  const r = run(['--require-pinned', SIGNED]);
  // 0.3.9: exit 1 and the red FAIL line were right, but the closing sentence
  // still claimed every receipt reconstructs and says what it claims. A reader
  // at the bottom of the output saw reassurance above the exit code.
  assert.equal(r.status, 1);
  assert.doesNotMatch(r.stdout, /every receipt here reconstructs/, 'no reassurance under a policy failure');
  assert.doesNotMatch(r.stdout, /every receipt here could have been produced/, 'no reconstruction claim under a policy failure');
});

test('--require-pinned --json still exits 1, and the JSON names not_pinned', () => {
  const r = run(['--require-pinned', '--json', SIGNED]);
  assert.equal(r.status, 1, 'the policy is the same whether a human or a script is reading');
  const parsed = JSON.parse(r.stdout);
  assert.equal(parsed[0].signatureTrust, 'not_pinned');
});

test('pinning the real key makes the same record pass --require-pinned', () => {
  const r = run(['--require-pinned', '--signing-key', manifest.signer, SIGNED]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /verified/, 'pinning must change the outcome, not just the label');
});

test('a tampered signature still exits 1 regardless of the pin flag', () => {
  const noFlag = run([TAMPERED]);
  assert.equal(noFlag.status, 1, 'a broken signature is a failure with or without the policy');
  const withFlag = run(['--require-pinned', TAMPERED]);
  assert.equal(withFlag.status, 1);
});

test('--help prints usage and exits 0', () => {
  const r = run(['--help']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /usage/i, 'help must print the usage text');
});

test('an unknown option exits 2 with the usage text', () => {
  const r = run(['--no-such-option']);
  assert.equal(r.status, 2, 'argument misuse is exit 2, not a verification verdict');
  assert.match(r.stderr, /unknown option/);
});

/* ------------------------------------------------------------------ *
 * 0.3.10 — make pinning the easy path (reviewer condition 3)
 * ------------------------------------------------------------------ */

test('an unpinned headline reads PASS (unpinned), never a bare pass', () => {
  const r = run([SIGNED]);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /PASS \(unpinned\)/, 'the headline must qualify the weaker result');
  assert.doesNotMatch(r.stdout, /^PASS\s{2}/m, 'no bare PASS headline');
  assert.match(
    r.stdout,
    /anyone can build an intact report under a key they chose/,
    'the warning must say what an intact report actually establishes',
  );
});

test('--signing-key accepts a file holding the bare key', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sycee-key-'));
  const keyFile = join(dir, 'observer.key');
  try {
    writeFileSync(keyFile, `${manifest.signer}\n`, 'utf8');
    const r = run(['--require-pinned', '--signing-key', keyFile, SIGNED]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /verified/, 'a key read from a file must pin the same as a literal');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('--signing-key accepts a file holding a JSON key object', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sycee-key-'));
  const keyFile = join(dir, 'observer.json');
  try {
    writeFileSync(keyFile, JSON.stringify({ public_key: manifest.signer }), 'utf8');
    const r = run(['--require-pinned', '--signing-key', keyFile, SIGNED]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /verified/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('--signing-key accepts an http(s) URL serving the key', async () => {
  const server = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end(manifest.signer);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const r = await runAsync(['--require-pinned', '--signing-key', `http://127.0.0.1:${port}/key`, SIGNED]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /verified/, 'a key fetched by the verifier must pin the same as a literal');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('a key file that does not match still fails the pin', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sycee-key-'));
  const keyFile = join(dir, 'wrong.key');
  try {
    writeFileSync(keyFile, 'ed25519:MCowBQYDK2VwAyEAFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF\n', 'utf8');
    const r = run(['--require-pinned', '--signing-key', keyFile, SIGNED]);
    assert.equal(r.status, 1, 'a resolved-but-wrong key is still a failed pin, not a dropped pin');
    assert.match(r.stdout, /FAIL|failed/, 'the mismatch must be reported');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('--signing-key pointing at the record itself must not pin (self-signing)', () => {
  // 0.3.11: the key-file path fell back to signer.public_key, so pointing
  // --signing-key at the record pinned the record with its own key and
  // --require-pinned still exited 0. The record carries a signer/signature
  // block, so it must be refused: the run is not_pinned, and the policy fails.
  const r = run(['--require-pinned', '--signing-key', SIGNED, SIGNED]);
  assert.equal(r.status, 1, 'a self-referential key file must fail the pin');
  assert.match(r.stdout, /not_pinned/, 'the outcome must be not_pinned');
  assert.doesNotMatch(r.stdout, /verified/, 'must not claim a pinned verification');
});

test('--signing-key pointing at a record with a signer block is refused', () => {
  // Same class as the self-reference: any file carrying a signature/signer
  // block is not a key document, so it must not pin.
  const dir = mkdtempSync(join(tmpdir(), 'sycee-key-'));
  const keyFile = join(dir, 'record.json');
  try {
    writeFileSync(keyFile, readFileSync(SIGNED, 'utf8'), 'utf8');
    const r = run(['--require-pinned', '--signing-key', keyFile, SIGNED]);
    assert.equal(r.status, 1, 'a record used as a key must fail the pin');
    assert.match(r.stdout, /not_pinned/, 'the outcome must be not_pinned');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
