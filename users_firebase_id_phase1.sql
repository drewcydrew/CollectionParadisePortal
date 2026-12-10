-- Phase 1: Introduce firebase_id while preserving existing UUID primary key.
-- Safe additive migration for transitioning to Firebase UID identities.

BEGIN;

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS firebase_id TEXT;

-- Backfill from provider_uid (current source of Firebase UID).
UPDATE users
SET firebase_id = BTRIM(provider_uid)
WHERE (firebase_id IS NULL OR BTRIM(firebase_id) = '')
  AND provider_uid IS NOT NULL
  AND BTRIM(provider_uid) <> '';

-- Enforce uniqueness for non-null firebase identities.
CREATE UNIQUE INDEX IF NOT EXISTS users_firebase_id_unique_idx
ON users(firebase_id)
WHERE firebase_id IS NOT NULL;

COMMIT;

-- Run these checks before making firebase_id NOT NULL:
-- SELECT COUNT(*) AS missing_firebase_id FROM users WHERE firebase_id IS NULL OR BTRIM(firebase_id) = '';
-- SELECT firebase_id, COUNT(*) FROM users WHERE firebase_id IS NOT NULL GROUP BY firebase_id HAVING COUNT(*) > 1;

-- Optional after checks pass:
-- ALTER TABLE users ALTER COLUMN firebase_id SET NOT NULL;
