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
    
    // Transfer-style filtering parameters
    const minChargesValue = minCharges ? parseInt(minCharges, 10) : null;
    const maxChargesValue = maxCharges ? parseInt(maxCharges, 10) : null;
    const inactiveMonthsValue = inactiveMonths ? parseInt(inactiveMonths, 10) : null;
    const maxInactiveMonthsValue = maxInactiveMonths ? parseInt(maxInactiveMonths, 10) : null;
    const createdYearsValue = createdYears ? parseInt(createdYears, 10) : null;
    const maxCreatedYearsValue = maxCreatedYears ? parseInt(maxCreatedYears, 10) : null;
    const doaValue = doa === 'true' || doa === '1';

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

    // Handle author filtering
    if (author && author.trim().length > 0) {
      // Split the author name into individual words for more flexible matching
      const authorWords = author.trim().split(/\s+/);
      let authorConditions = [];
      
      // Create a condition for each word in the author name
      authorWords.forEach((word) => {
        authorConditions.push(`catalog_author ILIKE $${paramIndex}`);
        baseParams.push(`%${word}%`);
        paramIndex++;
      });
      
      // Add the combined author conditions to the WHERE clause
      // Each word must be present in the author field
      baseConditions.push(`(${authorConditions.join(' AND ')})`);
    }

    // Handle title filtering
    if (title && title.trim().length > 0) {
      baseConditions.push(`catalog_title ILIKE $${paramIndex}`);
      baseParams.push(`%${title}%`);
      paramIndex++;
    }

    // Handle subject filtering
    const hasSubjectFilter = subject && subject.trim().length > 0;
    const needsSubjectJoin = hasSubjectFilter;

    if (hasSubjectFilter) {
      baseConditions.push(`bs.subject ILIKE $${paramIndex}`);
      baseParams.push(`%${subject}%`);
      paramIndex++;
    }

    // Add date sanity check - use table aliases when joining
    if (needsSubjectJoin) {
      baseConditions.push("bd.item_created_date >= '1970-01-01'");
      baseConditions.push("bd.item_last_activity_date >= '1970-01-01'");
    } else {
      baseConditions.push("item_created_date >= '1970-01-01'");
      baseConditions.push("item_last_activity_date >= '1970-01-01'");
    }

    // Add DOA filter if provided
    if (doaValue) {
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

    // Build dynamic log message
    let logMsg = 'Fetching all statistics';
    if (statusParam) logMsg += ` for status(es): ${statusParam}`;
    if (libraryCode) logMsg += ` for library: ${libraryCode}`;
    if (collectionCode) logMsg += ` and collection: ${collectionCode}`;
    if (author) logMsg += `, author: ${author}`;
    if (title) logMsg += `, title: ${title}`;
    if (minChargesValue) logMsg += `, min charges: ${minChargesValue}`;
    if (maxChargesValue) logMsg += `, max charges: ${maxChargesValue}`;
    if (inactiveMonthsValue) logMsg += `, inactive for ${inactiveMonthsValue} months`;
    if (maxInactiveMonthsValue) logMsg += `, max inactive for ${maxInactiveMonthsValue} months`;
    if (createdYearsValue) logMsg += `, older than ${createdYearsValue} years`;
    if (maxCreatedYearsValue) logMsg += `, max older than ${maxCreatedYearsValue} years`;
    if (subject) logMsg += `, subject: ${subject}`;
    
    console.log(logMsg);

    // Create separate conditions for each distribution
    // Age distribution: ignores createdYears and maxCreatedYears filters
    let ageConditions = [...baseConditions];
    let ageParams = [...baseParams];
    let ageParamIndex = paramIndex;
    
    if (minChargesValue !== null) {
      ageConditions.push(`${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges >= $${ageParamIndex}`);
      ageParams.push(minChargesValue);
      ageParamIndex++;
    }
    if (maxChargesValue !== null) {
      ageConditions.push(`${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges <= $${ageParamIndex}`);
      ageParams.push(maxChargesValue);
      ageParamIndex++;
    }
    if (inactiveMonthsValue !== null) {
      ageConditions.push(`${needsSubjectJoin ? 'bd.' : ''}item_last_activity_date <= $${ageParamIndex}`);
      ageParams.push(new Date(Date.now() - inactiveMonthsValue * 30 * 24 * 60 * 60 * 1000));
      ageParamIndex++;
    }
    if (maxInactiveMonthsValue !== null) {
      ageConditions.push(`${needsSubjectJoin ? 'bd.' : ''}item_last_activity_date >= $${ageParamIndex}`);
      ageParams.push(new Date(Date.now() - (maxInactiveMonthsValue + 1) * 30 * 24 * 60 * 60 * 1000));
      ageParamIndex++;
    }

    // Charges distribution: ignores minCharges and maxCharges filters
    let chargesConditions = [...baseConditions];
    let chargesParams = [...baseParams];
    let chargesParamIndex = paramIndex;
    
    if (createdYearsValue !== null) {
      chargesConditions.push(`${needsSubjectJoin ? 'bd.' : ''}item_created_date <= $${chargesParamIndex}`);
      chargesParams.push(new Date(Date.now() - createdYearsValue * 365 * 24 * 60 * 60 * 1000));
      chargesParamIndex++;
    }
    if (maxCreatedYearsValue !== null) {
      chargesConditions.push(`${needsSubjectJoin ? 'bd.' : ''}item_created_date >= $${chargesParamIndex}`);
      chargesParams.push(new Date(Date.now() - (maxCreatedYearsValue + 1) * 365 * 24 * 60 * 60 * 1000));
      chargesParamIndex++;
    }
    if (inactiveMonthsValue !== null) {
      chargesConditions.push(`${needsSubjectJoin ? 'bd.' : ''}item_last_activity_date <= $${chargesParamIndex}`);
      chargesParams.push(new Date(Date.now() - inactiveMonthsValue * 30 * 24 * 60 * 60 * 1000));
      chargesParamIndex++;
    }
    if (maxInactiveMonthsValue !== null) {
      chargesConditions.push(`${needsSubjectJoin ? 'bd.' : ''}item_last_activity_date >= $${chargesParamIndex}`);
      chargesParams.push(new Date(Date.now() - (maxInactiveMonthsValue + 1) * 30 * 24 * 60 * 60 * 1000));
      chargesParamIndex++;
    }

    // Inactivity distribution: ignores inactiveMonths filter but respects maxInactiveMonths
    let inactivityConditions = [...baseConditions];
    let inactivityParams = [...baseParams];
    let inactivityParamIndex = paramIndex;
    
    if (createdYearsValue !== null) {
      inactivityConditions.push(`${needsSubjectJoin ? 'bd.' : ''}item_created_date <= $${inactivityParamIndex}`);
      inactivityParams.push(new Date(Date.now() - createdYearsValue * 365 * 24 * 60 * 60 * 1000));
      inactivityParamIndex++;
    }
    if (maxCreatedYearsValue !== null) {
      inactivityConditions.push(`${needsSubjectJoin ? 'bd.' : ''}item_created_date >= $${inactivityParamIndex}`);
      inactivityParams.push(new Date(Date.now() - (maxCreatedYearsValue + 1) * 365 * 24 * 60 * 60 * 1000));
      inactivityParamIndex++;
    }
    if (minChargesValue !== null) {
      inactivityConditions.push(`${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges >= $${inactivityParamIndex}`);
      inactivityParams.push(minChargesValue);
      inactivityParamIndex++;
    }
    if (maxChargesValue !== null) {
      inactivityConditions.push(`${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges <= $${inactivityParamIndex}`);
      inactivityParams.push(maxChargesValue);
      inactivityParamIndex++;
    }
    // Apply maxInactiveMonths filter to inactivity distribution when specified
    if (maxInactiveMonthsValue !== null) {
      inactivityConditions.push(`${needsSubjectJoin ? 'bd.' : ''}item_last_activity_date >= $${inactivityParamIndex}`);
      inactivityParams.push(new Date(Date.now() - (maxInactiveMonthsValue + 1) * 30 * 24 * 60 * 60 * 1000));
      inactivityParamIndex++;
    }

    // DOA distribution: uses all filters (since it's age-based but for DOA items only)
    let doaConditions = [...baseConditions];
    let doaParams = [...baseParams];
    let doaParamIndex = paramIndex;
    
    if (createdYearsValue !== null) {
      doaConditions.push(`${needsSubjectJoin ? 'bd.' : ''}item_created_date <= $${doaParamIndex}`);
      doaParams.push(new Date(Date.now() - createdYearsValue * 365 * 24 * 60 * 60 * 1000));
      doaParamIndex++;
    }
    if (maxCreatedYearsValue !== null) {
      doaConditions.push(`${needsSubjectJoin ? 'bd.' : ''}item_created_date >= $${doaParamIndex}`);
      doaParams.push(new Date(Date.now() - (maxCreatedYearsValue + 1) * 365 * 24 * 60 * 60 * 1000));
      doaParamIndex++;
    }
    if (minChargesValue !== null) {
      doaConditions.push(`${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges >= $${doaParamIndex}`);
      doaParams.push(minChargesValue);
      doaParamIndex++;
    }
    if (maxChargesValue !== null) {
      doaConditions.push(`${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges <= $${doaParamIndex}`);
      doaParams.push(maxChargesValue);
      doaParamIndex++;
    }
    if (inactiveMonthsValue !== null) {
      doaConditions.push(`${needsSubjectJoin ? 'bd.' : ''}item_last_activity_date <= $${doaParamIndex}`);
      doaParams.push(new Date(Date.now() - inactiveMonthsValue * 30 * 24 * 60 * 60 * 1000));
      doaParamIndex++;
    }
    if (maxInactiveMonthsValue !== null) {
      doaConditions.push(`${needsSubjectJoin ? 'bd.' : ''}item_last_activity_date >= $${doaParamIndex}`);
      doaParams.push(new Date(Date.now() - (maxInactiveMonthsValue + 1) * 30 * 24 * 60 * 60 * 1000));
      doaParamIndex++;
    }

    // Build WHERE clauses
    const ageWhereClause = ageConditions.length > 0 ? 'WHERE ' + ageConditions.join(' AND ') : '';
    const chargesWhereClause = chargesConditions.length > 0 ? 'WHERE ' + chargesConditions.join(' AND ') : '';
    const inactivityWhereClause = inactivityConditions.length > 0 ? 'WHERE ' + inactivityConditions.join(' AND ') : '';
    const doaWhereClause = doaConditions.length > 0 ? 'WHERE ' + doaConditions.join(' AND ') : '';

    // Separate queries for each distribution - use DISTINCT when joining
    const ageQuery = `
      SELECT 
        FLOOR(EXTRACT(EPOCH FROM (NOW() - ${needsSubjectJoin ? 'bd.' : ''}item_created_date)) / (365.25 * 24 * 60 * 60)) as age_years,
        COUNT(${needsSubjectJoin ? 'DISTINCT bd.item_barcode' : '*'}) as frequency
      ${fromClause}
      ${ageWhereClause}
      GROUP BY FLOOR(EXTRACT(EPOCH FROM (NOW() - ${needsSubjectJoin ? 'bd.' : ''}item_created_date)) / (365.25 * 24 * 60 * 60))
      ORDER BY age_years
    `;

    const chargesQuery = `
      SELECT 
        ${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges as charges,
        COUNT(${needsSubjectJoin ? 'DISTINCT bd.item_barcode' : '*'}) as frequency
      ${fromClause}
      ${chargesWhereClause}
      GROUP BY charges
      ORDER BY charges
    `;

    const inactivityQuery = `
      SELECT 
        EXTRACT(MONTH FROM AGE(NOW(), ${needsSubjectJoin ? 'bd.' : ''}item_last_activity_date)) + 
        12 * EXTRACT(YEAR FROM AGE(NOW(), ${needsSubjectJoin ? 'bd.' : ''}item_last_activity_date)) as inactive_months,
        COUNT(${needsSubjectJoin ? 'DISTINCT bd.item_barcode' : '*'}) as frequency
      ${fromClause}
      ${inactivityWhereClause}
      GROUP BY inactive_months
      ORDER BY inactive_months
    `;

    const doaQuery = `
      SELECT 
        FLOOR(EXTRACT(EPOCH FROM (NOW() - ${needsSubjectJoin ? 'bd.' : ''}item_created_date)) / (365.25 * 24 * 60 * 60)) as age_years,
        COUNT(${needsSubjectJoin ? 'DISTINCT bd.item_barcode' : '*'}) as frequency
      ${fromClause}
      ${doaWhereClause} ${doaConditions.length > 0 ? 'AND' : 'WHERE'} ${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges < 2
      GROUP BY FLOOR(EXTRACT(EPOCH FROM (NOW() - ${needsSubjectJoin ? 'bd.' : ''}item_created_date)) / (365.25 * 24 * 60 * 60))
      ORDER BY FLOOR(EXTRACT(EPOCH FROM (NOW() - ${needsSubjectJoin ? 'bd.' : ''}item_created_date)) / (365.25 * 24 * 60 * 60))
    `;

    // Count query for total (uses all filters)
    let totalConditions = [...baseConditions];
    let totalParams = [...baseParams];
    let totalParamIndex = paramIndex;
    
    if (createdYearsValue !== null) {
      totalConditions.push(`${needsSubjectJoin ? 'bd.' : ''}item_created_date <= $${totalParamIndex}`);
      totalParams.push(new Date(Date.now() - createdYearsValue * 365 * 24 * 60 * 60 * 1000));
      totalParamIndex++;
    }
    if (maxCreatedYearsValue !== null) {
      totalConditions.push(`${needsSubjectJoin ? 'bd.' : ''}item_created_date >= $${totalParamIndex}`);
      totalParams.push(new Date(Date.now() - (maxCreatedYearsValue + 1) * 365 * 24 * 60 * 60 * 1000));
      totalParamIndex++;
    }
    if (minChargesValue !== null) {
      totalConditions.push(`${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges >= $${totalParamIndex}`);
      totalParams.push(minChargesValue);
      totalParamIndex++;
    }
    if (maxChargesValue !== null) {
      totalConditions.push(`${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges <= $${totalParamIndex}`);
      totalParams.push(maxChargesValue);
      totalParamIndex++;
    }
    if (inactiveMonthsValue !== null) {
      totalConditions.push(`${needsSubjectJoin ? 'bd.' : ''}item_last_activity_date <= $${totalParamIndex}`);
      totalParams.push(new Date(Date.now() - inactiveMonthsValue * 30 * 24 * 60 * 60 * 1000));
      totalParamIndex++;
    }
    if (maxInactiveMonthsValue !== null) {
      totalConditions.push(`${needsSubjectJoin ? 'bd.' : ''}item_last_activity_date >= $${totalParamIndex}`);
      totalParams.push(new Date(Date.now() - (maxInactiveMonthsValue + 1) * 30 * 24 * 60 * 60 * 1000));
      totalParamIndex++;
    }
    
    const totalQuery = `
      SELECT COUNT(${needsSubjectJoin ? 'DISTINCT bd.item_barcode' : '*'}) as total_count
      ${fromClause}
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
      const ageYears = parseInt(record.age_years);
      const frequency = parseInt(record.frequency);
      if (!isNaN(ageYears) && ageYears >= 0) {  // Only include valid ages
        doaAgeMap.set(ageYears, frequency);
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

    // Return response with all frequency distributions (exact match to statistics.js)
    res.status(200).json({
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
        status: statusParam,
        author: author || null,
        title: title || null,
        subject: subject || null,
        params: {
          minCharges: minChargesValue !== null ? { minCharges: minChargesValue } : null,
          maxCharges: maxChargesValue !== null ? { maxCharges: maxChargesValue } : null,
          inactiveMonths: inactiveMonthsValue !== null ? { inactiveMonths: inactiveMonthsValue } : null,
          maxInactiveMonths: maxInactiveMonthsValue !== null ? { maxInactiveMonths: maxInactiveMonthsValue } : null,
          createdYears: createdYearsValue !== null ? { createdYears: createdYearsValue } : null,
          maxCreatedYears: maxCreatedYearsValue !== null ? { maxCreatedYears: maxCreatedYearsValue } : null,
          doa: doaValue ? doaValue : null,
          author: author || null,
          title: title || null,
          subject: subject || null
        }
      }
    });

  } catch (err) {
    console.error('PostgreSQL error:', err);
    res.status(500).json({
      error: 'An error occurred while querying all statistics.',
      details: err.message,
      code: err.code || 'UNKNOWN'
    });
  }
}
