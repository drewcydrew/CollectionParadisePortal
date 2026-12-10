const express = require('express');
const router = express.Router();

module.exports = function(pool, TABLES, cache) {
  const cacheMiddleware = (duration) => {
    return (req, res, next) => {
      const key = `nucs:${req.originalUrl}`;
      const cachedResponse = cache.get(key);

      if (cachedResponse) {
        return res.json(cachedResponse);
      }

      const originalJson = res.json.bind(res);
      res.json = function(data) {
        if (res.statusCode === 200) {
          cache.set(key, data, duration);
        }

        return originalJson(data);
      };

      next();
    };
  };

  router.get('/', cacheMiddleware(1800), async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') {
      return res.status(200).end();
    }

    if (req.method !== 'GET') {
      return res.status(405).json({ error: 'Method Not Allowed' });
    }

    try {
      const query = `
        SELECT
          code,
          name,
          location,
          geocoded_location,
          address,
          latitude,
          longitude,
          geom,
          confidence,
          source,
          notes
        FROM ${TABLES.NUCS}
        ORDER BY code
      `;

      const result = await pool.query(query);
      return res.status(200).json(result.rows);
    } catch (err) {
      console.error('[nucs] PostgreSQL error:', err);
      return res.status(500).json({
        error: 'An error occurred while fetching nucs.',
        details: err.message,
      });
    }
  });

  router.get('/:code', cacheMiddleware(1800), async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') {
      return res.status(200).end();
    }

    if (req.method !== 'GET') {
      return res.status(405).json({ error: 'Method Not Allowed' });
    }

    const code = String(req.params.code || '').trim();
    if (!code) {
      return res.status(400).json({
        error: 'NUC code is required',
        example: '/api/nucs/BROAD',
      });
    }

    try {
      const query = `
        SELECT
          code,
          name,
          location,
          geocoded_location,
          address,
          latitude,
          longitude,
          geom,
          confidence,
          source,
          notes
        FROM ${TABLES.NUCS}
        WHERE code = $1
      `;

      const result = await pool.query(query, [code]);

      if (result.rows.length === 0) {
        return res.status(404).json({
          error: 'NUC not found',
          code,
        });
      }

      return res.status(200).json(result.rows[0]);
    } catch (err) {
      console.error('[nucs] PostgreSQL error:', err);
      return res.status(500).json({
        error: 'An error occurred while fetching the nuc.',
        details: err.message,
      });
    }
  });

  return router;
};