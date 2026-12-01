# SYCEE spec — excerpt for reviewers

Excerpted from `SPEC.md` (v0.2). Only the sections relevant to `redeem_count` signing and offline verification.
Full spec: https://github.com/ruiruii/sycee/blob/main/SPEC.md

---

### 5.4 Redemption attributes — **the missing semantics**

| Attribute | Type | Definition | Requirement |
|-----------|------|------------|-------------|
| `agent.spend.payment.redeem_count` | int | Count of `complete` events observed by the seller for this `proof_hash`, including replays, retries, and refusals | **MUST** |
| `agent.spend.payment.redeem_resources` | string[] | `resource_id`s against which the same `proof_hash` was presented | SHOULD |

`redeem_count = 1` is the ordinary case. `redeem_count > 1` means the seller saw the same
proof again — it may be a retry, a replay, or an attempted second redemption. The counter is
incremented **before** the seller decides whether to accept the payment, so a refused replay
is still recorded. Conforming implementations MUST record this and MUST NOT silently
normalize it to `1`.

#### 5.5.2 Evidence class is a ceiling, not a field

A signature proves **who signed**, never that the statement is true. A seller can sign a
false reason as easily as a true one. What this section constrains is not honesty but
**overclaiming**: a reason may not present itself as more provable than it is.

Each reason maps to the highest evidence class that is honest for it. A record MAY claim
that class or lower, and MUST NOT claim higher. An unrecognised reason closes at
`issuer_asserted`, the weakest class, so a reason nobody reviewed never sounds rigorous.

| `reason` | Highest honest `evidence_class` | Why |
|----------|-------------------------------|-----|
| `invalid_signature` | `client_verifiable` | the buyer holds the payload and can re-check it |
| `wrong_amount` | `client_verifiable` | price and authorization are both in the buyer's hands |
| `wrong_recipient` | `client_verifiable` | same |
| `malformed_payload` | `client_verifiable` | same |
| `authorization_expired` | `chain_verifiable` | the window is public |
| `authorization_not_yet_valid` | `chain_verifiable` | same |
| `insufficient_funds` | `issuer_asserted` | the balance is a value at a block, and this record carries no block reference — so a third party can check a similar balance later, never *this* one. See §15.5 |
| `duplicate_payment` | `chain_verifiable` | the earlier settlement is public |
| `nonce_already_used` | `chain_verifiable` | the nonce is public |
| `transfer_leg_failed` | `issuer_asserted` | the transfer leg's only marker is a balance change, which the ledger cannot attribute to one attempt. See §15.5 |
| `facilitator_timeout` | `issuer_asserted` | only the seller saw the timeout |
| `risk_policy_rejected` | `issuer_asserted` | the policy is not disclosed |
| `commercial_refusal` | `issuer_asserted` | a business decision, with no technical cause |
| `internal_error` | `issuer_asserted` | a failure the seller cannot characterise |
| anything else | `issuer_asserted` | fail closed |

`transfer_leg_failed` applies to split-leg schemes — the authorization and the transfer are
separate calls, so they can disagree — and §15 defines it, the row it produces, and why it can
never be stronger than the issuer's word. **Section 15 is normative and lives in
[`specs/extensions/refusal-row.md`](./specs/extensions/refusal-row.md);** it is the extension
this subsection depends on, and a reader who needs the leg table will not find it here.

`independently_witnessed` exists in the enum and no reason in this version may point at it:
nothing here produces a witness.

#### 5.5.6 The signing key is never the payee

`signer.public_key` MUST NOT be the address funds are paid to. One compromise must not both
authenticate records and move money, and a record identity that follows a payout rotation
cannot serve as a stable identity.

Where an implementation does not know the payee address at the time of the check, it MUST
report `not_measured`. Not measured is not passed.

#### 5.5.7 The portable claim

A row is server-internal. To be useful to a buyer it must be exportable as a claim the buyer
can hold and show to a third party without contacting the seller:

```json
{ "type": "x402-refusal-claim", "version": 1,
  "refusal": { "...": "the signed row" },
  "signature": "<ed25519 base64url over the canonical row>",
  "claim_id": "sha256:<hex of the canonical claim body>",
  "issued_at": "<ISO 8601>" }
```

A verifier MUST check: the signature against a key it resolves itself, never a key the
claim supplies; the evidence class against the ceiling (§5.5.2); the finality constraint
(§5.5.1); and the signing key against the payee where known (§5.5.6).

Reference implementation: `packages/core/src/refusal.mjs`, `refusalLedger()` in
`packages/middleware`, and `npm run demo:refusal`.

### 6.2 Signature scope

The signature covers the canonical JSON serialization (§7) of the `vsr` object.
The `signature` field is excluded. Request bodies, response bodies, and payment proof
bodies never participate.

---

### 7.2 Signing

```
Ed25519_sign(private_key, SHA-256? no — raw canonical bytes)
signature = Ed25519 over canonical_bytes(vsr)
```

Sign over the canonical bytes directly (Ed25519 performs its own internal hashing).

### 7.3 Verification

Given the VSR JSON and the signer's public key, any party can verify offline — without
contacting the seller, the buyer, the rail, or the spec author. Verification MUST:

1. re-canonicalize the `vsr` object;
2. verify the Ed25519 signature against a key the verifier resolves itself — **not the
   `signer.public_key` carried inside the record**. A signature that checks out only
   against the embedded key establishes self-consistency, not who signed (§5.5.7). A
   verifier that pins no key MUST report the signature as `not_pinned`, not `verified`;
3. confirm `schema_version` is understood;
4. confirm `result.consumed` ∈ {`yes`, `no`, `unknown`}.

### 7.4 Key management

- Key algorithm: Ed25519.
- Rotation interval: 90 days (RECOMMENDED).
- `signer.key_id` MUST be present when rotation is in use.
- Historical public keys MUST remain retrievable for at least 90 days past rotation.
- `signer.agent_id` SHOULD resolve to a legal-entity-stable identifier (e.g. ERC-8004
  `agentId`), never to a natural person.
- **Signing key ≠ payee address (MUST).** The key that signs a record MUST NOT be the
  address funds are paid to (§5.5.6). This is checked in code, not recommended in prose:
  `signingKeyCheck()` in `packages/core/src/refusal.mjs` returns `signing_key_is_payee` and
  the record is refused. Where the payee is unknown the result is `not_measured`, which is
  reported as such rather than as a pass.

---
