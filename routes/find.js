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
 * Returns items that match specified statuses
 * Now includes detailed breakdown by status with structure matching weeding.js
 * 
 * Required params: status (one or more of: missing, lost, claimed, intransit)
 * Optional params: libraryCode, collectionCode, inactiveWeeks (number of weeks with no activity)
 * 
 * Example: /find/results?status=missing (for MISSING items)
 * Example: /find/results?status=lost,claimed (for LOST-ASSUM and LOST-CLAIM items)
 * Example: /find/results?status=missing,lost,claimed,intransit (for all tracked items)
 */
router.get('/results', cacheMiddleware(1200), async (req, res) => {
  try {
    const statusParam = req.query.status;
    const libraryCode = req.query.libraryCode;
    const collectionCode = req.query.collectionCode;
    const inactiveWeeks = req.query.inactiveWeeks ? parseInt(req.query.inactiveWeeks, 10) : null;
    
    // Parse status parameter (can be comma-separated)
    const statuses = statusParam ? statusParam.split(',').map(s => s.trim().toLowerCase()) : [];
    
    // Map the status parameter to the corresponding database values
    const statusMap = {
      'missing': 'MISSING',
      'lost': 'LOST-ASSUM',
      'claimed': 'LOST-CLAIM',
      'intransit': 'INTRANSIT'
    };
    
    // Validate that all requested statuses are valid
    const validStatuses = Object.keys(statusMap);
    const invalidStatuses = statuses.filter(s => !validStatuses.includes(s));
    
    if (statuses.length === 0 || invalidStatuses.length > 0) {
      return res.status(400).json({
        error: 'Parameter status is required and must contain one or more of: missing, lost, claimed, intransit',
        validOptions: validStatuses,
        invalidProvided: invalidStatuses.length > 0 ? invalidStatuses : undefined,
        examples: [
          '/find/results?status=missing',
          '/find/results?status=lost,claimed',
          '/find/results?status=missing,lost,claimed,intransit'
        ]
      });
    }
    
    // Validate inactiveWeeks if provided
    if (inactiveWeeks !== null && (isNaN(inactiveWeeks) || inactiveWeeks < 0)) {
      return res.status(400).json({
        error: 'inactiveWeeks must be a non-negative number',
        example: '12'
      });
    }
    
    // Map selected statuses to their database values
    const databaseStatuses = statuses.map(s => statusMap[s]);
    
    // Build conditions for the query
    let conditions = [];
    let params = [];
    let paramIndex = 1;
    
    // Use IN operator for multiple statuses
    if (databaseStatuses.length === 1) {
      conditions.push(`item_status = $${paramIndex}`);
      params.push(databaseStatuses[0]);
      paramIndex++;
    } else {
      // Create placeholders for each status
      const statusPlaceholders = databaseStatuses.map((_, i) => `$${paramIndex + i}`);
      conditions.push(`item_status IN (${statusPlaceholders.join(', ')})`);
      params.push(...databaseStatuses);
      paramIndex += databaseStatuses.length;
    }
    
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
    
    // Add inactive weeks filter if provided
    if (inactiveWeeks !== null) {
      // Calculate the date from X weeks ago
      conditions.push(`item_last_activity_date <= $${paramIndex}`);
      params.push(new Date(Date.now() - inactiveWeeks * 7 * 24 * 60 * 60 * 1000));
      paramIndex++;
    }

    conditions.push("item_last_activity_date >= '1970-01-01'"); 
    
    // Log what we're querying
    const statusDescription = databaseStatuses.length === 1 
      ? `with status: ${databaseStatuses[0]}` 
      : `with statuses: ${databaseStatuses.join(', ')}`;
      
    console.log(`Fetching items ${statusDescription}${libraryCode ? ` for library: ${libraryCode}` : ''}${collectionCode ? ` and collection: ${collectionCode}` : ''}${inactiveWeeks !== null ? ` inactive for ${inactiveWeeks} weeks` : ''}`);

    const query = `
      SELECT * FROM ${TABLES.SEARCHTABLE}
      WHERE ${conditions.join(' AND ')}
      ORDER BY item_created_date
    `;

    const result = await pool.query(query, params);
    
    // Group items by their status
    const statusGroups = {};
    const totalItems = result.rows.length;
    
    // Initialize groups based on requested statuses
    databaseStatuses.forEach(status => {
      statusGroups[status] = [];
    });
    
    // Organize items by status
    result.rows.forEach(item => {
      if (statusGroups[item.item_status]) {
        statusGroups[item.item_status].push(item);
      }
    });
    
    // Create status breakdown with counts and percentages
    const statusBreakdown = [];
    for (const status in statusGroups) {
      const count = statusGroups[status].length;
      const percentage = totalItems > 0 ? parseFloat(((count / totalItems) * 100).toFixed(2)) : 0;
      
      // Find the display name (key) for this database status
      const displayName = Object.keys(statusMap).find(key => statusMap[key] === status);
      
      statusBreakdown.push({
        status: status,
        displayName: displayName ? displayName.toUpperCase() : status,
        count: count,
        percentage: percentage,
        items: statusGroups[status]
      });
    }
    
    // Sort status breakdown by count (descending)
    statusBreakdown.sort((a, b) => b.count - a.count);

    // Construct a more informative response that matches weeding.js structure
    // For find.js, none of the items are "on loan" in the traditional sense - they're all in special statuses
    const response = {
      totalItems: totalItems,
      // For structure consistency with weeding.js, but always empty for find.js
      onLoanItems: {
        count: 0,
        percentage: 0,
        items: []
      },
      // For find.js, all items are technically "available" in their respective statuses
      availableItems: {
        count: totalItems,
        percentage: 100,
        items: result.rows
      },
      // Keep the status breakdown which is important for find.js
      statusBreakdown: statusBreakdown,
      criteria: { 
        statuses: statuses,
        databaseValues: databaseStatuses,
        libraryCode,
        collectionCode,
        inactiveWeeks
      }
    };

    res.json(response);

  } catch (err) {
    console.error('PostgreSQL error details:', err);
    res.status(500).json({
      error: 'An error occurred while querying items.',
      details: err.message,
      code: err.code || 'UNKNOWN'
    });
  }
});

/**
 * GET /statistics
 * Returns comprehensive inactivity data for items with specified statuses
 */
router.get('/statistics', cacheMiddleware(1200), async (req, res) => {
  try {
    const statusParam = req.query.status;
    const libraryCode = req.query.libraryCode;
    const collectionCode = req.query.collectionCode;
    const inactiveWeeks = req.query.inactiveWeeks ? parseInt(req.query.inactiveWeeks, 10) : null;
    
    // Parse status parameter (can now be comma-separated)
    const statuses = statusParam ? statusParam.split(',').map(s => s.trim().toLowerCase()) : [];
    
    // Map the status parameter to the corresponding database values
    const statusMap = {
      'missing': 'MISSING',
      'lost': 'LOST-ASSUM',
      'claimed': 'LOST-CLAIM',
      'intransit': 'INTRANSIT'
    };
    
    // Validate that all requested statuses are valid
    const validStatuses = Object.keys(statusMap);
    const invalidStatuses = statuses.filter(s => !validStatuses.includes(s));
    
    if (statuses.length === 0 || invalidStatuses.length > 0) {
      return res.status(400).json({
        error: 'Parameter status is required and must contain one or more of: missing, lost, claimed, intransit',
        validOptions: validStatuses,
        invalidProvided: invalidStatuses.length > 0 ? invalidStatuses : undefined,
        examples: [
          '/find/statistics?status=missing',
          '/find/statistics?status=lost,claimed',
          '/find/statistics?status=missing,lost,claimed,intransit'
        ]
      });
    }
    
    // Validate inactiveWeeks if provided
    if (inactiveWeeks !== null && (isNaN(inactiveWeeks) || inactiveWeeks < 0)) {
      return res.status(400).json({
        error: 'inactiveWeeks must be a non-negative number',
        example: '12'
      });
    }
    
    // Map selected statuses to their database values
    const databaseStatuses = statuses.map(s => statusMap[s]);
    
    // Build conditions for the query
    let conditions = [];
    let params = [];
    let paramIndex = 1;
    
    // Use IN operator for multiple statuses
    if (databaseStatuses.length === 1) {
      conditions.push(`item_status = $${paramIndex}`);
      params.push(databaseStatuses[0]);
      paramIndex++;
    } else {
      // Create placeholders for each status
      const statusPlaceholders = databaseStatuses.map((_, i) => `$${paramIndex + i}`);
      conditions.push(`item_status IN (${statusPlaceholders.join(', ')})`);
      params.push(...databaseStatuses);
      paramIndex += databaseStatuses.length;
    }
    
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
    
    // Add inactive weeks filter if provided
    if (inactiveWeeks !== null) {
      // Calculate the date from X weeks ago
      conditions.push(`item_last_activity_date <= $${paramIndex}`);
      params.push(new Date(Date.now() - inactiveWeeks * 7 * 24 * 60 * 60 * 1000));
      paramIndex++;
    }
    
    // Add date sanity check - filter out dates before 1970 as they're likely errors
    conditions.push("item_last_activity_date >= '1970-01-01'"); 
    
    const whereClause = 'WHERE ' + conditions.join(' AND ');
    
    // Log what we're querying
    const statusDescription = databaseStatuses.length === 1 
      ? `for ${databaseStatuses[0]} items` 
      : `for items with statuses: ${databaseStatuses.join(', ')}`;
      
    console.log(`Fetching inactivity data ${statusDescription}${libraryCode ? ` at library: ${libraryCode}` : ''}${collectionCode ? ` and collection: ${collectionCode}` : ''}${inactiveWeeks !== null ? ` inactive for ${inactiveWeeks} weeks` : ''}`);

    // Get all inactivity data in one query - calculating weeks since last activity
    const query = `
      SELECT 
        FLOOR(EXTRACT(EPOCH FROM (NOW() - item_last_activity_date))/604800) as inactive_weeks
      FROM ${TABLES.SEARCHTABLE}
      ${whereClause}
      ORDER BY inactive_weeks
    `;

    const result = await pool.query(query, params);
    
    // Extract inactivity periods into an array (in weeks)
    const inactivityPeriods = result.rows.map(record => parseInt(record.inactive_weeks));
    
    // Return combined response - handle case when no items found
    res.json({
      count: inactivityPeriods.length,
      min_inactive_weeks: inactivityPeriods.length > 0 ? Math.min(...inactivityPeriods) : null,
      max_inactive_weeks: inactivityPeriods.length > 0 ? Math.max(...inactivityPeriods) : null,
      inactive_periods_weeks: inactivityPeriods,
      criteria: {
        statuses: statuses,
        databaseValues: databaseStatuses,
        libraryCode,
        collectionCode,
        inactiveWeeks
      }
    });

  } catch (err) {
    console.error('PostgreSQL error details:', err);
    res.status(500).json({
      error: 'An error occurred while querying inactivity data.',
      details: err.message,
      code: err.code || 'UNKNOWN'
    });
  }
});

/**
 * GET /piechart
 * Returns data formatted for pie charts showing distribution of items by status, age, or inactivity
 */
router.get('/piechart', cacheMiddleware(1200), async (req, res) => {
  try {
    const statusParam = req.query.status;
    const libraryCode = req.query.libraryCode;
    const collectionCode = req.query.collectionCode;
    const inactiveWeeks = req.query.inactiveWeeks ? parseInt(req.query.inactiveWeeks, 10) : null;
    const chartType = req.query.chartType ? req.query.chartType.toLowerCase() : 'age';
    
    // Parse status parameter (can be comma-separated)
    const statuses = statusParam ? statusParam.split(',').map(s => s.trim().toLowerCase()) : [];
    
    // Map the status parameter to the corresponding database values
    const statusMap = {
      'missing': 'MISSING',
      'lost': 'LOST-ASSUM',
      'claimed': 'LOST-CLAIM',
      'intransit': 'INTRANSIT'
    };
    
    // Validate that all requested statuses are valid
    const validStatuses = Object.keys(statusMap);
    const invalidStatuses = statuses.filter(s => !validStatuses.includes(s));
    
    if (statuses.length === 0 || invalidStatuses.length > 0) {
      return res.status(400).json({
        error: 'Parameter status is required and must contain one or more of: missing, lost, claimed, intransit',
        validOptions: validStatuses,
        invalidProvided: invalidStatuses.length > 0 ? invalidStatuses : undefined,
        examples: [
          '/find/piechart?status=missing',
          '/find/piechart?status=lost,claimed',
          '/find/piechart?status=missing,lost,claimed,intransit'
        ]
      });
    }
    
    // Validate chartType
    if (!['status', 'age', 'inactivity'].includes(chartType)) {
      return res.status(400).json({
        error: 'chartType parameter must be one of: status, age, inactivity',
        validOptions: ['status', 'age', 'inactivity'],
        examples: [
          '/find/piechart?status=missing&chartType=status',
          '/find/piechart?status=lost&chartType=age',
          '/find/piechart?status=intransit&chartType=inactivity'
        ]
      });
    }
    
    // Validate inactiveWeeks if provided
    if (inactiveWeeks !== null && (isNaN(inactiveWeeks) || inactiveWeeks < 0)) {
      return res.status(400).json({
        error: 'inactiveWeeks must be a non-negative number',
        example: '12'
      });
    }
    
    // Log what we're querying
    console.log(`Generating ${chartType} pie chart for ${statuses.join(',')} items${libraryCode ? ` at ${libraryCode}` : ''}${collectionCode ? ` in ${collectionCode}` : ''}`);
    
    // Map selected statuses to their database values
    const databaseStatuses = statuses.map(s => statusMap[s]);
    
    // First, get the total count with only basic filters (status, library, collection)
    let baseConditions = [];
    let baseParams = [];
    let baseParamIndex = 1;
    
    // Use IN operator for multiple statuses
    if (databaseStatuses.length === 1) {
      baseConditions.push(`item_status = $${baseParamIndex}`);
      baseParams.push(databaseStatuses[0]);
      baseParamIndex++;
    } else {
      // Create placeholders for each status
      const statusPlaceholders = databaseStatuses.map((_, i) => `$${baseParamIndex + i}`);
      baseConditions.push(`item_status IN (${statusPlaceholders.join(', ')})`);
      baseParams.push(...databaseStatuses);
      baseParamIndex += databaseStatuses.length;
    }
    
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
    
    // Add date sanity check
    baseConditions.push("item_last_activity_date >= '1970-01-01'");
    
    const totalQuery = `
      SELECT COUNT(*) AS total_count FROM ${TABLES.SEARCHTABLE}
      WHERE ${baseConditions.join(' AND ')}
    `;
    
    const totalResult = await pool.query(totalQuery, baseParams);
    const totalCount = parseInt(totalResult.rows[0].total_count);
    
    // Now handle different chart types
    let allConditions = [...baseConditions]; // Start with the base conditions
    let allParams = [...baseParams];  // Start with the base params
    let allParamIndex = baseParamIndex;
    
    // Add inactiveWeeks filter if provided
    if (inactiveWeeks !== null) {
      allConditions.push(`item_last_activity_date <= $${allParamIndex}`);
      allParams.push(new Date(Date.now() - inactiveWeeks * 7 * 24 * 60 * 60 * 1000));
      allParamIndex++;
    }
    
    // Set up chart-specific query and categories based on chartType
    let query = '';
    let categories = [];
    let colorPalette = ['#FF6384', '#36A2EB', '#FFCE56', '#4BC0C0', '#9966FF', '#FF9F40', '#C9CBCF', '#7BC043', '#F37736'];
    
    if (chartType === 'status') {
      if (statuses.length === 1) {
        // For single status, create a simple chart (not really a pie chart in this case)
        return res.json({
          totalItems: totalCount,
          includedItems: totalCount,
          excludedItems: 0,
          itemsByCategory: [{
            category: `${statuses[0].toUpperCase()} (${databaseStatuses[0]})`,
            count: totalCount,
            percentage: 100,
            color: colorPalette[0]
          }],
          pieChartData: {
            labels: [`${statuses[0].toUpperCase()} (${databaseStatuses[0]})`],
            datasets: [{
              data: [totalCount],
              backgroundColor: [colorPalette[0]],
              hoverBackgroundColor: [colorPalette[0]]
            }]
          },
          criteria: {
            chartType,
            statuses,
            libraryCode,
            collectionCode,
            inactiveWeeks
          }
        });
      } else {
        // For multiple statuses, show distribution between statuses
        const statusCounts = [];
        const statusLabels = [];
        const statusColors = [];
        
        for (let i = 0; i < statuses.length; i++) {
          const status = statuses[i];
          const dbStatus = databaseStatuses[i];
          
          // Create a new set of conditions for each status
          let statusConditions = [];
          let statusParams = [];
          let statusParamIndex = 1;
          
          statusConditions.push(`item_status = $${statusParamIndex}`);
          statusParams.push(dbStatus);
          statusParamIndex++;
          
          if (libraryCode) {
            statusConditions.push(`item_library_code ILIKE $${statusParamIndex}`);
            statusParams.push(`%${libraryCode}%`);
            statusParamIndex++;
          }
          
          if (collectionCode) {
            statusConditions.push(`item_collection ILIKE $${statusParamIndex}`);
            statusParams.push(`%${collectionCode}%`);
            statusParamIndex++;
          }
          
          if (inactiveWeeks !== null) {
            statusConditions.push(`item_last_activity_date <= $${statusParamIndex}`);
            statusParams.push(new Date(Date.now() - inactiveWeeks * 7 * 24 * 60 * 60 * 1000));
            statusParamIndex++;
          }
          
          statusConditions.push("item_last_activity_date >= '1970-01-01'");
          
          const statusQuery = `
            SELECT COUNT(*) AS status_count FROM ${TABLES.SEARCHTABLE}
            WHERE ${statusConditions.join(' AND ')}
          `;
          
          const statusResult = await pool.query(statusQuery, statusParams);
          const count = parseInt(statusResult.rows[0].status_count);
          
          statusCounts.push(count);
          statusLabels.push(`${status.toUpperCase()} (${dbStatus})`);
          statusColors.push(colorPalette[i % colorPalette.length]);
        }
        
        const totalDetailCount = statusCounts.reduce((sum, count) => sum + count, 0);
        const excludedCount = totalCount - totalDetailCount;
        
        // Calculate percentages
        const percentages = statusCounts.map(count => 
          parseFloat(((count / totalCount) * 100).toFixed(2))
        );
        
        const excludedPercentage = parseFloat(((excludedCount / totalCount) * 100).toFixed(2));
        
        // Create items by category
        const itemsByCategory = statuses.map((status, index) => ({
          category: `${status.toUpperCase()} (${databaseStatuses[index]})`,
          count: statusCounts[index],
          percentage: percentages[index],
          color: statusColors[index]
        }));
        
        // Add excluded category if there are excluded items
        if (excludedCount > 0) {
          statusCounts.push(excludedCount);
          statusLabels.push('Excluded (not matching criteria)');
          statusColors.push('#C9CBCF'); // Gray for excluded
          
          itemsByCategory.push({
            category: 'Excluded (not matching criteria)',
            count: excludedCount,
            percentage: excludedPercentage,
            color: '#C9CBCF'
          });
        }
        
        return res.json({
          totalItems: totalCount,
          includedItems: totalDetailCount,
          excludedItems: excludedCount,
          itemsByCategory,
          pieChartData: {
            labels: statusLabels,
            datasets: [{
              data: statusCounts,
              backgroundColor: statusColors,
              hoverBackgroundColor: statusColors
            }]
          },
          criteria: {
            chartType,
            statuses,
            libraryCode,
            collectionCode,
            inactiveWeeks
          }
        });
      }
    } else if (chartType === 'age') {
      // Define age categories similar to transfers.js
      categories = [
        { min: 0, max: 2, label: '0-2 years', color: colorPalette[0] },
        { min: 3, max: 5, label: '3-5 years', color: colorPalette[1] },
        { min: 6, max: 10, label: '6-10 years', color: colorPalette[2] },
        { min: 11, max: 15, label: '11-15 years', color: colorPalette[3] },
        { min: 16, max: Number.MAX_SAFE_INTEGER, label: '16+ years', color: colorPalette[4] }
      ];
      
      query = `
        SELECT 
          EXTRACT(YEAR FROM NOW()) - EXTRACT(YEAR FROM item_created_date) as age_years
        FROM ${TABLES.SEARCHTABLE}
        WHERE ${allConditions.join(' AND ')}
      `;
    } else if (chartType === 'inactivity') {
      // Define inactivity categories in weeks (different from transfers.js which uses months)
      categories = [
        { min: 0, max: 4, label: '0-4 weeks', color: colorPalette[0] },
        { min: 5, max: 12, label: '5-12 weeks', color: colorPalette[1] },
        { min: 13, max: 26, label: '13-26 weeks', color: colorPalette[2] },
        { min: 27, max: 52, label: '27-52 weeks', color: colorPalette[3] },
        { min: 53, max: Number.MAX_SAFE_INTEGER, label: '53+ weeks', color: colorPalette[4] }
      ];
      
      query = `
        SELECT 
          FLOOR(EXTRACT(EPOCH FROM (NOW() - item_last_activity_date))/604800) as inactive_weeks
        FROM ${TABLES.SEARCHTABLE}
        WHERE ${allConditions.join(' AND ')}
      `;
    }
    
    // Only proceed with detailed query for age or inactivity charts
    if (chartType === 'age' || chartType === 'inactivity') {
      const result = await pool.query(query, allParams);
      const excludedCount = totalCount - result.rows.length;
      
      if (result.rows.length === 0 && excludedCount === 0) {
        return res.json({
          totalItems: 0,
          includedItems: 0,
          excludedItems: 0,
          itemsByCategory: [],
          pieChartData: {
            labels: [],
            datasets: [{
              data: [],
              backgroundColor: [],
              hoverBackgroundColor: []
            }]
          },
          criteria: {
            chartType,
            statuses,
            libraryCode,
            collectionCode,
            inactiveWeeks
          }
        });
      }
      
      // Process the data based on chart type
      let counts = Array(categories.length).fill(0);
      
      if (chartType === 'age') {
        result.rows.forEach(record => {
          const age = parseInt(record.age_years);
          for (let i = 0; i < categories.length; i++) {
            if (age >= categories[i].min && age <= categories[i].max) {
              counts[i]++;
              break;
            }
          }
        });
      } else { // inactivity
        result.rows.forEach(record => {
          const inactive = parseInt(record.inactive_weeks);
          for (let i = 0; i < categories.length; i++) {
            if (inactive >= categories[i].min && inactive <= categories[i].max) {
              counts[i]++;
              break;
            }
          }
        });
      }
      
      // Add the excluded category
      const excludedCategory = { 
        label: 'Excluded (not matching criteria)', 
        color: '#C9CBCF' // Gray color for excluded
      };
      
      // Filter out empty categories from the included items
      const nonEmptyCategories = categories.filter((cat, index) => counts[index] > 0);
      const nonEmptyCounts = counts.filter(count => count > 0);
      
      // Calculate percentages
      const totalIncluded = result.rows.length;
      const percentages = nonEmptyCounts.map(count => 
        parseFloat(((count / totalCount) * 100).toFixed(2))
      );
      const excludedPercentage = parseFloat(((excludedCount / totalCount) * 100).toFixed(2));
      
      // Create the response with categories + excluded
      const itemsByCategory = nonEmptyCategories.map((category, index) => ({
        category: category.label,
        count: nonEmptyCounts[index],
        percentage: percentages[index],
        color: category.color
      }));
      
      // Add excluded to the categories if there are excluded items
      if (excludedCount > 0) {
        itemsByCategory.push({
          category: excludedCategory.label,
          count: excludedCount,
          percentage: excludedPercentage,
          color: excludedCategory.color
        });
      }
      
      // Create pie chart data including excluded
      const pieLabels = nonEmptyCategories.map(cat => cat.label);
      const pieColors = nonEmptyCategories.map(cat => cat.color);
      
      // Add excluded to the pie chart if there are excluded items
      if (excludedCount > 0) {
        pieLabels.push(excludedCategory.label);
        pieColors.push(excludedCategory.color);
        nonEmptyCounts.push(excludedCount);
      }
      
      const pieChartData = {
        labels: pieLabels,
        datasets: [{
          data: nonEmptyCounts,
          backgroundColor: pieColors,
          hoverBackgroundColor: pieColors
        }]
      };
      
      res.json({
        totalItems: totalCount,
        includedItems: totalIncluded,
        excludedItems: excludedCount,
        itemsByCategory,
        pieChartData,
        criteria: {
          chartType,
          statuses,
          libraryCode,
          collectionCode,
          inactiveWeeks
        }
      });
    }
  } catch (err) {
    console.error('PostgreSQL error details:', err);
    res.status(500).json({
      error: 'An error occurred while generating pie chart data.',
      details: err.message,
      code: err.code || 'UNKNOWN'
    });
  }
});

/**
 * GET /allpiecharts
 * Returns data formatted for ALL pie chart types in a single response
 * Structure matches the updated weeding.js and transfers.js routes
 */
router.get('/allpiecharts', cacheMiddleware(1200), async (req, res) => {
  try {
    const statusParam = req.query.status;
    const libraryCode = req.query.libraryCode;
    const collectionCode = req.query.collectionCode;
    const inactiveWeeks = req.query.inactiveWeeks ? parseInt(req.query.inactiveWeeks, 10) : null;
    
    // Parse status parameter (can be comma-separated)
    const statuses = statusParam ? statusParam.split(',').map(s => s.trim().toLowerCase()) : [];
    
    // Map the status parameter to the corresponding database values
    const statusMap = {
      'missing': 'MISSING',
      'lost': 'LOST-ASSUM',
      'claimed': 'LOST-CLAIM',
      'intransit': 'INTRANSIT'
    };
    
    // Validate that all requested statuses are valid
    const validStatuses = Object.keys(statusMap);
    const invalidStatuses = statuses.filter(s => !validStatuses.includes(s));
    
    if (statuses.length === 0 || invalidStatuses.length > 0) {
      return res.status(400).json({
        error: 'Parameter status is required and must contain one or more of: missing, lost, claimed, intransit',
        validOptions: validStatuses,
        invalidProvided: invalidStatuses.length > 0 ? invalidStatuses : undefined,
        examples: [
          '/find/allpiecharts?status=missing',
          '/find/allpiecharts?status=lost,claimed',
          '/find/allpiecharts?status=missing,lost,claimed,intransit'
        ]
      });
    }
    
    // Validate inactiveWeeks if provided
    if (inactiveWeeks !== null && (isNaN(inactiveWeeks) || inactiveWeeks < 0)) {
      return res.status(400).json({
        error: 'inactiveWeeks must be a non-negative number',
        example: '12'
      });
    }
    
    // Log what we're querying
    console.log(`Generating all pie chart data for ${statuses.join(',')} items${libraryCode ? ` at ${libraryCode}` : ''}${collectionCode ? ` in ${collectionCode}` : ''}`);
    
    // Map selected statuses to their database values
    const databaseStatuses = statuses.map(s => statusMap[s]);
    
    // First, get the total count with only basic filters (status, library, collection)
    let baseConditions = [];
    let baseParams = [];
    let baseParamIndex = 1;
    
    // Use IN operator for multiple statuses
    if (databaseStatuses.length === 1) {
      baseConditions.push(`item_status = $${baseParamIndex}`);
      baseParams.push(databaseStatuses[0]);
      baseParamIndex++;
    } else {
      // Create placeholders for each status
      const statusPlaceholders = databaseStatuses.map((_, i) => `$${baseParamIndex + i}`);
      baseConditions.push(`item_status IN (${statusPlaceholders.join(', ')})`);
      baseParams.push(...databaseStatuses);
      baseParamIndex += databaseStatuses.length;
    }
    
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
    
    // Add date sanity check
    baseConditions.push("item_last_activity_date >= '1970-01-01'");
    
    const totalQuery = `
      SELECT COUNT(*) AS total_count FROM ${TABLES.SEARCHTABLE}
      WHERE ${baseConditions.join(' AND ')}
    `;
    
    const totalResult = await pool.query(totalQuery, baseParams);
    const totalCount = parseInt(totalResult.rows[0].total_count);

    // Create filter-specific conditions (with inactiveWeeks if provided)
    let filterConditions = [...baseConditions]; // Start with the base conditions
    let filterParams = [...baseParams];  // Start with the base params
    let filterParamIndex = baseParamIndex;
    
    // Define excluded condition for inactiveWeeks
    let excludedCondition = '';
    let excludedParams = [...baseParams];
    
    // Add inactiveWeeks filter if provided
    if (inactiveWeeks !== null) {
      const inactiveDate = new Date(Date.now() - inactiveWeeks * 7 * 24 * 60 * 60 * 1000);
      filterConditions.push(`item_last_activity_date <= $${filterParamIndex}`);
      filterParams.push(inactiveDate);
      filterParamIndex++;
      
      // Define the excluded condition (items with more recent activity)
      excludedCondition = `item_last_activity_date > $${baseParamIndex}`;
      excludedParams.push(inactiveDate);
    } else {
      // If no additional filters, nothing is excluded
      excludedCondition = "FALSE";
    }
    
    // Get count of excluded items
    const excludedQuery = `
      SELECT COUNT(*) AS excluded_count FROM ${TABLES.SEARCHTABLE}
      WHERE ${baseConditions.length > 0 ? baseConditions.join(' AND ') + ' AND ' : ''} ${excludedCondition}
    `;
    
    let excludedCount = 0;
    if (inactiveWeeks !== null) {
      const excludedResult = await pool.query(excludedQuery, excludedParams);
      excludedCount = parseInt(excludedResult.rows[0].excluded_count);
    }

    // Prepare the response object that will hold all chart data
    const response = {
      totalItems: totalCount,
      onLoanItems: 0, // For find.js, nothing is actually on loan
      availableItems: totalCount, // All items are "available" in their respective statuses
      excludedItems: excludedCount,
      includedItems: totalCount - excludedCount,
      charts: {}
    };

    // 1. Generate STATUS chart data (only if multiple statuses)
    if (statuses.length > 1) {
      // For multiple statuses, show distribution between statuses
      const statusItemsByCategory = [];
      
      for (let i = 0; i < statuses.length; i++) {
        const status = statuses[i];
        const dbStatus = databaseStatuses[i];
        
        // Create a new set of conditions for each status
        let statusConditions = [];
        let statusParams = [];
        let statusParamIndex = 1;
        
        statusConditions.push(`item_status = $${statusParamIndex}`);
        statusParams.push(dbStatus);
        statusParamIndex++;
        
        if (libraryCode) {
          statusConditions.push(`item_library_code ILIKE $${statusParamIndex}`);
          statusParams.push(`%${libraryCode}%`);
          statusParamIndex++;
        }
        
        if (collectionCode) {
          statusConditions.push(`item_collection ILIKE $${statusParamIndex}`);
          statusParams.push(`%${collectionCode}%`);
          statusParamIndex++;
        }
        
        if (inactiveWeeks !== null) {
          statusConditions.push(`item_last_activity_date <= $${statusParamIndex}`);
          statusParams.push(new Date(Date.now() - inactiveWeeks * 7 * 24 * 60 * 60 * 1000));
          statusParamIndex++;
        }
        
        statusConditions.push("item_last_activity_date >= '1970-01-01'");
        
        const statusQuery = `
          SELECT COUNT(*) AS status_count FROM ${TABLES.SEARCHTABLE}
          WHERE ${statusConditions.join(' AND ')}
        `;
        
        // Query for excluded items for this status
        const statusExcludedQuery = `
          SELECT COUNT(*) AS excluded_count FROM ${TABLES.SEARCHTABLE}
          WHERE item_status = $1 
          ${libraryCode ? 'AND item_library_code ILIKE $2' : ''}
          ${collectionCode ? `AND item_collection ILIKE $${libraryCode ? '3' : '2'}` : ''}
          ${inactiveWeeks !== null ? `AND item_last_activity_date > $${(libraryCode ? 1 : 0) + (collectionCode ? 1 : 0) + 2}` : ''}
          AND item_last_activity_date >= '1970-01-01'
        `;
        
        let statusExcludedParams = [dbStatus];
        if (libraryCode) statusExcludedParams.push(`%${libraryCode}%`);
        if (collectionCode) statusExcludedParams.push(`%${collectionCode}%`);
        if (inactiveWeeks !== null) {
          statusExcludedParams.push(new Date(Date.now() - inactiveWeeks * 7 * 24 * 60 * 60 * 1000));
        }
        
        const [statusResult, statusExcludedResult] = await Promise.all([
          pool.query(statusQuery, statusParams),
          inactiveWeeks !== null ? pool.query(statusExcludedQuery, statusExcludedParams) : { rows: [{ excluded_count: 0 }] }
        ]);
        
        const count = parseInt(statusResult.rows[0].status_count);
        const excludedForStatus = parseInt(statusExcludedResult.rows[0].excluded_count);
        
        statusItemsByCategory.push({
          category: `${status.toUpperCase()} (${dbStatus})`,
          count: count,
          onLoan: 0, // These are already status-specific items, not loans
          available: count, // All are available in their current status
          excluded: excludedForStatus
        });
      }
      
      response.charts.status = {
        itemsByCategory: statusItemsByCategory
      };
    } else if (statuses.length === 1) {
      // For single status, create a simple status chart
      const includedCount = totalCount - excludedCount;
      
      response.charts.status = {
        itemsByCategory: [{
          category: `${statuses[0].toUpperCase()} (${databaseStatuses[0]})`,
          count: includedCount,
          onLoan: 0,
          available: includedCount,
          excluded: excludedCount
        }]
      };
    }

    // 2. Generate AGE chart data with excluded items tracking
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
        EXTRACT(YEAR FROM NOW()) - EXTRACT(YEAR FROM item_created_date) as age_years
      FROM ${TABLES.SEARCHTABLE}
      WHERE ${filterConditions.join(' AND ')}
    `;
    
    // Query for excluded items (due to inactiveWeeks)
    const ageExcludedQuery = inactiveWeeks !== null ? `
      SELECT 
        EXTRACT(YEAR FROM NOW()) - EXTRACT(YEAR FROM item_created_date) as age_years
      FROM ${TABLES.SEARCHTABLE}
      WHERE ${baseConditions.join(' AND ')} AND ${excludedCondition}
    ` : null;
    
    let ageResult, ageExcludedResult;
    
    if (inactiveWeeks !== null) {
      [ageResult, ageExcludedResult] = await Promise.all([
        pool.query(ageQuery, filterParams),
        pool.query(ageExcludedQuery, excludedParams)
      ]);
    } else {
      ageResult = await pool.query(ageQuery, filterParams);
      ageExcludedResult = { rows: [] };
    }
    
    let ageCounts = Array(ageCategories.length).fill(0);
    let ageExcludedCounts = Array(ageCategories.length).fill(0);
    
    // Process included items
    ageResult.rows.forEach(record => {
      const age = parseInt(record.age_years);
      for (let i = 0; i < ageCategories.length; i++) {
        if (age >= ageCategories[i].min && age <= ageCategories[i].max) {
          ageCounts[i]++;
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

    // Filter out empty categories (but include if they have excluded items)
    const nonEmptyAgeIndices = ageCounts.map((count, i) => 
      (count > 0 || ageExcludedCounts[i] > 0) ? i : -1
    ).filter(i => i !== -1);
    
    const nonEmptyAgeCategories = nonEmptyAgeIndices.map(i => ageCategories[i]);
    const nonEmptyAgeCounts = nonEmptyAgeIndices.map(i => ageCounts[i]);
    const nonEmptyAgeExcludedCounts = nonEmptyAgeIndices.map(i => ageExcludedCounts[i]);
    
    // Create the response with categories for age
    const ageItemsByCategory = nonEmptyAgeCategories.map((category, index) => ({
      category: category.label,
      count: nonEmptyAgeCounts[index],
      onLoan: 0,
      available: nonEmptyAgeCounts[index],
      excluded: nonEmptyAgeExcludedCounts[index]
    }));
    
    response.charts.age = {
      itemsByCategory: ageItemsByCategory
    };
    
    // 3. Generate INACTIVITY chart data with excluded counts
    const inactivityCategories = [
      { min: 0, max: 4, label: '0-4 weeks' },
      { min: 5, max: 12, label: '5-12 weeks' },
      { min: 13, max: 26, label: '13-26 weeks' },
      { min: 27, max: 52, label: '27-52 weeks' },
      { min: 53, max: Number.MAX_SAFE_INTEGER, label: '53+ weeks' }
    ];
    
    // Query for included items
    const inactivityQuery = `
      SELECT 
        FLOOR(EXTRACT(EPOCH FROM (NOW() - item_last_activity_date))/604800) as inactive_weeks
      FROM ${TABLES.SEARCHTABLE}
      WHERE ${filterConditions.join(' AND ')}
    `;
    
    // Query for excluded items
    const inactivityExcludedQuery = inactiveWeeks !== null ? `
      SELECT 
        FLOOR(EXTRACT(EPOCH FROM (NOW() - item_last_activity_date))/604800) as inactive_weeks
      FROM ${TABLES.SEARCHTABLE}
      WHERE ${baseConditions.join(' AND ')} AND ${excludedCondition}
    ` : null;
    
    let inactivityResult, inactivityExcludedResult;
    
    if (inactiveWeeks !== null) {
      [inactivityResult, inactivityExcludedResult] = await Promise.all([
        pool.query(inactivityQuery, filterParams),
        pool.query(inactivityExcludedQuery, excludedParams)
      ]);
    } else {
      inactivityResult = await pool.query(inactivityQuery, filterParams);
      inactivityExcludedResult = { rows: [] };
    }
    
    let inactivityCounts = Array(inactivityCategories.length).fill(0);
    let inactivityExcludedCounts = Array(inactivityCategories.length).fill(0);
    
    // Process included items
    inactivityResult.rows.forEach(record => {
      const inactive = parseInt(record.inactive_weeks);
      for (let i = 0; i < inactivityCategories.length; i++) {
        if (inactive >= inactivityCategories[i].min && inactive <= inactivityCategories[i].max) {
          inactivityCounts[i]++;
          break;
        }
      }
    });
    
    // Process excluded items
    inactivityExcludedResult.rows.forEach(record => {
      const inactive = parseInt(record.inactive_weeks);
      for (let i = 0; i < inactivityCategories.length; i++) {
        if (inactive >= inactivityCategories[i].min && inactive <= inactivityCategories[i].max) {
          inactivityExcludedCounts[i]++;
          break;
        }
      }
    });

    // Filter out empty categories
    const nonEmptyInactivityIndices = inactivityCounts.map((count, i) => 
      (count > 0 || inactivityExcludedCounts[i] > 0) ? i : -1
    ).filter(i => i !== -1);
    
    const nonEmptyInactivityCategories = nonEmptyInactivityIndices.map(i => inactivityCategories[i]);
    const nonEmptyInactivityCounts = nonEmptyInactivityIndices.map(i => inactivityCounts[i]);
    const nonEmptyInactivityExcludedCounts = nonEmptyInactivityIndices.map(i => inactivityExcludedCounts[i]);
    
    // Create response for inactivity
    const inactivityItemsByCategory = nonEmptyInactivityCategories.map((category, index) => ({
      category: category.label,
      count: nonEmptyInactivityCounts[index],
      onLoan: 0,
      available: nonEmptyInactivityCounts[index],
      excluded: nonEmptyInactivityExcludedCounts[index]
    }));
    
    response.charts.inactivity = {
      itemsByCategory: inactivityItemsByCategory
    };

    // 4. Generate LIBRARY chart data with excluded counts
    const libraryQuery = `
      SELECT 
        item_library_code as library_code,
        COUNT(*) as count
      FROM ${TABLES.SEARCHTABLE}
      WHERE ${filterConditions.join(' AND ')}
      GROUP BY item_library_code
      ORDER BY COUNT(*) DESC
    `;
    
    const libraryExcludedQuery = inactiveWeeks !== null ? `
      SELECT 
        item_library_code as library_code, 
        COUNT(*) as count
      FROM ${TABLES.SEARCHTABLE}
      WHERE ${baseConditions.join(' AND ')} AND ${excludedCondition}
      GROUP BY item_library_code
      ORDER BY COUNT(*) DESC
    ` : null;
    
    let libraryResult, libraryExcludedResult;
    
    if (inactiveWeeks !== null) {
      [libraryResult, libraryExcludedResult] = await Promise.all([
        pool.query(libraryQuery, filterParams),
        pool.query(libraryExcludedQuery, excludedParams)
      ]);
    } else {
      libraryResult = await pool.query(libraryQuery, filterParams);
      libraryExcludedResult = { rows: [] };
    }
    
    // Create a map of excluded counts by library code
    const libraryExcludedMap = {};
    libraryExcludedResult.rows.forEach(record => {
      libraryExcludedMap[record.library_code] = parseInt(record.count);
    });
    
    const libraryCategories = libraryResult.rows.map((record) => ({
      category: record.library_code || 'Unknown',
      count: parseInt(record.count),
      onLoan: 0,
      available: parseInt(record.count),
      excluded: libraryExcludedMap[record.library_code] || 0
    }));
    
    // Add libraries that only appear in excluded items
    if (inactiveWeeks !== null) {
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
    }
    
    response.charts.library = {
      itemsByCategory: libraryCategories
    };

    // 5. Generate COLLECTION chart data with excluded counts
    const collectionQuery = `
      SELECT 
        item_collection as collection,
        COUNT(*) as count
      FROM ${TABLES.SEARCHTABLE}
      WHERE ${filterConditions.join(' AND ')}
      GROUP BY item_collection
      ORDER BY COUNT(*) DESC
    `;
    
    const collectionExcludedQuery = inactiveWeeks !== null ? `
      SELECT 
        item_collection as collection,
        COUNT(*) as count
      FROM ${TABLES.SEARCHTABLE}
      WHERE ${baseConditions.join(' AND ')} AND ${excludedCondition}
      GROUP BY item_collection
      ORDER BY COUNT(*) DESC
    ` : null;
    
    let collectionResult, collectionExcludedResult;
    
    if (inactiveWeeks !== null) {
      [collectionResult, collectionExcludedResult] = await Promise.all([
        pool.query(collectionQuery, filterParams),
        pool.query(collectionExcludedQuery, excludedParams)
      ]);
    } else {
      collectionResult = await pool.query(collectionQuery, filterParams);
      collectionExcludedResult = { rows: [] };
    }
    
    // Create a map of excluded counts by collection
    const collectionExcludedMap = {};
    collectionExcludedResult.rows.forEach(record => {
      collectionExcludedMap[record.collection] = parseInt(record.count);
    });
    
    const collectionCategories = collectionResult.rows.map((record) => ({
      category: record.collection || 'Unknown',
      count: parseInt(record.count),
      onLoan: 0,
      available: parseInt(record.count),
      excluded: collectionExcludedMap[record.collection] || 0
    }));
    
    // Add collections that only appear in excluded items
    if (inactiveWeeks !== null) {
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
    }
    
    response.charts.collection = {
      itemsByCategory: collectionCategories
    };

    // 6. Generate CHARGES chart data with excluded counts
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
    item_legacy_total_charges as charges
  FROM ${TABLES.SEARCHTABLE}
  WHERE ${filterConditions.join(' AND ')}
`;

// Query for excluded items
const chargesExcludedQuery = inactiveWeeks !== null ? `
  SELECT 
    item_legacy_total_charges as charges
  FROM ${TABLES.SEARCHTABLE}
  WHERE ${baseConditions.join(' AND ')} AND ${excludedCondition}
` : null;

let chargesResult, chargesExcludedResult;

if (inactiveWeeks !== null) {
  [chargesResult, chargesExcludedResult] = await Promise.all([
    pool.query(chargesQuery, filterParams),
    pool.query(chargesExcludedQuery, excludedParams)
  ]);
} else {
  chargesResult = await pool.query(chargesQuery, filterParams);
  chargesExcludedResult = { rows: [] };
}

let chargesCounts = Array(chargesCategories.length).fill(0);
let chargesExcludedCounts = Array(chargesCategories.length).fill(0);

// Process included items
chargesResult.rows.forEach(record => {
  const charges = parseInt(record.charges) || 0;
  
  for (let i = 0; i < chargesCategories.length; i++) {
    if (charges >= chargesCategories[i].min && charges <= chargesCategories[i].max) {
      chargesCounts[i]++;
      break;
    }
  }
});

// Process excluded items
chargesExcludedResult.rows.forEach(record => {
  const charges = parseInt(record.charges) || 0;
  
  for (let i = 0; i < chargesCategories.length; i++) {
    if (charges >= chargesCategories[i].min && charges <= chargesCategories[i].max) {
      chargesExcludedCounts[i]++;
      break;
    }
  }
});

// Filter out empty categories
const nonEmptyChargesIndices = chargesCounts.map((count, i) => 
  (count > 0 || chargesExcludedCounts[i] > 0) ? i : -1
).filter(i => i !== -1);

const nonEmptyChargesCategories = nonEmptyChargesIndices.map(i => chargesCategories[i]);
const nonEmptyChargesCounts = nonEmptyChargesIndices.map(i => chargesCounts[i]);
const nonEmptyChargesExcludedCounts = nonEmptyChargesIndices.map(i => chargesExcludedCounts[i]);

// Create response for charges
const chargesItemsByCategory = nonEmptyChargesCategories.map((category, index) => ({
  category: category.label,
  count: nonEmptyChargesCounts[index],
  onLoan: 0, // In find.js nothing is on loan
  available: nonEmptyChargesCounts[index],
  excluded: nonEmptyChargesExcludedCounts[index]
}));

response.charts.charges = {
  itemsByCategory: chargesItemsByCategory
};

    // Send the complete response with all chart types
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

