const express = require('express');
const router = express.Router();

// Modified to use PostgreSQL pool
module.exports = function(pool, TABLES, cache) {
  
  // Create a caching middleware specifically for find routes
  const cacheMiddleware = (duration) => {
    return (req, res, next) => {
      // Create a cache key from the request URL and query parameters
      const cacheKey = `find:${req.originalUrl}`;
      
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
 * GET /results
 * Returns items that match DOA criteria (zero charges and older than specified years)
 * 
 * Required params: none
 * Optional params: libraryCode, collectionCode, createdYears (defaults to 0)
 * 
 * Example: /doa/results (all items with zero charges)
 * Example: /doa/results?createdYears=1 (items with zero charges older than 1 year)
 * Example: /doa/results?libraryCode=BROADMEAD&createdYears=2
 * Example: /doa/results?libraryCode=BROADMEAD&collectionCode=FICTION&createdYears=3
 */
router.get('/results', cacheMiddleware(1200), async (req, res) => {
  try {
    const libraryCode = req.query.libraryCode;
    const collectionCode = req.query.collectionCode;
    // Default to 0 if not provided
    const createdYears = req.query.createdYears ? parseInt(req.query.createdYears, 10) : 0;
    
    let conditions = ['item_legacy_total_charges = 0'];
    let params = [];
    let paramIndex = 1;
    
    // Only add age condition if createdYears > 0
    if (createdYears > 0) {
      conditions.push(`(EXTRACT(YEAR FROM NOW()) - EXTRACT(YEAR FROM item_created_date)) >= $${paramIndex}`);
      params.push(createdYears);
      paramIndex++;
    }
    
    if (libraryCode) {
      conditions.push(`item_library_code ILIKE $${paramIndex}`);
      params.push(`%${libraryCode}%`);
      paramIndex++;
    }
    
    if (collectionCode) {
      conditions.push(`item_collection ILIKE $${paramIndex}`);
      params.push(`%${collectionCode}%`);
      paramIndex++;
    }

    // Add date sanity check
    conditions.push("item_created_date >= '1970-01-01'");

    // Log what we're querying
    console.log(`Fetching DOA items${createdYears > 0 ? ` older than ${createdYears} years` : ''}${libraryCode ? ` for library: ${libraryCode}` : ''}${collectionCode ? ` and collection: ${collectionCode}` : ''}`);

    const query = `
      SELECT * FROM ${TABLES.SEARCHTABLE}
      WHERE ${conditions.join(' AND ')}
      ORDER BY item_created_date
    `;

    const result = await pool.query(query, params);

    res.json({
      items: result.rows,
      count: result.rows.length,
      criteria: {
        libraryCode,
        collectionCode,
        createdYears
      }
    });

  } catch (err) {
    console.error('PostgreSQL error details:', err);
    res.status(500).json({
      error: 'An error occurred while querying DOA items.',
      details: err.message,
      code: err.code || 'UNKNOWN'
    });
  }
});


/**
 * GET /age-data
 * Returns comprehensive age data for DOA (Dead on Arrival) items
 * 
 * Optional params: libraryCode, collectionCode
 * 
 * Example: /doa/statistics
 * Example: /doa/statistics?libraryCode=BROADMEAD
 * Example: /doa/statistics?libraryCode=BROADMEAD&collectionCode=FICTION
 * 
 * Returns count, min_age, max_age, and distribution of ages for items with zero usage
 */
router.get('/statistics', cacheMiddleware(1200), async (req, res) => {
  try {
    const libraryCode = req.query.libraryCode;
    const collectionCode = req.query.collectionCode;
    
    let conditions = ['item_legacy_total_charges = 0'];
    let params = [];
    let paramIndex = 1;
    
    // Add library code filter if provided
    if (libraryCode) {
      conditions.push(`item_library_code ILIKE $${paramIndex}`);
      params.push(`%${libraryCode}%`);
      paramIndex++;
    }
    
    // Add collection code filter if provided
    if (collectionCode) {
      conditions.push(`item_collection ILIKE $${paramIndex}`);
      params.push(`%${collectionCode}%`);
      paramIndex++;
    }
    
    // Add date sanity check - filter out dates before 1970 as they're likely errors
    conditions.push("item_created_date >= '1970-01-01'"); 
    
    const whereClause = 'WHERE ' + conditions.join(' AND ');
    
    // Log what we're querying
    console.log(`Fetching DOA age data${libraryCode ? ` for library: ${libraryCode}` : ''}${collectionCode ? ` and collection: ${collectionCode}` : ''}`);

    // Get all age data in one query
    const query = `
      SELECT EXTRACT(YEAR FROM NOW()) - EXTRACT(YEAR FROM item_created_date) as age_years
      FROM ${TABLES.SEARCHTABLE}
      ${whereClause}
      ORDER BY age_years
    `;

    const result = await pool.query(query, params);
    
    if (result.rows.length === 0) {
      return res.status(404).json({ 
        error: 'No DOA items found for the specified criteria',
        criteria: { libraryCode, collectionCode }
      });
    }

    // Extract ages into an array
    const ages = result.rows.map(record => parseInt(record.age_years));
    
    // Calculate min and max directly from the ages array
    const min_age = Math.min(...ages);
    const max_age = Math.max(...ages);
    
    // Return combined response
    res.json({
      count: ages.length,
      min_age: min_age,
      max_age: max_age,
      ages: ages
    });

  } catch (err) {
    console.error('PostgreSQL error details:', err);
    res.status(500).json({
      error: 'An error occurred while querying DOA age data.',
      details: err.message,
      code: err.code || 'UNKNOWN'
    });
  }
});



  return router;
};

