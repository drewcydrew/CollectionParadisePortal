-- Stores a book's title_checkout_history as opaque JSON (jsonb).
-- NULL means no value. Existing rows stay NULL.
ALTER TABLE cropdata
  ADD COLUMN IF NOT EXISTS title_checkout_history JSONB NULL;
