# INTAKE delivery — `pinned-wrong-key` (SYCEE as source)

Self-contained delivery of the frozen `pinned-wrong-key` negative-control fixture
for the `x402-foundation/x402#4525` conformance intake path (`specs/conformance/INTAKE.md`).

**Credit line:** SYCEE as source.
**Frozen revision:** `36e29ea98c32e8dfec2aa435ed9619dcd1d57898` in `ruiruii/sycee`
(`conformance/negative-control/pinned-wrong-key`).
**Aggregate digest:** `6a910e5779fad17225918762c0d428951ac24eca14213aebf6be92cbd5743918`

## Files

| file | role | sha256 |
|---|---|---|
| `intake-index.json` | self-contained INTAKE index: `digest_value`, `digest_scope`, `expected_counts`, `runner` (URL + sha256), pre-registered vectors, provenance, inline frozen payload | see `SHA256SUMS` |
| `manifest.json` | frozen payload: assertion, pinned keys, expected outcomes | `b615e3e4df7856f0e92139738c2ec78999a5faf9ebb8367028820ca13a9c9896` |
| `receipt.vsr.json` | frozen payload: synthetic signed record | `fb642f272ed1ac02c92c96fa8658d30b45640c4b65c365df59c449a1bab7129a` |
| `receipt.canonical.b64` | frozen payload: canonical bytes the signature covers | `663d4319f3713a78c11be4ead7d7b44b01e89f69741531b2258bd1342289b273` |
| `receipt.signature.b64` | frozen payload: Ed25519 signature over those bytes | `bf35ae5bd6195995ebd9c4e08561563384effddfe58f4079c4cb8575b254176b` |
| `checker.mjs` | pinned runner (zero dependency, `node:crypto` only) | `1a0150bbca969c4c984cc458289819a40cb00dc4b1db6d5f92d64b26e2db73a2` |
| `SHA256SUMS` | per-file raw sha256 listing | — |

## Replay (offline, no credentials)

```bash
node checker.mjs --verbose
```

Expected: `2/2` checks — `pin correct key` → `verified` (`valid`),
`pin wrong key (0.3.7 regression)` → `failed` (`invalid`).

## Independent replay anchor

CSOAI-ORG independently replayed this exact frozen revision at commit
`90ca9a357a90076dd7715dd6c40d7943954ee28d`
(https://github.com/x402-foundation/x402/issues/4127#issuecomment-7990047128):
upstream checker 2/2, separate Python/OpenSSL checks agreed, altered bytes and
signatures rejected.

## Scope note

This is a technical conformance delivery, not a commercial proposal. No pricing,
licensing terms, or partnership framing is attached.
