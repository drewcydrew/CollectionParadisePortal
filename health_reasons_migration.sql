-- Stores a book's health reasons as a JSON array string (e.g. '["doa","age"]').
-- NULL means no reasons. Existing rows stay NULL.
ALTER TABLE cropdata
  ADD COLUMN IF NOT EXISTS health_reasons TEXT NULL;
