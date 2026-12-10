// routes/reading-programs.js
// CRUD for the programs table
// (columns: id SERIAL PRIMARY KEY, name TEXT, description TEXT, goal INTEGER)

const express = require('express');

module.exports = function (pool, TABLES, cache) {
  const router = express.Router();
  const CACHE_VERSION = 'v1';

  function allCacheKey() {
    return `reading-programs:all:${CACHE_VERSION}`;
  }

  function rowCacheKey(id) {
    return `reading-programs:row:${CACHE_VERSION}:${id}`;
  }

  function invalidateCache(cacheInstance, id) {
    cacheInstance.del(allCacheKey());
    if (id) cacheInstance.del(rowCacheKey(id));
  }

  function parseIdParam(rawId) {
    const parsed = Number.parseInt(rawId, 10);
    if (!Number.isInteger(parsed) || parsed <= 0) {
      return { error: 'id must be a positive integer' };
    }
    return { value: parsed };
  }

  function normalizeRequiredText(value, fieldName) {
    if (typeof value !== 'string' || !value.trim()) {
      return { error: `${fieldName} is required` };
    }
    return { value: value.trim() };
  }

  function normalizeNullableOptionalText(value, fieldName) {
    if (value === undefined) return { value: undefined };
    if (value === null) return { value: null };
    if (typeof value !== 'string' || !value.trim()) {
      return { error: `${fieldName} must be a non-empty string or null` };
    }
    return { value: value.trim() };
  }

  function normalizeNullableOptionalInteger(value, fieldName) {
    if (value === undefined) return { value: undefined };
    if (value === null) return { value: null };

    if (typeof value === 'number') {
      if (!Number.isInteger(value)) {
        return { error: `${fieldName} must be an integer or null` };
      }
      return { value };
    }

    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (!trimmed) {
        return { error: `${fieldName} must be an integer or null` };
      }
      if (!/^-?\d+$/.test(trimmed)) {
        return { error: `${fieldName} must be an integer or null` };
      }
      return { value: Number.parseInt(trimmed, 10) };
    }

    return { error: `${fieldName} must be an integer or null` };
  }

  // GET /api/reading-programs
  // Returns all rows in a stable order.
  router.get('/', async (req, res) => {
    const cacheKey = allCacheKey();
    const cached = cache.get(cacheKey);
    if (cached) {
      return res.json({ rows: cached, total: cached.length, cached: true });
    }

    try {
      const result = await pool.query(
        `SELECT id, name, description, goal
           FROM programs
          ORDER BY name ASC, id ASC`
      );

      const rows = result.rows;
      cache.set(cacheKey, rows, 300);
      return res.json({ rows, total: rows.length });
    } catch (err) {
      console.error('reading-programs GET / error:', err);
      return res.status(500).json({ error: 'Database error', detail: err.message });
    }
  });

  // GET /api/reading-programs/:id
  // Returns a single row by integer primary key id.
  router.get('/:id', async (req, res) => {
    const parsedId = parseIdParam(req.params.id);
    if (parsedId.error) return res.status(400).json({ error: parsedId.error });

    const id = parsedId.value;
    const cacheKey = rowCacheKey(id);
    const cached = cache.get(cacheKey);
    if (cached) {
      return res.json({ row: cached, cached: true });
    }

    try {
      const result = await pool.query(
        `SELECT id, name, description, goal
           FROM programs
          WHERE id = $1`,
        [id]
      );

      if (result.rows.length === 0) {
        return res.status(404).json({ error: 'Row not found' });
      }

      const row = result.rows[0];
      cache.set(cacheKey, row, 300);
      return res.json({ row });
    } catch (err) {
      console.error('reading-programs GET /:id error:', err);
      return res.status(500).json({ error: 'Database error', detail: err.message });
    }
  });

  // POST /api/reading-programs
  // Insert a row { name, description?, goal? }
  router.post('/', async (req, res) => {
    const { name, description, goal } = req.body || {};

    const cleanName = normalizeRequiredText(name, 'name');
    if (cleanName.error) return res.status(400).json({ error: cleanName.error });

    const cleanDescription = normalizeNullableOptionalText(description, 'description');
    if (cleanDescription.error) return res.status(400).json({ error: cleanDescription.error });

    const cleanGoal = normalizeNullableOptionalInteger(goal, 'goal');
    if (cleanGoal.error) return res.status(400).json({ error: cleanGoal.error });

    try {
      const result = await pool.query(
        `INSERT INTO programs (name, description, goal)
         VALUES ($1, $2, $3)
         RETURNING id, name, description, goal`,
        [
          cleanName.value,
          cleanDescription.value ?? null,
          cleanGoal.value ?? null
        ]
      );

      const row = result.rows[0];
      invalidateCache(cache, row.id);
      return res.status(201).json({ row });
    } catch (err) {
      console.error('reading-programs POST / error:', err);
      return res.status(500).json({ error: 'Database error', detail: err.message });
    }
  });

  // PUT /api/reading-programs/:id
  // Partial update by integer primary key id.
  router.put('/:id', async (req, res) => {
    const parsedId = parseIdParam(req.params.id);
    if (parsedId.error) return res.status(400).json({ error: parsedId.error });

    const { name, description, goal } = req.body || {};

    const nextName = normalizeNullableOptionalText(name, 'name');
    if (nextName.error) return res.status(400).json({ error: nextName.error });

    const nextDescription = normalizeNullableOptionalText(description, 'description');
    if (nextDescription.error) return res.status(400).json({ error: nextDescription.error });

    const nextGoal = normalizeNullableOptionalInteger(goal, 'goal');
    if (nextGoal.error) return res.status(400).json({ error: nextGoal.error });

    const hasName = nextName.value !== undefined;
    const hasDescription = nextDescription.value !== undefined;
    const hasGoal = nextGoal.value !== undefined;

    if (!hasName && !hasDescription && !hasGoal) {
      return res.status(400).json({ error: 'At least one field is required: name, description, goal' });
    }

    try {
      const result = await pool.query(
        `UPDATE programs
            SET name = CASE WHEN $2::boolean THEN $3::text ELSE name END,
                description = CASE WHEN $4::boolean THEN $5::text ELSE description END,
                goal = CASE WHEN $6::boolean THEN $7::integer ELSE goal END
          WHERE id = $1
         RETURNING id, name, description, goal`,
        [
          parsedId.value,
          hasName,
          nextName.value,
          hasDescription,
          nextDescription.value,
          hasGoal,
          nextGoal.value
        ]
      );

      if (result.rows.length === 0) {
        return res.status(404).json({ error: 'Row not found' });
      }

      const row = result.rows[0];
      invalidateCache(cache, row.id);
      return res.json({ row });
    } catch (err) {
      console.error('reading-programs PUT /:id error:', err);
      return res.status(500).json({ error: 'Database error', detail: err.message });
    }
  });

  // DELETE /api/reading-programs/:id
  // Delete one row by integer primary key id.
  router.delete('/:id', async (req, res) => {
    const parsedId = parseIdParam(req.params.id);
    if (parsedId.error) return res.status(400).json({ error: parsedId.error });

    try {
      const result = await pool.query(
        `DELETE FROM programs
          WHERE id = $1
         RETURNING id`,
        [parsedId.value]
      );

      if (result.rows.length === 0) {
        return res.status(404).json({ error: 'Row not found' });
      }

      invalidateCache(cache, result.rows[0].id);
      return res.json({ deleted: 1 });
    } catch (err) {
      console.error('reading-programs DELETE /:id error:', err);
      return res.status(500).json({ error: 'Database error', detail: err.message });
    }
  });

  return router;
};