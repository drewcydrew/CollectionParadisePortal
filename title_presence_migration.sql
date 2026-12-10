-- Stores a book's title_presence as opaque JSON (jsonb).
-- NULL means no value. Existing rows stay NULL.
-- If the column already exists as TEXT, convert it:
--   ALTER TABLE cropdata ALTER COLUMN title_presence TYPE JSONB USING title_presence::jsonb;
ALTER TABLE cropdata
  ADD COLUMN IF NOT EXISTS title_presence JSONB NULL;
