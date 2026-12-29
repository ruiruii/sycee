-- Persist per-attempt presentation ordinals independently of proof redemptions.
-- A legacy attempts row lacks a recoverable attempt identity on all paths.
-- Do not invent old ordinals: the store refuses to allocate if legacy history
-- exists until an operator establishes a fresh ledger epoch or reconciles it.
-- Stop old writers before migrating: an old worker could otherwise initiate a
-- paid request without reserving an ordinal. The allocator also checks for NULL
-- history at every reservation, including rows inserted after this migration.
CREATE TABLE IF NOT EXISTS presentation_counters (
  attempt_identity TEXT PRIMARY KEY,
  count INTEGER NOT NULL CHECK (count >= 1)
);

CREATE TABLE IF NOT EXISTS presentation_history (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  legacy_attempt_count INTEGER NOT NULL CHECK (legacy_attempt_count >= 0)
);

INSERT OR IGNORE INTO presentation_history (singleton, legacy_attempt_count)
SELECT 1, COUNT(*) FROM attempts;

-- New attempts retain their own allocated ordinals. Legacy rows remain NULL.
ALTER TABLE attempts ADD COLUMN attempt_identity TEXT;
ALTER TABLE attempts ADD COLUMN presentation INTEGER CHECK (presentation >= 1);
CREATE UNIQUE INDEX IF NOT EXISTS idx_attempts_presentation
ON attempts(attempt_identity, presentation)
WHERE attempt_identity IS NOT NULL AND presentation IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_attempts_unknown_presentation
ON attempts(id)
WHERE attempt_identity IS NULL OR presentation IS NULL;
