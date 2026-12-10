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
 * GET /allstatistics
 * Returns comprehensive statistics for ALL items (no filter type required)
 * Includes age, charges, inactivity, and DOA distributions
 * Each distribution ignores its own filter parameter but respects others
 * Supports arrays of parameters: ?collectionCode=A-FICTION,ACTION or ?libraryCode=LIB1,LIB2
 */
router.get('/allstatistics', cacheMiddleware(1200), async (req, res) => {
  try {
    const libraryCode = req.query.libraryCode;
    const collectionCode = req.query.collectionCode;
    const itemTypeParam = req.query.itemType || req.query.itemTypes;
    const statusParam = req.query.status;
    
    const itemTypeValues = [...new Set(
      (itemTypeParam ? String(itemTypeParam).split(',') : [])
        .map(value => value.trim())
        .filter(Boolean)
    )];
    
    // Transfer-style filtering parameters
    const minCharges = req.query.minCharges ? parseInt(req.query.minCharges, 10) : null;
    const inactiveMonths = req.query.inactiveMonths ? parseInt(req.query.inactiveMonths, 10) : null;
    const createdYears = req.query.createdYears ? parseInt(req.query.createdYears, 10) : null;
    
    // Build base conditions (library, collection, status, date validation)
    let baseConditions = [];
    let baseParams = [];
    let paramIndex = 1;
    
    // Handle status filtering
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
            '/allstatistics?status=missing',
            '/allstatistics?status=lost,claimed',
            '/allstatistics?status=on-loan,available'
          ]
        });
      }
      
      const databaseStatuses = statuses.map(s => statusMap[s]);
      
      if (databaseStatuses.length === 1) {
        baseConditions.push(`item_status = $${paramIndex}`);
        baseParams.push(databaseStatuses[0]);
        paramIndex++;
      } else {
        const statusPlaceholders = databaseStatuses.map((_, i) => `$${paramIndex + i}`);
        baseConditions.push(`item_status IN (${statusPlaceholders.join(', ')})`);
        baseParams.push(...databaseStatuses);
        paramIndex += databaseStatuses.length;
      }
    }
    
    // Add library code filter if provided
    if (libraryCode) {
      // Check if libraryCode contains comma (array of values)
      if (libraryCode.includes(',')) {
        const libraryCodes = libraryCode.split(',').map(code => code.trim());
        const libraryPlaceholders = libraryCodes.map((_, index) => `$${paramIndex + index}`).join(', ');
        baseConditions.push(`item_library_code IN (${libraryPlaceholders})`);
        baseParams.push(...libraryCodes);
        paramIndex += libraryCodes.length;
      } else {
        baseConditions.push(`item_library_code ILIKE $${paramIndex}`);
        baseParams.push(`%${libraryCode}%`);
        paramIndex++;
      }
    }
    
    // Add collection code filter if provided
    if (collectionCode) {
      // Check if collectionCode contains comma (array of values)
      if (collectionCode.includes(',')) {
        const collectionCodes = collectionCode.split(',').map(code => code.trim());
        const collectionPlaceholders = collectionCodes.map((_, index) => `$${paramIndex + index}`).join(', ');
        baseConditions.push(`item_collection IN (${collectionPlaceholders})`);
        baseParams.push(...collectionCodes);
        paramIndex += collectionCodes.length;
      } else {
        baseConditions.push(`item_collection ILIKE $${paramIndex}`);
        baseParams.push(`%${collectionCode}%`);
        paramIndex++;
      }
    }

    if (itemTypeValues.length > 0) {
      if (itemTypeValues.length === 1) {
        baseConditions.push(`LOWER(item_type) = LOWER($${paramIndex})`);
        baseParams.push(itemTypeValues[0]);
        paramIndex++;
      } else {
        const itemTypePlaceholders = itemTypeValues.map((_, index) => `$${paramIndex + index}`).join(', ');
        baseConditions.push(`LOWER(item_type) IN (${itemTypePlaceholders})`);
        baseParams.push(...itemTypeValues.map(value => value.toLowerCase()));
        paramIndex += itemTypeValues.length;
      }
    }
    
    // Add date sanity check
    baseConditions.push("item_created_date >= '1970-01-01'");
    baseConditions.push("item_last_activity_date >= '1970-01-01'");
    
    const baseWhereClause = baseConditions.length > 0 ? 'WHERE ' + baseConditions.join(' AND ') : '';
    
    // Build dynamic log message
    let logMsg = 'Fetching all statistics';
    if (statusParam) logMsg += ` for status(es): ${statusParam}`;
    if (libraryCode) logMsg += ` for library: ${libraryCode}`;
    if (collectionCode) logMsg += ` and collection: ${collectionCode}`;
    if (itemTypeValues.length > 0) logMsg += ` and item type(s): ${itemTypeValues.join(', ')}`;
    if (minCharges) logMsg += `, min charges: ${minCharges}`;
    if (inactiveMonths) logMsg += `, inactive for ${inactiveMonths} months`;
    if (createdYears) logMsg += `, older than ${createdYears} years`;
    
    console.log(logMsg);

    // Create separate conditions for each distribution
    // Age distribution: ignores createdYears filter
    let ageConditions = [...baseConditions];
    let ageParams = [...baseParams];
    let ageParamIndex = paramIndex;
    
    if (minCharges !== null) {
      ageConditions.push(`item_legacy_total_charges >= $${ageParamIndex}`);
      ageParams.push(minCharges);
      ageParamIndex++;
    }
    if (inactiveMonths !== null) {
      ageConditions.push(`item_last_activity_date <= $${ageParamIndex}`);
      ageParams.push(new Date(Date.now() - inactiveMonths * 30 * 24 * 60 * 60 * 1000));
      ageParamIndex++;
    }
    
    // Charges distribution: ignores minCharges filter
    let chargesConditions = [...baseConditions];
    let chargesParams = [...baseParams];
    let chargesParamIndex = paramIndex;
    
    if (createdYears !== null) {
      chargesConditions.push(`item_created_date <= $${chargesParamIndex}`);
      chargesParams.push(new Date(Date.now() - createdYears * 365 * 24 * 60 * 60 * 1000));
      chargesParamIndex++;
    }
    if (inactiveMonths !== null) {
      chargesConditions.push(`item_last_activity_date <= $${chargesParamIndex}`);
      chargesParams.push(new Date(Date.now() - inactiveMonths * 30 * 24 * 60 * 60 * 1000));
      chargesParamIndex++;
    }
    
    // Inactivity distribution: ignores inactiveMonths filter
    let inactivityConditions = [...baseConditions];
    let inactivityParams = [...baseParams];
    let inactivityParamIndex = paramIndex;
    
    if (createdYears !== null) {
      inactivityConditions.push(`item_created_date <= $${inactivityParamIndex}`);
      inactivityParams.push(new Date(Date.now() - createdYears * 365 * 24 * 60 * 60 * 1000));
      inactivityParamIndex++;
    }
    if (minCharges !== null) {
      inactivityConditions.push(`item_legacy_total_charges >= $${inactivityParamIndex}`);
      inactivityParams.push(minCharges);
      inactivityParamIndex++;
    }
    
    // DOA distribution: uses all filters (since it's age-based but for DOA items only)
    let doaConditions = [...baseConditions];
    let doaParams = [...baseParams];
    let doaParamIndex = paramIndex;
    
    if (createdYears !== null) {
      doaConditions.push(`item_created_date <= $${doaParamIndex}`);
      doaParams.push(new Date(Date.now() - createdYears * 365 * 24 * 60 * 60 * 1000));
      doaParamIndex++;
    }
    if (minCharges !== null) {
      doaConditions.push(`item_legacy_total_charges >= $${doaParamIndex}`);
      doaParams.push(minCharges);
      doaParamIndex++;
    }
    if (inactiveMonths !== null) {
      doaConditions.push(`item_last_activity_date <= $${doaParamIndex}`);
      doaParams.push(new Date(Date.now() - inactiveMonths * 30 * 24 * 60 * 60 * 1000));
      doaParamIndex++;
    }
    
    // Build WHERE clauses
    const ageWhereClause = ageConditions.length > 0 ? 'WHERE ' + ageConditions.join(' AND ') : '';
    const chargesWhereClause = chargesConditions.length > 0 ? 'WHERE ' + chargesConditions.join(' AND ') : '';
    const inactivityWhereClause = inactivityConditions.length > 0 ? 'WHERE ' + inactivityConditions.join(' AND ') : '';
    const doaWhereClause = doaConditions.length > 0 ? 'WHERE ' + doaConditions.join(' AND ') : '';

    // Separate queries for each distribution
    const ageQuery = `
  SELECT 
    FLOOR(EXTRACT(EPOCH FROM (NOW() - item_created_date)) / (365.25 * 24 * 60 * 60)) as age_years,
    COUNT(*) as frequency
  FROM ${TABLES.SEARCHTABLE}
  ${ageWhereClause}
  GROUP BY FLOOR(EXTRACT(EPOCH FROM (NOW() - item_created_date)) / (365.25 * 24 * 60 * 60))
  ORDER BY age_years
`;

    const chargesQuery = `
      SELECT 
        item_legacy_total_charges as charges,
        COUNT(*) as frequency
      FROM ${TABLES.SEARCHTABLE}
      ${chargesWhereClause}
      GROUP BY charges
      ORDER BY charges
    `;

    const inactivityQuery = `
      SELECT 
        EXTRACT(MONTH FROM AGE(NOW(), item_last_activity_date)) + 
        12 * EXTRACT(YEAR FROM AGE(NOW(), item_last_activity_date)) as inactive_months,
        COUNT(*) as frequency
      FROM ${TABLES.SEARCHTABLE}
      ${inactivityWhereClause}
      GROUP BY inactive_months
      ORDER BY inactive_months
    `;

    const doaQuery = `
  SELECT 
    FLOOR(EXTRACT(EPOCH FROM (NOW() - item_created_date)) / (365.25 * 24 * 60 * 60)) as age_years,
    COUNT(*) as frequency
  FROM ${TABLES.SEARCHTABLE}
  ${doaWhereClause} ${doaConditions.length > 0 ? 'AND' : 'WHERE'} item_legacy_total_charges = 0
  GROUP BY FLOOR(EXTRACT(EPOCH FROM (NOW() - item_created_date)) / (365.25 * 24 * 60 * 60))
  ORDER BY age_years
`;

    // Count query for total (uses all filters)
    let totalConditions = [...baseConditions];
    let totalParams = [...baseParams];
    let totalParamIndex = paramIndex;
    
    if (createdYears !== null) {
      totalConditions.push(`item_created_date <= $${totalParamIndex}`);
      totalParams.push(new Date(Date.now() - createdYears * 365 * 24 * 60 * 60 * 1000));
      totalParamIndex++;
    }
    if (minCharges !== null) {
      totalConditions.push(`item_legacy_total_charges >= $${totalParamIndex}`);
      totalParams.push(minCharges);
      totalParamIndex++;
    }
    if (inactiveMonths !== null) {
      totalConditions.push(`item_last_activity_date <= $${totalParamIndex}`);
      totalParams.push(new Date(Date.now() - inactiveMonths * 30 * 24 * 60 * 60 * 1000));
      totalParamIndex++;
    }
    
    const totalQuery = `
      SELECT COUNT(*) as total_count FROM ${TABLES.SEARCHTABLE}
      ${totalConditions.length > 0 ? 'WHERE ' + totalConditions.join(' AND ') : ''}
    `;

    // Execute all queries in parallel
    const [ageResult, chargesResult, inactivityResult, doaResult, totalResult] = await Promise.all([
      pool.query(ageQuery, ageParams),
      pool.query(chargesQuery, chargesParams),
      pool.query(inactivityQuery, inactivityParams),
      pool.query(doaQuery, doaParams),
      pool.query(totalQuery, totalParams)
    ]);
    
    // Process results
    const ageMap = new Map();
    const chargesMap = new Map();
    const inactivityMap = new Map();
    const doaAgeMap = new Map();
    
    // Process age distribution
    ageResult.rows.forEach(record => {
  const age = record.age_years !== null ? parseInt(record.age_years) : 0;
  const frequency = parseInt(record.frequency);
  if (!isNaN(age) && age >= 0) {  // Only include valid ages
    ageMap.set(age, frequency);
  }
});
    
    // Process charges distribution
    chargesResult.rows.forEach(record => {
      const charges = parseInt(record.charges);
      const frequency = parseInt(record.frequency);
      chargesMap.set(charges, frequency);
    });
    
    // Process inactivity distribution
    inactivityResult.rows.forEach(record => {
      const inactive = parseInt(record.inactive_months);
      const frequency = parseInt(record.frequency);
      inactivityMap.set(inactive, frequency);
    });
    
    // Process DOA distribution
    doaResult.rows.forEach(record => {
  const age = record.age_years !== null ? parseInt(record.age_years) : 0;
  const frequency = parseInt(record.frequency);
  if (!isNaN(age) && age >= 0) {  // Only include valid ages
    doaAgeMap.set(age, frequency);
  }
});

    // Convert maps to sorted 2D arrays [value, count]
    const ageDistribution = Array.from(ageMap.entries()).sort((a, b) => a[0] - b[0]);
    const chargesDistribution = Array.from(chargesMap.entries()).sort((a, b) => a[0] - b[0]);
    const inactivityDistribution = Array.from(inactivityMap.entries()).sort((a, b) => a[0] - b[0]);
    const doaDistribution = Array.from(doaAgeMap.entries()).sort((a, b) => a[0] - b[0]);

    // Calculate min and max values for each distribution
    const ageValues = ageDistribution.map(([value]) => value);
    const chargesValues = chargesDistribution.map(([value]) => value);
    const inactivityValues = inactivityDistribution.map(([value]) => value);

    const min_age = ageValues.length > 0 ? Math.min(...ageValues) : null;
    const max_age = ageValues.length > 0 ? Math.max(...ageValues) : null;
    const min_charges = chargesValues.length > 0 ? Math.min(...chargesValues) : null;
    const max_charges = chargesValues.length > 0 ? Math.max(...chargesValues) : null;
    const min_inactive_months = inactivityValues.length > 0 ? Math.min(...inactivityValues) : null;
    const max_inactive_months = inactivityValues.length > 0 ? Math.max(...inactivityValues) : null;
    
    const totalCount = parseInt(totalResult.rows[0].total_count);
    
    // Return response with all frequency distributions
    res.json({
      count: totalCount,
      min_age: min_age,
      max_age: max_age,
      min_charges: min_charges,
      max_charges: max_charges,
      min_inactive_months: min_inactive_months,
      max_inactive_months: max_inactive_months,
      age_distribution: ageDistribution, // Ignores createdYears filter
      charges_distribution: chargesDistribution, // Ignores minCharges filter
      inactivity_distribution: inactivityDistribution, // Ignores inactiveMonths filter
      doa_distribution: doaDistribution, // Uses all filters (for DOA items only)
      criteria: { 
        libraryCode, 
        collectionCode,
        itemType: itemTypeValues.length > 0 ? itemTypeValues : null,
        status: statusParam,
        params: {
          minCharges: minCharges !== null ? { minCharges } : null,
          inactiveMonths: inactiveMonths !== null ? { inactiveMonths } : null,
          createdYears: createdYears !== null ? { createdYears } : null,
          itemType: itemTypeValues.length > 0 ? itemTypeValues : null
        }
      }
    });

  } catch (err) {
    console.error('PostgreSQL error details:', err);
    res.status(500).json({
      error: 'An error occurred while querying all statistics.',
      details: err.message,
      code: err.code || 'UNKNOWN'
    });
  }
});

  return router;
};