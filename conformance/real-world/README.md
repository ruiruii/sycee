# Real-world conformance vectors

Synthetic vectors in [`../vectors/`](../vectors) are generated from a fixed seed and a fixed
timestamp, so they are byte-reproducible and CI can detect drift. They prove an
implementation is *self-consistent*. They cannot prove the semantics describe anything real.

This directory holds vectors built from **actual settled payments**. A real-world vector is
the only way to show that `redeem_count`, `settlement_status` and `consumed` can be
populated by a live seller without lying — which is the entire claim SYCEE makes.

Every entry MUST state its provenance, including when the payment was **not** a customer
payment.

---

## RW-001 — x402-receipts origin, Base mainnet USDC

Contributed by the `x402-receipts` origin (thread: StelarDigital/x402-receipts#6).
Credit: their origin. Provenance as stated by the contributor.
Reference their **v0.5.0** (npm `latest`), as the contributor asked.

### Verification status

> **As of 2026-12-11 this vector cannot be re-run.** `GET /v2/pubkey` on the origin
> returns **HTTP 404**, and the harness exits `2` ("origin unreachable — nothing was
> verified about the origin half"). The rows below record the last state that was
> actually observed, on 2026-10-09. They are history, not a current claim.
>
> The on-chain half still re-runs and still asserts. Only the origin half is gone.

| assertion | status |
|---|---|
| payment exists on Base mainnet | ✅ **independently verified by SYCEE** (2026-10-09, public Base RPC) — still re-runnable |
| ledger hash chain, `prevHash` links, signatures, `signedBy` | ✅ **independently re-verified by SYCEE CI** on a GitHub-hosted runner (run [`37954034031`](https://github.com/ruiruii/sycee/actions/runs/37954034031), 2026-10-09): 33/33 hash, 33/33 links, 33/33 signatures — **not re-runnable since the origin's `/v2/pubkey` began returning 404** |
| **settlement linkage (an entry binds this tx)** | ❌ **KNOWN GAP (RED half)** — 21/33 entries have `dataHash = sha256("{}")`; 0 entries bind the tx in any form tested (confirmed by the same CI run) |
| **redeem trace (`tx_already_used` written to ledger)** | ❌ **KNOWN GAP (RED half)** — per contributor, the guard enforces and then forgets; nothing is written on the payment path |

> **The green tick was wrong, and that is the more important record.** Between
> 2026-11-16 and 2026-12-07 four weekly scheduled runs ended with
> `Error: 404 /v2/pubkey` and reported **success**: the job carried
> `continue-on-error: true`, and a second workflow (`rw001.yml`) ran the same script
> on a second weekly cron with the same flag. So the only evidence that the origin
> half had died was a stack trace inside a green check, four times.
> Fixed in 0.5.3 — three exit codes (`0` pass, `1` assertion failed, `2` origin
> unreachable), no `continue-on-error`, one schedule instead of two, and
> `conformance/workflows` refuses any construct that discards an exit status. The
> run that proved it is a **red** one:
> [`48850244087`](https://github.com/ruiruii/sycee/actions/runs/48850244087),
> `RESULT exit=2`.


> **Independent re-run provenance.** SYCEE's own build sandbox cannot reach
> `api.automaton-sovereign.workers.dev` (its DNS answers placeholder addresses and every
> connection times out), so the first independent re-run was executed on a
> **GitHub-hosted runner** — infrastructure that is neither ours nor the contributor's —
> via `.github/workflows/real-world-conformance.yml`. Run
> [`37954034031`](https://github.com/ruiruii/sycee/actions/runs/37954034031)
> returned `success` and reported: 33/33 hash recomputation, 33/33 `prevHash` links,
> 33/33 signatures, index 0/20 both directions, `/v1/verify-payment` ok (block 51984731),
> **21/33** empty `dataHash`, and **0** entries binding the tx. The contributor ran the
> same assertion set from his own side and posted a matching transcript in-thread.
>
> RW-001 is therefore a **known-gap vector**: the chain reproduces independently, the
> settlement link does not yet. Do not paraphrase the RED half as verified.

### 1. The payment

| field | value |
|---|---|
| network | `eip155:8453` (Base mainnet) |
| tx | `0x3bf944626e3429c7acf1bbc135d82cd73d8e74fec2de4dd03e93a269993d62d8` |
| block | `51984731` |
| payer (authorized) | `0x20e0f41f8b2cea0b2ec015b97dfd11b3c743b8d9` |
| payee | `0x71DEAc098914A009E3720524642A6bE6F65EE528` |
| asset | USDC `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913` |
| amount | `20000` base units = `0.02` USDC |
| scheme | EIP-3009 `transferWithAuthorization` (selector `0xe3ee160e`) |
| tx submitter | `0x68efafe862d89ce66dd3d7b07d5a3747a0871164` (facilitator; not the payer) |
| verified on-chain at | `2026-09-30T11:38:11.311Z` (per contributor) |
| provenance | **contributor's own paid self-test**, not a customer payment |

#### Independent verification performed by SYCEE

Checked against a public Base mainnet RPC on 2026-10-09:

| claim | method | result |
|---|---|---|
| block `51984731` | `eth_getTransactionByHash` | ✅ |
| payer | decoded calldata word 0 | ✅ `0x20e0f41f…b8d9` |
| payee | decoded calldata word 1 | ✅ `0x71deac09…528` |
| `20000` base units | decoded calldata word 2 | ✅ `0.02` USDC |
| USDC contract | tx `to` | ✅ `0x833589fc…2913` |
| confirmations (395,055 at time of writing) | `eth_blockNumber` − block | ✅ 395,223 at check time; Δ168 blocks ≈ 5.6 min at 2 s/block = the age of the contributor's post |

The selector `0xe3ee160e` is load-bearing: it confirms the payment ran on the **EIP-3009**
path, i.e. a single-use nonce. A *completed* second redemption is therefore structurally
impossible on this payment. This is the on-chain ground for defining
`payment.redeem_count` as **attempts, not completions** (§5.4).

### 2. Origin and public endpoints

Base origin: `https://api.automaton-sovereign.workers.dev`

| purpose | endpoint |
|---|---|
| keyring (current + `history`) | `GET /v2/pubkey` |
| public ledger (33 entries at time of writing) | `GET /v2/ledger?limit=50` |
| offline verification | `GET /v2/verify?index=N` |
| live on-chain payment check | `GET /v1/verify-payment?txHash=0x…` |

All free, no key, no payment, rate-friendly for automated runners.

### 3. Index mapping — the signed timestamp nearest the payment, *not* a settlement link

> **Corrected by the contributor (2026-10-09).** The earlier claim that index 20
> *attests* this payment is wrong. `/v2/ledger` publishes only `dataHash`; the
> preimage is never stored. Entry 20's `dataHash` is `sha256("{}")` (empty object),
> and **21 of the 33 entries (indices 12–32) carry that same empty-object hash**.
> No entry in the published ledger binds the txHash in any form (raw, `0x`-stripped,
> or as a JSON field). The payment and the attestation are two unconnected facts —
> the accurate sentence is the contributor's own: *"the payment and the attestation
> are two unconnected facts."*

So index 20 is recorded here only as the **signed timestamp nearest the payment**,
useful for the chain/key negative cases below — not as proof of settlement.

| | index | timestamp (per contributor) | hash | key |
|---|---|---|---|---|
| signed timestamp nearest payment | 20 | `2026-09-30T12:21:40.058Z` | `c71f0e2f…5a30b7` | current `6db8674197d1601f` |
| retired-key negative case | 0 | `2026-09-25T14:34:35.659Z` | `78941ded…15be87` | retired `7e32754cf3911ccf` |

Contributor reports `GET /v2/verify?index=20` →
`{ verified: true, signatureValid: true, chainIntact: true, signedBy: "current" }` and
`?index=0` → the same with `signedBy: "historical"`. **Chain independently re-verified by
SYCEE CI (run [`37954034031`](https://github.com/ruiruii/sycee/actions/runs/37954034031)).**

### 3.1 Redeem-trace reference fingerprint composition (contributor, C8 — recorded as his)

The RED half of RW-001 (§"Verification status", rows 3–4) is the `redeem_count`-derivable /
settlement_status side. It is red in SYCEE's tree today only because no upstream
implementation has shipped it. The contributor supplied the **reference fingerprint composition**
that makes that half derivable — anchored here **ahead of any code**, in the order he asked for
("objections before the code"). It is recorded as his; SYCEE only pins it.

> Fingerprint over the request the **client** made, never over what the **seller** wrote. In x402
> v2 the challenge carries server-chosen fields (`accepts[].resource.url` is absolute and written
> by the seller); if any enter the fingerprint the seller can make one request hash two ways or two
> requests hash the same, and the count stops measuring attempts.

**Canonical bytes:** `sha256( v1 ‖ method ‖ origin ‖ path ‖ queryCanonical ‖ payTo ‖ asset ‖ network ‖ amount ‖ scheme )` — all decoded, none of it wire bytes. `origin` = the origin the client actually contacted (not `accepts[].resource.url`); the terms belong in it; per-attempt fields (`txHash`, `nonce`, timestamps, deadlines) are out. Normalization: lowercase host, strip default port, no trailing slash, query sorted by key, percent-encode once, reject non-canonical. **Both settle and refusal compute from the request as received**, or they diverge exactly when the seller rotates/reorders an `accepts` entry — the case you want counted together.

Source: x402-receipts#6 comment `6087037511` (C8). Full wording and the three failure modes it
avoids (seller-forged collisions, wire-vs-canonical split, settle/refusal divergence) are in the
threat-model note, **revision 3**, §4 G1.

### 4. Attestation envelope (their evidence layer)

This is **not** a SYCEE VSR. It is the contributor's own ECDSA-P256 hash-chained
attestation ledger, included because it is the layer their settled payment lands in.

Fields: `index`, `prevHash`, `timestamp` (RFC 3339 Z), `dataHash`, `hash`,
`signature` (base64 DER), `keyId`.

```
hash      = sha256(prevHash + "|" + timestamp + "|" + dataHash)
signature = ECDSA-P256-SHA256(DER) over the ASCII hex string of `hash`
```

Two sharp edges worth encoding as vectors of their own:

- The `|` separators are literal, and `timestamp` is used as the **published string**,
  not a normalized form.
- The signature is over the **hex string** of `hash` — not the raw 32-byte digest and not
  the preimage. Signing the raw digest is the obvious implementation and it fails.

The contributor recomputed `hash` for **33 of 33** published entries and matched, and
posted a full transcript (33/33 hash, 33/33 `prevHash` links, 33/33 signatures,
29 `current` + 4 `historical`). SYCEE re-ran the same assertion set on a
GitHub-hosted runner (run [`37954034031`](https://github.com/ruiruii/sycee/actions/runs/37954034031))
and matched 33/33 on every count — the chain half is now independently reproduced.

### 5. Negative vector: `invalid-verify-current-key-only`

Entry `0` is signed by a **retired** key, `keyId 7e32754cf3911ccf`, published in the
`history` array of `/v2/pubkey`. `GET /v2/verify?index=0` returns `signedBy: "historical"`.
A verifier that reads only the current key reports a **false negative** on entry 0.

This is a general failure mode, not a quirk of this ledger: **any** spec that does not pin
how historical keys are resolved will rot the first time a signer rotates a key. SYCEE
already forbids it — **§7.4** requires historical public keys to remain retrievable ≥ 90 days
past rotation, and **§7.3** requires verification against `signer.public_key` (the key that
actually signed the envelope, resolved by `key_id` — not the live one). A "current-key-only"
resolver violates both, so it is a non-conformant verifier.

**Encoded as a conformance vector.** `invalid-verify-current-key-only` is now a named,
data-driven vector. Its descriptor,
[`conformance/real-world/vectors/invalid-verify-current-key-only.json`](./vectors/invalid-verify-current-key-only.json),
declares the inputs (entry 0, the retired key, the live key), the expected outcome for each
verifier mode (`history_aware` → valid; `current_key_only` → rejects a valid entry), and the
SPEC clauses it guards. `verify-rw001.mjs` loads that descriptor and runs the vector on every
CI pass, so the failure mode is *exercised*, not just described:

- **precondition** — the retired key is published in `/v2/pubkey` `history` (a conformant
  resolver must be able to find it);
- **history-aware resolver** verifies entry 0 → valid, `signedBy: "historical"`;
- **current-key-only resolver** rejects entry 0 → this is the false negative the vector is
  named for, reported as `[DEMO]` (expected behaviour) rather than a `[FAIL]` gate.

The vector pins the rule for SYCEE's own verifier: resolve by `key_id` against the full
key set, never pin the live key.

### 6. Wire mapping (`X-Payment-Settled` → `payment.settlement_status`)

| their wire value | when | SYCEE enum |
|---|---|---|
| `true` | 200 served against a verified payment (EIP-3009 and legacy transfer-then-hash paths) | `settled` |
| `queued` | EIP-3009 path, settlement in flight; arrives with `X-Payment-Scheme: eip3009` | `in_flight` |
| absent | unpaid — the response **is** the 402 challenge | `absent` |
| `402 payment_invalid / reason: tx_already_used` | resend carrying an already-settled proof | **should** trigger `redeem_count += 1` (the origin currently forgets it — see §3 / RED half) |

**The fourth row is the point.** `tx_already_used` is the refusal a conforming seller emits
when a settled proof is presented again. It is exactly the event `redeem_count` exists to
record: the guard prevents the replay, the field is what makes it leave a signed trace.
Prevention is a tourniquet; the count is the medical record. *(quote: contributor,
x402-receipts#6 — cited as their words, used by permission.)*

**Consequence for §6.1.1.** Because `absent` only ever arrives as a 402 challenge, this
origin never emits `delivered + absent`. That contradiction is therefore not a state a
conforming seller produces — it is a **detector for falsified receipts**, reachable only by
lying. That is what it is for.

> **Cite the table above, not their OpenAPI**, until their two known defects ship:
> `X-Payment-Settled` documented as `enum: ["true"]` (omits `queued`), and
> `/v1/verify-payment` absent from `paths`.

### 7. Reproduction

```
node conformance/real-world/verify-rw001.mjs
```

Zero dependencies, Node >= 18. It re-runs every assertion above — on-chain payment fields
from a public Base RPC, the whole hash chain, both signatures, and `signedBy` for both
indices — and **reports** the RED half (empty `dataHash` count, tx-binding count) as a
known gap rather than asserting it pass. The GREEN half must stay clean; the RED half is
expected to read "empty / unbound" until the origin binds a settlement to an entry.
The CI workflow runs it weekly and on push. The first independent re-run was
[`37954034031`](https://github.com/ruiruii/sycee/actions/runs/37954034031); after the
numeric-coercion fix in the harness,
[`37954651313`](https://github.com/ruiruii/sycee/actions/runs/37954651313) reports
**ALL CHECKS PASSED** — GREEN half clean, RED half reported as 21/33 empty / 0 tx-bound.
The run that first exercised the encoded `invalid-verify-current-key-only` vector is
[`37956749616`](https://github.com/ruiruii/sycee/actions/runs/37956749616) — its
transcript shows the vector block passing (history-aware resolver verifies entry 0,
current-key-only resolver demonstrated as the false negative).
Transcripts are in the run logs.

---

## Adding a real-world vector

A submission is accepted only if it carries:

1. a payment that can be verified on a public network **without trusting the submitter**;
2. the submitter's own statement of provenance, including "not a customer payment" where
   that is the case;
3. any wire mapping the submitter's transport uses, with the mapping written down;
4. at least one assertion a third party can re-run.

SYCEE re-verifies every submission independently before it is merged, and records
which assertions have and have not been re-run. Vector generosity is not vector acceptance.
