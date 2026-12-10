const express = require('express');
const router = express.Router();
const { resolveCollectionGroupNames, collectionGroupCacheKey } = require('./collection-group-resolver');

module.exports = function(pool, TABLES, cache) {
  // GET /api/geographic-locations
  // Returns all distinct non-null geography values from the library table.
  // Optional query params:
  //   ?libraryCode=CPL  — filter by item_library_code (partial, case-insensitive)
  //   ?collection=JF    — filter by item_collection (exact, case-insensitive)
  //   ?collectionGroup=Other — filter by fixed collection group(s); merged with ?collection
  router.get('/', async (req, res) => {
    const { libraryCode, collection, collectionGroup, itemType, itemTypes, includeCount } = req.query;
    const includeCountFlag = includeCount === 'true' || includeCount === '1' || includeCount === 'yes' || includeCount === 'on';

    const collectionKey = collection
      ? collection.split(',').map(c => c.trim()).filter(Boolean).sort().join(',')
      : '';
    // dedupes and merges the two accepted param names into one filter list
    const itemTypeValues = [...new Set(
      [
        ...(itemType ? String(itemType).split(',') : []),
        ...(itemTypes ? String(itemTypes).split(',') : [])
      ]
        .map(value => value.trim())
        .filter(Boolean)
    )];
    const itemTypeKey = itemTypeValues.length ? [...itemTypeValues].sort().join(',') : '';
    const cacheKey = `geo-locations-list:${libraryCode || ''}:${collectionKey}:${collectionGroupCacheKey(collectionGroup)}:${itemTypeKey}:${includeCountFlag ? 'with-count' : 'plain'}`;
    const cached = cache.get(cacheKey);
    if (cached) {
      return res.json(cached);
    }

    try {
      const conditions = [`geography IS NOT NULL`, `geography <> ''`];
      const params = [];
      let idx = 1;

      const normalizedLibraryCodes = libraryCode
        ? String(libraryCode)
            .split(',')
            .map(code => code.trim())
            .filter(Boolean)
        : [];

      if (libraryCode) {
        if (normalizedLibraryCodes.length > 1) {
          const placeholders = normalizedLibraryCodes.map((_, index) => `$${idx + index}`).join(', ');
          conditions.push(`item_library_code IN (${placeholders})`);
          params.push(...normalizedLibraryCodes);
          idx += normalizedLibraryCodes.length;
        } else if (normalizedLibraryCodes.length === 1) {
          conditions.push(`item_library_code ILIKE $${idx++}`);
          params.push(`%${normalizedLibraryCodes[0]}%`);
        }
      }

      const groupNames = await resolveCollectionGroupNames(pool, collectionGroup);
      const explicitCollections = collection ? collection.split(',').map(c => c.trim().toLowerCase()).filter(Boolean) : [];
      const combinedCollections = [...new Set([...explicitCollections, ...groupNames])];
      if (combinedCollections.length > 0) {
        conditions.push(`LOWER(item_collection) = ANY($${idx++})`);
        params.push(combinedCollections);
      }

      if (itemTypeValues.length === 1) {
        conditions.push(`LOWER(item_type) = LOWER($${idx++})`);
        params.push(itemTypeValues[0]);
      } else if (itemTypeValues.length > 1) {
        const itemTypePlaceholders = itemTypeValues.map(() => `$${idx++}`).join(', ');
        conditions.push(`LOWER(item_type) IN (${itemTypePlaceholders})`);
        params.push(...itemTypeValues.map(v => v.toLowerCase()));
      }

      let query;
      if (includeCountFlag) {
        query = `
          SELECT geography, COUNT(*)::int AS geography_count
          FROM ${TABLES.SEARCHTABLE}
          WHERE ${conditions.join(' AND ')}
          GROUP BY geography
          ORDER BY geography
        `;
      } else {
        query = `
          SELECT DISTINCT geography
          FROM ${TABLES.SEARCHTABLE}
          WHERE ${conditions.join(' AND ')}
          ORDER BY geography
        `;
      }

      const result = await pool.query(query, params);
      const locations = includeCountFlag
        ? result.rows.map(row => [row.geography, row.geography_count])
        : result.rows.map(row => row.geography);

      const cacheTtl = collectionGroup ? 300 : 1800;
      cache.set(cacheKey, locations, cacheTtl);
      return res.json(locations);
    } catch (err) {
      console.error('[geographic-locations] PostgreSQL error:', err);
      return res.status(500).json({
        error: 'Failed to fetch geographic locations',
        details: err.message,
      });
    }
  });

  return router;
};
