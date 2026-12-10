const express = require('express');
const router = express.Router();
const { resolveCollectionGroupNames, collectionGroupCacheKey } = require('./collection-group-resolver');

module.exports = function(pool, TABLES, cache) {
  // GET /api/item-types
  // Returns all distinct non-null item types from the library table.
  // Optional query params:
  //   ?libraryCode=CPL  — filter by item_library_code (partial, case-insensitive)
  //   ?collection=JF    — filter by item_collection (exact, case-insensitive)
  //   ?collectionGroup=Other — filter by fixed collection group(s); merged with ?collection
  router.get('/', async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') {
      res.status(200).end();
      return;
    }

    if (req.method !== 'GET') {
      res.status(405).json({ error: 'Method Not Allowed' });
      return;
    }

    const { libraryCode, collection, collectionGroup, includeCount } = req.query;

    const includeCountFlag = includeCount === 'true' || includeCount === '1' || includeCount === 'yes' || includeCount === 'on';

    const collectionKey = collection
      ? collection.split(',').map(c => c.trim()).filter(Boolean).sort().join(',')
      : '';
    const cacheKey = `item-types:${libraryCode || ''}:${collectionKey}:${collectionGroupCacheKey(collectionGroup)}:${includeCountFlag ? 'with-count' : 'plain'}`;
    const cached = cache.get(cacheKey);
    if (cached) {
      return res.json(cached);
    }

    try {
      const conditions = [`item_type IS NOT NULL`, `item_type <> ''`];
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

      let itemTypes;

      if (includeCountFlag) {
        const countQuery = `
          SELECT item_type, COUNT(*)::int AS item_count
          FROM ${TABLES.SEARCHTABLE}
          WHERE ${conditions.join(' AND ')}
          GROUP BY item_type
          ORDER BY item_type
        `;

        const result = await pool.query(countQuery, params);
        itemTypes = result.rows.map(row => [row.item_type, row.item_count]);
      } else {
        const query = `
          SELECT DISTINCT item_type
          FROM ${TABLES.SEARCHTABLE}
          WHERE ${conditions.join(' AND ')}
          ORDER BY item_type
        `;

        const result = await pool.query(query, params);
        itemTypes = result.rows.map(row => row.item_type);
      }

      const cacheTtl = collectionGroup ? 300 : 1800;
      cache.set(cacheKey, itemTypes, cacheTtl);
      return res.json(itemTypes);
    } catch (err) {
      console.error('[item-types] PostgreSQL error:', err);
      return res.status(500).json({
        error: 'Failed to fetch item types',
        details: err.message,
        code: err.code || 'UNKNOWN',
      });
    }
  });

  return router;
};
