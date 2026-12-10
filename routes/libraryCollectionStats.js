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
   * GET /library-codes
   * Returns an array of unique library codes from the database
   */
  router.get('/library-codes', cacheMiddleware(1200), async (req, res) => {
    try {
      console.log('Fetching unique library codes from the database...');
      
      // PostgreSQL query to get distinct library codes
      const result = await pool.query(`
        SELECT DISTINCT item_library_code 
        FROM ${TABLES.SEARCHTABLE} 
        ORDER BY item_library_code
      `);
  
      // Extract just the library codes into an array
      const libraryCodes = result.rows.map(record => record.item_library_code);
  
      res.json(libraryCodes);
    } catch (err) {
      // Log the error details
      console.error('PostgreSQL error details:', err);
      
      // Send error response
      res.status(500).json({
        error: 'An error occurred while fetching library codes.',
        details: err.message,
        code: err.code || 'UNKNOWN'
      });
    }
  });
  
  /**
   * GET /collection-codes
   * Returns an array of unique collection codes from the database
   * Optional: Filter by library code with ?libraryCode=BROADMEAD
   */
  router.get('/collection-codes', async (req, res) => {
    try {
      const libraryCode = req.query.libraryCode;
      
      if (libraryCode) {
        console.log(`Fetching collection codes for library: ${libraryCode}`);
      } else {
        console.log('Fetching all unique collection codes from the database...');
      }
  
      let query;
      let params = [];
  
      if (libraryCode) {
        // Filter collection codes by library
        query = `
          SELECT DISTINCT item_collection 
          FROM ${TABLES.SEARCHTABLE} 
          WHERE item_library_code ILIKE $1
          ORDER BY item_collection
        `;
        params = [`%${libraryCode}%`];
      } else {
        // Get all collection codes (existing behavior)
        query = `
          SELECT DISTINCT item_collection 
          FROM ${TABLES.SEARCHTABLE} 
          ORDER BY item_collection
        `;
      }
  
      // Execute the query
      const result = await pool.query(query, params);
  
      // Extract just the collection codes into an array
      const collectionCodes = result.rows.map(record => record.item_collection);
  
      res.json(collectionCodes);
    } catch (err) {
      // Log the error details
      console.error('PostgreSQL error details:', err);
      
      // Send error response
      res.status(500).json({
        error: 'An error occurred while fetching collection codes.',
        details: err.message,
        code: err.code || 'UNKNOWN'
      });
    }
  });
  
  /**
   * GET /count
   * Returns the count of items in the database as a direct number
   * Can be filtered by library code and/or collection code
   */
  router.get('/count', cacheMiddleware(1200), async (req, res) => {
    try {
      const libraryCode = req.query.libraryCode;
      const collectionCode = req.query.collectionCode;
      
      let query = `SELECT COUNT(*) AS item_count FROM ${TABLES.SEARCHTABLE}`;
      let conditions = [];
      let params = [];
      let paramIndex = 1;
      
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

      // Add these two conditions but converted for PostgreSQL
      conditions.push("item_created_date >= '1970-01-01'");
      conditions.push("item_status NOT IN ('ON-LOAN', 'LOST-ASSUM', 'HOLDS', 'INTRANSIT', 'MISSING')");
      
      if (conditions.length > 0) {
        query += ` WHERE ${conditions.join(' AND ')}`;
      }
      
      // Log what we're counting
      if (libraryCode && collectionCode) {
        console.log(`Counting items for library: ${libraryCode} and collection: ${collectionCode}`);
      } else if (libraryCode) {
        console.log(`Counting items for library: ${libraryCode}`);
      } else {
        console.log('Counting all items in the database');
      }
  
      const result = await pool.query(query, params);
      const count = parseInt(result.rows[0].item_count);
  
      // Return just the number directly
      res.json(count);
    } catch (err) {
      // Log the error details
      console.error('PostgreSQL error details:', err);
      
      // Send error response
      res.status(500).json({
        error: 'An error occurred while counting items.',
        details: err.message,
        code: err.code || 'UNKNOWN'
      });
    }
  });

  return router;
};