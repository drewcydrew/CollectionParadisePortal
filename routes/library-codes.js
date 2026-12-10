const express = require('express');
const router = express.Router();
const { resolveCollectionGroupNames, collectionGroupCacheKey } = require('./collection-group-resolver');

module.exports = function(pool, TABLES, cache) {
  // GET /api/library-codes
  router.get('/', async (req, res) => {
    const { includeCount, collectionGroup } = req.query;
    const includeCountFlag = includeCount === 'true' || includeCount === '1' || includeCount === 'yes' || includeCount === 'on';
    const cacheKey = `library-codes:${includeCountFlag ? 'with-count' : 'plain'}:${collectionGroupCacheKey(collectionGroup)}`;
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
      console.log('Fetching unique library codes from the database...');

      const collectionNames = await resolveCollectionGroupNames(pool, collectionGroup);
      const conditions = [];
      const params = [];
      if (collectionNames.length > 0) {
        conditions.push(`LOWER(item_collection) = ANY($1)`);
        params.push(collectionNames);
      }
      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

      let libraryCodes;

      if (includeCountFlag) {
        const query = `
          SELECT item_library_code, COUNT(*)::int AS item_count
          FROM ${TABLES.SEARCHTABLE}
          ${whereClause}
          GROUP BY item_library_code
          ORDER BY item_library_code
        `;

        const result = await pool.query(query, params);
        libraryCodes = result.rows.map(row => [row.item_library_code, row.item_count]);
      } else {
        const query = `
          SELECT DISTINCT item_library_code 
          FROM ${TABLES.SEARCHTABLE}
          ${whereClause}
          ORDER BY item_library_code
        `;

        const result = await pool.query(query, params);
        libraryCodes = result.rows.map(row => row.item_library_code);
      }

      const cacheTtl = collectionNames.length > 0 || collectionGroup ? 300 : 1800;
      cache.set(cacheKey, libraryCodes, cacheTtl);
      res.status(200).json(libraryCodes);
    } catch (err) {
      console.error('PostgreSQL error:', err);
      res.status(500).json({
        error: 'An error occurred while fetching library codes.',
        details: err.message,
        code: err.code || 'UNKNOWN',
      });
    }
  });

  return router;
};
