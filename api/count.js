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
    
    // Determine if we need to join with barcodesearch table early
    const needsSubjectJoin = hasSubjectFilter;
    
    // Build base conditions without excluding any statuses
    let baseConditions = [];
    let params = [];
    let paramIndex = 1;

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
      baseConditions.push(`(${authorConditions.join(' AND ')})`);
    }

    // Handle title filtering
    if (hasTitleFilter) {
      baseConditions.push(`catalog_title ILIKE $${paramIndex}`);
      params.push(`%${title}%`);
      paramIndex++;
    }
    
    // Handle subject filtering
    if (hasSubjectFilter) {
      baseConditions.push(`bs.subject ILIKE $${paramIndex}`);
      params.push(`%${subject}%`);
      paramIndex++;
    }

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
      params.push(minChargesValue);
      paramIndex++;
    }
    
    if (hasMaxChargesFilter) {
      baseConditions.push(`item_legacy_total_charges <= $${paramIndex}`);
      params.push(maxChargesValue);
      paramIndex++;
    }

    if (hasInactivityFilter) {
      const deadDate = new Date(Date.now() - inactiveMonthsValue * 30 * 24 * 60 * 60 * 1000);
      baseConditions.push(`item_last_activity_date <= $${paramIndex}`);
      params.push(deadDate);
      paramIndex++;
    }
    
    if (hasMaxInactivityFilter) {
      baseConditions.push(`EXTRACT(MONTH FROM AGE(NOW(), ${needsSubjectJoin ? 'bd.' : ''}item_last_activity_date)) + 12 * EXTRACT(YEAR FROM AGE(NOW(), ${needsSubjectJoin ? 'bd.' : ''}item_last_activity_date)) <= $${paramIndex}`);
      params.push(maxInactiveMonthsValue);
      paramIndex++;
    }
    
    if (hasCreatedYearsFilter) {
      const oldDate = new Date(Date.now() - createdYearsValue * 365 * 24 * 60 * 60 * 1000);
      baseConditions.push(`item_created_date <= $${paramIndex}`);
      params.push(oldDate);
      paramIndex++;
    }
    
    if (hasMaxCreatedYearsFilter) {
      baseConditions.push(`FLOOR(EXTRACT(EPOCH FROM (NOW() - ${needsSubjectJoin ? 'bd.' : ''}item_created_date)) / (365.25 * 24 * 60 * 60)) <= $${paramIndex}`);
      params.push(maxCreatedYearsValue);
      paramIndex++;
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

    // Update conditions to use table aliases when joining
    if (needsSubjectJoin) {
      baseConditions = baseConditions.map(condition => {
        if (condition.includes('item_') && !condition.includes('bd.') && !condition.includes('bs.')) {
          return condition.replace(/item_/g, 'bd.item_');
        }
        if (condition.includes('catalog_') && !condition.includes('bd.') && !condition.includes('bs.')) {
          return condition.replace(/catalog_/g, 'bd.catalog_');
        }
        return condition;
      });
    }

    // Create FROM clause based on whether we need subject join
    let fromClause;
    if (needsSubjectJoin) {
      fromClause = `FROM ${TABLE} bd LEFT JOIN ${BARCODE_TABLE} bs ON bd.item_barcode = bs.item_barcode`;
    } else {
      fromClause = `FROM ${TABLE}`;
    }

    // Create WHERE clause for the base query
    const whereClause = baseConditions.length > 0 ? `WHERE ${baseConditions.join(' AND ')}` : '';
    
    // Build description for logging
    let logDescription = 'Counting items';
    if (statusParam) logDescription += ` for status(es): ${statusParam}`;
    if (hasAnyFilter) {
      const appliedFilters = [];
      if (hasMinChargesFilter) appliedFilters.push(`minCharges: ${minChargesValue}`);
      if (hasMaxChargesFilter) appliedFilters.push(`maxCharges: ${maxChargesValue}`);
      if (hasInactivityFilter) appliedFilters.push(`inactive for ${inactiveMonthsValue} months`);
      if (hasMaxInactivityFilter) appliedFilters.push(`max inactive for ${maxInactiveMonthsValue} months`);
      if (hasCreatedYearsFilter) appliedFilters.push(`older than ${createdYearsValue} years`);
      if (hasMaxCreatedYearsFilter) appliedFilters.push(`max older than ${maxCreatedYearsValue} years`);
      if (hasDoaFilter) appliedFilters.push(`dead on arrival (never borrowed)`);
      if (hasAuthorFilter) appliedFilters.push(`author: ${author}`);
      if (hasTitleFilter) appliedFilters.push(`title: ${title}`);
      if (hasSubjectFilter) appliedFilters.push(`subject: ${subject}`);
      logDescription += ` with filters: ${appliedFilters.join(', ')}`;
    }
    if (libraryCode) logDescription += ` for library: ${libraryCode}`;
    if (collectionCode) logDescription += ` and collection: ${collectionCode}`;
    console.log(logDescription);

    // First query: Get total count of all items
    const totalQuery = `
      SELECT COUNT(${needsSubjectJoin ? 'DISTINCT bd.item_barcode' : '*'}) AS total_count 
      ${fromClause}
      ${whereClause}
    `;
    
    // Second query: Get count of only ON-LOAN items
    const onLoanQuery = `
      SELECT COUNT(${needsSubjectJoin ? 'DISTINCT bd.item_barcode' : '*'}) AS on_loan_count 
      ${fromClause}
      ${whereClause ? whereClause + ' AND ' : 'WHERE '} ${needsSubjectJoin ? 'bd.' : ''}item_status = 'ON-LOAN'
    `;

    // Third query: Get count of missing items
    const missingQuery = `
      SELECT COUNT(${needsSubjectJoin ? 'DISTINCT bd.item_barcode' : '*'}) AS missing_count 
      ${fromClause}
      ${whereClause ? whereClause + ' AND ' : 'WHERE '} ${needsSubjectJoin ? 'bd.' : ''}item_status = 'MISSING'
    `;

    // Fourth query: Get count of lost-assumed items
    const lostAssumedQuery = `
      SELECT COUNT(${needsSubjectJoin ? 'DISTINCT bd.item_barcode' : '*'}) AS lost_assumed_count 
      ${fromClause}
      ${whereClause ? whereClause + ' AND ' : 'WHERE '} ${needsSubjectJoin ? 'bd.' : ''}item_status = 'LOST-ASSUM'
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

    // Return counts as a JSON object
    res.status(200).json(response);
  } catch (err) {
    console.error('PostgreSQL error:', err);
    res.status(500).json({
      error: 'An error occurred while counting items.',
      details: err.message,
      code: err.code || 'UNKNOWN',
    });
  }
}