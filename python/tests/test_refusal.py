"""Tests for the Python refusal verifier and the attempt-identity mapping.

Three kinds of test, in order of how much they can catch:

1. **Spec tables.** Parsed out of SPEC.md and the §15 extension at test time.
   These are the only expectations in the repository that do not come from an
   implementation, so they are the only ones that can catch both implementations
   being wrong in the same way.
2. **The shared corpus.** Signed claims with verdicts written by hand, read by
   this suite and by the JavaScript suite. A disagreement is a bug in one of them.
3. **Properties.** Statements that hold for every input, checked over the whole
   finite space rather than a sample: identity binding, ceiling monotonicity.
"""

from __future__ import annotations

import json
import subprocess
import sys
import unittest
from pathlib import Path

PYTHON_DIR = Path(__file__).resolve().parents[1]
REPO_ROOT = PYTHON_DIR.parent
if str(PYTHON_DIR) not in sys.path:
    sys.path.insert(0, str(PYTHON_DIR))

from sycee_verify import (  # noqa: E402
    ATTEMPT_IDENTITY_SPEC,
    EVIDENCE_ORDER,
    IDENTITY_MEMBERS,
    REASON_CEILING,
    attempt_identity,
    attempt_identity_preimage,
    check_attempt_identity,
    verify_claim,
)

FIXTURES = REPO_ROOT / "specs" / "fixtures"
CASES = FIXTURES / "refusal-cases"
MANIFEST = json.loads((CASES / "manifest.json").read_text(encoding="utf-8"))
IDENTITY = json.loads((FIXTURES / "attempt-identity.json").read_text(encoding="utf-8"))
SPEC = (REPO_ROOT / "SPEC.md").read_text(encoding="utf-8")
EXTENSION = (REPO_ROOT / "specs" / "extensions" / "refusal-row.md").read_text(encoding="utf-8")


def load_case(name: str) -> dict:
    return json.loads((CASES / name).read_text(encoding="utf-8"))


def error_code(message: str) -> str:
    return message.split(":", 1)[0].strip()


def opts_for(case: dict) -> dict:
    """The manifest uses the JavaScript option names; this module uses Python's."""
    options = {}
    if "payTo" in case.get("opts", {}):
        options["pay_to"] = case["opts"]["payTo"]
    if "request" in case.get("opts", {}):
        options["request"] = case["opts"]["request"]
    return options


def tables(markdown: str) -> list[tuple[list[str], list[list[str]]]]:
    """Every GitHub table in a document: (header, rows)."""
    lines = markdown.splitlines()
    found: list[tuple[list[str], list[list[str]]]] = []
    for index, line in enumerate(lines[:-1]):
        if not line.strip().startswith("|"):
            continue
        separator = lines[index + 1].strip()
        if not set(separator) <= set("|-: "):
            continue
        header = cells(line)
        rows = []
        cursor = index + 2
        while cursor < len(lines) and lines[cursor].strip().startswith("|"):
            rows.append(cells(lines[cursor]))
            cursor += 1
        found.append((header, rows))
    return found


def cells(line: str) -> list[str]:
    return [cell.strip() for cell in line.strip().strip("|").split("|")]


def strip_ticks(text: str) -> str:
    return text.replace("`", "").strip()


class AttemptIdentityTests(unittest.TestCase):
    """§5.5.4: the mapping, as published."""

    def test_published_vectors_reproduce(self):
        self.assertGreaterEqual(len(IDENTITY["vectors"]), 3, "the corpus shrank")
        self.assertEqual(IDENTITY["spec"], ATTEMPT_IDENTITY_SPEC)
        self.assertEqual(tuple(IDENTITY["members"]), IDENTITY_MEMBERS)
        for vector in IDENTITY["vectors"]:
            preimage = attempt_identity_preimage(vector["request"])
            self.assertEqual(preimage, vector["preimage"], vector["label"])
            self.assertEqual(attempt_identity(vector["request"]), vector["digest"], vector["label"])

    def test_an_absent_query_is_an_empty_position_not_a_skipped_one(self):
        request = dict(IDENTITY["vectors"][0]["request"])
        without = dict(request)
        without.pop("query")
        empty = dict(request, query="")
        self.assertEqual(attempt_identity(without), attempt_identity(empty))
        self.assertNotEqual(attempt_identity(without), attempt_identity(request))

    def test_every_member_contributes_at_its_position(self):
        base = dict(IDENTITY["vectors"][0]["request"])
        baseline = attempt_identity(base)
        for member in IDENTITY_MEMBERS:
            mutated = dict(base)
            mutated[member] = (base[member] or "x") + "9"
            self.assertNotEqual(
                attempt_identity(mutated),
                baseline,
                f"{member} did not change the identity — it is not part of the preimage",
            )
        swapped = dict(base)
        swapped["method"], swapped["asset"] = base["asset"], base["method"]
        self.assertNotEqual(attempt_identity(swapped), baseline, "order is part of the mapping")

    def test_the_separator_is_refused_not_escaped(self):
        request = dict(IDENTITY["vectors"][0]["request"])
        request["path"] = "/search|x"
        with self.assertRaises(ValueError):
            attempt_identity(request)

    def test_a_missing_required_member_raises(self):
        request = dict(IDENTITY["vectors"][0]["request"])
        request.pop("payTo")
        with self.assertRaises(ValueError):
            attempt_identity(request)

    def test_a_claim_is_measured_against_the_request(self):
        vector = IDENTITY["vectors"][0]
        self.assertEqual(
            check_attempt_identity(vector["digest"], vector["request"])[1], "matches"
        )
        self.assertEqual(
            check_attempt_identity("sha256:" + "0" * 64, vector["request"])[1], "mismatch"
        )
        self.assertEqual(check_attempt_identity("nonsense", vector["request"])[1], "malformed")
        ok, code, _ = check_attempt_identity(vector["digest"], None)
        self.assertTrue(ok, "not measured is not a failure of the record")
        self.assertEqual(code, "not_measured")


class SpecTableTests(unittest.TestCase):
    """The published tables, compared with this implementation's tables."""

    def test_spec_5_5_2_table_is_what_python_enforces(self):
        table = next(
            rows for header, rows in tables(SPEC)
            if strip_ticks(header[0]) == "reason" and any("evidence_class" in h for h in header)
        )
        checked = 0
        for row in table:
            reason = strip_ticks(row[0])
            if not reason.isidentifier():
                continue  # "anything else" — the fail-closed row
            self.assertEqual(REASON_CEILING[reason], strip_ticks(row[1]), reason)
            checked += 1
        self.assertGreaterEqual(checked, 14)

    def test_extension_closed_set_matches(self):
        table = next(
            rows for header, rows in tables(EXTENSION)
            if strip_ticks(header[0]) == "reason" and "ceiling" in header[1].lower()
        )
        documented = {strip_ticks(row[0]) for row in table if strip_ticks(row[0]).isidentifier()}
        self.assertEqual(documented, set(REASON_CEILING))
        for row in table:
            reason = strip_ticks(row[0])
            if reason in REASON_CEILING:
                self.assertEqual(REASON_CEILING[reason], strip_ticks(row[1]), reason)

    def test_ceiling_is_monotone(self):
        # If a class is allowed, every weaker class is allowed and every stronger
        # one is refused. This is the shape of "ceiling", not an extra rule.
        from sycee_verify import within_ceiling

        for reason, ceiling in REASON_CEILING.items():
            cutoff = EVIDENCE_ORDER.index(ceiling)
            for index, evidence_class in enumerate(EVIDENCE_ORDER):
                self.assertEqual(
                    within_ceiling(evidence_class, reason),
                    index <= cutoff,
                    f"{reason} / {evidence_class}",
                )


class SharedCorpusTests(unittest.TestCase):
    """The same files the JavaScript suite reads, with hand-written verdicts."""

    def test_every_case_returns_the_recorded_verdict(self):
        for case in MANIFEST["cases"]:
            with self.subTest(case=case["file"]):
                report = verify_claim(load_case(case["file"]), **opts_for(case))
                expected = case["expect"]
                self.assertEqual(
                    report.valid,
                    expected["valid"],
                    f"{case['file']}: {case['why']}\n  {report.errors}",
                )
                codes = {error_code(error) for error in report.errors}
                for code in expected["codes"]:
                    self.assertIn(
                        code, codes, f"{case['file']}: expected {code}, got {sorted(codes)}"
                    )
                self.assertEqual(report.signature_trust, expected["signatureTrust"], case["file"])
                for measured in expected["notMeasured"]:
                    self.assertIn(measured, report.not_measured, case["file"])

    def test_the_corpus_has_both_outcomes(self):
        passing = sum(1 for case in MANIFEST["cases"] if case["expect"]["valid"])
        self.assertGreater(passing, 0)
        self.assertLess(passing, len(MANIFEST["cases"]))


class SettlementMatrixTests(unittest.TestCase):
    """§6.1.1: the pair, not either field alone.

    This test exists because a mutation survived without it. The JavaScript
    matrix test caught the reverted function; the Python copy went unnoticed,
    because the VSR vectors only contain `absent` + `delivered`. The suite was
    green about a rule it never exercised.
    """

    def test_every_published_pair_gets_the_published_verdict(self):
        from sycee_verify import settlement_consistency

        headers, rows = next(
            (header, rows) for header, rows in tables(SPEC)
            if any("pair" in cell for cell in header) and any("verdict" in cell for cell in header)
        )
        verdicts = {"ok": "ok", "incomplete": "incomplete", "contradiction": "contradiction", "warning only": "ok"}
        checked = 0
        for header, rows_ in [(headers, rows)]:
            for row in rows_:
                settlement, _, delivery = strip_ticks(row[0]).partition("+")
                if not delivery:
                    continue
                verdict = strip_ticks(row[1]).lower()
                if verdict not in verdicts:
                    continue
                for delivery_status in (part.strip() for part in delivery.split("/")):
                    actual = settlement_consistency(delivery_status, settlement.strip())
                    self.assertEqual(
                        actual,
                        verdicts[verdict],
                        f"{settlement.strip()} + {delivery_status}: table says {verdict}, code says {actual}",
                    )
                    checked += 1
        self.assertGreaterEqual(checked, 5, "the table parse lost rows")


class ReportShapeTests(unittest.TestCase):
    """Return shape is a contract, not a convenience.

    0.5.2: the JavaScript verifyClaim and verifyVSR omitted `signatureTrust` on
    some malformed-input paths, so a caller read `undefined` while this
    implementation returned "absent" for the same input. The Python side was
    already right because ClaimReport is a dataclass with defaults — these tests
    hold that property, so a future hand-built early return cannot regress it.
    """

    def test_every_malformed_input_carries_a_trust_verdict(self):
        for label, claim in [
            ("None", None),
            ("empty dict", {}),
            ("refusal is a string", {"refusal": "x"}),
            ("refusal is None", {"refusal": None}),
            ("not a mapping", 42),
        ]:
            with self.subTest(label):
                report = verify_claim(claim)
                self.assertFalse(report.valid)
                self.assertEqual(
                    report.signature_trust,
                    "absent",
                    f"verify_claim({label}) must report absent, it reported {report.signature_trust!r}",
                )

    def test_malformed_input_has_the_same_fields_as_a_valid_one(self):
        case = next(c for c in MANIFEST["cases"] if c["file"] == "valid-wrong-amount.json")
        good = verify_claim(load_case(case["file"]), **opts_for(case))
        bad = verify_claim(None)
        self.assertEqual(
            set(vars(good)),
            set(vars(bad)),
            "a malformed input must not return a narrower object than a valid one",
        )


class SignatureTrustTests(unittest.TestCase):
    """§7.3: checked against the record's own key is `not_pinned`, never `verified`."""

    def setUp(self):
        self.case = next(c for c in MANIFEST["cases"] if c["file"] == "valid-wrong-amount.json")
        self.claim = load_case(self.case["file"])

    def test_unpinned_is_not_pinned(self):
        report = verify_claim(self.claim, **opts_for(self.case))
        self.assertTrue(report.valid)
        self.assertEqual(report.signature_trust, "not_pinned")
        self.assertIn("signature_signer_pinned", report.not_measured)

    def test_pinning_the_expected_key_reports_verified(self):
        report = verify_claim(
            self.claim, signing_public_key=MANIFEST["signer"], **opts_for(self.case)
        )
        self.assertTrue(report.valid)
        self.assertEqual(report.signature_trust, "verified")

    def test_pinning_another_key_fails(self):
        report = verify_claim(
            self.claim, signing_public_key=MANIFEST["otherPayee"], **opts_for(self.case)
        )
        self.assertFalse(report.valid)
        self.assertIn("signer", report.error_codes())
        # 0.5.1: the error alone was not enough — a caller reading only the
        # trust verdict used to see `verified` here. The verdict must carry the
        # rejection, the same way the JavaScript verifier now reports it.
        self.assertEqual(report.signature_trust, "failed")


class CliTests(unittest.TestCase):
    """The CLI is a producer too; it gets the same pinned rule."""

    def run_cli(self, *args: str) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            [sys.executable, "-m", "sycee_verify", *args],
            cwd=str(REPO_ROOT),
            env={"PYTHONPATH": str(PYTHON_DIR), "PATH": "/usr/bin:/bin"},
            capture_output=True,
            text=True,
            check=False,
        )

    def test_claim_mode_passes_the_valid_case(self):
        result = self.run_cli("--claim", str(CASES / "valid-wrong-amount.json"))
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("signature=not_pinned", result.stdout)

    def test_require_pinned_turns_a_pass_into_a_failure(self):
        result = self.run_cli("--claim", "--require-pinned", str(CASES / "valid-wrong-amount.json"))
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)

    def test_claim_mode_fails_the_overclaimed_case(self):
        result = self.run_cli("--claim", str(CASES / "ceiling-transfer-chain.json"))
        self.assertEqual(result.returncode, 1)
        self.assertIn("evidence_class", result.stdout)


class ExportsTests(unittest.TestCase):
    """Exports the exit gate (conformance/exits) flags when no test names them."""

    def test_is_attempt_identity_accepts_only_sha256_hex(self):
        from sycee_verify.attempt_identity import is_attempt_identity

        self.assertTrue(is_attempt_identity("sha256:" + "a" * 64))
        self.assertFalse(is_attempt_identity("sha256:" + "g" * 64), "g is not hex")
        self.assertFalse(is_attempt_identity("sha256:" + "a" * 63), "too short")
        self.assertFalse(is_attempt_identity("sha1:" + "a" * 64), "wrong prefix")
        self.assertFalse(is_attempt_identity(123), "not a string")

    def test_ceiling_for_matches_the_published_spec_table(self):
        from sycee_verify import ceiling_for

        for reason, cls in REASON_CEILING.items():
            self.assertEqual(ceiling_for(reason), cls, reason)
        self.assertEqual(ceiling_for("no_such_reason"), "issuer_asserted")

    def test_decode_base64url_is_strict(self):
        import base64

        from sycee_verify.signing import SignatureError, decode_base64url

        raw = b"\x00\x01\x02"
        encoded = base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")
        self.assertEqual(decode_base64url(encoded), raw)
        with self.assertRaises(SignatureError):
            decode_base64url("not base64url!!!")


if __name__ == "__main__":
    unittest.main()
