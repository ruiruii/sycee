# sycee-verify (Python)

A second verifier for SYCEE v0.1 VSR envelopes, written in Python from the
normative text of `SPEC.md`. It does not import or call the JavaScript
implementation in `packages/`, and it shares no code with it.

**"Second" rather than "independent".** Both implementations were written by the
same author, so their agreeing shows that the author is consistent with himself.
It does not show that a reader who has only `SPEC.md` reaches the same answer —
for that, see the third reader credited in `conformance/refusal/README.md`.

It verifies; it never signs.

## Dependencies

Ed25519 comes from `cryptography` (preferred) or `PyNaCl`:

```bash
pip3 install cryptography     # or: pip3 install pynacl
```

No other third-party packages are required.

## Usage

```bash
PYTHONPATH=python python3 -m sycee_verify conformance/vectors/*.json
PYTHONPATH=python python3 -m sycee_verify --claim specs/fixtures/refusal-cases/valid-wrong-amount.json
python3 -m unittest discover python/tests      # or: python3 -m pytest
```

With no arguments the CLI locates `conformance/vectors` relative to this
repository. It prints one `PASS`/`FAIL` line per envelope with its level
(`L0`, `L1`, `L2` or `invalid`), a summary line, and exits `0` on success or
`1` otherwise. After `pip3 install -e python`, `python3 -m sycee_verify` works
from the repository root without `PYTHONPATH`, and the `sycee-verify` console
script is available.

### Refusal claims (§5.5)

`--claim` switches from VSR envelopes to portable refusal claims. The verifier
re-checks the signature, the evidence ceiling (including the §15.5 narrowing for
`transfer_leg_failed`), repeat-reason settlement claims, finality, recorded legs,
the signing-key/payee separation, and — when `--request` supplies the ingress
fields — the attempt identity itself.

| flag | effect |
|---|---|
| `--signing-key <key>` | pin the signer; another key fails |
| `--require-pinned` | fail instead of reporting `not_pinned` (§7.3) |
| `--pay-to <address>` | check the signing key is not the payee (§5.5.6) |
| `--request <file>` | re-derive `attempt_identity` from the request (§5.5.4) |
| `--json` | one JSON object per file |

Three outcomes are reported separately because they are different facts:
`valid` (the record is coherent), `signature_trust`
(`verified` / `not_pinned` / `failed` / `absent`), and `not_measured` (what this
run could not check — never counted as a pass).

## Parity

This implementation and the JavaScript reference return the same verdict for all
12 conformance vectors (7 valid, 5 rejected), including the `L0`/`L1`/`L2` level
of every file. They were written by one author, so read that as parity, not as
independent confirmation.

For refusal claims the comparison is stronger and runs in both directions:

- `specs/fixtures/refusal-cases/` holds twelve signed claims with verdicts
  written from the specification. Both suites assert the same file, so neither
  implementation defines the expected answer.
- `npm run verify:parity` runs both implementations over every case, pinned and
  unpinned (24 runs), and compares validity, failure codes, signature verdict and
  `not_measured` item by item.

## Known boundaries

- **Verification only.** There is no signer, no key generation, and no
  canonicalization-to-signature path.
- **`completeness: bilateral` is a claim.** A VSR carries a single
  `signature` field and no co-signature slot, so the co-signed result block
  cannot be checked from the envelope. The verifier therefore treats
  `bilateral` as the only state in which a merchant-signed `consumed = yes|no`
  is allowed (§5.3, §10 L2). This reading is required by the
  `valid-consumed-yes` and `valid-redeem-count-3` vectors.
- **Raw-proof detection is pattern-based.** Keys such as `payment_proof` and
  values carrying `PAYMENT-SIGNATURE` or `X-PAYMENT` are rejected (§6). An
  arbitrary opaque blob cannot be identified as a payment proof body.
- **The public key comes from the envelope** (§7.3), so a pass proves internal
  consistency and possession of the matching key, not the issuer's identity.
  Payee binding (§5.5.6) is checked for refusal claims when `--pay-to` is given
  (or the row carries `signer.pay_to`); otherwise it is reported as
  `not_measured`. A VSR envelope carries no payee field, so the same check
  cannot be made there.
- **Scope.** VSR envelopes and refusal claims (§5.5) are handled; the refusal
  *constructor*, ledger merge, and signing are not. Field checks implement the
  two schemas explicitly rather than being a general JSON Schema engine.
- **Missing `settlement_status`** is read as `in_flight`, per §5.1: "not yet
  observable" is not "not settled".
