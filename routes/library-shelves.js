const express = require('express');
const router  = express.Router();

module.exports = function (pool, TABLES, cache) {

  // GET /api/library-shelves?library=<name>
  // Returns array of { groupName, label, rects } for the given library.
  router.get('/', async (req, res) => {
    const { library } = req.query;
    if (!library) {
      return res.status(400).json({ error: 'library query parameter is required' });
    }
    try {
      const result = await pool.query(
        `SELECT collection_group, shelves FROM "library-shelves" WHERE library = $1 ORDER BY collection_group`,
        [library]
      );
      const zones = result.rows.map((row) => {
        const sd = row.shelves;
        // Return whichever format is stored; frontend migrateZonesToV2 handles conversion
        if (sd.shelves) {
          return { groupName: row.collection_group, label: sd.label || row.collection_group, shelves: sd.shelves };
        }
        return { groupName: row.collection_group, label: sd.label || row.collection_group, rects: Array.isArray(sd.rects) ? sd.rects : [] };
      });
      return res.status(200).json(zones);
    } catch (err) {
      console.error('GET /api/library-shelves error:', err);
      return res.status(500).json({ error: 'Failed to fetch shelf zones', details: err.message });
    }
  });

  // POST /api/library-shelves
  // Body: { library: string, zones: [{ groupName, label, rects }] }
  // Replaces all zone rows for the library atomically.
  router.post('/', async (req, res) => {
    const { library, zones } = req.body;
    if (!library) {
      return res.status(400).json({ error: 'library is required' });
    }
    if (!Array.isArray(zones)) {
      return res.status(400).json({ error: 'zones must be an array' });
    }
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`DELETE FROM "library-shelves" WHERE library = $1`, [library]);
      for (const zone of zones) {
        if (!zone.groupName) continue;
        await client.query(
          `INSERT INTO "library-shelves" (library, collection_group, shelves) VALUES ($1, $2, $3)`,
          [library, zone.groupName, JSON.stringify({
            label:   zone.label || zone.groupName,
            // Store v2 shelves if present, otherwise old rects format
            ...(zone.shelves ? { shelves: zone.shelves } : { rects: zone.rects || [] }),
          })]
        );
      }
      await client.query('COMMIT');
      return res.status(200).json({ success: true, saved: zones.length });
    } catch (err) {
      await client.query('ROLLBACK');
      console.error('POST /api/library-shelves error:', err);
      return res.status(500).json({ error: 'Failed to save shelf zones', details: err.message });
    } finally {
      client.release();
    }
  });

  return router;
};
