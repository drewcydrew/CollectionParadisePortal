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
    const { libraryCode, collectionCode, status: statusParam, minCharges, maxCharges, inactiveMonths, maxInactiveMonths, createdYears, maxCreatedYears, createdMonths, maxCreatedMonths, doa, author, title, subject } = req.query;
    
    // Filter parameters matching chartdata route
    const minChargesValue = minCharges ? parseInt(minCharges, 10) : null;
    const maxChargesValue = maxCharges ? parseInt(maxCharges, 10) : null;
    const inactiveMonthsValue = inactiveMonths ? parseInt(inactiveMonths, 10) : null;
    const maxInactiveMonthsValue = maxInactiveMonths ? parseInt(maxInactiveMonths, 10) : null;
    const createdYearsValue = createdYears ? parseInt(createdYears, 10) : null;
    const maxCreatedYearsValue = maxCreatedYears ? parseInt(maxCreatedYears, 10) : null;
    const createdMonthsValue = createdMonths ? parseInt(createdMonths, 10) : null;
    const maxCreatedMonthsValue = maxCreatedMonths ? parseInt(maxCreatedMonths, 10) : null;
    const doaValue = doa === 'true' || doa === '1';
    
    // Determine which filters are active
    const hasMinChargesFilter = minChargesValue !== null;
    const hasMaxChargesFilter = maxChargesValue !== null;
    const hasInactivityFilter = inactiveMonthsValue !== null;
    const hasMaxInactivityFilter = maxInactiveMonthsValue !== null;
    const hasCreatedYearsFilter = createdYearsValue !== null;
    const hasMaxCreatedYearsFilter = maxCreatedYearsValue !== null;
    const hasCreatedMonthsFilter = createdMonthsValue !== null;
    const hasMaxCreatedMonthsFilter = maxCreatedMonthsValue !== null;
    const hasDoaFilter = doaValue;
    const hasAuthorFilter = author && author.trim().length > 0;
    const hasTitleFilter = title && title.trim().length > 0;
    const hasSubjectFilter = subject && subject.trim().length > 0;
    const hasAnyFilter = hasMinChargesFilter || hasMaxChargesFilter || hasInactivityFilter || hasMaxInactivityFilter || hasCreatedYearsFilter || hasMaxCreatedYearsFilter || hasCreatedMonthsFilter || hasMaxCreatedMonthsFilter || hasDoaFilter || hasAuthorFilter || hasTitleFilter || hasSubjectFilter;

    // Build description of what we're querying
    let fetchDescription = 'Fetching items';
    if (statusParam) fetchDescription += ` for status(es): ${statusParam}`;
    if (hasAnyFilter) {
      const appliedFilters = [];
      if (hasMinChargesFilter) appliedFilters.push(`minCharges: ${minChargesValue}`);
      if (hasMaxChargesFilter) appliedFilters.push(`maxCharges: ${maxChargesValue}`);
      if (hasInactivityFilter) appliedFilters.push(`inactive for ${inactiveMonthsValue} months`);
      if (hasMaxInactivityFilter) appliedFilters.push(`max inactive for ${maxInactiveMonthsValue} months`);
      if (hasCreatedYearsFilter) appliedFilters.push(`older than ${createdYearsValue} years`);
      if (hasMaxCreatedYearsFilter) appliedFilters.push(`max older than ${maxCreatedYearsValue} years`);
      if (hasCreatedMonthsFilter) appliedFilters.push(`older than ${createdMonthsValue} months`);
      if (hasMaxCreatedMonthsFilter) appliedFilters.push(`max older than ${maxCreatedMonthsValue} months`);
      if (hasDoaFilter) appliedFilters.push(`dead on arrival (never borrowed)`);
      if (hasAuthorFilter) appliedFilters.push(`author: ${author}`);
      if (hasTitleFilter) appliedFilters.push(`title: ${title}`);
      if (hasSubjectFilter) appliedFilters.push(`subject: ${subject}`);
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
            '/resultsnew?status=missing',
            '/resultsnew?status=lost,claimed',
            '/resultsnew?status=on-loan,available'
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
      // Check if libraryCode contains comma (array of values)
      if (libraryCode.includes(',')) {
        const libraryCodes = libraryCode.split(',').map(code => code.trim());
        const libraryPlaceholders = libraryCodes.map((_, index) => `$${paramIndex + index}`).join(', ');
        conditions.push(`item_library_code IN (${libraryPlaceholders})`);
        params.push(...libraryCodes);
        paramIndex += libraryCodes.length;
      } else {
        conditions.push(`item_library_code ILIKE $${paramIndex}`);
        params.push(`%${libraryCode}%`);
        paramIndex++;
      }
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

    // Handle author filtering
    if (hasAuthorFilter) {
      // Split the author name into individual words for more flexible matching
      const authorWords = author.trim().split(/\s+/);
      let authorConditions = [];
      
      // Create a condition for each word in the author name
      authorWords.forEach((word) => {
        authorConditions.push(`catalog_author ILIKE $${paramIndex}`);
        params.push(`%${word}%`);
        paramIndex++;
      });
      
      // Add the combined author conditions to the WHERE clause
      // Each word must be present in the author field
      conditions.push(`(${authorConditions.join(' AND ')})`);
      appliedFilters.push({ type: 'author', author: author });
    }

    // Handle title filtering
    if (hasTitleFilter) {
      conditions.push(`catalog_title ILIKE $${paramIndex}`);
      params.push(`%${title}%`);
      paramIndex++;
      appliedFilters.push({ type: 'title', title: title });
    }

    // Handle subject filtering (joining with barcodesearch table)
    if (hasSubjectFilter) {
      conditions.push(`bs.subject ILIKE $${paramIndex}`);
      params.push(`%${subject}%`);
      paramIndex++;
      appliedFilters.push({ type: 'subject', subject: subject });
    }

    // Apply filter conditions
    if (hasMinChargesFilter) {
      conditions.push(`item_legacy_total_charges >= $${paramIndex}`);
      params.push(minChargesValue);
      paramIndex++;
      appliedFilters.push({ type: 'minCharges', minCharges: minChargesValue });
    }
    
    if (hasMaxChargesFilter) {
      conditions.push(`item_legacy_total_charges <= $${paramIndex}`);
      params.push(maxChargesValue);
      paramIndex++;
      appliedFilters.push({ type: 'maxCharges', maxCharges: maxChargesValue });
    }
    
    if (hasInactivityFilter) {
      const deadDate = new Date(Date.now() - inactiveMonthsValue * 30 * 24 * 60 * 60 * 1000);
      conditions.push(`item_last_activity_date <= $${paramIndex}`);
      params.push(deadDate);
      paramIndex++;
      appliedFilters.push({ type: 'inactivity', inactiveMonths: inactiveMonthsValue });
    }
    
    if (hasMaxInactivityFilter) {
      const maxDeadDate = new Date(Date.now() - (maxInactiveMonthsValue + 1) * 30 * 24 * 60 * 60 * 1000);
      conditions.push(`item_last_activity_date >= $${paramIndex}`);
      params.push(maxDeadDate);
      paramIndex++;
      appliedFilters.push({ type: 'maxInactivity', maxInactiveMonths: maxInactiveMonthsValue });
    }
    
    if (hasCreatedYearsFilter) {
      const oldDate = new Date(Date.now() - createdYearsValue * 365 * 24 * 60 * 60 * 1000);
      conditions.push(`item_created_date <= $${paramIndex}`);
      params.push(oldDate);
      paramIndex++;
      appliedFilters.push({ type: 'createdYears', createdYears: createdYearsValue });
    }
    
    if (hasMaxCreatedYearsFilter) {
      const maxOldDate = new Date(Date.now() - (maxCreatedYearsValue + 1) * 365 * 24 * 60 * 60 * 1000);
      conditions.push(`item_created_date >= $${paramIndex}`);
      params.push(maxOldDate);
      paramIndex++;
      appliedFilters.push({ type: 'maxCreatedYears', maxCreatedYears: maxCreatedYearsValue });
    }

    if (hasCreatedMonthsFilter) {
      const oldDate = new Date(Date.now() - createdMonthsValue * 30 * 24 * 60 * 60 * 1000);
      conditions.push(`item_created_date <= $${paramIndex}`);
      params.push(oldDate);
      paramIndex++;
      appliedFilters.push({ type: 'createdMonths', createdMonths: createdMonthsValue });
    }
    
    if (hasMaxCreatedMonthsFilter) {
      const maxOldDate = new Date(Date.now() - maxCreatedMonthsValue * 30 * 24 * 60 * 60 * 1000);
      conditions.push(`item_created_date >= $${paramIndex}`);
      params.push(maxOldDate);
      paramIndex++;
      appliedFilters.push({ type: 'maxCreatedMonths', maxCreatedMonths: maxCreatedMonthsValue });
    }

    // Determine if we need to join with barcodesearch table
    const needsSubjectJoin = hasSubjectFilter;
    
    // Construct the full query with conditional JOIN and DISTINCT to avoid duplicates
    let fromClause, selectClause;
    
    if (needsSubjectJoin) {
      // Use aliases and join with barcodesearch table
      selectClause = `
        SELECT DISTINCT bd.*,
          EXTRACT(EPOCH FROM (NOW() - bd.item_created_date)) / (24 * 60 * 60) as time_frame,
          CASE 
            WHEN EXTRACT(EPOCH FROM (NOW() - bd.item_created_date)) / (365.25 * 24 * 60 * 60) > 0 
            THEN COALESCE(bd.item_legacy_total_charges, 0) / (EXTRACT(EPOCH FROM (NOW() - bd.item_created_date)) / (365.25 * 24 * 60 * 60))
            ELSE COALESCE(bd.item_legacy_total_charges, 0)
          END as average_annual_turnover
      `;
      fromClause = `FROM ${TABLE} bd LEFT JOIN ${BARCODE_TABLE} bs ON bd.item_barcode = bs.item_barcode`;
      
      // Update conditions to use table aliases
      conditions = conditions.map(condition => {
        if (condition.includes('item_') && !condition.includes('bd.') && !condition.includes('bs.')) {
          return condition.replace(/item_/g, 'bd.item_');
        }
        if (condition.includes('catalog_') && !condition.includes('bd.') && !condition.includes('bs.')) {
          return condition.replace(/catalog_/g, 'bd.catalog_');
        }
        return condition;
      });
    } else {
      // Original query without join
      selectClause = `
        SELECT *,
          EXTRACT(EPOCH FROM (NOW() - item_created_date)) / (24 * 60 * 60) as time_frame,
          CASE 
            WHEN EXTRACT(EPOCH FROM (NOW() - item_created_date)) / (365.25 * 24 * 60 * 60) > 0 
            THEN COALESCE(item_legacy_total_charges, 0) / (EXTRACT(EPOCH FROM (NOW() - item_created_date)) / (365.25 * 24 * 60 * 60))
            ELSE COALESCE(item_legacy_total_charges, 0)
          END as average_annual_turnover
      `;
      fromClause = `FROM ${TABLE}`;
    }

    // Add date sanity check - use proper table reference
    if (needsSubjectJoin) {
      conditions.push("bd.item_created_date >= '1970-01-01'");
      conditions.push("bd.item_last_activity_date >= '1970-01-01'");
    } else {
      conditions.push("item_created_date >= '1970-01-01'");
      conditions.push("item_last_activity_date >= '1970-01-01'");
    }

    // Add DOA filter if provided
    if (hasDoaFilter) {
      conditions.push(`${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges < 2`);
      appliedFilters.push({ type: 'doa', doa: doaValue });
    }

    // Exclude entries with overly long subject fields (more than 50 characters) when subject filtering is used
    if (hasSubjectFilter) {
      conditions.push(`(bs.subject IS NULL OR LENGTH(bs.subject) <= 50)`);
    }

    const query = `
      ${selectClause}
      ${fromClause}
      ${conditions.length > 0 ? 'WHERE ' + conditions.join(' AND ') : ''}
      ORDER BY ${needsSubjectJoin ? 'bd.' : ''}item_created_date DESC
      LIMIT 5000
    `;

    const result = await pool.query(query, params);

    // Convert numeric strings to proper numbers
    const processedRows = result.rows.map(row => ({
      ...row,
      time_frame: parseFloat(row.time_frame) || 0,
      average_annual_turnover: parseFloat(row.average_annual_turnover) || 0
    }));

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

    // Construct response using processed rows
    const response = {
      totalItems: totalItems,
      isLimited: totalItems === 5000,
      limitMessage: totalItems === 5000 ? 'Results limited to 5000 items. Use more specific filters to see all matching items.' : null,
      onLoanItems: {
        count: onLoanItems.length,
        percentage: onLoanPercentage,
        items: processedRows.filter(item => item.item_status === 'ON-LOAN')
      },
      missingItems: {
        count: missingItems.length,
        percentage: missingPercentage,
        items: processedRows.filter(item => item.item_status === 'MISSING')
      },
      lostAssumedItems: {
        count: lostAssumedItems.length,
        percentage: lostAssumedPercentage,
        items: processedRows.filter(item => item.item_status === 'LOST-ASSUM')
      },
      availableItems: {
        count: availableItems.length,
        percentage: availablePercentage,
        items: processedRows.filter(item => 
          item.item_status !== 'ON-LOAN' && 
          item.item_status !== 'MISSING' && 
          item.item_status !== 'LOST-ASSUM'
        )
      },
      criteria: { 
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
          createdMonths: hasCreatedMonthsFilter ? createdMonthsValue : null,
          maxCreatedMonths: hasMaxCreatedMonthsFilter ? maxCreatedMonthsValue : null,
          doa: hasDoaFilter ? doaValue : null,
          author: hasAuthorFilter ? author : null,
          title: hasTitleFilter ? title : null,
          subject: hasSubjectFilter ? subject : null
        }
      }
    };
    
    res.status(200).json(response);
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
}
