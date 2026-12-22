# Changelog

## Unreleased

### Close the self-signing key-file path (sycee-verify 0.3.11 / @sycee/probe 0.3.7 / @sycee/core 0.5.3)

A reviewer's second pass found that the new `--signing-key` convenience path
re-introduced the exact bug 0.3.9 → 0.3.10 fixed: the verifier took the key from
the record.

`keyFromText` fell back to `signer.public_key` when the key file was itself a
signed record. Pointing `--signing-key` at the record pinned the record with its
own key, so `gates-probe verify --signing-key rep.json rep.json` printed
`REPORT VALID — signature verified against the pinned key` and `sycee-verify`
did the same on a bare signed row — both still exiting 0 under
`--require-pinned`. A self-signed report "verified" against itself.

- **A key file carrying a `signature` or `signer` block is now refused.** Only a
  bare key or a key document's own fields (`public_key` / `signing_key` / `key`)
  pin. A record is not a key document; passing one yields `not_pinned`, and
  `--require-pinned` turns that into a non-zero exit. Both `keyFromText`
  implementations (CLI and probe) refuse the same way.
- **The unpinned warning no longer names the wrong party.** The disclaimer said
  the key may not "belong to the seller"; for an observer report the signer is
  the observer. It now reads "the claimed signer", which is accurate for every
  role. Updated in `@sycee/core` (both the VSR and refusal claim wording) and
  the tests that assert it.
- **Regression tests lock the fix at both entry points.** A self-referential key
  file, and a record passed as a key file, both fail the pin under
  `--require-pinned` and report `not_pinned` — never a pinned `verified`.

### Make pinning the easy path (sycee-verify 0.3.10 / @sycee/probe 0.3.6)

A reviewer ran both published packages from a clean install. The four states
were right, but two human-facing lines over-claimed what an unpinned check had
established. Both entry points now say what an intact report actually proves,
and pinning no longer requires pasting a key by hand.

- **A bare `PASS` is gone from the unpinned headline.** `sycee-verify` prints
  `PASS (unpinned)` and `gates-probe verify` prints `REPORT VALID — report is
  intact; signature not_pinned`. The `PASS` / `REPORT VALID` token stays first
  so scripts that grep for it keep working; the qualifier sits on the same line
  so nobody reading only the headline takes it as a verified signer (§7.3).
- **The warning states the practical consequence.** Both tools now say that
  anyone can build an intact report under a key they chose, so "intact" says
  nothing about who signed. This is the same distinction the machine field
  `signatureTrust: not_pinned` already carried.
- **`--signing-key` takes a file or an http(s) URL, not just a literal.** Both
  CLIs resolve the key themselves — from a file, a JSON object holding it, or a
  URL the verifier fetches — before checking the record. A key the verifier
  resolved independently is the whole point of pinning; a wrong key still fails
  rather than being silently dropped. Added tests for the file, JSON-file and
  URL paths at both entry points.
- The tiny leftover from the reviewer's first pass is included: the reassuring
  closing line is suppressed under a `--require-pinned` policy failure.

### A green tick over a dead endpoint (0.5.3)

RW-001 is a vector built from a third party's live origin, re-run weekly on
GitHub's runners. Four consecutive Mondays — 11/16, 11/23, 11/30, 12/07 — ended
with `Error: 404 /v2/pubkey` and every one of them reported **success**.

Two flags did it. `real-world-conformance.yml` carried `continue-on-error: true`
on the job, `rw001.yml` carried it on the step, and the same script ran on two
different weekly crons, so there were two ways to miss one outage. The on-chain
half passed each time (`[PASS] block: 51984731`, payer, payee, value 20000); the
origin half had been gone for a month and nothing said so.

- **Three exit codes instead of a stack trace.** The harness used to throw on a
  404 and exit 1, which is indistinguishable from "an assertion failed".
  `0` = every asserted check passed (the red half may still be GAP/PENDING),
  `1` = an assertion disagreed, `2` = the origin is unreachable or answered
  non-2xx. `1` outranks `2`: what we could read disagreeing with the record is
  more specific than the endpoint we couldn't read. The chain half now runs and
  asserts *before* the origin is touched, so a dead origin cannot hide a chain
  discrepancy.
- **`continue-on-error` gone from both workflows**, and the duplicate weekly
  cron removed — `rw001.yml` is folded into `real-world-conformance.yml`, which
  keeps the fingerprint secret, the transcript artifact and the summary. Exit 2
  is deliberately red: if an endpoint we cite disappears, "we cannot show this
  any more" is the honest state, and a green tick would be a claim we cannot
  support.
- **New gate `conformance/workflows`** refuses any construct that discards an
  exit status — `continue-on-error: true`, `|| true`, `set +e`, a trailing
  `exit 0` — unless it is registered in `EXEMPT` with a reason. It also requires
  any workflow running the RW-001 harness to record the exit code as a step
  output and re-exit with it. Verified by re-adding the flag: the gate names the
  file and line.
- **`probe` reported the wrong version.** `VERSION` was the literal `'0.1.0'`
  while the package shipped 0.3.4, so every signed report and every CLI banner
  named a version that no longer existed. It now reads `package.json`: one copy.
- Four mutants hold the new rules: the workflow flag, both directions of the
  exit-code precedence, and the hard-coded version. 28/28 killed.

397 JS (396 pass, 1 skipped — the registry check) / 45 Python / 24 parity runs /
28 mutants.

### A package that installs nowhere (gate: `conformance/publish`)

`@sycee/probe@0.3.3` published successfully and could not be installed. It
declares `"@sycee/adapter-automaton": "^0.3.0"`, which had never been published,
so `npm i @sycee/probe` failed with a 404 for every user on every platform. The
upload succeeded, so the publish command said so; the workspace resolves the
dependency locally, so every test passed. The defect lived exactly between "the
code runs here" and "someone else can install it".

- `@sycee/adapter-automaton@0.3.0` published (the dependency is a real import —
  `contentBindingRatio`, `deriveRedeemCount` — not a stray declaration), and
  `@sycee/probe@0.3.4` after it, with the README's install section corrected.
- New gate `conformance/publish`, offline by default: every `@sycee/*` dependency
  of a publishable package must name a workspace package that is itself
  publishable and whose current version satisfies the declared range. That
  catches a typo, a private dependency and a version skew.
- `npm run verify:publishable` adds the check that would have caught the actual
  failure: each such dependency must resolve on the registry at that range. It
  needs network, so it is not in the default run — it is the one command to run
  before a publish.
- Two mutants hold the gate: a dependency version the workspace cannot satisfy,
  and a dependency pointing at a private package. 24/24 killed.
- Verified from a clean directory against the registry, not the workspace:
  `npm i @sycee/probe@0.3.4` succeeds, and the installed CLI reports all four
  states with the documented exit codes — unpinned `not_pinned`/0, pinned
  match `verified`/0, pinned mismatch `failed`/1, `--require-pinned` on an
  unpinned result 1.

387 JS / 45 Python / 24 parity runs / 24 mutants.

### The probe reports what the signature check established (probe 0.3.x)

The last producer still outside the trust vocabulary. `verifyReport` returned
`{ valid }` and the CLI printed `REPORT VALID — signature verifies` for a check
that had pinned nothing — which reads as "this report is by the observer", when
all it established was that the bytes were not altered since *some* key signed
them. This is the same finding Romeo raised against `verifyClaim`, in the one
place it had not been applied.

- `verifyReport(envelope, { signingPublicKey })` returns four states:
  `verified` (pinned and it signed), `not_pinned` (intact, but nothing said about
  who signed — `valid` stays `true`), `failed` (a pinned key that did not sign,
  or a tampered record), `absent` (malformed envelope). `valid` and
  `signatureTrust` stay two dimensions.
- `gates-probe verify` gained `--signing-key` and `--require-pinned`. The output
  line now says which of the two results it is holding, and under
  `--require-pinned` an unpinned result exits 1.
- The pin-mismatch error shows each key as `ed25519:…ABCD1234…xY9z`. Full SPKI
  keys run to ~80 characters and two cannot be compared by eye; the first
  attempt sliced from offset 0, where every ed25519 key is identical.
- Four probe mutants, and the probe folded into the `conformance/shapes` gate,
  which now checks that *every* signature-checking producer reports a trust
  verdict rather than a bare boolean.

383 JS / 45 Python / 24 parity runs / 22 mutants.

### Return shapes and declared scripts, held as gates (core 0.5.2)

After fixing Romeo's pin finding, a self-audit asked a different question: why
did a reader find it and the suite did not? Three answers, each now a check.

**Fields that disappear on one path.** `verifyVSR` returned a different object
when `vsr` was missing than on every other path — no `signatureTrust`, no
`notMeasured`. `verifyClaim` omitted `signatureTrust` on all three malformed
paths. Python reported `"absent"` in every one of those cases, so the two
implementations disagreed about identical input. Both now return the same shape
everywhere. New gate `conformance/shapes`: every public verifier must return one
field set across malformed inputs, and the trust verdict must never be absent.

**A script that had never worked.** `verify:l2` ran a single-envelope vector set
at level L2, which does not exist — L2 is `linkReceipts`' verdict about a pair.
The command failed every time it was run, and nothing noticed. Removed. New gate
`conformance/scripts`: every declared script must exit 0 or be a written
exemption; re-adding `verify:l2` turns it red.

**Tests the default command never ran.** `npm test` covered 31 of 38 test files;
seven under `examples/near-anchor` were outside it. Three of those run without
any external dependency and were silently skipped — now included (11 tests).
The four that need the `near-workspaces` sandbox have their own `test:near`.

Also: `npm test` count in README was 272 (actual 374 at the time), and the line
"the same 12 vectors, verified in Python" implied the Python side covered all 76
when `verify:py` covers 12 VSR vectors. Both corrected.

376 JS / 45 Python / 24 parity runs / 16 mutants / 3 shape + 2 script gates.

### A trust verdict that carries the pin mismatch (core 0.5.1)

Romeo's third pass tested the published 0.5.0 and found a real one. `verifyClaim`
verified the signature against the key carried *inside* the claim, then reported
`signatureTrust: verified` whenever the caller had pinned **any** key — even
when that key was not the signer. `valid` was `false` and the error list named
the mismatch, but a caller reading only the verdict (which the field name
invites) saw `verified` for a claim somebody else had signed. `verifyVSR` had
always reported `failed` in the same case; the two producers disagreed on the
one field meant to be common across them.

- `verifyClaim`: a pinned key that did not sign now yields `signatureTrust:
  failed`, matching `verifyVSR`. `checks.signatureResolvedByVerifier` follows the
  same fact. Same fix in the Python verifier (`signature_trust`), so the two
  implementations still agree.
- Root cause of the gap: the existing pin-mismatch test asserted `valid=false`
  and the error text but **never asserted the verdict**. The mutant runner's
  NODE suite also omitted `refusal.test.mjs`, so no mutant could have caught it.
  Both are fixed.
- CLI: `--require-pinned` exited 1 for an unpinned claim while printing `PASS`
  above it. The record is well-formed, but the policy failed; the report now
  prints `FAIL`, names the policy, and counts it in the summary. Exit code
  unchanged at 1.
- New mutants `js-pinned-mismatch-reported-verified` and
  `py-pinned-mismatch-reported-verified` require the rule in both languages.
  16/16 killed.

332 JS / 43 Python / 24 parity runs / 16 mutants.


### One name for the signature verdict (review feedback, core 0.5.0)

The reviewer's second pass listed three things; all three were already handled in
0.4.0, but one of them only by half. "Same treatment as `verifyVSR`" is not just
"report `not_pinned`" — it is "report it in the same field". `verifyVSR` and
`linkReceipts` return `signatureTrust`; `verifyClaim` returned `signature`. The
values agreed, the names did not, so a script that read `result.signatureTrust`
got `undefined` on every claim and no test noticed — the contract test's regex
listed `signature` as a valid spelling.

- `verifyClaim` now returns `signatureTrust`. **Breaking** for library callers:
  `@sycee/core` 0.5.0.
- The CLI's `--json` output uses `signatureTrust` too, matching the library.
- The contract test's vocabulary regex now accepts only `signatureTrust` and
  `signature_trust`. A bare `signature:` is `claim.signature` (the base64url
  bytes), not a verdict, so it is no longer a spelling of the outcome.
- New test: `verifyClaim` and `verifyVSR` must name the verdict under the same
  field. New mutant `js-verifyclaim-field-renamed` requires it; 14/14 killed.
- `tools/parity.mjs` reads the new field. It failed first, which is the point.

359 JS / 43 Python / 76-76 / docs / 24 parity runs / 14 mutants.

## Earlier (0.4.0 and before)

## Unreleased

### The spec becomes a test input, and Python becomes a verifier

Two gaps were left open after the previous round, and both were structural rather
than missing lines of code.

**Python could not check anything the contract was about.** It verified VSR
envelopes, and nothing else: no refusal claims, no attempt identity, no evidence
ceiling. A comment in `attempt-identity.mjs` claimed the Python verifier "runs the
same vectors from `attempt-identity.json`" — there was no such file, and no code
that would have read it. That sentence is now true, and it took more than a file:

- `python/sycee_verify/attempt_identity.py` implements §5.5.4 from the text,
  including the rule that an absent `query` holds its position rather than
  shifting every later member.
- `python/sycee_verify/refusal.py` verifies portable claims: signature, both
  ceilings, repeat-reason settlement, finality, recorded legs, signer/payee
  separation, and identity re-derivation. `not_measured` is reported separately
  and never counted as a pass.
- `--claim`, `--require-pinned`, `--pay-to`, `--request`, `--json` were added to
  the CLI. Python tests: **40** (was 22).

**The consistency tests had a blind spot: two implementations wrong the same
way.** The fix is an oracle that comes from outside both of them. `SPEC.md` and
`specs/extensions/refusal-row.md` are parsed at test time by
`conformance/spec-parity/test/spec-parity.test.mjs`, which is now part of
`npm test` rather than a script someone remembers to run. It compares, in both
directions:

| table | checked against |
|---|---|
| §5.5.2 reason → evidence class | `REASON_CEILING` |
| §15 closed set (17 reasons) | `REFUSAL_REASONS` keys, exactly |
| §15 repeat-reason settlement | `REASON_SETTLEMENT` |
| §5.5.4 identity composition | `IDENTITY_MEMBERS`, order included |
| §6.1.1 settlement × delivery | `settlementConsistency` |

It found a defect on its first run, and it was one no consistency test could
have found: **`absent` + `failed` was reported as `incomplete` by both
implementations.** §6.1.1 says the pair is coherent — nothing settled, nothing
served. The JavaScript and Python functions had the same early return, so every
cross-check between them passed. Both are fixed, and the matrix is now asserted
from the table.

**The evidence ceiling was itself a rule with two answers.** `REASON_CEILING` held
the base class, `ceilingFor()` returned it, and `reproducibleCeiling()` narrowed
it a second time — so a producer that called the first function got a different
answer from one that called the second. The table is now derived once from the
base plus the leg-attribution rule, `ceilingFor()` returns the claimable class,
and `withinCeiling()` is defined through the same function. **`ceilingFor()`'s
meaning changes** for `transfer_leg_failed`: `chain_verifiable` → `issuer_asserted`,
which is what §5.5.2 always printed. The base value remains available as
`baseCeilingFor()` / `REASON_BASE_CEILING` for readers of §15.3. This is why
`@sycee/core` moves to **0.4.0**.

**A mutation harness, because "the tests pass" is not "the tests would notice".**
`tools/mutants.mjs` injects eleven rule-level changes — one table entry, one
comparison, one default at a time — and requires the suite to go red. It runs the
real files, restores them in a `finally`, and byte-compares afterwards. First
run: **10/11 killed**, and the survivor was real — reverting Python's §6.1.1
matrix changed nothing, because no Python test exercised `absent` + `failed`.
The test was added, not the mutant removed. Second run: **11/11**.

A cross-language differential (`npm run verify:parity`) runs both implementations
over the twelve shared claims, pinned and unpinned — **24 runs** — and compares
validity, failure codes, signature verdict and `not_measured` item by item.
The claims and their verdicts live in `specs/fixtures/refusal-cases/` and are
written from the spec, not generated from either verifier.

Totals this round: **340 JS tests** (was 314), **40 Python** (was 22),
76/76 refusal, docs parity, 24/24 parity runs, 11/11 mutants.

### The other three rules get the same treatment

The signature contract covered one rule. Three more were in the same shape — checked in
one place and not in the next — and none of them had a test that would notice a producer
joining without applying the rule.

- **The evidence ceiling had two ceilings and the verifier applied one.** `refusalRow`
  refuses a class that exceeds the reason's ceiling *and* a class that exceeds the
  reproducible ceiling (`transfer_leg_failed` closes at `issuer_asserted` however strong
  the reason code looks). `verifyClaim` only checked the first, so a `transfer_leg_failed`
  row claiming `chain_verifiable` could not be built but verified cleanly once edited and
  re-signed — the one record an issuer actually produces. The contract test now walks every
  reason × every class through both producers and fails on any disagreement.
- **`settled ≠ consumed` is now asserted rather than assumed.** A settled, delivered row
  whose `consumed` is `no` is a valid record and has to say so; `unknown` never becomes
  `yes`; a `yes` with no `consumed_by` is reported as an assertion. These were computed
  before and never checked as a set, so a producer could drop one of them silently.
- **Attempt identity is re-derivable.** The mapping was implemented once, inside the
  producer that froze it, and no verifier could check the recorded value: `verifyVSR`
  accepted any 64-hex string and `verifyClaim` did not look. An identity nobody can
  re-derive is a number, and two rows about different attempts read as two rows about the
  same one. `packages/core/src/attempt-identity.mjs` now holds the mapping, the published
  pre-image, and three vectors carrying both the pre-image string and the digest — so a
  second implementation in another language reproduces them or is a different mapping.
  `verifyVSR` and `verifyClaim` take `request` and report `attempt_identity_rederived` in
  `notMeasured` when it is not supplied.

`verifyVSR` also gains `notMeasured` and returns the `vsr` it judged, so a caller can read
the field a verdict was computed over instead of parsing the input again.

The contract file is now four sections over the same three inputs; 32 tests, and each was
checked by re-injecting the defect it exists to catch.

314 JS tests (up 28), 22 Python, 76/76, docs parity.

### One rule, five producers, and a test that fails when they disagree

§7.3 states a MUST: a verifier that pins no key reports `not_pinned`, never `verified`.
That rule was implemented five times — `verifyVSR`, `verifyClaim`, the CLI, the Python
verifier, `linkReceipts` — and each fix landed on whichever one had just been reported.
Every unit test passed throughout, because each module was internally consistent and
nothing asserted that the modules agreed with each other.

Auditing that surface turned up four live defects, none of them reported:

- **`verifyVSR` reported `claim_key_only` and `pinned`.** The spec names `not_pinned` in a
  MUST, so the reference implementation of the rule was the one place not following it.
  `core.test.mjs` asserted the wrong value, which is how it survived: the test encoded the
  bug rather than the rule.
- **A pinned key that did not sign was reported as `claim_key_only`** — a weaker pass
  instead of a rejection.
- **The CLI reported `verified` on any row that failed a different check**, because it read
  `checks.signature` (a boolean about the bytes, silent on pinning) for rows it rejected.
- **`linkReceipts` pinned nothing.** L2 was computed from two unpinned signatures, so the
  highest level the spec defines rested on self-consistency alone and never said so.

`SIGNATURE_TRUST` in `packages/core/src/signature-trust.mjs` is now the only place the
vocabulary is written. `packages/agent-sdk/test/signature-contract.test.mjs` drives every
producer with the same three inputs, fails on a fourth spelling found by source scan, and
fails when an exported `verify*` function is not registered — so adding a producer is a
deliberate act with a failing test attached. Re-injecting the old vocabulary makes four
tests fail, which is how the guard was checked rather than assumed.

296 JS tests (up 10), 22 Python, 76/76, docs parity.

### The library gets the same rule the CLI got

Romeo Reynolds re-ran `sycee-verify@0.3.2` and found the fix stopped one layer short:
`verifyClaim` in `packages/core/src/refusal.mjs` is what the CLI is built on, and called
directly with no key it still answered `signature: true` with only `signing_key_vs_payee`
in `notMeasured`. Anyone using the library instead of the command inherited the old default —
and that is the surface §5.5.7 names as the reference.

`verifyClaim` now returns `signature: 'verified' | 'not_pinned' | 'failed'`, pushes
`signature_signer_pinned` into `notMeasured` when nothing was pinned, and carries a warning
saying what the check did not establish. `valid` keeps its §6 meaning; the outcome is a
separate field, because a record can be well-formed and still tell you nothing about its
signer.

Two follow-ups from the same review, both his suggestions:

- **One name.** §7.3 says report the signature as `not_pinned`; the CLI said
  `verified_against_claim_key_only` and Python said `claim_key_only`. Three names for one
  state, in the spec and in two implementations. All three now say `not_pinned` (or
  `verified`), so records can be compared without a translation table.
- **`--require-pinned`.** An unpinned PASS still exited 0, so a script reading only the exit
  code saw a pass. With the flag, `not_pinned` is a non-zero exit. Off by default: it changes
  what an existing pipeline does, and that is the caller's call, not ours.

286 JS tests (up 4), 22 Python, 76/76 conformance.

### The reviewer pack runs with `npx`, and the signature outcomes are visible there

`examples/reviewer-pack/` gains a third, signed receipt (`receipt-3-signed.json`) and a
README that states the expected 2 PASS / 1 FAIL and quotes the exact lines, so a reviewer can
tell an unexpected result from a bad run. The key is derived from a published seed: the
signature check has something to check, and anyone can re-derive the key and re-sign the row.

That exposed a release gap. `@sycee/core@0.3.0` and `sycee-verify@0.3.1` predate the
signature-trust fix (87ab3ac, 2f98574), so an installed CLI still prints a bare
`signature verified` for a signature checked against the key carried in the row — the one
statement the fix exists to prevent. The repository and the published package disagreed, and
the package was the wrong one. `@sycee/core@0.3.2` carries the fix; `sycee-verify@0.3.2`
depends on `^0.3.1`, so a plain install resolves to it.

`@sycee/core@0.3.1` was staged by the registry during this release and committed a few minutes
later with identical content; both 0.3.1 and 0.3.2 point at the same code. Nothing depends on
0.3.1 specifically.

Verified against the registry, not a local tarball: `npm install sycee-verify@0.3.2` and
`npx --yes sycee-verify@0.3.2` in empty directories, on the pack checked out from the
repository — 2/3 as documented, `signature ABSENT` on both unsigned rows, `claim_key_only`
without a pinned key, `verified` with one, `signer: public key does not match the expected
key` with a wrong one, `signature: ed25519 verification failed` after changing one byte.
76/76 conformance.

### Reconciliation attestation (draft)

`docs/notes/reconciliation-attestation.md` and
`schema/reconcile-attestation-v0.1.schema.json`: a buyer-signed artifact that records which
members of one attempt diverged, so a `status_disagrees` verdict can leave one machine
without becoming prose.

It carries four prohibitions inside the document (`settlement`, `delivery`, `fault`,
`amount_received`) rather than in a footnote, because the first attestation used as evidence
of wrongdoing ends the practice for everyone. `scope.does_not_assert` is a closed enum; there
is no free-text field for the accusation to migrate into.

Draft status: no conformance level references it, no VSR field changed, nothing in
`packages/*` imports it. Guarded by 10 tests in `conformance/attestation/test/`, including
one that records a gap the schema cannot close — a `query` digest validates structurally but
violates R3 — rather than pretending the schema enforces it.

## 0.3.1 — published 2026-11-26

### `sycee-verify --conformance`: the vectors ship in the package

Checking a compatibility claim used to require cloning the repository first. The
76 vectors are now bundled into `sycee-verify` (52 kB of JSON), so
`npx sycee-verify --conformance` runs the full set with no install beyond the
package itself and no clone.

Two tests guard the copy: one asserts the bundled set is byte-identical to
`conformance/refusal/vectors`, the other asserts it is 76 files and not a sample.
Two copies of the same truth will drift unless something fails when they do.

`docs/notes/compatibility-claims.md` accompanies it, defining three kinds of
compatibility (verifier / issuer / reconciler) and the three things a claim must
carry: which kind, which version, checked when.

## 0.3.0 — published 2026-11-26

### Auditor findings: eight held and are fixed, two did not hold

A code review flagged twelve issues. Eight held, two did not, and two were a
repeat of earlier points. The ones that held are fixed here; the two that did
not are recorded so the same review does not reopen them.

**Fixed, and it changes behaviour**

- `@sycee/middleware`, verifier crash (`internal_error`): a `verifyPayment` that
  *throws* used to record `settlement: absent` on the proof. `absent` means "not
  found on the rail", but a crash means "the rail could not be read" — different
  facts. A later presentation was then compared against `not_submitted` and
  accepted as a first purchase, turning a crash into a double charge. A thrown
  verifier no longer records a settlement, so the repeat comparison stays
  fail-closed (`could_not_compare`).
- `@sycee/core`, `buildVSR` vendor extensions: `Object.assign(vsr, extra)` copied
  caller keys onto the top level, so an `extra` could overwrite `schema_version`
  or the whole `payment` object *before* signing — the signature then attested
  to a row the caller had altered. `extra` is now confined to `vsr._vendor`, as
  SPEC red line 6 already required, and a key that collides with a core field is
  rejected instead of silently overriding it.
- `@sycee/middleware`, `redisStore` TTL: the default was a 90-day expiry on the
  counter and on the settlement memory. After it lapsed, an old proof's
  `redeem_count` read as 1 and a settled replay looked like a first purchase.
  `redeem_count` is a historical fact, so keys are now persistent by default;
  `ttlDays` remains an explicit opt-in for bounded deployments.
- `@sycee/agent-sdk`, `receipt()` resource_id fallback: when the seller sent no
  `resource_id`, the SDK used `entry.url` and `linkReceipts` then reported a
  `resource_id mismatch` that the fallback itself had invented. The synthesised
  value is now marked (`_vendor.resource_id_synthetic`) and the reconciliation
  downgrades the comparison to a caveat instead of a disagreement.

**Fixed, output-stable**

- `@sycee/core`, red-line scan: it scanned `JSON.stringify` for three exact-case
  strings, so `paymentProof`, `Payment-Signature` or `x_payment` slipped through.
  It now scans the canonical form and matches case- and separator-insensitively
  across the common credential field names.
- `@sycee/agent-sdk`, object proof hashing: a non-string proof was hashed with
  `JSON.stringify`, so key order changed the hash and two sides disagreed for no
  reason. It now uses `canonicalJSON`, the same serialisation the signature path
  uses.
- `@sycee/core`, `REASON_CEILING`: `replay_already_settled`, `replay_in_flight`
  and `could_not_compare` relied on `ceilingFor`'s fallback instead of an explicit
  entry. Behaviour was already correct, but a change to the default would have
  silently strengthened what a repeat row could claim. They are now written out.

**Wire format: headers emitted under both names**

- Every `x-gates-*` response header is now also emitted as `x-sycee-*`, and the
  buyer reads `x-sycee-*` with an `x-gates-*` fallback. The `x-gates-*` names were
  never package names — they are what already-integrated transports read — so
  they remain as aliases until the next major version rather than being replaced
  outright. Examples now read the current name; tests assert both are present.

**Reviewed and rejected**

- `sha256` with `update(buffer, 'utf8')`: Node ignores the encoding argument when
  the input is a Buffer, so the digest is identical to `update(buffer)`. No bug.
- `spendFetch` "unbounded 402 retry": it pays and retries exactly once, then
  returns. There is no loop for a server to drive.
- "The red-line scan misses keys because of key order": it scans for substrings,
  and key order does not change whether a substring is present. Casing and field
  spelling did matter, and that part is fixed above.

## 0.2.0 — first npm release (published 2026-11-23)

The verifier is now installable: `npx sycee-verify receipt.json` runs the same
checker as a checkout, with no clone and no second copy of the rules.

- New publishable package `sycee-verify` (`packages/cli/`): a thin `bin` wrapper
  whose only dependency is `@sycee/core@^0.2.0`. `bin/sycee-verify.mjs` becomes a
  local forwarder so existing repo paths are unchanged.
- Every `@sycee/*` package moves `0.1.0 → 0.2.0`, matching SPEC/refusal v0.2.
  Internal dependencies move from `*` to `^0.2.0`. The VSR envelope stays
  `sycee/v0.1` — its wire field set did not change.
- Merchant staging note and both READMEs now lead with the `npx` command; the
  "not yet shipped" notice is gone.
- Publish order: `@sycee/core` first, then `sycee-verify`. Both published public
  under the `sycee` org on 2026-11-23; `dist-tags.latest` is `0.2.0` for both.
  Verified from a clean directory with the real registry: `npx --yes sycee-verify
  --example` → 1/3 (two built-in failures are intentional), `--dir
  conformance/refusal/vectors` → 76/76, exit code 0.

### The version is now v0.2, in the title and in the refusal rows

The identity change was announced as "breaking, v0.1 → v0.2" while the title and the code still
said v0.1. A verifier reading the spec could not tell which identity recipe a `sycee/refusal/v0.1`
row used, which is exactly the failure the version exists to prevent.

- SPEC title and status are now v0.2, and the registry lists v0.2.
- `REFUSAL_SCHEMA_VERSION` is `sycee/refusal/v0.2`; the prose reader and its tests follow.
- refusal-row §4 names `sycee/refusal/v0.2`; §11 no longer describes the pre-§3.1 recipe
  (payload + requirements + a presentation suffix) and instead documents the separator
  collision the current recipe avoids.
- The VSR envelope schema stays `sycee/v0.1`: its field set did not change, and its
  `request_fingerprint` has always been an opaque digest the verifier does not recompute.

### The examples carry the payment terms the identity needs

The identity change made `payTo` a required member, and `createGates` fails loudly on a paid
request when it is absent. Four entry points were still written without it, so `npm run demo`,
`npm run demo:bilateral`, the minimal pair, and the Express quickstart all threw `payTo_required`
on their first paid call while CI stayed green — `npm test` does not run the examples.

- `examples/walkthrough.mjs`, `examples/bilateral-consumption.mjs`, `examples/minimal-server.mjs`
  and `examples/quickstart-express/server.mjs` now pass `payTo`, `network` and `scheme` to
  `createGates`, matching the terms the README's merchant snippet already names.
- README (both languages) and `examples/README.md` now point at `buyer-reconcile.mjs` and
  `bin/sycee-doctor.mjs`, and the quickstart README's 402 body matches what the challenge emits.
- `package.json`: `test:examples` runs the four self-contained entry-point scripts, so the
  breakage above can be reproduced with one command.

### A divergence says which member, not just that there is one

Two keys that differ tell a buyer to contact the seller and a seller to ask for logs. Neither of those is a fix, and the actual cause is usually one member: a proxy that terminated TLS, or one that stripped a path prefix. The members are not secret, so there was no reason to make someone guess.

- SPEC §10, *Locating a divergence*: a response carrying an attempt identity SHOULD publish `x-sycee-members` — base64url JSON, §3.1's members, each as `sha256:<64 hex>` over its composed value. A member that can hold a credential (`query`) MUST be published as `null`, not digested: a short query is recoverable from its digest, and the buyer already knows what it sent. Refusal responses carry it too, because a refusal is what gets investigated.
- The header is a diagnostic, not a second identity. The buyer still composes its key from the request and the challenge, and MUST NOT adopt a published value. Publishing does not weaken that: the buyer's key exists before the response arrives.
- `@sycee/agent-sdk`: each entry carries `divergedAt`, the members whose digests disagree, with both sides' values. `reconcile()` adds `summary.divergences_by_member` and `summary.explained`, grouping by member rather than by attempt — a hundred unmatched rows that all differ on `origin` are one configuration error. It names the member and stops; which side should change is a deployment question.
- `bin/sycee-doctor.mjs`: runs a request through a simulated misconfiguration (`--rewrite proto|path|host|none`) and prints what a buyer can conclude from the response alone.
- Fixed while testing it: the refusal path did not set the header, so the calls an operator opens first were the only ones that could not be diagnosed.
- Tests 240 → 248.

### The buyer's half is computed, not copied

The identity change made the two sides able to name the same attempt. Nothing used that: the 402 challenge did not carry the payment members the buyer needs, the buyer composed nothing, and the agent SDK dropped the seller's signed refusal on the floor. The result was a ledger with one side filled in, which is the state the whole record exists to leave behind.

- SPEC §3.1.1: a 402 challenge MUST carry `scheme`, `network`, `payTo`, `asset` and `amount` in each `accepts[]` element, and the buyer MUST compose the identity locally rather than adopt one the seller states. A stated identity makes every comparison pass by construction.
- `@sycee/middleware`: `paymentRequirements()` is the single source for those five members. The challenge and `identityFor()` read it, so the value the buyer is told and the value the seller records cannot drift apart. Before this they came from `config`, and the challenge published none of them.
- `origin` is no longer hard-coded to `https`. It reads `X-Forwarded-Proto` / `X-Forwarded-Host`, then `req.socket.encrypted`, then `http`. A buyer on `http://localhost` and a seller behind an unconfigured proxy previously computed different identities for the same request, and neither could tell. The mismatch is now visible as `only_buyer` / `only_seller` in reconciliation instead of silent.
- `@sycee/agent-sdk`: `spendFetch` keeps the 402 body's `refusal_receipt` (the seller's signed claim) and records `attemptIdentity`, `observedHttp` and `decision` per entry. `identityFrom()` reports `challenge_missing_*` rather than composing a key from absent members.
- `@sycee/agent-sdk`: `reconcile({ agentEntries, merchantRows })` pairs the two ledgers per identity and presentation, and returns `match`, `status_disagrees`, `only_buyer`, `only_seller`, plus `unidentified` for attempts that had no key. It does not decide which side is right: the buyer cannot see settlement and the seller cannot see what arrived.
- `@sycee/middleware`: `presentation` is counted per attempt identity, not per proof. Reusing `redeem_count` for it gave two purchases of one URL — different proofs, same request — `presentation: 1` on both rows, which is one key with one ordinal and therefore a contradiction the ledger cannot keep. A refusal under a second proof was dropped on the way in. `redeem_count` still counts per proof; the two questions are different and now have different counters.
- Tests 231 → 240, including an end-to-end pair where a buyer and a middleware that never share state arrive at the same identity, and a settled call plus its refused replay reconcile to 2/2. `examples/buyer-reconcile.mjs` prints the four-attempt run: 4/4 match, both refusals present on both sides.

### The identity is now x402's identity (breaking, v0.1 → v0.2)

`attempt_identity` was `sha256(JCS({spec, payload: sha256(payload), requirements: sha256(requirements), presentation}))`. Nobody outside this repository could recompute that value, so no row could ever be matched to an x402 settlement — which is the one thing the row exists for. Nirium's 2026-11-17 update is the same failure from the other side: 37 on-chain payments against 39 logged receipts, totals that do not agree, and their own note that one-to-one matching needs the settlement hash on the paid path.

- `attempt_identity` is now the composition in SPEC §3.1, which is x402 §5.5's ingress identity under a fixed member order: `sha256("sycee/attempt/v1" | method | origin | path | query | payTo | asset | network | amount | scheme)`. Written as an order, not a sorted-key object, so a reader can recompute it from the page.
- `presentation` moved out of the hash and onto the row as `agent.spend.refusal.presentation` (1-based). A settled attempt and its refused replay now share one identity and differ in that field, which is what §5's repeat reasons describe.
- SPEC §3.1, SPEC §5.5.4 and refusal-row §4 held three different definitions of "the identity". They now hold one, and `docs-parity` compares the member list and the domain tag across both documents and the code on every run.
- `mergeRow` no longer reports a refusal as a contradiction of an earlier acceptance when the two rows are different presentations. Before this change a replay refusal was written, signed, sent to the buyer, and then dropped from the ledger as a conflict while the buyer held a 402.
- A member containing `|` is refused rather than escaped; an empty query and an absent query are one attempt; a paid route with no `payTo` has no identity and now fails loudly instead of composing one from an empty string.
- The vectors are unaffected: they carry `attempt_identity` as a literal, not a computed value. Tests 231.

### The leg table stops admitting rows that cannot be true

- §15.4: the leg table no longer uses an em dash. A bare cell is a required leg; a bracketed cell is optional to record and bounded in value. Every `transfer` cell was rewritten, and `internal_error` / `facilitator_timeout` now admit only `not_reached` or `unknown` — the two positions §15.3 assigns them. Recording `transfer: failed` under `internal_error` is rejected with `leg_contradicts_reason`; that row used to be constructible, and the earlier repair narrowed the authorization leg instead of fixing the cell, which made the row legal without making it true.
- §15.4 L4: the legs are ordered. A transfer status other than `not_reached` says the transfer was submitted, which requires the authorization leg to have run, so such a row may not record the authorization as `not_reached` or `failed`.
- `@sycee/core`: `BOUNDED_LEG_STATUS` alongside `REQUIRED_LEG_STATUS`; `legSupport` checks both and then the order rule.
- §5, second table: `settlementCheck` enforces the settlement state each repeat reason claims. `replay_already_settled` + `not_submitted`, `replay_in_flight` + `settled` and `could_not_compare` + `settled` are rejected with `settlement_contradicts_reason`. The rule was in the prose and in the prose reader, and the constructor did not run it.
- §15.4 L6: `legSettlementCheck` pairs a recorded leg with the settlement state it permits. `settled` appears only beside `executed`; a leg recorded as `failed`, `not_reached` or `unknown` cannot sit beside a settlement that landed or is in flight. Rejected with `settlement_contradicts_leg`.
- §15.4 L6 includes `authorization`, not only `transfer`. The earlier argument for leaving it out — an allowance approved once lets a facilitator call `transferFrom` without re-running `permit` — describes an accepted attempt, and an accepted row records no legs. What the exception left standing was four constructible refusals (`risk_policy_rejected`, `commercial_refusal`, `malformed_payload`, `authorization_expired`) recording `settled` beside an authorization the row says never ran.
- Conformance: 61 → 76 known-answer files (23 accepted with a wrong twin, 30 rejected with an accepted near miss). `legs.test.mjs` 18 → 23 tests, seven mutants; 228 tests overall.

### A testnet anchor for receipt hashes

- `examples/near-anchor`: a NEAR testnet contract that anchors SYCEE receipt hashes. It stores hashes only. No scoring, no custody, no fund movement. Deployed as `sycee-anchor.testnet` from commit `01b4e419` (wasm 159146 bytes). The sample receipt is anchored at block 277456711. `npm run demo:e2e` and `npm run demo:security` also ran on testnet (simulated payment; restricted key `ed25519:7G1L5eMc5pKCJcVNbHvv68j1THA6bxc9QDFg7sFN4Qjy`). The mainnet payout account is `locallemon5213.near`. The public demo is https://ruiruii.github.io/sycee/ (deployed from main). The demo video (2-min, posted as a reply under the demo post) is https://x.com/aking_z/status/2121175474265313681. The demo post on X is https://x.com/aking_z/status/2121175201778143394.

## 0.1.0

First release of the reference repository for SPEC v0.1.

- SPEC v0.1: agent spend semantics for consumption and redemption counts, and the Verifiable Spend Receipt (VSR) envelope.
- `@sycee/core`: canonical JSON, hashing, and Ed25519 `signVSR` / `verifyVSR`.
- Packages: `@sycee/middleware`, `@sycee/agent-sdk`, `@sycee/conformance`, `@sycee/adapter-automaton`, and `@sycee/probe`.
- Conformance vectors, the evidence-layer probe, and published reports.
