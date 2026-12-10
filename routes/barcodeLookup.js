const express = require('express');
const router = express.Router();

module.exports = function(pool, TABLES, cache) {
  const TABLE = TABLES.SEARCHTABLE;

  // GET /api/barcodeLookup
  router.get('/', async (req, res) => {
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
      const { barcodes } = req.query;

      if (!barcodes) {
        return res.status(400).json({
          error: 'Missing required barcodes parameter',
          usage: {
            singleLookup: '/api/barcodeLookup?barcodes=123456789',
            bulkLookup: '/api/barcodeLookup?barcodes=123456789,987654321,555666777'
          }
        });
      }

      const barcodeList = barcodes.split(',').map(b => b.trim()).filter(b => b.length > 0);

      if (barcodeList.length === 0) {
        return res.status(400).json({
          error: 'No valid barcodes provided',
          example: '/api/barcodeLookup?barcodes=123456789,987654321'
        });
      }

      console.log(`Barcode lookup for ${barcodeList.length} barcode(s): ${barcodeList.join(', ')}`);

      const placeholders = barcodeList.map((_, i) => `$${i + 1}`).join(', ');

      const query = `
        SELECT * FROM ${TABLE}
        WHERE item_barcode IN (${placeholders})
        ORDER BY item_created_date DESC
      `;

      const result = await pool.query(query, barcodeList);

      // Group results by barcode
      const resultsByBarcode = {};

      result.rows.forEach(item => {
        const barcodeKey = item.item_barcode;
        if (!resultsByBarcode[barcodeKey]) {
          resultsByBarcode[barcodeKey] = [];
        }
        resultsByBarcode[barcodeKey].push(item);
      });

      const foundBarcodes = Object.keys(resultsByBarcode);
      const notFound = barcodeList.filter(bc => !foundBarcodes.includes(bc));

      // Look up ISBN info for all found barcodes in a single query
      const isbnsByBarcode = {};
      if (foundBarcodes.length > 0) {
        const isbnPlaceholders = foundBarcodes.map((_, i) => `$${i + 1}`).join(', ');
        const isbnQuery = `
          SELECT item_barcode, bib_marc_isbn as isbn, catalog_flex_id
          FROM ${TABLES.ISBNTABLE}
          WHERE item_barcode IN (${isbnPlaceholders})
        `;
        const isbnResult = await pool.query(isbnQuery, foundBarcodes);
        isbnResult.rows.forEach(row => {
          if (!isbnsByBarcode[row.item_barcode]) {
            isbnsByBarcode[row.item_barcode] = [];
          }
          isbnsByBarcode[row.item_barcode].push({
            isbn: row.isbn,
            catalogFlexId: row.catalog_flex_id
          });
        });
      }

      const results = foundBarcodes.map(bc => {
        const items = resultsByBarcode[bc];

        const onLoanItems = items.filter(item => item.item_status === 'ON-LOAN');
        const missingItems = items.filter(item => item.item_status === 'MISSING');
        const lostAssumedItems = items.filter(item => item.item_status === 'LOST-ASSUM');
        const availableItems = items.filter(item =>
          item.item_status !== 'ON-LOAN' &&
          item.item_status !== 'MISSING' &&
          item.item_status !== 'LOST-ASSUM'
        );

        return {
          barcode: bc,
          totalItems: items.length,
          statusBreakdown: {
            onLoan: onLoanItems.length,
            missing: missingItems.length,
            lostAssumed: lostAssumedItems.length,
            available: availableItems.length
          },
          isbns: isbnsByBarcode[bc] || [],
          items: items
        };
      });

      return res.status(200).json({
        success: true,
        totalBarcodes: barcodeList.length,
        foundBarcodes: foundBarcodes.length,
        notFoundBarcodes: notFound.length,
        notFound: notFound,
        results: results,
        lookupTime: new Date().toISOString()
      });

    } catch (err) {
      console.error('PostgreSQL error:', err);
      res.status(500).json({
        error: 'An error occurred while processing barcode lookup.',
        details: err.message,
        code: err.code || 'UNKNOWN',
      });
    }
  });

  return router;
};
