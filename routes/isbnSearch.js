const express = require('express');
const router = express.Router();

module.exports = function(pool, TABLES, cache) {
  const cacheMiddleware = (duration) => {
    return (req, res, next) => {
      const key = `isbn_search_${req.url}`;
      const cachedResponse = cache.get(key);

      if (cachedResponse) {
        console.log(`Cache hit for: ${key}`);
        return res.json(cachedResponse);
      }

      const originalJson = res.json.bind(res);
      res.json = function(body) {
        if (res.statusCode === 200) {
          try {
            cache.set(key, body, duration);
          } catch (error) {
            console.error('Cache set error:', error);
          }
        }
        return originalJson(body);
      };

      next();
    };
  };

  /**
   * GET /api/isbnSearch
   * Looks up one or more ISBNs in isbndata to resolve barcodes,
   * then returns full book data from bookdatadev.
   *
   * Required params: isbn (single value or comma-separated list)
   *
   * Examples:
   * /api/isbnSearch?isbn=9780141439518
   * /api/isbnSearch?isbn=9780141439518,9780062315007
   */
  router.get('/', cacheMiddleware(3600), async (req, res) => {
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
      const { isbn } = req.query;

      if (!isbn) {
        return res.status(400).json({
          error: 'Missing required isbn parameter',
          usage: {
            singleLookup: '/api/isbnSearch?isbn=9780141439518',
            bulkLookup: '/api/isbnSearch?isbn=9780141439518,9780062315007'
          }
        });
      }

      const isbnList = isbn.split(',').map(i => i.trim().replace(/[^0-9]/g, '')).filter(i => i.length > 0);

      if (isbnList.length === 0) {
        return res.status(400).json({
          error: 'No valid ISBNs provided',
          example: '/api/isbnSearch?isbn=9780141439518,9780062315007'
        });
      }

      console.log(`ISBN search for ${isbnList.length} ISBN(s): ${isbnList.join(', ')}`);

      const placeholders = isbnList.map((_, i) => `$${i + 1}`).join(', ');

      // Single JOIN query: resolve ISBNs to barcodes and fetch full book data in one step.
      // regexp_replace strips non-numeric characters from the stored ISBN value before comparing,
      // so "9781035437924 (paperback)" matches the numeric input "9781035437924".
      const query = `
        SELECT bd.*, i.bib_marc_isbn as isbn
        FROM ${TABLES.ISBNTABLE} i
        JOIN ${TABLES.SEARCHTABLE} bd ON i.item_barcode = bd.item_barcode
        WHERE regexp_replace(i.bib_marc_isbn, '[^0-9]', '', 'g') IN (${placeholders})
        ORDER BY bd.item_created_date DESC
      `;

      const result = await pool.query(query, isbnList);

      // Determine which input ISBNs returned no rows.
      // Normalize stored values to digits-only when building the found set.
      const foundIsbnSet = new Set(result.rows.map(row => row.isbn.replace(/[^0-9]/g, '')));
      const notFoundIsbns = isbnList.filter(i => !foundIsbnSet.has(i));

      // Status breakdown
      const onLoanItems     = result.rows.filter(item => item.item_status === 'ON-LOAN');
      const missingItems    = result.rows.filter(item => item.item_status === 'MISSING');
      const lostAssumedItems = result.rows.filter(item => item.item_status === 'LOST-ASSUM');
      const availableItems  = result.rows.filter(item =>
        item.item_status !== 'ON-LOAN' &&
        item.item_status !== 'MISSING' &&
        item.item_status !== 'LOST-ASSUM'
      );

      const totalItems = result.rows.length;
      const pct = (n) => totalItems > 0 ? parseFloat(((n / totalItems) * 100).toFixed(2)) : 0;

      return res.status(200).json({
        success: true,
        totalItems: totalItems,
        foundIsbns: foundIsbnSet.size,
        notFoundIsbns: notFoundIsbns,
        statusBreakdown: {
          onLoan:      { count: onLoanItems.length,      percentage: pct(onLoanItems.length) },
          missing:     { count: missingItems.length,     percentage: pct(missingItems.length) },
          lostAssumed: { count: lostAssumedItems.length, percentage: pct(lostAssumedItems.length) },
          available:   { count: availableItems.length,  percentage: pct(availableItems.length) }
        },
        items: result.rows,
        criteria: { isbns: isbnList },
        lookupTime: new Date().toISOString()
      });

    } catch (err) {
      console.error('PostgreSQL error:', err);
      res.status(500).json({
        error: 'An error occurred while processing ISBN search.',
        details: err.message,
        code: err.code || 'UNKNOWN'
      });
    }
  });

  return router;
};
