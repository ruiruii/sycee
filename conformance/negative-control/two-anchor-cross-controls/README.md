# Two anchors, one receipt — cross controls

A fixed-byte corpus for the seam between two receipt anchors:

- **payTo anchor** (x402 Verify): what the resource advertises as its payment
  address — an external observation, returned in x402 Verify's **real response
  shape** (one agreed round, not per-observer readings).
- **attempt anchor** (SYCEE): which request a signed record belongs to —
  `attempt_identity` re-derived from the request fields, with the signer pinned
  to the seller key.

Neither anchor can see what the other sees. This corpus makes that visible:
the two single-seam failure modes are each caught by **exactly one** anchor.

The payTo files are in the **field shape supplied by the x402 Verify maintainer
(2026-12-20)** — `verdict / target / submitted / reference / dns`. `verify.mjs`
reads that real shape, so the corpus can be compared directly with the live
service's answers. Values are synthetic fixtures.

## Replay

```
node verify.mjs
```

Zero dependencies — `node:crypto` only. Exit 0 means every declaration held.
Values are synthetic fixtures — nothing is live and no network egress is needed.

## The six cases

| Case | payTo anchor | attempt anchor | caught by |
|---|---|---|---|
| `honest` | pass | pass | — |
| `payto-swapped` | **fail** `differs` | pass | **payTo anchor only** |
| `attempt-replayed` | pass | **fail** `identity_mismatch` | **attempt anchor only** |
| `both-wrong` | **fail** | **fail** | both |
| `anchor-expired` | **fail** `stale` | pass | payTo anchor only |
| `anchor-quorum-lost` | **fail** `unverifiable` | pass | payTo anchor only |

The payTo anchor's words are x402 Verify's own vocabulary — `match`, `differs`,
`unverifiable`. The attempt anchor answers in SYCEE's (`match`,
`identity_mismatch`).

### `payto-swapped` — what the attempt anchor cannot see

The request fields carry the attacker's payTo (`0xe0fd…bc01`), and the
seller-signed record is bound to that request: `attempt_identity` re-derives from
these exact fields, so the attempt anchor passes. Nothing inside the record says
anything is wrong.

The observation's `verdict` is `differs` — the resource never advertised that
address. The attempt anchor checks that the record belongs to *this* request —
not that *this* request is the right one. Reading it as "the payment was correct"
is the misread this vector blocks.

### `attempt-replayed` — what the payTo anchor cannot see

The record is a valid seller signature — for a different amount (`0.020000`),
so its `attempt_identity` belongs to a different attempt. The request is for
`0.010000`. The payTo anchor is satisfied (`verdict: match`); the attempt anchor
fails on `identity_mismatch`. A payTo anchor says nothing about which request a
record belongs to.

### `both-wrong` — the replay meets the swap

The honest base record replayed against the swapped request: both anchors fail.
Neither anchor's failure covers for the other.

### `anchor-expired` — a stale observation is not an observation

The record and the request agree, and the service's `verdict` is still `match`;
only `reference.is_stale` is `true` (`age_seconds` past two `checked_every`
intervals). The verdict does **not** change when stale — the *consumer* is what
must refuse to read stale as a pass. This vector locks that consumer-side rule.

### `anchor-quorum-lost` — no consensus is not a pass

`reference.status` is `CONFLICT` (`agree_count` 2 < `quorum` 3). No agreed round
exists, so the anchor has no value to compare against: `unverifiable`, a fail —
not a weaker pass.

## The payTo response shape (x402 Verify, real fields)

```json
{
  "verdict": "match | differs | unverifiable",
  "differences": [],
  "target": {"url": "https://api.example.com/search", "method": "POST", "monitored": true},
  "submitted": {"offers": [{
    "scheme": "exact", "network": "eip155:8453",
    "asset": "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
    "pay_to": "0x1234…5678", "amount": "10000"
  }]},
  "reference": {
    "status": "FINALIZED", "agree_count": 4, "submit_count": 4,
    "quorum": 3, "workers_total": 4, "slot_time": "…",
    "age_seconds": 1260, "checked_every": "hour", "is_stale": false,
    "outcome": "offer", "anchored": true,
    "proof_path": "/v1/rounds/<endpoint_id>/<round_id>?full=true"
  },
  "dns": {"host": "api.example.com", "status": "not_declared", "valid_until": null}
}
```

Notes that shaped this corpus:

- **No per-observer dump.** The agreed round is `reference.status` (`FINALIZED`
  when `agree_count >= quorum`, else `CONFLICT`/`INCOMPLETE`) with `agree_count`,
  `submit_count`, `quorum` and `workers_total` (informational only — the count
  may grow; the pass condition is agreeing-count vs. quorum, not a fixed total).
  Each observer's signed reading
  is behind `reference.proof_path`, not returned inline — so the checker reads
  `verdict` as authoritative instead of re-counting observers.
- **No `valid_until` on the observation.** Freshness is `reference.age_seconds`
  + `checked_every` + `is_stale`. Staleness is a consumer policy (`is_stale:
  true` ⇒ not a pass), not a change to `verdict`.
- **Resource = exact `url` + `method`.** `network` is CAIP-2 (`eip155:8453`),
  `asset` is a token address — not the ticker `USDC`.
- **DNS block.** When a seller declared wallets in DNS, `dns.status` is one of
  `match / mismatch / held / not_declared / stale` with its own `valid_until`;
  a `mismatch` turns the verdict into `differs`. The fixtures use
  `not_declared`.

Mapping from SYCEE's shorthand to the real service fields:

| SYCEE request | x402 Verify field |
|---|---|
| `origin + path` | `target.url` |
| `method` | `target.method` |
| `network: "base"` | `submitted.offers[].network = "eip155:8453"` |
| `asset: "USDC"` | `submitted.offers[].asset = "0x8335…2913"` |

## How the checker computes each anchor

**payTo anchor**, in order (all fail-closed):

1. `target.url/method` and `submitted.offers[0].network/asset` identify the same
   resource as the request (after the mapping above) — else `resource_mismatch`
2. `reference.status === FINALIZED` and `agree_count >= quorum` — else
   `unverifiable`. `workers_total` is deliberately **not** a condition: the
   maintainer may add observers later, so the round is defined by its agreeing
   count against quorum, not by a fixed observer count.
3. `reference.is_stale === false` — else (consumer rule) `stale`
4. `dns.status !== "mismatch"` — else `differs`
5. otherwise the service's `verdict`: `match` → pass, `differs`/`unverifiable` → fail

**attempt anchor**, in order:

1. re-derive `attempt_identity` from the request fields — spec `sycee/attempt/v1`,
   nine members joined by `|`, `sha256` — and compare with
   `refusal.attempt_identity`; differ → `identity_mismatch`
2. verify the record against the key pinned in `key-seller.txt`: the record's
   `signer.public_key` must equal that key, and the Ed25519 signature over
   canonical JSON of `refusal` must verify under it — else `signature_failed`
3. otherwise `pass` / `match`

All six records are valid seller-signed rows: the reference CLI
(`sycee-verify@0.3.10 --require-pinned --signing-key key-seller.txt case-*.json`)
accepts 6/6. The controls fail only at an anchor.

## What the checker asserts beyond the verdicts

- **Pinning is not optional here.** The seller key is read from `key-seller.txt`,
  never from the record's own `signer.public_key`: the record's key field must
  equal the pinned key and the signature is verified with the pinned key object
  only. A record that verifies only against the key it carries is `not_pinned`,
  not a pass.
- **Fail-closed on the anchor's own preconditions.** An unreached quorum, a stale
  round, a DNS mismatch or an anchor for a different resource all fail before
  any verdict is accepted.
- **Bytes are locked.** `manifest.json` hash-locks every case, answer, key and
  `verify.mjs` itself; the checker refuses to declare a pass if any byte drifted.
- **Zero dependencies.** The checker uses `node:crypto` only (SHA-256, Ed25519,
  SPKI key decode) and the public `sycee/attempt/v1` mapping, so a fresh clone
  runs `node verify.mjs` with no install.

## Provenance

Keys are derived from fixed seeds via `generateKeyPairFromSeed`, so the bytes are
reproducible rather than merely observed:

- seller seed `a`×64 → `key-seller.txt`
- attacker seed `b`×64 → `key-attacker.txt`
- attacker payTo = `0x` + first 40 hex of `sha256("x402-two-anchor|attacker-payto")`
- all timestamps are fixed; `slot_time` `2026-12-01T00:00:00Z`,
  `as_of` `00:30:00Z`; `anchor-expired` carries `age_seconds: 7500` /
  `checked_every: hour` (stale) and `anchor-quorum-lost` carries
  `status: CONFLICT`, `agree_count: 2`.

`attempt_identity` values are the published spec fixture values:
`sha256:0c4be031…` is the base case of `sycee/attempt/v1`, and
`sha256:c4bcecb2…` is its "one member differs — the amount" case.

## What this is not

- Not a standard proposal, and not posted to any upstream issue. A joint test
  vector, offered in the same spirit as the joint note on the two anchors.
- Not a claim about x402 Verify's deployed service: the field **shape** is the
  maintainer's real one; the **values** are synthetic fixtures, not readings.
- Not live data: two deterministic seeds, fixed timestamps, no network.

## Files

| File | Role |
|---|---|
| `case-honest.json` | both anchors agree |
| `case-payto-swapped.json` | **negative control** — caught by the payTo anchor only |
| `case-attempt-replayed.json` | **negative control** — caught by the attempt anchor only |
| `case-both-wrong.json` | both anchors fail |
| `case-anchor-expired.json` | `reference.is_stale: true` → not a pass |
| `case-anchor-quorum-lost.json` | `reference.status: CONFLICT`, 2 of 3 → `unverifiable` |
| `anchor-honest.json` | payTo answer — `verdict: match` |
| `anchor-payto-swapped.json` | payTo answer — `verdict: differs` |
| `anchor-attempt-replayed.json` | payTo answer — `verdict: match` |
| `anchor-both-wrong.json` | payTo answer — `verdict: differs` |
| `anchor-anchor-expired.json` | payTo answer — `match` but `is_stale: true` |
| `anchor-anchor-quorum-lost.json` | payTo answer — `unverifiable`, CONFLICT |
| `key-seller.txt` | the pinned signing key |
| `key-attacker.txt` | the key the attacker would use |
| `verify.mjs` | deterministic checker, 25 checks |
| `manifest.json` | SHA-256 lock, declared verdicts, provenance |
