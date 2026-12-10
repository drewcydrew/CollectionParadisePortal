const express = require('express');
const router = express.Router();

// Modified to use PostgreSQL pool
module.exports = function(pool, TABLES, cache) {
  // Create a caching middleware specifically for this router
  const cacheMiddleware = (duration) => {
    return (req, res, next) => {
      // Create a cache key from the request URL and query parameters
      const cacheKey = `weeding:${req.originalUrl}`;
      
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
  
      // Query to get distinct library codes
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
   * GET /items/count
   * Returns the count of items in the database, including both total and on-loan counts
   * Optional: Add filter parameters to calculate filtered counts
   * Supports arrays of parameters: ?collectionCode=A-FICTION,ACTION or ?libraryCode=LIB1,LIB2
   * Supports status filtering: ?status=missing,lost or ?status=on-loan
   */
  router.get('/count', cacheMiddleware(1200), async (req, res) => {
    try {
      const libraryCode = req.query.libraryCode;
      const collectionCode = req.query.collectionCode;
      const statusParam = req.query.status;
      
      // Optional filter parameters for excluded items calculation
      const minCharges = req.query.minCharges ? parseInt(req.query.minCharges, 10) : null;
      const inactiveMonths = req.query.inactiveMonths ? parseInt(req.query.inactiveMonths, 10) : null;
      const createdYears = req.query.createdYears ? parseInt(req.query.createdYears, 10) : null;

      // Determine which filters are active
      const hasMinChargesFilter = minCharges !== null;
      const hasInactivityFilter = inactiveMonths !== null;
      const hasCreatedYearsFilter = createdYears !== null;
      const hasAnyFilter = hasMinChargesFilter || hasInactivityFilter || hasCreatedYearsFilter;
      
      // Build base conditions without excluding any statuses
      let baseConditions = [];
      let params = [];
      let paramIndex = 1;
      
      // Handle status filtering (same as chartdata and allstatistics)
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
              '/count?status=missing',
              '/count?status=lost,claimed',
              '/count?status=on-loan,available'
            ]
          });
        }
        
        const databaseStatuses = statuses.map(s => statusMap[s]);
        
        if (databaseStatuses.length === 1) {
          baseConditions.push(`item_status = $${paramIndex}`);
          params.push(databaseStatuses[0]);
          paramIndex++;
        } else {
          const statusPlaceholders = databaseStatuses.map((_, i) => `$${paramIndex + i}`);
          baseConditions.push(`item_status IN (${statusPlaceholders.join(', ')})`);
          params.push(...databaseStatuses);
          paramIndex += databaseStatuses.length;
        }
      }
      
      if (libraryCode) {
        // Check if libraryCode contains comma (array of values)
        if (libraryCode.includes(',')) {
          const libraryCodes = libraryCode.split(',').map(code => code.trim());
          const libraryPlaceholders = libraryCodes.map((_, index) => `$${paramIndex + index}`).join(', ');
          baseConditions.push(`item_library_code IN (${libraryPlaceholders})`);
          params.push(...libraryCodes);
          paramIndex += libraryCodes.length;
        } else {
          baseConditions.push(`item_library_code ILIKE $${paramIndex}`);
          params.push(`%${libraryCode}%`);
          paramIndex++;
        }
      }
      
      if (collectionCode) {
        // Check if collectionCode contains comma (array of values)
        if (collectionCode.includes(',')) {
          const collectionCodes = collectionCode.split(',').map(code => code.trim());
          const collectionPlaceholders = collectionCodes.map((_, index) => `$${paramIndex + index}`).join(', ');
          baseConditions.push(`item_collection IN (${collectionPlaceholders})`);
          params.push(...collectionCodes);
          paramIndex += collectionCodes.length;
        } else {
          baseConditions.push(`item_collection ILIKE $${paramIndex}`);
          params.push(`%${collectionCode}%`);
          paramIndex++;
        }
      }

      // Apply optional filter parameters
      if (hasMinChargesFilter) {
        baseConditions.push(`item_legacy_total_charges >= $${paramIndex}`);
        params.push(minCharges);
        paramIndex++;
      }
      
      if (hasInactivityFilter) {
        const deadDate = new Date(Date.now() - inactiveMonths * 30 * 24 * 60 * 60 * 1000);
        baseConditions.push(`item_last_activity_date <= $${paramIndex}`);
        params.push(deadDate);
        paramIndex++;
      }
      
      if (hasCreatedYearsFilter) {
        const oldDate = new Date(Date.now() - createdYears * 365 * 24 * 60 * 60 * 1000);
        baseConditions.push(`item_created_date <= $${paramIndex}`);
        params.push(oldDate);
        paramIndex++;
      }

      // Only exclude invalid dates
      baseConditions.push("item_created_date >= '1970-01-01'");
      baseConditions.push("item_last_activity_date >= '1970-01-01'");

      // Create WHERE clause for the base query
      const whereClause = baseConditions.length > 0 ? `WHERE ${baseConditions.join(' AND ')}` : '';
      
      // Build description for logging
      let logDescription = 'Counting items';
      if (statusParam) logDescription += ` for status(es): ${statusParam}`;
      if (hasAnyFilter) {
        const appliedFilters = [];
        if (hasMinChargesFilter) appliedFilters.push(`minCharges: ${minCharges}`);
        if (hasInactivityFilter) appliedFilters.push(`inactive for ${inactiveMonths} months`);
        if (hasCreatedYearsFilter) appliedFilters.push(`older than ${createdYears} years`);
        logDescription += ` with filters: ${appliedFilters.join(', ')}`;
      }
      if (libraryCode) logDescription += ` for library: ${libraryCode}`;
      if (collectionCode) logDescription += ` and collection: ${collectionCode}`;
      console.log(logDescription);
  
      // First query: Get total count of all items
      const totalQuery = `
        SELECT COUNT(*) AS total_count 
        FROM ${TABLES.SEARCHTABLE}
        ${whereClause}
      `;
      
      // Second query: Get count of only ON-LOAN items
      const onLoanQuery = `
        SELECT COUNT(*) AS on_loan_count 
        FROM ${TABLES.SEARCHTABLE}
        ${whereClause ? whereClause + ' AND ' : 'WHERE '} item_status = 'ON-LOAN'
      `;

      // Third query: Get count of missing items
      const missingQuery = `
        SELECT COUNT(*) AS missing_count 
        FROM ${TABLES.SEARCHTABLE}
        ${whereClause ? whereClause + ' AND ' : 'WHERE '} item_status = 'MISSING'
      `;

      // Fourth query: Get count of lost-assumed items
      const lostAssumedQuery = `
        SELECT COUNT(*) AS lost_assumed_count 
        FROM ${TABLES.SEARCHTABLE}
        ${whereClause ? whereClause + ' AND ' : 'WHERE '} item_status = 'LOST-ASSUM'
      `;
      
      const [totalResult, onLoanResult, missingResult, lostAssumedResult] = await Promise.all([
        pool.query(totalQuery, params),
        pool.query(onLoanQuery, params),
        pool.query(missingQuery, params),
        pool.query(lostAssumedQuery, params)
      ]);
      
      const totalCount = parseInt(totalResult.rows[0].total_count);
      const onLoanCount = parseInt(onLoanResult.rows[0].on_loan_count);
      const missingCount = parseInt(missingResult.rows[0].missing_count);
      const lostAssumedCount = parseInt(lostAssumedResult.rows[0].lost_assumed_count);

      // Build response
      const response = {
        total: totalCount,
        onLoan: onLoanCount,
        missing: missingCount,
        lostAssumed: lostAssumedCount,
        available: totalCount - onLoanCount - missingCount - lostAssumedCount
      };

      // Add criteria if any filter is applied
      if (hasAnyFilter) {
        response.criteria = {
          libraryCode,
          collectionCode,
          status: statusParam,
          params: {
            minCharges: hasMinChargesFilter ? minCharges : null,
            inactiveMonths: hasInactivityFilter ? inactiveMonths : null,
            createdYears: hasCreatedYearsFilter ? createdYears : null
          }
        };
      }

      // Return counts as a JSON object
      res.json(response);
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

   /**
 * GET /chartdata
 * Returns basic chart data filtered by library and collection codes
 * Optional: Add filter parameters to calculate excluded items
 * Filtering is applied automatically when any filter parameters are provided
 * Supports arrays of parameters: ?collectionCode=A-FICTION,ACTION or ?libraryCode=LIB1,LIB2
 * Supports status filtering: ?status=missing,lost or ?status=on-loan
 */
router.get('/chartdata', cacheMiddleware(1200), async (req, res) => {
  try {
    const libraryCode = req.query.libraryCode;
    const collectionCode = req.query.collectionCode;
    const statusParam = req.query.status;
    
    // Optional filter parameters for excluded items calculation - matching allstatistics route
    const minCharges = req.query.minCharges ? parseInt(req.query.minCharges, 10) : null;
    const inactiveMonths = req.query.inactiveMonths ? parseInt(req.query.inactiveMonths, 10) : null;
    const createdYears = req.query.createdYears ? parseInt(req.query.createdYears, 10) : null;

    // Determine which filters are active
    const hasMinChargesFilter = minCharges !== null;
    const hasInactivityFilter = inactiveMonths !== null;
    const hasCreatedYearsFilter = createdYears !== null;
    const hasAnyFilter = hasMinChargesFilter || hasInactivityFilter || hasCreatedYearsFilter;

    // Build query conditions based on library and collection codes
    let baseConditions = [];
    let baseParams = [];
    let baseParamIndex = 1;

    // Handle status filtering (same as allstatistics)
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
            '/chartdata?status=missing',
            '/chartdata?status=lost,claimed',
            '/chartdata?status=on-loan,available'
          ]
        });
      }
      
      const databaseStatuses = statuses.map(s => statusMap[s]);
      
      if (databaseStatuses.length === 1) {
        baseConditions.push(`item_status = $${baseParamIndex}`);
        baseParams.push(databaseStatuses[0]);
        baseParamIndex++;
      } else {
        const statusPlaceholders = databaseStatuses.map((_, i) => `$${baseParamIndex + i}`);
        baseConditions.push(`item_status IN (${statusPlaceholders.join(', ')})`);
        baseParams.push(...databaseStatuses);
        baseParamIndex += databaseStatuses.length;
      }
    }

    if (libraryCode) {
      // Check if libraryCode contains comma (array of values)
      if (libraryCode.includes(',')) {
        const libraryCodes = libraryCode.split(',').map(code => code.trim());
        const libraryPlaceholders = libraryCodes.map((_, index) => `$${baseParamIndex + index}`).join(', ');
        baseConditions.push(`item_library_code IN (${libraryPlaceholders})`);
        baseParams.push(...libraryCodes);
        baseParamIndex += libraryCodes.length;
      } else {
        baseConditions.push(`item_library_code ILIKE $${baseParamIndex}`);
        baseParams.push(`%${libraryCode}%`);
        baseParamIndex++;
      }
    }

    if (collectionCode) {
      // Check if collectionCode contains comma (array of values)
      if (collectionCode.includes(',')) {
        const collectionCodes = collectionCode.split(',').map(code => code.trim());
        const collectionPlaceholders = collectionCodes.map((_, index) => `$${baseParamIndex + index}`).join(', ');
        baseConditions.push(`item_collection IN (${collectionPlaceholders})`);
        baseParams.push(...collectionCodes);
        baseParamIndex += collectionCodes.length;
      } else {
        baseConditions.push(`item_collection ILIKE $${baseParamIndex}`);
        baseParams.push(`%${collectionCode}%`);
        baseParamIndex++;
      }
    }

    // Always exclude invalid dates
    baseConditions.push("item_created_date >= '1970-01-01'");
    baseConditions.push("item_last_activity_date >= '1970-01-01'");

    // Get unfiltered total count (for excluded calculation)
    const unfilteredTotalQuery = `
      SELECT COUNT(*) AS unfiltered_total_count FROM ${TABLES.SEARCHTABLE}
      ${baseConditions.length > 0 ? 'WHERE ' + baseConditions.join(' AND ') : ''}
    `;

    const unfilteredTotalResult = await pool.query(unfilteredTotalQuery, baseParams);
    const unfilteredTotalCount = parseInt(unfilteredTotalResult.rows[0].unfiltered_total_count);

    // Build filtered conditions if any filter is specified
    let filteredConditions = [...baseConditions];
    let filteredParams = [...baseParams];
    let filteredParamIndex = baseParamIndex;

    if (hasAnyFilter) {
      // Apply minimum charges filter
      if (hasMinChargesFilter) {
        filteredConditions.push(`item_legacy_total_charges >= $${filteredParamIndex}`);
        filteredParams.push(minCharges);
        filteredParamIndex++;
      }
      
      // Apply inactivity filter
      if (hasInactivityFilter) {
        const deadDate = new Date(Date.now() - inactiveMonths * 30 * 24 * 60 * 60 * 1000);
        filteredConditions.push(`item_last_activity_date <= $${filteredParamIndex}`);
        filteredParams.push(deadDate);
        filteredParamIndex++;
      }
      
      // Apply created years filter (items older than specified years)
      if (hasCreatedYearsFilter) {
        const oldDate = new Date(Date.now() - createdYears * 365 * 24 * 60 * 60 * 1000);
        filteredConditions.push(`item_created_date <= $${filteredParamIndex}`);
        filteredParams.push(oldDate);
        filteredParamIndex++;
      }
    }

    // Use filtered conditions for main counts, or base conditions if no filter
    const activeConditions = hasAnyFilter ? filteredConditions : baseConditions;
    const activeParams = hasAnyFilter ? filteredParams : baseParams;

    // Get filtered total count and stats
    const totalQuery = `
      SELECT COUNT(*) AS total_count FROM ${TABLES.SEARCHTABLE}
      WHERE ${activeConditions.join(' AND ')}
    `;

    const statsQuery = `
      SELECT
        SUM(COALESCE(item_legacy_total_charges,0)) AS total_charges,
        MIN(item_created_date) AS earliest_date,
        MAX(item_created_date) AS latest_date
      FROM ${TABLES.SEARCHTABLE}
      WHERE ${activeConditions.join(' AND ')}
    `;

    const [totalResult, statsResult] = await Promise.all([
      pool.query(totalQuery, activeParams),
      pool.query(statsQuery, activeParams)
    ]);

    const totalCount = parseInt(totalResult.rows[0].total_count);
    const totalCharges = parseInt(statsResult.rows[0].total_charges) || 0;
    const earliestDate = statsResult.rows[0].earliest_date;
    const latestDate = statsResult.rows[0].latest_date;

    // Calculate excluded items
    const excludedItems = hasAnyFilter ? unfilteredTotalCount - totalCount : 0;

    // Get count of on-loan items (using filtered conditions)
    const onLoanQuery = `
      SELECT COUNT(*) AS on_loan_count FROM ${TABLES.SEARCHTABLE}
      WHERE ${activeConditions.join(' AND ')} AND item_status = 'ON-LOAN'
    `;

    // Get count of missing items (using filtered conditions)
    const missingQuery = `
      SELECT COUNT(*) AS missing_count FROM ${TABLES.SEARCHTABLE}
      WHERE ${activeConditions.join(' AND ')} AND item_status = 'MISSING'
    `;

    // Get count of lost-assumed items (using filtered conditions)
    const lostAssumedQuery = `
      SELECT COUNT(*) AS lost_assumed_count FROM ${TABLES.SEARCHTABLE}
      WHERE ${activeConditions.join(' AND ')} AND item_status = 'LOST-ASSUM'
    `;

    const [onLoanResult, missingResult, lostAssumedResult] = await Promise.all([
      pool.query(onLoanQuery, activeParams),
      pool.query(missingQuery, activeParams),
      pool.query(lostAssumedQuery, activeParams)
    ]);

    const onLoanCount = parseInt(onLoanResult.rows[0].on_loan_count);
    const missingCount = parseInt(missingResult.rows[0].missing_count);
    const lostAssumedCount = parseInt(lostAssumedResult.rows[0].lost_assumed_count);

    // Prepare the response object
    const response = {
      totalItems: totalCount,
      onLoanItems: onLoanCount,
      missingItems: missingCount,
      lostAssumedItems: lostAssumedCount,
      availableItems: totalCount - onLoanCount - missingCount - lostAssumedCount,
      totalCharges,
      earliestDate,
      latestDate,
      excludedItems: excludedItems,
      includedItems: totalCount,
      charts: {}
    };

    // Add criteria if any filter is applied
    if (hasAnyFilter) {
      const appliedFilters = [];
      if (hasMinChargesFilter) appliedFilters.push({ type: 'minCharges', minCharges });
      if (hasInactivityFilter) appliedFilters.push({ type: 'inactivity', inactiveMonths });
      if (hasCreatedYearsFilter) appliedFilters.push({ type: 'createdYears', createdYears });

      response.criteria = {
        appliedFilters,
        libraryCode,
        collectionCode,
        status: statusParam,
        params: {
          minCharges: hasMinChargesFilter ? minCharges : null,
          inactiveMonths: hasInactivityFilter ? inactiveMonths : null,
          createdYears: hasCreatedYearsFilter ? createdYears : null
        }
      };
    }

    const colorPalette = [
      '#FF6384', '#36A2EB', '#FFCE56', '#4BC0C0', '#9966FF',
      '#FF9F40', '#C9CBCF', '#7BC043', '#F37736'
    ];

    // 1. AGE chart (using filtered conditions for all calculations)
    const ageCategories = [
      { min: 0, max: 2, label: '0-2 years', color: colorPalette[0] },
      { min: 3, max: 5, label: '3-5 years', color: colorPalette[1] },
      { min: 6, max: 10, label: '6-10 years', color: colorPalette[2] },
      { min: 11, max: 15, label: '11-15 years', color: colorPalette[3] },
      { min: 16, max: Number.MAX_SAFE_INTEGER, label: '16+ years', color: colorPalette[4] }
    ];

    const ageQuery = `
      SELECT 
        EXTRACT(YEAR FROM NOW()) - EXTRACT(YEAR FROM item_created_date) as age_years,
        item_status
      FROM ${TABLES.SEARCHTABLE}
      WHERE ${activeConditions.join(' AND ')}
    `;
    const ageResult = await pool.query(ageQuery, activeParams);

    let ageCounts = Array(ageCategories.length).fill(0);
    let ageOnLoanCounts = Array(ageCategories.length).fill(0);
    let ageMissingCounts = Array(ageCategories.length).fill(0);
    let ageLostAssumedCounts = Array(ageCategories.length).fill(0);

    ageResult.rows.forEach(record => {
      const age = parseInt(record.age_years);
      const status = record.item_status;
      for (let i = 0; i < ageCategories.length; i++) {
        if (age >= ageCategories[i].min && age <= ageCategories[i].max) {
          ageCounts[i]++;
          if (status === 'ON-LOAN') ageOnLoanCounts[i]++;
          if (status === 'MISSING') ageMissingCounts[i]++;
          if (status === 'LOST-ASSUM') ageLostAssumedCounts[i]++;
          break;
        }
      }
    });

    const nonEmptyAgeIndices = ageCounts.map((count, i) => count > 0 ? i : -1).filter(i => i !== -1);
    const nonEmptyAgeCategories = nonEmptyAgeIndices.map(i => ageCategories[i]);
    const nonEmptyAgeCounts = nonEmptyAgeIndices.map(i => ageCounts[i]);
    const nonEmptyAgeOnLoanCounts = nonEmptyAgeIndices.map(i => ageOnLoanCounts[i]);
    const nonEmptyAgeMissingCounts = nonEmptyAgeIndices.map(i => ageMissingCounts[i]);
    const nonEmptyAgeLostAssumedCounts = nonEmptyAgeIndices.map(i => ageLostAssumedCounts[i]);

    // For each age category, get stats
    const ageItemsByCategory = await Promise.all(
      nonEmptyAgeCategories.map(async (category, index) => {
        const catCondition = [
          ...activeConditions,
          `(EXTRACT(YEAR FROM NOW()) - EXTRACT(YEAR FROM item_created_date)) >= ${category.min}`,
          `(EXTRACT(YEAR FROM NOW()) - EXTRACT(YEAR FROM item_created_date)) <= ${category.max}`
        ];
        const catQuery = `
          SELECT
            SUM(COALESCE(item_legacy_total_charges,0)) AS total_charges,
            MIN(item_created_date) AS earliest_date,
            MAX(item_created_date) AS latest_date
          FROM ${TABLES.SEARCHTABLE}
          WHERE ${catCondition.join(' AND ')}
        `;
        const catStats = await pool.query(catQuery, activeParams);
        
        const categoryData = {
          category: category.label,
          count: nonEmptyAgeCounts[index],
          onLoan: nonEmptyAgeOnLoanCounts[index],
          missing: nonEmptyAgeMissingCounts[index],
          lostAssumed: nonEmptyAgeLostAssumedCounts[index],
          available: nonEmptyAgeCounts[index] - nonEmptyAgeOnLoanCounts[index] - nonEmptyAgeMissingCounts[index] - nonEmptyAgeLostAssumedCounts[index],
          totalCharges: parseInt(catStats.rows[0].total_charges) || 0,
          earliestDate: catStats.rows[0].earliest_date,
          latestDate: catStats.rows[0].latest_date,
          color: category.color,
          excluded: 0
        };
        
        // Calculate excluded count if any filter is applied
        if (hasAnyFilter) {
          // Get unfiltered count for this age category
          const unfilteredCatCondition = [
            ...baseConditions,
            `(EXTRACT(YEAR FROM NOW()) - EXTRACT(YEAR FROM item_created_date)) >= ${category.min}`,
            `(EXTRACT(YEAR FROM NOW()) - EXTRACT(YEAR FROM item_created_date)) <= ${category.max}`
          ];
          const unfilteredCatQuery = `
            SELECT COUNT(*) AS unfiltered_count FROM ${TABLES.SEARCHTABLE}
            WHERE ${unfilteredCatCondition.join(' AND ')}
          `;
          const unfilteredResult = await pool.query(unfilteredCatQuery, baseParams);
          const unfilteredCount = parseInt(unfilteredResult.rows[0].unfiltered_count) || 0;
          categoryData.excluded = unfilteredCount - nonEmptyAgeCounts[index];
        }
        
        return categoryData;
      })
    );

    response.charts.age = {
      itemsByCategory: ageItemsByCategory
    };

    // 2. INACTIVITY chart
    const inactivityCategories = [
      { min: 0, max: 6, label: '0-6 months', color: colorPalette[0] },
      { min: 7, max: 12, label: '7-12 months', color: colorPalette[1] },
      { min: 13, max: 24, label: '1-2 years', color: colorPalette[2] },
      { min: 25, max: 36, label: '2-3 years', color: colorPalette[3] },
      { min: 37, max: Number.MAX_SAFE_INTEGER, label: '3+ years', color: colorPalette[4] }
    ];

    const inactivityQuery = `
      SELECT 
        EXTRACT(MONTH FROM AGE(NOW(), item_last_activity_date)) + 
        12 * EXTRACT(YEAR FROM AGE(NOW(), item_last_activity_date)) as inactive_months,
        item_status
      FROM ${TABLES.SEARCHTABLE}
      WHERE ${activeConditions.join(' AND ')}
    `;
    const inactivityResult = await pool.query(inactivityQuery, activeParams);

    let inactivityCounts = Array(inactivityCategories.length).fill(0);
    let inactivityOnLoanCounts = Array(inactivityCategories.length).fill(0);
    let inactivityMissingCounts = Array(inactivityCategories.length).fill(0);
    let inactivityLostAssumedCounts = Array(inactivityCategories.length).fill(0);

    inactivityResult.rows.forEach(record => {
      const inactive = parseInt(record.inactive_months);
      const status = record.item_status;
      for (let i = 0; i < inactivityCategories.length; i++) {
        if (inactive >= inactivityCategories[i].min && inactive <= inactivityCategories[i].max) {
          inactivityCounts[i]++;
          if (status === 'ON-LOAN') inactivityOnLoanCounts[i]++;
          if (status === 'MISSING') inactivityMissingCounts[i]++;
          if (status === 'LOST-ASSUM') inactivityLostAssumedCounts[i]++;
          break;
        }
      }
    });

    const nonEmptyInactivityIndices = inactivityCounts.map((count, i) => count > 0 ? i : -1).filter(i => i !== -1);
    const nonEmptyInactivityCategories = nonEmptyInactivityIndices.map(i => inactivityCategories[i]);
    const nonEmptyInactivityCounts = nonEmptyInactivityIndices.map(i => inactivityCounts[i]);
    const nonEmptyInactivityOnLoanCounts = nonEmptyInactivityIndices.map(i => inactivityOnLoanCounts[i]);
    const nonEmptyInactivityMissingCounts = nonEmptyInactivityIndices.map(i => inactivityMissingCounts[i]);
    const nonEmptyInactivityLostAssumedCounts = nonEmptyInactivityIndices.map(i => inactivityLostAssumedCounts[i]);

    const inactivityItemsByCategory = await Promise.all(
      nonEmptyInactivityCategories.map(async (category, index) => {
        const catCondition = [
          ...activeConditions,
          `(EXTRACT(MONTH FROM AGE(NOW(), item_last_activity_date)) + 12 * EXTRACT(YEAR FROM AGE(NOW(), item_last_activity_date))) >= ${category.min}`,
          `(EXTRACT(MONTH FROM AGE(NOW(), item_last_activity_date)) + 12 * EXTRACT(YEAR FROM AGE(NOW(), item_last_activity_date))) <= ${category.max}`
        ];
        const catQuery = `
          SELECT
            SUM(COALESCE(item_legacy_total_charges,0)) AS total_charges,
            MIN(item_created_date) AS earliest_date,
            MAX(item_created_date) AS latest_date
          FROM ${TABLES.SEARCHTABLE}
          WHERE ${catCondition.join(' AND ')}
        `;
        const catStats = await pool.query(catQuery, activeParams);
        
        const categoryData = {
          category: category.label,
          count: nonEmptyInactivityCounts[index],
          onLoan: nonEmptyInactivityOnLoanCounts[index],
          missing: nonEmptyInactivityMissingCounts[index],
          lostAssumed: nonEmptyInactivityLostAssumedCounts[index],
          available: nonEmptyInactivityCounts[index] - nonEmptyInactivityOnLoanCounts[index] - nonEmptyInactivityMissingCounts[index] - nonEmptyInactivityLostAssumedCounts[index],
          totalCharges: parseInt(catStats.rows[0].total_charges) || 0,
          earliestDate: catStats.rows[0].earliest_date,
          latestDate: catStats.rows[0].latest_date,
          color: category.color,
          excluded: 0
        };
        
        // Calculate excluded count if any filter is applied
        if (hasAnyFilter) {
          // Get unfiltered count for this inactivity category
          const unfilteredCatCondition = [
            ...baseConditions,
            `(EXTRACT(MONTH FROM AGE(NOW(), item_last_activity_date)) + 12 * EXTRACT(YEAR FROM AGE(NOW(), item_last_activity_date))) >= ${category.min}`,
            `(EXTRACT(MONTH FROM AGE(NOW(), item_last_activity_date)) + 12 * EXTRACT(YEAR FROM AGE(NOW(), item_last_activity_date))) <= ${category.max}`
          ];
          const unfilteredCatQuery = `
            SELECT COUNT(*) AS unfiltered_count FROM ${TABLES.SEARCHTABLE}
            WHERE ${unfilteredCatCondition.join(' AND ')}
          `;
          const unfilteredResult = await pool.query(unfilteredCatQuery, baseParams);
          const unfilteredCount = parseInt(unfilteredResult.rows[0].unfiltered_count) || 0;
          categoryData.excluded = unfilteredCount - nonEmptyInactivityCounts[index];
        }
        
        return categoryData;
      })
    );

    response.charts.inactivity = {
      itemsByCategory: inactivityItemsByCategory
    };

    // 3. CHARGES chart
    const chargesCategories = [
      { min: 0, max: 0, label: 'No checkouts', color: colorPalette[0] },
      { min: 1, max: 5, label: '1-5 checkouts', color: colorPalette[1] },
      { min: 6, max: 10, label: '6-10 checkouts', color: colorPalette[2] },
      { min: 11, max: 25, label: '11-25 checkouts', color: colorPalette[3] },
      { min: 26, max: 50, label: '26-50 checkouts', color: colorPalette[4] },
      { min: 51, max: Number.MAX_SAFE_INTEGER, label: '50+ checkouts', color: colorPalette[5] }
    ];

    const chargesQuery = `
      SELECT 
        item_legacy_total_charges as charges,
        item_status
      FROM ${TABLES.SEARCHTABLE}
      WHERE ${activeConditions.join(' AND ')}
    `;
    const chargesResult = await pool.query(chargesQuery, activeParams);

    let chargesCounts = Array(chargesCategories.length).fill(0);
    let chargesOnLoanCounts = Array(chargesCategories.length).fill(0);
    let chargesMissingCounts = Array(chargesCategories.length).fill(0);
    let chargesLostAssumedCounts = Array(chargesCategories.length).fill(0);

    chargesResult.rows.forEach(record => {
      const charges = parseInt(record.charges);
      const status = record.item_status;
      for (let i = 0; i < chargesCategories.length; i++) {
        if (charges >= chargesCategories[i].min && charges <= chargesCategories[i].max) {
          chargesCounts[i]++;
          if (status === 'ON-LOAN') chargesOnLoanCounts[i]++;
          if (status === 'MISSING') chargesMissingCounts[i]++;
          if (status === 'LOST-ASSUM') chargesLostAssumedCounts[i]++;
          break;
        }
      }
    });

    const nonEmptyChargesIndices = chargesCounts.map((count, i) => count > 0 ? i : -1).filter(i => i !== -1);
    const nonEmptyChargesCategories = nonEmptyChargesIndices.map(i => chargesCategories[i]);
    const nonEmptyChargesCounts = nonEmptyChargesIndices.map(i => chargesCounts[i]);
    const nonEmptyChargesOnLoanCounts = nonEmptyChargesIndices.map(i => chargesOnLoanCounts[i]);
    const nonEmptyChargesMissingCounts = nonEmptyChargesIndices.map(i => chargesMissingCounts[i]);
    const nonEmptyChargesLostAssumedCounts = nonEmptyChargesIndices.map(i => chargesLostAssumedCounts[i]);

    const chargesItemsByCategory = await Promise.all(
      nonEmptyChargesCategories.map(async (category, index) => {
        const catCondition = [
          ...activeConditions,
          `item_legacy_total_charges >= ${category.min}`,
          `item_legacy_total_charges <= ${category.max}`
        ];
        const catQuery = `
          SELECT
            SUM(COALESCE(item_legacy_total_charges,0)) AS total_charges,
            MIN(item_created_date) AS earliest_date,
            MAX(item_created_date) AS latest_date
          FROM ${TABLES.SEARCHTABLE}
          WHERE ${catCondition.join(' AND ')}
        `;
        const catStats = await pool.query(catQuery, activeParams);
        
        const categoryData = {
          category: category.label,
          count: nonEmptyChargesCounts[index],
          onLoan: nonEmptyChargesOnLoanCounts[index],
          missing: nonEmptyChargesMissingCounts[index],
          lostAssumed: nonEmptyChargesLostAssumedCounts[index],
          available: nonEmptyChargesCounts[index] - nonEmptyChargesOnLoanCounts[index] - nonEmptyChargesMissingCounts[index] - nonEmptyChargesLostAssumedCounts[index],
          totalCharges: parseInt(catStats.rows[0].total_charges) || 0,
          earliestDate: catStats.rows[0].earliest_date,
          latestDate: catStats.rows[0].latest_date,
          color: category.color,
          excluded: 0
        };
        
        // Calculate excluded count if any filter is applied
        if (hasAnyFilter) {
          // Get unfiltered count for this charges category
          const unfilteredCatCondition = [
            ...baseConditions,
            `item_legacy_total_charges >= ${category.min}`,
            `item_legacy_total_charges <= ${category.max}`
          ];
          const unfilteredCatQuery = `
            SELECT COUNT(*) AS unfiltered_count FROM ${TABLES.SEARCHTABLE}
            WHERE ${unfilteredCatCondition.join(' AND ')}
          `;
          const unfilteredResult = await pool.query(unfilteredCatQuery, baseParams);
          const unfilteredCount = parseInt(unfilteredResult.rows[0].unfiltered_count) || 0;
          categoryData.excluded = unfilteredCount - nonEmptyChargesCounts[index];
        }
        
        return categoryData;
      })
    );

    response.charts.charges = {
      itemsByCategory: chargesItemsByCategory
    };

    // 4. LIBRARY chart
    const libraryQuery = `
      SELECT 
        item_library_code as library_code,
        COUNT(*) as count,
        SUM(CASE WHEN item_status = 'ON-LOAN' THEN 1 ELSE 0 END) as on_loan_count,
        SUM(CASE WHEN item_status = 'MISSING' THEN 1 ELSE 0 END) as missing_count,
        SUM(CASE WHEN item_status = 'LOST-ASSUM' THEN 1 ELSE 0 END) as lost_assumed_count
      FROM ${TABLES.SEARCHTABLE}
      ${activeConditions.length > 0 ? 'WHERE ' + activeConditions.join(' AND ') : ''}
      GROUP BY item_library_code
      ORDER BY COUNT(*) DESC
    `;
    const libraryResult = await pool.query(libraryQuery, activeParams);

    const libraryCategories = await Promise.all(
      libraryResult.rows.map(async (record, index) => {
        const catCondition = [
          ...activeConditions,
          record.library_code ? `item_library_code = $${activeParams.length + 1}` : `item_library_code IS NULL`
        ];
        const catParams = record.library_code ? [...activeParams, record.library_code] : activeParams;
        const catQuery = `
          SELECT
            SUM(COALESCE(item_legacy_total_charges,0)) AS total_charges,
            MIN(item_created_date) AS earliest_date,
            MAX(item_created_date) AS latest_date
          FROM ${TABLES.SEARCHTABLE}
          WHERE ${catCondition.join(' AND ')}
        `;
        const catStats = await pool.query(catQuery, catParams);
        const onLoan = parseInt(record.on_loan_count);
        const missing = parseInt(record.missing_count);
        const lostAssumed = parseInt(record.lost_assumed_count);
        const total = parseInt(record.count);
        
        const categoryData = {
          category: record.library_code || 'Unknown',
          count: total,
          onLoan: onLoan,
          missing: missing,
          lostAssumed: lostAssumed,
          available: total - onLoan - missing - lostAssumed,
          totalCharges: parseInt(catStats.rows[0].total_charges) || 0,
          earliestDate: catStats.rows[0].earliest_date,
          latestDate: catStats.rows[0].latest_date,
          color: colorPalette[index % colorPalette.length],
          excluded: 0
        };

        // Calculate excluded count if any filter is applied
        if (hasAnyFilter) {
          // Get unfiltered count for this library
          const unfilteredCatCondition = [
            ...baseConditions,
            record.library_code ? `item_library_code = $${baseParams.length + 1}` : `item_library_code IS NULL`
          ];
          const unfilteredCatParams = record.library_code ? [...baseParams, record.library_code] : baseParams;
          const unfilteredCatQuery = `
            SELECT COUNT(*) AS unfiltered_count FROM ${TABLES.SEARCHTABLE}
            WHERE ${unfilteredCatCondition.join(' AND ')}
          `;
          const unfilteredResult = await pool.query(unfilteredCatQuery, unfilteredCatParams);
          const unfilteredCount = parseInt(unfilteredResult.rows[0].unfiltered_count) || 0;
          categoryData.excluded = unfilteredCount - total;
        }

        return categoryData;
      })
    );

    response.charts.library = {
      itemsByCategory: libraryCategories
    };

    // 5. STATUS chart
    const statusQuery = `
      SELECT 
        item_status as status,
        COUNT(*) as count
      FROM ${TABLES.SEARCHTABLE}
      ${activeConditions.length > 0 ? 'WHERE ' + activeConditions.join(' AND ') : ''}
      GROUP BY item_status
      ORDER BY COUNT(*) DESC
    `;
    const statusResult = await pool.query(statusQuery, activeParams);

    const statusCategories = await Promise.all(
      statusResult.rows.map(async (record, index) => {
        const catCondition = [
          ...activeConditions,
          record.status ? `item_status = $${activeParams.length + 1}` : `item_status IS NULL`
        ];
        const catParams = record.status ? [...activeParams, record.status] : activeParams;
        const catQuery = `
          SELECT
            SUM(COALESCE(item_legacy_total_charges,0)) AS total_charges,
            MIN(item_created_date) AS earliest_date,
            MAX(item_created_date) AS latest_date
          FROM ${TABLES.SEARCHTABLE}
          WHERE ${catCondition.join(' AND ')}
        `;
        const catStats = await pool.query(catQuery, catParams);
        const count = parseInt(record.count);
        const status = record.status;
        
        const categoryData = {
          category: status || 'Unknown',
          count: count,
          onLoan: status === 'ON-LOAN' ? count : 0,
          missing: status === 'MISSING' ? count : 0,
          lostAssumed: status === 'LOST-ASSUM' ? count : 0,
          available: (status !== 'ON-LOAN' && status !== 'MISSING' && status !== 'LOST-ASSUM') ? count : 0,
          totalCharges: parseInt(catStats.rows[0].total_charges) || 0,
          earliestDate: catStats.rows[0].earliest_date,
          latestDate: catStats.rows[0].latest_date,
          color: colorPalette[index % colorPalette.length],
          excluded: 0
        };

        // Calculate excluded count if any filter is applied
        if (hasAnyFilter) {
          // Get unfiltered count for this status
          const unfilteredCatCondition = [
            ...baseConditions,
            record.status ? `item_status = $${baseParams.length + 1}` : `item_status IS NULL`
          ];
          const unfilteredCatParams = record.status ? [...baseParams, record.status] : baseParams;
          const unfilteredCatQuery = `
            SELECT COUNT(*) AS unfiltered_count FROM ${TABLES.SEARCHTABLE}
            WHERE ${unfilteredCatCondition.join(' AND ')}
          `;
          const unfilteredResult = await pool.query(unfilteredCatQuery, unfilteredCatParams);
          const unfilteredCount = parseInt(unfilteredResult.rows[0].unfiltered_count) || 0;
          categoryData.excluded = unfilteredCount - count;
        }

        return categoryData;
      })
    );

    response.charts.status = {
      itemsByCategory: statusCategories
    };

    // 6. COLLECTION chart
    const collectionQuery = `
      SELECT 
        item_collection as collection,
        COUNT(*) as count,
        SUM(CASE WHEN item_status = 'ON-LOAN' THEN 1 ELSE 0 END) as on_loan_count,
        SUM(CASE WHEN item_status = 'MISSING' THEN 1 ELSE 0 END) as missing_count,
        SUM(CASE WHEN item_status = 'LOST-ASSUM' THEN 1 ELSE 0 END) as lost_assumed_count
      FROM ${TABLES.SEARCHTABLE}
      ${activeConditions.length > 0 ? 'WHERE ' + activeConditions.join(' AND ') : ''}
      GROUP BY item_collection
      ORDER BY COUNT(*) DESC
    `;
    const collectionResult = await pool.query(collectionQuery, activeParams);

    const collectionCategories = await Promise.all(
      collectionResult.rows.map(async (record, index) => {
        const catCondition = [
          ...activeConditions,
          record.collection ? `item_collection = $${activeParams.length + 1}` : `item_collection IS NULL`
        ];
        const catParams = record.collection ? [...activeParams, record.collection] : activeParams;
        const catQuery = `
          SELECT
            SUM(COALESCE(item_legacy_total_charges,0)) AS total_charges,
            MIN(item_created_date) AS earliest_date,
            MAX(item_created_date) AS latest_date
          FROM ${TABLES.SEARCHTABLE}
          WHERE ${catCondition.join(' AND ')}
        `;
        const catStats = await pool.query(catQuery, catParams);
        const onLoan = parseInt(record.on_loan_count);
        const missing = parseInt(record.missing_count);
        const lostAssumed = parseInt(record.lost_assumed_count);
        const total = parseInt(record.count);
        
        const categoryData = {
          category: record.collection || 'Unknown',
          count: total,
          onLoan: onLoan,
          missing: missing,
          lostAssumed: lostAssumed,
          available: total - onLoan - missing - lostAssumed,
          totalCharges: parseInt(catStats.rows[0].total_charges) || 0,
          earliestDate: catStats.rows[0].earliest_date,
          latestDate: catStats.rows[0].latest_date,
          color: colorPalette[index % colorPalette.length],
          excluded: 0
        };

        // Calculate excluded count if any filter is applied
        if (hasAnyFilter) {
          // Get unfiltered count for this collection
          const unfilteredCatCondition = [
            ...baseConditions,
            record.collection ? `item_collection = $${baseParams.length + 1}` : `item_collection IS NULL`
          ];
          const unfilteredCatParams = record.collection ? [...baseParams, record.collection] : baseParams;
          const unfilteredCatQuery = `
            SELECT COUNT(*) AS unfiltered_count FROM ${TABLES.SEARCHTABLE}
            WHERE ${unfilteredCatCondition.join(' AND ')}
          `;
          const unfilteredResult = await pool.query(unfilteredCatQuery, unfilteredCatParams);
          const unfilteredCount = parseInt(unfilteredResult.rows[0].unfiltered_count) || 0;
          categoryData.excluded = unfilteredCount - total;
        }

        return categoryData;
      })
    );

    response.charts.collection = {
      itemsByCategory: collectionCategories
    };

    // Send the complete response with all chart data
    res.json(response);

  } catch (err) {
    console.error('PostgreSQL error details:', err);
    res.status(500).json({
      error: 'An error occurred while generating chart data.',
      details: err.message,
      code: err.code || 'UNKNOWN'
    });
  }
});



  return router;
};