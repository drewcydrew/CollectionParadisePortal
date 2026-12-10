-- Phase 1 for user_gardens + gardens Firebase identity rollout
-- Adds Firebase mirror columns, backfills from users mapping, and adds indexes/FKs.

BEGIN;

ALTER TABLE user_gardens
  ADD COLUMN IF NOT EXISTS user_firebase_id TEXT;

ALTER TABLE gardens
  ADD COLUMN IF NOT EXISTS created_by_firebase_id TEXT;

-- Backfill user_gardens.user_firebase_id from legacy UUID user_id mapping.
UPDATE user_gardens ug
SET user_firebase_id = u.firebase_id
FROM users u
WHERE ug.user_id = u.id
  AND (ug.user_firebase_id IS NULL OR BTRIM(ug.user_firebase_id) = '')
  AND u.firebase_id IS NOT NULL
  AND BTRIM(u.firebase_id) <> '';

-- Backfill gardens.created_by_firebase_id from legacy UUID created_by mapping.
UPDATE gardens g
SET created_by_firebase_id = u.firebase_id
FROM users u
WHERE g.created_by = u.id
  AND (g.created_by_firebase_id IS NULL OR BTRIM(g.created_by_firebase_id) = '')
  AND u.firebase_id IS NOT NULL
  AND BTRIM(u.firebase_id) <> '';

COMMIT;

-- Performance + dedupe indexes
CREATE INDEX IF NOT EXISTS idx_user_gardens_user_firebase_id
ON user_gardens(user_firebase_id);

CREATE INDEX IF NOT EXISTS idx_gardens_created_by_firebase_id
ON gardens(created_by_firebase_id);

-- Uniqueness per garden share in Firebase mode.
CREATE UNIQUE INDEX IF NOT EXISTS uq_user_gardens_garden_user_firebase
ON user_gardens(garden_id, user_firebase_id)
WHERE user_firebase_id IS NOT NULL;

-- Add FKs as NOT VALID first to avoid long blocking, then validate.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'user_gardens_user_firebase_fk'
  ) THEN
    ALTER TABLE user_gardens
    ADD CONSTRAINT user_gardens_user_firebase_fk
    FOREIGN KEY (user_firebase_id) REFERENCES users(firebase_id) NOT VALID;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'gardens_created_by_firebase_fk'
  ) THEN
    ALTER TABLE gardens
    ADD CONSTRAINT gardens_created_by_firebase_fk
    FOREIGN KEY (created_by_firebase_id) REFERENCES users(firebase_id) NOT VALID;
  END IF;
END $$;

ALTER TABLE user_gardens VALIDATE CONSTRAINT user_gardens_user_firebase_fk;
ALTER TABLE gardens VALIDATE CONSTRAINT gardens_created_by_firebase_fk;

-- Verification helpers
-- SELECT COUNT(*) AS ug_missing_firebase
-- FROM user_gardens
-- WHERE user_id IS NOT NULL
--   AND (user_firebase_id IS NULL OR BTRIM(user_firebase_id) = '');

-- SELECT COUNT(*) AS gardens_missing_firebase_owner
-- FROM gardens
-- WHERE created_by IS NOT NULL
--   AND (created_by_firebase_id IS NULL OR BTRIM(created_by_firebase_id) = '');

-- SELECT garden_id, user_firebase_id, COUNT(*)
-- FROM user_gardens
-- WHERE user_firebase_id IS NOT NULL
-- GROUP BY garden_id, user_firebase_id
-- HAVING COUNT(*) > 1;
