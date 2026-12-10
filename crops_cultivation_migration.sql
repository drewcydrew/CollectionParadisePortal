-- Stores the criteria used to generate a crop so it can be refreshed later.
-- Opaque JSON; the server does not interpret it. Existing crops stay NULL.
ALTER TABLE crops
  ADD COLUMN IF NOT EXISTS cultivation JSONB NULL;
