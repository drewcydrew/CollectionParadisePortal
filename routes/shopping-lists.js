// routes/shopping-lists.js
// CRUD for the shopping_lists table (columns: id SERIAL PK, name VARCHAR, isbn VARCHAR)

const express = require('express');

module.exports = function (pool, TABLES, cache) {
  const router = express.Router();

  // ── helpers ──────────────────────────────────────────────────────────────

  function normalizeOptionalText(value, maxLength = 255) {
    if (value === undefined || value === null) return '';
    if (typeof value !== 'string') value = String(value);
    const cleaned = value.trim();
    return cleaned.length > maxLength ? cleaned.slice(0, maxLength) : cleaned;
  }

  function normalizeOptionalInteger(value, fieldName = 'qty') {
    if (value === undefined || value === null || value === '') return null;
    const trimmed = String(value).trim();
    if (trimmed === '') return null;
    const parsed = Number.parseInt(trimmed, 10);
    if (!Number.isInteger(parsed) || parsed < 1) {
      throw new Error(`${fieldName} must be a whole number of 1 or more`);
    }
    return parsed;
  }

  function normalizeInsertItem(item) {
    if (typeof item === 'string') {
      return {
        id: null,
        isbn: normalizeOptionalText(item, 50),
        author: '',
        title: '',
        qty: null
      };
    }

    const rawId = item?.id;
    const parsedId = rawId === undefined || rawId === null || rawId === '' ? null : Number.parseInt(String(rawId), 10);
    const isbn = typeof item?.isbn === 'string' ? item.isbn.trim() : String(item?.isbn || '').trim();
    const qty = item && item.qty !== undefined && item.qty !== null && item.qty !== ''
      ? normalizeOptionalInteger(item.qty, 'qty')
      : null;

    return {
      id: Number.isInteger(parsedId) ? parsedId : null,
      isbn,
      author: normalizeOptionalText(item?.author ?? '', 255),
      title: normalizeOptionalText(item?.title ?? '', 255),
      qty
    };
  }

  function hasMeaningfulItem(item) {
    const isbn = String(item?.isbn ?? '').trim();
    const author = String(item?.author ?? '').trim();
    const title = String(item?.title ?? '').trim();
    const qty = item?.qty ?? null;
    return isbn !== '' || author !== '' || title !== '' || qty !== null;
  }

  function invalidateCache(cache, name) {
    cache.del('shopping-lists:summary');
    if (name) cache.del(`shopping-lists:list:${name}`);
  }

  // ── GET /api/shopping-lists
  // Returns grouped summary: [{ name, count }] sorted by name
  router.get('/', async (req, res) => {
    const cacheKey = 'shopping-lists:summary';
    const cached = cache.get(cacheKey);
    if (cached) return res.json({ rows: cached, total: cached.reduce((s, r) => s + r.count, 0), cached: true });

    try {
      const result = await pool.query(
        `SELECT name, COUNT(*)::int AS count
           FROM shopping_lists
          GROUP BY name
          ORDER BY name ASC`
      );
      const rows = result.rows;
      cache.set(cacheKey, rows, 300);
      return res.json({ rows, total: rows.reduce((s, r) => s + r.count, 0) });
    } catch (err) {
      console.error('shopping-lists GET / error:', err);
      return res.status(500).json({ error: 'Database error', detail: err.message });
    }
  });

  // ── GET /api/shopping-lists/list/:name
  // Returns all rows for a given list name
  router.get('/list/:name', async (req, res) => {
    const name = req.params.name;
    const cacheKey = `shopping-lists:list:${name}`;
    const cached = cache.get(cacheKey);
    if (cached) return res.json({ rows: cached, total: cached.length, cached: true });

    try {
      const result = await pool.query(
        `SELECT id, name, isbn, author, title, qty FROM shopping_lists WHERE name = $1 ORDER BY id ASC`,
        [name]
      );
      const rows = result.rows;
      cache.set(cacheKey, rows, 300);
      return res.json({ rows, total: rows.length });
    } catch (err) {
      console.error('shopping-lists GET /list/:name error:', err);
      return res.status(500).json({ error: 'Database error', detail: err.message });
    }
  });

  // ── GET /api/shopping-lists/export/:name
  // Streams a CSV file of all ISBNs for the named list
  router.get('/export/:name', async (req, res) => {
    const name = req.params.name;
    try {
      const result = await pool.query(
        `SELECT id, isbn, author, title, qty FROM shopping_lists WHERE name = $1 ORDER BY id ASC`,
        [name]
      );
      const safeName = name.replace(/[^a-z0-9_-]/gi, '_');
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="shopping-list-${safeName}.csv"`);
      res.write('id,isbn,author,title,qty\n');
      result.rows.forEach(r => {
        const row = [r.id ?? '', r.isbn ?? '', r.author ?? '', r.title ?? '', r.qty ?? ''];
        const csv = row.map(value => `"${String(value).replace(/"/g, '""')}"`).join(',');
        res.write(`${csv}\n`);
      });
      res.end();
    } catch (err) {
      console.error('shopping-lists GET /export/:name error:', err);
      return res.status(500).json({ error: 'Database error', detail: err.message });
    }
  });

  // ── POST /api/shopping-lists
  // Insert a single row { name, isbn }
  router.post('/', async (req, res) => {
    const { name, isbn, author, title, qty } = req.body || {};
    if (!name || typeof name !== 'string' || !name.trim()) {
      return res.status(400).json({ error: 'name is required' });
    }
    const cleanName = name.trim();
    const cleanIsbn = normalizeOptionalText(isbn, 50);
    const cleanAuthor = normalizeOptionalText(author, 255);
    const cleanTitle = normalizeOptionalText(title, 255);
    let cleanQty = null;

    try {
      cleanQty = normalizeOptionalInteger(qty, 'qty');
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }

    if (cleanName.length > 255) return res.status(400).json({ error: 'name too long (max 255)' });
    if (cleanIsbn.length > 50) return res.status(400).json({ error: 'isbn too long (max 50)' });
    if (cleanIsbn === '' && cleanAuthor === '' && cleanTitle === '') {
      return res.status(400).json({ error: 'At least one field (isbn, author, or title) is required' });
    }

    try {
      const result = await pool.query(
        `INSERT INTO shopping_lists (name, isbn, author, title, qty) VALUES ($1, $2, $3, $4, $5) RETURNING id, name, isbn, author, title, qty`,
        [cleanName, cleanIsbn, cleanAuthor, cleanTitle, cleanQty]
      );
      invalidateCache(cache, cleanName);
      return res.status(201).json({ row: result.rows[0] });
    } catch (err) {
      console.error('shopping-lists POST / error:', err);
      return res.status(500).json({ error: 'Database error', detail: err.message });
    }
  });

  // ── POST /api/shopping-lists/batch
  // Insert multiple ISBNs into one list: { name, items: [{ isbn }] }
  router.post('/batch', async (req, res) => {
    const { name, items } = req.body || {};
    if (!name || typeof name !== 'string' || !name.trim()) {
      return res.status(400).json({ error: 'name is required' });
    }
    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ error: 'items must be a non-empty array' });
    }
    if (items.length > 1000) {
      return res.status(400).json({ error: 'Too many items (max 1000 per batch)' });
    }
    const cleanName = name.trim();

    let validItems;
    try {
      validItems = items
        .map(normalizeInsertItem)
        .filter(item => hasMeaningfulItem(item) && (item.isbn === '' || item.isbn.length <= 50));
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }

    if (validItems.length === 0) {
      return res.status(400).json({ error: 'No valid item values in items' });
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      let inserted = 0;
      for (const item of validItems) {
        await client.query(
          `INSERT INTO shopping_lists (name, isbn, author, title, qty) VALUES ($1, $2, $3, $4, $5)`,
          [cleanName, item.isbn, item.author, item.title, item.qty]
        );
        inserted++;
      }
      await client.query('COMMIT');
      invalidateCache(cache, cleanName);
      return res.json({ inserted });
    } catch (err) {
      await client.query('ROLLBACK');
      console.error('shopping-lists POST /batch error:', err);
      return res.status(500).json({ error: 'Database error', detail: err.message });
    } finally {
      client.release();
    }
  });

  // ── POST /api/shopping-lists/import/:name
  // CSV import: body { isbns: string[] }
  // ?mode=replace deletes all existing rows first
  router.post('/import/:name', async (req, res) => {
    const name = req.params.name;
    const mode = req.query.mode || 'append'; // 'append' | 'replace'
    const { isbns } = req.body || {};

    if (!Array.isArray(isbns) || isbns.length === 0) {
      return res.status(400).json({ error: 'isbns must be a non-empty array' });
    }
    if (isbns.length > 5000) {
      return res.status(400).json({ error: 'Too many rows (max 5000)' });
    }

    const cleanName = name.trim();
    let validRows;
    try {
      validRows = isbns
        .map(normalizeInsertItem)
        .filter(item => hasMeaningfulItem(item) && (item.isbn === '' || item.isbn.length <= 50));
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }

    if (validRows.length === 0) {
      return res.status(400).json({ error: 'No valid item values' });
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      if (mode === 'replace') {
        await client.query(`DELETE FROM shopping_lists WHERE name = $1`, [cleanName]);
      }
      let inserted = 0;
      for (const item of validRows) {
        if (item.id !== null) {
          await client.query(
            `INSERT INTO shopping_lists (id, name, isbn, author, title, qty)
             VALUES ($1, $2, $3, $4, $5, $6)
             ON CONFLICT (id) DO UPDATE SET
               isbn = EXCLUDED.isbn,
               author = EXCLUDED.author,
               title = EXCLUDED.title,
               qty = EXCLUDED.qty`,
            [item.id, cleanName, item.isbn, item.author, item.title, item.qty]
          );
        } else {
          await client.query(
            `INSERT INTO shopping_lists (name, isbn, author, title, qty) VALUES ($1, $2, $3, $4, $5)`,
            [cleanName, item.isbn, item.author, item.title, item.qty]
          );
        }
        inserted++;
      }
      await client.query('COMMIT');
      invalidateCache(cache, cleanName);
      return res.json({ inserted, mode });
    } catch (err) {
      await client.query('ROLLBACK');
      console.error('shopping-lists POST /import/:name error:', err);
      return res.status(500).json({ error: 'Database error', detail: err.message });
    } finally {
      client.release();
    }
  });

  // ── PUT /api/shopping-lists/:id
  // Update the isbn (and optionally name) of a row
  router.put('/:id', async (req, res) => {
    const idParam = req.params.id;
    const rowId = Number.parseInt(idParam, 10);
    if (!Number.isInteger(rowId)) {
      return res.status(400).json({ error: 'Valid row id is required' });
    }

    const { isbn, author, title, qty } = req.body || {};
    const cleanIsbn = normalizeOptionalText(isbn, 50);
    const cleanAuthor = normalizeOptionalText(author, 255);
    const cleanTitle = normalizeOptionalText(title, 255);
    let cleanQty = null;

    try {
      cleanQty = normalizeOptionalInteger(qty, 'qty');
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }

    if (cleanIsbn.length > 50) return res.status(400).json({ error: 'isbn too long (max 50)' });
    if (cleanIsbn === '' && cleanAuthor === '' && cleanTitle === '') {
      return res.status(400).json({ error: 'At least one field (isbn, author, or title) is required' });
    }

    try {
      const result = await pool.query(
        `UPDATE shopping_lists SET isbn = $1, author = $2, title = $3, qty = $4 WHERE id = $5 RETURNING id, name, isbn, author, title, qty`,
        [cleanIsbn, cleanAuthor, cleanTitle, cleanQty, rowId]
      );
      if (result.rows.length === 0) {
        return res.status(404).json({ error: 'Row not found' });
      }
      const row = result.rows[0];
      invalidateCache(cache, row.name);
      return res.json({ row });
    } catch (err) {
      console.error('shopping-lists PUT /:id error:', err);
      return res.status(500).json({ error: 'Database error', detail: err.message });
    }
  });

  // ── DELETE /api/shopping-lists/list/:name
  // Delete ALL rows for a list name
  // NOTE: this route must be declared before /:id to avoid Express matching "list" as an id
  router.delete('/list/:name', async (req, res) => {
    const name = req.params.name;
    try {
      const result = await pool.query(
        `DELETE FROM shopping_lists WHERE name = $1`,
        [name]
      );
      invalidateCache(cache, name);
      return res.json({ deleted: result.rowCount });
    } catch (err) {
      console.error('shopping-lists DELETE /list/:name error:', err);
      return res.status(500).json({ error: 'Database error', detail: err.message });
    }
  });

  // ── DELETE /api/shopping-lists/:id
  // Delete a single row by id
  router.delete('/:id', async (req, res) => {
    const idParam = req.params.id;
    const rowId = Number.parseInt(idParam, 10);
    if (!Number.isInteger(rowId)) {
      return res.status(400).json({ error: 'Valid row id is required' });
    }

    try {
      const result = await pool.query(
        `DELETE FROM shopping_lists WHERE id = $1 RETURNING id, name`,
        [rowId]
      );
      if (result.rows.length === 0) {
        return res.status(404).json({ error: 'Row not found' });
      }
      invalidateCache(cache, result.rows[0].name);
      return res.json({ deleted: 1 });
    } catch (err) {
      console.error('shopping-lists DELETE /:id error:', err);
      return res.status(500).json({ error: 'Database error', detail: err.message });
    }
  });

  return router;
};
