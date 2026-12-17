-- Book titles can be longer than 255 characters (one reached 355), so these columns become unbounded TEXT.
ALTER TABLE cropdata
  ALTER COLUMN title TYPE TEXT,
  ALTER COLUMN catalog_title TYPE TEXT;
