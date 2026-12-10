-- Tracks the latest successful dataset sync for lightweight modules.
CREATE TABLE IF NOT EXISTS dataset_sync_metadata (
  dataset_key TEXT PRIMARY KEY,
  last_updated TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  uploaded_by TEXT,
  record_count INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Seed canonical row for Subjects so read endpoints can always resolve quickly.
INSERT INTO dataset_sync_metadata (dataset_key, last_updated, uploaded_by, record_count, updated_at)
VALUES ('subjects', NOW(), NULL, 0, NOW())
ON CONFLICT (dataset_key) DO NOTHING;
