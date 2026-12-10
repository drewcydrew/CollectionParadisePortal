// routes/collection-groupings.js
// CRUD for the collection_groupings table (columns: id SERIAL PK, collection_group VARCHAR, collection_name VARCHAR)
// Group names are a fixed set; only collection_name rows within a group can be added/removed.

const express = require('express');

const ALLOWED_GROUPS = [
  'All Adult Fiction Collections',
  'All Adult Non-Fiction Collections',
  'All Junior Collections',
  'All Language Collections',
  'All Teen Collections',
  'Other'
];

const CACHE_KEY = 'collection-groupings:list';

module.exports = function (pool, TABLES, cache) {
  const router = express.Router();

  function normalizeName(value) {
    if (value === undefined || value === null) return '';
    return String(value).trim();
  }

  // ── GET /api/collection-groupings
  // Returns the fixed group list plus all stored collection_name rows.
  router.get('/', async (req, res) => {
    const cached = cache.get(CACHE_KEY);
    if (cached) return res.json({ ...cached, cached: true });

    try {
      const result = await pool.query(
        `SELECT id, collection_group, collection_name
           FROM collection_groupings
          ORDER BY collection_group ASC, collection_name ASC`
      );
      const response = { groups: ALLOWED_GROUPS, rows: result.rows, total: result.rows.length };
      cache.set(CACHE_KEY, response, 300);
      return res.json(response);
    } catch (err) {
      console.error('collection-groupings GET / error:', err);
      return res.status(500).json({ error: 'Database error', detail: err.message });
    }
  });

  // ── POST /api/collection-groupings
  // Insert a single collection_name under a fixed collection_group.
  router.post('/', async (req, res) => {
    const { collection_group, collection_name } = req.body || {};
    const cleanGroup = normalizeName(collection_group);
    const cleanName = normalizeName(collection_name);

    if (!ALLOWED_GROUPS.includes(cleanGroup)) {
      return res.status(400).json({ error: 'collection_group must be one of the fixed group names' });
    }
    if (!cleanName) {
      return res.status(400).json({ error: 'collection_name is required' });
    }
    if (cleanName.length > 255) {
      return res.status(400).json({ error: 'collection_name too long (max 255)' });
    }

    try {
      const existing = await pool.query(
        `SELECT id FROM collection_groupings WHERE collection_group = $1 AND LOWER(TRIM(collection_name)) = LOWER(TRIM($2))`,
        [cleanGroup, cleanName]
      );
      if (existing.rows.length > 0) {
        return res.status(409).json({ error: 'This collection name already exists in the selected group' });
      }

      const result = await pool.query(
        `INSERT INTO collection_groupings (collection_group, collection_name) VALUES ($1, $2)
         RETURNING id, collection_group, collection_name`,
        [cleanGroup, cleanName]
      );
      cache.del(CACHE_KEY);
      return res.status(201).json({ row: result.rows[0] });
    } catch (err) {
      console.error('collection-groupings POST / error:', err);
      return res.status(500).json({ error: 'Database error', detail: err.message });
    }
  });

  // ── PATCH /api/collection-groupings/:id
  // Move a collection_name row to a different fixed group (drag-and-drop between groups).
  router.patch('/:id', async (req, res) => {
    const rowId = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(rowId) || rowId <= 0) {
      return res.status(400).json({ error: 'Valid row id is required' });
    }

    const cleanGroup = normalizeName((req.body || {}).collection_group);
    if (!ALLOWED_GROUPS.includes(cleanGroup)) {
      return res.status(400).json({ error: 'collection_group must be one of the fixed group names' });
    }

    try {
      const existing = await pool.query(
        `SELECT id, collection_name FROM collection_groupings WHERE id = $1`,
        [rowId]
      );
      if (existing.rows.length === 0) {
        return res.status(404).json({ error: 'Row not found' });
      }

      const conflict = await pool.query(
        `SELECT id FROM collection_groupings
          WHERE collection_group = $1 AND LOWER(TRIM(collection_name)) = LOWER(TRIM($2)) AND id <> $3`,
        [cleanGroup, existing.rows[0].collection_name, rowId]
      );
      if (conflict.rows.length > 0) {
        return res.status(409).json({ error: 'This collection name already exists in the target group' });
      }

      const result = await pool.query(
        `UPDATE collection_groupings SET collection_group = $1 WHERE id = $2
         RETURNING id, collection_group, collection_name`,
        [cleanGroup, rowId]
      );
      cache.del(CACHE_KEY);
      return res.json({ row: result.rows[0] });
    } catch (err) {
      console.error('collection-groupings PATCH /:id error:', err);
      return res.status(500).json({ error: 'Database error', detail: err.message });
    }
  });

  // ── DELETE /api/collection-groupings/:id
  router.delete('/:id', async (req, res) => {
    const rowId = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(rowId) || rowId <= 0) {
      return res.status(400).json({ error: 'Valid row id is required' });
    }

    try {
      const result = await pool.query(
        `DELETE FROM collection_groupings WHERE id = $1 RETURNING id`,
        [rowId]
      );
      if (result.rows.length === 0) {
        return res.status(404).json({ error: 'Row not found' });
      }
      cache.del(CACHE_KEY);
      return res.json({ deleted: 1 });
    } catch (err) {
      console.error('collection-groupings DELETE /:id error:', err);
      return res.status(500).json({ error: 'Database error', detail: err.message });
    }
  });

  return router;
};

// Exposed so other routes (e.g. collection-codes) can reuse the same fixed group list.
module.exports.ALLOWED_GROUPS = ALLOWED_GROUPS;
