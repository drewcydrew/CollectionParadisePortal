-- Phase: strict cutover of crops.created_by to Firebase UID
-- Goal: crops.created_by references users.firebase_id (not users.provider_uid)

BEGIN;

-- 1) Normalize whitespace-only values to NULL.
UPDATE crops
SET created_by = NULL
WHERE created_by IS NOT NULL
  AND BTRIM(created_by) = '';

-- 2) Best-effort mapping of legacy values to firebase_id.
--    a) Values that currently equal users.id (UUID text)
UPDATE crops c
SET created_by = u.firebase_id
FROM users u
WHERE c.created_by IS NOT NULL
  AND c.created_by = u.id::text
  AND u.firebase_id IS NOT NULL
  AND BTRIM(u.firebase_id) <> '';

--    b) Values that currently equal users.provider_uid
UPDATE crops c
SET created_by = u.firebase_id
FROM users u
WHERE c.created_by IS NOT NULL
  AND c.created_by = u.provider_uid
  AND u.firebase_id IS NOT NULL
  AND BTRIM(u.firebase_id) <> '';

-- 3) Strict cutover behavior:
--    Any remaining non-null owner that does not map to users.firebase_id is cleared.
UPDATE crops c
SET created_by = NULL
WHERE c.created_by IS NOT NULL
  AND NOT EXISTS (
    SELECT 1
    FROM users u
    WHERE u.firebase_id = c.created_by
  );

-- 4) Drop all FK constraints on crops.created_by (legacy and replacement-safe idempotency).
DO $$
DECLARE
  constraint_name text;
BEGIN
  FOR constraint_name IN
    SELECT con.conname
    FROM pg_constraint con
    JOIN pg_class rel ON rel.oid = con.conrelid
    JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
    JOIN unnest(con.conkey) AS key_col(attnum) ON true
    JOIN pg_attribute att ON att.attrelid = rel.oid AND att.attnum = key_col.attnum
    WHERE con.contype = 'f'
      AND nsp.nspname = 'public'
      AND rel.relname = 'crops'
      AND att.attname = 'created_by'
  LOOP
    EXECUTE format('ALTER TABLE public.crops DROP CONSTRAINT %I', constraint_name);
  END LOOP;
END $$;

-- 5) Add index for owner lookups.
CREATE INDEX IF NOT EXISTS idx_crops_created_by
ON public.crops(created_by);

-- 6) Add new FK to users.firebase_id.
ALTER TABLE public.crops
  ADD CONSTRAINT crops_created_by_firebase_fk
  FOREIGN KEY (created_by) REFERENCES public.users(firebase_id) NOT VALID;

ALTER TABLE public.crops
  VALIDATE CONSTRAINT crops_created_by_firebase_fk;

COMMIT;

-- Optional post-checks:
-- SELECT COUNT(*) AS unresolved_non_null
-- FROM crops c
-- WHERE c.created_by IS NOT NULL
--   AND NOT EXISTS (SELECT 1 FROM users u WHERE u.firebase_id = c.created_by);
--
-- SELECT conname, pg_get_constraintdef(oid)
-- FROM pg_constraint
-- WHERE conrelid = 'public.crops'::regclass
--   AND contype = 'f';
