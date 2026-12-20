#!/usr/bin/env node
/**
 * Deterministic checker — two-anchor cross controls (payTo × attempt).
 *
 * Zero dependencies — node:crypto only. From a fresh clone:
 *   node verify.mjs
 *
 * Exit 0 = every check behaved as declared. Exit 1 = one did not.
 *
 * Two anchors, two failure modes, each catching what the other cannot:
 *
 *   payTo anchor   — what the resource advertises, from x402 Verify's REAL
 *                    response shape: a single agreed round (reference) with a
 *                    verdict, not a dump of per-observer readings.
 *   attempt anchor — which request the signed record belongs to
 *                    (attempt_identity re-derived from request fields, signature
 *                     verified against the pinned seller key in key-seller.txt).
 *
 * All six records are valid seller-signed rows — the reference CLI
 * (`sycee-verify --require-pinned --signing-key key-seller.txt case-*.json`)
 * accepts all six. The controls fail only at an anchor.
 *
 * Nothing here is live; values are fixed fixtures in x402 Verify's field shape.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { createHash, createPublicKey, verify as edVerify } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const sellerKey = readFileSync(join(here, 'key-seller.txt'), 'utf8').trim();

/* ------------------------------------------------------------------ *
 * 0. Byte lock + manifest
 * ------------------------------------------------------------------ */

const manifest = JSON.parse(readFileSync(join(here, 'manifest.json'), 'utf8'));

let hashOk = 0;
const hashTotal = Object.keys(manifest.files).length;
for (const [file, expected] of Object.entries(manifest.files)) {
  const actual = 'sha256:' + createHash('sha256').update(readFileSync(join(here, file))).digest('hex');
  if (actual === expected) hashOk++;
  else process.stdout.write(`FAIL  sha256 ${file}: manifest says ${expected}, file is ${actual}\n`);
}
const hashPass = hashOk === hashTotal;
process.stdout.write(`${hashPass ? 'PASS' : 'FAIL'}  bytes  ${hashOk}/${hashTotal} files match manifest sha256\n\n`);

/* ------------------------------------------------------------------ *
 * 1. Canonical JSON — UTF-8, keys sorted by code point, no whitespace
 * ------------------------------------------------------------------ */

function canonicalize(value) {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'number' && !Number.isFinite(value)) throw new TypeError('canonical JSON: non-finite number');
    if (typeof value === 'bigint') throw new TypeError('canonical JSON: BigInt not allowed');
    if (typeof value === 'undefined') throw new TypeError('canonical JSON: undefined not allowed');
    return value;
  }
  if (Array.isArray(value)) return value.map(canonicalize);
  const out = {};
  for (const key of Object.keys(value).sort()) {
    if (value[key] === undefined) continue;
    out[key] = canonicalize(value[key]);
  }
  return out;
}

const canonicalJSON = (value) => JSON.stringify(canonicalize(value));

/* ------------------------------------------------------------------ *
 * 2. Anchor A — payTo (x402 Verify real response shape)
 *
 *    The service returns ONE agreed round, not per-observer readings:
 *      verdict                         match | differs | unverifiable
 *      target{url,method,monitored}
 *      submitted.offers[]{scheme,network,asset,pay_to,amount}
 *      reference{status,agree_count,submit_count,quorum,workers_total,
 *                slot_time,age_seconds,checked_every,is_stale,outcome,
 *                anchored,proof_path}
 *      dns{host,status,valid_until}
 *
 *    The agreed observers' signed readings are behind reference.proof_path;
 *    they are NOT in the response. So the checker reads verdict as the
 *    authoritative answer and enforces the surrounding fail-closed rules.
 * ------------------------------------------------------------------ */

const NETWORK = { base: 'eip155:8453' };          // SYCEE shorthand → CAIP-2
const ASSET = { USDC: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913' };

function payToAnchor(caseDoc, answer) {
  const q = caseDoc.request ?? {};
  const offer = answer.submitted?.offers?.[0] ?? {};

  // (a) resource = exact url + method; network is CAIP-2, asset is a token address
  const wantUrl = `${q.origin}${q.path}`;
  if (answer.target?.url !== wantUrl || answer.target?.method !== q.method) {
    return { verdict: 'fail', code: 'resource_mismatch', detail: 'url/method do not identify the same resource' };
  }
  if (offer.network !== (NETWORK[q.network] ?? q.network) || offer.asset !== (ASSET[q.asset] ?? q.asset)) {
    return { verdict: 'fail', code: 'resource_mismatch', detail: 'network/asset do not match (CAIP-2 / token address)' };
  }

  // (b) an agreed round must have reached quorum. workers_total is deliberately
  //     NOT pinned: the maintainer may add observers later (2026-12-20), so the
  //     only conditions are status FINALIZED and agree_count >= quorum.
  const ref = answer.reference ?? {};
  if (ref.status !== 'FINALIZED' || ref.agree_count < ref.quorum) {
    return { verdict: 'fail', code: 'unverifiable', detail: `reference status ${ref.status}, ${ref.agree_count}/${ref.quorum}` };
  }

  // (c) freshness is a CONSUMER policy, not a verdict change. The maintainer's
  //     rule: is_stale=true means not a pass, even though verdict stays put.
  if (ref.is_stale === true) {
    return { verdict: 'fail', code: 'stale', detail: `age ${ref.age_seconds}s, checked_every ${ref.checked_every}` };
  }

  // (d) DNS-declared wallets: mismatch turns the verdict into "differs"
  const dns = answer.dns ?? {};
  if (dns.status === 'mismatch') {
    return { verdict: 'fail', code: 'differs', detail: 'DNS declared wallet does not match' };
  }

  // (e) the service's authoritative verdict
  if (answer.verdict === 'differs') return { verdict: 'fail', code: 'differs' };
  if (answer.verdict === 'unverifiable') return { verdict: 'fail', code: 'unverifiable' };
  if (answer.verdict === 'match') return { verdict: 'pass', code: 'match' };
  return { verdict: 'fail', code: 'unverifiable', detail: `unknown verdict ${answer.verdict}` };
}

/* ------------------------------------------------------------------ *
 * 3. Anchor B — attempt (request fields + pinned signer)
 * ------------------------------------------------------------------ */

// sycee/attempt/v1 — the member list and separator are part of the mapping.
const IDENTITY_MEMBERS = ['method', 'origin', 'path', 'query', 'payTo', 'asset', 'network', 'amount', 'scheme'];
const IDENTITY_SPEC = 'sycee/attempt/v1';

function deriveIdentity(request) {
  const parts = IDENTITY_MEMBERS.map((m) => (m === 'query' ? (request[m] ?? '') : request[m]));
  const preimage = [IDENTITY_SPEC, ...parts].join('|');
  return 'sha256:' + createHash('sha256').update(preimage, 'utf8').digest('hex');
}

function publicKeyFromRef(ref) {
  const raw = String(ref).replace(/^ed25519:/, '').trim();
  return createPublicKey({ key: Buffer.from(raw, 'base64url'), format: 'der', type: 'spki' });
}

const sellerKeyObject = publicKeyFromRef(sellerKey);

function attemptAnchor(caseDoc) {
  const derived = deriveIdentity(caseDoc.request);
  const claimed = caseDoc.refusal?.attempt_identity;
  if (derived !== claimed) {
    return {
      verdict: 'fail',
      code: 'identity_mismatch',
      detail: `request resolves to ${derived}, the record claims ${claimed}`,
    };
  }

  // The signer must be the key the caller pinned, and the signature must
  // verify under that key — never under the key the record carries itself.
  const row = caseDoc.refusal;
  if (row?.signer?.public_key !== sellerKey) {
    return { verdict: 'fail', code: 'signature_failed', detail: 'record signer is not the pinned seller key' };
  }
  let sigOk = false;
  try {
    sigOk = edVerify(
      null,
      Buffer.from(canonicalJSON(row), 'utf8'),
      sellerKeyObject,
      Buffer.from(String(caseDoc.signature ?? ''), 'base64url'),
    );
  } catch {
    sigOk = false;
  }
  if (!sigOk) {
    return { verdict: 'fail', code: 'signature_failed', detail: 'Ed25519 verification failed against the pinned seller key' };
  }
  return { verdict: 'pass', code: 'match' };
}

/* ------------------------------------------------------------------ *
 * 4. Run the cases
 * ------------------------------------------------------------------ */

const checks = [];
const add = (name, ok) => checks.push({ name, ok });

add(`bytes: ${hashOk}/${hashTotal} files match manifest sha256`, hashPass);

const declared = Array.isArray(manifest.cases) ? manifest.cases.map((c) => c.file) : [];
const onDisk = readdirSync(here).filter((n) => /^case-.*\.json$/.test(n)).sort();
const caseFiles = [...declared, ...onDisk.filter((n) => !declared.includes(n))];

for (const file of caseFiles) {
  const doc = JSON.parse(readFileSync(join(here, file), 'utf8'));
  const answer = JSON.parse(readFileSync(join(here, doc.anchor), 'utf8'));

  const payTo = payToAnchor(doc, answer);
  const attempt = attemptAnchor(doc);

  const exp = doc.expect ?? {};
  const row = [];
  row.push(['payTo anchor  ', exp.payToAnchor, payTo]);
  row.push(['attempt anchor', exp.attemptAnchor, attempt]);

  process.stdout.write(`${doc.id}\n`);
  for (const [label, want, got] of row) {
    const verdictOk = want?.verdict === got.verdict;
    const codeOk = want?.code === got.code;
    add(`${doc.id} / ${label.trim()} verdict`, verdictOk);
    add(`${doc.id} / ${label.trim()} code`, codeOk);
    const status = verdictOk && codeOk ? 'PASS' : 'FAIL';
    process.stdout.write(`  ${status}  ${label}  ${got.verdict} (${got.code})${got.detail ? '  — ' + got.detail : ''}\n`);
  }
  process.stdout.write(`  ↳  caught by: ${exp.caughtBy ?? '?'}\n`);
}

let bad = 0;
for (const c of checks) if (!c.ok) bad++;

if (!hashPass || bad > 0) {
  for (const c of checks) {
    if (!c.ok) process.stdout.write(`FAIL  ${c.name}\n`);
  }
}

process.stdout.write(`\n${checks.length - bad}/${checks.length} checks behaved as declared\n`);
process.exit(bad === 0 ? 0 : 1);
