const express = require('express');
const router = express.Router();

module.exports = function(pool, TABLES, cache) {
  const ISBNTABLE = TABLES.ISBNTABLE;

  // GET /api/isbns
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
      const { barcode, barcodes, action = 'lookup' } = req.query;

      // Handle different actions based on query parameters
      if (action === 'all') {
        // Get all ISBN records (first 50)
        const query = `
          SELECT
            bib_marc_isbn as isbn,
            item_barcode as barcode,
            catalog_flex_id as flex_id
          FROM ${ISBNTABLE}
          LIMIT 50
        `;
        
        const result = await pool.query(query);
        return res.status(200).json(result.rows);
      }

      if (action === 'count') {
        // Get total count of ISBN records
        const query = `SELECT COUNT(*) as count FROM ${ISBNTABLE}`;
        const result = await pool.query(query);
        
        return res.status(200).json({ 
          count: parseInt(result.rows[0].count) 
        });
      }

      if (action === 'bulk' && barcodes) {
        // Handle bulk lookup
        const barcodeList = barcodes.split(',').map(b => b.trim());
        
        if (barcodeList.length === 0) {
          return res.status(400).json({
            error: 'No valid barcodes provided',
            example: '/api/isbns?action=bulk&barcodes=123456789,987654321'
          });
        }
        
        console.log(`Bulk ISBN lookup for ${barcodeList.length} barcodes`);
        
        // Create parameterized IN clause
        const placeholders = barcodeList.map((_, i) => `$${i + 1}`).join(', ');
        
        const query = `
          SELECT 
            item_barcode,
            bib_marc_isbn as isbn,
            catalog_flex_id
          FROM ${ISBNTABLE}
          WHERE item_barcode IN (${placeholders})
        `;
        
        const result = await pool.query(query, barcodeList);
        
        // Group results by barcode
        const resultsByBarcode = {};
        
        result.rows.forEach(item => {
          const barcodeKey = item.item_barcode;
          if (!resultsByBarcode[barcodeKey]) {
            resultsByBarcode[barcodeKey] = [];
          }
          resultsByBarcode[barcodeKey].push({
            isbn: item.isbn,
            catalogFlexId: item.catalog_flex_id
          });
        });
        
        // Get found and not found barcodes
        const foundBarcodes = Object.keys(resultsByBarcode);
        const notFound = barcodeList.filter(bc => !foundBarcodes.includes(bc));
        
        // Create results array
        const results = foundBarcodes.map(bc => ({
          barcode: bc,
          totalResults: resultsByBarcode[bc].length,
          isbns: resultsByBarcode[bc]
        }));
        
        return res.status(200).json({
          success: true,
          totalBarcodes: barcodeList.length,
          foundBarcodes: foundBarcodes.length,
          notFoundBarcodes: notFound,
          results: results,
          lookupTime: new Date().toISOString()
        });
      }

      if (barcode) {
        // Handle single barcode lookup
        console.log(`Looking up ISBN for barcode: ${barcode}`);
        
        const query = `
          SELECT 
            item_barcode,
            bib_marc_isbn as isbn,
            catalog_flex_id
          FROM ${ISBNTABLE}
          WHERE item_barcode = $1
        `;
        
        const result = await pool.query(query, [barcode]);
        
        if (result.rows.length === 0) {
          return res.status(404).json({
            error: 'No item found with the provided barcode',
            barcode: barcode
          });
        }
        
        // Create array of ISBN objects
        const isbns = result.rows.map(item => ({
          isbn: item.isbn,
          catalogFlexId: item.catalog_flex_id
        }));
        
        return res.status(200).json({
          success: true,
          barcode: barcode,
          totalResults: isbns.length,
          isbns: isbns,
          lookupTime: new Date().toISOString()
        });
      }

      // No valid parameters provided
      return res.status(400).json({
        error: 'Missing required parameters',
        usage: {
          singleLookup: '/api/isbns?barcode=123456789',
          bulkLookup: '/api/isbns?action=bulk&barcodes=123456789,987654321',
          getAllRecords: '/api/isbns?action=all',
          getCount: '/api/isbns?action=count'
        }
      });

    } catch (err) {
      console.error('PostgreSQL error:', err);
      res.status(500).json({
        error: 'An error occurred while processing ISBN lookup.',
        details: err.message,
        code: err.code || 'UNKNOWN',
      });
    }
  });

  return router;
};
