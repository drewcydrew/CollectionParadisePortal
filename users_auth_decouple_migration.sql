-- Users auth decoupling migration
-- Goal:
-- 1) Keep email as optional metadata
-- 2) Allow duplicate email values
-- 3) Stop requiring password_hash for new records during transition
-- 4) Support external auth identity mapping without writing provider UID into UUID users.id
--
-- Run in a maintenance window and review output before applying to production.

BEGIN;

-- Make sensitive/legacy auth columns optional for transition.
ALTER TABLE users
  ALTER COLUMN email DROP NOT NULL;

ALTER TABLE users
  ALTER COLUMN password_hash DROP NOT NULL;

-- Add external identity fields for deterministic provisioning/upsert.
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS auth_provider TEXT;

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS provider_uid TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_auth_provider_uid_unique
ON users(auth_provider, provider_uid)
WHERE provider_uid IS NOT NULL;

-- Drop unique constraints that enforce unique email values.
DO $$
DECLARE
  constraint_name text;
BEGIN
  FOR constraint_name IN
    SELECT con.conname
    FROM pg_constraint con
    JOIN pg_class rel ON rel.oid = con.conrelid
    JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
    JOIN unnest(con.conkey) WITH ORDINALITY AS cols(attnum, ord) ON true
    JOIN pg_attribute att ON att.attrelid = rel.oid AND att.attnum = cols.attnum
    WHERE con.contype = 'u'
      AND rel.relname = 'users'
      AND att.attname = 'email'
      AND cardinality(con.conkey) = 1
  LOOP
    EXECUTE format('ALTER TABLE users DROP CONSTRAINT %I', constraint_name);
  END LOOP;
END $$;

-- Drop unique indexes that enforce unique email values.
DO $$
DECLARE
  idx_name text;
BEGIN
  FOR idx_name IN
    SELECT cls.relname
    FROM pg_index idx
    JOIN pg_class cls ON cls.oid = idx.indexrelid
    JOIN pg_class tbl ON tbl.oid = idx.indrelid
    JOIN unnest(idx.indkey) WITH ORDINALITY AS cols(attnum, ord) ON true
    JOIN pg_attribute att ON att.attrelid = tbl.oid AND att.attnum = cols.attnum
    WHERE tbl.relname = 'users'
      AND idx.indisunique = true
      AND att.attname = 'email'
      AND idx.indnkeyatts = 1
  LOOP
    EXECUTE format('DROP INDEX IF EXISTS %I', idx_name);
  END LOOP;
END $$;

COMMIT;

-- Optional follow-up after legacy auth is fully removed:
-- ALTER TABLE users DROP COLUMN password_hash;
