"""Independent Python verifier for SYCEE VSR envelopes.

Implements SPEC.md only: canonical JSON (§7.1), Ed25519 verification (§7.3),
and the field/semantic rules of §5.3, §5.6, §6 and §6.1. It does not sign,
and it does not import the JavaScript reference implementation.
"""

from .attempt_identity import (
    ATTEMPT_IDENTITY_SPEC,
    IDENTITY_MEMBERS,
    attempt_identity,
    attempt_identity_preimage,
    check_attempt_identity,
)
from .canonical import CanonicalizationError, canonical_bytes, canonical_json
from .refusal import (
    ClaimReport,
    EVIDENCE_ORDER,
    REASON_BASE_CEILING,
    REASON_CEILING,
    REFUSAL_REASONS,
    REFUSAL_SCHEMA_VERSION,
    ceiling_for,
    reproducible_ceiling,
    verify_claim,
    within_ceiling,
)
from .signing import BACKEND as ED25519_BACKEND
from .verify import (
    Issue,
    Report,
    SCHEMA_VERSION,
    settlement_consistency,
    verify_envelope,
)

__all__ = [
    "ATTEMPT_IDENTITY_SPEC",
    "CanonicalizationError",
    "ClaimReport",
    "ED25519_BACKEND",
    "EVIDENCE_ORDER",
    "IDENTITY_MEMBERS",
    "Issue",
    "REASON_BASE_CEILING",
    "REASON_CEILING",
    "REFUSAL_REASONS",
    "REFUSAL_SCHEMA_VERSION",
    "Report",
    "SCHEMA_VERSION",
    "attempt_identity",
    "attempt_identity_preimage",
    "canonical_bytes",
    "canonical_json",
    "ceiling_for",
    "check_attempt_identity",
    "reproducible_ceiling",
    "settlement_consistency",
    "verify_claim",
    "verify_envelope",
    "within_ceiling",
]

__version__ = "0.2.0"
