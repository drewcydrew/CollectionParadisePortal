// routes/collection-group-resolver.js
// Shared helper: resolve fixed collection_group name(s) into their mapped collection_name values.

async function resolveCollectionGroupNames(pool, collectionGroupParam) {
  if (!collectionGroupParam) return [];

  const groups = String(collectionGroupParam)
    .split(',')
    .map(g => g.trim())
    .filter(Boolean);

  if (groups.length === 0) return [];

  const result = await pool.query(
    `SELECT DISTINCT collection_name FROM collection_groupings WHERE collection_group = ANY($1)`,
    [groups]
  );

  return result.rows.map(row => String(row.collection_name).toLowerCase());
}

// Stable signature for cache keys, independent of param ordering/casing/whitespace.
function collectionGroupCacheKey(collectionGroupParam) {
  if (!collectionGroupParam) return '';
  return String(collectionGroupParam)
    .split(',')
    .map(g => g.trim())
    .filter(Boolean)
    .sort()
    .join(',');
}

module.exports = { resolveCollectionGroupNames, collectionGroupCacheKey };
