const express = require('express');

module.exports = function(pool, TABLES, cache) {
  const router = express.Router();

  router.get('/', async (req, res) => {
    const { includeCount } = req.query;
    const includeCountFlag = includeCount === 'true' || includeCount === '1' || includeCount === 'yes' || includeCount === 'on';
    const cacheKey = `transaction-location-codes:${includeCountFlag ? 'with-count' : 'plain'}`;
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
      let locations;
      if (includeCountFlag) {
        const query = `
          SELECT
            TRIM(trans_stat_station_library) AS location,
            COUNT(*)::int AS checkout_count
          FROM transaction_history
          WHERE trans_stat_desc = 'Charge Item Part B'
            AND NULLIF(TRIM(trans_stat_station_library), '') IS NOT NULL
          GROUP BY TRIM(trans_stat_station_library)
          ORDER BY location
        `;

        const result = await pool.query(query);
        locations = result.rows.map(row => [row.location, row.checkout_count]);
      } else {
        const query = `
          SELECT DISTINCT TRIM(trans_stat_station_library) AS location
          FROM transaction_history
          WHERE NULLIF(TRIM(trans_stat_station_library), '') IS NOT NULL
          ORDER BY location
        `;

        const result = await pool.query(query);
        locations = result.rows.map(row => row.location);
      }

      cache.set(cacheKey, locations, 1800);
      return res.status(200).json(locations);
    } catch (err) {
      console.error('Transaction location codes lookup error:', err);
      return res.status(500).json({
        error: 'An error occurred while fetching transaction location codes.',
        details: err.message,
        code: err.code || 'UNKNOWN'
      });
    }
  });

  return router;
};
