const express = require('express');

module.exports = function(pool, TABLES) {
  const router = express.Router();

  router.get('/', async (_req, res) => {
    try {
      const result = await pool.query(`
        SELECT DISTINCT ON (LOWER(TRIM(catalog_title)))
          TRIM(catalog_title) AS title,
          NULLIF(TRIM(item_barcode::text), '') AS barcode
        FROM ${TABLES.SEARCHTABLE}
        WHERE LOWER(TRIM(item_collection)) = LOWER($1)
          AND NULLIF(TRIM(catalog_title), '') IS NOT NULL
        ORDER BY LOWER(TRIM(catalog_title)), (NULLIF(TRIM(item_barcode::text), '') IS NULL), item_barcode::text
      `, ['BOOKCLUB']);

      res.status(200).json({ titles: result.rows });
    } catch (error) {
      console.error('Failed to load BOOKCLUB title catalogue:', error);
      res.status(500).json({ error: 'Unable to load BOOKCLUB titles.' });
    }
  });

  return router;
};
