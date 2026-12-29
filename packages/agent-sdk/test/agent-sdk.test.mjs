import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSpend } from '../src/index.mjs';
import { generateKeyPair } from '@sycee/core';

const AGENT_KEYS = generateKeyPair();

function response({ status = 200, headers = {}, body = {} } = {}) {
  const h = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { get: (k) => h.get(k.toLowerCase()) ?? null },
    clone() {
      return { json: async () => body };
    },
  };
}

function makeSpend(script, proof = 'proof-abc') {
  const calls = [];
  let i = 0;
  const spend = createSpend({
    agentId: 'test:agent',
    publicKey: AGENT_KEYS.publicKey,
    privateKey: AGENT_KEYS.privateKey,
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      const next = script[Math.min(i, script.length - 1)];
      i += 1;
      return typeof next === 'function' ? next() : next;
    },
    pay: async (challenge) => {
      assert.ok(challenge, 'the 402 body is handed to the payer');
      return proof;
    },
  });
  return { spend, calls };
}

test('a non-402 response passes straight through without paying', async () => {
  const { spend, calls } = makeSpend([response({ status: 200 })]);
  const res = await spend.fetch('https://example.test/free');
  assert.equal(res.status, 200);
  assert.equal(calls.length, 1, 'no second request when nothing is being charged');
  assert.equal(spend.receipts().length, 0, 'a free call leaves no spend entry');
});

test('a 402 is paid once and retried with the proof header', async () => {
  const { spend, calls } = makeSpend([
    response({ status: 402, body: { accepts: [{ protocol: 'x402' }] } }),
    response({ status: 200 }),
  ]);
  const res = await spend.fetch('https://example.test/paid');
  assert.equal(res.status, 200);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].init.headers.get('payment-signature'), 'proof-abc');
});

test('every paid call leaves one spend entry keyed by the proof hash', async () => {
  const { spend } = makeSpend([
    response({ status: 402 }),
    response({ status: 200 }),
  ]);
  await spend.fetch('https://example.test/paid');
  const [envelope] = spend.receipts();
  assert.match(envelope.vsr.payment.proof_hash, /^sha256:[0-9a-f]{64}$/);
  assert.equal(envelope.vsr.result.consumed, 'unknown', 'delivery is not consumption');
});

test('the same proof used twice yields two entries with one proof hash', async () => {
  const { spend } = makeSpend([
    response({ status: 402 }),
    response({ status: 200 }),
    response({ status: 402 }),
    response({ status: 200 }),
  ]);
  await spend.fetch('https://example.test/paid');
  await spend.fetch('https://example.test/paid');
  const entries = spend.receipts();
  assert.equal(entries.length, 2, 'a replay is a second attempt and must stay visible');
  assert.equal(
    entries[0].vsr.payment.proof_hash,
    entries[1].vsr.payment.proof_hash,
    'identical proofs collapse to one hash so the two attempts can be reconciled',
  );
});

test('consumption is attested by the agent, not by the merchant', async () => {
  const { spend } = makeSpend([
    response({ status: 402 }),
    response({ status: 200 }),
  ]);
  const res = await spend.fetch('https://example.test/paid');
  res.gates.consumedBy('task_1');
  const [envelope] = spend.receipts();
  assert.equal(envelope.vsr.result.consumed, 'yes');
  assert.deepEqual(envelope.vsr.result.consumed_by, ['task_1']);
  assert.ok(envelope.vsr.result.consumed_at, 'attesting consumption records when it happened');
});

test('a failed retry is recorded as failed delivery, not as success', async () => {
  const { spend } = makeSpend([
    response({ status: 402 }),
    response({ status: 500 }),
  ]);
  const res = await spend.fetch('https://example.test/paid');
  assert.equal(res.status, 500);
  const [envelope] = spend.receipts();
  assert.equal(envelope.vsr.delivery.status, 'failed');
});

// Explicit barriers make the interleavings reproducible without sleeps or an
// external payment rail. The two calls can share a proof and task ID without
// sharing ownership of their individual buyer-side evidence entries.
function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

function concurrentSpend({ beforeDelivery = async () => {}, status = () => 200 } = {}) {
  return createSpend({
    agentId: 'test:agent',
    ...AGENT_KEYS,
    pay: async () => 'same-proof',
    fetchImpl: async (url, init) => {
      if (!new Headers(init?.headers).has('payment-signature')) {
        return response({ status: 402 });
      }
      await beforeDelivery(url);
      return response({ status: status(url) });
    },
  });
}

const paidUrl = (name) => `https://example.test/${name}`;
const entryFor = (spend, name) => spend.ledger.find((entry) => entry.url === paidUrl(name));

test('concurrent wrapped invocations, even with the same task ID, cannot attest each other', async () => {
  const spend = concurrentSpend();
  const aFetched = deferred();
  const bFetched = deferred();
  const releaseB = deferred();
  const a = spend.wrapTool('same-task', async (fetchPaid) => {
    await fetchPaid(paidUrl('a'));
    aFetched.resolve();
    await bFetched.promise;
  }, { assumeConsumed: true })();
  await aFetched.promise;
  const b = spend.wrapTool('same-task', async (fetchPaid) => {
    await fetchPaid(paidUrl('b'));
    bFetched.resolve();
    await releaseB.promise;
  })();
  await a;
  assert.equal(entryFor(spend, 'a').consumed, 'yes');
  assert.deepEqual(entryFor(spend, 'a').consumedBy, ['same-task']);
  assert.equal(entryFor(spend, 'b').consumed, 'unknown');
  assert.deepEqual(entryFor(spend, 'b').consumedBy, []);
  releaseB.resolve();
  await b;
  assert.equal(entryFor(spend, 'b').consumed, 'unknown');
});

test('scope closes only its owned entries, leaving another active scope and direct fetch unknown', async () => {
  const spend = concurrentSpend();
  const aFetched = deferred();
  const bFetched = deferred();
  const releaseB = deferred();
  const a = spend.scope('a', async (fetchPaid) => {
    await fetchPaid(paidUrl('a'));
    aFetched.resolve();
    await bFetched.promise;
  }, { assumeUnknown: false });
  await aFetched.promise;
  await spend.fetch(paidUrl('direct'));
  const b = spend.scope('b', async (fetchPaid) => {
    const res = await fetchPaid(paidUrl('b'));
    bFetched.resolve();
    await releaseB.promise;
    res.gates.consumedBy('b');
  });
  await a;
  assert.equal(entryFor(spend, 'a').consumed, 'no');
  assert.equal(entryFor(spend, 'b').consumed, 'unknown');
  assert.equal(entryFor(spend, 'direct').consumed, 'unknown');
  releaseB.resolve();
  await b;
  assert.equal(entryFor(spend, 'b').consumed, 'yes');
  assert.deepEqual(entryFor(spend, 'b').consumedBy, ['b']);
});

test('wrapTool does not infer consumption without explicit opt-in, and preserves manual reports', async () => {
  const spend = concurrentSpend();
  await spend.wrapTool('task', async (fetchPaid) => {
    await fetchPaid(paidUrl('unmarked'));
    const res = await fetchPaid(paidUrl('explicit'));
    res.gates.consumedBy('manual-task');
  })();
  assert.equal(entryFor(spend, 'unmarked').consumed, 'unknown');
  assert.equal(entryFor(spend, 'explicit').consumed, 'yes');
  assert.deepEqual(entryFor(spend, 'explicit').consumedBy, ['manual-task']);
});

test('wrapTool opt-in cannot override explicit discard or claim failed delivery was used', async () => {
  const spend = concurrentSpend({ status: (url) => url.endsWith('/fail') ? 500 : 200 });
  await spend.wrapTool('task', async (fetchPaid) => {
    const res = await fetchPaid(paidUrl('discard'));
    res.gates.notConsumed();
    await fetchPaid(paidUrl('fail'));
    await fetchPaid(paidUrl('used'));
  }, { assumeConsumed: true })();
  assert.equal(entryFor(spend, 'discard').consumed, 'no');
  assert.equal(entryFor(spend, 'fail').consumed, 'unknown');
  assert.equal(entryFor(spend, 'used').consumed, 'yes');
});

test('a failed or unfinished tool invocation never implicitly attests use', async () => {
  const lateDelivery = deferred();
  const spend = concurrentSpend({ beforeDelivery: (url) => url.endsWith('/late') ? lateDelivery.promise : undefined });
  await assert.rejects(spend.wrapTool('task', async (fetchPaid) => {
    await fetchPaid(paidUrl('throw'));
    throw new Error('tool failed');
  }, { assumeConsumed: true })(), /tool failed/);
  assert.equal(entryFor(spend, 'throw').consumed, 'unknown');
  let late;
  await spend.wrapTool('task', async (fetchPaid) => {
    late = fetchPaid(paidUrl('late'));
  }, { assumeConsumed: true })();
  lateDelivery.resolve();
  await late;
  assert.equal(entryFor(spend, 'late').consumed, 'unknown');
});

test('scope preserves unknown by default when marking completeness is not guaranteed', async () => {
  const spend = concurrentSpend();
  await spend.scope('task', async (fetchPaid) => {
    await fetchPaid(paidUrl('unmarked'));
  });
  assert.equal(entryFor(spend, 'unmarked').consumed, 'unknown');
});
