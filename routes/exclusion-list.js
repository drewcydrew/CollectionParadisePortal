const express = require('express');

function validateBarcode(value) {
  if (typeof value !== 'string') {
    return { error: 'Barcode must be text.' };
  }

  const barcode = value.trim();
  if (!barcode) {
    return { error: 'Barcode is required.' };
  }
  if (barcode.length > 50) {
    return { error: 'Barcode must be 50 characters or fewer.' };
  }
  if (barcode.includes('\u0000')) {
    return { error: 'Barcode cannot contain null characters.' };
  }

  return { barcode };
}

function parseId(value) {
  if (!/^[1-9]\d*$/.test(value)) return null;
  const id = Number(value);
  return Number.isSafeInteger(id) ? id : null;
}

const DURATION_INTERVALS = { week: '7 days', month: '1 month', year: '1 year' };

function parseDuration(value) {
  if (value === undefined || value === null || value === 'permanent') {
    return { interval: null };
  }
  if (!Object.hasOwn(DURATION_INTERVALS, value)) {
    return { error: 'Duration must be week, month, year or permanent.' };
  }
  return { interval: DURATION_INTERVALS[value] };
}

module.exports = function(pool, tables = {}) {
  const router = express.Router();
  const bookTable = tables.SEARCHTABLE || 'bookdatadev';

  router.get('/', async (_req, res) => {
    try {
      const result = await pool.query(
        `SELECT e.id, e.barcode, e.expires_at,
                (e.expires_at IS NOT NULL AND e.expires_at <= now()) AS expired,
                b.catalog_title, b.catalog_author, b.item_library_code
         FROM exclusion_list e
         LEFT JOIN ${bookTable} b ON b.item_barcode = e.barcode
         ORDER BY e.id`
      );
      return res.json({ rows: result.rows });
    } catch (error) {
      console.error('[exclusion-list] Failed to fetch rows:', error);
      return res.status(500).json({ error: 'Failed to fetch excluded titles.' });
    }
  });

  router.post('/', async (req, res) => {
    const validation = validateBarcode(req.body?.barcode);
    if (validation.error) {
      return res.status(400).json({ error: validation.error });
    }
    const duration = parseDuration(req.body?.duration);
    if (duration.error) {
      return res.status(400).json({ error: duration.error });
    }

    try {
      const result = await pool.query(
        'INSERT INTO exclusion_list (barcode, expires_at) VALUES ($1, now() + $2::interval) RETURNING id, barcode, expires_at',
        [validation.barcode, duration.interval]
      );
      return res.status(201).json({ row: result.rows[0] });
    } catch (error) {
      console.error('[exclusion-list] Failed to add row:', error);
      return res.status(500).json({ error: 'Failed to add excluded title.' });
    }
  });

  router.put('/:id', async (req, res) => {
    const id = parseId(req.params.id);
    if (!id) {
      return res.status(400).json({ error: 'A valid row ID is required.' });
    }

    const validation = validateBarcode(req.body?.barcode);
    if (validation.error) {
      return res.status(400).json({ error: validation.error });
    }
    const hasDuration = req.body?.duration !== undefined;
    const duration = parseDuration(req.body?.duration);
    if (duration.error) {
      return res.status(400).json({ error: duration.error });
    }

    try {
      const result = await pool.query(
        `UPDATE exclusion_list
         SET barcode = $1,
             expires_at = CASE WHEN $3::boolean THEN now() + $2::interval ELSE expires_at END
         WHERE id = $4
         RETURNING id, barcode, expires_at`,
        [validation.barcode, duration.interval, hasDuration, id]
      );
      if (result.rowCount === 0) {
        return res.status(404).json({ error: 'Excluded title not found.' });
      }
      return res.json({ row: result.rows[0] });
    } catch (error) {
      console.error('[exclusion-list] Failed to update row:', error);
      return res.status(500).json({ error: 'Failed to update excluded title.' });
    }
  });

  router.delete('/:id', async (req, res) => {
    const id = parseId(req.params.id);
    if (!id) {
      return res.status(400).json({ error: 'A valid row ID is required.' });
    }

    try {
      const result = await pool.query(
        'DELETE FROM exclusion_list WHERE id = $1 RETURNING id',
        [id]
      );
      if (result.rowCount === 0) {
        return res.status(404).json({ error: 'Excluded title not found.' });
      }
      return res.json({ success: true });
    } catch (error) {
      console.error('[exclusion-list] Failed to delete row:', error);
      return res.status(500).json({ error: 'Failed to delete excluded title.' });
    }
  });

  router.post('/upload-csv', async (req, res) => {
    const { mode, barcodes } = req.body || {};
    if (!['append', 'replace'].includes(mode)) {
      return res.status(400).json({ error: 'Mode must be append or replace.' });
    }
    if (!Array.isArray(barcodes)) {
      return res.status(400).json({ error: 'A barcode array is required.' });
    }
    const duration = parseDuration(req.body?.duration);
    if (duration.error) {
      return res.status(400).json({ error: duration.error });
    }

    const validatedBarcodes = [];
    for (let index = 0; index < barcodes.length; index += 1) {
      const validation = validateBarcode(barcodes[index]);
      if (validation.error) {
        return res.status(400).json({
          error: `Data row ${index + 1}: ${validation.error}`,
        });
      }
      validatedBarcodes.push(validation.barcode);
    }

    if (mode === 'append') {
      try {
        if (validatedBarcodes.length > 0) {
          await pool.query(
            'INSERT INTO exclusion_list (barcode, expires_at) SELECT barcode, now() + $2::interval FROM unnest($1::varchar[]) AS uploaded(barcode)',
            [validatedBarcodes, duration.interval]
          );
        }
        return res.json({ success: true, inserted: validatedBarcodes.length });
      } catch (error) {
        console.error('[exclusion-list] Failed to append CSV rows:', error);
        return res.status(500).json({ error: 'Failed to append excluded titles.' });
      }
    }

    let client;
    let transactionStarted = false;
    try {
      client = await pool.connect();
      await client.query('BEGIN');
      transactionStarted = true;
      await client.query('LOCK TABLE exclusion_list IN SHARE ROW EXCLUSIVE MODE');
      await client.query('DELETE FROM exclusion_list');
      if (validatedBarcodes.length > 0) {
        await client.query(
          'INSERT INTO exclusion_list (barcode, expires_at) SELECT barcode, now() + $2::interval FROM unnest($1::varchar[]) AS uploaded(barcode)',
          [validatedBarcodes, duration.interval]
        );
      }
      await client.query('COMMIT');
      transactionStarted = false;
      return res.json({ success: true, inserted: validatedBarcodes.length });
    } catch (error) {
      if (transactionStarted) {
        try {
          await client.query('ROLLBACK');
        } catch (rollbackError) {
          console.error('[exclusion-list] Failed to roll back CSV replacement:', rollbackError);
        }
      }
      console.error('[exclusion-list] Failed to replace CSV rows:', error);
      return res.status(500).json({ error: 'Failed to replace excluded titles.' });
    } finally {
      if (client) client.release();
    }
  });

  return router;
};
