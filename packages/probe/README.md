# @sycee/probe

**Evidence-layer probe for x402 (and protocol-agnostic) payment ledgers.**

`gates-probe` runs a battery of *coverage predicates* against any public ledger and
emits a structured, optionally **signed**, report. It answers one question per
predicate: *does the evidence this ledger publishes cover this property?* — it never
scores the implementer. That is the whole point: the tool measures, it does not grade.

It is the standalone CLI form of the RW-001 verification logic: instead of one
hard-coded target (automaton-sovereign + one Base tx), it takes any origin and a
fingerprint and runs the same predicate set.

## Install

```bash
npm i @sycee/probe
npx gates-probe            # prints usage
```

Or from the clone, if you want the tests and the conformance vectors with it:

```bash
git clone https://github.com/ruiruii/sycee.git
cd sycee && npm install
node packages/probe/bin/gates-probe.mjs
```

`@sycee/probe@0.3.3` is on npm but not installable — it declares a runtime
dependency on `@sycee/adapter-automaton@^0.3.0`, which had never been published,
so `npm i` fails with a 404. 0.3.4 is the first installable release; the
dependency is a real import (`contentBindingRatio`, `deriveRedeemCount`), not a
stray declaration.

With no command, that prints usage and exits 0. A real run is `probe`, `verify`, or `batch`, as below.

## Quick start

Commands below are run from the repository root.

```bash
# Live probe of a public ledger
node packages/probe/bin/gates-probe.mjs probe https://api.automaton-sovereign.workers.dev

# Machine-readable output
node packages/probe/bin/gates-probe.mjs probe https://example.org --json --out report.json

# Exercise the settlement-binding half (needs the request fingerprint)
node packages/probe/bin/gates-probe.mjs probe https://example.org --fingerprint sha256:<64hex> --attempts '[{"txHash":"0x…","resourceId":"search.v1","settled":true}]'

# Offline: analyze a captured ledger file
node packages/probe/bin/gates-probe.mjs probe --from-file ./ledger.json

# Sign the report (your observer key) and verify it later
node packages/probe/bin/gates-probe.mjs probe https://example.org --sign --key ./observer.json --out report.signed.json
node packages/probe/bin/gates-probe.mjs verify ./report.signed.json

# Batch: probe every URL in a newline-separated file
node packages/probe/bin/gates-probe.mjs batch --list ./endpoints.txt --json
```

## Predicates

Each predicate returns a `status` and a `level`:

| status    | meaning                                                            |
|-----------|--------------------------------------------------------------------|
| `pass`    | the predicate holds                                                |
| `gap`     | a known, expected-to-be-missing gap (the point of a known-gap vector) |
| `fail`    | should hold but does not — a real defect                           |
| `pending` | needs information this run did not have (e.g. no fingerprint)       |
| `info`    | informational, no pass/fail semantics                             |

`level` is the evidence-layer maturity the predicate speaks to — **not a grade**:
`L0` = payment only, `L1` = a consumption predicate is present, `L2` = bilaterally verifiable.

| id                                | level | what it checks                                                              |
|-----------------------------------|-------|-----------------------------------------------------------------------------|
| `ledger.hashIntegrity`            | L0    | every entry's hash recomputes from `(prevHash, timestamp, dataHash)`         |
| `ledger.chainContinuity`          | L0    | `prevHash` links each entry to its predecessor; indices contiguous           |
| `keyring.historyAware`            | L0    | verifier resolves keys by `id` against current + history (not current-only) |
| `evidence.contentBinding`         | L0/L1 | entries carry a real payload, not `sha256("{}")`                            |
| `evidence.settlementLinkage`      | L1/L2 | an entry binds this payment via a gates subject (needs fingerprint)          |
| `evidence.redeemCountDerivable`   | L0/L1 | counts are *derived* from the ledger, not *asserted*                         |
| `evidence.settlementTrivalued`    | L1    | a three-value settlement predicate (`settled`/`in_flight`/`absent`) is exposed |

`evidence.contentBinding` is the measurement behind *"64% of attestations sign an
empty object"*: an entry whose `dataHash` is `sha256("{}")` proves "we signed
something", not "we signed something about this payment".

## Signing & verification

`--sign` produces a signed envelope `{ report, signature, signer }`. With `--key`,
the key in the JSON file (`{ "privateKey": "ed25519-priv:<base64url>" }`) is used.
Without `--key`, a throwaway key is generated and printed — useful for a demo, but
the signature is not reproducible across runs.

`verify` checks the Ed25519 signature over the canonical report and reports **two
separate things**, because they answer two different questions:

| field            | question                                 | values                                          |
|------------------|------------------------------------------|-------------------------------------------------|
| `valid`          | is this record intact?                   | `true` / `false`                                |
| `signatureTrust` | what did the check actually establish?   | `verified` / `not_pinned` / `failed` / `absent` |

A **pinned** check (`--signing-key ed25519:…`) that does not match is a rejection —
`valid: false`, `signatureTrust: failed` — not a weaker pass. An **unpinned** check
of an intact record is *not* a failure: `valid` stays `true`, but
`signatureTrust` is `not_pinned`, because verifying against the key carried inside
the record only proves the bytes were not altered since *that* key signed them — not
that the key belongs to the observer (§5.5.7 / §7.3).

```bash
# Verify the bytes were not altered (works with no prior knowledge of the signer)
node packages/probe/bin/gates-probe.mjs verify ./report.signed.json

# Verify who signed — a mismatch is a rejection
node packages/probe/bin/gates-probe.mjs verify ./report.signed.json --signing-key ed25519:MCowBQ…

# Scripted use: treat an unpinned result as a failure of this run
node packages/probe/bin/gates-probe.mjs verify ./report.signed.json --require-pinned
```

Exit code is `0` when `valid` and the policy (if `--require-pinned` was passed) is
satisfied, `1` otherwise. The signed report is itself a verifiable artifact — the
"we measured, here is the record" posture.

## Use as a library

```js
import { probe, signReport, verifyReport } from '@sycee/probe';

const report = await probe({ target: 'https://example.org', fingerprint, attempts });
const signed = signReport(report, privateKeyRef);

// Unpinned: proves the record is intact, says nothing about who signed it.
const loose = verifyReport(signed);
loose.valid;          // true
loose.signatureTrust; // 'not_pinned'  — see loose.warning for the full caveat

// Pinned: also proves the key that signed is the key you expected.
const pinned = verifyReport(signed, { signingPublicKey: observerPublicKey });
pinned.valid;          // true
pinned.signatureTrust; // 'verified'

// A pinned key that did not sign is a rejection, not a weaker pass.
verifyReport(await signReport(report, otherKey), { signingPublicKey: observerPublicKey });
// { valid: false, signatureTrust: 'failed', error: 'signature mismatch — report is signed by …' }
```

Every path returns the same fields — `valid` and `signatureTrust` are always
present, including on a malformed envelope (`{ valid: false, signatureTrust:
'absent' }`), so a caller reading one field never gets `undefined`. The
`conformance/shapes` gate holds all producers to that.

`probe` accepts `fromFile` for offline analysis and an injectable `fetchImpl` /
`loadFile` for testing.

## Relationship to RW-001

`conformance/real-world/verify-rw001.mjs` is the *concrete instance* of this tool:
automaton-sovereign + one Base mainnet tx, run weekly in CI. `gates-probe` is the
generalization — point it at any origin and it runs the same predicate set. When the
origin publishes a request fingerprint, the settlement-binding half flips from
`pending` to `pass` on its own, with no code change.
