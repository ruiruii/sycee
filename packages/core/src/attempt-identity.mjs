/**
 * Attempt identity: the mapping, in one place, for every producer.
 *
 * SPEC §4 puts the identity at ingress — the side that sees the request freezes
 * it, and settle and refusal both resolve to the same value. That only holds if
 * the mapping is not re-implemented per producer:
 *
 *   - two implementations that order the members differently produce two
 *     identities for one attempt, and nothing in either record shows it;
 *   - an implementation that normalises one member and not another does the
 *     same, quietly;
 *   - a verifier in another language cannot check the claim at all unless the
 *     spec of the mapping is written down somewhere both sides can read.
 *
 * So the mapping lives here, next to the vocabulary, and both `refusal.mjs` and
 * `index.mjs` import it. `ATTEMPT_IDENTITY_VECTORS` below is the written-down
 * half: fixed inputs with their expected identities. A second implementation in
 * any language reproduces those values or it is a different mapping. They are
 * published at `specs/fixtures/attempt-identity.json`, and the Python verifier
 * reads that file rather than this one — the file is the contract, and
 * `packages/core/test/vectors.test.mjs` fails if the two drift.
 */

/** The mapping's version. It is part of every hash, so changing the mapping is visible. */
export const ATTEMPT_IDENTITY_SPEC = 'sycee/attempt/v1';

/**
 * The member list, in hashing order. Order is part of the mapping: reordering
 * it changes every identity in the system.
 */
export const IDENTITY_MEMBERS = Object.freeze([
  'method', 'origin', 'path', 'query', 'payTo', 'asset', 'network', 'amount', 'scheme',
]);

/** `|` is the join separator, so it may not appear inside a member. */
export const IDENTITY_SEPARATOR = '|';

const IDENTITY_PATTERN = /^sha256:[0-9a-f]{64}$/;

/**
 * Validate the request fields, then join them. Throws on a member that is
 * missing, empty (except `query`, which may legitimately be absent), or that
 * carries the separator.
 *
 * @param {Record<string, string>} input
 * @returns {string} the pre-image, before hashing
 */
export function attemptIdentityPreimage(input) {
  if (input === null || typeof input !== 'object') {
    throw new TypeError('attemptIdentity: an object of request fields is required');
  }
  const parts = [];
  for (const member of IDENTITY_MEMBERS) {
    const value = member === 'query' ? (input[member] ?? '') : input[member];
    if (typeof value !== 'string') {
      throw new TypeError(
        `attemptIdentity: ${member}_required — expected a string, got ${JSON.stringify(value)}`,
      );
    }
    if (value === '' && member !== 'query') {
      throw new TypeError(`attemptIdentity: ${member}_required — must not be empty`);
    }
    if (value.includes(IDENTITY_SEPARATOR)) {
      // Two different requests must not be able to compose to one string.
      throw new TypeError(`attemptIdentity: ${member}_contains_separator — '${IDENTITY_SEPARATOR}' is reserved`);
    }
    parts.push(value);
  }
  return [ATTEMPT_IDENTITY_SPEC, ...parts].join(IDENTITY_SEPARATOR);
}

/**
 * The identity of a request: hash of the version tag and the members, in order.
 *
 * @param {Record<string, string>} input
 * @param {(preimage: string) => string} hash injected so this module needs no crypto
 */
export function attemptIdentity(input, hash) {
  if (typeof hash !== 'function') {
    throw new TypeError('attemptIdentity: a hash function is required');
  }
  return hash(attemptIdentityPreimage(input));
}

export function isAttemptIdentity(value) {
  return typeof value === 'string' && IDENTITY_PATTERN.test(value);
}

/**
 * Given the request and the identity a record claims, say whether the claim is
 * one that request could have produced.
 *
 * A request whose fields are unusable is `not_measured`, never a pass: the
 * caller could not re-derive the identity, which is a different fact from
 * "the identity matches".
 *
 * @param {{ claimed?: unknown, request?: Record<string, string> | null, hash?: (s: string) => string }} input
 *        `hash` is injected so this module stays dependency-free; producers pass
 *        the same SHA-256 they sign with.
 */
export function checkAttemptIdentity({ claimed, request, hash } = {}) {
  if (request === null || request === undefined) {
    return {
      ok: true,
      code: 'not_measured',
      detail: 'no request fields were supplied, so the identity could not be re-derived',
    };
  }
  if (!isAttemptIdentity(claimed)) {
    return {
      ok: false,
      code: 'malformed',
      detail: `attempt_identity must be sha256:<64 hex>, got ${JSON.stringify(claimed)}`,
    };
  }
  let preimage;
  try {
    preimage = attemptIdentityPreimage(request);
  } catch (err) {
    return { ok: true, code: 'not_measured', detail: String(/** @type {Error} */ (err).message) };
  }
  if (typeof hash !== 'function') {
    throw new TypeError('checkAttemptIdentity: a hash function is required to re-derive an identity');
  }
  const derived = hash(preimage);
  if (derived !== claimed) {
    return {
      ok: false,
      code: 'mismatch',
      detail: `record claims ${claimed}, the request resolves to ${derived} — an identity that was not frozen at ingress`,
    };
  }
  return { ok: true, code: 'matches', detail: 'identity re-derived from the request and matches' };
}

/**
 * Fixed inputs with their identities. Any second implementation reproduces
 * these or it is a different mapping — which is the only way to find out without
 * reading the other implementation's source.
 *
 * `preimage` is included as well as the hash: a second implementation that gets
 * the join order or the separator wrong fails on `preimage` with a readable
 * diff, instead of failing on a 64-character digest with nothing to compare.
 */
export const ATTEMPT_IDENTITY_VECTORS = Object.freeze([
  {
    label: 'the base case',
    request: {
      method: 'POST', origin: 'https://api.example.com', path: '/search', query: 'q=x402',
      payTo: '0x1234567890abcdef1234567890abcdef12345678', asset: 'USDC', network: 'base',
      amount: '0.010000', scheme: 'exact',
    },
    expect: 'sha256:0c4be0317a7d18b45ef6f1a3bcb3dcc8315d3bf964af614ca1576a891a15a8c0',
    preimage: 'sycee/attempt/v1|POST|https://api.example.com|/search|q=x402|0x1234567890abcdef1234567890abcdef12345678|USDC|base|0.010000|exact',
  },
  {
    label: 'no query string — an absent member is the empty string, not a skipped position',
    request: {
      method: 'GET', origin: 'https://api.example.com', path: '/search',
      payTo: '0x1234567890abcdef1234567890abcdef12345678', asset: 'USDC', network: 'base',
      amount: '0.010000', scheme: 'exact',
    },
    expect: 'sha256:85c972a1f272ff4e19d77ccfa66403dd8feb85340b7ee26a9641b7e89bf7aa20',
    preimage: 'sycee/attempt/v1|GET|https://api.example.com|/search||0x1234567890abcdef1234567890abcdef12345678|USDC|base|0.010000|exact',
  },
  {
    label: 'one member differs, and only one: the amount',
    request: {
      method: 'POST', origin: 'https://api.example.com', path: '/search', query: 'q=x402',
      payTo: '0x1234567890abcdef1234567890abcdef12345678', asset: 'USDC', network: 'base',
      amount: '0.020000', scheme: 'exact',
    },
    expect: 'sha256:c4bcecb277ab12436a60b10bcc7ef02c521d5dad18b07c794e254326f9836d01',
    preimage: 'sycee/attempt/v1|POST|https://api.example.com|/search|q=x402|0x1234567890abcdef1234567890abcdef12345678|USDC|base|0.020000|exact',
  },
  {
    label: 'canonical query plus stays plus (holistis/agent-receipt-verify@7dad9c8, positive control)',
    request: {
      method: 'POST', origin: 'https://api.example.com', path: '/api/paid/verify-ownership',
      query: 'q=a+b', payTo: '0x1234567890abcdef1234567890abcdef12345678', asset: 'USDC',
      network: 'base', amount: '0.010000', scheme: 'exact',
    },
    expect: 'sha256:6b4421ee85c392eb5b5fdee057530942ce7a944cde8e7d1386ef2cd14e758a62',
    preimage: 'sycee/attempt/v1|POST|https://api.example.com|/api/paid/verify-ownership|q=a+b|0x1234567890abcdef1234567890abcdef12345678|USDC|base|0.010000|exact',
  },
  {
    label: 'canonical query percent20 stays distinct (holistis/agent-receipt-verify@7dad9c8, positive control)',
    request: {
      method: 'POST', origin: 'https://api.example.com', path: '/api/paid/verify-ownership',
      query: 'q=a%20b', payTo: '0x1234567890abcdef1234567890abcdef12345678', asset: 'USDC',
      network: 'base', amount: '0.010000', scheme: 'exact',
    },
    expect: 'sha256:d8bbd430caaf05c6b976061b76d77bae9d3727f2ce67866c050b267f5c8b1f81',
    preimage: 'sycee/attempt/v1|POST|https://api.example.com|/api/paid/verify-ownership|q=a%20b|0x1234567890abcdef1234567890abcdef12345678|USDC|base|0.010000|exact',
  },
]);
