import { test } from 'node:test';
import { createServer } from 'node:http';
import { createGates, memoryStore } from '@sycee/middleware';
import assert from 'node:assert/strict';
import { createSpend, linkReceipts } from '../src/index.mjs';
import { generateKeyPair, buildVSR, signVSR, sha256, attemptIdentity } from '@sycee/core';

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


const DEFERRED_MERCHANT = generateKeyPair();
const WRONG_KEY = generateKeyPair();
const DEFERRED_TERMS = {scheme:'exact',network:'eip155:8453',payTo:'0x00000000000000000000000000000000000000aa',asset:'USDC',amount:'0.001000'};
const DEFERRED_URL = 'https://example.test/paid?a=1';
const EXPECTED_ID = attemptIdentity({method:'GET',origin:'https://example.test',path:'/paid',query:'a=1',...DEFERRED_TERMS});
const deferredHeader = {'x-sycee-receipt-state':'pending','x-sycee-receipt-url':'/receipt/id','x-sycee-redeem-count':'2'};
function deferredEnvelope(overrides = {}, signer = DEFERRED_MERCHANT) {
  return signVSR(buildVSR({ protocol:'x402',resourceId:'test.resource',proofHash:sha256('proof-abc'),redeemCount:2,
    settlementStatus:'settled',deliveryStatus:'delivered',requestFingerprint:EXPECTED_ID,publicKey:signer.publicKey,role:'merchant',...overrides }),signer.privateKey);
}
async function deferredHandle(headers = deferredHeader, accepts = [DEFERRED_TERMS]) {
  const {spend,calls} = makeSpend([response({status:402,body:{accepts}}),response({headers})]);
  const res = await spend.fetch(DEFERRED_URL);
  return {handle:res.gates,spend,calls};
}

test('deferred URL is opt-in and never automatically fetched; pinned matching receipt attaches without inferring use', async () => {
  const {handle,spend,calls} = await deferredHandle();
  assert.equal(handle.merchantReceiptUrl,deferredHeader['x-sycee-receipt-url']);
  assert.equal(calls.length,2,'only original challenge and paid retry');
  assert.equal(spend.receipts()[0].vsr.result.consumed,'unknown');
  assert.equal(spend.receipts()[0].vsr.delivery.status,'partial');
  assert.equal(spend.receipts()[0].vsr._vendor.buyer_delivery_observation,'headers_only');
  const buyer = handle.attachMerchantReceipt(deferredEnvelope(),{merchantKey:DEFERRED_MERCHANT.publicKey});
  assert.equal(buyer.vsr.resource_id,'test.resource');
  assert.equal(buyer.vsr.payment.redeem_count,2);
  assert.equal(buyer.vsr.request_fingerprint,EXPECTED_ID);
  assert.equal(buyer.vsr.result.consumed,'unknown');
  assert.equal(buyer.vsr.delivery.status,'partial');
  const pair=linkReceipts(deferredEnvelope(),buyer,{merchantKey:DEFERRED_MERCHANT.publicKey,agentKey:AGENT_KEYS.publicKey});
  assert.equal(pair.complete,true);
  assert.ok(pair.warnings.some(w=>w.includes('delivery observations differ')));
  assert.ok(pair.warnings.some(w=>w.includes('headers-only')));
  const attested=handle.attestDelivery('delivered');
  assert.equal(attested.vsr.delivery.status,'delivered');
  assert.equal(attested.vsr._vendor.buyer_delivery_observation,'caller_attested');
  assert.equal(attested.vsr.result.consumed,'unknown');
  assert.throws(()=>handle.attestDelivery('unknown'),/invalid buyer delivery/);
  assert.equal(calls.length,2);
});

test('deferred attach rejects wrong key, wrong role, proof, attempt or replay count and preserves unknown', async () => {
  const {handle,spend} = await deferredHandle();
  const pinned = {merchantKey:DEFERRED_MERCHANT.publicKey};
  assert.throws(()=>handle.attachMerchantReceipt(deferredEnvelope()),/pinned/);
  assert.throws(()=>handle.attachMerchantReceipt(deferredEnvelope(),{merchantKey:WRONG_KEY.publicKey}),/signature/);
  assert.throws(()=>handle.attachMerchantReceipt(deferredEnvelope({role:'agent'}),pinned),/role mismatch/);
  assert.throws(()=>handle.attachMerchantReceipt(deferredEnvelope({proofHash:sha256('another-proof')}),pinned),/proof mismatch/);
  assert.throws(()=>handle.attachMerchantReceipt(deferredEnvelope({requestFingerprint:sha256('wrong-attempt')}),pinned),/attempt mismatch/);
  assert.throws(()=>handle.attachMerchantReceipt(deferredEnvelope({redeemCount:1}),pinned),/redemption mismatch/);
  assert.equal(handle.entry.merchantReceipt,null);
  assert.equal(spend.receipts()[0].vsr.result.consumed,'unknown');
});

test('deferred attach fails closed for missing identity/count and ignores unannounced URLs', async () => {
  const pinned = {merchantKey:DEFERRED_MERCHANT.publicKey};
  for (const input of [{...deferredHeader,'x-sycee-redeem-count':'1.5'},{...deferredHeader,'x-sycee-redeem-count':'0'},{...deferredHeader,'x-sycee-redeem-count':'9007199254740992'}]) {
    const {handle} = await deferredHandle(input);
    assert.throws(()=>handle.attachMerchantReceipt(deferredEnvelope(),pinned),/binding unavailable/);
  }
  const {handle:missingId} = await deferredHandle(deferredHeader,[]);
  assert.throws(()=>missingId.attachMerchantReceipt(deferredEnvelope(),pinned),/binding unavailable/);
  const {handle:unannounced} = await deferredHandle({...deferredHeader,'x-sycee-receipt-state':'complete'});
  assert.equal(Object.hasOwn(unannounced,'merchantReceiptUrl'),false);
  assert.throws(()=>unannounced.attachMerchantReceipt(deferredEnvelope(),pinned),/not.*announc|no deferred/);
});

test('deferred transport rejects cross-origin or ambiguous lookup paths without fetching them', async () => {
  for(const path of ['https://other.test/receipt/id','//other.test/id','/\\other.test/id','/\t/other.test/id','#fragment']){
    const {handle,calls}=await deferredHandle({...deferredHeader,'x-sycee-receipt-url':path});
    assert.equal(handle.merchantReceiptUrl,undefined);
    assert.equal(calls.length,2);
  }
});

for (const finishBeforeBuyerAbort of [false, true]) {
test(`real deferred SDK abort ${finishBeforeBuyerAbort ? 'after merchant finish' : 'before merchant finish'} never attests complete buyer delivery`, async () => {
  let completed;
  const merchantDone=new Promise(resolve=>{completed=resolve});
  const receipts=new Map();
  const gates=createGates({
    resourceId:'abort', protocol:'x402', price:{value:'0.001000',currency:'USDC'},
    network:'eip155:8453',scheme:'exact',payTo:'0x00000000000000000000000000000000000000aa',
    publicKey:DEFERRED_MERCHANT.publicKey,privateKey:DEFERRED_MERCHANT.privateKey,store:memoryStore(),
    verifyPayment:async()=>({ok:true,settlement:'settled'}),
    nativeReceiptUrlFor:({receiptId})=>`/receipt/${receiptId}`,
    onReceipt:(envelope,arrival)=>{receipts.set(arrival.receiptId,envelope);completed(envelope)},
  });
  let finished = false, closedBeforeFinish = false;
  let releaseStream;
  const streamClosed = new Promise(resolve=>{releaseStream=resolve});
  const server=createServer(async(req,res)=>{
    if(req.url.startsWith('/receipt/')){
      const envelope=receipts.get(req.url.slice('/receipt/'.length));res.statusCode=envelope?200:404;
      res.end(JSON.stringify(envelope??{}));return;
    }
    // Track the paid response only, not the initial 402 challenge or lookup.
    await gates.guard(async(_req,response)=>{
      response.once('finish',()=>{finished=true});
      response.once('close',()=>{closedBeforeFinish=!response.writableFinished;releaseStream()});
      if(finishBeforeBuyerAbort){
        response.end(Buffer.alloc(1024));
      }else{
        response.setHeader('content-length',String(2048));
        response.write(Buffer.alloc(1024));
        // Finish cannot precede the peer close because the second chunk is
        // held by the application, independent of kernel socket capacity.
        await streamClosed;
        assert.equal(response.writableFinished,false);
      }
    })(req,res);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  try {
    const base=`http://127.0.0.1:${server.address().port}`;
    const controller=new AbortController();
    const spend=createSpend({publicKey:AGENT_KEYS.publicKey,privateKey:AGENT_KEYS.privateKey,pay:async()=> 'proof-abort'});
    const response=await spend.fetch(base+'/paid',{signal:controller.signal});
    assert.equal(response.status,200);
    assert.equal(response.gates.receipt().vsr.delivery.status,'partial');
    if(finishBeforeBuyerAbort){
      // Merchant locally finished; buyer explicitly abandons the unread body.
      await merchantDone;
      assert.equal(finished,true);
      assert.equal(response.bodyUsed,false);
      await response.body.cancel();
      controller.abort();
      assert.equal(response.bodyUsed,true);
    }else{
      const reader=response.body.getReader();
      const first=await reader.read();
      assert.ok(first.value.byteLength>0 && first.value.byteLength<2048);
      assert.equal(finished,false);
      controller.abort();
      await assert.rejects(reader.closed);
      await streamClosed;
      assert.equal(closedBeforeFinish,true);
      assert.equal(finished,false);
    }
    const merchant=await merchantDone;
    assert.equal(merchant.vsr.delivery.status,finishBeforeBuyerAbort ? 'delivered' : 'partial');
    const lookup=await fetch(base+response.gates.merchantReceiptUrl);
    const attached=response.gates.attachMerchantReceipt(await lookup.json(),{merchantKey:DEFERRED_MERCHANT.publicKey});
    assert.equal(attached.vsr.delivery.status,'partial');
    assert.equal(attached.vsr.result.consumed,'unknown');
    const buyer=response.gates.attestDelivery('partial');
    assert.equal(buyer.vsr._vendor.buyer_delivery_observation,'caller_attested');
    assert.equal(buyer.vsr.result.consumed,'unknown');
    const pair=linkReceipts(merchant,buyer,{merchantKey:DEFERRED_MERCHANT.publicKey,agentKey:AGENT_KEYS.publicKey});
    assert.equal(pair.complete,true);
    assert.equal(pair.warnings.some(w=>w.includes('delivery observations differ')),finishBeforeBuyerAbort);
  } finally {await new Promise(resolve=>server.close(resolve))}
});
}
