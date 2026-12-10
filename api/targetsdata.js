import { Pool } from 'pg';

const pool = new Pool({
  connectionString: process.env.DATABASE_URL, // Set this in your Vercel environment variables
  ssl: { rejectUnauthorized: true },
  max: 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000,
});

const TABLE = 'bookdatadev'; // Replace with TABLES.SEARCHTABLE if you use config abstraction

export default async function handler(req, res) {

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
            '/chartdata?status=missing',
            '/chartdata?status=lost,claimed',
            '/chartdata?status=on-loan,available'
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

    // Get main statistics
    const statsQuery = `
      SELECT
        COUNT(*) AS total_count,
        SUM(COALESCE(item_legacy_total_charges,0)) AS total_charges,
        SUM(COALESCE(item_price,0)) AS total_price,
        SUM(COALESCE(average_annual_turnover,0)) AS total_turnover,
        MIN(item_created_date) AS earliest_date,
        MAX(item_created_date) AS latest_date,
        SUM(CASE WHEN item_status = 'ON-LOAN' THEN 1 ELSE 0 END) AS on_loan_count,
        SUM(CASE WHEN item_status = 'MISSING' THEN 1 ELSE 0 END) AS missing_count,
        SUM(CASE WHEN item_status = 'LOST-ASSUM' THEN 1 ELSE 0 END) AS lost_assumed_count
      FROM ${TABLE}
      WHERE ${activeConditions.join(' AND ')}
    `;
    const statsResult = await pool.query(statsQuery, activeParams);
    const stats = statsResult.rows[0];

    const totalCount = parseInt(stats.total_count);
    const totalCharges = parseInt(stats.total_charges) || 0;
    const totalPrice = parseFloat(stats.total_price) || 0;
    const totalTurnover = parseFloat(stats.total_turnover) || 0;
    const onLoanCount = parseInt(stats.on_loan_count);
    const missingCount = parseInt(stats.missing_count);
    const lostAssumedCount = parseInt(stats.lost_assumed_count);
    const excludedItems = hasAnyFilter ? unfilteredTotalCount - totalCount : 0;

    const colorPalette = [
      '#FF6384', '#36A2EB', '#FFCE56', '#4BC0C0', '#9966FF',
      '#FF9F40', '#C9CBCF', '#7BC043', '#F37736'
    ];

    // Build response object with simplified structure
    const response = {
      totalItems: totalCount,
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

    // Only build COLLECTION chart (simplified)
    const collectionQuery = `
      SELECT 
        item_collection as collection,
        COUNT(*) as count
      FROM ${TABLE}
      ${activeConditions.length > 0 ? 'WHERE ' + activeConditions.join(' AND ') : ''}
      GROUP BY item_collection
      ORDER BY COUNT(*) DESC
    `;
    const collectionResult = await pool.query(collectionQuery, activeParams);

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
        COUNT(*) as count
      FROM ${TABLE}
      ${activeConditions.length > 0 ? 'WHERE ' + activeConditions.join(' AND ') : ''}
      GROUP BY item_library_code
      ORDER BY COUNT(*) DESC
    `;
    const libraryResult = await pool.query(libraryQuery, activeParams);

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
      error: 'An error occurred while generating chart data.',
      details: err.message,
      code: err.code || 'UNKNOWN',
    });
  }
}