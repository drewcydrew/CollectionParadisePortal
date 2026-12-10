const express = require('express');
const router = express.Router();

// Modified to use PostgreSQL pool
module.exports = function(pool, TABLES, cache) {
  // Create a caching middleware specifically for this router
  const cacheMiddleware = (duration) => {
    return (req, res, next) => {
      // Create a cache key from the request URL and query parameters
      const cacheKey = `transfers:${req.originalUrl}`;
      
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
 * Returns items for transfer based on various criteria
 * Now includes on-loan items in the results
 */
router.get('/results', cacheMiddleware(1200), async (req, res) => {
  try {
    const libraryCode = req.query.libraryCode;
    const collectionCode = req.query.collectionCode;
    // Optional parameters
    const minCharges = req.query.minCharges ? parseInt(req.query.minCharges, 10) : null;
    const inactiveMonths = req.query.inactiveMonths ? parseInt(req.query.inactiveMonths, 10) : null;
    const createdYears = req.query.createdYears ? parseInt(req.query.createdYears, 10) : null;
    
    // Build description of what we're querying
    let fetchDescription = 'Fetching transfer items';
    if (libraryCode) fetchDescription += ` for library: ${libraryCode}`;
    if (collectionCode) fetchDescription += ` and collection: ${collectionCode}`;
    if (minCharges) fetchDescription += `, min charges: ${minCharges}`;
    if (inactiveMonths) fetchDescription += `, inactive for ${inactiveMonths} months`;
    if (createdYears) fetchDescription += `, older than ${createdYears} years`;
    console.log(fetchDescription);

    let conditions = [];
    let params = [];
    let paramIndex = 1;
    
    // Add library code filter if provided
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

    // Add condition for createdYears (items older than X years) if provided
    if (createdYears !== null) {
      conditions.push(`item_created_date <= $${paramIndex}`);
      params.push(new Date(Date.now() - createdYears * 365 * 24 * 60 * 60 * 1000));
      paramIndex++;
    }

    // Add condition for minCharges if provided
    if (minCharges !== null) {
      conditions.push(`item_legacy_total_charges >= $${paramIndex}`);
      params.push(minCharges);
      paramIndex++;
    }

    // Add condition for inactiveMonths if provided
    if (inactiveMonths !== null) {
      conditions.push(`item_last_activity_date <= $${paramIndex}`);
      params.push(new Date(Date.now() - inactiveMonths * 30 * 24 * 60 * 60 * 1000));
      paramIndex++;
    }

    conditions.push("item_created_date >= '1970-01-01'"); 
    
    // REMOVED: Exclusion of on-loan items
    // conditions.push("item_status NOT IN ('ON-LOAN', 'LOST-ASSUM', 'HOLDS', 'INTRANSIT', 'MISSING')");

    const query = `
      SELECT * FROM ${TABLES.SEARCHTABLE}
      WHERE ${conditions.join(' AND ')}
    `;

    const result = await pool.query(query, params);
    
    // Separate items by status
    const onLoanItems = result.rows.filter(item => item.item_status === 'ON-LOAN');
    const availableItems = result.rows.filter(item => item.item_status !== 'ON-LOAN');
    
    // Also categorize "problem" items (those with special statuses)
    const problemStatusList = ['LOST-ASSUM', 'HOLDS', 'INTRANSIT', 'MISSING'];
    const problemItems = result.rows.filter(item => problemStatusList.includes(item.item_status));
    const trulyAvailableItems = availableItems.filter(item => !problemStatusList.includes(item.item_status));
    
    // Calculate percentages
    const totalItems = result.rows.length;
    const onLoanPercentage = totalItems > 0 ? parseFloat(((onLoanItems.length / totalItems) * 100).toFixed(2)) : 0;
    const availablePercentage = totalItems > 0 ? parseFloat(((availableItems.length / totalItems) * 100).toFixed(2)) : 0;
    const problemPercentage = totalItems > 0 ? parseFloat(((problemItems.length / totalItems) * 100).toFixed(2)) : 0;
    const trulyAvailablePercentage = totalItems > 0 ? parseFloat(((trulyAvailableItems.length / totalItems) * 100).toFixed(2)) : 0;

    // Group problem items by their status
    const problemItemsByStatus = {};
    problemItems.forEach(item => {
      if (!problemItemsByStatus[item.item_status]) {
        problemItemsByStatus[item.item_status] = [];
      }
      problemItemsByStatus[item.item_status].push(item);
    });

    // Create the breakdown of problem items
    const problemBreakdown = Object.keys(problemItemsByStatus).map(status => ({
      status: status,
      count: problemItemsByStatus[status].length,
      percentage: totalItems > 0 ? parseFloat(((problemItemsByStatus[status].length / totalItems) * 100).toFixed(2)) : 0,
      items: problemItemsByStatus[status]
    }));

    // Return a comprehensive response
    res.json({
      totalItems: totalItems,
      onLoanItems: {
        count: onLoanItems.length,
        percentage: onLoanPercentage,
        items: onLoanItems
      },
      availableItems: {
        count: availableItems.length,
        percentage: availablePercentage,
        items: availableItems
      },
      breakdownByStatus: {
        trulyAvailable: {
          count: trulyAvailableItems.length,
          percentage: trulyAvailablePercentage,
          description: "Items available for transfer (no holds, not missing, etc.)"
        },
        onLoan: {
          count: onLoanItems.length,
          percentage: onLoanPercentage,
          description: "Items currently checked out to patrons"
        },
        problemStatuses: {
          count: problemItems.length,
          percentage: problemPercentage,
          description: "Items with special statuses that may not be available for transfer",
          breakdown: problemBreakdown
        }
      },
      // Include all items in a flat array for backward compatibility
      items: result.rows,
      criteria: {
        libraryCode,
        collectionCode,
        params: {
          minCharges: minCharges !== null ? { minCharges } : null,
          inactiveMonths: inactiveMonths !== null ? { inactiveMonths } : null,
          createdYears: createdYears !== null ? { createdYears } : null
        }
      }
    });
  } catch (err) {
    console.error('PostgreSQL error details:', err);
    res.status(500).json({
      error: 'An error occurred while querying transfer items.',
      details: err.message,
      code: err.code || 'UNKNOWN'
    });
  }
});

  /**
 * GET /agestatistics
 * Returns comprehensive age statistics data for items
 */
router.get('/agestatistics', cacheMiddleware(1200), async (req, res) => {
    try {
      const libraryCode = req.query.libraryCode;
      const collectionCode = req.query.collectionCode;
      const minCharges = req.query.minCharges ? parseInt(req.query.minCharges, 10) : null;
      const inactiveMonths = req.query.inactiveMonths ? parseInt(req.query.inactiveMonths, 10) : null;
      const createdYears = req.query.createdYears ? parseInt(req.query.createdYears, 10) : null;
      
      let conditions = [];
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
  
      // Add condition for createdYears (items older than X years) if provided
      if (createdYears !== null) {
        conditions.push(`item_created_date <= $${paramIndex}`);
        params.push(new Date(Date.now() - createdYears * 365 * 24 * 60 * 60 * 1000));
        paramIndex++;
      }
  
      // Add condition for minCharges if provided
      if (minCharges !== null) {
        conditions.push(`item_legacy_total_charges >= $${paramIndex}`);
        params.push(minCharges);
        paramIndex++;
      }
  
      // Add condition for inactiveMonths if provided
      if (inactiveMonths !== null) {
        conditions.push(`item_last_activity_date <= $${paramIndex}`);
        params.push(new Date(Date.now() - inactiveMonths * 30 * 24 * 60 * 60 * 1000));
        paramIndex++;
      }
      
      // Add date sanity check - filter out dates before 1970 as they're likely errors
      conditions.push("item_created_date >= '1970-01-01'"); 
      conditions.push("item_status NOT IN ('ON-LOAN', 'LOST-ASSUM', 'HOLDS', 'INTRANSIT', 'MISSING')");
      
      const whereClause = conditions.length > 0 ? 'WHERE ' + conditions.join(' AND ') : '';
      
      // Build dynamic log message
      let logMsg = 'Fetching age statistics';
      if (libraryCode) logMsg += ` for library: ${libraryCode}`;
      if (collectionCode) logMsg += ` and collection: ${collectionCode}`;
      if (minCharges) logMsg += `, min charges: ${minCharges}`;
      if (inactiveMonths) logMsg += `, inactive for ${inactiveMonths} months`;
      if (createdYears) logMsg += `, older than ${createdYears} years`;
      
      console.log(logMsg);
  
      // Get all age data in one query
      const query = `
        SELECT 
          EXTRACT(YEAR FROM NOW()) - EXTRACT(YEAR FROM item_created_date) as age_years,
          item_created_date as created_date
        FROM ${TABLES.SEARCHTABLE}
        ${whereClause}
        ORDER BY age_years
      `;
  
      const result = await pool.query(query, params);
      
      if (result.rows.length === 0) {
        return res.status(404).json({ 
          error: 'No items found for the specified criteria',
          criteria: { libraryCode, collectionCode, minCharges, inactiveMonths, createdYears }
        });
      }
  
      // Extract ages into an array
      const ages = result.rows.map(record => parseInt(record.age_years));
      
      // Calculate statistics
      const min_age = Math.min(...ages);
      const max_age = Math.max(...ages);
      const avg_age = ages.reduce((a, b) => a + b, 0) / ages.length;
      
      // Get the current year for context
      const currentYear = new Date().getFullYear();
      
      // Create a frequency distribution by year
      const yearFrequency = {};
      result.rows.forEach(record => {
        const year = new Date(record.created_date).getFullYear();
        yearFrequency[year] = (yearFrequency[year] || 0) + 1;
      });
      
      // Sort the years for the distribution
      const yearDistribution = Object.entries(yearFrequency)
        .map(([year, count]) => ({ year: parseInt(year), count }))
        .sort((a, b) => a.year - b.year);
      
      // Return combined response
      res.json({
        count: ages.length,
        age_years: {
          min_age: min_age,
          max_age: max_age,
          avg_age: avg_age.toFixed(2),
          current_year: currentYear,
          distribution: ages
        },
        year_frequency: yearDistribution,
        criteria: {
          libraryCode,
          collectionCode,
          minCharges,
          inactiveMonths,
          createdYears
        }
      });
  
    } catch (err) {
      console.error('PostgreSQL error details:', err);
      res.status(500).json({
        error: 'An error occurred while querying age statistics.',
        details: err.message,
        code: err.code || 'UNKNOWN'
      });
    }
  });

  /**
 * GET /inactivitystatistics
 * Returns comprehensive inactivity statistics data for items
 */
router.get('/inactivitystatistics', cacheMiddleware(1200), async (req, res) => {
    try {
      const libraryCode = req.query.libraryCode;
      const collectionCode = req.query.collectionCode;
      const minCharges = req.query.minCharges ? parseInt(req.query.minCharges, 10) : null;
      const inactiveMonths = req.query.inactiveMonths ? parseInt(req.query.inactiveMonths, 10) : null;
      const createdYears = req.query.createdYears ? parseInt(req.query.createdYears, 10) : null;
      
      let conditions = [];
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
  
      // Add condition for createdYears (items older than X years) if provided
      if (createdYears !== null) {
        conditions.push(`item_created_date <= $${paramIndex}`);
        params.push(new Date(Date.now() - createdYears * 365 * 24 * 60 * 60 * 1000));
        paramIndex++;
      }
  
      // Add condition for minCharges if provided
      if (minCharges !== null) {
        conditions.push(`item_legacy_total_charges >= $${paramIndex}`);
        params.push(minCharges);
        paramIndex++;
      }
  
      // Add condition for inactiveMonths if provided
      if (inactiveMonths !== null) {
        conditions.push(`item_last_activity_date <= $${paramIndex}`);
        params.push(new Date(Date.now() - inactiveMonths * 30 * 24 * 60 * 60 * 1000));
        paramIndex++;
      }
      
      // Add date sanity check - filter out dates before 1970 as they're likely errors
      conditions.push("item_last_activity_date >= '1970-01-01'"); 
      conditions.push("item_status NOT IN ('ON-LOAN', 'LOST-ASSUM', 'HOLDS', 'INTRANSIT', 'MISSING')");
      
      const whereClause = conditions.length > 0 ? 'WHERE ' + conditions.join(' AND ') : '';
      
      // Build dynamic log message
      let logMsg = 'Fetching inactivity statistics';
      if (libraryCode) logMsg += ` for library: ${libraryCode}`;
      if (collectionCode) logMsg += ` and collection: ${collectionCode}`;
      if (minCharges) logMsg += `, min charges: ${minCharges}`;
      if (inactiveMonths) logMsg += `, inactive for ${inactiveMonths} months`;
      if (createdYears) logMsg += `, older than ${createdYears} years`;
      
      console.log(logMsg);
  
      // Get all inactivity data in one query
      // Calculate months since last activity using PostgreSQL AGE function
      const query = `
        SELECT 
          EXTRACT(MONTH FROM AGE(NOW(), item_last_activity_date)) + 
          12 * EXTRACT(YEAR FROM AGE(NOW(), item_last_activity_date)) as inactive_months,
          item_last_activity_date as last_activity_date
        FROM ${TABLES.SEARCHTABLE}
        ${whereClause}
        ORDER BY inactive_months
      `;
  
      const result = await pool.query(query, params);
      
      if (result.rows.length === 0) {
        return res.status(404).json({ 
          error: 'No items found for the specified criteria',
          criteria: { libraryCode, collectionCode, minCharges, inactiveMonths, createdYears }
        });
      }
  
      // Extract inactivity months into an array
      const inactivityPeriods = result.rows.map(record => parseInt(record.inactive_months));
      
      // Calculate statistics
      const min_inactive = Math.min(...inactivityPeriods);
      const max_inactive = Math.max(...inactivityPeriods);
      const avg_inactive = inactivityPeriods.reduce((a, b) => a + b, 0) / inactivityPeriods.length;
      
      // Get the current date for context
      const currentDate = new Date();
      
      // Create a frequency distribution by year-month of last activity
      const yearMonthFrequency = {};
      result.rows.forEach(record => {
        const date = new Date(record.last_activity_date);
        const yearMonth = `${date.getFullYear()}-${(date.getMonth() + 1).toString().padStart(2, '0')}`;
        yearMonthFrequency[yearMonth] = (yearMonthFrequency[yearMonth] || 0) + 1;
      });
      
      // Sort the year-months for the distribution
      const activityDistribution = Object.entries(yearMonthFrequency)
        .map(([yearMonth, count]) => {
          const [year, month] = yearMonth.split('-').map(n => parseInt(n));
          return { year, month, count, yearMonth };
        })
        .sort((a, b) => {
          if (a.year !== b.year) return a.year - b.year;
          return a.month - b.month;
        });
      
      // Return combined response
      res.json({
        count: inactivityPeriods.length,
        inactivity_months: {
          min_inactive: min_inactive,
          max_inactive: max_inactive,
          avg_inactive: avg_inactive.toFixed(2),
          current_date: currentDate.toISOString().split('T')[0],
          distribution: inactivityPeriods
        },
        activity_frequency: activityDistribution,
        criteria: {
          libraryCode,
          collectionCode,
          minCharges,
          inactiveMonths,
          createdYears
        }
      });
  
    } catch (err) {
      console.error('PostgreSQL error details:', err);
      res.status(500).json({
        error: 'An error occurred while querying inactivity statistics.',
        details: err.message,
        code: err.code || 'UNKNOWN'
      });
    }
  });


/**
 * GET /borrowstatistics
 * Returns comprehensive borrow statistics data for items
 */
router.get('/borrowstatistics', cacheMiddleware(1200), async (req, res) => {
    try {
      const libraryCode = req.query.libraryCode;
      const collectionCode = req.query.collectionCode;
      const minCharges = req.query.minCharges ? parseInt(req.query.minCharges, 10) : null;
      const inactiveMonths = req.query.inactiveMonths ? parseInt(req.query.inactiveMonths, 10) : null;
      const createdYears = req.query.createdYears ? parseInt(req.query.createdYears, 10) : null;
      
      let conditions = [];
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
  
      // Add condition for createdYears (items older than X years) if provided
      if (createdYears !== null) {
        conditions.push(`item_created_date <= $${paramIndex}`);
        params.push(new Date(Date.now() - createdYears * 365 * 24 * 60 * 60 * 1000));
        paramIndex++;
      }
  
      // Add condition for minCharges if provided
      if (minCharges !== null) {
        conditions.push(`item_legacy_total_charges >= $${paramIndex}`);
        params.push(minCharges);
        paramIndex++;
      }
  
      // Add condition for inactiveMonths if provided
      if (inactiveMonths !== null) {
        conditions.push(`item_last_activity_date <= $${paramIndex}`);
        params.push(new Date(Date.now() - inactiveMonths * 30 * 24 * 60 * 60 * 1000));
        paramIndex++;
      }
      
      // Add date sanity check - filter out dates before 1970 as they're likely errors
      conditions.push("item_created_date >= '1970-01-01'"); 
      conditions.push("item_status NOT IN ('ON-LOAN', 'LOST-ASSUM', 'HOLDS', 'INTRANSIT', 'MISSING')");
      
      const whereClause = conditions.length > 0 ? 'WHERE ' + conditions.join(' AND ') : '';
      
      // Build dynamic log message
      let logMsg = 'Fetching borrow statistics';
      if (libraryCode) logMsg += ` for library: ${libraryCode}`;
      if (collectionCode) logMsg += ` and collection: ${collectionCode}`;
      if (minCharges) logMsg += `, min charges: ${minCharges}`;
      if (inactiveMonths) logMsg += `, inactive for ${inactiveMonths} months`;
      if (createdYears) logMsg += `, older than ${createdYears} years`;
      
      console.log(logMsg);
  
      // Get all charge data in one query
      const query = `
        SELECT 
          item_legacy_total_charges as charges,
          EXTRACT(YEAR FROM NOW()) - EXTRACT(YEAR FROM item_created_date) as age_years
        FROM ${TABLES.SEARCHTABLE}
        ${whereClause}
        ORDER BY charges
      `;
  
      const result = await pool.query(query, params);
      
      if (result.rows.length === 0) {
        return res.status(404).json({ 
          error: 'No items found for the specified criteria',
          criteria: { libraryCode, collectionCode, minCharges, inactiveMonths, createdYears }
        });
      }
  
      // Extract charges into arrays
      const charges = result.rows.map(record => parseInt(record.charges));
      const ages = result.rows.map(record => parseInt(record.age_years));
      
      // Calculate statistics
      const min_charges = Math.min(...charges);
      const max_charges = Math.max(...charges);
      const avg_charges = charges.reduce((a, b) => a + b, 0) / charges.length;
      const min_age = Math.min(...ages);
      const max_age = Math.max(...ages);
      
      // Return combined response
      res.json({
        count: charges.length,
        charges: {
          min_charges: min_charges,
          max_charges: max_charges,
          charges: charges
        },
      });
  
    } catch (err) {
      console.error('PostgreSQL error details:', err);
      res.status(500).json({
        error: 'An error occurred while querying borrow statistics.',
        details: err.message,
        code: err.code || 'UNKNOWN'
      });
    }
  });

  /**
 * GET /count
 * Returns the count of items for transfer based on various criteria
 */
router.get('/count', cacheMiddleware(1200), async (req, res) => {
  try {
    const libraryCode = req.query.libraryCode;
    const collectionCode = req.query.collectionCode;
    const minCharges = req.query.minCharges ? parseInt(req.query.minCharges, 10) : null;
    const inactiveMonths = req.query.inactiveMonths ? parseInt(req.query.inactiveMonths, 10) : null;
    const createdYears = req.query.createdYears ? parseInt(req.query.createdYears, 10) : null;
    
    // Build description of what we're counting
    let countDescription = 'Counting transfer items';
    if (libraryCode) countDescription += ` for library: ${libraryCode}`;
    if (collectionCode) countDescription += ` in collection: ${collectionCode}`;
    if (minCharges) countDescription += ` with min charges: ${minCharges}`;
    if (inactiveMonths) countDescription += ` inactive for ${inactiveMonths} months`;
    if (createdYears) countDescription += ` older than ${createdYears} years`;
    console.log(countDescription);

    let conditions = [];
    let params = [];
    let paramIndex = 1;
    
    // Add library code filter if provided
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

    if (createdYears !== null) {
      conditions.push(`item_created_date <= $${paramIndex}`);
      params.push(new Date(Date.now() - createdYears * 365 * 24 * 60 * 60 * 1000));
      paramIndex++;
    }

    if (minCharges !== null) {
      conditions.push(`item_legacy_total_charges >= $${paramIndex}`);
      params.push(minCharges);
      paramIndex++;
    }

    if (inactiveMonths !== null) {
      conditions.push(`item_last_activity_date <= $${paramIndex}`);
      params.push(new Date(Date.now() - inactiveMonths * 30 * 24 * 60 * 60 * 1000));
      paramIndex++;
    }

    conditions.push("item_created_date >= '1970-01-01'");
    // REMOVED: Exclusion of on-loan items
    // conditions.push("item_status NOT IN ('ON-LOAN', 'LOST-ASSUM', 'HOLDS', 'INTRANSIT', 'MISSING')");

    // First, get total count
    const totalQuery = `
      SELECT COUNT(*) AS total_count FROM ${TABLES.SEARCHTABLE}
      WHERE ${conditions.join(' AND ')}
    `;

    const totalResult = await pool.query(totalQuery, params);
    const totalCount = parseInt(totalResult.rows[0].total_count);

    // Then get the count of on-loan items matching the criteria
    const onLoanQuery = `
      SELECT COUNT(*) AS on_loan_count FROM ${TABLES.SEARCHTABLE}
      WHERE ${conditions.join(' AND ')} AND item_status = 'ON-LOAN'
    `;

    const onLoanResult = await pool.query(onLoanQuery, params);
    const onLoanCount = parseInt(onLoanResult.rows[0].on_loan_count);

    // Also count problem status items
    const problemStatusesQuery = `
      SELECT COUNT(*) AS problem_count FROM ${TABLES.SEARCHTABLE}
      WHERE ${conditions.join(' AND ')} AND item_status IN ('LOST-ASSUM', 'HOLDS', 'INTRANSIT', 'MISSING')
    `;

    const problemResult = await pool.query(problemStatusesQuery, params);
    const problemCount = parseInt(problemResult.rows[0].problem_count);

    // Calculate truly available items
    const availableCount = totalCount - onLoanCount;
    const trulyAvailableCount = availableCount - problemCount;

    // Calculate percentages
    const onLoanPercentage = totalCount > 0 ? parseFloat(((onLoanCount / totalCount) * 100).toFixed(2)) : 0;
    const availablePercentage = totalCount > 0 ? parseFloat(((availableCount / totalCount) * 100).toFixed(2)) : 0;
    const trulyAvailablePercentage = totalCount > 0 ? parseFloat(((trulyAvailableCount / totalCount) * 100).toFixed(2)) : 0;
    const problemPercentage = totalCount > 0 ? parseFloat(((problemCount / totalCount) * 100).toFixed(2)) : 0;

    // Return detailed count breakdown
    res.json({
      totalItems: totalCount,
      onLoanItems: {
        count: onLoanCount,
        percentage: onLoanPercentage
      },
      availableItems: {
        count: availableCount,
        percentage: availablePercentage
      },
      breakdownByStatus: {
        trulyAvailable: {
          count: trulyAvailableCount,
          percentage: trulyAvailablePercentage,
          description: "Items available for transfer (no holds, not missing, etc.)"
        },
        onLoan: {
          count: onLoanCount,
          percentage: onLoanPercentage,
          description: "Items currently checked out to patrons"
        },
        problemStatuses: {
          count: problemCount,
          percentage: problemPercentage,
          description: "Items with special statuses that may not be available for transfer"
        }
      },
      criteria: {
        libraryCode,
        collectionCode,
        params: {
          minCharges: minCharges !== null ? { minCharges } : null,
          inactiveMonths: inactiveMonths !== null ? { inactiveMonths } : null,
          createdYears: createdYears !== null ? { createdYears } : null
        }
      }
    });
  } catch (err) {
    console.error('PostgreSQL error details:', err);
    res.status(500).json({
      error: 'An error occurred while counting transfer items.',
      details: err.message,
      code: err.code || 'UNKNOWN'
    });
  }
});

/**
 * GET /allpiecharts
 * Returns data formatted for ALL pie chart types in a single response
 * Structure matches the updated weeding.js route with excluded items tracking
 */
router.get('/allpiecharts', cacheMiddleware(1200), async (req, res) => {
  try {
    const libraryCode = req.query.libraryCode;
    const collectionCode = req.query.collectionCode;
    const minCharges = req.query.minCharges ? parseInt(req.query.minCharges, 10) : null;
    const inactiveMonths = req.query.inactiveMonths ? parseInt(req.query.inactiveMonths, 10) : null;
    const createdYears = req.query.createdYears ? parseInt(req.query.createdYears, 10) : null;
    
    // Build description of what we're analyzing
    let description = 'Generating all pie chart data for transfer items';
    if (libraryCode) description += ` in library: ${libraryCode}`;
    if (collectionCode) description += ` from collection: ${collectionCode}`;
    if (minCharges) description += ` with min charges: ${minCharges}`;
    if (inactiveMonths) description += ` inactive for ${inactiveMonths} months`;
    if (createdYears) description += ` older than ${createdYears} years`;
    console.log(description);

    // First, get the total count with only basic filters (library/collection)
    let baseConditions = [];
    let baseParams = [];
    let baseParamIndex = 1;
    
    // Add library code filter if provided
    if (libraryCode) {
      baseConditions.push(`item_library_code ILIKE $${baseParamIndex}`);
      baseParams.push(`%${libraryCode}%`);
      baseParamIndex++;
    }
    
    // Add collection code filter if provided
    if (collectionCode) {
      baseConditions.push(`item_collection ILIKE $${baseParamIndex}`);
      baseParams.push(`%${collectionCode}%`);
      baseParamIndex++;
    }

    // Add common filters for all queries
    baseConditions.push("item_created_date >= '1970-01-01'");
    
    const totalQuery = `
      SELECT COUNT(*) AS total_count FROM ${TABLES.SEARCHTABLE}
      ${baseConditions.length > 0 ? 'WHERE ' + baseConditions.join(' AND ') : ''}
    `;

    const totalResult = await pool.query(totalQuery, baseParams);
    const totalCount = parseInt(totalResult.rows[0].total_count);

    // Count on-loan items
    const onLoanQuery = `
      SELECT COUNT(*) AS on_loan_count FROM ${TABLES.SEARCHTABLE}
      ${baseConditions.length > 0 ? 'WHERE ' + baseConditions.join(' AND ') + " AND " : "WHERE "} item_status = 'ON-LOAN'
    `;
    
    const onLoanResult = await pool.query(onLoanQuery, baseParams);
    const onLoanCount = parseInt(onLoanResult.rows[0].on_loan_count);

    // Now build filter-specific conditions
    let filterConditions = [...baseConditions]; // Start with the base conditions
    let filterParams = [...baseParams];  // Start with the base params
    let filterParamIndex = baseParamIndex;

    // Build excluded condition components for each filter
    let excludedConditions = [];
    let excludedParams = [...baseParams];
    let excludedParamIndex = baseParamIndex;

    // Add specific filter conditions
    if (createdYears !== null) {
      const oldDate = new Date(Date.now() - createdYears * 365 * 24 * 60 * 60 * 1000);
      filterConditions.push(`item_created_date <= $${filterParamIndex}`);
      filterParams.push(oldDate);
      filterParamIndex++;
      
      // Add to excluded condition (items newer than cutoff)
      excludedConditions.push(`item_created_date > $${excludedParamIndex}`);
      excludedParams.push(oldDate);
      excludedParamIndex++;
    }

    if (minCharges !== null) {
      filterConditions.push(`item_legacy_total_charges >= $${filterParamIndex}`);
      filterParams.push(minCharges);
      filterParamIndex++;
      
      // Add to excluded condition (items with fewer charges)
      excludedConditions.push(`item_legacy_total_charges < $${excludedParamIndex}`);
      excludedParams.push(minCharges);
      excludedParamIndex++;
    }

    if (inactiveMonths !== null) {
      const inactiveDate = new Date(Date.now() - inactiveMonths * 30 * 24 * 60 * 60 * 1000);
      filterConditions.push(`item_last_activity_date <= $${filterParamIndex}`);
      filterParams.push(inactiveDate);
      filterParamIndex++;
      
      // Add to excluded condition (items with recent activity)
      excludedConditions.push(`item_last_activity_date > $${excludedParamIndex}`);
      excludedParams.push(inactiveDate);
      excludedParamIndex++;
    }
    
    // Combine all excluded conditions with OR if there are multiple filters
    let excludedCondition = excludedConditions.length > 0 
      ? excludedConditions.join(' OR ') 
      : "FALSE"; // If no filters, nothing is excluded
    
    // Get count of excluded items
    const excludedQuery = `
      SELECT COUNT(*) AS excluded_count FROM ${TABLES.SEARCHTABLE}
      WHERE ${baseConditions.length > 0 ? baseConditions.join(' AND ') + ' AND ' : ''} (${excludedCondition})
    `;
    
    const excludedResult = await pool.query(excludedQuery, excludedParams);
    const excludedCount = parseInt(excludedResult.rows[0].excluded_count);

    // Prepare the response object that will hold all chart data
    const response = {
      totalItems: totalCount,
      onLoanItems: onLoanCount,
      availableItems: totalCount - onLoanCount,
      excludedItems: excludedCount,
      includedItems: totalCount - excludedCount,
      charts: {}
    };

    // 1. Generate AGE chart data
    const ageCategories = [
      { min: 0, max: 2, label: '0-2 years' },
      { min: 3, max: 5, label: '3-5 years' },
      { min: 6, max: 10, label: '6-10 years' },
      { min: 11, max: 15, label: '11-15 years' },
      { min: 16, max: Number.MAX_SAFE_INTEGER, label: '16+ years' }
    ];
    
    // Query for included items
    const ageQuery = `
      SELECT 
        EXTRACT(YEAR FROM NOW()) - EXTRACT(YEAR FROM item_created_date) as age_years,
        item_status
      FROM ${TABLES.SEARCHTABLE}
      WHERE ${filterConditions.join(' AND ')}
    `;
    
    // Query for excluded items
    const ageExcludedQuery = `
      SELECT 
        EXTRACT(YEAR FROM NOW()) - EXTRACT(YEAR FROM item_created_date) as age_years,
        item_status
      FROM ${TABLES.SEARCHTABLE}
      WHERE ${baseConditions.length > 0 ? baseConditions.join(' AND ') + ' AND ' : ''} (${excludedCondition})
    `;
    
    const [ageResult, ageExcludedResult] = await Promise.all([
      pool.query(ageQuery, filterParams),
      pool.query(ageExcludedQuery, excludedParams)
    ]);
    
    let ageCounts = Array(ageCategories.length).fill(0);
    let ageOnLoanCounts = Array(ageCategories.length).fill(0);
    let ageExcludedCounts = Array(ageCategories.length).fill(0);
    
    // Process included items
    ageResult.rows.forEach(record => {
      const age = parseInt(record.age_years);
      const isOnLoan = record.item_status === 'ON-LOAN';
      
      for (let i = 0; i < ageCategories.length; i++) {
        if (age >= ageCategories[i].min && age <= ageCategories[i].max) {
          ageCounts[i]++;
          if (isOnLoan) ageOnLoanCounts[i]++;
          break;
        }
      }
    });
    
    // Process excluded items
    ageExcludedResult.rows.forEach(record => {
      const age = parseInt(record.age_years);
      
      for (let i = 0; i < ageCategories.length; i++) {
        if (age >= ageCategories[i].min && age <= ageCategories[i].max) {
          ageExcludedCounts[i]++;
          break;
        }
      }
    });

    // Filter out empty categories
    const nonEmptyAgeIndices = ageCounts.map((count, i) => (count > 0 || ageExcludedCounts[i] > 0) ? i : -1)
                                       .filter(i => i !== -1);
    const nonEmptyAgeCategories = nonEmptyAgeIndices.map(i => ageCategories[i]);
    const nonEmptyAgeCounts = nonEmptyAgeIndices.map(i => ageCounts[i]);
    const nonEmptyAgeOnLoanCounts = nonEmptyAgeIndices.map(i => ageOnLoanCounts[i]);
    const nonEmptyAgeExcludedCounts = nonEmptyAgeIndices.map(i => ageExcludedCounts[i]);
    
    // Create the response with categories (matching weeding.js structure)
    const ageItemsByCategory = nonEmptyAgeCategories.map((category, index) => ({
      category: category.label,
      count: nonEmptyAgeCounts[index],
      onLoan: nonEmptyAgeOnLoanCounts[index],
      available: nonEmptyAgeCounts[index] - nonEmptyAgeOnLoanCounts[index],
      excluded: nonEmptyAgeExcludedCounts[index]
    }));
    
    response.charts.age = {
      itemsByCategory: ageItemsByCategory
    };

    // 2. Generate INACTIVITY chart data
    const inactivityCategories = [
      { min: 0, max: 6, label: '0-6 months' },
      { min: 7, max: 12, label: '7-12 months' },
      { min: 13, max: 24, label: '1-2 years' },
      { min: 25, max: 36, label: '2-3 years' },
      { min: 37, max: Number.MAX_SAFE_INTEGER, label: '3+ years' }
    ];
    
    // Query for included items
    const inactivityQuery = `
      SELECT 
        EXTRACT(MONTH FROM AGE(NOW(), item_last_activity_date)) + 
        12 * EXTRACT(YEAR FROM AGE(NOW(), item_last_activity_date)) as inactive_months,
        item_status
      FROM ${TABLES.SEARCHTABLE}
      WHERE ${filterConditions.join(' AND ')}
    `;
    
    // Query for excluded items
    const inactivityExcludedQuery = `
      SELECT 
        EXTRACT(MONTH FROM AGE(NOW(), item_last_activity_date)) + 
        12 * EXTRACT(YEAR FROM AGE(NOW(), item_last_activity_date)) as inactive_months,
        item_status
      FROM ${TABLES.SEARCHTABLE}
      WHERE ${baseConditions.length > 0 ? baseConditions.join(' AND ') + ' AND ' : ''} (${excludedCondition})
    `;
    
    const [inactivityResult, inactivityExcludedResult] = await Promise.all([
      pool.query(inactivityQuery, filterParams),
      pool.query(inactivityExcludedQuery, excludedParams)
    ]);
    
    let inactivityCounts = Array(inactivityCategories.length).fill(0);
    let inactivityOnLoanCounts = Array(inactivityCategories.length).fill(0);
    let inactivityExcludedCounts = Array(inactivityCategories.length).fill(0);
    
    // Process included items
    inactivityResult.rows.forEach(record => {
      const inactive = parseInt(record.inactive_months);
      const isOnLoan = record.item_status === 'ON-LOAN';
      
      for (let i = 0; i < inactivityCategories.length; i++) {
        if (inactive >= inactivityCategories[i].min && inactive <= inactivityCategories[i].max) {
          inactivityCounts[i]++;
          if (isOnLoan) inactivityOnLoanCounts[i]++;
          break;
        }
      }
    });
    
    // Process excluded items
    inactivityExcludedResult.rows.forEach(record => {
      const inactive = parseInt(record.inactive_months);
      
      for (let i = 0; i < inactivityCategories.length; i++) {
        if (inactive >= inactivityCategories[i].min && inactive <= inactivityCategories[i].max) {
          inactivityExcludedCounts[i]++;
          break;
        }
      }
    });

    // Filter out empty categories
    const nonEmptyInactivityIndices = inactivityCounts.map((count, i) => (count > 0 || inactivityExcludedCounts[i] > 0) ? i : -1)
                                                     .filter(i => i !== -1);
    const nonEmptyInactivityCategories = nonEmptyInactivityIndices.map(i => inactivityCategories[i]);
    const nonEmptyInactivityCounts = nonEmptyInactivityIndices.map(i => inactivityCounts[i]);
    const nonEmptyInactivityOnLoanCounts = nonEmptyInactivityIndices.map(i => inactivityOnLoanCounts[i]);
    const nonEmptyInactivityExcludedCounts = nonEmptyInactivityIndices.map(i => inactivityExcludedCounts[i]);
    
    // Create response for inactivity
    const inactivityItemsByCategory = nonEmptyInactivityCategories.map((category, index) => ({
      category: category.label,
      count: nonEmptyInactivityCounts[index],
      onLoan: nonEmptyInactivityOnLoanCounts[index],
      available: nonEmptyInactivityCounts[index] - nonEmptyInactivityOnLoanCounts[index],
      excluded: nonEmptyInactivityExcludedCounts[index]
    }));
    
    response.charts.inactivity = {
      itemsByCategory: inactivityItemsByCategory
    };

    // 3. Generate CHARGES chart data
    const chargesCategories = [
      { min: 0, max: 0, label: 'No checkouts' },
      { min: 1, max: 5, label: '1-5 checkouts' },
      { min: 6, max: 10, label: '6-10 checkouts' },
      { min: 11, max: 25, label: '11-25 checkouts' },
      { min: 26, max: 50, label: '26-50 checkouts' },
      { min: 51, max: Number.MAX_SAFE_INTEGER, label: '50+ checkouts' }
    ];
    
    // Query for included items
    const chargesQuery = `
      SELECT 
        item_legacy_total_charges as charges,
        item_status
      FROM ${TABLES.SEARCHTABLE}
      WHERE ${filterConditions.join(' AND ')}
    `;
    
    // Query for excluded items
    const chargesExcludedQuery = `
      SELECT 
        item_legacy_total_charges as charges,
        item_status
      FROM ${TABLES.SEARCHTABLE}
      WHERE ${baseConditions.length > 0 ? baseConditions.join(' AND ') + ' AND ' : ''} (${excludedCondition})
    `;
    
    const [chargesResult, chargesExcludedResult] = await Promise.all([
      pool.query(chargesQuery, filterParams),
      pool.query(chargesExcludedQuery, excludedParams)
    ]);
    
    let chargesCounts = Array(chargesCategories.length).fill(0);
    let chargesOnLoanCounts = Array(chargesCategories.length).fill(0);
    let chargesExcludedCounts = Array(chargesCategories.length).fill(0);
    
    // Process included items
    chargesResult.rows.forEach(record => {
      const charges = parseInt(record.charges);
      const isOnLoan = record.item_status === 'ON-LOAN';
      
      for (let i = 0; i < chargesCategories.length; i++) {
        if (charges >= chargesCategories[i].min && charges <= chargesCategories[i].max) {
          chargesCounts[i]++;
          if (isOnLoan) chargesOnLoanCounts[i]++;
          break;
        }
      }
    });
    
    // Process excluded items
    chargesExcludedResult.rows.forEach(record => {
      const charges = parseInt(record.charges);
      
      for (let i = 0; i < chargesCategories.length; i++) {
        if (charges >= chargesCategories[i].min && charges <= chargesCategories[i].max) {
          chargesExcludedCounts[i]++;
          break;
        }
      }
    });

    // Filter out empty categories
    const nonEmptyChargesIndices = chargesCounts.map((count, i) => (count > 0 || chargesExcludedCounts[i] > 0) ? i : -1)
                                                .filter(i => i !== -1);
    const nonEmptyChargesCategories = nonEmptyChargesIndices.map(i => chargesCategories[i]);
    const nonEmptyChargesCounts = nonEmptyChargesIndices.map(i => chargesCounts[i]);
    const nonEmptyChargesOnLoanCounts = nonEmptyChargesIndices.map(i => chargesOnLoanCounts[i]);
    const nonEmptyChargesExcludedCounts = nonEmptyChargesIndices.map(i => chargesExcludedCounts[i]);
    
    // Create response for charges
    const chargesItemsByCategory = nonEmptyChargesCategories.map((category, index) => ({
      category: category.label,
      count: nonEmptyChargesCounts[index],
      onLoan: nonEmptyChargesOnLoanCounts[index],
      available: nonEmptyChargesCounts[index] - nonEmptyChargesOnLoanCounts[index],
      excluded: nonEmptyChargesExcludedCounts[index]
    }));
    
    response.charts.charges = {
      itemsByCategory: chargesItemsByCategory
    };

    // 4. Generate LIBRARY chart data
    const libraryQuery = `
      SELECT 
        item_library_code as library_code,
        COUNT(*) as count,
        SUM(CASE WHEN item_status = 'ON-LOAN' THEN 1 ELSE 0 END) as on_loan_count
      FROM ${TABLES.SEARCHTABLE}
      WHERE ${filterConditions.join(' AND ')}
      GROUP BY item_library_code
      ORDER BY COUNT(*) DESC
    `;
    
    const libraryExcludedQuery = `
      SELECT 
        item_library_code as library_code, 
        COUNT(*) as count
      FROM ${TABLES.SEARCHTABLE}
      WHERE ${baseConditions.length > 0 ? baseConditions.join(' AND ') + ' AND ' : ''} (${excludedCondition})
      GROUP BY item_library_code
      ORDER BY COUNT(*) DESC
    `;
    
    const [libraryResult, libraryExcludedResult] = await Promise.all([
      pool.query(libraryQuery, filterParams),
      pool.query(libraryExcludedQuery, excludedParams)
    ]);
    
    // Create a map of excluded counts by library code
    const libraryExcludedMap = {};
    libraryExcludedResult.rows.forEach(record => {
      libraryExcludedMap[record.library_code] = parseInt(record.count);
    });
    
    const libraryCategories = libraryResult.rows.map((record) => ({
      category: record.library_code || 'Unknown',
      count: parseInt(record.count),
      onLoan: parseInt(record.on_loan_count),
      available: parseInt(record.count) - parseInt(record.on_loan_count),
      excluded: libraryExcludedMap[record.library_code] || 0
    }));
    
    // Add libraries that only appear in excluded items
    libraryExcludedResult.rows
      .filter(record => !libraryResult.rows.some(r => r.library_code === record.library_code))
      .forEach(record => {
        libraryCategories.push({
          category: record.library_code || 'Unknown',
          count: 0,
          onLoan: 0,
          available: 0,
          excluded: parseInt(record.count)
        });
      });
    
    response.charts.library = {
      itemsByCategory: libraryCategories
    };

    // 5. Add STATUS chart data
    const statusQuery = `
      SELECT 
        item_status as status,
        COUNT(*) as count
      FROM ${TABLES.SEARCHTABLE}
      WHERE ${filterConditions.join(' AND ')}
      GROUP BY item_status
      ORDER BY COUNT(*) DESC
    `;
    
    const statusExcludedQuery = `
      SELECT 
        item_status as status,
        COUNT(*) as count
      FROM ${TABLES.SEARCHTABLE}
      WHERE ${baseConditions.length > 0 ? baseConditions.join(' AND ') + ' AND ' : ''} (${excludedCondition})
      GROUP BY item_status
      ORDER BY COUNT(*) DESC
    `;
    
    const [statusResult, statusExcludedResult] = await Promise.all([
      pool.query(statusQuery, filterParams),
      pool.query(statusExcludedQuery, excludedParams)
    ]);
    
    // Create a map of excluded counts by status
    const statusExcludedMap = {};
    statusExcludedResult.rows.forEach(record => {
      statusExcludedMap[record.status] = parseInt(record.count);
    });
    
    const statusCategories = statusResult.rows.map((record) => ({
      category: record.status || 'Unknown',
      count: parseInt(record.count),
      onLoan: record.status === 'ON-LOAN' ? parseInt(record.count) : 0,
      available: record.status === 'ON-LOAN' ? 0 : parseInt(record.count),
      excluded: statusExcludedMap[record.status] || 0
    }));
    
    // Add statuses that only appear in excluded items
    statusExcludedResult.rows
      .filter(record => !statusResult.rows.some(r => r.status === record.status))
      .forEach(record => {
        statusCategories.push({
          category: record.status || 'Unknown',
          count: 0,
          onLoan: 0,
          available: 0,
          excluded: parseInt(record.count)
        });
      });
    
    response.charts.status = {
      itemsByCategory: statusCategories
    };

    // 6. Add COLLECTION chart data
    const collectionQuery = `
      SELECT 
        item_collection as collection,
        COUNT(*) as count,
        SUM(CASE WHEN item_status = 'ON-LOAN' THEN 1 ELSE 0 END) as on_loan_count
      FROM ${TABLES.SEARCHTABLE}
      WHERE ${filterConditions.join(' AND ')}
      GROUP BY item_collection
      ORDER BY COUNT(*) DESC
    `;
    
    const collectionExcludedQuery = `
      SELECT 
        item_collection as collection,
        COUNT(*) as count
      FROM ${TABLES.SEARCHTABLE}
      WHERE ${baseConditions.length > 0 ? baseConditions.join(' AND ') + ' AND ' : ''} (${excludedCondition})
      GROUP BY item_collection
      ORDER BY COUNT(*) DESC
    `;
    
    const [collectionResult, collectionExcludedResult] = await Promise.all([
      pool.query(collectionQuery, filterParams),
      pool.query(collectionExcludedQuery, excludedParams)
    ]);
    
    // Create a map of excluded counts by collection
    const collectionExcludedMap = {};
    collectionExcludedResult.rows.forEach(record => {
      collectionExcludedMap[record.collection] = parseInt(record.count);
    });
    
    const collectionCategories = collectionResult.rows.map((record) => ({
      category: record.collection || 'Unknown',
      count: parseInt(record.count),
      onLoan: parseInt(record.on_loan_count),
      available: parseInt(record.count) - parseInt(record.on_loan_count),
      excluded: collectionExcludedMap[record.collection] || 0
    }));
    
    // Add collections that only appear in excluded items
    collectionExcludedResult.rows
      .filter(record => !collectionResult.rows.some(r => r.collection === record.collection))
      .forEach(record => {
        collectionCategories.push({
          category: record.collection || 'Unknown',
          count: 0,
          onLoan: 0,
          available: 0,
          excluded: parseInt(record.count)
        });
      });
    
    response.charts.collection = {
      itemsByCategory: collectionCategories
    };
    
    // Send the complete response with all chart data
    res.json(response);
    
  } catch (err) {
    console.error('PostgreSQL error details:', err);
    res.status(500).json({
      error: 'An error occurred while generating all pie chart data.',
      details: err.message,
      code: err.code || 'UNKNOWN'
    });
  }
});


  return router;
};
    