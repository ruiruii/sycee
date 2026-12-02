"""Command-line entry point: ``python3 -m sycee_verify [files...]``.

With no arguments it verifies every vector in ``conformance/vectors`` next to
this repository, using ``manifest.json`` as the expected outcome. Explicit
file or directory arguments are accepted; directories are expanded to
``*.json`` (``manifest.json`` excluded).

``--claim`` switches to refusal claims (SPEC §5.5). ``--require-pinned`` turns a
signature checked against the key carried in the record into a failure: that
check establishes self-consistency, not who signed (§7.3).
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from .refusal import verify_claim
from .verify import verify_envelope

_REPO_ROOT = Path(__file__).resolve().parents[2]
_VECTOR_DIR = _REPO_ROOT / "conformance" / "vectors"


def _default_paths() -> list[Path]:
    directory = _VECTOR_DIR
    if not directory.is_dir():
        directory = Path.cwd() / "conformance" / "vectors"
    return _expand(directory)


def _expand(path: Path) -> list[Path]:
    if path.is_dir():
        return sorted(p for p in path.glob("*.json") if p.name != "manifest.json")
    return [path]


def _load_expectations(paths: list[Path]) -> dict[str, dict]:
    candidates = [_VECTOR_DIR / "manifest.json"]
    candidates += [p.resolve().parent / "manifest.json" for p in paths]
    for candidate in candidates:
        try:
            data = json.loads(candidate.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        return {Path(case["file"]).name: case for case in data.get("cases", [])}
    return {}


def _display(path: Path) -> str:
    try:
        return str(path.resolve().relative_to(Path.cwd()))
    except ValueError:
        return str(path)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="python3 -m sycee_verify",
        description="Verify SYCEE VSR envelopes offline (SPEC.md §7.3).",
    )
    parser.add_argument(
        "paths",
        nargs="*",
        help="VSR envelope files or directories (default: conformance/vectors)",
    )
    parser.add_argument(
        "--signing-key",
        dest="signing_key",
        default=None,
        help=(
            "pin the signer's public key (ed25519:<base64url>). Without it the signature is "
            "checked against the key inside the record, which proves self-consistency only (§5.5.7)"
        ),
    )
    parser.add_argument(
        "--require-pinned",
        dest="require_pinned",
        action="store_true",
        help=(
            "exit non-zero when the signature was checked against the key carried in the record; "
            "that run established nothing about who signed (§7.3)"
        ),
    )
    parser.add_argument(
        "--json",
        dest="json_output",
        action="store_true",
        help="machine-readable output, one JSON object per file",
    )
    parser.add_argument(
        "--claim",
        action="store_true",
        help="verify refusal claims (SPEC §5.5) instead of VSR envelopes",
    )
    parser.add_argument(
        "--pay-to",
        dest="pay_to",
        default=None,
        help="the payee address, to check it is not the signing key (§5.5.6)",
    )
    parser.add_argument(
        "--request",
        dest="request",
        default=None,
        help="JSON file of the ingress request fields, to re-derive the attempt identity (§5.5.4)",
    )
    args = parser.parse_args(argv)

    paths: list[Path] = []
    for raw in args.paths or [None]:
        if raw is None:
            paths.extend(_default_paths())
        else:
            # `conformance/vectors/*.json` includes manifest.json; it is
            # metadata, not an envelope, so drop it silently.
            paths.extend(p for p in _expand(Path(raw)) if p.name != "manifest.json")
    if not paths:
        print("FAIL  no input files", file=sys.stderr)
        return 1

    if args.claim:
        request = None
        if args.request:
            try:
                request = json.loads(Path(args.request).read_text(encoding="utf-8"))
            except (OSError, ValueError) as exc:
                print(f"FAIL  cannot read --request: {exc}", file=sys.stderr)
                return 2
        passed = 0
        for path in paths:
            try:
                claim = json.loads(path.read_text(encoding="utf-8"))
            except (OSError, ValueError) as exc:
                print(f"FAIL  {_display(path)}")
                print(f"      load: {exc}")
                continue
            report = verify_claim(
                claim,
                signing_public_key=args.signing_key,
                pay_to=args.pay_to,
                request=request,
            )
            ok = report.valid
            if ok and args.require_pinned and report.signature_trust != "verified":
                ok = False
            passed += int(ok)
            if args.json_output:
                print(json.dumps({
                    "file": path.name,
                    "valid": report.valid,
                    "ok": ok,
                    "signature_trust": report.signature_trust,
                    "errors": report.errors,
                    "not_measured": report.not_measured,
                }))
                continue
            print(f"{'PASS' if ok else 'FAIL'}  {_display(path)}  signature={report.signature_trust}")
            for error in report.errors:
                print(f"      {error}")
            for measured in report.not_measured:
                print(f"      not measured: {measured}")
        if not args.json_output:
            print(f"{passed}/{len(paths)} claim(s) passed")
        return 0 if passed == len(paths) else 1

    expectations = _load_expectations(paths)
    passed = 0

    for path in paths:
        name = path.name
        try:
            envelope = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError) as exc:
            print(f"FAIL  {_display(path)}  level=invalid")
            print(f"      load: {exc}")
            continue

        report = verify_envelope(envelope, signing_public_key=args.signing_key)
        expected = expectations.get(name)
        if expected is None:
            ok = report.accepted
        else:
            ok = (
                report.level == expected.get("level")
                and report.schema_valid == expected.get("schemaValid")
                and report.signature_valid == expected.get("signatureValid")
            )
        if ok and args.require_pinned and report.signature_trust != "verified":
            ok = False
            print(f"      not pinned: signature_trust={report.signature_trust}, and --require-pinned is set")
        passed += int(ok)
        status = "PASS" if ok else "FAIL"
        print(f"{status}  {_display(path)}  level={report.level}")
        if not ok and expected is not None:
            print(
                "      expected "
                f"level={expected.get('level')} "
                f"schema={str(expected.get('schemaValid')).lower()} "
                f"signature={str(expected.get('signatureValid')).lower()}"
            )
        if not ok or expected is None:
            for issue in report.schema_errors:
                print(f"      schema:   [{issue.code}] {issue}")
            for issue in report.errors:
                print(f"      semantic: [{issue.code}] {issue}")

    total = len(paths)
    print(f"{passed}/{total} case(s) passed")
    return 0 if passed == total else 1


if __name__ == "__main__":
    raise SystemExit(main())
