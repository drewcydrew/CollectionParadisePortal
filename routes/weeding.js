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
   * GET /results
   * Filters books by library code (optional), collection code, and filter type
   * Now includes on-loan items in the results
   * Example: /weeding/results?libraryCode=Broadmeadows%20Library&collectionCode=A-FICTION&filterType=grubby&threshold=24
   */
  router.get('/results', cacheMiddleware(1200), async (req, res) => {
    try {
      const libraryCode = req.query.libraryCode;
      const collectionCode = req.query.collectionCode;
      const filterType = req.query.filterType ? req.query.filterType.toLowerCase() : null;
      
      // Parameters for different filter types
      const threshold = req.query.threshold ? parseInt(req.query.threshold, 10) : 5; // For grubby items
      const inactiveMonths = req.query.inactiveMonths ? parseInt(req.query.inactiveMonths, 10) : 24; // For dead items
      const yearsOld = req.query.yearsOld ? parseInt(req.query.yearsOld, 10) : 10; // For too old items
      const createdYears = req.query.createdYears ? parseInt(req.query.createdYears, 10) : 1; // For DOA items
      
      if (!filterType) {
        return res.status(400).json({ 
          error: 'Filter type parameter is required (grubby, dead, tooold, doa)',
          validOptions: ['grubby', 'dead', 'tooold', 'doa']
        });
      }

      // Build description of what we're querying
      let fetchDescription = `Fetching ${filterType} items`;
      if (libraryCode) fetchDescription += ` for library: ${libraryCode}`;
      if (collectionCode) fetchDescription += ` in collection: ${collectionCode}`;
      console.log(fetchDescription);

      // Build the base WHERE conditions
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

      // Add filter-specific conditions
      switch (filterType) {
        case 'grubby':
          conditions.push(`item_legacy_total_charges >= $${paramIndex}`);
          params.push(threshold);
          break;

        case 'dead':
          conditions.push(`item_last_activity_date <= $${paramIndex}`);
          params.push(new Date(Date.now() - inactiveMonths * 30 * 24 * 60 * 60 * 1000));
          break;

        case 'tooold':
          conditions.push(`item_created_date <= $${paramIndex}`);
          params.push(new Date(Date.now() - yearsOld * 365 * 24 * 60 * 60 * 1000));
          break;

        case 'doa':
          conditions.push(`item_legacy_total_charges = 0`);
          conditions.push(`(EXTRACT(YEAR FROM NOW()) - EXTRACT(YEAR FROM item_created_date)) >= $${paramIndex}`);
          params.push(createdYears);
          break;
      }

      conditions.push("item_created_date >= '1970-01-01'");
    conditions.push("item_last_activity_date >= '1970-01-01'");

      // Construct the full query
      const query = `
        SELECT * FROM ${TABLES.SEARCHTABLE}
        WHERE ${conditions.join(' AND ')}
      `;

      const result = await pool.query(query, params);

      // Get counts of items by status
      const onLoanItems = result.rows.filter(item => item.item_status === 'ON-LOAN');
      const availableItems = result.rows.filter(item => item.item_status !== 'ON-LOAN');

      // Calculate percentages
      const totalItems = result.rows.length;
      const onLoanPercentage = totalItems > 0 ? parseFloat(((onLoanItems.length / totalItems) * 100).toFixed(2)) : 0;
      const availablePercentage = totalItems > 0 ? parseFloat(((availableItems.length / totalItems) * 100).toFixed(2)) : 0;

      // Construct a more informative response
      const response = {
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
        criteria: { 
          filterType,
          libraryCode, 
          collectionCode,
          params: {
            grubby: filterType === 'grubby' ? { threshold } : null,
            dead: filterType === 'dead' ? { inactiveMonths } : null,
            tooold: filterType === 'tooold' ? { yearsOld } : null,
            doa: filterType === 'doa' ? { createdYears } : null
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

  /**
   * GET /count
   * Returns the count of books that match the weeding criteria without returning all data
   * Now includes both available and on-loan items in the counts
   * Uses the same parameters as /results but only returns count statistics
   */
  router.get('/count', cacheMiddleware(1200), async (req, res) => {
    try {
      const libraryCode = req.query.libraryCode;
      const collectionCode = req.query.collectionCode;
      const filterType = req.query.filterType ? req.query.filterType.toLowerCase() : null;
      
      // Parameters for different filter types
      const threshold = req.query.threshold ? parseInt(req.query.threshold, 10) : 5; // For grubby items
      const inactiveMonths = req.query.inactiveMonths ? parseInt(req.query.inactiveMonths, 10) : 24; // For dead items
      const yearsOld = req.query.yearsOld ? parseInt(req.query.yearsOld, 10) : 1; // For too old items
      const createdYears = req.query.createdYears ? parseInt(req.query.createdYears, 10) : 1; // For DOA items
      
      if (!filterType) {
        return res.status(400).json({ 
          error: 'Filter type parameter is required (grubby, dead, tooold, doa)',
          validOptions: ['grubby', 'dead', 'tooold', 'doa']
        });
      }

      // Build description of what we're counting
      let countDescription = `Counting ${filterType} items`;
      if (libraryCode) countDescription += ` for library: ${libraryCode}`;
      if (collectionCode) countDescription += ` in collection: ${collectionCode}`;
      console.log(countDescription);
      
      // Build the base WHERE conditions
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

      

      // Add filter-specific conditions
      switch (filterType) {
        case 'grubby':
          conditions.push(`item_legacy_total_charges >= $${paramIndex}`);
          params.push(threshold);
          break;

        case 'dead':
          conditions.push(`item_last_activity_date <= $${paramIndex}`);
          params.push(new Date(Date.now() - inactiveMonths * 30 * 24 * 60 * 60 * 1000));
          break;

        case 'tooold':
          conditions.push(`item_created_date <= $${paramIndex}`);
          params.push(new Date(Date.now() - yearsOld * 365 * 24 * 60 * 60 * 1000));
          break;

        case 'doa':
          conditions.push(`item_legacy_total_charges = 0`);
          conditions.push(`(EXTRACT(YEAR FROM NOW()) - EXTRACT(YEAR FROM item_created_date)) >= $${paramIndex}`);
          params.push(createdYears);
          break;
      }

      // Add date sanity check
      conditions.push("item_created_date >= '1970-01-01'");
    conditions.push("item_last_activity_date >= '1970-01-01'");

      

      // First get the total count matching the criteria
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

      // Calculate available count and percentages
      const availableCount = totalCount - onLoanCount;
      const onLoanPercentage = totalCount > 0 ? parseFloat(((onLoanCount / totalCount) * 100).toFixed(2)) : 0;
      const availablePercentage = totalCount > 0 ? parseFloat(((availableCount / totalCount) * 100).toFixed(2)) : 0;

      // Return counts with metadata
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
        criteria: {
          filterType,
          libraryCode,
          collectionCode,
          params: {
            grubby: filterType === 'grubby' ? { threshold } : null,
            dead: filterType === 'dead' ? { inactiveMonths } : null,
            tooold: filterType === 'tooold' ? { yearsOld } : null,
            doa: filterType === 'doa' ? { createdYears } : null
          }
        }
      });

    } catch (err) {
      console.error('PostgreSQL error details:', err);
      res.status(500).json({
        error: 'An error occurred while counting items.',
        details: err.message,
        code: err.code || 'UNKNOWN'
      });
    }
  });

  /**
   * GET /statistics
   * Returns comprehensive statistics: age, charges, and inactivity data
   */
  router.get('/statistics', cacheMiddleware(1200), async (req, res) => {
  try {
    const libraryCode = req.query.libraryCode;
    const collectionCode = req.query.collectionCode;
    const filterType = req.query.filterType ? req.query.filterType.toLowerCase() : 'doa';
    
    // Add the same parameters as results route
    const threshold = req.query.threshold ? parseInt(req.query.threshold, 10) : 5;
    const inactiveMonths = req.query.inactiveMonths ? parseInt(req.query.inactiveMonths, 10) : 24;
    const yearsOld = req.query.yearsOld ? parseInt(req.query.yearsOld, 10) : 10;
    const createdYears = req.query.createdYears ? parseInt(req.query.createdYears, 10) : 1;
    
    if (!['grubby', 'dead', 'tooold', 'doa'].includes(filterType)) {
      return res.status(400).json({ 
        error: 'Filter type parameter must be one of: grubby, dead, tooold, doa',
        validOptions: ['grubby', 'dead', 'tooold', 'doa']
      });
    }
    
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

    // Use the SAME filter logic as results route
    switch (filterType) {
      case 'grubby':
        //conditions.push(`item_legacy_total_charges >= $${paramIndex}`);
        //params.push(threshold);
        //paramIndex++;
        break;

      case 'dead':
        //conditions.push(`item_last_activity_date <= $${paramIndex}`);
        //params.push(new Date(Date.now() - inactiveMonths * 30 * 24 * 60 * 60 * 1000));
        //paramIndex++;
        break;

      case 'tooold':
        //conditions.push(`item_created_date <= $${paramIndex}`);
        //params.push(new Date(Date.now() - yearsOld * 365 * 24 * 60 * 60 * 1000));
        //paramIndex++;
        break;

      case 'doa':
        conditions.push(`item_legacy_total_charges = 0`);
        //conditions.push(`(EXTRACT(YEAR FROM NOW()) - EXTRACT(YEAR FROM item_created_date)) >= $${paramIndex}`);
        //params.push(createdYears);
        //paramIndex++;
        break;
    }
    
    // Add date sanity check - filter out dates before 1970 as they're likely errors
    conditions.push("item_created_date >= '1970-01-01'");
    conditions.push("item_last_activity_date >= '1970-01-01'");

    // Add condition to exclude on-loan items
    //conditions.push("item_status NOT IN ('ON-LOAN', 'LOST-ASSUM', 'HOLDS', 'INTRANSIT', 'MISSING')");
    
    const whereClause = conditions.length > 0 ? 'WHERE ' + conditions.join(' AND ') : '';
    
    // Log what we're querying
    console.log(`Fetching ${filterType} statistics${libraryCode ? ` for library: ${libraryCode}` : ''}${collectionCode ? ` and collection: ${collectionCode}` : ''}`);

    // Get frequency distributions using SQL aggregation instead of individual records
    const query = `
  SELECT 
    EXTRACT(EPOCH FROM (NOW() - item_created_date)) / (365.25 * 24 * 60 * 60) as age_years,
    EXTRACT(MONTH FROM AGE(NOW(), item_last_activity_date)) + 
      12 * EXTRACT(YEAR FROM AGE(NOW(), item_last_activity_date)) as inactive_months,
    item_legacy_total_charges as charges,
    COUNT(*) as frequency
  FROM ${TABLES.SEARCHTABLE}
  ${whereClause}
  GROUP BY age_years, inactive_months, charges
  ORDER BY age_years, inactive_months, charges
`;

    const result = await pool.query(query, params);
    
    if (result.rows.length === 0) {
      return res.json({ 
        count: 0,
        min_age: null,
        max_age: null,
        min_charges: null,
        max_charges: null,
        min_inactive_months: null,
        max_inactive_months: null,
        age_distribution: [], // [age, count] pairs
        charges_distribution: [], // [charges, count] pairs
        inactivity_distribution: [], // [months, count] pairs
        criteria: { filterType, libraryCode, collectionCode }
      });
    }

    // Create frequency maps for each metric
    const ageMap = new Map();
    const chargesMap = new Map();
    const inactivityMap = new Map();
    let totalCount = 0;

    result.rows.forEach(record => {
      const age = parseInt(record.age_years);
      const charges = parseInt(record.charges);
      const inactive = parseInt(record.inactive_months);
      const frequency = parseInt(record.frequency);
      
      totalCount += frequency;
      
      // Aggregate by age
      ageMap.set(age, (ageMap.get(age) || 0) + frequency);
      
      // Aggregate by charges
      chargesMap.set(charges, (chargesMap.get(charges) || 0) + frequency);
      
      // Aggregate by inactivity
      inactivityMap.set(inactive, (inactivityMap.get(inactive) || 0) + frequency);
    });

    // Convert maps to sorted 2D arrays [value, count]
    const ageDistribution = Array.from(ageMap.entries()).sort((a, b) => a[0] - b[0]);
    const chargesDistribution = Array.from(chargesMap.entries()).sort((a, b) => a[0] - b[0]);
    const inactivityDistribution = Array.from(inactivityMap.entries()).sort((a, b) => a[0] - b[0]);

    // Calculate min and max values
    const ageValues = ageDistribution.map(([value]) => value);
    const chargesValues = chargesDistribution.map(([value]) => value);
    const inactivityValues = inactivityDistribution.map(([value]) => value);

    const min_age = Math.min(...ageValues);
    const max_age = Math.max(...ageValues);
    const min_charges = Math.min(...chargesValues);
    const max_charges = Math.max(...chargesValues);
    const min_inactive_months = Math.min(...inactivityValues);
    const max_inactive_months = Math.max(...inactivityValues);
    
    // Return response with frequency distributions
    res.json({
      count: totalCount,
      min_age: min_age,
      max_age: max_age,
      min_charges: min_charges,
      max_charges: max_charges,
      min_inactive_months: min_inactive_months,
      max_inactive_months: max_inactive_months,
      age_distribution: ageDistribution, // [[age, count], [age, count], ...]
      charges_distribution: chargesDistribution, // [[charges, count], [charges, count], ...]
      inactivity_distribution: inactivityDistribution, // [[months, count], [months, count], ...]
      criteria: { 
        filterType,
        libraryCode, 
        collectionCode 
      }
    });

  } catch (err) {
    console.error('PostgreSQL error details:', err);
    res.status(500).json({
      error: `An error occurred while querying ${req.query.filterType || 'item'} statistics.`,
      details: err.message,
      code: err.code || 'UNKNOWN'
    });
  }
});

  /**
 * GET /allpiecharts
 * Returns data formatted for ALL pie chart types in a single response
 * Structure matches the /chartdata route in analysis.js
 * Now includes "excluded" property for items that don't match filter criteria
 */
router.get('/allpiecharts', cacheMiddleware(1200), async (req, res) => {
  try {
    const libraryCode = req.query.libraryCode;
    const collectionCode = req.query.collectionCode;
    const filterType = req.query.filterType ? req.query.filterType.toLowerCase() : null;
    
    // Parameters for different filter types
    const threshold = req.query.threshold ? parseInt(req.query.threshold, 10) : 5;
    const inactiveMonths = req.query.inactiveMonths ? parseInt(req.query.inactiveMonths, 10) : 24;
    const yearsOld = req.query.yearsOld ? parseInt(req.query.yearsOld, 10) : 10;
    const createdYears = req.query.createdYears ? parseInt(req.query.createdYears, 10) : 1;

    // Validate filterType
    if (!filterType) {
      return res.status(400).json({ 
        error: 'Filter type parameter is required (grubby, dead, tooold, doa)',
        validOptions: ['grubby', 'dead', 'tooold', 'doa']
      });
    }
    
    // Build description of what we're analyzing
    let description = `All pie charts data for ${filterType} items`;
    if (libraryCode) description += ` in library: ${libraryCode}`;
    if (collectionCode) description += ` for collection: ${collectionCode}`;
    console.log(description);

    // First, get the total count (with only library/collection filters)
    let baseConditions = [];
    let baseParams = [];
    let baseParamIndex = 1;

    baseConditions.push("item_created_date >= '1970-01-01'");
baseConditions.push("item_last_activity_date >= '1970-01-01'");
    
    if (libraryCode) {
      baseConditions.push(`item_library_code ILIKE $${baseParamIndex}`);
      baseParams.push(`%${libraryCode}%`);
      baseParamIndex++;
    }
    
    if (collectionCode) {
      baseConditions.push(`item_collection ILIKE $${baseParamIndex}`);
      baseParams.push(`%${collectionCode}%`);
      baseParamIndex++;
    }

    const totalQuery = `
      SELECT COUNT(*) AS total_count FROM ${TABLES.SEARCHTABLE}
      ${baseConditions.length > 0 ? 'WHERE ' + baseConditions.join(' AND ') : ''}
    `;

    const totalResult = await pool.query(totalQuery, baseParams);
    const totalCount = parseInt(totalResult.rows[0].total_count);

    // Get count of on-loan items
    const onLoanQuery = `
      SELECT COUNT(*) AS on_loan_count FROM ${TABLES.SEARCHTABLE}
      ${baseConditions.length > 0 ? 'WHERE ' + baseConditions.join(' AND ') + " AND " : 'WHERE '}
      item_status = 'ON-LOAN'
    `;

    const onLoanResult = await pool.query(onLoanQuery, baseParams);
    const onLoanCount = parseInt(onLoanResult.rows[0].on_loan_count);
    
    // Build filter-specific conditions
    let filterConditions = [...baseConditions]; // Start with the base conditions
    let filterParams = [...baseParams]; // Start with base params
    let filterParamIndex = baseParamIndex;
    
    // Add filter-specific conditions
    let excludedCondition = '';
    let excludedParams = [...baseParams];
    let excludedParamIndex = baseParamIndex;
    
    switch (filterType) {
      case 'grubby':
        filterConditions.push(`item_legacy_total_charges >= $${filterParamIndex}`);
        filterParams.push(threshold);
        filterParamIndex++;
        
        // Define the excluded condition (inverse of the filter condition)
        excludedCondition = `item_legacy_total_charges < $${excludedParamIndex}`;
        excludedParams.push(threshold);
        excludedParamIndex++;
        break;

      case 'dead':
        const deadDate = new Date(Date.now() - inactiveMonths * 30 * 24 * 60 * 60 * 1000);
        filterConditions.push(`item_last_activity_date <= $${filterParamIndex}`);
        filterParams.push(deadDate);
        filterParamIndex++;
        
        // Define the excluded condition
        excludedCondition = `item_last_activity_date > $${excludedParamIndex}`;
        excludedParams.push(deadDate);
        excludedParamIndex++;
        break;

      case 'tooold':
        const oldDate = new Date(Date.now() - yearsOld * 365 * 24 * 60 * 60 * 1000);
        filterConditions.push(`item_created_date <= $${filterParamIndex}`);
        filterParams.push(oldDate);
        filterParamIndex++;
        
        // Define the excluded condition
        excludedCondition = `item_created_date > $${excludedParamIndex}`;
        excludedParams.push(oldDate);
        excludedParamIndex++;
        break;

      case 'doa':
        filterConditions.push(`item_legacy_total_charges = 0`);
        filterConditions.push(`(EXTRACT(YEAR FROM NOW()) - EXTRACT(YEAR FROM item_created_date)) >= $${filterParamIndex}`);
        filterParams.push(createdYears);
        filterParamIndex++;
        
        // Define the excluded condition (either has charges or is too new)
        excludedCondition = `(item_legacy_total_charges > 0 OR (EXTRACT(YEAR FROM NOW()) - EXTRACT(YEAR FROM item_created_date)) < $${excludedParamIndex})`;
        excludedParams.push(createdYears);
        excludedParamIndex++;
        break;
    }

    filterConditions.push("item_created_date >= '1970-01-01'");
    filterConditions.push("item_last_activity_date >= '1970-01-01'");
    
    // Add the same date filters to the excluded conditions
let excludedConditionsWithDates = [];
if (baseConditions.length > 0) {
  excludedConditionsWithDates.push(...baseConditions);
}
excludedConditionsWithDates.push(excludedCondition);
excludedConditionsWithDates.push("item_created_date >= '1970-01-01'");
excludedConditionsWithDates.push("item_last_activity_date >= '1970-01-01'");

// Get count of excluded items (items that match base conditions but not filter conditions)
const excludedQuery = `
  SELECT COUNT(*) AS excluded_count FROM ${TABLES.SEARCHTABLE}
  WHERE ${excludedConditionsWithDates.join(' AND ')}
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
      
    // Query for included items (matching filter)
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
      WHERE ${baseConditions.length > 0 ? baseConditions.join(' AND ') + ' AND ' : ''} ${excludedCondition}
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
    const nonEmptyAgeIndices = ageCounts.map((count, i) => (count > 0 || ageExcludedCounts[i] > 0) ? i : -1).filter(i => i !== -1);
    const nonEmptyAgeCategories = nonEmptyAgeIndices.map(i => ageCategories[i]);
    const nonEmptyAgeCounts = nonEmptyAgeIndices.map(i => ageCounts[i]);
    const nonEmptyAgeOnLoanCounts = nonEmptyAgeIndices.map(i => ageOnLoanCounts[i]);
    const nonEmptyAgeExcludedCounts = nonEmptyAgeIndices.map(i => ageExcludedCounts[i]);
      
    // Create the response with categories including excluded counts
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

    // 2. Generate INACTIVITY chart data with excluded counts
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
      WHERE ${baseConditions.length > 0 ? baseConditions.join(' AND ') + ' AND ' : ''} ${excludedCondition}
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
  
    const nonEmptyInactivityIndices = inactivityCounts.map((count, i) => (count > 0 || inactivityExcludedCounts[i] > 0) ? i : -1).filter(i => i !== -1);
    const nonEmptyInactivityCategories = nonEmptyInactivityIndices.map(i => inactivityCategories[i]);
    const nonEmptyInactivityCounts = nonEmptyInactivityIndices.map(i => inactivityCounts[i]);
    const nonEmptyInactivityOnLoanCounts = nonEmptyInactivityIndices.map(i => inactivityOnLoanCounts[i]);
    const nonEmptyInactivityExcludedCounts = nonEmptyInactivityIndices.map(i => inactivityExcludedCounts[i]);
      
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

    // 3. Generate CHARGES chart data with excluded counts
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
      WHERE ${baseConditions.length > 0 ? baseConditions.join(' AND ') + ' AND ' : ''} ${excludedCondition}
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
  
    const nonEmptyChargesIndices = chargesCounts.map((count, i) => (count > 0 || chargesExcludedCounts[i] > 0) ? i : -1).filter(i => i !== -1);
    const nonEmptyChargesCategories = nonEmptyChargesIndices.map(i => chargesCategories[i]);
    const nonEmptyChargesCounts = nonEmptyChargesIndices.map(i => chargesCounts[i]);
    const nonEmptyChargesOnLoanCounts = nonEmptyChargesIndices.map(i => chargesOnLoanCounts[i]);
    const nonEmptyChargesExcludedCounts = nonEmptyChargesIndices.map(i => chargesExcludedCounts[i]);
      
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
      
    // 4. Generate LIBRARY chart data with excluded counts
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
      WHERE ${baseConditions.length > 0 ? baseConditions.join(' AND ') + ' AND ' : ''} ${excludedCondition}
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
  
    // 5. Add STATUS chart data with excluded counts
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
      WHERE ${baseConditions.length > 0 ? baseConditions.join(' AND ') + ' AND ' : ''} ${excludedCondition}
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

    // 6. Add COLLECTION chart data with excluded counts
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
      WHERE ${baseConditions.length > 0 ? baseConditions.join(' AND ') + ' AND ' : ''} ${excludedCondition}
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
   