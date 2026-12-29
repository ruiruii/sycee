/**
 * @sycee/middleware — resource-side (merchant) reference implementation.
 *
 * What this adds to an existing 402 handler:
 *   - counts how many times the SAME payment proof gets completed  -> redeem_count
 *   - records the settlement predicate -> settlement_status (§5.1)
 *   - records delivery status and timestamp
 *   - issues a signed VSR on every completed call
 *   - exports OTel `agent.spend.*` span attributes
 *
 * What it deliberately does NOT do:
 *   - move funds, verify the rail signature, or decide whether to accept payment
 *   - decide whether a settlement is final (the caller reports it; default in_flight)
 *   - score anyone
 *   - store the payment proof (only its hash)
 */

import { randomUUID } from 'node:crypto';
import {
  buildVSR,
  canonicalJSON,
  normalizeSettlement,
  nowISO,
  settlementConsistency,
  sha256,
  signVSR,
  toSpanAttributes,
  attemptIdentity as deriveAttemptIdentity,
  ATTEMPT_IDENTITY_SPEC,
  IDENTITY_MEMBERS,
  classifyRepeat,
  exportClaim,
  refusalLedger,
  signRefusal,
  REFUSAL_REASONS as REFUSAL_REASON_SET,
} from '@sycee/core';

/* ------------------------------------------------------------------ *
 * Receipt URL
 * ------------------------------------------------------------------ */

/**
 * The receipt itself travels in the `x-gates-receipt` header. This builds the
 * advertised URL for it, and is deliberately origin-relative: no route serves
 * a receipt by id on this middleware, so any absolute host baked in here would
 * be a claim about a deployment we do not control.
 */
function receiptUrl(req, proofHash) {
  const host = req?.headers?.host;
  const proto = req?.headers?.['x-forwarded-proto'] ?? 'http';
  const id = proofHash.slice(7, 23);
  return host ? `${proto}://${host}/receipt/${id}` : `/receipt/${id}`;
}

/* ------------------------------------------------------------------ *
 * Redemption store
 * ------------------------------------------------------------------ */

/**
 * In-process store. Single-instance only.
 * For multi-instance deployments implement the same interface over Redis.
 * nextPresentation reserves monotonic, per-identity arrival ordinals; it must
 * be atomic and persistent for multi-instance stores.
 *
 * `recordSettlement` is how the store carries the one fact a repeat comparison
 * needs: how the attempt that already happened settled. A store that omits it
 * still works, and every repeat is then recorded as `could_not_compare` rather
 * than assumed to be pending.
 */
export function memoryStore() {
  /** @type {Map<string, {count: number, resources: Set<string>, firstSeen: string, settlement: string|null}>} */
  const map = new Map();
  const presentations = new Map();
  return {
    async nextPresentation(attemptId) {
      const next = (presentations.get(attemptId) ?? 0) + 1;
      presentations.set(attemptId, next);
      return next;
    },
    async incr(proofHash, resourceId) {
      let rec = map.get(proofHash);
      if (!rec) {
        rec = { count: 0, resources: new Set(), firstSeen: nowISO(), settlement: null };
        map.set(proofHash, rec);
      }
      rec.count += 1;
      if (resourceId) rec.resources.add(resourceId);
      return { count: rec.count, resources: [...rec.resources], firstSeen: rec.firstSeen };
    },
    async get(proofHash) {
      const rec = map.get(proofHash);
      if (!rec) return null;
      return {
        count: rec.count,
        resources: [...rec.resources],
        firstSeen: rec.firstSeen,
        settlement: rec.settlement,
      };
    },
    async recordSettlement(proofHash, settlement) {
      const rec = map.get(proofHash);
      if (rec && rec.settlement !== 'settled' && ['settled', 'in_flight', 'absent'].includes(settlement) && !(rec.settlement === 'in_flight' && settlement === 'absent')) rec.settlement = settlement;
    },
  };
}

/**
 * Redis-backed store. `client` must expose `incr`, `sadd`, `smembers`, `get`, `set`.
 *
 * `redeem_count` is a historical fact — how many times one proof was presented —
 * not a rolling window. Expiring it would let the count reset to 1 and make an
 * old proof look new, which is exactly the replay a seller is trying to catch.
 * So counts are kept **without** a TTL by default. Set `ttlDays` only when you
 * have a reason to forget a proof that old (e.g. a bounded test deployment);
 * a `ttlDays` of `null` (the default) means "keep it".
 *
 * `recordSettlement` remembers how an attempt settled, so a later presentation
 * is compared against it rather than mistaken for a first purchase. Losing that
 * memory turns a settled replay into a fresh charge, so it follows the same rule:
 * persistent unless `ttlDays` is given.
 *
 * @param {any} client
 * @param {{prefix?: string, ttlDays?: number|null}} [options]
 */
export function redisStore(client, { prefix = 'gates:proof:', ttlDays = null } = {}) {
  const ttl = ttlDays === null || ttlDays === undefined ? null : Math.round(ttlDays * 86400);
  /** Set `key` to `value`, expiring only when a positive ttl was asked for. */
  async function setMaybeExpire(key, value, exFlag = 'EX') {
    if (ttl !== null && ttl > 0) await client.set(key, value, exFlag, ttl);
    else await client.set(key, value);
  }
  return {
    // Reserve at arrival time, independently of the proof/redemption counter.
    // A Redis INCR is atomic even across processes sharing this prefix.
    async nextPresentation(attemptId) {
      const key = prefix + 'presentation:' + attemptId;
      const next = Number(await client.incr(key));
      if (next === 1 && ttl !== null && ttl > 0) await client.expire(key, ttl);
      return next;
    },
    async incr(proofHash, resourceId) {
      const key = prefix + proofHash;
      const count = await client.incr(key);
      // Only a bounded deployment expires the counter; by default it must not,
      // or the twentieth presentation of an old proof reads as the first.
      if (count === 1 && ttl !== null && ttl > 0) await client.expire(key, ttl);
      const resKey = `${key}:resources`;
      if (resourceId) {
        await client.sadd(resKey, resourceId);
        if (ttl !== null && ttl > 0) await client.expire(resKey, ttl);
      }
      const resources = await client.smembers(resKey);
      const firstSeen = (await client.get(`${key}:first`)) ?? nowISO();
      if (!(await client.get(`${key}:first`))) {
        await setMaybeExpire(`${key}:first`, firstSeen);
      }
      return { count: Number(count), resources, firstSeen };
    },
    async get(proofHash) {
      const key = prefix + proofHash;
      const raw = await client.get(key);
      if (raw === null || raw === undefined) return null;
      const resources = await client.smembers(`${key}:resources`);
      const firstSeen = (await client.get(`${key}:first`)) ?? nowISO();
      const observed = (await client.get(`${key}:settlement`)) ?? null;
      const settled = await client.get(`${key}:settled`);
      const pending = await client.get(`${key}:in-flight`);
      const settlement = settled === '1' ? 'settled' : pending === '1' && observed !== 'settled' ? 'in_flight' : observed;
      return {
        count: Number(raw),
        resources,
        firstSeen,
        settlement,
      };
    },
    async recordSettlement(proofHash, settlement) {
      const key = prefix + proofHash;
      if (!['settled', 'in_flight', 'absent'].includes(settlement)) return;
      // A separate monotonic settled marker makes a concurrent later
      // non-settled observation unable to erase a known settlement.
      const previous = await client.get(`${key}:settlement`);
      if (settlement === 'settled' || previous === 'settled') {
        await setMaybeExpire(`${key}:settled`, '1');
        await setMaybeExpire(`${key}:settlement`, 'settled');
      } else if (settlement === 'in_flight' || previous === 'in_flight') {
        // A weaker absence arriving concurrently cannot erase a pending fact.
        await setMaybeExpire(`${key}:in-flight`, '1');
        await setMaybeExpire(`${key}:settlement`, 'in_flight');
      } else {
        await setMaybeExpire(`${key}:settlement`, settlement);
      }
    },
  };
}

/* ------------------------------------------------------------------ *
 * Middleware factory
 * ------------------------------------------------------------------ */

// Backward compatibility for custom stores without an allocator. This only
// survives factory recreation with the same store object in this process;
// persistent/multi-process stores must implement atomic nextPresentation.
const localPresentationCounters = new WeakMap();
async function allocatePresentation(store, attemptId) {
  if (typeof store.nextPresentation === 'function') {
    const n = await store.nextPresentation(attemptId);
    if (!Number.isSafeInteger(n) || n < 1) throw new Error('invalid presentation ordinal from store');
    return n;
  }
  let counts = localPresentationCounters.get(store);
  if (!counts) localPresentationCounters.set(store, counts = new Map());
  const n = (counts.get(attemptId) ?? 0) + 1;
  counts.set(attemptId, n);
  return n;
}

const PAYMENT_HEADERS = ['payment-signature', 'x-payment', 'x-payment-signature', 'payment-proof'];

/**
 * Emit a wire header under both names.
 *
 * The project published under `gates-spec` through v0.1 and is now SYCEE. The
 * `x-gates-*` names were never package names — they are the names already-
 * integrated transports read — so replacing them outright would break every
 * existing client. Instead each header goes out under the current `x-sycee-*`
 * name *and* the legacy `x-gates-*` alias; new code reads `x-sycee-*`, old code
 * keeps working, and a later major version can drop the alias. See README
 * "Wire-format headers".
 *
 * @param {any} res
 * @param {string} suffix  the part after the prefix, e.g. `receipt`
 * @param {string} value
 */
function setAliasedHeader(res, suffix, value) {
  if (typeof res?.setHeader !== 'function' || res.headersSent || res.writableEnded) return;
  res.setHeader(`x-sycee-${suffix}`, value);
  res.setHeader(`x-gates-${suffix}`, value);
}

/**
 * Transport headers that may carry the settlement predicate on the wire (SPEC §5.1).
 * A transport may keep its own value; the mapping is `true -> settled`,
 * `queued -> in_flight`, absent -> `absent`.
 */
const SETTLEMENT_HEADERS = ['x-payment-settled', 'payment-settled', 'x-settlement-status'];

/**
 * Read a settlement signal from the request headers, if the transport emits one.
 * Returns `undefined` when nothing was signalled — never `absent`, because
 * "not yet observable" is not "not settled" (SPEC §5.1).
 *
 * @param {Record<string, any>} headers
 * @returns {'settled'|'in_flight'|'absent'|undefined}
 */
export function settlementFromHeaders(headers = {}) {
  for (const h of SETTLEMENT_HEADERS) {
    const raw = headers[h] ?? headers[h.toUpperCase()];
    if (raw === undefined || raw === null) continue;
    const v = Array.isArray(raw) ? raw[0] : raw;
    const value = String(v).trim().toLowerCase();
    if (value === 'true' || value === 'settled' || value === 'confirmed') return 'settled';
    if (value === 'queued' || value === 'pending' || value === 'in_flight') return 'in_flight';
    if (value === 'false' || value === 'absent' || value === 'none') return 'absent';
  }
  return undefined;
}

/**
 * What a repeat can be compared against, translated from the middleware's
 * settlement vocabulary into the refusal row's. `undefined` means the store has
 * nothing comparable — the earlier attempt is not "pending", it is unobserved,
 * and §5.1 says an absent observation is not a value.
 *
 * @param {{settlement?: string|null}|null|undefined} prior
 * @returns {'settled'|'pending'|'not_submitted'|undefined}
 */
function priorSettlementFor(prior) {
  const recorded = prior?.settlement;
  if (recorded === 'settled') return 'settled';
  if (recorded === 'in_flight') return 'pending';
  if (recorded === 'absent') return 'not_submitted';
  return undefined;
}

/**
 * A configured verifyPayment hook is a trusted payment adapter: settlement on
 * a refusal must be an explicit same-proof rail observation, not a reason
 * label or an inference from ok:false. Without such an observation use unknown.
 *
 * @param {{
 *   resourceId: string,
 *   protocol?: string,
 *   price?: {value: string, currency: string},
 *   publicKey: string,
 *   privateKey: string,
 *   agentId?: string,
 *   keyId?: string,
 *   store?: ReturnType<typeof memoryStore>,
 *   onSpan?: (attrs: Record<string, unknown>) => void,
 *   onReceipt?: (envelope: object, arrival?: Readonly<{receiptId: string, proofHash: string, redemptionCount: number, attemptIdentity: string}>) => void,
 *   nativeReceiptUrlFor?: (arrival: object) => string, // explicit same-origin lookup route; requires onReceipt
 *   attachReceipt?: boolean,
 *   verifyPayment?: (proofHeaderValue: string, req: any, arrival: Readonly<{proofHash: string, redemptionCount: number, firstPresentation: boolean}>) => Promise<
 *     {ok: true, tradeNo?: string, settlement?: 'settled'|'in_flight'|'absent'|boolean}
 *     | {ok: false, reason?: string, settlement?: 'not_submitted'|'pending'|'settled'|'unknown'}
 *   >,
 *   resourceFor?: (req: any) => string,
 *   settlementFor?: (proofHeaderValue: string, req: any) => Promise<'settled'|'in_flight'|'absent'|undefined>,
 *   keepRefusals?: boolean,
 *   payTo?: string,
 *   claimUrlFor?: (row: any) => string,
 * }} config
 */
export function createGates(config) {
  const store = config.store ?? memoryStore();
  const protocol = config.protocol ?? 'x402';
  const attachReceipt = config.attachReceipt ?? false;

  // Refusals are recorded by default. A middleware that only records accepted
  // calls is the exact state this was built to leave behind: the buyer has
  // nothing to point at, and "it paid / I refused" cannot be reconciled.
  const keepRefusals = config.keepRefusals ?? true;
  // 'count' (default) records the reuse and serves it; 'refuse' records it and
  // returns 402. Neither decides policy on the caller's behalf.
  const replayPolicy = config.replayPolicy ?? 'count';
  const ledger = keepRefusals ? refusalLedger({
    signingPublicKey: config.publicKey,
    privateKey: config.privateKey,
    payTo: config.payTo,
    protocol,
    agentId: config.agentId,
  }) : null;

  /**
   * Derive the attempt identity from the request as the client sent it (SPEC §3.1,
   * x402 §5.5). The presentation ordinal is not part of it: two presentations of
   * one request are one attempt that happened twice, and `presentation` on the row
   * is what tells the two rows apart.
   *
   * A request whose members cannot be read gets no identity, and the caller
   * records the attempt under a refusal instead of inventing one. Guessing the
   * members would produce an identity nobody else can reproduce.
   */
  /**
   * The payment requirements this server hands out, defined once.
   *
   * Five of these members are also inputs to the attempt identity. If the
   * challenge and the identity read them from different places, the buyer cannot
   * compute the identity we recorded, and there is no way for either side to
   * notice: both have a well-formed identity, and they simply never meet.
   */
  function paymentRequirements() {
    const price = config.price ?? { value: '0.010000', currency: 'USDC' };
    return {
      scheme: String(config.scheme ?? 'exact'),
      network: String(config.network ?? 'eip155:8453'),
      payTo: String(config.payTo ?? ''),
      asset: String(price.currency ?? ''),
      amount: String(price.value ?? price.amount ?? ''),
    };
  }

  /**
   * The origin as the buyer addressed it.
   *
   * A buyer computes `https://api.example.com`; this process behind a proxy sees
   * whatever the proxy forwarded. Hardcoding `https` here made local and proxied
   * deployments compute a different identity from every buyer that reached them,
   * which is a disagreement the protocol cannot report because neither side knows
   * the other's value. Forwarded headers are the way to agree; guessing is not.
   */
  function originFor(req) {
    const forwardedHost = req.headers?.['x-forwarded-host'];
    const host = forwardedHost ?? req.headers?.host;
    if (!host) return 'https://unknown.invalid';
    const forwardedProto = req.headers?.['x-forwarded-proto'];
    const proto = forwardedProto
      ? String(forwardedProto).split(',')[0].trim()
      : req.socket?.encrypted === true
        ? 'https'
        : 'http';
    return `${proto}://${String(host).split(',')[0].trim()}`;
  }

  /**
   * The nine members the identity is composed over, as this process sees them.
   *
   * One function, so the value that is hashed and the value that is published for
   * comparison cannot drift. A divergence report that is derived from the hash
   * would be a second implementation of the composition.
   */
  function identityMembersFor(req) {
    const url = new URL(req.url ?? '/', originFor(req));
    const reqs = paymentRequirements();
    return {
      method: req.method ?? 'GET',
      origin: url.origin,
      path: url.pathname,
      query: url.search.replace(/^\?/, ''),
      payTo: reqs.payTo,
      asset: reqs.asset,
      network: reqs.network,
      amount: reqs.amount,
      scheme: reqs.scheme,
    };
  }

  function identityFor(req) {
    return deriveAttemptIdentity(identityMembersFor(req));
  }

  /**
   * The members, digested, for the buyer to compare against its own.
   *
   * Two hex strings that differ say only that something differs, and the buyer is
   * the side that has to fix it. So each member is published as a digest of its
   * value: a buyer can recompute its own and see which member it got wrong, and an
   * operator reading a log learns which one to look at without being handed the
   * values.
   *
   * `query` is reported as a match flag, not a digest. It can carry a credential,
   * and a six-character query can be recovered from its digest by trying the ones
   * a caller plausibly sends. The buyer already knows what it sent, so a flag is
   * as much as it needs; anyone else needs nothing.
   */
  function memberDigests(req) {
    const members = identityMembersFor(req);
    const out = {};
    for (const name of IDENTITY_MEMBERS) {
      out[name] = name === 'query' ? null : sha256(members[name]);
    }
    return out;
  }

  /** Publish the digests so the buyer can locate a divergence without us in it. */
  function attachMembers(req, res) {
    if (typeof res?.setHeader !== 'function' || res.headersSent || res.writableEnded) return;
    res.setHeader('x-sycee-members', Buffer.from(JSON.stringify(memberDigests(req)), 'utf8').toString('base64url'));
  }

  /** Record a refusal, and hand the caller the row so it can be surfaced. */
  function recordRefusal({ req, res, proofHash, attemptId, presentation, reason, settlement, final = settlement === 'settled' || settlement === 'not_submitted', evidenceClass, payTo }) {
    if (!ledger) return null;
    const built = ledger.record({
      decision: 'refused',
      reason,
      attemptIdentity: attemptId,
      presentation,
      resourceId: config.resourceFor?.(req) ?? config.resourceId,
      proofHash,
      settlement,
      final,
      evidenceClass,
      payTo,
    });
    const row = built.row;
    setAliasedHeader(res, 'refusal', Buffer.from(canonicalJSON(row), 'utf8').toString('base64url'));
    setAliasedHeader(res, 'refusal-reason', String(row.reason));
    // The refused rows are the ones a proxy disagrees on most often, so this is
    // the caller that matters most. Publishing the members only on the success
    // path left the buyer able to diagnose the calls that already worked.
    if (res) attachMembers(req, res);
    if (ledger.conflicts().length) {
      setAliasedHeader(res, 'refusal-conflict', 'true');
    }
    return row;
  }

  function readProof(req) {
    const headers = req?.headers ?? {};
    for (const h of PAYMENT_HEADERS) {
      const v = headers[h] ?? headers[h.toUpperCase()];
      if (v) return Array.isArray(v) ? v[0] : v;
    }
    return null;
  }

  function challenge(req, res) {
    const reqs = paymentRequirements();
    const body = {
      error: 'payment_required',
      gates_spec: 'v0.1',
      resource: config.resourceId,
      accepts: [
        {
          protocol,
          scheme: reqs.scheme,
          network: reqs.network,
          payTo: reqs.payTo,
          asset: reqs.asset,
          amount: reqs.amount,
          price: config.price ?? { value: '0.010000', currency: 'USDC' },
          // The buyer composes the same attempt identity from these members and
          // the request it just made. Without them it can only copy back the
          // identity we state, which says nothing about whether we agree.
          identity_spec: ATTEMPT_IDENTITY_SPEC,
          identity_members: IDENTITY_MEMBERS,
          note: 'Include a payment proof. SYCEE only records its hash.',
        },
      ],
    };
    res.statusCode = 402;
    res.setHeader('content-type', 'application/json');
    attachMembers(req, res);
    res.end(JSON.stringify(body));
  }

  /**
   * Wrap a paid handler. Handler signature: `(req, res) => Promise<{status?: number, body: unknown}>`
   * or a plain Node/Express handler that writes to `res` itself.
   */
  function guard(handler) {
    return async function gatesGuarded(req, res) {
      const proof = readProof(req);
      if (!proof) return challenge(req, res);

      const resourceId = config.resourceFor?.(req) ?? config.resourceId;
      const proofHash = sha256(proof);
      const proofSeenAt = nowISO();

      // One identity per arrival. Reserve an ordinal before any verifier
      // can submit payment. A failed reservation must not mutate proof state.
      const attemptId = identityFor(req);
      const presentation = ledger ? await allocatePresentation(store, attemptId) : null;

      // Count proof redemptions independently of attempt presentations.
      const { count, resources, firstSeen } = await store.incr(proofHash, resourceId);
      // This arrival's proof counter is useful on refusals as well as successes.
      // Do not re-read a later counter at response/persistence time.
      setAliasedHeader(res, 'redeem-count', String(count));
      const nativeFinish = typeof res.writableFinished === 'boolean' && typeof res.once === 'function';
      // The URL is an opaque capability for this arrival, not a proof hash
      // or an assertion that delivery already happened. The application must
      // explicitly provide the corresponding lookup route and receipt sink.
      const nativeReceipt = nativeFinish && config.nativeReceiptUrlFor && config.onReceipt
        ? Object.freeze({ receiptId: randomUUID(), proofHash, redemptionCount: count, attemptIdentity: attemptId })
        : undefined;
      let nativeReceiptPath;
      if (nativeReceipt) {
        const path = config.nativeReceiptUrlFor(nativeReceipt);
        if (typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//') || /[\x00-\x20\\#]/.test(path)) {
          throw new TypeError('nativeReceiptUrlFor must return a same-origin absolute-path URL');
        }
        nativeReceiptPath = path;
      }


      // The payment verifier, dedicated hook, then wire observation determine
      // settlement. In the absence of a signal it remains in_flight.
      let settlementStatus = 'in_flight';

      if (config.verifyPayment) {
        let verdict;
        try {
          // This is the immutable result of the atomic increment for this
          // arrival, not a count re-read after another request can increment it.
          verdict = await config.verifyPayment(proof, req, Object.freeze({
            proofHash, redemptionCount: count, firstPresentation: count === 1,
          }));
        } catch (err) {
          // A throwing verifier is a refusal with a cause the server cannot
          // state; it still gets recorded rather than escaping as a 500.
          verdict = { ok: false, reason: 'internal_error', detail: String(err && err.message) };
        }
        if (!verdict.ok) {
          let reason = refusalReasonFor(verdict.reason);
          // Refusal and settlement are separate facts. Only an explicit
          // non-submission observation can record 'absent' for this proof.
          // With no observation, leave the proof's previous settlement intact.
          let settlement = ['not_submitted', 'pending', 'settled'].includes(verdict.settlement)
            ? verdict.settlement : 'unknown';
          // A trusted verifier may report a positive rail observation even
          // while refusing delivery. Preserve that fact under this proof.
          // A newer explicit pending rail observation can supersede absence:
          // the proof may have been submitted since the first arrival. The
          // atomic store prevents pending from replacing a settled observation.
          if (settlement === 'settled') {
            await store.recordSettlement?.(proofHash, 'settled');
          } else if (settlement === 'pending') {
            await store.recordSettlement?.(proofHash, 'in_flight');
          }
          // A replay claim must agree with the actual prior proof observation;
          // the hook's label alone does not establish an earlier settlement.
          if (['replay_already_settled', 'replay_in_flight', 'could_not_compare', 'duplicate_payment'].includes(reason)) {
            const prior = count > 1 ? priorSettlementFor(await store.get(proofHash)) : undefined;
            if (prior === 'settled') {
              reason = 'replay_already_settled';
              settlement = 'settled';
            } else if (prior === 'pending') {
              reason = 'replay_in_flight';
              settlement = 'pending';
            } else {
              reason = 'could_not_compare';
              settlement = 'unknown';
            }
          }
          // This refusal describes the current arrival, not historical proof
          // settlement. A repeat must never turn an earlier unknown/settled
          // proof into absent just because this arrival did not submit again.
          if (settlement === 'not_submitted' && count === 1) {
            await store.recordSettlement?.(proofHash, 'absent');
          }
          const row = recordRefusal({
            req,
            presentation,
            res,
            proofHash,
            attemptId,
            reason,
            settlement,
            final: settlement === 'not_submitted' || settlement === 'settled',
            payTo: config.payTo,
          });
          res.statusCode = 402;
          res.setHeader('content-type', 'application/json');
          setAliasedHeader(res, 'proof-hash', proofHash);
          res.end(JSON.stringify({
            error: 'payment_rejected',
            reason: verdict.reason,
            refusal_reason: row?.reason ?? null,
            refusal_receipt: row ? exportClaim(signRefusal(row, config.privateKey)) : null,
          }));
          return;
        }
        if (verdict.settlement !== undefined) {
          settlementStatus = normalizeSettlement(verdict.settlement);
        }
      }

      // Under `replayPolicy: 'refuse'` a repeat presentation is declined and
      // recorded before the handler runs, so the buyer holds a receivable
      // refusal instead of a silently billed second call.
      if (replayPolicy === 'refuse' && count > 1) {
        const prior = await store.get(proofHash);
        // The earlier attempt's settlement is read from what that attempt
        // recorded. This request's headers describe this request; using them
        // here filled in an absent observation with `pending`, which is the one
        // thing §5.1 forbids.
        const priorSettlement = priorSettlementFor(prior);
        const verdict = classifyRepeat({
          priorCount: count - 1,
          priorSettlement,
          priorStatusKnown: priorSettlement !== undefined,
        });
        if (verdict.decision === 'refused') {
          const row = recordRefusal({
            req,
            presentation,
            res,
            proofHash,
            attemptId,
            reason: verdict.reason,
            settlement: verdict.settlement,
            payTo: config.payTo,
          });
          res.statusCode = 402;
          res.setHeader('content-type', 'application/json');
          setAliasedHeader(res, 'proof-hash', proofHash);
          res.end(JSON.stringify({
            error: 'payment_rejected',
            reason: verdict.reason,
            refusal_reason: row?.reason ?? null,
            refusal_receipt: row ? exportClaim(signRefusal(row, config.privateKey)) : null,
          }));
          return;
        }
      }

      if (settlementStatus === 'in_flight' && config.settlementFor) {
        const reported = await config.settlementFor(proof, req);
        if (reported !== undefined) settlementStatus = normalizeSettlement(reported);
      }
      if (settlementStatus === 'in_flight') {
        const onWire = settlementFromHeaders(req.headers ?? {});
        if (onWire) settlementStatus = onWire;
      }

      // What this attempt saw about settlement, kept where the next presentation
      // of the same proof can read it. Without this the comparison has no input,
      // and the only way to produce a verdict would be to invent one.
      await store.recordSettlement?.(proofHash, settlementStatus);

      const completeSeenAt = nowISO();

      // The VSR's request_fingerprint is the same snapshot as the refusal row's
      // attempt_identity — SPEC §3.1 says the probe-step identifier and the
      // settlement-critical identity are one and the same. Computing a second,
      // narrower digest here would give the two records two keys that a verifier
      // cannot line up, which is the one thing the pair exists to let happen.

      // Real Node/Express responses finish asynchronously. end() only queues
      // bytes: wait for finish before signing local delivery evidence. A close
      // or error before finish is partial/failed. Synchronous response adapters
      // may still attach a receipt when their end() commits the response.
      // Neither kind of evidence proves remote receipt or buyer consumption.
      setAliasedHeader(res, 'proof-hash', proofHash);
      if (nativeFinish) {
        // These facts are already known before the handler writes headers.
        // Keep diagnosis and settlement compatibility without asserting that
        // delivery finished or that the delivery/settlement pair is coherent.
        attachMembers(req, res);
        setAliasedHeader(res, 'settlement-status', settlementStatus);
      }
      if (nativeReceiptPath) {
        setAliasedHeader(res, 'receipt-url', nativeReceiptPath);
        setAliasedHeader(res, 'receipt-state', 'pending');
      }
      const originalEnd = res.end;
      let envelope = null;
      let observedStatus = null;
      let ending = false;
      let resolveCompletion, rejectCompletion;
      const completion = nativeFinish ? new Promise((resolve, reject) => {
        resolveCompletion = resolve;
        rejectCompletion = reject;
      }) : null;
      // A late stream can finish after guard returns null. Prevent an unhandled
      // rejection if an evidence callback throws after the caller has returned.
      completion?.catch(() => {});
      const statusFor = (status) =>
        Number(status) >= 200 && Number(status) < 300 ? 'delivered' : 'failed';

      function prepare(deliveryStatus) {
        const deliveredAt = nowISO();
        const consistency = settlementConsistency({ deliveryStatus, settlementStatus });
        const vsr = buildVSR({
          protocol, resourceId, proofHash, redeemCount: count, redeemResources: resources,
          settlementStatus, deliveryStatus, deliveredAt,
          // Seller cannot attest buyer consumption.
          consumed: 'unknown',
          requestFingerprint: attemptId, proofSeenAt: firstSeen ?? proofSeenAt, completeSeenAt,
          amount: config.price, publicKey: config.publicKey, agentId: config.agentId,
          keyId: config.keyId, role: 'merchant', completeness: 'unilateral_merchant',
        });
        return { envelope: signVSR(vsr, config.privateKey), vsr, consistency };
      }

      function commit(candidate) {
        if (envelope) return envelope;
        if (ledger) {
          ledger.record({
            decision: 'accepted', attemptIdentity: attemptId, presentation,
            resourceId, proofHash,
            settlement: settlementStatus === 'settled' ? 'settled' :
              settlementStatus === 'absent' ? 'unknown' : 'pending',
            final: settlementStatus === 'settled',
            payTo: config.payTo,
          });
        }
        envelope = candidate.envelope;
        // For asynchronously completed streams the guard already returned null.
        // The callback makes the signed evidence retrievable even without wire headers.
        config.onReceipt?.(envelope, nativeReceipt);
        config.onSpan?.(toSpanAttributes(candidate.vsr));
        return envelope;
      }

      function publishHeaders(candidate) {
        if (!res.headersSent && !res.writableEnded && !res.destroyed) {
          const encoded = Buffer.from(canonicalJSON(candidate.envelope), 'utf8').toString('base64url');
          setAliasedHeader(res, 'receipt', encoded);
          attachMembers(req, res);
          setAliasedHeader(res, 'receipt-url', receiptUrl(req, proofHash));
          setAliasedHeader(res, 'settlement-status', settlementStatus);
          if (candidate.consistency !== 'ok') setAliasedHeader(res, 'settlement-consistency', candidate.consistency);
        }
      }

      function finalize(deliveryStatus) {
        if (envelope) return envelope;
        const candidate = prepare(deliveryStatus);
        if (!nativeFinish) publishHeaders(candidate);
        return commit(candidate);
      }

      function completeNative(deliveryStatus) {
        try { resolveCompletion(finalize(deliveryStatus)); }
        catch (err) { rejectCompletion(err); }
      }

      function sendEnd(context, args, candidate) {
        // Do not commit success before the actual end() accepts the chunk.
        // If it throws before headers are written, remove provisional success
        // headers before an outer framework emits its error response.
        ending = true;
        try {
          if (nativeFinish) return originalEnd.apply(context, args);
          publishHeaders(candidate);
          const result = originalEnd.apply(context, args);
          commit(candidate);
          return result;
        } catch (err) {
          if (!res.headersSent && typeof res.removeHeader === 'function') {
            for (const prefix of ['x-sycee-', 'x-gates-']) {
              for (const suffix of ['receipt', 'receipt-url', 'settlement-status', 'settlement-consistency']) {
                res.removeHeader(prefix + suffix);
              }
            }
            res.removeHeader('x-sycee-members');
          }
          if (!envelope) {
            if (nativeFinish) completeNative(res.headersSent ? 'partial' : 'failed');
            else finalize(res.headersSent ? 'partial' : 'failed');
          }
          throw err;
        } finally {
          ending = false;
        }
      }

      // statusCode is mutable even after writeHead(); capture the committed
      // status when possible so a later property assignment cannot alter it.
      if (typeof res.writeHead === 'function') {
        const originalWriteHead = res.writeHead;
        res.writeHead = function (...args) {
          const out = originalWriteHead.apply(this, args);
          if (observedStatus === null) observedStatus = Number(args[0]);
          return out;
        };
      }
      res.end = function (...args) {
        // Capture status before end sends headers. If already committed,
        // statusCode has been set by writeHead/implicit headers; do not
        // attempt any new headers.
        if (!envelope && !res.writableEnded && !res.destroyed) {
          observedStatus = observedStatus ?? res.statusCode ?? 200;
          return sendEnd(this, args, nativeFinish ? null : prepare(statusFor(observedStatus)));
        }
        return originalEnd.apply(this, args);
      };

      if (nativeFinish) {
        res.once('finish', () => completeNative(statusFor(observedStatus ?? res.statusCode ?? 200)));
        res.once('close', () => completeNative(res.writableFinished
          ? statusFor(observedStatus ?? res.statusCode ?? 200)
          : res.headersSent ? 'partial' : 'failed'));
        res.once('error', () => completeNative(res.writableFinished
          ? statusFor(observedStatus ?? res.statusCode ?? 200)
          : res.headersSent ? 'partial' : 'failed'));
        // If the transport closed while payment verification was in flight,
        // the close event is already past. No output should be signed delivered.
        if (res.destroyed && !res.writableFinished) {
          completeNative(res.headersSent ? 'partial' : 'failed');
          return completion;
        }
      } else if (typeof res.once === 'function') {
        res.once('close', () => {
          if (!envelope && !ending) finalize(res.headersSent ? 'partial' : 'failed');
        });
      }

      try {
        const result = await handler(req, res);
        if (envelope) return envelope;
        if (res.writableEnded) return nativeFinish ? completion : finalize(statusFor(observedStatus ?? res.statusCode ?? 200));
        if (result && typeof result === 'object' && 'body' in result && !res.headersSent && !res.destroyed) {
          res.statusCode = result.status ?? 200;
          res.setHeader('content-type', 'application/json');
          const candidate = nativeFinish ? null : prepare(statusFor(res.statusCode));
          const payload = attachReceipt && !nativeFinish
            ? { ...(typeof result.body === 'object' ? result.body : { data: result.body }), _gates: candidate.envelope }
            : result.body;
          const serialized = typeof payload === 'string' ? payload : JSON.stringify(payload);
          sendEnd(res, [serialized], candidate);
          return nativeFinish ? completion : envelope;
        }
        // The handler may still be streaming asynchronously. Do not invent an
        // already-completed response. end()/close above can record it later.
        return null;
      } catch (err) {
        // Preserve framework error propagation. A handler failure is not a
        // completed delivery and may still be handled by the outer framework.
        if (!envelope) {
          if (nativeFinish) completeNative(res.headersSent ? 'partial' : 'failed');
          else finalize(res.headersSent ? 'partial' : 'failed');
        }
        throw err;
      }

    };
  }

  return {
    guard,
    store,
    readProof,
    /** Every decision this server made, accepted and refused, in order. */
    refusals: () => (ledger ? ledger.refusals() : []),
    ledger: () => (ledger ? ledger.rows() : []),
    tally: () => (ledger ? ledger.tally() : { total: 0, accepted: 0, refused: 0 }),
    unverifiable: () => (ledger ? ledger.unverifiable() : []),
    conflicts: () => (ledger ? ledger.conflicts() : []),
    /** Export one refusal as a claim the buyer can hold and show to a third party. */
    exportClaim: (index = 0) => {
      const refused = ledger ? ledger.refusals() : [];
      if (!refused[index]) return null;
      return exportClaim(signRefusal(refused[index], config.privateKey));
    },
    /** Signed, portable claims for every refusal this server recorded. */
    claims: () => (ledger ? ledger.refusals().map((r) => exportClaim(signRefusal(r, config.privateKey))) : []),
  };
}

/**
 * Wire strings a verifier hook may use, mapped onto the closed reason set.
 * Anything unmapped is still recorded — at the weakest evidence class — rather
 * than dropped, because a refusal that disappears is the failure this avoids.
 */
const REASON_ALIASES = {
  invalid_proof: 'invalid_signature',
  bad_signature: 'invalid_signature',
  expired: 'authorization_expired',
};

function refusalReasonFor(wire) {
  if (wire && Object.prototype.hasOwnProperty.call(REASON_ALIASES, wire)) {
    return REASON_ALIASES[wire];
  }
  // unknown wire strings do not silently become a *stronger* claim
  return Object.prototype.hasOwnProperty.call(REFUSAL_REASON_SET, wire) ? wire : 'internal_error';
}

export { buildVSR, signVSR, toSpanAttributes } from '@sycee/core';
