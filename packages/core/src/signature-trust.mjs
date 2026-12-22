/**
 * The one vocabulary for "what did the signature check actually establish".
 *
 * SPEC §7.3 puts this in a MUST: a verifier that pins no key "MUST report the
 * signature as `not_pinned`, not `verified`". §10 separates L1 ("signed by one
 * side", a property of the artifact) from whatever the verifier established, so
 * the two are reported separately and never collapsed.
 *
 * Three implementations previously spelled the same state three ways —
 * `verified_against_claim_key_only` in the CLI, `claim_key_only` in core and in
 * Python — so two records describing one fact could be compared only through a
 * translation table, and a caller could not tell `verified` from `not_pinned`
 * without reading each producer's source.
 *
 * Every producer imports from here. `signature-contract.test.mjs` fails the
 * build if a source file introduces a fourth spelling, so this list stays the
 * only place the vocabulary is written down.
 */

export const SIGNATURE_TRUST = Object.freeze({
  /** Checked against a key the caller supplied. The only value that says who signed. */
  VERIFIED: 'verified',
  /** Checked against the key carried in the record: self-consistency, not identity. */
  NOT_PINNED: 'not_pinned',
  /** Bytes changed after signing, or the record was signed by a key other than the pinned one. */
  FAILED: 'failed',
  /** Nothing to check. Telemetry, not a receipt. */
  ABSENT: 'absent',
});

export const SIGNATURE_TRUST_VALUES = Object.freeze(Object.values(SIGNATURE_TRUST));

/** True only for a value a check produced. */
export function isSignatureTrust(value) {
  return SIGNATURE_TRUST_VALUES.includes(value);
}

/**
 * What an unpinned check does and does not establish, in one sentence the CLI,
 * the library and the README all quote verbatim. Prose duplicated per producer
 * drifts the same way the vocabulary did.
 */
export const NOT_PINNED_WARNING =
  'signature: verified against the key in the record only — this proves the bytes were not '
  + 'altered since that key signed them, not that the key belongs to the claimed signer; '
  + 'pass signingPublicKey to verify who signed (§5.5.7)';
