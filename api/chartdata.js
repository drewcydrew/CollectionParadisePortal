import { Pool } from 'pg';

const pool = new Pool({
  connectionString: process.env.DATABASE_URL, // Set this in your Vercel environment variables
  ssl: { rejectUnauthorized: true },
  max: 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000,
});

const TABLE = 'bookdatadev'; // Replace with TABLES.SEARCHTABLE if you use config abstraction
const BARCODE_TABLE = 'barcodesearch'; // Table that contains subject data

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
    const { libraryCode, collectionCode, status: statusParam, minCharges, maxCharges, inactiveMonths, maxInactiveMonths, createdYears, maxCreatedYears, doa, author, title, subject } = req.query;
    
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
    const hasAnyFilter = hasMinChargesFilter || hasMaxChargesFilter || hasInactivityFilter || hasMaxInactivityFilter || hasCreatedYearsFilter || hasMaxCreatedYearsFilter || hasDoaFilter || hasAuthorFilter || hasTitleFilter || hasSubjectFilter;

    // Build query conditions based on library and collection codes
    let baseConditions = [];
    let baseParams = [];
    let baseParamIndex = 1;

    // Determine if we need to join with barcodesearch table
    const needsSubjectJoin = hasSubjectFilter;

    // Handle author filtering
    if (hasAuthorFilter) {
      // Split the author name into individual words for more flexible matching
      const authorWords = author.trim().split(/\s+/);
      let authorConditions = [];
      
      // Create a condition for each word in the author name
      authorWords.forEach((word) => {
        authorConditions.push(`${needsSubjectJoin ? 'bd.' : ''}catalog_author ILIKE $${baseParamIndex}`);
        baseParams.push(`%${word}%`);
        baseParamIndex++;
      });
      
      // Add the combined author conditions to the WHERE clause
      // Each word must be present in the author field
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

    // Always exclude invalid dates - use table aliases when joining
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

    // Get unfiltered total count
    const unfilteredTotalQuery = `
      SELECT COUNT(${needsSubjectJoin ? 'DISTINCT bd.item_barcode' : '*'}) AS unfiltered_total_count
      ${fromClause}
      ${baseConditions.length > 0 ? 'WHERE ' + baseConditions.join(' AND ') : ''}
    `;
    const unfilteredTotalResult = await pool.query(unfilteredTotalQuery, baseParams);
    const unfilteredTotalCount = parseInt(unfilteredTotalResult.rows[0].unfiltered_total_count);

    // Build filtered conditions - update field references for joins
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

    // Use filtered conditions for main counts (DOA filter is already in baseConditions)
    const activeConditions = hasAnyFilter ? filteredConditions : baseConditions;
    const activeParams = hasAnyFilter ? filteredParams : baseParams;

    // Get main statistics - use DISTINCT when joining and update field references
    const statsQuery = `
      SELECT
        COUNT(${needsSubjectJoin ? 'DISTINCT bd.item_barcode' : '*'}) AS total_count,
        SUM(COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,0)) AS total_charges,
        SUM(COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price,0)) AS total_price,
        SUM(COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,0)) AS total_turnover,
        MIN(${needsSubjectJoin ? 'bd.' : ''}item_created_date) AS earliest_date,
        MAX(${needsSubjectJoin ? 'bd.' : ''}item_created_date) AS latest_date,
        SUM(CASE WHEN ${needsSubjectJoin ? 'bd.' : ''}item_status = 'ON-LOAN' THEN 1 ELSE 0 END) AS on_loan_count,
        SUM(CASE WHEN ${needsSubjectJoin ? 'bd.' : ''}item_status = 'MISSING' THEN 1 ELSE 0 END) AS missing_count,
        SUM(CASE WHEN ${needsSubjectJoin ? 'bd.' : ''}item_status = 'LOST-ASSUM' THEN 1 ELSE 0 END) AS lost_assumed_count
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

    const colorPalette = [
      '#FF6384', '#36A2EB', '#FFCE56', '#4BC0C0', '#9966FF',
      '#FF9F40', '#C9CBCF', '#7BC043', '#F37736'
    ];

    // Build response object with reordered charts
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

    // Helper function to process chart categories with additional stats
    const processCategories = async (categories, queryField, valueMappingFn = null) => {
      const query = `
        SELECT ${needsSubjectJoin ? 'DISTINCT bd.item_barcode,' : ''} 
          ${queryField} as field_value,
          ${needsSubjectJoin ? 'bd.' : ''}item_status,
          ${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,
          ${needsSubjectJoin ? 'bd.' : ''}item_price,
          ${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,
          ${needsSubjectJoin ? 'bd.' : ''}item_created_date
        ${fromClause}
        WHERE ${activeConditions.join(' AND ')}
      `;
      const result = await pool.query(query, activeParams);

      let counts = Array(categories.length).fill(0);
      let onLoanCounts = Array(categories.length).fill(0);
      let missingCounts = Array(categories.length).fill(0);
      let lostAssumedCounts = Array(categories.length).fill(0);
      let totalChargesArray = Array(categories.length).fill(0);
      let totalPriceArray = Array(categories.length).fill(0);
      let totalTurnoverArray = Array(categories.length).fill(0);
      let onLoanPriceArray = Array(categories.length).fill(0);
      let missingPriceArray = Array(categories.length).fill(0);
      let lostAssumedPriceArray = Array(categories.length).fill(0);
      let availablePriceArray = Array(categories.length).fill(0);
      let onLoanChargesArray = Array(categories.length).fill(0);
      let missingChargesArray = Array(categories.length).fill(0);
      let lostAssumedChargesArray = Array(categories.length).fill(0);
      let availableChargesArray = Array(categories.length).fill(0);
      let onLoanTurnoverArray = Array(categories.length).fill(0);
      let missingTurnoverArray = Array(categories.length).fill(0);
      let lostAssumedTurnoverArray = Array(categories.length).fill(0);
      let availableTurnoverArray = Array(categories.length).fill(0);
      let onLoanEarliestDates = Array(categories.length).fill(null);
      let missingEarliestDates = Array(categories.length).fill(null);
      let lostAssumedEarliestDates = Array(categories.length).fill(null);
      let availableEarliestDates = Array(categories.length).fill(null);
      let onLoanLatestDates = Array(categories.length).fill(null);
      let missingLatestDates = Array(categories.length).fill(null);
      let lostAssumedLatestDates = Array(categories.length).fill(null);
      let availableLatestDates = Array(categories.length).fill(null);
      let earliestDates = Array(categories.length).fill(null);
      let latestDates = Array(categories.length).fill(null);

      result.rows.forEach(record => {
        const value = valueMappingFn ? valueMappingFn(record.field_value) : parseInt(record.field_value);
        const status = record.item_status;
        const charges = parseInt(record.item_legacy_total_charges) || 0;
        const price = parseFloat(record.item_price) || 0;
        const turnover = parseFloat(record.average_annual_turnover) || 0;
        const createdDate = record.item_created_date;
        
        for (let i = 0; i < categories.length; i++) {
          if (value >= categories[i].min && value <= categories[i].max) {
            counts[i]++;
            totalChargesArray[i] += charges;
            totalPriceArray[i] += price;
            totalTurnoverArray[i] += turnover;
            
            if (status === 'ON-LOAN') {
              onLoanCounts[i]++;
              onLoanPriceArray[i] += price;
              onLoanChargesArray[i] += charges;
              onLoanTurnoverArray[i] += turnover;
              if (!onLoanEarliestDates[i] || createdDate < onLoanEarliestDates[i]) {
                onLoanEarliestDates[i] = createdDate;
              }
              if (!onLoanLatestDates[i] || createdDate > onLoanLatestDates[i]) {
                onLoanLatestDates[i] = createdDate;
              }
            } else if (status === 'MISSING') {
              missingCounts[i]++;
              missingPriceArray[i] += price;
              missingChargesArray[i] += charges;
              missingTurnoverArray[i] += turnover;
              if (!missingEarliestDates[i] || createdDate < missingEarliestDates[i]) {
                missingEarliestDates[i] = createdDate;
              }
              if (!missingLatestDates[i] || createdDate > missingLatestDates[i]) {
                missingLatestDates[i] = createdDate;
              }
            } else if (status === 'LOST-ASSUM') {
              lostAssumedCounts[i]++;
              lostAssumedPriceArray[i] += price;
              lostAssumedChargesArray[i] += charges;
              lostAssumedTurnoverArray[i] += turnover;
              if (!lostAssumedEarliestDates[i] || createdDate < lostAssumedEarliestDates[i]) {
                lostAssumedEarliestDates[i] = createdDate;
              }
              if (!lostAssumedLatestDates[i] || createdDate > lostAssumedLatestDates[i]) {
                lostAssumedLatestDates[i] = createdDate;
              }
            } else {
              availablePriceArray[i] += price;
              availableChargesArray[i] += charges;
              availableTurnoverArray[i] += turnover;
              if (!availableEarliestDates[i] || createdDate < availableEarliestDates[i]) {
                availableEarliestDates[i] = createdDate;
              }
              if (!availableLatestDates[i] || createdDate > availableLatestDates[i]) {
                availableLatestDates[i] = createdDate;
              }
            }
            
            if (!earliestDates[i] || createdDate < earliestDates[i]) {
              earliestDates[i] = createdDate;
            }
            if (!latestDates[i] || createdDate > latestDates[i]) {
              latestDates[i] = createdDate;
            }
            break;
          }
        }
      });

      const nonEmptyIndices = counts.map((count, i) => count > 0 ? i : -1).filter(i => i !== -1);
      return {
        indices: nonEmptyIndices,
        categories: nonEmptyIndices.map(i => categories[i]),
        counts: nonEmptyIndices.map(i => counts[i]),
        onLoanCounts: nonEmptyIndices.map(i => onLoanCounts[i]),
        missingCounts: nonEmptyIndices.map(i => missingCounts[i]),
        lostAssumedCounts: nonEmptyIndices.map(i => lostAssumedCounts[i]),
        totalCharges: nonEmptyIndices.map(i => totalChargesArray[i]),
        totalPrice: nonEmptyIndices.map(i => totalPriceArray[i]),
        totalTurnover: nonEmptyIndices.map(i => totalTurnoverArray[i]),
        onLoanPrice: nonEmptyIndices.map(i => onLoanPriceArray[i]),
        missingPrice: nonEmptyIndices.map(i => missingPriceArray[i]),
        lostAssumedPrice: nonEmptyIndices.map(i => lostAssumedPriceArray[i]),
        availablePrice: nonEmptyIndices.map(i => availablePriceArray[i]),
        onLoanCharges: nonEmptyIndices.map(i => onLoanChargesArray[i]),
        missingCharges: nonEmptyIndices.map(i => missingChargesArray[i]),
        lostAssumedCharges: nonEmptyIndices.map(i => lostAssumedChargesArray[i]),
        availableCharges: nonEmptyIndices.map(i => availableChargesArray[i]),
        onLoanTurnover: nonEmptyIndices.map(i => onLoanTurnoverArray[i]),
        missingTurnover: nonEmptyIndices.map(i => missingTurnoverArray[i]),
        lostAssumedTurnover: nonEmptyIndices.map(i => lostAssumedTurnoverArray[i]),
        availableTurnover: nonEmptyIndices.map(i => availableTurnoverArray[i]),
        onLoanEarliestDates: nonEmptyIndices.map(i => onLoanEarliestDates[i]),
        missingEarliestDates: nonEmptyIndices.map(i => missingEarliestDates[i]),
        lostAssumedEarliestDates: nonEmptyIndices.map(i => lostAssumedEarliestDates[i]),
        availableEarliestDates: nonEmptyIndices.map(i => availableEarliestDates[i]),
        onLoanLatestDates: nonEmptyIndices.map(i => onLoanLatestDates[i]),
        missingLatestDates: nonEmptyIndices.map(i => missingLatestDates[i]),
        lostAssumedLatestDates: nonEmptyIndices.map(i => lostAssumedLatestDates[i]),
        availableLatestDates: nonEmptyIndices.map(i => availableLatestDates[i]),
        earliestDates: nonEmptyIndices.map(i => earliestDates[i]),
        latestDates: nonEmptyIndices.map(i => latestDates[i])
      };
    };

    // Build charts in the new order: Collection, Library, Status, Age, Inactivity, Charges

    // 1. COLLECTION chart (moved to first) - update field references for joins
    const collectionQuery = `
      SELECT 
        ${needsSubjectJoin ? 'bd.' : ''}item_collection as collection,
        COUNT(${needsSubjectJoin ? 'DISTINCT bd.item_barcode' : '*'}) as count,
        SUM(CASE WHEN ${needsSubjectJoin ? 'bd.' : ''}item_status = 'ON-LOAN' THEN 1 ELSE 0 END) as on_loan_count,
        SUM(CASE WHEN ${needsSubjectJoin ? 'bd.' : ''}item_status = 'MISSING' THEN 1 ELSE 0 END) as missing_count,
        SUM(CASE WHEN ${needsSubjectJoin ? 'bd.' : ''}item_status = 'LOST-ASSUM' THEN 1 ELSE 0 END) as lost_assumed_count,
        SUM(COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,0)) AS total_charges,
        SUM(COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price,0)) AS total_price,
        SUM(COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,0)) AS total_turnover,
        SUM(CASE WHEN ${needsSubjectJoin ? 'bd.' : ''}item_status = 'ON-LOAN' THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price,0) ELSE 0 END) as on_loan_price,
        SUM(CASE WHEN ${needsSubjectJoin ? 'bd.' : ''}item_status = 'MISSING' THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price,0) ELSE 0 END) as missing_price,
        SUM(CASE WHEN ${needsSubjectJoin ? 'bd.' : ''}item_status = 'LOST-ASSUM' THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price,0) ELSE 0 END) as lost_assumed_price,
        SUM(CASE WHEN ${needsSubjectJoin ? 'bd.' : ''}item_status NOT IN ('ON-LOAN', 'MISSING', 'LOST-ASSUM') THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price,0) ELSE 0 END) as available_price,
        SUM(CASE WHEN ${needsSubjectJoin ? 'bd.' : ''}item_status = 'ON-LOAN' THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,0) ELSE 0 END) as on_loan_charges,
        SUM(CASE WHEN ${needsSubjectJoin ? 'bd.' : ''}item_status = 'MISSING' THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,0) ELSE 0 END) as missing_charges,
        SUM(CASE WHEN ${needsSubjectJoin ? 'bd.' : ''}item_status = 'LOST-ASSUM' THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,0) ELSE 0 END) as lost_assumed_charges,
        SUM(CASE WHEN ${needsSubjectJoin ? 'bd.' : ''}item_status NOT IN ('ON-LOAN', 'MISSING', 'LOST-ASSUM') THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,0) ELSE 0 END) as available_charges,
        SUM(CASE WHEN ${needsSubjectJoin ? 'bd.' : ''}item_status = 'ON-LOAN' THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,0) ELSE 0 END) as on_loan_turnover,
        SUM(CASE WHEN ${needsSubjectJoin ? 'bd.' : ''}item_status = 'MISSING' THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,0) ELSE 0 END) as missing_turnover,
        SUM(CASE WHEN ${needsSubjectJoin ? 'bd.' : ''}item_status = 'LOST-ASSUM' THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,0) ELSE 0 END) as lost_assumed_turnover,
        SUM(CASE WHEN ${needsSubjectJoin ? 'bd.' : ''}item_status NOT IN ('ON-LOAN', 'MISSING', 'LOST-ASSUM') THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,0) ELSE 0 END) as available_turnover,
        MIN(CASE WHEN ${needsSubjectJoin ? 'bd.' : ''}item_status = 'ON-LOAN' THEN ${needsSubjectJoin ? 'bd.' : ''}item_created_date ELSE NULL END) as on_loan_earliest_date,
        MAX(CASE WHEN ${needsSubjectJoin ? 'bd.' : ''}item_status = 'ON-LOAN' THEN ${needsSubjectJoin ? 'bd.' : ''}item_created_date ELSE NULL END) as on_loan_latest_date,
        MIN(CASE WHEN ${needsSubjectJoin ? 'bd.' : ''}item_status = 'MISSING' THEN ${needsSubjectJoin ? 'bd.' : ''}item_created_date ELSE NULL END) as missing_earliest_date,
        MAX(CASE WHEN ${needsSubjectJoin ? 'bd.' : ''}item_status = 'MISSING' THEN ${needsSubjectJoin ? 'bd.' : ''}item_created_date ELSE NULL END) as missing_latest_date,
        MIN(CASE WHEN ${needsSubjectJoin ? 'bd.' : ''}item_status = 'LOST-ASSUM' THEN ${needsSubjectJoin ? 'bd.' : ''}item_created_date ELSE NULL END) as lost_assumed_earliest_date,
        MAX(CASE WHEN ${needsSubjectJoin ? 'bd.' : ''}item_status = 'LOST-ASSUM' THEN ${needsSubjectJoin ? 'bd.' : ''}item_created_date ELSE NULL END) as lost_assumed_latest_date,
        MIN(CASE WHEN ${needsSubjectJoin ? 'bd.' : ''}item_status NOT IN ('ON-LOAN', 'MISSING', 'LOST-ASSUM') THEN ${needsSubjectJoin ? 'bd.' : ''}item_created_date ELSE NULL END) as available_earliest_date,
        MAX(CASE WHEN ${needsSubjectJoin ? 'bd.' : ''}item_status NOT IN ('ON-LOAN', 'MISSING', 'LOST-ASSUM') THEN ${needsSubjectJoin ? 'bd.' : ''}item_created_date ELSE NULL END) as available_latest_date,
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

    // 2. LIBRARY chart (moved to second) - update field references
    const libraryQuery = `
      SELECT 
        ${needsSubjectJoin ? 'bd.' : ''}item_library_code as library_code,
        COUNT(${needsSubjectJoin ? 'DISTINCT bd.item_barcode' : '*'}) as count,
        SUM(CASE WHEN ${needsSubjectJoin ? 'bd.' : ''}item_status = 'ON-LOAN' THEN 1 ELSE 0 END) as on_loan_count,
        SUM(CASE WHEN ${needsSubjectJoin ? 'bd.' : ''}item_status = 'MISSING' THEN 1 ELSE 0 END) as missing_count,
        SUM(CASE WHEN ${needsSubjectJoin ? 'bd.' : ''}item_status = 'LOST-ASSUM' THEN 1 ELSE 0 END) as lost_assumed_count,
        SUM(COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,0)) AS total_charges,
        SUM(COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price,0)) AS total_price,
        SUM(COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,0)) AS total_turnover,
        SUM(CASE WHEN ${needsSubjectJoin ? 'bd.' : ''}item_status = 'ON-LOAN' THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price,0) ELSE 0 END) as on_loan_price,
        SUM(CASE WHEN ${needsSubjectJoin ? 'bd.' : ''}item_status = 'MISSING' THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price,0) ELSE 0 END) as missing_price,
        SUM(CASE WHEN ${needsSubjectJoin ? 'bd.' : ''}item_status = 'LOST-ASSUM' THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price,0) ELSE 0 END) as lost_assumed_price,
        SUM(CASE WHEN ${needsSubjectJoin ? 'bd.' : ''}item_status NOT IN ('ON-LOAN', 'MISSING', 'LOST-ASSUM') THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price,0) ELSE 0 END) as available_price,
        SUM(CASE WHEN ${needsSubjectJoin ? 'bd.' : ''}item_status = 'ON-LOAN' THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,0) ELSE 0 END) as on_loan_charges,
        SUM(CASE WHEN ${needsSubjectJoin ? 'bd.' : ''}item_status = 'MISSING' THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,0) ELSE 0 END) as missing_charges,
        SUM(CASE WHEN ${needsSubjectJoin ? 'bd.' : ''}item_status = 'LOST-ASSUM' THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,0) ELSE 0 END) as lost_assumed_charges,
        SUM(CASE WHEN ${needsSubjectJoin ? 'bd.' : ''}item_status NOT IN ('ON-LOAN', 'MISSING', 'LOST-ASSUM') THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,0) ELSE 0 END) as available_charges,
        SUM(CASE WHEN ${needsSubjectJoin ? 'bd.' : ''}item_status = 'ON-LOAN' THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,0) ELSE 0 END) as on_loan_turnover,
        SUM(CASE WHEN ${needsSubjectJoin ? 'bd.' : ''}item_status = 'MISSING' THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,0) ELSE 0 END) as missing_turnover,
        SUM(CASE WHEN ${needsSubjectJoin ? 'bd.' : ''}item_status = 'LOST-ASSUM' THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,0) ELSE 0 END) as lost_assumed_turnover,
        SUM(CASE WHEN ${needsSubjectJoin ? 'bd.' : ''}item_status NOT IN ('ON-LOAN', 'MISSING', 'LOST-ASSUM') THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,0) ELSE 0 END) as available_turnover,
        MIN(CASE WHEN ${needsSubjectJoin ? 'bd.' : ''}item_status = 'ON-LOAN' THEN ${needsSubjectJoin ? 'bd.' : ''}item_created_date ELSE NULL END) as on_loan_earliest_date,
        MAX(CASE WHEN ${needsSubjectJoin ? 'bd.' : ''}item_status = 'ON-LOAN' THEN ${needsSubjectJoin ? 'bd.' : ''}item_created_date ELSE NULL END) as on_loan_latest_date,
        MIN(CASE WHEN ${needsSubjectJoin ? 'bd.' : ''}item_status = 'MISSING' THEN ${needsSubjectJoin ? 'bd.' : ''}item_created_date ELSE NULL END) as missing_earliest_date,
        MAX(CASE WHEN ${needsSubjectJoin ? 'bd.' : ''}item_status = 'MISSING' THEN ${needsSubjectJoin ? 'bd.' : ''}item_created_date ELSE NULL END) as missing_latest_date,
        MIN(CASE WHEN ${needsSubjectJoin ? 'bd.' : ''}item_status = 'LOST-ASSUM' THEN ${needsSubjectJoin ? 'bd.' : ''}item_created_date ELSE NULL END) as lost_assumed_earliest_date,
        MAX(CASE WHEN ${needsSubjectJoin ? 'bd.' : ''}item_status = 'LOST-ASSUM' THEN ${needsSubjectJoin ? 'bd.' : ''}item_created_date ELSE NULL END) as lost_assumed_latest_date,
        MIN(CASE WHEN ${needsSubjectJoin ? 'bd.' : ''}item_status NOT IN ('ON-LOAN', 'MISSING', 'LOST-ASSUM') THEN ${needsSubjectJoin ? 'bd.' : ''}item_created_date ELSE NULL END) as available_earliest_date,
        MAX(CASE WHEN ${needsSubjectJoin ? 'bd.' : ''}item_status NOT IN ('ON-LOAN', 'MISSING', 'LOST-ASSUM') THEN ${needsSubjectJoin ? 'bd.' : ''}item_created_date ELSE NULL END) as available_latest_date,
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

    // 3. STATUS chart (moved to third) - update field references  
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
              count: status === 'LOST-ASSUM' ? count : 0,
              totalPrice: status === 'LOST-ASSUM' ? totalPrice : 0,
              totalCharges: status === 'LOST-ASSUM' ? totalCharges : 0,
              totalTurnover: status === 'LOST-ASSUM' ? totalTurnover : 0,
              earliestDate: status === 'LOST-ASSUM' ? earliestDate : null,
              latestDate: status === 'LOST-ASSUM' ? latestDate : null
            },
            available: {
              count: (status !== 'ON-LOAN' && status !== 'MISSING' && status !== 'LOST-ASSUM') ? count : 0,
              totalPrice: (status !== 'ON-LOAN' && status !== 'MISSING' && status !== 'LOST-ASSUM') ? totalPrice : 0,
              totalCharges: (status !== 'ON-LOAN' && status !== 'MISSING' && status !== 'LOST-ASSUM') ? totalCharges : 0,
              totalTurnover: (status !== 'ON-LOAN' && status !== 'MISSING' && status !== 'LOST-ASSUM') ? totalTurnover : 0,
              earliestDate: (status !== 'ON-LOAN' && status !== 'MISSING' && status !== 'LOST-ASSUM') ? earliestDate : null,
              latestDate: (status !== 'ON-LOAN' && status !== 'MISSING' && status !== 'LOST-ASSUM') ? latestDate : null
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

    // 4. AGE chart (moved to fourth) - update field references in processCategories call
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

    // 5. INACTIVITY chart (moved to fifth) - update field references in processCategories call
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

    // 6. CHARGES chart (moved to sixth) - update field references in processCategories call  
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