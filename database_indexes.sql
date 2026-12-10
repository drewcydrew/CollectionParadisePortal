-- ============================================================================
-- Database Performance Indexes for Sync Optimization
-- Created: 2026-02-16
-- ============================================================================
-- These indexes optimize timestamp-based queries and filtered sync operations
-- that are used by the new delta sync endpoints.
-- 
-- Run these indexes on your PostgreSQL database to improve query performance.
-- ============================================================================

-- Index for ordering cropdata by last_edited timestamp
-- Used by: GET /api/cropdata with ORDER BY last_edited
-- Used by: GET /api/cropdata/checksums
-- Used by: Timestamp-based filtering (since parameter)
CREATE INDEX IF NOT EXISTS idx_cropdata_last_edited 
ON cropdata(last_edited);

-- Composite index for filtered queries on cropdata
-- Used by: GET /api/cropdata with crop_id filter and deleted filter
-- Used by: Sync operations that need to find active items in a crop
CREATE INDEX IF NOT EXISTS idx_cropdata_crop_deleted 
ON cropdata(crop_id, deleted);

-- Index for ordering crops by edited_date timestamp
-- Used by: GET /api/crops with ORDER BY edited_date
-- Used by: Timestamp-based sync checks (since parameter)
CREATE INDEX IF NOT EXISTS idx_crops_edited 
ON crops(edited_date);

-- Index for crops created_date (supports COALESCE(edited_date, created_date) >= ? for new crops)
-- Used by: GET /api/crops?since=... and GET /api/crops/sync-plan?since=...
CREATE INDEX IF NOT EXISTS idx_crops_created
ON crops(created_date);

-- Indexes for gardens timestamp columns
-- Used by: GET /api/gardens?since=... and GET /api/gardens/sync-plan?since=...
CREATE INDEX IF NOT EXISTS idx_gardens_edited 
ON gardens(edited_date);

CREATE INDEX IF NOT EXISTS idx_gardens_created
ON gardens(created_date);

-- Indexes for saved_cultivations timestamp columns
-- Used by: GET /api/cultivations?since=...
CREATE INDEX IF NOT EXISTS idx_cultivations_edited
ON saved_cultivations(edited_date);

CREATE INDEX IF NOT EXISTS idx_cultivations_created
ON saved_cultivations(created_date);

-- Indexes for tile_templates timestamp columns
-- Used by: GET /api/tile-templates?since=...
CREATE INDEX IF NOT EXISTS idx_tile_templates_edited
ON tile_templates(edited_date);

CREATE INDEX IF NOT EXISTS idx_tile_templates_created
ON tile_templates(created_date);

-- Note: Primary keys (crop_id, item_barcode) on cropdata are automatically indexed
-- Note: Primary key crop_id on crops is automatically indexed
-- Note: Primary key garden_id on gardens is automatically indexed

-- ============================================================================
-- Verification Queries
-- ============================================================================
-- Run these queries to verify indexes were created successfully:

-- Check cropdata indexes
-- SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'cropdata';

-- Check crops indexes
-- SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'crops';

-- Check gardens indexes
-- SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'gardens';

-- Check saved_cultivations indexes
-- SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'saved_cultivations';

-- Check tile_templates indexes
-- SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'tile_templates';

-- ============================================================================
-- Performance Impact
-- ============================================================================
-- Expected improvements:
-- - ORDER BY last_edited queries: ~50-80% faster
-- - Filtered queries (crop_id + deleted): ~40-60% faster
-- - Timestamp range queries (since parameter): ~70-90% faster
-- ============================================================================
