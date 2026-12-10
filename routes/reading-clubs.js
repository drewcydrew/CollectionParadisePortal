// routes/reading-clubs.js
// CRUD for the reading_clubs table
// (columns: name TEXT, location TEXT, currently_reading TEXT, description TEXT, meeting_date DATE)

const express = require('express');

module.exports = function (pool, TABLES, cache) {
  const router = express.Router();
  const CACHE_VERSION = 'v2';

  function allCacheKey() {
    return `reading-clubs:all:${CACHE_VERSION}`;
  }

  function rowCacheKey(id) {
    return `reading-clubs:row:${CACHE_VERSION}:${id}`;
  }

  function invalidateCache(cacheInstance, id) {
    cacheInstance.del(allCacheKey());
    if (id) cacheInstance.del(rowCacheKey(id));
  }

  function normalizeRequiredText(value, fieldName) {
    if (typeof value !== 'string' || !value.trim()) {
      return { error: `${fieldName} is required` };
    }
    return { value: value.trim() };
  }

  function normalizeOptionalText(value, fieldName) {
    if (value == null) return { value: undefined };
    if (typeof value !== 'string' || !value.trim()) {
      return { error: `${fieldName} must be a non-empty string` };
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

  function normalizeOptionalDate(value, fieldName) {
    if (value == null) return { value: undefined };
    if (typeof value !== 'string' || !value.trim()) {
      return { error: `${fieldName} must be a non-empty YYYY-MM-DD string` };
    }

    const trimmed = value.trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
      return { error: `${fieldName} must be in YYYY-MM-DD format` };
    }

    const parsed = new Date(`${trimmed}T00:00:00Z`);
    if (Number.isNaN(parsed.getTime())) {
      return { error: `${fieldName} must be a valid date` };
    }

    return { value: trimmed };
  }

  function normalizeNullableOptionalDate(value, fieldName) {
    if (value === undefined) return { value: undefined };
    if (value === null) return { value: null };
    return normalizeOptionalDate(value, fieldName);
  }

  function parseIdParam(rawId) {
    const parsed = Number.parseInt(rawId, 10);
    if (!Number.isInteger(parsed) || parsed <= 0) {
      return { error: 'id must be a positive integer' };
    }
    return { value: parsed };
  }

  // GET /api/reading-clubs
  // Returns all rows in a stable order
  router.get('/', async (req, res) => {
    const cacheKey = allCacheKey();
    const cached = cache.get(cacheKey);
    if (cached) {
      return res.json({ rows: cached, total: cached.length, cached: true });
    }

    try {
      const result = await pool.query(
        `SELECT id, name, location, currently_reading, description, meeting_date
           FROM reading_clubs
          ORDER BY name ASC, location ASC, currently_reading ASC, id ASC`
      );
      const rows = result.rows;
      cache.set(cacheKey, rows, 300);
      return res.json({ rows, total: rows.length });
    } catch (err) {
      console.error('reading-clubs GET / error:', err);
      return res.status(500).json({ error: 'Database error', detail: err.message });
    }
  });

  // GET /api/reading-clubs/:id
  // Returns a single row by integer primary key id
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
        `SELECT id, name, location, currently_reading, description, meeting_date
           FROM reading_clubs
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
      console.error('reading-clubs GET /:id error:', err);
      return res.status(500).json({ error: 'Database error', detail: err.message });
    }
  });

  // POST /api/reading-clubs
  // Insert a row { name, location, currently_reading, description?, meeting_date? }
  router.post('/', async (req, res) => {
    const { name, location, currently_reading, description, meeting_date } = req.body || {};

    const cleanName = normalizeRequiredText(name, 'name');
    if (cleanName.error) return res.status(400).json({ error: cleanName.error });

    const cleanLocation = normalizeRequiredText(location, 'location');
    if (cleanLocation.error) return res.status(400).json({ error: cleanLocation.error });

    const cleanCurrentlyReading = normalizeRequiredText(currently_reading, 'currently_reading');
    if (cleanCurrentlyReading.error) return res.status(400).json({ error: cleanCurrentlyReading.error });

    const cleanDescription = normalizeOptionalText(description, 'description');
    if (cleanDescription.error) return res.status(400).json({ error: cleanDescription.error });

    const cleanMeetingDate = normalizeOptionalDate(meeting_date, 'meeting_date');
    if (cleanMeetingDate.error) return res.status(400).json({ error: cleanMeetingDate.error });

    try {
      const result = await pool.query(
        `INSERT INTO reading_clubs (name, location, currently_reading, description, meeting_date)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, name, location, currently_reading, description, meeting_date`,
        [
          cleanName.value,
          cleanLocation.value,
          cleanCurrentlyReading.value,
          cleanDescription.value ?? null,
          cleanMeetingDate.value ?? null
        ]
      );

      const row = result.rows[0];
      invalidateCache(cache, row.id);
      return res.status(201).json({ row });
    } catch (err) {
      console.error('reading-clubs POST / error:', err);
      return res.status(500).json({ error: 'Database error', detail: err.message });
    }
  });

  // PUT /api/reading-clubs/:id
  // Partial update by integer primary key id
  router.put('/:id', async (req, res) => {
    const parsedId = parseIdParam(req.params.id);
    if (parsedId.error) return res.status(400).json({ error: parsedId.error });

    const { name, location, currently_reading, description, meeting_date } = req.body || {};

    const nextName = normalizeOptionalText(name, 'name');
    if (nextName.error) return res.status(400).json({ error: nextName.error });

    const nextLocation = normalizeOptionalText(location, 'location');
    if (nextLocation.error) return res.status(400).json({ error: nextLocation.error });

    const nextCurrentlyReading = normalizeOptionalText(currently_reading, 'currently_reading');
    if (nextCurrentlyReading.error) return res.status(400).json({ error: nextCurrentlyReading.error });

    const nextDescription = normalizeNullableOptionalText(description, 'description');
    if (nextDescription.error) return res.status(400).json({ error: nextDescription.error });

    const nextMeetingDate = normalizeNullableOptionalDate(meeting_date, 'meeting_date');
    if (nextMeetingDate.error) return res.status(400).json({ error: nextMeetingDate.error });

    const hasName = nextName.value !== undefined;
    const hasLocation = nextLocation.value !== undefined;
    const hasCurrentlyReading = nextCurrentlyReading.value !== undefined;
    const hasDescription = nextDescription.value !== undefined;
    const hasMeetingDate = nextMeetingDate.value !== undefined;

    if (
      !hasName &&
      !hasLocation &&
      !hasCurrentlyReading &&
      !hasDescription &&
      !hasMeetingDate
    ) {
      return res.status(400).json({ error: 'At least one field is required: name, location, currently_reading, description, meeting_date' });
    }

    try {
      const result = await pool.query(
        `UPDATE reading_clubs
            SET name = CASE WHEN $2::boolean THEN $3::text ELSE name END,
                location = CASE WHEN $4::boolean THEN $5::text ELSE location END,
                currently_reading = CASE WHEN $6::boolean THEN $7::text ELSE currently_reading END,
                description = CASE WHEN $8::boolean THEN $9::text ELSE description END,
                meeting_date = CASE WHEN $10::boolean THEN $11::date ELSE meeting_date END
          WHERE id = $1
         RETURNING id, name, location, currently_reading, description, meeting_date`,
        [
          parsedId.value,
          hasName,
          nextName.value,
          hasLocation,
          nextLocation.value,
          hasCurrentlyReading,
          nextCurrentlyReading.value,
          hasDescription,
          nextDescription.value,
          hasMeetingDate,
          nextMeetingDate.value
        ]
      );

      if (result.rows.length === 0) {
        return res.status(404).json({ error: 'Row not found' });
      }

      const row = result.rows[0];
      invalidateCache(cache, row.id);

      return res.json({
        row: {
          id: row.id,
          name: row.name,
          location: row.location,
          currently_reading: row.currently_reading,
          description: row.description,
          meeting_date: row.meeting_date
        }
      });
    } catch (err) {
      console.error('reading-clubs PUT /:id error:', err);
      return res.status(500).json({ error: 'Database error', detail: err.message });
    }
  });

  // DELETE /api/reading-clubs/:id
  // Delete one row by integer primary key id
  router.delete('/:id', async (req, res) => {
    const parsedId = parseIdParam(req.params.id);
    if (parsedId.error) return res.status(400).json({ error: parsedId.error });

    try {
      const result = await pool.query(
        `DELETE FROM reading_clubs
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
      console.error('reading-clubs DELETE /:id error:', err);
      return res.status(500).json({ error: 'Database error', detail: err.message });
    }
  });

  return router;
};
