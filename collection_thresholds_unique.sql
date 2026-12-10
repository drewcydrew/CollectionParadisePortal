BEGIN;

LOCK TABLE collection_thresholds IN SHARE ROW EXCLUSIVE MODE;

SELECT metric, collection, library, COUNT(*) AS duplicate_count
FROM collection_thresholds
GROUP BY metric, collection, library
HAVING COUNT(*) > 1;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM collection_thresholds
    GROUP BY metric, collection, library
    HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION 'Duplicate collection_thresholds combinations prevent adding uniqueness'
      USING HINT = 'Resolve the duplicate metric/collection/library rows reported by the preflight, then rerun this migration. No rows have been deleted.';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_index AS existing_index
    WHERE existing_index.indrelid = 'collection_thresholds'::regclass
      AND existing_index.indisunique
      AND existing_index.indisvalid
      AND existing_index.indisready
      AND existing_index.indimmediate
      AND existing_index.indnkeyatts = 3
      AND existing_index.indpred IS NULL
      AND existing_index.indexprs IS NULL
      AND (
        SELECT array_agg(attribute.attname::text ORDER BY attribute.attname::text)
        FROM unnest(existing_index.indkey) WITH ORDINALITY AS key_column(attnum, position)
        JOIN pg_attribute AS attribute
          ON attribute.attrelid = existing_index.indrelid
         AND attribute.attnum = key_column.attnum
        WHERE key_column.position <= existing_index.indnkeyatts
      ) = ARRAY['collection', 'library', 'metric']::text[]
  ) THEN
    CREATE UNIQUE INDEX collection_thresholds_metric_collection_library_uidx
      ON collection_thresholds (metric, collection, library);
  END IF;
END;
$$;

COMMIT;