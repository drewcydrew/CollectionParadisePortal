// Route for fetching detailed item information by joining bookdatadev, isbndata, and barcodesearch
module.exports = function(pool, TABLES, cache) {
  const express = require('express');
  const router = express.Router();

  // Get comprehensive details for a specific barcode
  router.get('/:barcode', async (req, res) => {
    try {
      const { barcode } = req.params;

      if (!barcode) {
        return res.status(400).json({ error: 'Barcode parameter is required' });
      }

      // Check cache first
      const cacheKey = `details:${barcode}`;
      const cachedData = cache.get(cacheKey);
      
      if (cachedData) {
        console.log(`Cache hit for details: ${barcode}`);
        return res.json(cachedData);
      }

      // Fetch main book data
      const bookQuery = `
        SELECT 
          item_library_code,
          item_barcode,
          item_call_number,
          item_collection,
          item_type,
          item_status,
          catalog_author,
          catalog_title,
          item_category1,
          item_category2,
          item_category3,
          item_category4,
          item_category5,
          item_created_date,
          item_last_activity_date,
          item_legacy_total_charges,
          item_price,
          time_frame,
          average_annual_turnover,
          bisac,
          geography
        FROM ${TABLES.SEARCHTABLE}
        WHERE item_barcode = $1
      `;

      const bookResult = await pool.query(bookQuery, [barcode]);

      if (bookResult.rows.length === 0) {
        return res.status(404).json({ 
          error: 'Item not found',
          barcode: barcode
        });
      }

      const bookData = bookResult.rows[0];

      // Fetch ISBN data
      const isbnQuery = `
        SELECT bib_marc_isbn, catalog_flex_id
        FROM ${TABLES.ISBNTABLE}
        WHERE item_barcode = $1
      `;

      const isbnResult = await pool.query(isbnQuery, [barcode]);

      // Fetch subject data
      const subjectQuery = `
        SELECT subject
        FROM barcodesearch
        WHERE item_barcode = $1
      `;

      const subjectResult = await pool.query(subjectQuery, [barcode]);

      // Combine the data
      const responseData = {
        book: bookData,
        isbns: isbnResult.rows,
        subjects: subjectResult.rows,
        barcode: barcode,
        hasIsbnData: isbnResult.rows.length > 0,
        hasSubjectData: subjectResult.rows.length > 0
      };

      // Cache the result for 10 minutes
      cache.set(cacheKey, responseData, 600);

      res.json(responseData);

    } catch (error) {
      console.error('Details lookup error:', error);
      res.status(500).json({ 
        error: 'Failed to fetch item details',
        message: error.message 
      });
    }
  });

  return router;
};
