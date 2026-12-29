/**
 * D1 / SQLite schema for the demo merchant.
 *
 * The same text is copied to migrations/0001_init.sql (wrangler applies that
 * file). A test asserts the two stay identical. Rows store proof hashes and
 * signed receipts only — never a payment payload, authorization, or raw proof.
 */
export const MIGRATION_SQL = `-- SYCEE demo merchant. Proof hashes and signed receipts only.
-- Do not add a column for a payment payload, authorization, or raw proof.

CREATE TABLE IF NOT EXISTS redemptions (
  proof_hash TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  resources TEXT NOT NULL,
  first_seen TEXT NOT NULL,
  -- How the redemption settled, so a repeat can be compared with it rather than
  -- assumed still in flight. NULL means "not known", which is not "not settled".
  settlement TEXT
);

CREATE TABLE IF NOT EXISTS attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  proof_hash TEXT NOT NULL,
  redeem_count INTEGER NOT NULL,
  decision TEXT NOT NULL,
  reason TEXT,
  settlement TEXT NOT NULL,
  delivery TEXT NOT NULL,
  traffic TEXT NOT NULL,
  at TEXT NOT NULL,
  receipt_json TEXT,
  trade_no TEXT,
  anchor_json TEXT
);

CREATE INDEX IF NOT EXISTS idx_attempts_proof ON attempts(proof_hash);
CREATE INDEX IF NOT EXISTS idx_attempts_at ON attempts(id);

CREATE TABLE IF NOT EXISTS agent_receipts (
  proof_hash TEXT PRIMARY KEY,
  consumed TEXT NOT NULL,
  agent_id TEXT,
  traffic TEXT NOT NULL,
  at TEXT NOT NULL,
  receipt_json TEXT NOT NULL,
  resource_id TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS rate_windows (
  bucket TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL
);
`;

// Kept separate from 0001 so existing deployments can apply only the new DDL.
// The same text is copied to migrations/0002_presentation_counters.sql.
export const PRESENTATION_MIGRATION_SQL = `-- Persist per-attempt presentation ordinals independently of proof redemptions.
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
`;

// Keep 0002 immutable; this migration also protects databases that already applied it.
export const REDEMPTION_HISTORY_MIGRATION_SQL = `-- Preserve incomplete legacy redemption history as an independent guard.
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
`;
