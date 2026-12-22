# Verifier discipline: the verdict must not claim more than the check

**SYCEE · public technical note**
Date: 2026-12-22 · Status: public and citable. Not a standard proposal; not posted to any upstream issue. Canonical copy lives in the SYCEE repository (`docs/verifier-discipline.md`).

> Two independent clean-install reviews of SYCEE's verification tools found the same class of defect twice. Both times the tool said more than it had established — once in the headline, once in the pin. Both were reproduced, fixed, regression-tested, republished and credited. This note records the recurring rule so other verifier authors can avoid it.

---

## The recurring defect

An observer report can be *intact* (its bytes were not altered since they were signed) without the signer being *trusted*. Conflating the two is the defect. It surfaced in two forms, one release apart.

**Round 1 — the headline over-claimed** (`sycee-verify` 0.3.9 → 0.3.10 / `@sycee/probe` 0.3.6). An unpinned but intact report printed a bare `PASS` (CLI) / `REPORT VALID` (probe). A reader seeing only the headline took "intact" to mean "verified signer". Under `--require-pinned`, a policy failure still printed a reassuring closing line. And `--signing-key` accepted only a literal key, so pinning was awkward enough that most people skipped it.

**Round 2 — the pin over-claimed** (0.3.10 → 0.3.11 / probe 0.3.7 / core 0.5.3). The `--signing-key` convenience path was widened to accept a file, a JSON object or a URL. `keyFromText` fell back to `signer.public_key`: if the "key file" was itself a signed record, the verifier took the key from the record and pinned the record with its own key. `gates-probe verify --signing-key rep.json rep.json` printed `REPORT VALID — signature verified against the pinned key`, and `sycee-verify` did the same on a bare signed row — both still exiting 0 under `--require-pinned`. A report signed under a throwaway key verified against itself.

## The rules

1. **The key never comes from the record.** A pin is a pin only if the verifier resolved it independently — a literal the operator supplied, a key document, or a URL it fetched. A file carrying a `signature` or `signer` block is a record, not a key document, and must be refused. Falling back to `signer.public_key` turns pinning into self-attestation.
2. **The verdict line says what was and wasn't checked.** Qualifiers buried in NOTE lines do not count: `PASS (unpinned)` and `REPORT VALID — report is intact; signature not_pinned` put the limit on the same line as the verdict. A verdict must never be stronger than the checks performed. We made the same point in an external red-team review of another verifier: a bare `VERIFIED` line over-claims when score/payment checks were skipped.
3. **`valid` and `signatureTrust` are orthogonal.** `valid` says the record is complete and reconstructible; `signatureTrust` is one of `verified`, `not_pinned`, `failed`, `absent`. `not_pinned` is never read as verified. A wrong-but-present key fails the pin; it is not silently dropped.

## What we did

Both rounds followed the same loop: reproduce locally → fix both entry points → add regression tests → run the full gate suite → republish → credit the reviewer in the changelog.

- Round 1 shipped `sycee-verify 0.3.10` / `@sycee/probe 0.3.6`.
- Round 2 shipped `@sycee/core 0.5.3` / `sycee-verify 0.3.11` / `@sycee/probe 0.3.7` (commit `810996d`). It also neutralised the unpinned warning from "belongs to the seller" to "the claimed signer", accurate for observer reports too.
- Gates after the fixes: 408 tests (407 pass, 1 skip), parity 24/24, mutants 28/28, plus refusal, vectors, shapes, publishable and docs-parity.
- Clean-install verification (npm, install scripts off): the throwaway-signed report passed as its own key now reports `not_pinned` and exits 1 under `--require-pinned`; a bare key file still verifies and exits 0.

## Citing this note

SYCEE, "Verifier discipline: the verdict must not claim more than the check", 2026-12-22. Reported by an independent reviewer via a clean-install pass in the x402 community.

— Rachel, SYCEE
