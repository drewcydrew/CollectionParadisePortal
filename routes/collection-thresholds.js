const express = require('express');

module.exports = function(pool, TABLES, cache) {
  const router = express.Router();

  function normText(value) {
    return typeof value === 'string' ? value.trim() : '';
  }

  function isIntegerValue(value) {
    if (typeof value !== 'number' && typeof value !== 'string') return false;
    if (typeof value === 'string' && !value.trim()) return false;
    const number = Number(value);
    return Number.isInteger(number) && number >= -2147483648 && number <= 2147483647;
  }

  // GET /api/collection-thresholds
  // Optional filters: ?metric=...&library=...&collection=...
  router.get('/', async (req, res) => {
    try {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

      if (req.method === 'OPTIONS') {
        res.status(200).end();
        return;
      }

      const metric = normText(req.query.metric);
      const library = normText(req.query.library);
      const collection = normText(req.query.collection);

      const conditions = [];
      const params = [];

      if (metric) {
        params.push(metric);
        conditions.push(`metric = $${params.length}`);
      }
      if (library) {
        params.push(library);
        conditions.push(`library = $${params.length}`);
      }
      if (collection) {
        params.push(collection);
        conditions.push(`collection = $${params.length}`);
      }

      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

      const result = await pool.query(
        `SELECT id, metric, collection, library, threshold_value, metric_value
         FROM collection_thresholds
         ${whereClause}
         ORDER BY metric ASC, library ASC, collection ASC`,
        params
      );

      const rows = result.rows;
      const metrics = [...new Set(rows.map(r => r.metric))];
      const libraries = [...new Set(rows.map(r => r.library))];
      const collections = [...new Set(rows.map(r => r.collection))];

      return res.json({
        success: true,
        total: rows.length,
        metrics,
        libraries,
        collections,
        rows
      });
    } catch (error) {
      console.error('collection-thresholds GET error:', error);
      return res.status(500).json({
        success: false,
        error: 'Failed to fetch collection thresholds',
        message: error.message
      });
    }
  });

  router.post('/upload-csv', async (req, res) => {
    const submittedRows = req.body?.rows;
    if (!Array.isArray(submittedRows) || submittedRows.length === 0) {
      return res.status(400).json({ success: false, error: 'Upload must contain at least one data row.' });
    }

    const fields = ['metric', 'collection', 'library', 'threshold_value', 'metric_value'];
    const rows = [];
    const keys = new Set();
    const uploadedMetrics = new Set();
    for (let index = 0; index < submittedRows.length; index += 1) {
      const submitted = submittedRows[index];
      const fail = error => res.status(400).json({ success: false, error: `Data row ${index + 1}: ${error}` });
      if (!submitted || typeof submitted !== 'object' || Array.isArray(submitted) ||
          fields.some(field => !Object.prototype.hasOwnProperty.call(submitted, field))) {
        return fail('All five non-ID fields are required.');
      }
      if (Object.keys(submitted).some(field => field !== 'id' && !fields.includes(field))) {
        return fail('Unexpected column. Only the table columns are allowed.');
      }

      const row = {};
      for (const [field, limit] of [['metric', 50], ['collection', 100], ['library', 100]]) {
        row[field] = normText(submitted[field]);
        if (!row[field] || row[field].length > limit || row[field].includes('\u0000')) {
          return fail(`${field} must be non-empty text of up to ${limit} characters without null characters.`);
        }
      }
      for (const field of ['threshold_value', 'metric_value']) {
        const value = submitted[field];
        if (field === 'metric_value' && (value === null || (typeof value === 'string' && !value.trim()))) {
          row[field] = null;
          continue;
        }
        if (!isIntegerValue(value) || (typeof value === 'string' && !/^[+-]?\d+$/.test(value.trim()))) {
          return fail(`${field} must be a 32-bit integer${field === 'metric_value' ? ' or null' : ''}.`);
        }
        row[field] = Number(value);
      }
      const key = JSON.stringify([row.metric, row.collection, row.library]);
      if (keys.has(key)) return fail('Duplicate metric, collection, and library combination.');
      keys.add(key);
      uploadedMetrics.add(row.metric);
      rows.push(row);
    }

    try {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('LOCK TABLE collection_thresholds IN SHARE ROW EXCLUSIVE MODE');
        const existing = await client.query('SELECT DISTINCT metric FROM collection_thresholds');
        const existingMetrics = new Set(existing.rows.map(row => row.metric));
        const added = [...uploadedMetrics].filter(metric => !existingMetrics.has(metric));
        const missing = [...existingMetrics].filter(metric => !uploadedMetrics.has(metric));
        if (added.length || missing.length) {
          await client.query('ROLLBACK');
          return res.status(400).json({
            success: false,
            error: 'Upload must retain every existing metric name and cannot introduce new metric names.',
            addedMetrics: added,
            missingMetrics: missing
          });
        }

        await client.query('DELETE FROM collection_thresholds');
        for (let offset = 0; offset < rows.length; offset += 5000) {
          const batch = rows.slice(offset, offset + 5000);
          await client.query(
            `INSERT INTO collection_thresholds (metric, collection, library, threshold_value, metric_value)
             SELECT * FROM unnest($1::varchar[], $2::varchar[], $3::varchar[], $4::integer[], $5::integer[])`,
            fields.map(field => batch.map(row => row[field]))
          );
        }
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }

      if (cache && typeof cache.flushAll === 'function') cache.flushAll();
      return res.json({ success: true, inserted: rows.length });
    } catch (error) {
      console.error('collection-thresholds POST /upload-csv error:', error);
      return res.status(500).json({ success: false, error: 'Failed to replace collection thresholds', message: error.message });
    }
  });

  // PUT /api/collection-thresholds/batch
  // Body: { updates: [{ metric, collection, library, threshold_value?, metric_value? }] }
  router.put('/batch', async (req, res) => {
    try {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'PUT, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

      if (req.method === 'OPTIONS') {
        res.status(200).end();
        return;
      }

      const updates = Array.isArray(req.body?.updates) ? req.body.updates : null;
      if (!updates || updates.length === 0) {
        return res.status(400).json({ success: false, error: 'updates must be a non-empty array' });
      }

      for (let i = 0; i < updates.length; i++) {
        const u = updates[i] || {};
        const m = normText(u.metric);
        const c = normText(u.collection);
        const l = normText(u.library);
        const hasThreshold = Object.prototype.hasOwnProperty.call(u, 'threshold_value');
        const hasMetricValue = Object.prototype.hasOwnProperty.call(u, 'metric_value');
        if (!m || !c || !l) {
          return res.status(400).json({
            success: false,
            error: `updates[${i}] requires metric, collection, and library`
          });
        }

        if (m.length > 50 || c.length > 100 || l.length > 100) {
          return res.status(400).json({
            success: false,
            error: `updates[${i}] exceeds metric (50), collection (100), or library (100) character limits`
          });
        }

        if (!hasThreshold && !hasMetricValue) {
          return res.status(400).json({
            success: false,
            error: `updates[${i}] must include threshold_value and/or metric_value`
          });
        }

        if (hasThreshold && !isIntegerValue(u.threshold_value)) {
          return res.status(400).json({
            success: false,
            error: `updates[${i}].threshold_value must be a 32-bit integer`
          });
        }

        if (hasMetricValue && u.metric_value !== null && !isIntegerValue(u.metric_value)) {
          return res.status(400).json({
            success: false,
            error: `updates[${i}].metric_value must be a 32-bit integer or null`
          });
        }
      }

      const client = await pool.connect();
      try {
        await client.query('BEGIN');

        let updated = 0;
        const savedRows = new Map();

        for (const u of updates) {
          const setClauses = [];
          const hasThreshold = Object.prototype.hasOwnProperty.call(u, 'threshold_value');
          const hasMetricValue = Object.prototype.hasOwnProperty.call(u, 'metric_value');
          const params = [
            normText(u.metric),
            normText(u.collection),
            normText(u.library),
            hasThreshold ? Number(u.threshold_value) : 0,
            hasMetricValue && u.metric_value !== null ? Number(u.metric_value) : null
          ];

          if (hasThreshold) {
            setClauses.push('threshold_value = EXCLUDED.threshold_value');
          }

          if (hasMetricValue) {
            setClauses.push('metric_value = EXCLUDED.metric_value');
          }

          const result = await client.query(
            `INSERT INTO collection_thresholds (metric, collection, library, threshold_value, metric_value)
             VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT (metric, collection, library) DO UPDATE
             SET ${setClauses.join(', ')}
             RETURNING id, metric, collection, library, threshold_value, metric_value`,
            params
          );

          updated += result.rowCount;
          const row = result.rows[0];
          savedRows.set(JSON.stringify([row.metric, row.collection, row.library]), row);
        }

        await client.query('COMMIT');

        if (cache && typeof cache.flushAll === 'function') {
          cache.flushAll();
        }

        return res.json({
          success: true,
          requested: updates.length,
          updated,
          missing: [],
          rows: Array.from(savedRows.values())
        });
      } catch (txError) {
        await client.query('ROLLBACK');
        throw txError;
      } finally {
        client.release();
      }
    } catch (error) {
      console.error('collection-thresholds PUT /batch error:', error);
      return res.status(500).json({
        success: false,
        error: 'Failed to update collection thresholds',
        message: error.message
      });
    }
  });

  router.post('/collections', async (req, res) => {
    const body = req.body || {};
    const collection = normText(body.collection);
    const metric = normText(body.metric);
    const requestedLibraries = Array.isArray(body.libraries) ? body.libraries.map(normText) : [];
    const thresholdValue = Object.prototype.hasOwnProperty.call(body, 'threshold_value') ? body.threshold_value : 0;
    const metricValue = Object.prototype.hasOwnProperty.call(body, 'metric_value') ? body.metric_value : null;

    if (!collection || collection.length > 100 || !metric || metric.length > 50) {
      return res.status(400).json({ success: false, error: 'A collection name (up to 100 characters) and metric (up to 50 characters) are required.' });
    }
    if (!requestedLibraries.length || requestedLibraries.some(library => !library || library.length > 100)) {
      return res.status(400).json({ success: false, error: 'Select at least one library; library names must be non-empty and at most 100 characters.' });
    }
    if (!isIntegerValue(thresholdValue) || (metricValue !== null && !isIntegerValue(metricValue))) {
      return res.status(400).json({ success: false, error: 'Target value must be a 32-bit integer; metric value must be a 32-bit integer or null.' });
    }

    const selectedLibraries = [...new Set(requestedLibraries)];
    try {
      const client = await pool.connect();
      let rows;
      try {
        await client.query('BEGIN');
        await client.query('LOCK TABLE collection_thresholds IN SHARE ROW EXCLUSIVE MODE');
        const existing = await client.query('SELECT 1 FROM collection_thresholds WHERE collection = $1 LIMIT 1', [collection]);
        if (existing.rowCount > 0) {
          await client.query('ROLLBACK');
          return res.status(409).json({ success: false, error: 'That collection already exists. Edit its values in the table instead.' });
        }

        const available = await client.query(
          `SELECT EXISTS (SELECT 1 FROM collection_thresholds WHERE metric = $1) AS metric_exists,
           ARRAY(SELECT DISTINCT library FROM collection_thresholds WHERE library = ANY($2::varchar[])) AS libraries`,
          [metric, selectedLibraries]
        );
        if (!available.rows[0].metric_exists || selectedLibraries.some(library => !available.rows[0].libraries.includes(library))) {
          await client.query('ROLLBACK');
          return res.status(400).json({ success: false, error: 'The selected metric or libraries are no longer available. Refresh and select them again.' });
        }

        const result = await client.query(
          `INSERT INTO collection_thresholds (metric, collection, library, threshold_value, metric_value)
           SELECT $1, $2, selected.library, $4::integer, $5::integer
           FROM unnest($3::varchar[]) AS selected(library)
           RETURNING id, metric, collection, library, threshold_value, metric_value`,
          [metric, collection, selectedLibraries, Number(thresholdValue), metricValue === null ? null : Number(metricValue)]
        );
        rows = result.rows;
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }

      if (cache && typeof cache.flushAll === 'function') cache.flushAll();
      return res.status(201).json({ success: true, collection, created: rows.length, rows });
    } catch (error) {
      console.error('collection-thresholds POST /collections error:', error);
      return res.status(500).json({ success: false, error: 'Failed to add collection', message: error.message });
    }
  });

  router.delete('/collections', async (req, res) => {
    const collection = normText(req.body?.collection);
    if (!collection || collection.length > 100) {
      return res.status(400).json({ success: false, error: 'A collection name of up to 100 characters is required.' });
    }

    try {
      const client = await pool.connect();
      let deleted;
      try {
        await client.query('BEGIN');
        await client.query('LOCK TABLE collection_thresholds IN SHARE ROW EXCLUSIVE MODE');
        const existing = await client.query(
          `SELECT EXISTS (SELECT 1 FROM collection_thresholds WHERE collection = $1) AS collection_exists,
           EXISTS (SELECT 1 FROM collection_thresholds WHERE collection <> $1) AS other_exists`,
          [collection]
        );
        if (!existing.rows[0].collection_exists) {
          await client.query('ROLLBACK');
          return res.status(404).json({ success: false, error: 'Collection no longer exists. Refresh the page.' });
        }
        if (!existing.rows[0].other_exists) {
          await client.query('ROLLBACK');
          return res.status(409).json({ success: false, error: 'The last collection cannot be deleted. Add a replacement collection first.' });
        }

        const result = await client.query('DELETE FROM collection_thresholds WHERE collection = $1', [collection]);
        deleted = result.rowCount;
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }

      if (cache && typeof cache.flushAll === 'function') cache.flushAll();
      return res.json({ success: true, collection, deleted });
    } catch (error) {
      console.error('collection-thresholds DELETE /collections error:', error);
      return res.status(500).json({ success: false, error: 'Failed to delete collection', message: error.message });
    }
  });

  return router;
};