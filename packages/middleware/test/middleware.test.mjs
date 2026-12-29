import { test } from 'node:test';
import { createServer } from 'node:http';
import assert from 'node:assert/strict';
import {
  createGates,
  memoryStore,
  settlementFromHeaders,
} from '../src/index.mjs';
import { generateKeyPair } from '@sycee/core';

const KEYS = generateKeyPair();

function makeGates(overrides = {}) {
  return createGates({
    resourceId: 'test.resource.v1',
    protocol: 'x402',
    price: { value: '0.001000', currency: 'USDC' },
    // The attempt identity is composed over the request (SPEC §3.1), and a paid
    // route without a payee has no identity to compose. These tests are about
    // the receipt path, so the payee is a fixed address.
    payTo: '0x00000000000000000000000000000000000000aa',
    network: 'eip155:8453',
    scheme: 'exact',
    publicKey: KEYS.publicKey,
    privateKey: KEYS.privateKey,
    agentId: 'test:merchant',
    keyId: 'test-key',
    store: memoryStore(),
    ...overrides,
  });
}

/** Minimal req/res pair just enough for `guard`. */
function fakeRequest({ proof } = {}) {
  const headers = {};
  if (proof) headers['payment-signature'] = proof;
  return { method: 'GET', url: '/paid', headers };
}

function fakeResponse() {
  const state = { headers: {}, body: null, writableEnded: false };
  return {
    state,
    // Mirrors Node's ServerResponse: statusCode is read at end() time, so a plain
    // object property set by the middleware is reflected here too.
    get statusCode() {
      return this._status ?? 200;
    },
    set statusCode(v) {
      this._status = v;
      state.statusCode = v;
    },
    setHeader(k, v) {
      state.headers[k.toLowerCase()] = String(v);
    },
    getHeader(k) {
      return state.headers[k.toLowerCase()];
    },
    end(payload) {
      state.statusCode = this._status ?? 200;
      state.body = payload;
      state.writableEnded = true;
    },
  };
}

const handler = async () => ({ status: 200, body: { ok: true } });

test('a request with no payment proof gets a 402 challenge and no receipt', async () => {
  const res = fakeResponse();
  await makeGates({ attachReceipt: true }).guard(handler)(fakeRequest(), res);
  assert.equal(res.state.statusCode, 402);
  assert.equal(res.state.headers['x-gates-receipt'], undefined);
  const body = JSON.parse(res.state.body);
  assert.equal(body.error, 'payment_required');
});

test('the challenge carries the payment members the buyer needs to compose the identity', async () => {
  // SPEC §3.1.1: an identity only one side can compute is not an identity. The
  // buyer has the request; these five members are the part it cannot infer.
  const res = fakeResponse();
  await makeGates().guard(handler)(fakeRequest(), res);
  const [accept] = JSON.parse(res.state.body).accepts;

  assert.equal(accept.scheme, 'exact');
  assert.equal(accept.network, 'eip155:8453');
  assert.equal(accept.payTo, '0x00000000000000000000000000000000000000aa');
  assert.equal(accept.asset, 'USDC', 'the asset written is the member that gets hashed');
  assert.equal(accept.amount, '0.001000');
  assert.equal(accept.identity_spec, 'sycee/attempt/v1', 'the recipe travels with the values');
});

test('the same proof presented twice increments redeem_count', async () => {
  const gates = makeGates();
  const r1 = fakeResponse();
  await gates.guard(handler)(fakeRequest({ proof: 'proof-abc' }), r1);
  assert.equal(r1.state.statusCode, 200);
  assert.equal(r1.state.headers['x-gates-redeem-count'], '1');

  const r2 = fakeResponse();
  await gates.guard(handler)(fakeRequest({ proof: 'proof-abc' }), r2);
  assert.equal(r2.state.headers['x-gates-redeem-count'], '2', 'a replay must be counted, not hidden');
  assert.equal(
    r2.state.headers['x-gates-proof-hash'],
    r1.state.headers['x-gates-proof-hash'],
    'both redemptions refer to the same proof',
  );
});

test('a different proof starts its own count', async () => {
  const gates = makeGates();
  const r1 = fakeResponse();
  await gates.guard(handler)(fakeRequest({ proof: 'proof-1' }), r1);
  const r2 = fakeResponse();
  await gates.guard(handler)(fakeRequest({ proof: 'proof-2' }), r2);
  assert.equal(r1.state.headers['x-gates-redeem-count'], '1');
  assert.equal(r2.state.headers['x-gates-redeem-count'], '1');
  assert.notEqual(
    r1.state.headers['x-gates-proof-hash'],
    r2.state.headers['x-gates-proof-hash'],
  );
});

test('wire headers are emitted under both the current and legacy names', async () => {
  const gates = makeGates();
  const res = fakeResponse();
  await gates.guard(handler)(fakeRequest({ proof: 'proof-alias' }), res);

  const h = res.state.headers;
  // Current names.
  assert.ok(h['x-sycee-receipt'], 'x-sycee-receipt must be present');
  assert.equal(h['x-sycee-redeem-count'], '1');
  assert.ok(h['x-sycee-proof-hash']);
  // Legacy aliases, still emitted so an already-integrated client keeps working.
  assert.equal(h['x-gates-receipt'], h['x-sycee-receipt'], 'the alias must carry the same receipt');
  assert.equal(h['x-gates-redeem-count'], h['x-sycee-redeem-count']);
  assert.equal(h['x-gates-proof-hash'], h['x-sycee-proof-hash']);
});

test('a refusal emits the header alias too', async () => {
  const gates = makeGates({ verifyPayment: async () => ({ ok: false, reason: 'wrong_amount' }) });
  const res = fakeResponse();
  await gates.guard(handler)(fakeRequest({ proof: 'proof-refuse' }), res);

  assert.equal(res.state.statusCode, 402);
  assert.ok(res.state.headers['x-sycee-refusal'], 'x-sycee-refusal must be present');
  assert.equal(res.state.headers['x-gates-refusal'], res.state.headers['x-sycee-refusal']);
});

test('a merchant receipt never claims the buyer consumed the result', async () => {
  const res = fakeResponse();
  const envelope = await makeGates().guard(handler)(fakeRequest({ proof: 'proof-x' }), res);
  assert.equal(envelope.vsr.result.consumed, 'unknown', 'only the buyer can attest consumption');
  assert.equal(envelope.vsr.signer.role, 'merchant');
  assert.equal(envelope.vsr.completeness, 'unilateral_merchant');
});

test('a rejected payment writes no receipt but still leaves the proof hash', async () => {
  const gates = makeGates({
    verifyPayment: async () => ({ ok: false, reason: 'insufficient_funds' }),
  });
  const res = fakeResponse();
  await gates.guard(handler)(fakeRequest({ proof: 'proof-bad' }), res);
  assert.equal(res.state.statusCode, 402);
  assert.equal(res.state.headers['x-gates-receipt'], undefined);
  assert.ok(
    res.state.headers['x-gates-proof-hash'],
    'the refusal still has to identify which attempt was refused',
  );
});

test('the receipt header decodes to a JSON envelope', async () => {
  const res = fakeResponse();
  await makeGates().guard(handler)(fakeRequest({ proof: 'proof-y' }), res);
  const decoded = JSON.parse(Buffer.from(res.state.headers['x-gates-receipt'], 'base64url').toString('utf8'));
  assert.equal(decoded.vsr.resource_id, 'test.resource.v1');
  assert.equal(typeof decoded.signature, 'string');
});

test('settlement headers map onto the predicate, unknown stays unset', () => {
  assert.equal(settlementFromHeaders({}), undefined, 'no signal is not the same as "absent"');
  assert.equal(settlementFromHeaders({ 'x-payment-settled': 'true' }), 'settled');
  assert.equal(settlementFromHeaders({ 'x-settlement-status': 'queued' }), 'in_flight');
  assert.equal(settlementFromHeaders({ 'x-settlement-status': 'absent' }), 'absent');
});

test('a refusal response carries the member digests, not just a success', async () => {
  // The refused calls are the ones an operator diagnoses, and the ones a proxy
  // is most likely to disagree on. Publishing the members only on success made
  // the header useless for exactly the rows that get investigated.
  const gates = makeGates({ replayPolicy: 'refuse' });
  const first = fakeResponse();
  await gates.guard(handler)(fakeRequest(), first);
  const second = fakeResponse();
  await gates.guard(handler)(fakeRequest(), second);

  if (second.state.statusCode === 402) {
    assert.ok(second.state.headers['x-sycee-members'], 'a refused call says which members it hashed');
  }
  assert.ok(first.state.headers['x-sycee-members'], 'a successful call says so too');
});

test('the member header names all nine members and withholds the query', async () => {
  const gates = makeGates();
  const res = fakeResponse();
  await gates.guard(handler)(fakeRequest(), res);

  const raw = res.state.headers['x-sycee-members'];
  const published = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
  for (const name of ['method', 'origin', 'path', 'payTo', 'asset', 'network', 'amount', 'scheme']) {
    assert.match(published[name], /^sha256:[0-9a-f]{64}$/, `${name} is published as a digest`);
  }
  assert.equal(published.query, null, 'the query is withheld: it can carry a credential');
});

test('ordinary real Node direct end attaches a receipt before sending and records actual HTTP status', async () => {
  const gates = makeGates();
  const envelopes = [];
  const server = createServer(async (req, res) => {
    const envelope = await gates.guard(async (_req, response) => {
      response.statusCode = req.url === '/ok' ? 201 : req.url === '/redirect' ? 302 : 503;
      response.end('body');
    })(req, res);
    envelopes.push(envelope);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    for (const [path, status, delivery] of [['/ok', 201, 'delivered'], ['/redirect', 302, 'failed'], ['/error', 503, 'failed']]) {
      const res = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
        headers: { 'payment-signature': 'test-proof' }, redirect: 'manual',
      });
      assert.equal(res.status, status);
      assert.equal(await res.text(), 'body');
      const receipt = JSON.parse(Buffer.from(res.headers.get('x-sycee-receipt'), 'base64url').toString('utf8'));
      assert.equal(receipt.vsr.delivery.status, delivery);
      assert.equal(receipt.vsr.result.consumed, 'unknown');
    }
    assert.deepEqual(envelopes.map(e => e.vsr.delivery.status), ['delivered', 'failed', 'failed']);
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('streamed response never writes receipt headers after writeHead and preserves committed error status', async () => {
  const gates = makeGates();
  let observed;
  const server = createServer(async (req, res) => {
    observed = await gates.guard(async (_req, response) => {
      response.writeHead(503, { 'content-type': 'text/plain' });
      response.write('first');
      response.statusCode = 200; // does not change the already committed 503
      response.end('second');
    })(req, res);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/stream`, {
      headers: { 'payment-signature': 'stream-proof' },
    });
    assert.equal(res.status, 503);
    assert.equal(await res.text(), 'firstsecond');
    assert.equal(res.headers.get('x-sycee-receipt'), null, 'headers already sent; use returned local evidence');
    assert.equal(observed.vsr.delivery.status, 'failed');
    assert.equal(gates.ledger().length, 1);
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('an incomplete direct handler return is not evidence of delivered output', async () => {
  const gates = makeGates();
  const res = fakeResponse();
  const envelope = await gates.guard(async () => undefined)(fakeRequest({ proof: 'not-complete' }), res);
  assert.equal(envelope, null);
  assert.equal(res.state.headers['x-sycee-receipt'], undefined);
  assert.equal(gates.ledger().length, 0);
});

test('serialization failure and invalid native end chunk never expose success evidence', async () => {
  for (const attachReceipt of [false, true]) {
    const gates = makeGates({ attachReceipt });
    const server = createServer(async (req, res) => {
      try {
        await gates.guard(async (_req, response) => {
          if (req.url === '/invalid-chunk') { response.end(123); return; }
          return { status: 200, body: { bad: 1n } };
        })(req, res);
      } catch {
        res.statusCode = 500;
        res.end('error');
      }
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
      for (const path of ['/serialization', '/invalid-chunk']) {
        const res = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
          headers: { 'payment-signature': 'proof-error' },
        });
        assert.equal(res.status, 500);
        assert.equal(await res.text(), 'error');
        const receipt = JSON.parse(Buffer.from(res.headers.get('x-sycee-receipt'), 'base64url').toString('utf8'));
        assert.equal(receipt.vsr.delivery.status, 'failed');
      }
    } finally { await new Promise(resolve => server.close(resolve)); }
  }
});

test('asynchronous streaming completion exposes signed local receipt via onReceipt callback', async () => {
  let notify;
  const received = new Promise(resolve => { notify = resolve; });
  const gates = makeGates({ onReceipt: notify });
  const server = createServer(async (req, res) => {
    const result = await gates.guard(async (_req, response) => {
      response.writeHead(200, { 'content-type': 'text/plain' });
      response.write('first');
      setImmediate(() => response.end('second'));
    })(req, res);
    assert.equal(result, null, 'handler did not complete when guard returned');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/late`, {
      headers: { 'payment-signature': 'proof-late' },
    });
    assert.equal(await res.text(), 'firstsecond');
    assert.equal(res.headers.get('x-sycee-receipt'), null);
    const envelope = await received;
    assert.equal(envelope.vsr.delivery.status, 'delivered');
    assert.ok(envelope.signature);
  } finally { await new Promise(resolve => server.close(resolve)); }
});
