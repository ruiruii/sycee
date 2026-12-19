# Two anchors, one receipt — cross controls

A fixed-byte corpus for the seam between two receipt anchors:

- **payTo anchor** (x402 Verify): what the resource advertises as its payment
  address — an external observation with four observers, quorum 3, and a
  `valid_until`.
- **attempt anchor** (SYCEE): which request a signed record belongs to —
  `attempt_identity` re-derived from the request fields, with the signer pinned
  to the seller key.

Neither anchor can see what the other sees. This corpus makes that visible:
the two single-seam failure modes are each caught by **exactly one** anchor.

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

The payTo anchor's answer words follow x402 Verify's published vocabulary where
they apply — `match`, `differs`, `unverifiable`. The attempt anchor answers in
SYCEE's (`match`, `identity_mismatch`).

### `payto-swapped` — what the attempt anchor cannot see

The request fields carry the attacker's payTo (`0xe0fd…bc01`), and the
seller-signed record is bound to that request: `attempt_identity` re-derives from
these exact fields, so the attempt anchor passes. Nothing inside the record says
anything is wrong.

The external observation says the resource advertises `0x1234…5678`. The payTo
anchor fails. The attempt anchor checks that the record belongs to *this*
request — not that *this* request is the right one. Reading it as "the payment
was correct" is the misread this vector blocks.

### `attempt-replayed` — what the payTo anchor cannot see

The record is a valid seller signature — for a different amount (`0.020000`),
so its `attempt_identity` belongs to a different attempt. The request is for
`0.010000`. The payTo anchor is satisfied (`0x1234…5678` matches the anchor);
the attempt anchor fails on `identity_mismatch`. A payTo anchor says nothing
about which request a record belongs to.

### `both-wrong` — the replay meets the swap

The honest base record replayed against the swapped request: both anchors fail.
Neither anchor's failure covers for the other.

### `anchor-expired` — a stale observation is not an observation

The record and the request agree, but the anchor is read one second past
`valid_until`. `valid_until` is a boundary, not a suggestion.

### `anchor-quorum-lost` — no consensus is not a pass

Four observers split 2–2. No payTo reaches quorum 3, so the anchor has no value
to compare against, and that is a fail — not a weaker pass.

## How the checker computes each anchor

**payTo anchor**, in order:

1. `as_of <= valid_until` — else `stale`
2. `anchor.resource` (origin, path, network, asset) matches the request — else `resource_mismatch`
3. some payTo has at least `quorum` (3) observers — else `unverifiable`
4. that consensus payTo equals the request's `payTo` — else `differs`
5. otherwise `pass` / `match`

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
- **Fail-closed on the anchor's own preconditions.** An unreached quorum, an
  expired window, or an anchor for a different resource all fail before any
  payTo comparison happens.
- **Bytes are locked.** `manifest.json` hash-locks every case, anchor, key and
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
- all timestamps are fixed: `2026-12-01T00:00:00Z` (observed), `01:00:00Z`
  (`valid_until`), `00:30:00Z` (`as_of`, except `anchor-expired` at `01:00:01Z`)

`attempt_identity` values are the published spec fixture values:
`sha256:0c4be031…` is the base case of `sycee/attempt/v1`, and
`sha256:c4bcecb2…` is its "one member differs — the amount" case.

## What this is not

- Not a standard proposal, and not posted to any upstream issue. A joint test
  vector, offered in the same spirit as the joint note on the two anchors.
- Not a claim about x402 Verify's deployed service: the observation snapshot
  shape is modelled on its public description (four observers, quorum 3,
  `valid_until`); the values are synthetic fixtures, not readings.
- Not live data: two deterministic seeds, fixed timestamps, no network.

## Files

| File | Role |
|---|---|
| `case-honest.json` | both anchors agree |
| `case-payto-swapped.json` | **negative control** — caught by the payTo anchor only |
| `case-attempt-replayed.json` | **negative control** — caught by the attempt anchor only |
| `case-both-wrong.json` | both anchors fail |
| `case-anchor-expired.json` | anchor read past `valid_until` |
| `case-anchor-quorum-lost.json` | observers split 2–2, no quorum |
| `anchor-observed.json` | payTo observation snapshot (4 observers agree) |
| `anchor-disputed.json` | payTo observation snapshot (2–2 split) |
| `key-seller.txt` | the pinned signing key |
| `key-attacker.txt` | the key the attacker would use |
| `verify.mjs` | deterministic checker, 25 checks |
| `manifest.json` | SHA-256 lock, declared verdicts, provenance |
