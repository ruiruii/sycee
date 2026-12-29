#!/usr/bin/env node
/**
 * Minimal client using @sycee/agent-sdk.
 *
 * Run after minimal-server.mjs is up:
 *   node examples/minimal-client.mjs
 *
 * This demo shows:
 *   1. 402 challenge
 *   2. paying with a fixed proof
 *   3. the same proof being used twice => redeem_count = 2
 *   4. the agent runtime attesting consumption
 */

import { generateKeyPair } from '@sycee/core';
import { createSpend, linkReceipts } from '@sycee/agent-sdk';

const BASE = process.env.SERVER || 'http://127.0.0.1:4000';

// Demo obtains its ephemeral merchant key from the loopback server. A real
// buyer must independently pin the expected merchant key via a trusted source.
const merchantPublicKey = await fetch(`${BASE}/public-key`)
  .then(r => r.json()).then(r => r.publicKey)
  .catch(() => {
    process.stderr.write('server not running? start: node examples/minimal-server.mjs\n');
    process.exit(1);
  });

async function getFinalReceipt(response) {
  // Read the response body before asking for the final evidence. Never
  // automatically fetch an arbitrary URL advertised by an untrusted seller.
  await response.arrayBuffer();
  response.gates.attestDelivery('delivered'); // caller observed the complete body, not just HTTP 200
  const path = response.gates.merchantReceiptUrl;
  if (!path || !path.startsWith('/receipt/')) throw new Error('no supported deferred receipt path');
  const lookup = await fetch(new URL(path, BASE), {redirect:'error'});
  if (!lookup.ok) throw new Error('final receipt unavailable (not proof of non-delivery)');
  const envelope = await lookup.json();
  response.gates.attachMerchantReceipt(envelope, {merchantKey:merchantPublicKey});
  return envelope;
}

const agentKeys = generateKeyPair();
const spend = createSpend({
  agentId: 'erc8004:8453:0xDEMO_AGENT',
  publicKey: agentKeys.publicKey,
  privateKey: agentKeys.privateKey,
  pay: async (challenge) => {
    process.stdout.write(`[agent] got 402 challenge: ${challenge.accepts?.[0]?.protocol}\n`);
    return 'demo-proof-1234';
  },
});

// --- First call: challenge, pay, consume ---
const r1 = await spend.fetch(`${BASE}/paid`);
process.stdout.write(`[call 1] status=${r1.status} redeem_count=${r1.headers.get('x-sycee-redeem-count')}\n`);

const merchant1=await getFinalReceipt(r1);
const agent1=r1.gates.consumedBy('task_demo_1'); // agent attests consumption

// --- Second call with same proof: should show redeem_count = 2 ---
const r2 = await spend.fetch(`${BASE}/paid`);
process.stdout.write(`[call 2] status=${r2.status} redeem_count=${r2.headers.get('x-sycee-redeem-count')}\n`);
const merchant2=await getFinalReceipt(r2);
const agent2=r2.gates.consumedBy('task_demo_2');

// --- Final receipts ---
const receipts = spend.receipts();
process.stdout.write(`\nTotal agent-side receipts: ${receipts.length}\n`);
for (const env of receipts) {
  process.stdout.write(
    `  resource=${env.vsr.resource_id} ` +
      `consumed=${env.vsr.result.consumed} ` +
      `redeem_count=${env.vsr.payment.redeem_count} ` +
      `completeness=${env.vsr.completeness}\n`,
  );
}

for(const [merchant,agent] of [[merchant1,agent1],[merchant2,agent2]]) {
  const linked=linkReceipts(merchant,agent,{merchantKey:merchantPublicKey,agentKey:agentKeys.publicKey});
  if(!linked.complete) throw new Error('bilateral pairing failed');
  process.stdout.write(`deferred signed receipt: ${linked.completeness}\n`);
}
