# Examples

Seven ways in, depending on how much you want to read.

| File | What it shows | How to run |
|---|---|---|
| `bilateral-consumption.mjs` | **The core idea in one run.** The same search is bought twice: one result is used (`consumed=yes`), one is thrown away (`consumed=no`). The seller's record is identical for both. | `node examples/bilateral-consumption.mjs` |
| `buyer-reconcile.mjs` | **The two ledgers, put side by side.** A buyer and a seller that never share state compute the same identity; every attempt comes back `match` / `status_disagrees` / `only_buyer` / `only_seller`. | `node examples/buyer-reconcile.mjs` |
| `walkthrough.mjs` | A server and a buyer in one process: 402, payment, a counted replay, both sides linking. | `node examples/walkthrough.mjs` |
| `minimal-server.mjs` + `minimal-client.mjs` | The same flow over real HTTP in two terminals, so you can poke it with `curl`. | see below |
| `quickstart-express/` | A paid Express route in five minutes: the 402, the receipt, `redeem_count`, and `verifyPayment` wired to a facilitator. Own `npm install`. | [quickstart-express/README.md](./quickstart-express/README.md) |
| `demo-merchant/` | A first-party merchant that speaks standard x402 (`PAYMENT-REQUIRED`, with `X-PAYMENT` as an alias) and records `redeem_count` plus agent-signed `consumed`. Base Sepolia by default. Public evidence panel at `/evidence`. Optional NEAR anchor. No deploy in this repo. | [demo-merchant/README.md](./demo-merchant/README.md) |
| `near-anchor/` | Anchors a SYCEE receipt hash on NEAR testnet: a timestamped log, not a payment. No account is created here. | [near-anchor/README.md](./near-anchor/README.md) |

`bilateral-consumption.mjs`, `walkthrough.mjs` and the minimal pair need nothing beyond `npm install` — no network, no wallet, no accounts. The demo merchant's unit tests are the same. Its optional self-test script is the one that talks to a real testnet; see its README.

## `bilateral-consumption.mjs` — start here

```bash
node examples/bilateral-consumption.mjs
```

Two calls, two HTTP 200s, two charged payments. The seller records
`consumed=unknown` for both, because the seller cannot see downstream. The buyer's
runtime signs `yes` for the one it passed into a prompt and `no` for the one it
dropped. That is the difference a delivery receipt cannot express, and it takes
about forty lines to run.

## `walkthrough.mjs`

```bash
node examples/walkthrough.mjs
```

Six short sections, each printing what happened. It ends with both receipts
verifying offline and linking to each other.

The proof string is a placeholder; SYCEE only ever handles `sha256(proof)`, so
the example never needs a real payment credential.

## `minimal-server.mjs` and `minimal-client.mjs`

Two terminals:

```bash
node examples/minimal-server.mjs
```

```bash
node examples/minimal-client.mjs
```

The server listens on `http://localhost:4000` and exposes:

- `GET /paid` — returns `402 Payment Required` without a `payment-signature` header.
- `GET /paid` with `payment-signature: <anything>` — returns the response plus an
  `x-gates-redeem-count` header; after native HTTP finish, a signed merchant
  receipt is printed locally on the server, not returned in the response.

You can also drive it by hand:

```bash
curl -i http://localhost:4000/paid
curl -i -H 'payment-signature: demo-proof-1234' http://localhost:4000/paid   # redeem_count: 1
curl -i -H 'payment-signature: demo-proof-1234' http://localhost:4000/paid   # redeem_count: 2
```

The client intentionally pays twice with the **same** proof: `redeem_count = 1`
on the first call, `2` on the second. This is the "one proof, multiple
redemptions" gap made visible.

The merchant receipt always carries `result.consumed = "unknown"` — the seller has no
observation of the buyer's runtime, and per SPEC §5.3 a merchant-signed VSR MUST NOT
assert consumption. The buyer attests it separately (see `minimal-client.mjs`, which
calls `gates.consumedBy(task_id)` and signs an agent-side VSR); `linkReceipts()` can link the two sides once the merchant receipt is obtained
through an authorized separate channel.

## What to look for

1. The response body does **not** contain the raw payment proof.
2. The local signed receipt carries the proof hash, not the raw payment proof.
3. The agent runtime is the side that sets `consumed = yes`, not the merchant.

## A note on header names

The wire headers are `x-gates-*` and the challenge body carries `gates_spec`. Those
are transport-level names kept for compatibility with already-integrated callers; the
packages are `@sycee/*`. If you write your own client, read the header names off the
response rather than hard-coding them.

The loopback minimal server/client now demonstrate per-arrival deferred receipt lookup. The pending URL is an opaque capability, not a delivery assertion; after reading the body, the client explicitly retrieves and verifies the final signed envelope against the pinned demo key. In-memory storage is bounded and demo-only.
