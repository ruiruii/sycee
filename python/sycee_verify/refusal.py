"""Offline verification of a refusal claim (SPEC §5.5, §15).

Written from the specification, not ported from the JavaScript. The point of a
second implementation is that it can disagree; a port that mirrors the reference
line by line inherits its mistakes and proves nothing.

What this module enforces, each rule named where it lives:

* §5.5.2  evidence class is a **ceiling**. A reason may claim its class or
          lower, never higher. ``transfer_leg_failed`` is narrowed further by
          §15.5: its causal claim rests on a balance change no third party can
          attribute to one attempt, so it closes at ``issuer_asserted``.
* §5.5.3  the three repeat reasons each claim a settlement state; a row whose
          reason and settlement disagree is not a weaker claim, it is a
          different one.
* §5.5.5  a row never silently contradicts an earlier one: that rule belongs to
          the constructor and the ledger, not to a single claim. A verifier can
          only re-check what the row states.
* §5.5.6  the signing key is not the payee. When the payee is unknown this is
          ``not_measured`` — not passed.
* §15.4   a recorded leg and the settlement state describe one event.
* §7.3    a verifier that pins no key reports ``not_pinned``, never ``verified``.

``not_measured`` is always reported separately. A check that did not happen is
not a check that succeeded, and folding the two together is how a verifier ends
up certifying more than it looked at.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Mapping

from . import signing
from .attempt_identity import check_attempt_identity
from .canonical import CanonicalizationError, canonical_bytes

REFUSAL_SCHEMA_VERSION = "sycee/refusal/v0.2"

# Weakest to strongest. "Exceeds the ceiling" is a comparison in this order.
EVIDENCE_ORDER = (
    "issuer_asserted",
    "client_verifiable",
    "chain_verifiable",
    "independently_witnessed",
)

# §15.3's base ceiling: what the reason's own observation could support.
REASON_BASE_CEILING = {
    "invalid_signature": "client_verifiable",
    "wrong_amount": "client_verifiable",
    "wrong_recipient": "client_verifiable",
    "malformed_payload": "client_verifiable",
    "authorization_expired": "chain_verifiable",
    "authorization_not_yet_valid": "chain_verifiable",
    "insufficient_funds": "issuer_asserted",
    "duplicate_payment": "chain_verifiable",
    "nonce_already_used": "chain_verifiable",
    "transfer_leg_failed": "chain_verifiable",
    "facilitator_timeout": "issuer_asserted",
    "risk_policy_rejected": "issuer_asserted",
    "commercial_refusal": "issuer_asserted",
    "internal_error": "issuer_asserted",
    "replay_already_settled": "issuer_asserted",
    "replay_in_flight": "issuer_asserted",
    "could_not_compare": "issuer_asserted",
}

# Legs whose "executed" is a positive observation no third party can attribute.
_UNATTRIBUTABLE_LEGS = ("transfer",)

# §15.3: which legs a reason needs to have *run* for its claim to be true.
DEPENDS_ON_EXECUTED = {
    "transfer_leg_failed": ("authorization", "transfer"),
}


def _claimable_ceiling(reason: str) -> str:
    depended_on = DEPENDS_ON_EXECUTED.get(reason, ())
    if any(leg in _UNATTRIBUTABLE_LEGS for leg in depended_on):
        return "issuer_asserted"
    return REASON_BASE_CEILING.get(reason, "issuer_asserted")


# The table a row may actually claim — the column SPEC §5.5.2 publishes.
REASON_CEILING = {reason: _claimable_ceiling(reason) for reason in REASON_BASE_CEILING}

REFUSAL_REASONS = {
    "replay_already_settled": "an earlier presentation of this proof settled; this one is a repeat",
    "replay_in_flight": "another presentation of the same proof is not yet resolved",
    "could_not_compare": "the earlier attempt exists but its settlement state was unreadable",
    "invalid_signature": "the payment payload does not carry a valid authorization signature",
    "wrong_amount": "the authorized amount differs from the price",
    "wrong_recipient": "the authorized recipient is not this merchant",
    "malformed_payload": "the payment payload could not be decoded",
    "authorization_expired": "the authorization window has already closed",
    "authorization_not_yet_valid": "the authorization window has not opened yet",
    "insufficient_funds": "the payer balance does not cover the authorized amount",
    "duplicate_payment": "the proof being presented was settled on an earlier attempt",
    "nonce_already_used": "the authorization nonce was already consumed on chain",
    "transfer_leg_failed": "the authorization leg executed and the transfer leg did not, in the same attempt",
    "facilitator_timeout": "the facilitator did not answer within the request budget",
    "risk_policy_rejected": "the issuer declined for a policy it does not disclose",
    "commercial_refusal": "the issuer declined commercially; no technical cause",
    "internal_error": "the issuer failed internally and is not claiming a cause",
}

DECISIONS = ("accepted", "refused")
SETTLEMENT_STATES = ("not_submitted", "pending", "settled", "unknown")
LEG_STATUS = ("not_reached", "executed", "failed", "unknown")

# §5.5.3: a repeat reason claims a settlement state as part of what it says.
REASON_SETTLEMENT = {
    "replay_already_settled": ("settled",),
    "replay_in_flight": ("pending",),
    "could_not_compare": ("unknown",),
}

# §15.4, L6: what a recorded leg permits `settlement` to say.
LEG_SETTLEMENT = {
    "authorization": {
        "executed": ("not_submitted", "pending", "settled", "unknown"),
        "failed": ("not_submitted", "unknown"),
        "not_reached": ("not_submitted", "unknown"),
        "unknown": ("not_submitted", "pending", "unknown"),
    },
    "transfer": {
        "executed": ("settled", "pending"),
        "failed": ("not_submitted", "unknown"),
        "not_reached": ("not_submitted", "unknown"),
        "unknown": ("not_submitted", "pending", "unknown"),
    },
}

THE_UNATTRIBUTED_BALANCE = (
    "the ledger shows a balance moved, not which attempt moved it — the second leg "
    "of a split authorization has no per-attempt marker a third party can read, so a "
    "claim resting on it cannot be reproduced by anyone but the issuer"
)


@dataclass
class ClaimReport:
    valid: bool
    errors: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    not_measured: list[str] = field(default_factory=list)
    checks: dict[str, bool] = field(default_factory=dict)
    signature_trust: str = "absent"

    def error_codes(self) -> set[str]:
        return {error.split(":", 1)[0].strip() for error in self.errors}


def ceiling_for(reason: str) -> str:
    """The class a row may claim. Unknown reasons close at the weakest class."""
    return REASON_CEILING.get(reason, "issuer_asserted")


def reproducible_ceiling(reason: str, evidence_class: Any) -> tuple[bool, str, str, str]:
    """Can a third party reproduce the observation behind this class?

    Returns ``(ok, code, ceiling, detail)``. ``ceiling`` is returned on failure
    too, because the caller's message has to name the number that was breached.
    """
    ceiling = ceiling_for(reason)
    if evidence_class not in EVIDENCE_ORDER:
        return False, "unknown_evidence_class", ceiling, "evidence class is not in the enum"
    if EVIDENCE_ORDER.index(evidence_class) > EVIDENCE_ORDER.index(ceiling):
        if any(leg in _UNATTRIBUTABLE_LEGS for leg in DEPENDS_ON_EXECUTED.get(reason, ())):
            detail = (
                f"{evidence_class} exceeds a reproducible ceiling of {ceiling}: "
                f"{THE_UNATTRIBUTED_BALANCE}"
            )
            return False, "not_reproducible", ceiling, detail
        return (
            False,
            "evidence_above_ceiling",
            ceiling,
            f"{evidence_class} exceeds the ceiling for {reason} ({ceiling})",
        )
    return True, "within_ceiling", ceiling, ""


def within_ceiling(evidence_class: Any, reason: str) -> bool:
    return reproducible_ceiling(reason, evidence_class)[0]


def verify_claim(
    claim: Any,
    *,
    signing_public_key: str | None = None,
    pay_to: str | None = None,
    request: Mapping[str, str] | None = None,
) -> ClaimReport:
    """Verify one portable refusal claim offline.

    ``request`` is the set of ingress fields the identity was frozen from.
    Supplying it turns the recorded ``attempt_identity`` from a number into a
    checkable claim; omitting it produces ``not_measured``, never a pass.
    """
    errors: list[str] = []
    warnings: list[str] = []
    not_measured: list[str] = []
    checks: dict[str, bool] = {}

    if not isinstance(claim, Mapping):
        return ClaimReport(valid=False, errors=["claim: must be an object"])

    refusal = claim.get("refusal")
    if not isinstance(refusal, Mapping):
        return ClaimReport(valid=False, errors=["claim: missing refusal"])

    if refusal.get("schema_version") != REFUSAL_SCHEMA_VERSION:
        errors.append(
            f"schema_version: expected {REFUSAL_SCHEMA_VERSION}, got {refusal.get('schema_version')!r}"
        )

    # ---- signature (§7.3) ------------------------------------------------
    signer = refusal.get("signer") if isinstance(refusal.get("signer"), Mapping) else {}
    public_key = signer.get("public_key")
    signature_ok = False
    signature_trust = "absent"
    signature = claim.get("signature")
    if isinstance(signature, str) and signature:
        try:
            signature_ok = signing.verify(public_key, canonical_bytes(dict(refusal)), signature)
        except (signing.SignatureError, CanonicalizationError) as exc:
            errors.append(f"signature: {exc}")
        else:
            if not signature_ok:
                errors.append("signature: ed25519 verification failed")
    else:
        errors.append("signature: absent")
    checks["signature"] = signature_ok

    # A pinned key that did not sign is a rejection, not a weaker `verified`.
    # The pin check itself is recorded with the other errors below (§7.3), but
    # the verdict must carry it too: a caller reading only `signature_trust`
    # must not see `verified` for a claim signed by someone else. Same rule as
    # verify_claim in JavaScript (0.5.1).
    pin_mismatch = signing_public_key is not None and public_key != signing_public_key
    if signature_ok and not pin_mismatch:
        if signing_public_key is not None:
            signature_trust = "verified"
        else:
            signature_trust = "not_pinned"
            # The signer's identity was not compared to anything the verifier
            # brought with it. Same vocabulary as the JavaScript verifier, so a
            # caller reading both does not have to reconcile two lists.
            not_measured.append("signature_signer_pinned")
    elif signature:
        signature_trust = "failed"

    # ---- the claim the row makes ----------------------------------------
    decision = refusal.get("decision")
    if decision not in DECISIONS:
        errors.append(f"decision: must be {' | '.join(DECISIONS)}, got {decision!r}")

    if decision == "refused":
        reason = refusal.get("reason")
        if reason is None:
            errors.append("reason: required when decision = refused")
        elif reason not in REFUSAL_REASONS:
            errors.append(f"reason: unknown {reason!r}")
        else:
            ok, code, ceiling, detail = reproducible_ceiling(reason, refusal.get("evidence_class"))
            if not ok:
                errors.append(f"evidence_class: {detail}")
            checks["evidenceWithinCeiling"] = ok

    # ---- settlement and finality (§5.5.1, §5.5.3) -----------------------
    settlement = refusal.get("settlement")
    if settlement not in SETTLEMENT_STATES:
        errors.append(f"settlement: must be {' | '.join(SETTLEMENT_STATES)}, got {settlement!r}")
    final = refusal.get("final")
    if not isinstance(final, bool):
        errors.append("final: §5.5.1 types final as boolean")
    elif settlement == "pending" and final is True:
        errors.append(
            "finality_pending_is_not_final: settlement is pending, so the row cannot be final "
            "— the payment may still land"
        )
    checks["finality"] = not any(
        e.startswith(("final:", "finality_pending_is_not_final")) for e in errors
    )

    claimed_settlements = REASON_SETTLEMENT.get(refusal.get("reason"))
    if claimed_settlements is not None and settlement in SETTLEMENT_STATES:
        if settlement not in claimed_settlements:
            errors.append(
                f"settlement_contradicts_reason: {refusal.get('reason')} claims "
                f"{' | '.join(claimed_settlements)}, the row records {settlement}"
            )
        checks["settlementMatchesReason"] = settlement in claimed_settlements

    # ---- recorded legs (§15.4) ------------------------------------------
    legs = refusal.get("legs")
    if isinstance(legs, Mapping) and legs:
        leg_ok = True
        for leg in ("authorization", "transfer"):
            if leg not in legs:
                continue
            observed = legs[leg]
            if observed not in LEG_STATUS:
                errors.append(f"unknown_leg_status: {leg} = {observed!r}")
                leg_ok = False
                continue
            allowed = LEG_SETTLEMENT[leg][observed]
            if settlement in SETTLEMENT_STATES and settlement not in allowed:
                errors.append(
                    f"settlement_contradicts_leg: {leg} = {observed} and settlement = "
                    f"{settlement} describe different events; {observed} permits "
                    f"{' | '.join(allowed)}"
                )
                leg_ok = False
        checks["settlementMatchesLeg"] = leg_ok

    # ---- signer vs payee (§5.5.6) ---------------------------------------
    known_payee = pay_to if pay_to is not None else signer.get("pay_to")
    if not isinstance(public_key, str) or not public_key:
        errors.append("signer.public_key: required")
        checks["signingKeyDistinct"] = False
    elif known_payee is None:
        not_measured.append("signing_key_vs_payee")
        checks["signingKeyDistinct"] = False
        warnings.append(
            "signer vs payee: not measured — no payee was supplied, and an unmeasured "
            "comparison is not a passed one (§5.5.6)"
        )
    elif known_payee == public_key:
        errors.append("signing_key_is_payee: the key that signs records is the address funds are paid to")
        checks["signingKeyDistinct"] = False
    else:
        checks["signingKeyDistinct"] = True

    if pin_mismatch:
        errors.append(f"signer: public key does not match the pinned key {signing_public_key}")

    # ---- attempt identity (§5.5.4) --------------------------------------
    ok, code, detail = check_attempt_identity(refusal.get("attempt_identity"), request)
    if not ok:
        errors.append(f"attempt_identity: {code} — {detail}")
    if code == "not_measured":
        not_measured.append("attempt_identity_rederived")
    checks["attemptIdentityMatches"] = code == "matches"

    return ClaimReport(
        valid=not errors,
        errors=errors,
        warnings=warnings,
        not_measured=not_measured,
        checks=checks,
        signature_trust=signature_trust,
    )
