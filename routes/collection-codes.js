const express = require('express');
const router = express.Router();
const { ALLOWED_GROUPS } = require('./collection-groupings');

module.exports = function(pool, TABLES, cache) {
  // GET /api/collection-codes
  router.get('/', async (req, res) => {
    const { libraryCode, includeCount, includeGroups } = req.query;
    const includeCountFlag = includeCount === 'true' || includeCount === '1' || includeCount === 'yes' || includeCount === 'on';
    const includeGroupsFlag = includeGroups === 'true' || includeGroups === '1' || includeGroups === 'yes' || includeGroups === 'on';
    const cacheKey = `collection-codes:${libraryCode || ''}:${includeCountFlag ? 'with-count' : 'plain'}:${includeGroupsFlag ? 'with-groups' : 'no-groups'}`;
    const cached = cache.get(cacheKey);
    if (cached) {
      return res.json(cached);
    }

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

    try {
      let query;
      let params = [];

      const normalizedLibraryCodes = libraryCode
        ? String(libraryCode)
            .split(',')
            .map(code => code.trim())
            .filter(Boolean)
        : [];

      if (libraryCode) {
        console.log(`Fetching collection codes for library: ${libraryCode}`);
        if (normalizedLibraryCodes.length > 1) {
          const placeholders = normalizedLibraryCodes.map((_, index) => `LOWER($${index + 1})`).join(', ');
          if (includeCountFlag) {
            query = `
              SELECT item_collection, COUNT(*)::int AS item_count
              FROM ${TABLES.SEARCHTABLE}
              WHERE LOWER(item_library_code) IN (${placeholders})
              GROUP BY item_collection
              ORDER BY item_collection
            `;
          } else {
            query = `
              SELECT DISTINCT item_collection 
              FROM ${TABLES.SEARCHTABLE}
              WHERE LOWER(item_library_code) IN (${placeholders})
              ORDER BY item_collection
            `;
          }
          params = normalizedLibraryCodes;
        } else if (normalizedLibraryCodes.length === 1) {
          if (includeCountFlag) {
            query = `
              SELECT item_collection, COUNT(*)::int AS item_count
              FROM ${TABLES.SEARCHTABLE}
              WHERE LOWER(item_library_code) = LOWER($1)
              GROUP BY item_collection
              ORDER BY item_collection
            `;
          } else {
            query = `
              SELECT DISTINCT item_collection 
              FROM ${TABLES.SEARCHTABLE}
              WHERE LOWER(item_library_code) = LOWER($1)
              ORDER BY item_collection
            `;
          }
          params = [normalizedLibraryCodes[0]];
        }
      } else {
        console.log('Fetching all unique collection codes from the database...');
        if (includeCountFlag) {
          query = `
            SELECT item_collection, COUNT(*)::int AS item_count
            FROM ${TABLES.SEARCHTABLE}
            GROUP BY item_collection
            ORDER BY item_collection
          `;
        } else {
          query = `
            SELECT DISTINCT item_collection 
            FROM ${TABLES.SEARCHTABLE}
            ORDER BY item_collection
          `;
        }
      }

      const result = await pool.query(query, params);
      const collectionCodes = includeCountFlag
        ? result.rows.map(row => [row.item_collection, row.item_count])
        : result.rows.map(row => row.item_collection);

      let responsePayload = collectionCodes;

      if (includeGroupsFlag) {
        const groupQuery = libraryCode
          ? normalizedLibraryCodes.length > 1
            ? `
              SELECT COALESCE(cg.collection_group, 'Uncategorized') AS group_name, COUNT(DISTINCT s.item_barcode)::int AS item_count
              FROM ${TABLES.SEARCHTABLE} s
              LEFT JOIN collection_groupings cg ON LOWER(TRIM(s.item_collection)) = LOWER(TRIM(cg.collection_name))
              WHERE LOWER(s.item_library_code) IN (${normalizedLibraryCodes.map((_, index) => `LOWER($${index + 1})`).join(', ')})
              GROUP BY group_name
              ORDER BY group_name
            `
            : `
              SELECT COALESCE(cg.collection_group, 'Uncategorized') AS group_name, COUNT(DISTINCT s.item_barcode)::int AS item_count
              FROM ${TABLES.SEARCHTABLE} s
              LEFT JOIN collection_groupings cg ON LOWER(TRIM(s.item_collection)) = LOWER(TRIM(cg.collection_name))
              WHERE LOWER(s.item_library_code) = LOWER($1)
              GROUP BY group_name
              ORDER BY group_name
            `
          : `
            SELECT COALESCE(cg.collection_group, 'Uncategorized') AS group_name, COUNT(DISTINCT s.item_barcode)::int AS item_count
            FROM ${TABLES.SEARCHTABLE} s
            LEFT JOIN collection_groupings cg ON LOWER(TRIM(s.item_collection)) = LOWER(TRIM(cg.collection_name))
            GROUP BY group_name
            ORDER BY group_name
          `;

        const groupParams = libraryCode && normalizedLibraryCodes.length > 0
          ? normalizedLibraryCodes.length > 1
            ? normalizedLibraryCodes
            : [normalizedLibraryCodes[0]]
          : [];

        const groupResult = await pool.query(groupQuery, groupParams);
        const countByGroup = new Map(groupResult.rows.map(row => [row.group_name, row.item_count]));

        // Always include the fixed groups (even with zero items) so callers get a stable shape.
        const groups = ALLOWED_GROUPS.map(group => [group, countByGroup.get(group) || 0]);
        if (countByGroup.has('Uncategorized')) {
          groups.push(['Uncategorized', countByGroup.get('Uncategorized')]);
        }

        responsePayload = { collections: collectionCodes, groups };
      }

      cache.set(cacheKey, responsePayload, 1800); // cache 30 minutes
      res.status(200).json(responsePayload);
    } catch (err) {
      console.error('PostgreSQL error:', err);
      res.status(500).json({
        error: 'Failed to fetch collection codes',
        details: err.message,
        code: err.code || 'UNKNOWN',
      });
    }
  });

  return router;
};
