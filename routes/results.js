const express = require('express');
const router = express.Router();

// Modified to use PostgreSQL pool
module.exports = function(pool, TABLES, cache) {
  // Create a caching middleware specifically for this router
  const cacheMiddleware = (duration) => {
    return (req, res, next) => {
      // Create a cache key from the request URL and query parameters
      const cacheKey = `allstats:${req.originalUrl}`;
      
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
 * Returns filtered results based on the provided criteria
 * Filtering is applied automatically when any filter parameters are provided
 * Supports arrays of parameters: ?collectionCode=A-FICTION,ACTION or ?libraryCode=LIB1,LIB2
 * Supports status filtering: ?status=missing,lost or ?status=on-loan
 */
router.get('/results', cacheMiddleware(1200), async (req, res) => {
    try {
      const libraryCode = req.query.libraryCode;
      const collectionCode = req.query.collectionCode;
      const statusParam = req.query.status;
      
      // Filter parameters matching chartdata route
      const minCharges = req.query.minCharges ? parseInt(req.query.minCharges, 10) : null;
      const inactiveMonths = req.query.inactiveMonths ? parseInt(req.query.inactiveMonths, 10) : null;
      const createdYears = req.query.createdYears ? parseInt(req.query.createdYears, 10) : null;
      
      // Determine which filters are active
      const hasMinChargesFilter = minCharges !== null;
      const hasInactivityFilter = inactiveMonths !== null;
      const hasCreatedYearsFilter = createdYears !== null;
      const hasAnyFilter = hasMinChargesFilter || hasInactivityFilter || hasCreatedYearsFilter;

      // Build description of what we're querying
      let fetchDescription = 'Fetching items';
      if (statusParam) fetchDescription += ` for status(es): ${statusParam}`;
      if (hasAnyFilter) {
        const appliedFilters = [];
        if (hasMinChargesFilter) appliedFilters.push(`minCharges: ${minCharges}`);
        if (hasInactivityFilter) appliedFilters.push(`inactive for ${inactiveMonths} months`);
        if (hasCreatedYearsFilter) appliedFilters.push(`older than ${createdYears} years`);
        fetchDescription += ` with filters: ${appliedFilters.join(', ')}`;
      }
      if (libraryCode) fetchDescription += ` for library: ${libraryCode}`;
      if (collectionCode) fetchDescription += ` in collection: ${collectionCode}`;
      console.log(fetchDescription);

      // Build the base WHERE conditions
      let conditions = [];
      let params = [];
      let paramIndex = 1;
      let appliedFilters = [];

      // Handle status filtering (same as other routes)
      if (statusParam) {
        const statuses = statusParam.split(',').map(s => s.trim().toLowerCase());
        
        const statusMap = {
          'missing': 'MISSING',
          'lost': 'LOST-ASSUM',
          'claimed': 'LOST-CLAIM',
          'intransit': 'INTRANSIT',
          'on-loan': 'ON-LOAN',
          'available': 'AVAILABLE',
          'holds': 'HOLDS'
        };
        
        const validStatuses = Object.keys(statusMap);
        const invalidStatuses = statuses.filter(s => !validStatuses.includes(s));
        
        if (invalidStatuses.length > 0) {
          return res.status(400).json({
            error: 'Invalid status parameter(s)',
            validOptions: validStatuses,
            invalidProvided: invalidStatuses,
            examples: [
              '/results?status=missing',
              '/results?status=lost,claimed',
              '/results?status=on-loan,available'
            ]
          });
        }
        
        const databaseStatuses = statuses.map(s => statusMap[s]);
        
        if (databaseStatuses.length === 1) {
          conditions.push(`item_status = $${paramIndex}`);
          params.push(databaseStatuses[0]);
          paramIndex++;
        } else {
          const statusPlaceholders = databaseStatuses.map((_, i) => `$${paramIndex + i}`);
          conditions.push(`item_status IN (${statusPlaceholders.join(', ')})`);
          params.push(...databaseStatuses);
          paramIndex += databaseStatuses.length;
        }
      }
      
      if (libraryCode) {
        conditions.push(`item_library_code ILIKE $${paramIndex}`);
        params.push(`%${libraryCode}%`);
        paramIndex++;
      }
      
      if (collectionCode) {
        // Check if collectionCode contains comma (array of values)
        if (collectionCode.includes(',')) {
          const collectionCodes = collectionCode.split(',').map(code => code.trim());
          const collectionPlaceholders = collectionCodes.map((_, index) => `$${paramIndex + index}`).join(', ');
          conditions.push(`item_collection IN (${collectionPlaceholders})`);
          params.push(...collectionCodes);
          paramIndex += collectionCodes.length;
        } else {
          conditions.push(`item_collection ILIKE $${paramIndex}`);
          params.push(`%${collectionCode}%`);
          paramIndex++;
        }
      }

      // Apply filter conditions
      if (hasMinChargesFilter) {
        conditions.push(`item_legacy_total_charges >= $${paramIndex}`);
        params.push(minCharges);
        paramIndex++;
        appliedFilters.push({ type: 'minCharges', minCharges });
      }
      
      if (hasInactivityFilter) {
        const deadDate = new Date(Date.now() - inactiveMonths * 30 * 24 * 60 * 60 * 1000);
        conditions.push(`item_last_activity_date <= $${paramIndex}`);
        params.push(deadDate);
        paramIndex++;
        appliedFilters.push({ type: 'inactivity', inactiveMonths });
      }
      
      if (hasCreatedYearsFilter) {
        const oldDate = new Date(Date.now() - createdYears * 365 * 24 * 60 * 60 * 1000);
        conditions.push(`item_created_date <= $${paramIndex}`);
        params.push(oldDate);
        paramIndex++;
        appliedFilters.push({ type: 'createdYears', createdYears });
      }

      // Add date sanity check
      conditions.push("item_created_date >= '1970-01-01'");
      conditions.push("item_last_activity_date >= '1970-01-01'");

      // Construct the full query
      const query = `
        SELECT * FROM ${TABLES.SEARCHTABLE}
        ${conditions.length > 0 ? 'WHERE ' + conditions.join(' AND ') : ''}
      `;

      const result = await pool.query(query, params);

      // Get counts of items by status
      const onLoanItems = result.rows.filter(item => item.item_status === 'ON-LOAN');
      const missingItems = result.rows.filter(item => item.item_status === 'MISSING');
      const lostAssumedItems = result.rows.filter(item => item.item_status === 'LOST-ASSUM');
      const availableItems = result.rows.filter(item => 
        item.item_status !== 'ON-LOAN' && 
        item.item_status !== 'MISSING' && 
        item.item_status !== 'LOST-ASSUM'
      );

      // Calculate percentages
      const totalItems = result.rows.length;
      const onLoanPercentage = totalItems > 0 ? parseFloat(((onLoanItems.length / totalItems) * 100).toFixed(2)) : 0;
      const missingPercentage = totalItems > 0 ? parseFloat(((missingItems.length / totalItems) * 100).toFixed(2)) : 0;
      const lostAssumedPercentage = totalItems > 0 ? parseFloat(((lostAssumedItems.length / totalItems) * 100).toFixed(2)) : 0;
      const availablePercentage = totalItems > 0 ? parseFloat(((availableItems.length / totalItems) * 100).toFixed(2)) : 0;

      // Construct response
      const response = {
        totalItems: totalItems,
        onLoanItems: {
          count: onLoanItems.length,
          percentage: onLoanPercentage,
          items: onLoanItems
        },
        missingItems: {
          count: missingItems.length,
          percentage: missingPercentage,
          items: missingItems
        },
        lostAssumedItems: {
          count: lostAssumedItems.length,
          percentage: lostAssumedPercentage,
          items: lostAssumedItems
        },
        availableItems: {
          count: availableItems.length,
          percentage: availablePercentage,
          items: availableItems
        },
        criteria: { 
          appliedFilters,
          libraryCode, 
          collectionCode,
          status: statusParam,
          params: {
            minCharges: hasMinChargesFilter ? minCharges : null,
            inactiveMonths: hasInactivityFilter ? inactiveMonths : null,
            createdYears: hasCreatedYearsFilter ? createdYears : null
          }
        }
      };
      
      res.json(response);
    } catch (err) {
      // Log the full error details to help debug
      console.error('PostgreSQL error details:', err);
      
      // Send a more informative error response
      res.status(500).json({
        error: 'An error occurred while querying the database.',
        details: err.message,
        code: err.code || 'UNKNOWN'
      });
    }
  });

  return router;
};