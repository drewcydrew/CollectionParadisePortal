-- ============================================================================
-- Indexes for spreadsheet exports (POST /api/export-items-by-barcodes)
-- Created: 2026-12-11
-- ============================================================================
-- Each export request looks up up to 5,000 barcodes with
--   WHERE book.item_barcode = ANY($1)                    (bookdatadev)
-- and, for every row found, the first ISBN with
--   WHERE item_barcode = book.item_barcode AND bib_marc_isbn IS NOT NULL   (isbndata)
-- Without an index on item_barcode in both tables, each request scans them in full.
--
-- STEP 1: check what already exists. A primary key or unique constraint on item_barcode
-- already counts as an index; if one is listed, skip that table's CREATE below.
-- ============================================================================

SELECT tablename, indexname, indexdef
FROM pg_indexes
WHERE tablename IN ('bookdatadev', 'isbndata')
  AND indexdef ILIKE '%item_barcode%';

-- Optional: confirm what the planner does for one batch (replace the sample barcodes).
-- EXPLAIN ANALYZE
-- SELECT book.*, isbn.bib_marc_isbn AS isbn
-- FROM bookdatadev book
-- LEFT JOIN LATERAL (
--   SELECT bib_marc_isbn FROM isbndata
--   WHERE item_barcode = book.item_barcode AND bib_marc_isbn IS NOT NULL
--   LIMIT 1
-- ) isbn ON TRUE
-- WHERE book.item_barcode = ANY(ARRAY['<barcode 1>', '<barcode 2>']::text[]);

-- ============================================================================
-- STEP 2: create the missing indexes.
-- CONCURRENTLY builds the index without blocking writes (data syncs keep working), but it
-- cannot run inside a transaction: run each statement on its own, not in a BEGIN block.
-- If a build is interrupted it leaves an INVALID index: DROP INDEX CONCURRENTLY it and rerun.
-- ============================================================================

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_bookdatadev_item_barcode
ON bookdatadev (item_barcode);

-- A plain index (not partial) so other ISBN-by-barcode lookups, e.g. /resultsaggregated, use it too.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_isbndata_item_barcode
ON isbndata (item_barcode);
