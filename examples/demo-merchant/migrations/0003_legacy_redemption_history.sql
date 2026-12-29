-- Preserve incomplete legacy redemption history as an independent guard.
-- Stop existing writers before applying this migration. A proof redemption can
-- survive an interrupted request even when no attributable attempt was stored.
-- Do not infer an attempt identity or erase payment history. The marker is a
-- one-time offline snapshot, not recomputed on startup during normal traffic.
ALTER TABLE presentation_history ADD COLUMN legacy_redemption_count INTEGER NOT NULL DEFAULT 0 CHECK (legacy_redemption_count >= 0);
UPDATE presentation_history
SET legacy_redemption_count = (
  SELECT COUNT(*) FROM redemptions r
  WHERE r.count > (
    SELECT COUNT(*) FROM attempts a
    WHERE a.proof_hash = r.proof_hash
      AND a.attempt_identity IS NOT NULL AND a.presentation IS NOT NULL
  )
)
WHERE singleton = 1;
