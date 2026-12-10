const express = require('express');
const router = express.Router();

// Modified to use PostgreSQL pool
module.exports = function(pool, TABLES, cache) {
  
  // Create a caching middleware specifically for item routes
  const cacheMiddleware = (duration) => {
    return (req, res, next) => {
      // Create a cache key from the request URL and query parameters
      const cacheKey = `item:${req.originalUrl}`;
      
      // Check if we have cached data for this request
      const cachedData = cache.get(cacheKey);
      
      if (cachedData) {
        console.log(`Cache hit for ${cacheKey}`);
        return res.json(cachedData);
      }
      
      // Store the original res.json function
      const originalJson = res.json;
      
      // Override res.json to cache the response
      res.json = function(data) {
        // Store the data in cache
        cache.set(cacheKey, data, duration);
        console.log(`Cached data for ${cacheKey} with TTL: ${duration}s`);
        
        // Call the original json method
        return originalJson.call(this, data);
      };
      
      next();
    };
  };

  /**
   * GET /details
   * Returns details for a specific item by barcode
   */
  router.get('/details', cacheMiddleware(300), async (req, res) => {
    try {
      const barcode = req.query.barcode;
      
      if (!barcode) {
        return res.status(400).json({
          error: 'Barcode parameter is required',
          example: '/item/details?barcode=12345678'
        });
      }

      // Use parameterized query for security
      console.log(`Fetching item details for barcode: ${barcode}`);

      const query = `
        SELECT * FROM ${TABLES.SEARCHTABLE}
        WHERE item_barcode = $1
      `;

      const result = await pool.query(query, [barcode]);
      
      if (result.rows.length === 0) {
        return res.status(404).json({
          error: 'Item not found',
          barcode: barcode
        });
      }

      // Return the item details
      res.json({
        item: result.rows[0],
        barcode: barcode
      });

    } catch (err) {
      console.error('PostgreSQL error details:', err);
      res.status(500).json({
        error: 'An error occurred while fetching item details.',
        details: err.message,
        code: err.code || 'UNKNOWN'
      });
    }
  });

  /**
   * GET /status
   * Returns a simplified status for a specific item by barcode
   */
  router.get('/status', cacheMiddleware(300), async (req, res) => {
    try {
      const barcode = req.query.barcode;
      
      if (!barcode) {
        return res.status(400).json({
          error: 'Barcode parameter is required',
          example: '/item/status?barcode=12345678'
        });
      }

      console.log(`Fetching status for barcode: ${barcode}`);

      const query = `
        SELECT 
          item_barcode,
          catalog_title as item_title,
          item_status,
          item_library_code,
          item_collection,
          item_last_activity_date,
          item_legacy_total_charges,
          item_created_date
        FROM ${TABLES.SEARCHTABLE}
        WHERE item_barcode = $1
      `;

      const result = await pool.query(query, [barcode]);
      
      if (result.rows.length === 0) {
        return res.status(404).json({
          error: 'Item not found',
          barcode: barcode
        });
      }

      const item = result.rows[0];
      
      // Calculate some additional metrics
      const now = new Date();
      const createdDate = new Date(item.item_created_date);
      const lastActivityDate = new Date(item.item_last_activity_date);
      
      // Age in years
      const ageYears = Math.floor((now - createdDate) / (365 * 24 * 60 * 60 * 1000));
      
      // Inactivity in months
      const inactiveMonths = Math.floor((now - lastActivityDate) / (30 * 24 * 60 * 60 * 1000));

      // Return the simplified status with additional metrics
      res.json({
        barcode: item.item_barcode,
        title: item.item_title,
        status: item.item_status,
        location: {
          library: item.item_library_code,
          collection: item.item_collection
        },
        metrics: {
          age_years: ageYears,
          inactive_months: inactiveMonths,
          total_charges: item.item_legacy_total_charges
        },
        dates: {
          created: item.item_created_date,
          last_activity: item.item_last_activity_date
        }
      });

    } catch (err) {
      console.error('PostgreSQL error details:', err);
      res.status(500).json({
        error: 'An error occurred while fetching item status.',
        details: err.message,
        code: err.code || 'UNKNOWN'
      });
    }
  });

 /**
 * GET /search
 * Returns books matching the provided criteria
 * Results are limited to 50 entries maximum
 */
router.get('/search', cacheMiddleware(300), async (req, res) => {
  try {
    const author = req.query.author;
    const title = req.query.title;
    const libraryCode = req.query.libraryCode;
    const collectionCode = req.query.collectionCode;
    
    // Build the WHERE clause based on provided parameters
    let whereConditions = [];
    let params = [];
    let paramIndex = 1;
    
    if (author) {
      // Split the author name into individual words for more flexible matching
      const authorWords = author.trim().split(/\s+/);
      let authorConditions = [];
      
      // Create a condition for each word in the author name
      authorWords.forEach((word) => {
        authorConditions.push(`catalog_author ILIKE $${paramIndex}`);
        params.push(`%${word}%`);
        paramIndex++;
      });
      
      // Add the combined author conditions to the WHERE clause
      // Each word must be present in the author field
      whereConditions.push(`(${authorConditions.join(' AND ')})`);
    }
    
    if (title) {
      whereConditions.push(`catalog_title ILIKE $${paramIndex}`);
      params.push(`%${title}%`);
      paramIndex++;
    }
    
    // Add library code filter if provided
    if (libraryCode) {
      whereConditions.push(`item_library_code ILIKE $${paramIndex}`);
      params.push(`%${libraryCode}%`);
      paramIndex++;
    }
    
    // Add collection code filter if provided
    if (collectionCode) {
      whereConditions.push(`item_collection ILIKE $${paramIndex}`);
      params.push(`%${collectionCode}%`);
      paramIndex++;
    }
    
    // Ensure there's a valid WHERE clause even if no parameters were provided
    // If no parameters, we'll still return up to 50 results
    let query;
    if (whereConditions.length > 0) {
      const whereClause = whereConditions.join(' AND ');
      query = `
        SELECT * FROM ${TABLES.SEARCHTABLE}
        WHERE ${whereClause}
        ORDER BY item_barcode
        LIMIT 50
      `;
    } else {
      // No parameters provided - return first 50 items
      query = `
        SELECT * FROM ${TABLES.SEARCHTABLE}
        ORDER BY item_barcode
        LIMIT 50
      `;
    }
    
    console.log(`Searching for books with params: ${author ? 'author=' + author : ''}${title ? ' title=' + title : ''}${libraryCode ? ' library=' + libraryCode : ''}${collectionCode ? ' collection=' + collectionCode : ''}${(!author && !title && !libraryCode && !collectionCode) ? '[no parameters]' : ''}`);
    console.log(`Executing query: ${query}`);
    
    const result = await pool.query(query, params);
    
    if (result.rows.length === 0) {
      return res.status(404).json({
        error: 'No matching books found',
        search: {
          author: author || null,
          title: title || null,
          libraryCode: libraryCode || null,
          collectionCode: collectionCode || null
        }
      });
    }

    // Return the matching books
    res.json({
      count: result.rows.length,
      search: {
        author: author || null,
        title: title || null,
        libraryCode: libraryCode || null,
        collectionCode: collectionCode || null
      },
      results: result.rows
    });

  } catch (err) {
    console.error('PostgreSQL error details:', err);
    res.status(500).json({
      error: 'An error occurred while searching for books.',
      details: err.message,
      code: err.code || 'UNKNOWN'
    });
  }
});

  /**
   * GET /stats
   * Returns statistics summary for a specific item by barcode from bookdatadev
   */
  router.get('/stats', cacheMiddleware(300), async (req, res) => {
    try {
      const barcode = req.query.barcode;
      
      console.log('[Book Stats] Request received for barcode:', barcode);
      
      if (!barcode) {
        return res.status(400).json({
          error: 'Barcode parameter is required',
          example: '/book/stats?barcode=12345678'
        });
      }

      console.log(`Fetching item stats for barcode: ${barcode}`);

      const query = `
        SELECT 
          item_barcode,
          item_library_code,
          item_status,
          catalog_author,
          catalog_title,
          item_collection,
          item_type,
          item_created_date,
          item_last_activity_date,
          item_legacy_total_charges,
          item_price,
          time_frame,
          average_annual_turnover
        FROM ${TABLES.SEARCHTABLE}
        WHERE item_barcode = $1
      `;

      const result = await pool.query(query, [barcode]);
      
      console.log('[Book Stats] Query returned', result.rows.length, 'rows');
      
      if (result.rows.length === 0) {
        return res.status(404).json({
          error: 'Item not found',
          barcode: barcode
        });
      }

      // Return the item statistics
      res.json({
        success: true,
        barcode: barcode,
        stats: result.rows[0]
      });

    } catch (err) {
      console.error('PostgreSQL error details:', err);
      res.status(500).json({
        error: 'An error occurred while fetching item stats.',
        details: err.message,
        code: err.code || 'UNKNOWN'
      });
    }
  });

  return router;
};