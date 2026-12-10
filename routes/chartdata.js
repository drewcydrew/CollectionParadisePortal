const express = require('express');
const router = express.Router();

module.exports = function(pool, TABLES, cache) {
  const TABLE = TABLES.SEARCHTABLE;
  const BARCODE_TABLE = 'barcodesearch';

  // GET /api/chartdata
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
      // Color palette for charts
      const colorPalette = [
        '#4CAF50', '#2196F3', '#FF9800', '#F44336', '#9C27B0',
        '#009688', '#E91E63', '#3F51B5', '#FFC107', '#795548',
        '#00BCD4', '#CDDC39', '#FF5722', '#673AB7', '#8BC34A'
      ];

      // Helper function to process categories for age, inactivity, and charges charts
      async function processCategories(categories, queryField, valueMappingFn) {
        const indices = categories.map((_, i) => i);
        const counts = new Array(categories.length).fill(0);
        const onLoanCounts = new Array(categories.length).fill(0);
        const missingCounts = new Array(categories.length).fill(0);
        const lostAssumedCounts = new Array(categories.length).fill(0);
        const totalCharges = new Array(categories.length).fill(0);
        const totalPrice = new Array(categories.length).fill(0);
        const totalTurnover = new Array(categories.length).fill(0);
        const onLoanCharges = new Array(categories.length).fill(0);
        const missingCharges = new Array(categories.length).fill(0);
        const lostAssumedCharges = new Array(categories.length).fill(0);
        const availableCharges = new Array(categories.length).fill(0);
        const onLoanPrice = new Array(categories.length).fill(0);
        const missingPrice = new Array(categories.length).fill(0);
        const lostAssumedPrice = new Array(categories.length).fill(0);
        const availablePrice = new Array(categories.length).fill(0);
        const onLoanTurnover = new Array(categories.length).fill(0);
        const missingTurnover = new Array(categories.length).fill(0);
        const lostAssumedTurnover = new Array(categories.length).fill(0);
        const availableTurnover = new Array(categories.length).fill(0);
        const earliestDates = new Array(categories.length).fill(null);
        const latestDates = new Array(categories.length).fill(null);
        const onLoanEarliestDates = new Array(categories.length).fill(null);
        const onLoanLatestDates = new Array(categories.length).fill(null);
        const missingEarliestDates = new Array(categories.length).fill(null);
        const missingLatestDates = new Array(categories.length).fill(null);
        const lostAssumedEarliestDates = new Array(categories.length).fill(null);
        const lostAssumedLatestDates = new Array(categories.length).fill(null);
        const availableEarliestDates = new Array(categories.length).fill(null);
        const availableLatestDates = new Array(categories.length).fill(null);

        const query = `
          SELECT 
            ${needsSubjectJoin ? 'bd.' : ''}item_barcode,
            ${queryField} AS field_value,
            ${needsSubjectJoin ? 'bd.' : ''}item_status,
            COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges, 0) AS charges,
            COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price, 0) AS price,
            COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover, 0) AS turnover,
            ${needsSubjectJoin ? 'bd.' : ''}item_created_date AS created_date
          ${fromClause}
          WHERE ${activeConditions.join(' AND ')}
        `;
        const result = await pool.query(query, activeParams);

        for (const row of result.rows) {
          let fieldValue = parseFloat(row.field_value);
          if (valueMappingFn) {
            fieldValue = valueMappingFn(fieldValue);
          }

          const categoryIndex = categories.findIndex(cat => fieldValue >= cat.min && fieldValue <= cat.max);
          if (categoryIndex === -1) continue;

          counts[categoryIndex]++;
          totalCharges[categoryIndex] += parseFloat(row.charges);
          totalPrice[categoryIndex] += parseFloat(row.price);
          totalTurnover[categoryIndex] += parseFloat(row.turnover);

          const createdDate = row.created_date;
          if (!earliestDates[categoryIndex] || createdDate < earliestDates[categoryIndex]) {
            earliestDates[categoryIndex] = createdDate;
          }
          if (!latestDates[categoryIndex] || createdDate > latestDates[categoryIndex]) {
            latestDates[categoryIndex] = createdDate;
          }

          const status = row.item_status;
          if (status === 'ON-LOAN') {
            onLoanCounts[categoryIndex]++;
            onLoanCharges[categoryIndex] += parseFloat(row.charges);
            onLoanPrice[categoryIndex] += parseFloat(row.price);
            onLoanTurnover[categoryIndex] += parseFloat(row.turnover);
            if (!onLoanEarliestDates[categoryIndex] || createdDate < onLoanEarliestDates[categoryIndex]) {
              onLoanEarliestDates[categoryIndex] = createdDate;
            }
            if (!onLoanLatestDates[categoryIndex] || createdDate > onLoanLatestDates[categoryIndex]) {
              onLoanLatestDates[categoryIndex] = createdDate;
            }
          } else if (status === 'MISSING') {
            missingCounts[categoryIndex]++;
            missingCharges[categoryIndex] += parseFloat(row.charges);
            missingPrice[categoryIndex] += parseFloat(row.price);
            missingTurnover[categoryIndex] += parseFloat(row.turnover);
            if (!missingEarliestDates[categoryIndex] || createdDate < missingEarliestDates[categoryIndex]) {
              missingEarliestDates[categoryIndex] = createdDate;
            }
            if (!missingLatestDates[categoryIndex] || createdDate > missingLatestDates[categoryIndex]) {
              missingLatestDates[categoryIndex] = createdDate;
            }
          } else if (['LOST-ASSUM', 'LOST-CLAIM'].includes(status)) {
            lostAssumedCounts[categoryIndex]++;
            lostAssumedCharges[categoryIndex] += parseFloat(row.charges);
            lostAssumedPrice[categoryIndex] += parseFloat(row.price);
            lostAssumedTurnover[categoryIndex] += parseFloat(row.turnover);
            if (!lostAssumedEarliestDates[categoryIndex] || createdDate < lostAssumedEarliestDates[categoryIndex]) {
              lostAssumedEarliestDates[categoryIndex] = createdDate;
            }
            if (!lostAssumedLatestDates[categoryIndex] || createdDate > lostAssumedLatestDates[categoryIndex]) {
              lostAssumedLatestDates[categoryIndex] = createdDate;
            }
          } else if (!['HOLDS', 'INTRANSIT', 'INSTRANSIT', 'AVAIL_SOON'].includes(status)) {
            availableCharges[categoryIndex] += parseFloat(row.charges);
            availablePrice[categoryIndex] += parseFloat(row.price);
            availableTurnover[categoryIndex] += parseFloat(row.turnover);
            if (!availableEarliestDates[categoryIndex] || createdDate < availableEarliestDates[categoryIndex]) {
              availableEarliestDates[categoryIndex] = createdDate;
            }
            if (!availableLatestDates[categoryIndex] || createdDate > availableLatestDates[categoryIndex]) {
              availableLatestDates[categoryIndex] = createdDate;
            }
          }
        }

        return {
          indices,
          categories,
          counts,
          onLoanCounts,
          missingCounts,
          lostAssumedCounts,
          totalCharges,
          totalPrice,
          totalTurnover,
          onLoanCharges,
          missingCharges,
          lostAssumedCharges,
          availableCharges,
          onLoanPrice,
          missingPrice,
          lostAssumedPrice,
          availablePrice,
          onLoanTurnover,
          missingTurnover,
          lostAssumedTurnover,
          availableTurnover,
          earliestDates,
          latestDates,
          onLoanEarliestDates,
          onLoanLatestDates,
          missingEarliestDates,
          missingLatestDates,
          lostAssumedEarliestDates,
          lostAssumedLatestDates,
          availableEarliestDates,
          availableLatestDates
        };
      }

      const { libraryCode, collectionCode, bisac: bisacParam, geography: geographyParam, status: statusParam, minCharges, maxCharges, inactiveMonths, maxInactiveMonths, createdYears, maxCreatedYears, doa, author, title, subject } = req.query;
      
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
      const hasSubjectFilter = subject && subject.trim().length > 0;
      const hasBisacFilter = bisacParam && bisacParam.trim().length > 0;
      const hasGeographyFilter = geographyParam && geographyParam.trim().length > 0;
      const hasAnyFilter = hasMinChargesFilter || hasMaxChargesFilter || hasInactivityFilter || hasMaxInactivityFilter || hasCreatedYearsFilter || hasMaxCreatedYearsFilter || hasDoaFilter || hasAuthorFilter || hasTitleFilter || hasSubjectFilter || hasBisacFilter || hasGeographyFilter;

      // Build query conditions based on library and collection codes
      let baseConditions = [];
      let baseParams = [];
      let baseParamIndex = 1;

      // Determine if we need to join with barcodesearch table
      const needsSubjectJoin = hasSubjectFilter;

      // Handle author filtering
      if (hasAuthorFilter) {
        const authorWords = author.trim().split(/\s+/);
        let authorConditions = [];
        
        authorWords.forEach((word) => {
          authorConditions.push(`${needsSubjectJoin ? 'bd.' : ''}catalog_author ILIKE $${baseParamIndex}`);
          baseParams.push(`%${word}%`);
          baseParamIndex++;
        });
        
        baseConditions.push(`(${authorConditions.join(' AND ')})`);
      }

      // Handle title filtering
      if (hasTitleFilter) {
        baseConditions.push(`${needsSubjectJoin ? 'bd.' : ''}catalog_title ILIKE $${baseParamIndex}`);
        baseParams.push(`%${title}%`);
        baseParamIndex++;
      }

      // Handle subject filtering
      if (hasSubjectFilter) {
        baseConditions.push(`bs.subject ILIKE $${baseParamIndex}`);
        baseParams.push(`%${subject}%`);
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
        
        const databaseStatuses = statuses.map(s => statusMap[s]);
        
        if (databaseStatuses.length === 1) {
          baseConditions.push(`${needsSubjectJoin ? 'bd.' : ''}item_status = $${baseParamIndex}`);
          baseParams.push(databaseStatuses[0]);
          baseParamIndex++;
        } else {
          const statusPlaceholders = databaseStatuses.map((_, i) => `$${baseParamIndex + i}`);
          baseConditions.push(`${needsSubjectJoin ? 'bd.' : ''}item_status IN (${statusPlaceholders.join(', ')})`);
          baseParams.push(...databaseStatuses);
          baseParamIndex += databaseStatuses.length;
        }
      }

      if (libraryCode) {
        if (libraryCode.includes(',')) {
          const libraryCodes = libraryCode.split(',').map(code => code.trim());
          const libraryPlaceholders = libraryCodes.map((_, index) => `$${baseParamIndex + index}`).join(', ');
          baseConditions.push(`${needsSubjectJoin ? 'bd.' : ''}item_library_code IN (${libraryPlaceholders})`);
          baseParams.push(...libraryCodes);
          baseParamIndex += libraryCodes.length;
        } else {
          baseConditions.push(`${needsSubjectJoin ? 'bd.' : ''}item_library_code ILIKE $${baseParamIndex}`);
          baseParams.push(`%${libraryCode}%`);
          baseParamIndex++;
        }
      }

      if (collectionCode) {
        if (collectionCode.includes(',')) {
          const collectionCodes = collectionCode.split(',').map(code => code.trim());
          const collectionPlaceholders = collectionCodes.map((_, index) => `$${baseParamIndex + index}`).join(', ');
          baseConditions.push(`${needsSubjectJoin ? 'bd.' : ''}item_collection IN (${collectionPlaceholders})`);
          baseParams.push(...collectionCodes);
          baseParamIndex += collectionCodes.length;
        } else {
          baseConditions.push(`${needsSubjectJoin ? 'bd.' : ''}item_collection ILIKE $${baseParamIndex}`);
          baseParams.push(`%${collectionCode}%`);
          baseParamIndex++;
        }
      }

      if (hasBisacFilter) {
        if (bisacParam.includes(',')) {
          const bisacCodes = bisacParam.split(',').map(code => code.trim());
          const bisacPlaceholders = bisacCodes.map((_, index) => `$${baseParamIndex + index}`).join(', ');
          baseConditions.push(`${needsSubjectJoin ? 'bd.' : ''}bisac IN (${bisacPlaceholders})`);
          baseParams.push(...bisacCodes);
          baseParamIndex += bisacCodes.length;
        } else {
          baseConditions.push(`${needsSubjectJoin ? 'bd.' : ''}bisac ILIKE $${baseParamIndex}`);
          baseParams.push(`%${bisacParam}%`);
          baseParamIndex++;
        }
      }

      if (hasGeographyFilter) {
        if (geographyParam.includes(',')) {
          const geographyCodes = geographyParam.split(',').map(code => code.trim());
          const geographyPlaceholders = geographyCodes.map((_, index) => `$${baseParamIndex + index}`).join(', ');
          baseConditions.push(`${needsSubjectJoin ? 'bd.' : ''}geography IN (${geographyPlaceholders})`);
          baseParams.push(...geographyCodes);
          baseParamIndex += geographyCodes.length;
        } else {
          baseConditions.push(`${needsSubjectJoin ? 'bd.' : ''}geography ILIKE $${baseParamIndex}`);
          baseParams.push(`%${geographyParam}%`);
          baseParamIndex++;
        }
      }

      // Always exclude invalid dates
      if (needsSubjectJoin) {
        baseConditions.push("bd.item_created_date >= '1970-01-01'");
        baseConditions.push("bd.item_last_activity_date >= '1970-01-01'");
      } else {
        baseConditions.push("item_created_date >= '1970-01-01'");
        baseConditions.push("item_last_activity_date >= '1970-01-01'");
      }

      // Add DOA filter if provided
      if (hasDoaFilter) {
        if (needsSubjectJoin) {
          baseConditions.push("bd.item_legacy_total_charges < 2");
        } else {
          baseConditions.push("item_legacy_total_charges < 2");
        }
      }

      // Exclude entries with overly long subject fields when subject filtering is used
      if (hasSubjectFilter) {
        baseConditions.push(`(bs.subject IS NULL OR LENGTH(bs.subject) <= 50)`);
      }

      // Create FROM clause based on whether we need subject join
      let fromClause;
      if (needsSubjectJoin) {
        fromClause = `FROM ${TABLE} bd LEFT JOIN ${BARCODE_TABLE} bs ON bd.item_barcode = bs.item_barcode`;
      } else {
        fromClause = `FROM ${TABLE}`;
      }

      // Status grouping expressions for SQL queries
      const p = needsSubjectJoin ? 'bd.' : '';
      const ON_LOAN_COND = `${p}item_status = 'ON-LOAN'`;
      const MISSING_COND = `${p}item_status = 'MISSING'`;
      const LOST_COND = `${p}item_status IN ('LOST-ASSUM', 'LOST-CLAIM')`;
      const AVAILABLE_COND = `COALESCE(${p}item_status, '') NOT IN ('ON-LOAN', 'HOLDS', 'INTRANSIT', 'INSTRANSIT', 'AVAIL_SOON', 'MISSING', 'LOST-ASSUM', 'LOST-CLAIM')`;

      // Get unfiltered total count
      const unfilteredTotalQuery = `
        SELECT COUNT(${needsSubjectJoin ? 'DISTINCT bd.item_barcode' : '*'}) AS unfiltered_total_count
        ${fromClause}
        ${baseConditions.length > 0 ? 'WHERE ' + baseConditions.join(' AND ') : ''}
      `;
      const unfilteredTotalResult = await pool.query(unfilteredTotalQuery, baseParams);
      const unfilteredTotalCount = parseInt(unfilteredTotalResult.rows[0].unfiltered_total_count);

      // Build filtered conditions
      let filteredConditions = [...baseConditions];
      let filteredParams = [...baseParams];
      let filteredParamIndex = baseParamIndex;

      if (hasAnyFilter) {
        if (hasMinChargesFilter) {
          filteredConditions.push(`${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges >= $${filteredParamIndex}`);
          filteredParams.push(minChargesValue);
          filteredParamIndex++;
        }
        
        if (hasMaxChargesFilter) {
          filteredConditions.push(`${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges <= $${filteredParamIndex}`);
          filteredParams.push(maxChargesValue);
          filteredParamIndex++;
        }
        
        if (hasInactivityFilter) {
          const deadDate = new Date(Date.now() - inactiveMonthsValue * 30 * 24 * 60 * 60 * 1000);
          filteredConditions.push(`${needsSubjectJoin ? 'bd.' : ''}item_last_activity_date <= $${filteredParamIndex}`);
          filteredParams.push(deadDate);
          filteredParamIndex++;
        }
        
        if (hasMaxInactivityFilter) {
          const maxDeadDate = new Date(Date.now() - maxInactiveMonthsValue * 30 * 24 * 60 * 60 * 1000);
          filteredConditions.push(`${needsSubjectJoin ? 'bd.' : ''}item_last_activity_date >= $${filteredParamIndex}`);
          filteredParams.push(maxDeadDate);
          filteredParamIndex++;
        }
        
        if (hasCreatedYearsFilter) {
          const oldDate = new Date(Date.now() - createdYearsValue * 365 * 24 * 60 * 60 * 1000);
          filteredConditions.push(`${needsSubjectJoin ? 'bd.' : ''}item_created_date <= $${filteredParamIndex}`);
          filteredParams.push(oldDate);
          filteredParamIndex++;
        }
        
        if (hasMaxCreatedYearsFilter) {
          const maxOldDate = new Date(Date.now() - maxCreatedYearsValue * 365 * 24 * 60 * 60 * 1000);
          filteredConditions.push(`${needsSubjectJoin ? 'bd.' : ''}item_created_date >= $${filteredParamIndex}`);
          filteredParams.push(maxOldDate);
          filteredParamIndex++;
        }
      }

      const activeConditions = hasAnyFilter ? filteredConditions : baseConditions;
      const activeParams = hasAnyFilter ? filteredParams : baseParams;

      // Get main statistics
      const statsQuery = `
        SELECT
          COUNT(${needsSubjectJoin ? 'DISTINCT bd.item_barcode' : '*'}) AS total_count,
          SUM(COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,0)) AS total_charges,
          SUM(COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price,0)) AS total_price,
          SUM(COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,0)) AS total_turnover,
          MIN(${needsSubjectJoin ? 'bd.' : ''}item_created_date) AS earliest_date,
          MAX(${needsSubjectJoin ? 'bd.' : ''}item_created_date) AS latest_date,
          SUM(CASE WHEN ${ON_LOAN_COND} THEN 1 ELSE 0 END) AS on_loan_count,
          SUM(CASE WHEN ${MISSING_COND} THEN 1 ELSE 0 END) AS missing_count,
          SUM(CASE WHEN ${LOST_COND} THEN 1 ELSE 0 END) AS lost_assumed_count
        ${fromClause}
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

      const response = {
        totalItems: totalCount,
        onLoanItems: onLoanCount,
        missingItems: missingCount,
        lostAssumedItems: lostAssumedCount,
        availableItems: totalCount - onLoanCount - missingCount - lostAssumedCount,
        totalCharges,
        totalPrice,
        totalTurnover,
        costPerCheckout: totalCharges > 0 ? parseFloat((totalPrice / totalCharges).toFixed(2)) : 0,
        earliestDate: stats.earliest_date,
        latestDate: stats.latest_date,
        excludedItems: excludedItems,
        includedItems: totalCount,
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
        if (hasSubjectFilter) appliedFilters.push({ type: 'subject', subject: subject });

        response.criteria = {
          appliedFilters,
          libraryCode,
          collectionCode,
          status: statusParam,
          author: hasAuthorFilter ? author : null,
          title: hasTitleFilter ? title : null,
          subject: hasSubjectFilter ? subject : null,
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
            title: hasTitleFilter ? title : null,
            subject: hasSubjectFilter ? subject : null
          }
        };
      }

      // Build charts in the order: Collection, Library, Status, Age, Inactivity, Charges

      // 1. COLLECTION chart
      const collectionQuery = `
        SELECT 
          ${needsSubjectJoin ? 'bd.' : ''}item_collection as collection,
          COUNT(${needsSubjectJoin ? 'DISTINCT bd.item_barcode' : '*'}) as count,
          SUM(CASE WHEN ${ON_LOAN_COND} THEN 1 ELSE 0 END) as on_loan_count,
          SUM(CASE WHEN ${MISSING_COND} THEN 1 ELSE 0 END) as missing_count,
          SUM(CASE WHEN ${LOST_COND} THEN 1 ELSE 0 END) as lost_assumed_count,
          SUM(COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,0)) AS total_charges,
          SUM(COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price,0)) AS total_price,
          SUM(COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,0)) AS total_turnover,
          SUM(CASE WHEN ${ON_LOAN_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price,0) ELSE 0 END) as on_loan_price,
          SUM(CASE WHEN ${MISSING_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price,0) ELSE 0 END) as missing_price,
          SUM(CASE WHEN ${LOST_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price,0) ELSE 0 END) as lost_assumed_price,
          SUM(CASE WHEN ${AVAILABLE_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price,0) ELSE 0 END) as available_price,
          SUM(CASE WHEN ${ON_LOAN_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,0) ELSE 0 END) as on_loan_charges,
          SUM(CASE WHEN ${MISSING_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,0) ELSE 0 END) as missing_charges,
          SUM(CASE WHEN ${LOST_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,0) ELSE 0 END) as lost_assumed_charges,
          SUM(CASE WHEN ${AVAILABLE_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,0) ELSE 0 END) as available_charges,
          SUM(CASE WHEN ${ON_LOAN_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,0) ELSE 0 END) as on_loan_turnover,
          SUM(CASE WHEN ${MISSING_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,0) ELSE 0 END) as missing_turnover,
          SUM(CASE WHEN ${LOST_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,0) ELSE 0 END) as lost_assumed_turnover,
          SUM(CASE WHEN ${AVAILABLE_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,0) ELSE 0 END) as available_turnover,
          MIN(CASE WHEN ${ON_LOAN_COND} THEN ${p}item_created_date ELSE NULL END) as on_loan_earliest_date,
          MAX(CASE WHEN ${ON_LOAN_COND} THEN ${p}item_created_date ELSE NULL END) as on_loan_latest_date,
          MIN(CASE WHEN ${MISSING_COND} THEN ${p}item_created_date ELSE NULL END) as missing_earliest_date,
          MAX(CASE WHEN ${MISSING_COND} THEN ${p}item_created_date ELSE NULL END) as missing_latest_date,
          MIN(CASE WHEN ${LOST_COND} THEN ${p}item_created_date ELSE NULL END) as lost_assumed_earliest_date,
          MAX(CASE WHEN ${LOST_COND} THEN ${p}item_created_date ELSE NULL END) as lost_assumed_latest_date,
          MIN(CASE WHEN ${AVAILABLE_COND} THEN ${p}item_created_date ELSE NULL END) as available_earliest_date,
          MAX(CASE WHEN ${AVAILABLE_COND} THEN ${p}item_created_date ELSE NULL END) as available_latest_date,
          MIN(${needsSubjectJoin ? 'bd.' : ''}item_created_date) AS earliest_date,
          MAX(${needsSubjectJoin ? 'bd.' : ''}item_created_date) AS latest_date
        ${fromClause}
        ${activeConditions.length > 0 ? 'WHERE ' + activeConditions.join(' AND ') : ''}
        GROUP BY ${needsSubjectJoin ? 'bd.' : ''}item_collection
        ORDER BY COUNT(${needsSubjectJoin ? 'DISTINCT bd.item_barcode' : '*'}) DESC
      `;
      const collectionResult = await pool.query(collectionQuery, activeParams);

      response.charts.collection = {
        itemsByCategory: await Promise.all(
          collectionResult.rows.map(async (record, index) => {
            const onLoan = parseInt(record.on_loan_count);
            const missing = parseInt(record.missing_count);
            const lostAssumed = parseInt(record.lost_assumed_count);
            const total = parseInt(record.count);
            
            const categoryData = {
              category: record.collection || 'Unknown',
              count: total,
              onLoan: {
                count: onLoan,
                totalPrice: parseFloat(record.on_loan_price) || 0,
                totalCharges: parseInt(record.on_loan_charges) || 0,
                totalTurnover: parseFloat(record.on_loan_turnover) || 0,
                earliestDate: record.on_loan_earliest_date,
                latestDate: record.on_loan_latest_date
              },
              missing: {
                count: missing,
                totalPrice: parseFloat(record.missing_price) || 0,
                totalCharges: parseInt(record.missing_charges) || 0,
                totalTurnover: parseFloat(record.missing_turnover) || 0,
                earliestDate: record.missing_earliest_date,
                latestDate: record.missing_latest_date
              },
              lostAssumed: {
                count: lostAssumed,
                totalPrice: parseFloat(record.lost_assumed_price) || 0,
                totalCharges: parseInt(record.lost_assumed_charges) || 0,
                totalTurnover: parseFloat(record.lost_assumed_turnover) || 0,
                earliestDate: record.lost_assumed_earliest_date,
                latestDate: record.lost_assumed_latest_date
              },
              available: {
                count: total - onLoan - missing - lostAssumed,
                totalPrice: parseFloat(record.available_price) || 0,
                totalCharges: parseInt(record.available_charges) || 0,
                totalTurnover: parseFloat(record.available_turnover) || 0,
                earliestDate: record.available_earliest_date,
                latestDate: record.available_latest_date
              },
              totalCharges: parseInt(record.total_charges) || 0,
              totalPrice: parseFloat(record.total_price) || 0,
              totalTurnover: parseFloat(record.total_turnover) || 0,
              earliestDate: record.earliest_date,
              latestDate: record.latest_date,
              color: colorPalette[index % colorPalette.length],
              excluded: 0
            };

            // Calculate excluded count if any filter is applied
            if (hasAnyFilter) {
              let unfilteredCatCondition, unfilteredCatParams, unfilteredCatQuery;
              
              if (needsSubjectJoin) {
                unfilteredCatCondition = [
                  ...baseConditions,
                  record.collection ? `bd.item_collection = $${baseParams.length + 1}` : `bd.item_collection IS NULL`
                ];
                unfilteredCatParams = record.collection ? [...baseParams, record.collection] : baseParams;
                unfilteredCatQuery = `
                  SELECT COUNT(DISTINCT bd.item_barcode) AS unfiltered_count 
                  ${fromClause}
                  WHERE ${unfilteredCatCondition.join(' AND ')}
                `;
              } else {
                unfilteredCatCondition = [
                  ...baseConditions,
                  record.collection ? `item_collection = $${baseParams.length + 1}` : `item_collection IS NULL`
                ];
                unfilteredCatParams = record.collection ? [...baseParams, record.collection] : baseParams;
                unfilteredCatQuery = `
                  SELECT COUNT(*) AS unfiltered_count FROM ${TABLE}
                  WHERE ${unfilteredCatCondition.join(' AND ')}
                `;
              }
              
              const unfilteredResult = await pool.query(unfilteredCatQuery, unfilteredCatParams);
              const unfilteredCount = parseInt(unfilteredResult.rows[0].unfiltered_count) || 0;
              categoryData.excluded = unfilteredCount - total;
            }

            return categoryData;
          })
        )
      };

      // 2. LIBRARY chart
      const libraryQuery = `
        SELECT 
          ${needsSubjectJoin ? 'bd.' : ''}item_library_code as library_code,
          COUNT(${needsSubjectJoin ? 'DISTINCT bd.item_barcode' : '*'}) as count,
          SUM(CASE WHEN ${ON_LOAN_COND} THEN 1 ELSE 0 END) as on_loan_count,
          SUM(CASE WHEN ${MISSING_COND} THEN 1 ELSE 0 END) as missing_count,
          SUM(CASE WHEN ${LOST_COND} THEN 1 ELSE 0 END) as lost_assumed_count,
          SUM(COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,0)) AS total_charges,
          SUM(COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price,0)) AS total_price,
          SUM(COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,0)) AS total_turnover,
          SUM(CASE WHEN ${ON_LOAN_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price,0) ELSE 0 END) as on_loan_price,
          SUM(CASE WHEN ${MISSING_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price,0) ELSE 0 END) as missing_price,
          SUM(CASE WHEN ${LOST_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price,0) ELSE 0 END) as lost_assumed_price,
          SUM(CASE WHEN ${AVAILABLE_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price,0) ELSE 0 END) as available_price,
          SUM(CASE WHEN ${ON_LOAN_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,0) ELSE 0 END) as on_loan_charges,
          SUM(CASE WHEN ${MISSING_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,0) ELSE 0 END) as missing_charges,
          SUM(CASE WHEN ${LOST_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,0) ELSE 0 END) as lost_assumed_charges,
          SUM(CASE WHEN ${AVAILABLE_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,0) ELSE 0 END) as available_charges,
          SUM(CASE WHEN ${ON_LOAN_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,0) ELSE 0 END) as on_loan_turnover,
          SUM(CASE WHEN ${MISSING_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,0) ELSE 0 END) as missing_turnover,
          SUM(CASE WHEN ${LOST_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,0) ELSE 0 END) as lost_assumed_turnover,
          SUM(CASE WHEN ${AVAILABLE_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,0) ELSE 0 END) as available_turnover,
          MIN(CASE WHEN ${ON_LOAN_COND} THEN ${p}item_created_date ELSE NULL END) as on_loan_earliest_date,
          MAX(CASE WHEN ${ON_LOAN_COND} THEN ${p}item_created_date ELSE NULL END) as on_loan_latest_date,
          MIN(CASE WHEN ${MISSING_COND} THEN ${p}item_created_date ELSE NULL END) as missing_earliest_date,
          MAX(CASE WHEN ${MISSING_COND} THEN ${p}item_created_date ELSE NULL END) as missing_latest_date,
          MIN(CASE WHEN ${LOST_COND} THEN ${p}item_created_date ELSE NULL END) as lost_assumed_earliest_date,
          MAX(CASE WHEN ${LOST_COND} THEN ${p}item_created_date ELSE NULL END) as lost_assumed_latest_date,
          MIN(CASE WHEN ${AVAILABLE_COND} THEN ${p}item_created_date ELSE NULL END) as available_earliest_date,
          MAX(CASE WHEN ${AVAILABLE_COND} THEN ${p}item_created_date ELSE NULL END) as available_latest_date,
          MIN(${needsSubjectJoin ? 'bd.' : ''}item_created_date) AS earliest_date,
          MAX(${needsSubjectJoin ? 'bd.' : ''}item_created_date) AS latest_date
        ${fromClause}
        ${activeConditions.length > 0 ? 'WHERE ' + activeConditions.join(' AND ') : ''}
        GROUP BY ${needsSubjectJoin ? 'bd.' : ''}item_library_code
        ORDER BY COUNT(${needsSubjectJoin ? 'DISTINCT bd.item_barcode' : '*'}) DESC
      `;
      const libraryResult = await pool.query(libraryQuery, activeParams);

      response.charts.library = {
        itemsByCategory: await Promise.all(
          libraryResult.rows.map(async (record, index) => {
            const onLoan = parseInt(record.on_loan_count);
            const missing = parseInt(record.missing_count);
            const lostAssumed = parseInt(record.lost_assumed_count);
            const total = parseInt(record.count);
            
            const categoryData = {
              category: record.library_code || 'Unknown',
              count: total,
              onLoan: {
                count: onLoan,
                totalPrice: parseFloat(record.on_loan_price) || 0,
                totalCharges: parseInt(record.on_loan_charges) || 0,
                totalTurnover: parseFloat(record.on_loan_turnover) || 0,
                earliestDate: record.on_loan_earliest_date,
                latestDate: record.on_loan_latest_date
              },
              missing: {
                count: missing,
                totalPrice: parseFloat(record.missing_price) || 0,
                totalCharges: parseInt(record.missing_charges) || 0,
                totalTurnover: parseFloat(record.missing_turnover) || 0,
                earliestDate: record.missing_earliest_date,
                latestDate: record.missing_latest_date
              },
              lostAssumed: {
                count: lostAssumed,
                totalPrice: parseFloat(record.lost_assumed_price) || 0,
                totalCharges: parseInt(record.lost_assumed_charges) || 0,
                totalTurnover: parseFloat(record.lost_assumed_turnover) || 0,
                earliestDate: record.lost_assumed_earliest_date,
                latestDate: record.lost_assumed_latest_date
              },
              available: {
                count: total - onLoan - missing - lostAssumed,
                totalPrice: parseFloat(record.available_price) || 0,
                totalCharges: parseInt(record.available_charges) || 0,
                totalTurnover: parseFloat(record.available_turnover) || 0,
                earliestDate: record.available_earliest_date,
                latestDate: record.available_latest_date
              },
              totalCharges: parseInt(record.total_charges) || 0,
              totalPrice: parseFloat(record.total_price) || 0,
              totalTurnover: parseFloat(record.total_turnover) || 0,
              earliestDate: record.earliest_date,
              latestDate: record.latest_date,
              color: colorPalette[index % colorPalette.length],
              excluded: 0
            };

            // Calculate excluded count if any filter is applied (library chart)
            if (hasAnyFilter) {
              let unfilteredCatCondition, unfilteredCatParams, unfilteredCatQuery;
              
              if (needsSubjectJoin) {
                unfilteredCatCondition = [
                  ...baseConditions,
                  record.library_code ? `bd.item_library_code = $${baseParams.length + 1}` : `bd.item_library_code IS NULL`
                ];
                unfilteredCatParams = record.library_code ? [...baseParams, record.library_code] : baseParams;
                unfilteredCatQuery = `
                  SELECT COUNT(DISTINCT bd.item_barcode) AS unfiltered_count 
                  ${fromClause}
                  WHERE ${unfilteredCatCondition.join(' AND ')}
                `;
              } else {
                unfilteredCatCondition = [
                  ...baseConditions,
                  record.library_code ? `item_library_code = $${baseParams.length + 1}` : `item_library_code IS NULL`
                ];
                unfilteredCatParams = record.library_code ? [...baseParams, record.library_code] : baseParams;
                unfilteredCatQuery = `
                  SELECT COUNT(*) AS unfiltered_count FROM ${TABLE}
                  WHERE ${unfilteredCatCondition.join(' AND ')}
                `;
              }
              
              const unfilteredResult = await pool.query(unfilteredCatQuery, unfilteredCatParams);
              const unfilteredCount = parseInt(unfilteredResult.rows[0].unfiltered_count) || 0;
              categoryData.excluded = unfilteredCount - total;
            }

            return categoryData;
          })
        )
      };

      // 3. STATUS chart
      const statusQuery = `
        SELECT 
          ${needsSubjectJoin ? 'bd.' : ''}item_status as status,
          COUNT(${needsSubjectJoin ? 'DISTINCT bd.item_barcode' : '*'}) as count,
          SUM(COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,0)) AS total_charges,
          SUM(COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price,0)) AS total_price,
          SUM(COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,0)) AS total_turnover,
          MIN(${needsSubjectJoin ? 'bd.' : ''}item_created_date) AS earliest_date,
          MAX(${needsSubjectJoin ? 'bd.' : ''}item_created_date) AS latest_date
        ${fromClause}
        ${activeConditions.length > 0 ? 'WHERE ' + activeConditions.join(' AND ') : ''}
        GROUP BY ${needsSubjectJoin ? 'bd.' : ''}item_status
        ORDER BY COUNT(${needsSubjectJoin ? 'DISTINCT bd.item_barcode' : '*'}) DESC
      `;
      const statusResult = await pool.query(statusQuery, activeParams);

      response.charts.status = {
        itemsByCategory: await Promise.all(
          statusResult.rows.map(async (record, index) => {
            const count = parseInt(record.count);
            const status = record.status;
            const totalPrice = parseFloat(record.total_price) || 0;
            const totalCharges = parseInt(record.total_charges) || 0;
            const totalTurnover = parseFloat(record.total_turnover) || 0;
            const earliestDate = record.earliest_date;
            const latestDate = record.latest_date;
            
            const categoryData = {
              category: status || 'Unknown',
              count: count,
              onLoan: {
                count: status === 'ON-LOAN' ? count : 0,
                totalPrice: status === 'ON-LOAN' ? totalPrice : 0,
                totalCharges: status === 'ON-LOAN' ? totalCharges : 0,
                totalTurnover: status === 'ON-LOAN' ? totalTurnover : 0,
                earliestDate: status === 'ON-LOAN' ? earliestDate : null,
                latestDate: status === 'ON-LOAN' ? latestDate : null
              },
              missing: {
                count: status === 'MISSING' ? count : 0,
                totalPrice: status === 'MISSING' ? totalPrice : 0,
                totalCharges: status === 'MISSING' ? totalCharges : 0,
                totalTurnover: status === 'MISSING' ? totalTurnover : 0,
                earliestDate: status === 'MISSING' ? earliestDate : null,
                latestDate: status === 'MISSING' ? latestDate : null
              },
              lostAssumed: {
                count: ['LOST-ASSUM', 'LOST-CLAIM'].includes(status) ? count : 0,
                totalPrice: ['LOST-ASSUM', 'LOST-CLAIM'].includes(status) ? totalPrice : 0,
                totalCharges: ['LOST-ASSUM', 'LOST-CLAIM'].includes(status) ? totalCharges : 0,
                totalTurnover: ['LOST-ASSUM', 'LOST-CLAIM'].includes(status) ? totalTurnover : 0,
                earliestDate: ['LOST-ASSUM', 'LOST-CLAIM'].includes(status) ? earliestDate : null,
                latestDate: ['LOST-ASSUM', 'LOST-CLAIM'].includes(status) ? latestDate : null
              },
              available: {
                count: !['ON-LOAN', 'HOLDS', 'INTRANSIT', 'INSTRANSIT', 'AVAIL_SOON', 'MISSING', 'LOST-ASSUM', 'LOST-CLAIM'].includes(status) ? count : 0,
                totalPrice: !['ON-LOAN', 'HOLDS', 'INTRANSIT', 'INSTRANSIT', 'AVAIL_SOON', 'MISSING', 'LOST-ASSUM', 'LOST-CLAIM'].includes(status) ? totalPrice : 0,
                totalCharges: !['ON-LOAN', 'HOLDS', 'INTRANSIT', 'INSTRANSIT', 'AVAIL_SOON', 'MISSING', 'LOST-ASSUM', 'LOST-CLAIM'].includes(status) ? totalCharges : 0,
                totalTurnover: !['ON-LOAN', 'HOLDS', 'INTRANSIT', 'INSTRANSIT', 'AVAIL_SOON', 'MISSING', 'LOST-ASSUM', 'LOST-CLAIM'].includes(status) ? totalTurnover : 0,
                earliestDate: !['ON-LOAN', 'HOLDS', 'INTRANSIT', 'INSTRANSIT', 'AVAIL_SOON', 'MISSING', 'LOST-ASSUM', 'LOST-CLAIM'].includes(status) ? earliestDate : null,
                latestDate: !['ON-LOAN', 'HOLDS', 'INTRANSIT', 'INSTRANSIT', 'AVAIL_SOON', 'MISSING', 'LOST-ASSUM', 'LOST-CLAIM'].includes(status) ? latestDate : null
              },
              totalCharges: totalCharges,
              totalPrice: totalPrice,
              totalTurnover: totalTurnover,
              earliestDate: earliestDate,
              latestDate: latestDate,
              color: colorPalette[index % colorPalette.length],
              excluded: 0
            };

            // Calculate excluded count if any filter is applied (status chart)
            if (hasAnyFilter) {
              let unfilteredCatCondition, unfilteredCatParams, unfilteredCatQuery;
              
              if (needsSubjectJoin) {
                unfilteredCatCondition = [
                  ...baseConditions,
                  record.status ? `bd.item_status = $${baseParams.length + 1}` : `bd.item_status IS NULL`
                ];
                unfilteredCatParams = record.status ? [...baseParams, record.status] : baseParams;
                unfilteredCatQuery = `
                  SELECT COUNT(DISTINCT bd.item_barcode) AS unfiltered_count 
                  ${fromClause}
                  WHERE ${unfilteredCatCondition.join(' AND ')}
                `;
              } else {
                unfilteredCatCondition = [
                  ...baseConditions,
                  record.status ? `item_status = $${baseParams.length + 1}` : `item_status IS NULL`
                ];
                unfilteredCatParams = record.status ? [...baseParams, record.status] : baseParams;
                unfilteredCatQuery = `
                  SELECT COUNT(*) AS unfiltered_count FROM ${TABLE}
                  WHERE ${unfilteredCatCondition.join(' AND ')}
                `;
              }
              
              const unfilteredResult = await pool.query(unfilteredCatQuery, unfilteredCatParams);
              const unfilteredCount = parseInt(unfilteredResult.rows[0].unfiltered_count) || 0;
              categoryData.excluded = unfilteredCount - count;
            }

            return categoryData;
          })
        )
      };

      // 4. AGE chart
      const ageCategories = [
        { min: 0, max: 2, label: '0-2 years', color: colorPalette[0] },
        { min: 3, max: 5, label: '3-5 years', color: colorPalette[1] },
        { min: 6, max: 10, label: '6-10 years', color: colorPalette[2] },
        { min: 11, max: 15, label: '11-15 years', color: colorPalette[3] },
        { min: 16, max: Number.MAX_SAFE_INTEGER, label: '16+ years', color: colorPalette[4] }
      ];

      const ageData = await processCategories(
        ageCategories,
        `EXTRACT(YEAR FROM NOW()) - EXTRACT(YEAR FROM ${needsSubjectJoin ? 'bd.' : ''}item_created_date)`
      );

      response.charts.age = {
        itemsByCategory: await Promise.all(
          ageData.categories.map(async (category, index) => {
            const categoryData = {
              category: category.label,
              count: ageData.counts[index],
              onLoan: {
                count: ageData.onLoanCounts[index],
                totalPrice: ageData.onLoanPrice[index],
                totalCharges: ageData.onLoanCharges[index],
                totalTurnover: ageData.onLoanTurnover[index],
                earliestDate: ageData.onLoanEarliestDates[index],
                latestDate: ageData.onLoanLatestDates[index]
              },
              missing: {
                count: ageData.missingCounts[index],
                totalPrice: ageData.missingPrice[index],
                totalCharges: ageData.missingCharges[index],
                totalTurnover: ageData.missingTurnover[index],
                earliestDate: ageData.missingEarliestDates[index],
                latestDate: ageData.missingLatestDates[index]
              },
              lostAssumed: {
                count: ageData.lostAssumedCounts[index],
                totalPrice: ageData.lostAssumedPrice[index],
                totalCharges: ageData.lostAssumedCharges[index],
                totalTurnover: ageData.lostAssumedTurnover[index],
                earliestDate: ageData.lostAssumedEarliestDates[index],
                latestDate: ageData.lostAssumedLatestDates[index]
              },
              available: {
                count: ageData.counts[index] - ageData.onLoanCounts[index] - ageData.missingCounts[index] - ageData.lostAssumedCounts[index],
                totalPrice: ageData.availablePrice[index],
                totalCharges: ageData.availableCharges[index],
                totalTurnover: ageData.availableTurnover[index],
                earliestDate: ageData.availableEarliestDates[index],
                latestDate: ageData.availableLatestDates[index]
              },
              totalCharges: ageData.totalCharges[index],
              totalPrice: ageData.totalPrice[index],
              totalTurnover: ageData.totalTurnover[index],
              earliestDate: ageData.earliestDates[index],
              latestDate: ageData.latestDates[index],
              color: category.color,
              excluded: 0
            };
            
            // Calculate excluded count if any filter is applied
            if (hasAnyFilter) {
              const unfilteredCatCondition = [
                ...baseConditions,
                `(EXTRACT(YEAR FROM NOW()) - EXTRACT(YEAR FROM ${needsSubjectJoin ? 'bd.' : ''}item_created_date)) >= ${category.min}`,
                `(EXTRACT(YEAR FROM NOW()) - EXTRACT(YEAR FROM ${needsSubjectJoin ? 'bd.' : ''}item_created_date)) <= ${category.max}`
              ];
              const unfilteredCatQuery = `
                SELECT COUNT(${needsSubjectJoin ? 'DISTINCT bd.item_barcode' : '*'}) AS unfiltered_count 
                ${fromClause}
                WHERE ${unfilteredCatCondition.join(' AND ')}
              `;
              const unfilteredResult = await pool.query(unfilteredCatQuery, baseParams);
              const unfilteredCount = parseInt(unfilteredResult.rows[0].unfiltered_count) || 0;
              categoryData.excluded = unfilteredCount - ageData.counts[index];
            }
            
            return categoryData;
          })
        )
      };

      // 5. INACTIVITY chart
      const inactivityCategories = [
        { min: 0, max: 6, label: '0-6 months', color: colorPalette[0] },
        { min: 7, max: 12, label: '7-12 months', color: colorPalette[1] },
        { min: 13, max: 24, label: '1-2 years', color: colorPalette[2] },
        { min: 25, max: 36, label: '2-3 years', color: colorPalette[3] },
        { min: 37, max: Number.MAX_SAFE_INTEGER, label: '3+ years', color: colorPalette[4] }
      ];

      const inactivityData = await processCategories(
        inactivityCategories,
        `EXTRACT(MONTH FROM AGE(NOW(), ${needsSubjectJoin ? 'bd.' : ''}item_last_activity_date)) + 12 * EXTRACT(YEAR FROM AGE(NOW(), ${needsSubjectJoin ? 'bd.' : ''}item_last_activity_date))`
      );

      response.charts.inactivity = {
        itemsByCategory: await Promise.all(
          inactivityData.categories.map(async (category, index) => {
            const categoryData = {
              category: category.label,
              count: inactivityData.counts[index],
              onLoan: {
                count: inactivityData.onLoanCounts[index],
                totalPrice: inactivityData.onLoanPrice[index],
                totalCharges: inactivityData.onLoanCharges[index],
                totalTurnover: inactivityData.onLoanTurnover[index],
                earliestDate: inactivityData.onLoanEarliestDates[index],
                latestDate: inactivityData.onLoanLatestDates[index]
              },
              missing: {
                count: inactivityData.missingCounts[index],
                totalPrice: inactivityData.missingPrice[index],
                totalCharges: inactivityData.missingCharges[index],
                totalTurnover: inactivityData.missingTurnover[index],
                earliestDate: inactivityData.missingEarliestDates[index],
                latestDate: inactivityData.missingLatestDates[index]
              },
              lostAssumed: {
                count: inactivityData.lostAssumedCounts[index],
                totalPrice: inactivityData.lostAssumedPrice[index],
                totalCharges: inactivityData.lostAssumedCharges[index],
                totalTurnover: inactivityData.lostAssumedTurnover[index],
                earliestDate: inactivityData.lostAssumedEarliestDates[index],
                latestDate: inactivityData.lostAssumedLatestDates[index]
              },
              available: {
                count: inactivityData.counts[index] - inactivityData.onLoanCounts[index] - inactivityData.missingCounts[index] - inactivityData.lostAssumedCounts[index],
                totalPrice: inactivityData.availablePrice[index],
                totalCharges: inactivityData.availableCharges[index],
                totalTurnover: inactivityData.availableTurnover[index],
                earliestDate: inactivityData.availableEarliestDates[index],
                latestDate: inactivityData.availableLatestDates[index]
              },
              totalCharges: inactivityData.totalCharges[index],
              totalPrice: inactivityData.totalPrice[index],
              totalTurnover: inactivityData.totalTurnover[index],
              earliestDate: inactivityData.earliestDates[index],
              latestDate: inactivityData.latestDates[index],
              color: category.color,
              excluded: 0
            };
            
            // Calculate excluded count if any filter is applied
            if (hasAnyFilter) {
              const unfilteredCatCondition = [
                ...baseConditions,
                `(EXTRACT(MONTH FROM AGE(NOW(), ${needsSubjectJoin ? 'bd.' : ''}item_last_activity_date)) + 12 * EXTRACT(YEAR FROM AGE(NOW(), ${needsSubjectJoin ? 'bd.' : ''}item_last_activity_date))) >= ${category.min}`,
                `(EXTRACT(MONTH FROM AGE(NOW(), ${needsSubjectJoin ? 'bd.' : ''}item_last_activity_date)) + 12 * EXTRACT(YEAR FROM AGE(NOW(), ${needsSubjectJoin ? 'bd.' : ''}item_last_activity_date))) <= ${category.max}`
              ];
              const unfilteredCatQuery = `
                SELECT COUNT(${needsSubjectJoin ? 'DISTINCT bd.item_barcode' : '*'}) AS unfiltered_count 
                ${fromClause}
                WHERE ${unfilteredCatCondition.join(' AND ')}
              `;
              const unfilteredResult = await pool.query(unfilteredCatQuery, baseParams);
              const unfilteredCount = parseInt(unfilteredResult.rows[0].unfiltered_count) || 0;
              categoryData.excluded = unfilteredCount - inactivityData.counts[index];
            }
            
            return categoryData;
          })
        )
      };

      // 6. CHARGES chart
      const chargesCategories = [
        { min: 0, max: 0, label: 'No checkouts', color: colorPalette[0] },
        { min: 1, max: 5, label: '1-5 checkouts', color: colorPalette[1] },
        { min: 6, max: 10, label: '6-10 checkouts', color: colorPalette[2] },
        { min: 11, max: 25, label: '11-25 checkouts', color: colorPalette[3] },
        { min: 26, max: 50, label: '26-50 checkouts', color: colorPalette[4] },
        { min: 51, max: Number.MAX_SAFE_INTEGER, label: '50+ checkouts', color: colorPalette[5] }
      ];

      const chargesData = await processCategories(
        chargesCategories,
        `${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges`
      );

      response.charts.charges = {
        itemsByCategory: await Promise.all(
          chargesData.categories.map(async (category, index) => {
            const categoryData = {
              category: category.label,
              count: chargesData.counts[index],
              onLoan: {
                count: chargesData.onLoanCounts[index],
                totalPrice: chargesData.onLoanPrice[index],
                totalCharges: chargesData.onLoanCharges[index],
                totalTurnover: chargesData.onLoanTurnover[index],
                earliestDate: chargesData.onLoanEarliestDates[index],
                latestDate: chargesData.onLoanLatestDates[index]
              },
              missing: {
                count: chargesData.missingCounts[index],
                totalPrice: chargesData.missingPrice[index],
                totalCharges: chargesData.missingCharges[index],
                totalTurnover: chargesData.missingTurnover[index],
                earliestDate: chargesData.missingEarliestDates[index],
                latestDate: chargesData.missingLatestDates[index]
              },
              lostAssumed: {
                count: chargesData.lostAssumedCounts[index],
                totalPrice: chargesData.lostAssumedPrice[index],
                totalCharges: chargesData.lostAssumedCharges[index],
                totalTurnover: chargesData.lostAssumedTurnover[index],
                earliestDate: chargesData.lostAssumedEarliestDates[index],
                latestDate: chargesData.lostAssumedLatestDates[index]
              },
              available: {
                count: chargesData.counts[index] - chargesData.onLoanCounts[index] - chargesData.missingCounts[index] - chargesData.lostAssumedCounts[index],
                totalPrice: chargesData.availablePrice[index],
                totalCharges: chargesData.availableCharges[index],
                totalTurnover: chargesData.availableTurnover[index],
                earliestDate: chargesData.availableEarliestDates[index],
                latestDate: chargesData.availableLatestDates[index]
              },
              totalCharges: chargesData.totalCharges[index],
              totalPrice: chargesData.totalPrice[index],
              totalTurnover: chargesData.totalTurnover[index],
              earliestDate: chargesData.earliestDates[index],
              latestDate: chargesData.latestDates[index],
              color: category.color,
              excluded: 0
            };
            
            // Calculate excluded count if any filter is applied
            if (hasAnyFilter) {
              const unfilteredCatCondition = [
                ...baseConditions,
                `${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges >= ${category.min}`,
                `${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges <= ${category.max}`
              ];
              const unfilteredCatQuery = `
                SELECT COUNT(${needsSubjectJoin ? 'DISTINCT bd.item_barcode' : '*'}) AS unfiltered_count 
                ${fromClause}
                WHERE ${unfilteredCatCondition.join(' AND ')}
              `;
              const unfilteredResult = await pool.query(unfilteredCatQuery, baseParams);
              const unfilteredCount = parseInt(unfilteredResult.rows[0].unfiltered_count) || 0;
              categoryData.excluded = unfilteredCount - chargesData.counts[index];
            }
            
            return categoryData;
          })
        )
      };

      // 7. BISAC chart
      const bisacQuery = `
        SELECT 
          ${needsSubjectJoin ? 'bd.' : ''}bisac as bisac,
          COUNT(${needsSubjectJoin ? 'DISTINCT bd.item_barcode' : '*'}) as count,
          SUM(CASE WHEN ${ON_LOAN_COND} THEN 1 ELSE 0 END) as on_loan_count,
          SUM(CASE WHEN ${MISSING_COND} THEN 1 ELSE 0 END) as missing_count,
          SUM(CASE WHEN ${LOST_COND} THEN 1 ELSE 0 END) as lost_assumed_count,
          SUM(COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,0)) AS total_charges,
          SUM(COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price,0)) AS total_price,
          SUM(COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,0)) AS total_turnover,
          SUM(CASE WHEN ${ON_LOAN_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price,0) ELSE 0 END) as on_loan_price,
          SUM(CASE WHEN ${MISSING_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price,0) ELSE 0 END) as missing_price,
          SUM(CASE WHEN ${LOST_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price,0) ELSE 0 END) as lost_assumed_price,
          SUM(CASE WHEN ${AVAILABLE_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price,0) ELSE 0 END) as available_price,
          SUM(CASE WHEN ${ON_LOAN_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,0) ELSE 0 END) as on_loan_charges,
          SUM(CASE WHEN ${MISSING_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,0) ELSE 0 END) as missing_charges,
          SUM(CASE WHEN ${LOST_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,0) ELSE 0 END) as lost_assumed_charges,
          SUM(CASE WHEN ${AVAILABLE_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,0) ELSE 0 END) as available_charges,
          SUM(CASE WHEN ${ON_LOAN_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,0) ELSE 0 END) as on_loan_turnover,
          SUM(CASE WHEN ${MISSING_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,0) ELSE 0 END) as missing_turnover,
          SUM(CASE WHEN ${LOST_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,0) ELSE 0 END) as lost_assumed_turnover,
          SUM(CASE WHEN ${AVAILABLE_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,0) ELSE 0 END) as available_turnover,
          MIN(CASE WHEN ${ON_LOAN_COND} THEN ${p}item_created_date ELSE NULL END) as on_loan_earliest_date,
          MAX(CASE WHEN ${ON_LOAN_COND} THEN ${p}item_created_date ELSE NULL END) as on_loan_latest_date,
          MIN(CASE WHEN ${MISSING_COND} THEN ${p}item_created_date ELSE NULL END) as missing_earliest_date,
          MAX(CASE WHEN ${MISSING_COND} THEN ${p}item_created_date ELSE NULL END) as missing_latest_date,
          MIN(CASE WHEN ${LOST_COND} THEN ${p}item_created_date ELSE NULL END) as lost_assumed_earliest_date,
          MAX(CASE WHEN ${LOST_COND} THEN ${p}item_created_date ELSE NULL END) as lost_assumed_latest_date,
          MIN(CASE WHEN ${AVAILABLE_COND} THEN ${p}item_created_date ELSE NULL END) as available_earliest_date,
          MAX(CASE WHEN ${AVAILABLE_COND} THEN ${p}item_created_date ELSE NULL END) as available_latest_date,
          MIN(${needsSubjectJoin ? 'bd.' : ''}item_created_date) AS earliest_date,
          MAX(${needsSubjectJoin ? 'bd.' : ''}item_created_date) AS latest_date
        ${fromClause}
        ${activeConditions.length > 0 ? 'WHERE ' + activeConditions.join(' AND ') : ''}
        GROUP BY ${needsSubjectJoin ? 'bd.' : ''}bisac
        ORDER BY COUNT(${needsSubjectJoin ? 'DISTINCT bd.item_barcode' : '*'}) DESC
      `;
      const bisacResult = await pool.query(bisacQuery, activeParams);

      response.charts.bisac = {
        itemsByCategory: await Promise.all(
          bisacResult.rows.map(async (record, index) => {
            const onLoan = parseInt(record.on_loan_count);
            const missing = parseInt(record.missing_count);
            const lostAssumed = parseInt(record.lost_assumed_count);
            const total = parseInt(record.count);

            const categoryData = {
              category: record.bisac || 'Unclassified',
              count: total,
              onLoan: {
                count: onLoan,
                totalPrice: parseFloat(record.on_loan_price) || 0,
                totalCharges: parseInt(record.on_loan_charges) || 0,
                totalTurnover: parseFloat(record.on_loan_turnover) || 0,
                earliestDate: record.on_loan_earliest_date,
                latestDate: record.on_loan_latest_date
              },
              missing: {
                count: missing,
                totalPrice: parseFloat(record.missing_price) || 0,
                totalCharges: parseInt(record.missing_charges) || 0,
                totalTurnover: parseFloat(record.missing_turnover) || 0,
                earliestDate: record.missing_earliest_date,
                latestDate: record.missing_latest_date
              },
              lostAssumed: {
                count: lostAssumed,
                totalPrice: parseFloat(record.lost_assumed_price) || 0,
                totalCharges: parseInt(record.lost_assumed_charges) || 0,
                totalTurnover: parseFloat(record.lost_assumed_turnover) || 0,
                earliestDate: record.lost_assumed_earliest_date,
                latestDate: record.lost_assumed_latest_date
              },
              available: {
                count: total - onLoan - missing - lostAssumed,
                totalPrice: parseFloat(record.available_price) || 0,
                totalCharges: parseInt(record.available_charges) || 0,
                totalTurnover: parseFloat(record.available_turnover) || 0,
                earliestDate: record.available_earliest_date,
                latestDate: record.available_latest_date
              },
              totalCharges: parseInt(record.total_charges) || 0,
              totalPrice: parseFloat(record.total_price) || 0,
              totalTurnover: parseFloat(record.total_turnover) || 0,
              earliestDate: record.earliest_date,
              latestDate: record.latest_date,
              color: colorPalette[index % colorPalette.length],
              excluded: 0
            };

            if (hasAnyFilter) {
              let unfilteredCatCondition, unfilteredCatParams, unfilteredCatQuery;

              if (needsSubjectJoin) {
                unfilteredCatCondition = [
                  ...baseConditions,
                  record.bisac ? `bd.bisac = $${baseParams.length + 1}` : `bd.bisac IS NULL`
                ];
                unfilteredCatParams = record.bisac ? [...baseParams, record.bisac] : baseParams;
                unfilteredCatQuery = `
                  SELECT COUNT(DISTINCT bd.item_barcode) AS unfiltered_count
                  ${fromClause}
                  WHERE ${unfilteredCatCondition.join(' AND ')}
                `;
              } else {
                unfilteredCatCondition = [
                  ...baseConditions,
                  record.bisac ? `bisac = $${baseParams.length + 1}` : `bisac IS NULL`
                ];
                unfilteredCatParams = record.bisac ? [...baseParams, record.bisac] : baseParams;
                unfilteredCatQuery = `
                  SELECT COUNT(*) AS unfiltered_count FROM ${TABLE}
                  WHERE ${unfilteredCatCondition.join(' AND ')}
                `;
              }

              const unfilteredResult = await pool.query(unfilteredCatQuery, unfilteredCatParams);
              const unfilteredCount = parseInt(unfilteredResult.rows[0].unfiltered_count) || 0;
              categoryData.excluded = unfilteredCount - total;
            }

            return categoryData;
          })
        )
      };

      // 8. Geography chart
      const geographyQuery = `
        SELECT 
          ${needsSubjectJoin ? 'bd.' : ''}geography as geography,
          COUNT(${needsSubjectJoin ? 'DISTINCT bd.item_barcode' : '*'}) as count,
          SUM(CASE WHEN ${ON_LOAN_COND} THEN 1 ELSE 0 END) as on_loan_count,
          SUM(CASE WHEN ${MISSING_COND} THEN 1 ELSE 0 END) as missing_count,
          SUM(CASE WHEN ${LOST_COND} THEN 1 ELSE 0 END) as lost_assumed_count,
          SUM(COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,0)) AS total_charges,
          SUM(COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price,0)) AS total_price,
          SUM(COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,0)) AS total_turnover,
          SUM(CASE WHEN ${ON_LOAN_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price,0) ELSE 0 END) as on_loan_price,
          SUM(CASE WHEN ${MISSING_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price,0) ELSE 0 END) as missing_price,
          SUM(CASE WHEN ${LOST_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price,0) ELSE 0 END) as lost_assumed_price,
          SUM(CASE WHEN ${AVAILABLE_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price,0) ELSE 0 END) as available_price,
          SUM(CASE WHEN ${ON_LOAN_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,0) ELSE 0 END) as on_loan_charges,
          SUM(CASE WHEN ${MISSING_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,0) ELSE 0 END) as missing_charges,
          SUM(CASE WHEN ${LOST_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,0) ELSE 0 END) as lost_assumed_charges,
          SUM(CASE WHEN ${AVAILABLE_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,0) ELSE 0 END) as available_charges,
          SUM(CASE WHEN ${ON_LOAN_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,0) ELSE 0 END) as on_loan_turnover,
          SUM(CASE WHEN ${MISSING_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,0) ELSE 0 END) as missing_turnover,
          SUM(CASE WHEN ${LOST_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,0) ELSE 0 END) as lost_assumed_turnover,
          SUM(CASE WHEN ${AVAILABLE_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,0) ELSE 0 END) as available_turnover,
          MIN(CASE WHEN ${ON_LOAN_COND} THEN ${p}item_created_date ELSE NULL END) as on_loan_earliest_date,
          MAX(CASE WHEN ${ON_LOAN_COND} THEN ${p}item_created_date ELSE NULL END) as on_loan_latest_date,
          MIN(CASE WHEN ${MISSING_COND} THEN ${p}item_created_date ELSE NULL END) as missing_earliest_date,
          MAX(CASE WHEN ${MISSING_COND} THEN ${p}item_created_date ELSE NULL END) as missing_latest_date,
          MIN(CASE WHEN ${LOST_COND} THEN ${p}item_created_date ELSE NULL END) as lost_assumed_earliest_date,
          MAX(CASE WHEN ${LOST_COND} THEN ${p}item_created_date ELSE NULL END) as lost_assumed_latest_date,
          MIN(CASE WHEN ${AVAILABLE_COND} THEN ${p}item_created_date ELSE NULL END) as available_earliest_date,
          MAX(CASE WHEN ${AVAILABLE_COND} THEN ${p}item_created_date ELSE NULL END) as available_latest_date,
          MIN(${needsSubjectJoin ? 'bd.' : ''}item_created_date) AS earliest_date,
          MAX(${needsSubjectJoin ? 'bd.' : ''}item_created_date) AS latest_date
        ${fromClause}
        ${activeConditions.length > 0 ? 'WHERE ' + activeConditions.join(' AND ') : ''}
        GROUP BY ${needsSubjectJoin ? 'bd.' : ''}geography
        ORDER BY COUNT(${needsSubjectJoin ? 'DISTINCT bd.item_barcode' : '*'}) DESC
      `;
      const geographyResult = await pool.query(geographyQuery, activeParams);

      response.charts.geography = {
        itemsByCategory: await Promise.all(
          geographyResult.rows.map(async (record, index) => {
            const onLoan = parseInt(record.on_loan_count);
            const missing = parseInt(record.missing_count);
            const lostAssumed = parseInt(record.lost_assumed_count);
            const total = parseInt(record.count);

            const categoryData = {
              category: record.geography || 'Unclassified',
              count: total,
              onLoan: {
                count: onLoan,
                totalPrice: parseFloat(record.on_loan_price) || 0,
                totalCharges: parseInt(record.on_loan_charges) || 0,
                totalTurnover: parseFloat(record.on_loan_turnover) || 0,
                earliestDate: record.on_loan_earliest_date,
                latestDate: record.on_loan_latest_date
              },
              missing: {
                count: missing,
                totalPrice: parseFloat(record.missing_price) || 0,
                totalCharges: parseInt(record.missing_charges) || 0,
                totalTurnover: parseFloat(record.missing_turnover) || 0,
                earliestDate: record.missing_earliest_date,
                latestDate: record.missing_latest_date
              },
              lostAssumed: {
                count: lostAssumed,
                totalPrice: parseFloat(record.lost_assumed_price) || 0,
                totalCharges: parseInt(record.lost_assumed_charges) || 0,
                totalTurnover: parseFloat(record.lost_assumed_turnover) || 0,
                earliestDate: record.lost_assumed_earliest_date,
                latestDate: record.lost_assumed_latest_date
              },
              available: {
                count: total - onLoan - missing - lostAssumed,
                totalPrice: parseFloat(record.available_price) || 0,
                totalCharges: parseInt(record.available_charges) || 0,
                totalTurnover: parseFloat(record.available_turnover) || 0,
                earliestDate: record.available_earliest_date,
                latestDate: record.available_latest_date
              },
              totalCharges: parseInt(record.total_charges) || 0,
              totalPrice: parseFloat(record.total_price) || 0,
              totalTurnover: parseFloat(record.total_turnover) || 0,
              earliestDate: record.earliest_date,
              latestDate: record.latest_date,
              color: colorPalette[index % colorPalette.length],
              excluded: 0
            };

            if (hasAnyFilter) {
              let unfilteredCatCondition, unfilteredCatParams, unfilteredCatQuery;

              if (needsSubjectJoin) {
                unfilteredCatCondition = [
                  ...baseConditions,
                  record.geography ? `bd.geography = $${baseParams.length + 1}` : `bd.geography IS NULL`
                ];
                unfilteredCatParams = record.geography ? [...baseParams, record.geography] : baseParams;
                unfilteredCatQuery = `
                  SELECT COUNT(DISTINCT bd.item_barcode) AS unfiltered_count
                  ${fromClause}
                  WHERE ${unfilteredCatCondition.join(' AND ')}
                `;
              } else {
                unfilteredCatCondition = [
                  ...baseConditions,
                  record.geography ? `geography = $${baseParams.length + 1}` : `geography IS NULL`
                ];
                unfilteredCatParams = record.geography ? [...baseParams, record.geography] : baseParams;
                unfilteredCatQuery = `
                  SELECT COUNT(*) AS unfiltered_count FROM ${TABLE}
                  WHERE ${unfilteredCatCondition.join(' AND ')}
                `;
              }

              const unfilteredResult = await pool.query(unfilteredCatQuery, unfilteredCatParams);
              const unfilteredCount = parseInt(unfilteredResult.rows[0].unfiltered_count) || 0;
              categoryData.excluded = unfilteredCount - total;
            }

            return categoryData;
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
  });

  return router;
};
