import test from 'node:test';
import assert from 'node:assert/strict';

import { generateKeyPair, verifyClaim, attemptIdentity, canonicalJSON, refusalLedger, sha256 } from '@sycee/core';
import { createGates, memoryStore } from '../src/index.mjs';

const KEYS = generateKeyPair();
const PAY_TO = '0x9999999999999999999999999999999999999999';

function fakeResponse() {
  const state = { statusCode: undefined, headers: {}, body: null, writableEnded: false };
  return {
    state,
    set statusCode(v) {
      state.statusCode = v;
    },
    get statusCode() {
      return state.statusCode;
    },
    get writableEnded() {
      return state.writableEnded;
    },
    setHeader(k, v) {
      state.headers[k.toLowerCase()] = String(v);
    },
    getHeader(k) {
      return state.headers[k.toLowerCase()];
    },
    end(payload) {
      state.body = payload;
      state.writableEnded = true;
    },
  };
}

function makeGates(over = {}) {
  return createGates({
    resourceId: 'search.v1',
    protocol: 'x402',
    price: { value: '0.01', currency: 'USDC' },
    publicKey: KEYS.publicKey,
    privateKey: KEYS.privateKey,
    payTo: PAY_TO,
    store: memoryStore(),
    ...over,
  });
}

function req(headers = {}, url = '/search') {
  return { method: 'POST', url, headers };
}

function decode(header) {
  return JSON.parse(Buffer.from(header, 'base64url').toString('utf8'));
}

/* ---------------------------------------------------------------- *
 * the gap this closes: a refusal leaves a row
 * ---------------------------------------------------------------- */

test('a refused payment records a row, and the row names a reason with a bounded class', async () => {
  const gates = makeGates({
    verifyPayment: async () => ({ ok: false, reason: 'insufficient_funds' }),
  });
  const res = fakeResponse();
  await gates.guard(async () => ({ status: 200, body: { ok: true } }))(req({ 'payment-signature': 'proof-1' }), res);

  assert.equal(res.state.statusCode, 402);
  const rows = gates.refusals();
  assert.equal(rows.length, 1, 'a refused attempt must leave something behind');
  assert.equal(rows[0].decision, 'refused');
  assert.equal(rows[0].reason, 'insufficient_funds');
  // The balance is a value at a block and the row carries no block reference, so
  // a third party can check a similar balance later, never this one. The row
  // closes at the issuer's word (§5, §15.5).
  assert.equal(rows[0].evidence_class, 'issuer_asserted');
  assert.equal(rows[0].proof_hash, rows[0].proof_hash.match(/^sha256:[0-9a-f]{64}$/)[0]);
  assert.equal(rows[0].signer.role, 'merchant');
});

test('the 402 body carries a claim the buyer can hold and verify offline', async () => {
  const gates = makeGates({ verifyPayment: async () => ({ ok: false, reason: 'wrong_amount' }) });
  const res = fakeResponse();
  await gates.guard(async () => ({ status: 200, body: {} }))(req({ 'payment-signature': 'proof-2' }), res);

  const body = JSON.parse(res.state.body);
  assert.equal(body.error, 'payment_rejected');
  assert.ok(body.refusal_receipt, 'the buyer must not be left with only its own word');
  const v = verifyClaim(body.refusal_receipt, { payTo: PAY_TO });
  assert.equal(v.valid, true, v.errors.join('; '));
  assert.equal(v.checks.signingKeyDistinct, true, 'the signing key is not the payee address');
  assert.equal(body.refusal_receipt.refusal.reason, 'wrong_amount');
});

test('a verifier that throws is recorded as a refusal instead of escaping as a 500', async () => {
  const gates = makeGates({
    verifyPayment: async () => {
      throw new Error('facilitator unreachable');
    },
  });
  const res = fakeResponse();
  await gates.guard(async () => ({ status: 200, body: {} }))(req({ 'payment-signature': 'proof-3' }), res);

  assert.equal(res.state.statusCode, 402);
  const [row] = gates.refusals();
  assert.equal(row.reason, 'internal_error');
  assert.equal(row.settlement, 'unknown');
  assert.equal(row.final, false);
  assert.equal(row.evidence_class, 'issuer_asserted', 'a server failure proves nothing to the buyer');
});

test('a verifier that threw leaves settlement unrecorded, so a replay is fail-closed', async () => {
  let calls = 0;
  const gates = makeGates({
    replayPolicy: 'refuse',
    verifyPayment: async () => {
      calls += 1;
      if (calls === 1) throw new Error('facilitator unreachable');
      return { ok: true };
    },
  });
  const handler = gates.guard(async () => ({ status: 200, body: {} }));

  // First presentation: the verifier crashes. It must NOT be recorded as
  // "never reached the rail", because the rail was never readable.
  await handler(req({ 'payment-signature': 'crashed-proof' }), fakeResponse());

  // Second presentation: the verifier now passes, so the repeat comparison
  // runs. Because the first attempt left no settlement claim, the replay must
  // be fail-closed (could_not_compare), not misread as a first purchase.
  const second = fakeResponse();
  await handler(req({ 'payment-signature': 'crashed-proof' }), second);
  assert.equal(second.state.statusCode, 402);

  const rows = gates.refusals();
  assert.equal(rows[0].reason, 'internal_error', 'the crash itself is a refusal, not a 500');
  assert.equal(rows[1].reason, 'could_not_compare', 'the replay cannot be compared, so it must not be accepted');
  assert.equal(rows[1].settlement, 'unknown');
  assert.equal(rows[1].final, false);
});

test('an ambiguous verifier failure does not overwrite a previous settlement observation', async () => {
  const gates = makeGates({
    verifyPayment: async () => ({ ok: false, reason: 'facilitator_timeout' }),
  });
  const proof = 'unresolved-observation';
  const hash = sha256(proof);
  await gates.store.incr(hash, 'resource');
  await gates.store.recordSettlement(hash, 'settled');
  const res = fakeResponse();
  await gates.guard(async () => assert.fail('refused request ran the handler'))(
    req({ 'payment-signature': proof }), res,
  );
  assert.equal(res.state.statusCode, 402);
  assert.equal(JSON.parse(res.state.body).refusal_receipt.refusal.settlement, 'unknown');
  assert.equal((await gates.store.get(hash)).settlement, 'settled');
});

test('an unrecognised verifier reason is recorded at the weakest class, not dropped', async () => {
  const gates = makeGates({ verifyPayment: async () => ({ ok: false, reason: 'some_vendor_code' }) });
  const res = fakeResponse();
  await gates.guard(async () => ({ status: 200, body: {} }))(req({ 'payment-signature': 'proof-4' }), res);

  const [row] = gates.refusals();
  assert.equal(row.reason, 'internal_error');
  assert.equal(row.evidence_class, 'issuer_asserted');
});

test('a known vendor string maps onto the closed reason set', async () => {
  const gates = makeGates({ verifyPayment: async () => ({ ok: false, reason: 'invalid_proof' }) });
  const res = fakeResponse();
  await gates.guard(async () => ({ status: 200, body: {} }))(req({ 'payment-signature': 'proof-5' }), res);
  assert.equal(gates.refusals()[0].reason, 'invalid_signature');
});

/* ---------------------------------------------------------------- *
 * accepted and refused rows live on one ledger
 * ---------------------------------------------------------------- */

test('accepted and refused decisions share one ledger and the tally adds up', async () => {
  const gates = makeGates();
  await gates.guard(async () => ({ status: 200, body: { hit: 1 } }))(req({ 'payment-signature': 'proof-ok' }), fakeResponse());
  await gates.guard(async () => ({ status: 200, body: {} }))(req({}), fakeResponse());

  const tally = gates.tally();
  assert.equal(tally.total, 1, 'the call with no proof is a challenge, not a decision');
  assert.equal(tally.accepted, 1);
  assert.equal(tally.refused, 0);
  assert.equal(gates.ledger().length, 1);
});

test('a challenge with no proof is not recorded as a refusal', async () => {
  const gates = makeGates();
  const res = fakeResponse();
  await gates.guard(async () => ({ status: 200, body: {} }))(req({}), res);
  assert.equal(res.state.statusCode, 402);
  assert.equal(gates.ledger().length, 0, 'nothing was refused; the buyer simply had not paid yet');
});

test('every refusal in the ledger exports as a verified claim', async () => {
  const gates = makeGates({
    verifyPayment: async (proof) => (proof === 'good' ? { ok: true, settlement: 'settled' } : { ok: false, reason: 'commercial_refusal' }),
  });
  await gates.guard(async () => ({ status: 200, body: {} }))(req({ 'payment-signature': 'bad-1' }), fakeResponse());
  await gates.guard(async () => ({ status: 200, body: {} }))(req({ 'payment-signature': 'bad-2' }), fakeResponse());

  const claims = gates.claims();
  assert.equal(claims.length, 2);
  for (const c of claims) {
    const v = verifyClaim(c, { payTo: PAY_TO });
    assert.equal(v.valid, true, v.errors.join('; '));
    assert.equal(c.refusal.evidence_class, 'issuer_asserted');
  }
});

/* ---------------------------------------------------------------- *
 * the payload-is-not-attempt case, end to end
 * ---------------------------------------------------------------- */

test('a replay is a second attempt, not the same attempt twice', async () => {
  const gates = makeGates();
  const handler = gates.guard(async () => ({ status: 200, body: { hit: 1 } }));
  const first = fakeResponse();
  const second = fakeResponse();
  await handler(req({ 'payment-signature': 'same-proof' }), first);
  await handler(req({ 'payment-signature': 'same-proof' }), second);

  const rows = gates.ledger();
  assert.equal(rows.length, 2);
  // §4: the identity is over the request, so a replay is the same attempt
  // presented again — one identity, two presentations, two rows.
  assert.equal(rows[0].attempt_identity, rows[1].attempt_identity, 'one request, one identity');
  assert.deepEqual(rows.map((r) => r.presentation), [1, 2], 'two presentations, two rows');
  assert.equal(rows[0].decision, 'accepted');
  assert.equal(rows[1].decision, 'accepted', 'count mode records the reuse without refusing it');
  assert.equal(second.state.headers['x-gates-redeem-count'], '2');
});

test('under replayPolicy refuse, a repeat is declined with a claim instead of billed twice', async () => {
  const gates = makeGates({ replayPolicy: 'refuse' });
  const handler = gates.guard(async () => ({ status: 200, body: { hit: 1 } }));

  let delivered = 0;
  const counted = gates.guard(async () => {
    delivered += 1;
    return { status: 200, body: { hit: delivered } };
  });

  const first = fakeResponse();
  await counted(req({ 'payment-signature': 'twice' }), first);
  assert.equal(delivered, 1, 'the first call is served');

  const second = fakeResponse();
  await counted(req({ 'payment-signature': 'twice' }), second);
  assert.equal(second.state.statusCode, 402);
  assert.equal(delivered, 1, 'the handler did not run a second time');

  const body = JSON.parse(second.state.body);
  assert.ok(body.refusal_receipt);
  const [row] = gates.refusals();
  assert.equal(row.decision, 'refused');
  assert.equal(row.reason, 'replay_in_flight');
  assert.equal(row.final, false, 'the first attempt is not yet final, so neither is the refusal');

  const v = verifyClaim(body.refusal_receipt, { payTo: PAY_TO });
  assert.equal(v.valid, true, v.errors.join('; '));
});

test('a settled earlier attempt makes the replay a settled replay, and the refusal is final', async () => {
  const gates = makeGates({
    replayPolicy: 'refuse',
    verifyPayment: async () => ({ ok: true, settlement: 'settled' }),
  });
  const handler = gates.guard(async () => ({ status: 200, body: { hit: 1 } }));

  await handler(req({ 'payment-signature': 'settled-proof' }), fakeResponse());
  const second = fakeResponse();
  await handler(req({ 'payment-signature': 'settled-proof' }), second);

  assert.equal(second.state.statusCode, 402);
  const [row] = gates.refusals();
  assert.equal(row.reason, 'replay_already_settled', 'the earlier attempt settled; saying "in flight" would be false');
  assert.equal(row.settlement, 'settled');
  assert.equal(row.final, true, 'a settled earlier attempt makes this refusal final');

  const v = verifyClaim(JSON.parse(second.state.body).refusal_receipt, { payTo: PAY_TO });
  assert.equal(v.valid, true, v.errors.join('; '));
});

test("the replay comparison reads the earlier attempt, not this request's headers", async () => {
  const gates = makeGates({ replayPolicy: 'refuse' });
  const handler = gates.guard(async () => ({ status: 200, body: {} }));

  // The first attempt carried no settlement signal at all, so what is known
  // about it is "in flight". This request asserting `settled` describes itself.
  await handler(req({ 'payment-signature': 'header-proof' }), fakeResponse());
  const second = fakeResponse();
  await handler(
    req({ 'payment-signature': 'header-proof', 'x-payment-settled': 'true' }),
    second,
  );

  const [row] = gates.refusals();
  assert.equal(row.reason, 'replay_in_flight');
  assert.equal(row.settlement, 'pending');
});

test('a store that cannot say how the earlier attempt settled yields could_not_compare, not pending', async () => {
  const counts = new Map();
  const bare = {
    async incr(proofHash) {
      const n = (counts.get(proofHash) ?? 0) + 1;
      counts.set(proofHash, n);
      return { count: n, resources: [], firstSeen: new Date().toISOString() };
    },
    async get(proofHash) {
      // no `settlement`: the store keeps the count and nothing else
      return { count: counts.get(proofHash) ?? 0, resources: [], firstSeen: new Date().toISOString() };
    },
  };
  const gates = makeGates({ replayPolicy: 'refuse', store: bare });
  const handler = gates.guard(async () => ({ status: 200, body: {} }));

  await handler(req({ 'payment-signature': 'bare-proof' }), fakeResponse());
  const second = fakeResponse();
  await handler(req({ 'payment-signature': 'bare-proof' }), second);

  const [row] = gates.refusals();
  assert.equal(row.reason, 'could_not_compare', 'nothing was observed, so nothing may be asserted');
  assert.equal(row.settlement, 'unknown');
});

/* ---------------------------------------------------------------- *
 * key hygiene
 * ---------------------------------------------------------------- */

test('a middleware configured with the payee address as its signing key refuses to record', async () => {
  const gates = createGates({
    resourceId: 'search.v1',
    publicKey: PAY_TO,
    privateKey: KEYS.privateKey,
    payTo: PAY_TO,
    store: memoryStore(),
  });
  await assert.rejects(
    () => gates.guard(async () => ({ status: 200, body: {} }))(req({ 'payment-signature': 'p' }), fakeResponse()),
    /signing_key_is_payee/,
  );
});

test('with keepRefusals off the older behaviour is unchanged and nothing is stored', async () => {
  const gates = makeGates({ keepRefusals: false });
  const res = fakeResponse();
  await gates.guard(async () => ({ status: 200, body: { ok: true } }))(req({ 'payment-signature': 'p' }), res);
  assert.equal(gates.ledger().length, 0);
  assert.equal(gates.refusals().length, 0);
  assert.ok(res.state.headers['x-gates-receipt'], 'the accepted receipt is still issued');
});

test('two servers record one attempt under their own key, so neither can speak for the other', async () => {
  const a = makeGates();
  const otherKeys = generateKeyPair();
  const b = makeGates({ publicKey: otherKeys.publicKey, privateKey: otherKeys.privateKey });
  const env = { 'payment-signature': 'shared' };
  await a.guard(async () => ({ status: 200, body: {} }))(req(env), fakeResponse());
  await b.guard(async () => ({ status: 200, body: {} }))(req(env), fakeResponse());

  const [rowA] = a.ledger();
  const [rowB] = b.ledger();
  assert.equal(rowA.attempt_identity, rowB.attempt_identity, 'the attempt is the attempt, whoever recorded it');
  assert.notEqual(rowA.signer.public_key, rowB.signer.public_key, 'but the claim about it is each server\'s own');
});

test('the ledger refuses to record a second, contradictory verdict on one attempt', () => {
  const led = refusalLedger({ signingPublicKey: KEYS.publicKey, privateKey: KEYS.privateKey });
  const id = attemptIdentity({
    method: 'POST', origin: 'https://seller.example', path: '/x', query: '',
    payTo: '0x00000000000000000000000000000000000000aa', asset: 'USDC',
    network: 'eip155:8453', amount: '0.02', scheme: 'exact',
  });
  assert.equal(led.record({ decision: 'accepted', attemptIdentity: id, settlement: 'settled' }).recorded, true);
  const second = led.record({
    decision: 'refused',
    reason: 'insufficient_funds',
    attemptIdentity: id,
    settlement: 'not_submitted',
  });
  assert.equal(second.recorded, false, 'a contradiction is reported, not written over the first row');
  assert.equal(second.conflict.path, 'decision');
  assert.equal(led.rows().length, 1);
  assert.equal(led.conflicts().length, 1);
  void canonicalJSON;
});

test('a non-submission refusal on a repeat does not overwrite previous proof settlement', async () => {
  const gates = makeGates({
    verifyPayment: async () => ({ ok: false, reason: 'commercial_refusal', settlement: 'not_submitted' }),
  });
  const proof = 'first-settlement-unknown';
  const hash = sha256(proof);
  await gates.store.incr(hash, 'resource');
  const res = fakeResponse();
  await gates.guard(async () => assert.fail('refused request ran handler'))(
    req({ 'payment-signature': proof }), res,
  );
  assert.equal(JSON.parse(res.state.body).refusal_receipt.refusal.settlement, 'not_submitted');
  assert.equal((await gates.store.get(hash)).settlement, null, 'unknown first settlement stays unknown');
});

test('presentation ordinals survive new middleware instances sharing the same store, even with different proofs', async () => {
  const store = memoryStore();
  const first = makeGates({ store, verifyPayment: async () => ({ ok: false, reason: 'commercial_refusal' }) });
  const second = makeGates({ store, verifyPayment: async () => ({ ok: false, reason: 'commercial_refusal' }) });
  const r1 = fakeResponse();
  const r2 = fakeResponse();
  await first.guard(async () => assert.fail())(req({ 'payment-signature': 'proof-a' }), r1);
  await second.guard(async () => assert.fail())(req({ 'payment-signature': 'proof-b' }), r2);
  const row1 = JSON.parse(r1.state.body).refusal_receipt.refusal;
  const row2 = JSON.parse(r2.state.body).refusal_receipt.refusal;
  assert.equal(row1.attempt_identity, row2.attempt_identity);
  assert.deepEqual([row1.presentation, row2.presentation], [1, 2]);
});

test('concurrent presentations reserve ordinals in ingress order, not completion order', async () => {
  const store = memoryStore();
  let entered;
  let finish;
  const enteredFirst = new Promise(resolve => { entered = resolve; });
  const releaseFirst = new Promise(resolve => { finish = resolve; });
  const gates = makeGates({ store, verifyPayment: async proof => {
    if (proof === 'a') { entered(); await releaseFirst; }
    return { ok: false, reason: 'commercial_refusal' };
  } });
  const handler = gates.guard(async () => assert.fail());
  const a = fakeResponse();
  const b = fakeResponse();
  const first = handler(req({ 'payment-signature': 'a' }), a);
  await enteredFirst;
  await handler(req({ 'payment-signature': 'b' }), b);
  finish();
  await first;
  assert.equal(JSON.parse(a.state.body).refusal_receipt.refusal.presentation, 1);
  assert.equal(JSON.parse(b.state.body).refusal_receipt.refusal.presentation, 2);
});

for (const [rail, stored, expectedReason] of [
  ['pending', 'in_flight', 'replay_in_flight'],
  ['settled', 'settled', 'replay_already_settled'],
]) {
  test(`trusted false/${rail} persists rail evidence for the same proof and second arrival`, async () => {
    let calls = 0;
    const gates = makeGates({ replayPolicy: 'refuse', verifyPayment: async () =>
      ++calls === 1 ? {ok:false,reason:'commercial_refusal',settlement:rail} : {ok:true} });
    const handler = gates.guard(async () => assert.fail('a refused payment must not run the handler'));
    const original = fakeResponse(), repeat = fakeResponse();
    await handler(req({'payment-signature':'one-proof'}), original);
    const first = JSON.parse(original.state.body).refusal_receipt.refusal;
    assert.equal(first.settlement,rail);
    assert.equal(first.final,rail === 'settled');
    assert.equal((await gates.store.get(sha256('one-proof'))).settlement,stored);
    assert.equal(await gates.store.get(sha256('another-proof')),null);
    await handler(req({'payment-signature':'one-proof'}), repeat);
    const second=JSON.parse(repeat.state.body).refusal_receipt.refusal;
    assert.equal(second.reason,expectedReason);
    assert.equal(second.settlement,rail);
    assert.equal(second.final,rail === 'settled');
    assert.equal((await gates.store.get(sha256('one-proof'))).settlement,stored);
  });
}

test('new same-proof trusted pending observation supersedes absence and refuses third arrival', async () => {
  const verdicts=[
    {ok:false,reason:'commercial_refusal',settlement:'not_submitted'},
    {ok:false,reason:'commercial_refusal',settlement:'pending'},
    {ok:true},
  ];
  const gates=makeGates({replayPolicy:'refuse',verifyPayment:async()=>verdicts.shift()});
  const guarded=gates.guard(async()=>assert.fail('known pending proof must not run handler'));
  const proof='absence-then-pending';
  for(const [stored,settlement,reason] of [
    ['absent','not_submitted','commercial_refusal'],
    ['in_flight','pending','commercial_refusal'],
    ['in_flight','pending','replay_in_flight'],
  ]){
    const res=fakeResponse();
    await guarded(req({'payment-signature':proof}),res);
    assert.equal(res.statusCode,402);
    const row=JSON.parse(res.state.body).refusal_receipt.refusal;
    assert.equal(row.settlement,settlement);
    assert.equal(row.reason,reason);
    assert.equal((await gates.store.get(sha256(proof))).settlement,stored);
  }
});

test('repeat explicit absence/unknown cannot erase pending or settled proof evidence', async () => {
  const observations=['pending','not_submitted','unknown','settled','pending','not_submitted'];
  const gates=makeGates({verifyPayment:async()=>({ok:false,reason:'commercial_refusal',settlement:observations.shift()})});
  const handler=gates.guard(async()=>assert.fail());
  for(const expected of ['in_flight','in_flight','in_flight','settled','settled','settled']){
    await handler(req({'payment-signature':'same-monotonic-proof'}),fakeResponse());
    assert.equal((await gates.store.get(sha256('same-monotonic-proof'))).settlement,expected);
  }
});

test('atomic per-arrival count reaches verifier even after another increment', async () => {
  const arrivals=[];
  const gates=makeGates({verifyPayment:async(proof,_req,arrival)=>{
    assert.equal(Object.isFrozen(arrival),true);assert.equal(arrival.proofHash,sha256(proof));
    arrivals.push(arrival); return {ok:false,reason:'commercial_refusal',settlement:'unknown'};
  }});
  const handler=gates.guard(async()=>assert.fail());
  await Promise.all([handler(req({'payment-signature':'race'}),fakeResponse()),handler(req({'payment-signature':'race'}),fakeResponse())]);
  assert.deepEqual(arrivals.map(a=>[a.redemptionCount,a.firstPresentation]).sort((a,b)=>a[0]-b[0]),[[1,true],[2,false]]);
});
