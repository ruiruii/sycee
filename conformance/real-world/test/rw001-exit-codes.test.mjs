/**
 * RW-001 exit codes: "the origin is gone" must not look like "we passed", and
 * must not look like "an assertion failed" either.
 *
 * The failure this guards against actually happened. Four consecutive weekly
 * runs died on `404 /v2/pubkey` — a plain stack trace, exit 1 — and the workflow
 * carried `continue-on-error: true`, so every one of them reported success. A
 * third-party endpoint that has been removed retires the vector, and the only
 * thing standing between that and silence is the exit code.
 *
 * Both servers here are local. The chain half is served by the same fake so the
 * test does not need Base mainnet: the point is the code path, not the payment.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('../verify-rw001.mjs', import.meta.url));
const ROOT = fileURLToPath(new URL('../../../', import.meta.url));

const BLOCK = 51984731;
const ASSET = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
const PAYER = '0x20e0f41f8b2cea0b2ec015b97dfd11b3c743b8d9';
const PAYEE = '0x71deac098914a009e3720524642a6be6f65ee528';
const VALUE = 20000;

const pad = (hex) => hex.replace(/^0x/, '').padStart(64, '0');
const TX_INPUT = '0xe3ee160e' + pad(PAYER) + pad(PAYEE) + pad(VALUE.toString(16));

/** A fake RPC + a fake origin in one port. `originFault` decides what /v2 does. */
function start({ originFault }) {
  const server = createServer((req, res) => {
    const send = (code, body) => {
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };

    if (req.method === 'POST') {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        const { method } = JSON.parse(body);
        if (method === 'eth_getTransactionByHash') {
          return send(200, {
            jsonrpc: '2.0', id: 1,
            result: {
              blockNumber: '0x' + BLOCK.toString(16),
              to: ASSET,
              input: TX_INPUT,
            },
          });
        }
        if (method === 'eth_blockNumber') {
          return send(200, { jsonrpc: '2.0', id: 1, result: '0x' + (BLOCK + 500).toString(16) });
        }
        return send(200, { jsonrpc: '2.0', id: 1, result: null });
      });
      return;
    }

    if (originFault === 'gone') return send(404, { error: 'not found' });
    if (originFault === 'wrong') {
      // Answers the keyring with a plausible-looking payload that disagrees with
      // the record, then 404s the ledger. Both conditions at once is deliberate:
      // it is the only arrangement that can tell "1 outranks 2" from "2 outranks
      // 1", and therefore the only one that guards the precedence.
      if (req.url.startsWith('/v2/pubkey')) {
        return send(200, { keyId: 'a-different-key', algorithm: 'ECDSA-P256-SHA256', publicKey: 'nope', history: [] });
      }
      return send(404, { error: 'not found' });
    }
    return send(404, {});
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

/**
 * Spawns the harness WITHOUT blocking the event loop.
 *
 * `spawnSync` here deadlocks: the fake server lives in this process, so a
 * synchronous spawn leaves nobody to answer the child's requests. The child
 * waits, the parent waits, and 90 seconds later every test reports `status:
 * null` — which is not a result either, which is the whole point of this file.
 */
function runAgainst(port) {
  return new Promise((resolve) => {
    execFile(process.execPath, [SCRIPT], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 45_000,
      env: {
        ...process.env,
        SYCEE_RW001_ORIGIN: `http://127.0.0.1:${port}`,
        SYCEE_RW001_RPC: `http://127.0.0.1:${port}`,
        SYCEE_RW001_FINGERPRINT: '',
        GATES_RW001_FINGERPRINT: '',
      },
    }, (err, stdout, stderr) => {
      resolve({ status: err ? (typeof err.code === 'number' ? err.code : null) : 0, stdout, stderr });
    });
  });
}

test('an origin that answers 404 exits 2, not 1 and not 0', async () => {
  const { server, port } = await start({ originFault: 'gone' });
  try {
    const r = await runAgainst(port);
    assert.equal(r.status, 2, `expected exit 2, got ${r.status}\n${r.stdout}${r.stderr}`);
    assert.match(r.stdout, /\[UNREACHABLE\]/, 'the transcript must name the condition');
    assert.match(r.stdout, /HTTP 404/, 'the transcript must carry the status');
    assert.doesNotMatch(r.stdout, /ALL CHECKS PASSED/, 'a missing endpoint is not a pass');
  } finally {
    server.close();
  }
});

test('the on-chain half still runs and still asserts when the origin is gone', async () => {
  const { server, port } = await start({ originFault: 'gone' });
  try {
    const r = await runAgainst(port);
    // The payment is served by the fake RPC; the six chain checks must complete
    // before the origin is touched, so a dead origin does not hide a real chain
    // discrepancy behind it.
    assert.match(r.stdout, /\[PASS\] block: 51984731/);
    assert.match(r.stdout, /\[PASS\] value \(calldata word 2, base units\): 20000/);
    assert.match(r.stdout, /RESULT exit=2/);
  } finally {
    server.close();
  }
});

test('an answered-but-wrong origin is exit 1, even when the origin also dies', async () => {
  const { server, port } = await start({ originFault: 'wrong' });
  try {
    const r = await runAgainst(port);
    // Precedence: what we could read disagreed with the record. That is a more
    // specific fact than "the ledger endpoint later 404'd", so 1 wins over 2.
    // The fake origin serves the wrong keyring AND 404s the ledger, so flipping
    // the precedence in the harness changes this test's exit code.
    assert.equal(r.status, 1, `expected exit 1, got ${r.status}\n${r.stdout}${r.stderr}`);
    assert.match(r.stdout, /\[FAIL\] current keyId/);
    assert.match(r.stdout, /CHECK\(S\) FAILED/);
  } finally {
    server.close();
  }
});

test('the three exit codes are documented where a reader will look', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(SCRIPT, 'utf8');
  for (const line of ['0  every asserted check passed', '1  an asserted check failed', '2  the origin could not be reached']) {
    assert.ok(src.includes(line), `header must document exit code: ${line}`);
  }
});
