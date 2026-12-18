# Negative control: `pinned-wrong-key`

A verifier that pins a key which did **not** sign the record must report
`failed`, never `verified`.

This vector exists because `sycee-verify@0.3.7` got it wrong: it compared the
pinned key against the signer key carried *inside* the record, so any pin read as
`verified` regardless of who actually signed. A caller trusting that field alone
was told that a claim signed by someone else was verified. Fixed in
`@sycee/core@0.5.1` / `sycee-verify@0.3.9` — the verifier now resolves the key
itself and rejects a pin that did not sign.

## Why it matters

- A record can be internally consistent and still misreport who signed it.
- The trust decision must come from a key the verifier resolves (an independent
  file, a `--signing-key https://…` URL, a manifest) — never from the record's
  own account of its signer. That is the same "bind the key, don't imply it"
  discipline as this thread's trust-anchor question.

## Files

| file | role |
|---|---|
| `manifest.json` | declares the assertion, the correct pin and the wrong pin, and the expected outcome |
| `receipt.vsr.json` | the signed record (human-readable) |
| `receipt.canonical.b64` | the canonical bytes the signature covers (fixed) |
| `receipt.signature.b64` | the Ed25519 signature over those bytes (fixed) |
| `checker.mjs` | deterministic, zero-dependency check (node:crypto only) |
| `_gen.mjs` | one-shot generator — rerun only to audit the bytes, never to change them |

The key is resolved from `manifest.json`, not from inside the receipt — mirroring
`sycee-verify --signing-key <file|https URL>`.

## Reproduce

```bash
cd conformance/negative-control/pinned-wrong-key
node checker.mjs --verbose
```

Expected:

```
PASS  pin correct key               got=verified  expected=verified
PASS  pin wrong key (0.3.7 regression)  got=failed  expected=failed
```

## The two pins

| pin | what it proves | expected |
|---|---|---|
| `pinned_key_correct` | the key actually signed → integrity *and* identity | `verified` |
| `pinned_key_wrong` | a key that did not sign → rejection, not a weaker pass | `failed` |

The second row is the control: `0.3.7` reported it as `verified`. A conformant
verifier must report `failed`, because the signature was not produced by the
pinned key.

## Vocabulary (SYCEE SPEC §7.3)

`verified` / `not_pinned` / `failed` / `absent` — a single vocabulary shared by
the CLI, the library and the Python verifier. This vector exercises the
`verified` → `failed` boundary.
