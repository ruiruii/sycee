# Reviewer pack — `redeem_count` signing and offline verification

Three refusal rows and the spec excerpt they are checked against. Everything below runs
offline: no network, no wallet, no accounts.

```bash
npx sycee-verify --dir examples/reviewer-pack
```

Expected: **2 PASS, 1 FAIL**. The FAIL is the point — it is a row that should not be
constructible, and the verifier says why instead of accepting it.

| File | Expected | What it demonstrates |
|---|---|---|
| `receipt-1-accepted.json` | PASS | a well-formed row, no signature |
| `receipt-2-pending-final.json` | FAIL `finality_pending_is_not_final` | a pending settlement presented as final |
| `receipt-3-signed.json` | PASS | **signed** — verifies offline, and the check says how much it established |

## The three signature outcomes

`receipt-3-signed.json` is the only signed row here. Run it three ways:

```bash
# 1. no key pinned — self-consistent, but silent about *who* signed
npx sycee-verify receipt-3-signed.json
#    signature not_pinned — verified against the key IN THE CLAIM only
#    not measured: signing_key_vs_payee, attempt_identity_rederived, signature_signer_pinned

# 2. pin the key this pack documents — now it is a statement about the signer
npx sycee-verify --signing-key ed25519:MCowBQYDK2VwAyEAX9Be270FQZjpmYUW8bHGiQHo1Us4fI8LOo6JV5XV_Lw receipt-3-signed.json
#    signature verified

# 3. pin some other key
npx sycee-verify --signing-key ed25519:MCowBQYDK2VwAyEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA receipt-3-signed.json
#    FAIL claim_invalid — signer: public key does not match the expected key
```

`not_pinned` is §7.3's own word for case 1, and the library returns the same one, so a
script that re-checks a claim with `verifyClaim` gets no different an answer from the CLI.

Change any byte of the signed row and case 2 fails with `signature: ed25519 verification
failed`.

If you only read the exit code, add `--require-pinned`: case 1 then exits 1, because a pass on
an unpinned signature is a true statement about the record and no statement at all about the
signer. `receipt-1` and `receipt-2` carry no `signature` field and print
`signature ABSENT — this is a constructor input, not a signed receipt`; on those, pinning a
key only compares the key named in the row, it cannot verify what was never signed.

## The key is not a secret

`receipt-3-signed.json` is signed by a throwaway key derived from a published seed, so you can
re-derive it and re-sign the row yourself:

```
seed (hex, 32 bytes): 5e11e0c0ffee5eed00000000000000000000000000000000000000000000beef
public key:           ed25519:MCowBQYDK2VwAyEAX9Be270FQZjpmYUW8bHGiQHo1Us4fI8LOo6JV5XV_Lw
payee address:        0x1234567890abcdef1234567890abcdef12345678   (different from the key, §7.4)
```

```js
import { generateKeyPairFromSeed, signRefusal } from '@sycee/core';
const keys = generateKeyPairFromSeed('5e11e0c0ffee5eed00000000000000000000000000000000000000000000beef');
const envelope = signRefusal(row, keys.privateKey);   // { refusal, signature }
```

Do not reuse this key for anything. It exists so the signature check has something to check.

## What a signature here does and does not say

It says the row was not altered after that key signed it, by whoever holds that key. It does
**not** say the `redeem_count` is true, and it does not say the seller is honest — a seller can
sign a false reason as easily as a true one (§5.5.2). What the row cannot do is claim a
stronger evidence class than its reason supports; that is checked at construction time, which
is why `receipt-2` cannot be built with `final: true`.
