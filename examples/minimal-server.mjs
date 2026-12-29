#!/usr/bin/env node
/**
 * Minimal payable server using @sycee/middleware.
 *
 * Run:
 *   node examples/minimal-server.mjs
 *
 * Then in another terminal:
 *   curl -i http://localhost:4000/paid
 *     -> 402 Payment Required
 *
 *   curl -i -H 'payment-signature: demo-proof-1234' http://localhost:4000/paid
 *     -> 200 OK + proof/count and pending receipt lookup; GET the capability URL after reading body
 */

import http from 'node:http';
import { generateKeyPair } from '@sycee/core';
import { createGates, memoryStore } from '@sycee/middleware';

const PORT = Number(process.env.PORT || 4000);
const { publicKey, privateKey } = generateKeyPair();
// Demo-only in-memory receipt capability store; production should use an
// authorized, durable, bounded store. Never put proof bytes in a lookup URL.
const finalReceipts = new Map();
const RECEIPT_TTL_MS = 5 * 60_000; // short-lived bearer capability, loopback demo only

const gates = createGates({
  resourceId: 'paid.echo.v1',
  protocol: 'x402',
  price: { value: '0.001000', currency: 'USDC' },
  payTo: '0x00000000000000000000000000000000000000bb',
  network: 'eip155:8453',
  scheme: 'exact',
  publicKey,
  privateKey,
  agentId: 'erc8004:8453:0xDEMO_MERCHANT',
  keyId: 'demo-01',
  store: memoryStore(),
  // Advertise a pending, per-arrival capability. Final receipt is stored
  // only after native finish/close/error evidence is available.
  nativeReceiptUrlFor: ({receiptId}) => `/receipt/${receiptId}`,
  onReceipt: (envelope, arrival) => {
    if (arrival) {
      if (finalReceipts.size >= 1000) finalReceipts.delete(finalReceipts.keys().next().value);
      finalReceipts.set(arrival.receiptId, {envelope, expiresAt:Date.now()+RECEIPT_TTL_MS});
    }
  },
});

const paidHandler = async () => ({
  status: 200,
  body: { message: 'Hello from a paid endpoint', ts: new Date().toISOString() },
});

const server = http.createServer(async (req, res) => {
  if (req.url === '/public-key') {
    res.writeHead(200, {'content-type':'application/json'});
    res.end(JSON.stringify({ publicKey }));
    return;
  }
  if (req.method === 'GET' && /^\/receipt\/[0-9a-f-]{36}$/.test(req.url)) {
    const id=req.url.slice('/receipt/'.length);
    const saved=finalReceipts.get(id);
    const found=saved && saved.expiresAt>Date.now() ? saved.envelope : null;
    if(saved && !found) finalReceipts.delete(id);
    res.writeHead(found ? 200 : 404, {'content-type':'application/json','cache-control':'no-store'});
    res.end(JSON.stringify(found ?? {error:'receipt_not_available'}));
    return;
  }
  if (req.url === '/paid') {
    await gates.guard(paidHandler)(req, res);
    return;
  }
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ ok: true }));
});

server.listen(PORT, '127.0.0.1', () => {
  process.stdout.write(`SYCEE minimal server listening on http://127.0.0.1:${server.address().port}\n`);
  process.stdout.write(`\nTry:\n`);
  process.stdout.write(`  curl -i http://127.0.0.1:${server.address().port}/paid\n`);
  process.stdout.write(`  curl -i -H 'payment-signature: demo-proof-1234' http://127.0.0.1:${server.address().port}/paid\n`);
  process.stdout.write(`  curl -i -H 'payment-signature: demo-proof-1234' http://127.0.0.1:${server.address().port}/paid\n`);
});
