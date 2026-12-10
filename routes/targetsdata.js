const express = require('express');
const router = express.Router();

module.exports = function(pool, TABLES, cache) {
  const TABLE = TABLES.SEARCHTABLE;

  // GET /api/targetsdata
  router.get('/', async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') {
      res.status(200).end();
      return;
    }

    if (req.method !== 'GET') {
      res.status(405).json({ error: 'Method Not Allowed' });
      return;
    }

    try {
      const { libraryCode, collectionCode, status: statusParam, minCharges, maxCharges, inactiveMonths, maxInactiveMonths, createdYears, maxCreatedYears, doa, author, title } = req.query;
      
      // Optional filter parameters for excluded items calculation
      const minChargesValue = minCharges ? parseInt(minCharges, 10) : null;
      const maxChargesValue = maxCharges ? parseInt(maxCharges, 10) : null;
      const inactiveMonthsValue = inactiveMonths ? parseInt(inactiveMonths, 10) : null;
      const maxInactiveMonthsValue = maxInactiveMonths ? parseInt(maxInactiveMonths, 10) : null;
      const createdYearsValue = createdYears ? parseInt(createdYears, 10) : null;
      const maxCreatedYearsValue = maxCreatedYears ? parseInt(maxCreatedYears, 10) : null;
      const doaValue = doa === 'true' || doa === '1';

      // Determine which filters are active
      const hasMinChargesFilter = minChargesValue !== null;
      const hasMaxChargesFilter = maxChargesValue !== null;
      const hasInactivityFilter = inactiveMonthsValue !== null;
      const hasMaxInactivityFilter = maxInactiveMonthsValue !== null;
      const hasCreatedYearsFilter = createdYearsValue !== null;
      const hasMaxCreatedYearsFilter = maxCreatedYearsValue !== null;
      const hasDoaFilter = doaValue;
      const hasAuthorFilter = author && author.trim().length > 0;
      const hasTitleFilter = title && title.trim().length > 0;
      const hasAnyFilter = hasMinChargesFilter || hasMaxChargesFilter || hasInactivityFilter || hasMaxInactivityFilter || hasCreatedYearsFilter || hasMaxCreatedYearsFilter || hasDoaFilter || hasAuthorFilter || hasTitleFilter;

      // Build query conditions based on library and collection codes
      let baseConditions = [];
      let baseParams = [];
      let baseParamIndex = 1;

      // Handle author filtering
      if (hasAuthorFilter) {
        // Split the author name into individual words for more flexible matching
        const authorWords = author.trim().split(/\s+/);
        let authorConditions = [];
        
        // Create a condition for each word in the author name
        authorWords.forEach((word) => {
          authorConditions.push(`catalog_author ILIKE $${baseParamIndex}`);
          baseParams.push(`%${word}%`);
          baseParamIndex++;
        });
        
        // Add the combined author conditions to the WHERE clause
        // Each word must be present in the author field
        baseConditions.push(`(${authorConditions.join(' AND ')})`);
      }

      // Handle title filtering
      if (hasTitleFilter) {
        baseConditions.push(`catalog_title ILIKE $${baseParamIndex}`);
        baseParams.push(`%${title}%`);
        baseParamIndex++;
      }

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
              '/targetsdata?status=missing',
              '/targetsdata?status=lost,claimed',
              '/targetsdata?status=on-loan,available'
            ]
          });
        }
        
        // Handle "available" as a special case
        if (statuses.includes('available')) {
          // If only "available" is specified
          if (statuses.length === 1) {
            const excludedStatuses = ['MISSING', 'LOST-ASSUM', 'LOST-CLAIM', 'INTRANSIT', 'ON-LOAN', 'HOLDS'];
            const statusPlaceholders = excludedStatuses.map((_, i) => `$${baseParamIndex + i}`).join(', ');
            baseConditions.push(`item_status NOT IN (${statusPlaceholders})`);
            baseParams.push(...excludedStatuses);
            baseParamIndex += excludedStatuses.length;
          } else {
            // If "available" is mixed with other statuses, treat it as a combination
            const otherStatuses = statuses.filter(s => s !== 'available').map(s => statusMap[s]);
            const excludedStatuses = ['MISSING', 'LOST-ASSUM', 'LOST-CLAIM', 'INTRANSIT', 'ON-LOAN', 'HOLDS'];
            
            // Create condition for: (status IN otherStatuses) OR (status NOT IN excludedStatuses)
            if (otherStatuses.length > 0) {
              const otherPlaceholders = otherStatuses.map((_, i) => `$${baseParamIndex + i}`).join(', ');
              const excludedPlaceholders = excludedStatuses.map((_, i) => `$${baseParamIndex + otherStatuses.length + i}`).join(', ');
              baseConditions.push(`(item_status IN (${otherPlaceholders}) OR item_status NOT IN (${excludedPlaceholders}))`);
              baseParams.push(...otherStatuses, ...excludedStatuses);
              baseParamIndex += otherStatuses.length + excludedStatuses.length;
            }
          }
        } else {
          // Normal status filtering (no "available")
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
      }

      if (libraryCode) {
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

      // Add DOA filter if provided
      if (hasDoaFilter) {
        baseConditions.push("item_legacy_total_charges < 2");
      }

      // Get unfiltered total count
      const unfilteredTotalQuery = `
        SELECT COUNT(*) AS unfiltered_total_count FROM ${TABLE}
        ${baseConditions.length > 0 ? 'WHERE ' + baseConditions.join(' AND ') : ''}
      `;
      const unfilteredTotalResult = await pool.query(unfilteredTotalQuery, baseParams);
      const unfilteredTotalCount = parseInt(unfilteredTotalResult.rows[0].unfiltered_total_count);

      // Get total unfiltered count (no filters at all) for percentage calculations
      const totalUnfilteredQuery = `SELECT COUNT(*) AS total_unfiltered_count FROM ${TABLE}`;
      const totalUnfilteredResult = await pool.query(totalUnfilteredQuery);
      const totalUnfilteredCount = parseInt(totalUnfilteredResult.rows[0].total_unfiltered_count);

      // Build filtered conditions
      let filteredConditions = [...baseConditions];
      let filteredParams = [...baseParams];
      let filteredParamIndex = baseParamIndex;

      if (hasAnyFilter) {
        if (hasMinChargesFilter) {
          filteredConditions.push(`item_legacy_total_charges >= $${filteredParamIndex}`);
          filteredParams.push(minChargesValue);
          filteredParamIndex++;
        }
        
        if (hasMaxChargesFilter) {
          filteredConditions.push(`item_legacy_total_charges <= $${filteredParamIndex}`);
          filteredParams.push(maxChargesValue);
          filteredParamIndex++;
        }
        
        if (hasInactivityFilter) {
          const deadDate = new Date(Date.now() - inactiveMonthsValue * 30 * 24 * 60 * 60 * 1000);
          filteredConditions.push(`item_last_activity_date <= $${filteredParamIndex}`);
          filteredParams.push(deadDate);
          filteredParamIndex++;
        }
        
        if (hasMaxInactivityFilter) {
          const maxDeadDate = new Date(Date.now() - maxInactiveMonthsValue * 30 * 24 * 60 * 60 * 1000);
          filteredConditions.push(`item_last_activity_date >= $${filteredParamIndex}`);
          filteredParams.push(maxDeadDate);
          filteredParamIndex++;
        }
        
        if (hasCreatedYearsFilter) {
          const oldDate = new Date(Date.now() - createdYearsValue * 365 * 24 * 60 * 60 * 1000);
          filteredConditions.push(`item_created_date <= $${filteredParamIndex}`);
          filteredParams.push(oldDate);
          filteredParamIndex++;
        }
        
        if (hasMaxCreatedYearsFilter) {
          const maxOldDate = new Date(Date.now() - maxCreatedYearsValue * 365 * 24 * 60 * 60 * 1000);
          filteredConditions.push(`item_created_date >= $${filteredParamIndex}`);
          filteredParams.push(maxOldDate);
          filteredParamIndex++;
        }
      }

      // Use filtered conditions for main counts (DOA filter is already in baseConditions)
      const activeConditions = hasAnyFilter ? filteredConditions : baseConditions;
      const activeParams = hasAnyFilter ? filteredParams : baseParams;

      // Build count conditions: exclude lost/missing statuses from all COUNT queries
      // unless the user explicitly requested those statuses via ?status=
      // item_legacy_total_charges queries are exempt (historic charges remain valid)
      const LOST_STATUSES = ['MISSING', 'LOST-ASSUM', 'LOST-CLAIM'];
      const OFF_SHELF_STATUSES = ['MISSING', 'LOST-ASSUM', 'LOST-CLAIM', 'ON-LOAN', 'HOLDS', 'INTRANSIT', 'INSTRANSIT'];
      const lostStatusKeys = ['missing', 'lost', 'claimed', 'on-loan', 'holds', 'intransit'];
      const requestedStatuses = statusParam ? statusParam.split(',').map(s => s.trim().toLowerCase()) : [];
      const shouldExcludeLostStatuses = !requestedStatuses.some(s => lostStatusKeys.includes(s));

      let notLostConditions = [...activeConditions];
      let notLostParams = [...activeParams];
      if (shouldExcludeLostStatuses) {
        const lostParamIndex = notLostParams.length + 1;
        const lostPlaceholders = LOST_STATUSES.map((_, i) => `$${lostParamIndex + i}`).join(', ');
        notLostConditions.push(`item_status NOT IN (${lostPlaceholders})`);
        notLostParams.push(...LOST_STATUSES);
      }

      // Get main statistics
      const statsQuery = `
        SELECT
          COUNT(*) AS total_count,
          COUNT(*) FILTER (WHERE item_status = item_collection) AS on_shelf_count,
          SUM(COALESCE(item_legacy_total_charges,0)) AS total_charges,
          SUM(COALESCE(item_price,0)) AS total_price,
          SUM(COALESCE(average_annual_turnover,0)) AS total_turnover,
          MIN(item_created_date) AS earliest_date,
          MAX(item_created_date) AS latest_date
        FROM ${TABLE}
        WHERE ${notLostConditions.join(' AND ')}
      `;
      const statsResult = await pool.query(statsQuery, notLostParams);
      const stats = statsResult.rows[0];

      const totalCount = parseInt(stats.total_count);
      const totalOnShelfCount = parseInt(stats.on_shelf_count) || 0;
      const totalCharges = parseInt(stats.total_charges) || 0;
      const totalPrice = parseFloat(stats.total_price) || 0;
      const totalTurnover = parseFloat(stats.total_turnover) || 0;
      const excludedItems = hasAnyFilter ? unfilteredTotalCount - totalCount : 0;

      const colorPalette = [
        '#FF6384', '#36A2EB', '#FFCE56', '#4BC0C0', '#9966FF',
        '#FF9F40', '#C9CBCF', '#7BC043', '#F37736'
      ];

      // Build response object with simplified structure
      const response = {
        totalItems: totalCount,
        onShelfItems: totalOnShelfCount,
        charts: {}
      };

      // Add criteria if any filter is applied
      if (hasAnyFilter) {
        const appliedFilters = [];
        if (hasMinChargesFilter) appliedFilters.push({ type: 'minCharges', minCharges: minChargesValue });
        if (hasMaxChargesFilter) appliedFilters.push({ type: 'maxCharges', maxCharges: maxChargesValue });
        if (hasInactivityFilter) appliedFilters.push({ type: 'inactivity', inactiveMonths: inactiveMonthsValue });
        if (hasMaxInactivityFilter) appliedFilters.push({ type: 'maxInactivity', maxInactiveMonths: maxInactiveMonthsValue });
        if (hasCreatedYearsFilter) appliedFilters.push({ type: 'createdYears', createdYears: createdYearsValue });
        if (hasMaxCreatedYearsFilter) appliedFilters.push({ type: 'maxCreatedYears', maxCreatedYears: maxCreatedYearsValue });
        if (hasDoaFilter) appliedFilters.push({ type: 'doa', doa: doaValue });
        if (hasAuthorFilter) appliedFilters.push({ type: 'author', author: author });
        if (hasTitleFilter) appliedFilters.push({ type: 'title', title: title });

        response.criteria = {
          appliedFilters,
          libraryCode,
          collectionCode,
          status: statusParam,
          author: hasAuthorFilter ? author : null,
          title: hasTitleFilter ? title : null,
          doa: hasDoaFilter ? doaValue : null,
          params: {
            minCharges: hasMinChargesFilter ? minChargesValue : null,
            maxCharges: hasMaxChargesFilter ? maxChargesValue : null,
            inactiveMonths: hasInactivityFilter ? inactiveMonthsValue : null,
            maxInactiveMonths: hasMaxInactivityFilter ? maxInactiveMonthsValue : null,
            createdYears: hasCreatedYearsFilter ? createdYearsValue : null,
            maxCreatedYears: hasMaxCreatedYearsFilter ? maxCreatedYearsValue : null,
            doa: hasDoaFilter ? doaValue : null,
            author: hasAuthorFilter ? author : null,
            title: hasTitleFilter ? title : null
          }
        };
      }

      // Pre-aggregate goneMissing counts (items with excluded statuses) per collection and library
      // Uses activeConditions as base so user filters apply, but replaces the lost exclusion with an IN filter
      const goneMissingParamIndex = activeParams.length + 1;
      const goneMissingPlaceholders = LOST_STATUSES.map((_, i) => `$${goneMissingParamIndex + i}`).join(', ');
      const goneMissingConditions = [...activeConditions, `item_status IN (${goneMissingPlaceholders})`];
      const goneMissingParams = [...activeParams, ...LOST_STATUSES];

      const goneMissingByCollectionResult = await pool.query(`
        SELECT item_collection AS collection, COUNT(*) AS gone_missing_count
        FROM ${TABLE}
        WHERE ${goneMissingConditions.join(' AND ')}
        GROUP BY item_collection
      `, goneMissingParams);
      const goneMissingByCollection = new Map(
        goneMissingByCollectionResult.rows.map(r => [r.collection, parseInt(r.gone_missing_count) || 0])
      );

      const goneMissingByLibraryResult = await pool.query(`
        SELECT item_library_code AS library_code, COUNT(*) AS gone_missing_count
        FROM ${TABLE}
        WHERE ${goneMissingConditions.join(' AND ')}
        GROUP BY item_library_code
      `, goneMissingParams);
      const goneMissingByLibrary = new Map(
        goneMissingByLibraryResult.rows.map(r => [r.library_code, parseInt(r.gone_missing_count) || 0])
      );

      // Only build COLLECTION chart (simplified)
      const collectionQuery = `
        SELECT
          item_collection as collection,
          COUNT(*) as count,
          COUNT(*) FILTER (WHERE item_status = item_collection) AS on_shelf_count
        FROM ${TABLE}
        ${notLostConditions.length > 0 ? 'WHERE ' + notLostConditions.join(' AND ') : ''}
        GROUP BY item_collection
        ORDER BY COUNT(*) DESC
      `;
      const collectionResult = await pool.query(collectionQuery, notLostParams);

      response.charts.collection = {
        itemsByCategory: await Promise.all(
          collectionResult.rows.map(async (record, index) => {
            const filteredCount = parseInt(record.count);
            
            // Calculate percentage based on unfiltered count for this collection
            // but only considering books that match the selected library (if any)
            let unfilteredCollectionQuery = `
              SELECT COUNT(*) as unfiltered_count
              FROM ${TABLE}
              WHERE item_collection = $1
            `;
            let unfilteredCollectionParams = [record.collection];
            
            // Add library filter to denominator if library is specified
            if (libraryCode) {
              if (libraryCode.includes(',')) {
                const libraryCodes = libraryCode.split(',').map(code => code.trim());
                const libraryPlaceholders = libraryCodes.map((_, index) => `$${2 + index}`).join(', ');
                unfilteredCollectionQuery += ` AND item_library_code IN (${libraryPlaceholders})`;
                unfilteredCollectionParams.push(...libraryCodes);
              } else {
                unfilteredCollectionQuery += ` AND item_library_code ILIKE $2`;
                unfilteredCollectionParams.push(`%${libraryCode}%`);
              }
            }

            if (shouldExcludeLostStatuses) {
              const lostParamIndex = unfilteredCollectionParams.length + 1;
              const lostPlaceholders = LOST_STATUSES.map((_, i) => `$${lostParamIndex + i}`).join(', ');
              unfilteredCollectionQuery += ` AND item_status NOT IN (${lostPlaceholders})`;
              unfilteredCollectionParams.push(...LOST_STATUSES);
            }
            
            const unfilteredCollectionResult = await pool.query(unfilteredCollectionQuery, unfilteredCollectionParams);
            const unfilteredCollectionCount = parseInt(unfilteredCollectionResult.rows[0].unfiltered_count) || 0;
            
            // Calculate percentage: filtered count / unfiltered count * 100
            const percentage = unfilteredCollectionCount > 0 ? 
              parseFloat(((filteredCount / unfilteredCollectionCount) * 100).toFixed(2)) : 0;

            // Calculate average turnover for this collection
            const avgTurnoverQuery = `
              SELECT AVG(
                CASE 
                  WHEN EXTRACT(YEAR FROM AGE(NOW(), item_created_date)) > 0 
                  THEN COALESCE(item_legacy_total_charges, 0) / EXTRACT(YEAR FROM AGE(NOW(), item_created_date))
                  ELSE COALESCE(item_legacy_total_charges, 0)
                END
              ) as avg_turnover,
              SUM(COALESCE(item_price, 0)) as total_price,
              SUM(COALESCE(item_legacy_total_charges, 0)) as total_charges
              FROM ${TABLE}
              ${activeConditions.length > 0 ? 'WHERE ' + activeConditions.join(' AND ') + ' AND' : 'WHERE'} item_collection = $${activeParams.length + 1}
            `;
            const avgTurnoverResult = await pool.query(avgTurnoverQuery, [...activeParams, record.collection]);
            const result = avgTurnoverResult.rows[0];
            
            const averageTurnover = parseFloat(result.avg_turnover) || 0;
            const totalPrice = parseFloat(result.total_price) || 0;
            const totalCharges = parseInt(result.total_charges) || 0;
            const costPerCheckout = totalCharges > 0 ? parseFloat((totalPrice / totalCharges).toFixed(2)) : 0;

            return {
              category: record.collection || 'Unknown',
              count: filteredCount,
              onShelfCount: parseInt(record.on_shelf_count) || 0,
              goneMissing: goneMissingByCollection.get(record.collection) || 0,
              percentage: percentage,
              averageTurnover: parseFloat(averageTurnover.toFixed(2)),
              costPerCheckout: costPerCheckout
            };
          })
        )
      };

      // Build LIBRARY chart (simplified)
      const libraryQuery = `
        SELECT
          item_library_code as library_code,
          COUNT(*) as count,
          COUNT(*) FILTER (WHERE item_status = item_collection) AS on_shelf_count
        FROM ${TABLE}
        ${notLostConditions.length > 0 ? 'WHERE ' + notLostConditions.join(' AND ') : ''}
        GROUP BY item_library_code
        ORDER BY COUNT(*) DESC
      `;
      const libraryResult = await pool.query(libraryQuery, notLostParams);

      response.charts.library = {
        itemsByCategory: await Promise.all(
          libraryResult.rows.map(async (record, index) => {
            const filteredCount = parseInt(record.count);
            
            // Calculate percentage based on total unfiltered count for this library
            // but only considering books that match the selected collection (if any)
            let unfilteredLibraryQuery = `
              SELECT COUNT(*) as unfiltered_count
              FROM ${TABLE}
              WHERE item_library_code = $1
            `;
            let unfilteredLibraryParams = [record.library_code];
            
            // Add collection filter to denominator if collection is specified
            if (collectionCode) {
              if (collectionCode.includes(',')) {
                const collectionCodes = collectionCode.split(',').map(code => code.trim());
                const collectionPlaceholders = collectionCodes.map((_, index) => `$${2 + index}`).join(', ');
                unfilteredLibraryQuery += ` AND item_collection IN (${collectionPlaceholders})`;
                unfilteredLibraryParams.push(...collectionCodes);
              } else {
                unfilteredLibraryQuery += ` AND item_collection ILIKE $2`;
                unfilteredLibraryParams.push(`%${collectionCode}%`);
              }
            }

            if (shouldExcludeLostStatuses) {
              const lostParamIndex = unfilteredLibraryParams.length + 1;
              const lostPlaceholders = LOST_STATUSES.map((_, i) => `$${lostParamIndex + i}`).join(', ');
              unfilteredLibraryQuery += ` AND item_status NOT IN (${lostPlaceholders})`;
              unfilteredLibraryParams.push(...LOST_STATUSES);
            }
            
            const unfilteredLibraryResult = await pool.query(unfilteredLibraryQuery, unfilteredLibraryParams);
            const unfilteredLibraryCount = parseInt(unfilteredLibraryResult.rows[0].unfiltered_count) || 0;
            
            // Calculate percentage: filtered count / unfiltered count * 100
            const percentage = unfilteredLibraryCount > 0 ? 
              parseFloat(((filteredCount / unfilteredLibraryCount) * 100).toFixed(2)) : 0;

            // Calculate average turnover for this library  
            const avgTurnoverQuery = `
              SELECT AVG(
                CASE 
                  WHEN EXTRACT(YEAR FROM AGE(NOW(), item_created_date)) > 0 
                  THEN COALESCE(item_legacy_total_charges, 0) / EXTRACT(YEAR FROM AGE(NOW(), item_created_date))
                  ELSE COALESCE(item_legacy_total_charges, 0)
                END
              ) as avg_turnover,
              SUM(COALESCE(item_price, 0)) as total_price,
              SUM(COALESCE(item_legacy_total_charges, 0)) as total_charges
              FROM ${TABLE}
              ${activeConditions.length > 0 ? 'WHERE ' + activeConditions.join(' AND ') + ' AND' : 'WHERE'} item_library_code = $${activeParams.length + 1}
            `;
            const avgTurnoverResult = await pool.query(avgTurnoverQuery, [...activeParams, record.library_code]);
            const result = avgTurnoverResult.rows[0];
            
            const averageTurnover = parseFloat(result.avg_turnover) || 0;
            const totalPrice = parseFloat(result.total_price) || 0;
            const totalCharges = parseInt(result.total_charges) || 0;
            const costPerCheckout = totalCharges > 0 ? parseFloat((totalPrice / totalCharges).toFixed(2)) : 0;

            return {
              category: record.library_code || 'Unknown',
              count: filteredCount,
              onShelfCount: parseInt(record.on_shelf_count) || 0,
              goneMissing: goneMissingByLibrary.get(record.library_code) || 0,
              percentage: percentage,
              averageTurnover: parseFloat(averageTurnover.toFixed(2)),
              costPerCheckout: costPerCheckout
            };
          })
        )
      };

      res.status(200).json(response);

    } catch (err) {
      console.error('PostgreSQL error:', err);
      res.status(500).json({
        error: 'An error occurred while generating targets data.',
        details: err.message,
        code: err.code || 'UNKNOWN',
      });
    }
  });

  return router;
};
