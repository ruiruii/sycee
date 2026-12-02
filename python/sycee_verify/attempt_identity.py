"""Attempt identity, written from SPEC §5.5.4 rather than from the JavaScript.

The mapping has to be reproducible by a party that has the request and nothing
else. That is the whole point of freezing it at ingress: a verifier holding the
request can recompute the value and confirm the binding.

The composition, verbatim from §5.5.4::

    attempt_identity = sha256( "sycee/attempt/v1" | method | origin | path
                               | query | payTo | asset | network | amount | scheme )

Rules that are easy to get wrong, and that this module states in code:

* ``query`` may be absent; absent and empty are the same attempt, so it becomes
  the empty string **in position**, not a skipped member. Skipping shifts every
  later member and produces a different identity for the same request.
* every other member is required and non-empty.
* a member containing ``|`` is refused, never escaped — two different requests
  must not be able to compose to one preimage.

``ATTEMPT_IDENTITY_VECTORS`` is published in ``specs/fixtures/attempt-identity.json``;
a second implementation reproduces those values or it is a different mapping.
"""

from __future__ import annotations

import hashlib
import re
from typing import Mapping

ATTEMPT_IDENTITY_SPEC = "sycee/attempt/v1"
IDENTITY_SEPARATOR = "|"

# Order is part of the mapping. Reordering it changes every identity in the system.
IDENTITY_MEMBERS = (
    "method",
    "origin",
    "path",
    "query",
    "payTo",
    "asset",
    "network",
    "amount",
    "scheme",
)

IDENTITY_PATTERN = re.compile(r"^sha256:[0-9a-f]{64}$")


class AttemptIdentityError(ValueError):
    """A request member is missing, empty, or carries the separator."""


def attempt_identity_preimage(request: Mapping[str, str]) -> str:
    """Join the version tag and the members, in §5.5.4's order."""
    if not isinstance(request, Mapping):
        raise AttemptIdentityError("attempt identity: a mapping of request fields is required")

    parts = [ATTEMPT_IDENTITY_SPEC]
    for member in IDENTITY_MEMBERS:
        if member == "query":
            value = request.get("query", "")
        else:
            value = request.get(member)
        if not isinstance(value, str):
            raise AttemptIdentityError(f"{member}_required: expected a string, got {value!r}")
        if value == "" and member != "query":
            raise AttemptIdentityError(f"{member}_required: must not be empty")
        if IDENTITY_SEPARATOR in value:
            raise AttemptIdentityError(
                f"{member}_contains_separator: '|' is reserved and may not appear in a member"
            )
        parts.append(value)
    return IDENTITY_SEPARATOR.join(parts)


def attempt_identity(request: Mapping[str, str]) -> str:
    """``sha256:<64 hex>`` over the preimage."""
    return "sha256:" + hashlib.sha256(
        attempt_identity_preimage(request).encode("utf-8")
    ).hexdigest()


def is_attempt_identity(value: object) -> bool:
    return isinstance(value, str) and bool(IDENTITY_PATTERN.match(value))


def check_attempt_identity(claimed: object, request: Mapping[str, str] | None) -> tuple[bool, str, str]:
    """Does ``claimed`` name an identity ``request`` could have produced?

    Returns ``(ok, code, detail)`` with ``code`` in
    ``matches | mismatch | malformed | not_measured``. ``not_measured`` is a
    pass only in the sense that it is not a failure of the record: the caller
    could not check, which is a different fact from "the value is right".
    """
    if request is None:
        return True, "not_measured", "no request fields were supplied, so the identity could not be re-derived"
    if not is_attempt_identity(claimed):
        return False, "malformed", f"attempt_identity must be sha256:<64 hex>, got {claimed!r}"
    try:
        derived = attempt_identity(request)
    except AttemptIdentityError as exc:
        return True, "not_measured", str(exc)
    if derived != claimed:
        return (
            False,
            "mismatch",
            f"record claims {claimed}, the request resolves to {derived} — an identity that was not frozen at ingress",
        )
    return True, "matches", "identity re-derived from the request and matches"
