const express = require('express');
const router = express.Router();

module.exports = function(pool, TABLES, cache) {
  // GET /api/resultsaggregated
  router.get('/', async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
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
      const { libraryCode, collectionCode, bisac: bisacParam, geography: geographyParam, dei: deiParam, status: statusParam, minCharges, maxCharges, inactiveMonths, maxInactiveMonths, createdYears, maxCreatedYears, createdMonths, maxCreatedMonths, doa, author, title, subject, verbose, limit, top } = req.query;
      
      const TABLE = TABLES.SEARCHTABLE;
      const BARCODE_TABLE = 'barcodesearch';
      const allowedTopLimits = [10, 20, 100];
      const requestedTopLimit = limit ?? top;
      const parsedTopLimit = requestedTopLimit === undefined || requestedTopLimit === null || requestedTopLimit === ''
        ? 20
        : Number(requestedTopLimit);

      if (requestedTopLimit !== undefined && requestedTopLimit !== null && requestedTopLimit !== '' && (!Number.isInteger(parsedTopLimit) || !allowedTopLimits.includes(parsedTopLimit))) {
        return res.status(400).json({
          error: 'Invalid top limit',
          validOptions: allowedTopLimits,
          provided: requestedTopLimit,
          examples: [
            '/resultsaggregated?limit=10',
            '/resultsaggregated?limit=20',
            '/resultsaggregated?limit=100'
          ]
        });
      }

      const topLimit = allowedTopLimits.includes(parsedTopLimit) ? parsedTopLimit : 20;

      const minChargesValue = minCharges ? parseInt(minCharges, 10) : null;
      const maxChargesValue = maxCharges ? parseInt(maxCharges, 10) : null;
      const inactiveMonthsValue = inactiveMonths ? parseInt(inactiveMonths, 10) : null;
      const maxInactiveMonthsValue = maxInactiveMonths ? parseInt(maxInactiveMonths, 10) : null;
      const createdYearsValue = createdYears ? parseInt(createdYears, 10) : null;
      const maxCreatedYearsValue = maxCreatedYears ? parseInt(maxCreatedYears, 10) : null;
      const createdMonthsValue = createdMonths ? parseInt(createdMonths, 10) : null;
      const maxCreatedMonthsValue = maxCreatedMonths ? parseInt(maxCreatedMonths, 10) : null;
      const doaValue = doa === 'true' || doa === '1';
      const isVerbose = verbose === 'true' || verbose === '1';
      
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
      const hasBisacFilter = bisacParam && bisacParam.trim().length > 0;
      const hasGeographyFilter = geographyParam && geographyParam.trim().length > 0;
      const deiValues = deiParam
        ? deiParam.split(',').map(value => value.trim()).filter(Boolean)
        : [];
      const hasDeiFilter = deiValues.length > 0;

      let conditions = [];
      let params = [];
      let paramIndex = 1;
      let appliedFilters = [];

      if (statusParam) {
        const statuses = statusParam.split(',').map(s => s.trim().toLowerCase());
        
        const statusMap = {
          'missing': 'MISSING',
          'lost': 'LOST-ASSUM',
          'claimed': 'LOST-CLAIM',
          'intransit': 'INTRANSIT',
          'on-loan': 'ON-LOAN',
          'holds': 'HOLDS'
        };
        const validStatuses = [...Object.keys(statusMap), 'available'];
        const invalidStatuses = statuses.filter(s => !validStatuses.includes(s));
        
        if (invalidStatuses.length > 0) {
          return res.status(400).json({
            error: 'Invalid status parameter(s)',
            validOptions: validStatuses,
            invalidProvided: invalidStatuses,
            examples: [
              '/resultsaggregated?status=missing',
              '/resultsaggregated?status=lost,claimed',
              '/resultsaggregated?status=on-loan,available'
            ]
          });
        }
        
        const availableRequested = statuses.includes('available');
        const otherStatuses = statuses.filter(s => s !== 'available');
        const otherDatabaseStatuses = otherStatuses.map(s => statusMap[s]);
        const excludedStatuses = Object.values(statusMap);
        
        if (availableRequested && otherDatabaseStatuses.length === 0) {
          const placeholders = excludedStatuses.map((_, i) => `$${paramIndex + i}`);
          conditions.push(`item_status NOT IN (${placeholders.join(', ')})`);
          params.push(...excludedStatuses);
          paramIndex += excludedStatuses.length;
        } else if (availableRequested && otherDatabaseStatuses.length > 0) {
          const inPlaceholders = otherDatabaseStatuses.map((_, i) => `$${paramIndex + i}`);
          paramIndex += otherDatabaseStatuses.length;
          const notInPlaceholders = excludedStatuses.map((_, i) => `$${paramIndex + i}`);
          conditions.push(`(item_status IN (${inPlaceholders.join(', ')}) OR item_status NOT IN (${notInPlaceholders.join(', ')}))`);
          params.push(...otherDatabaseStatuses, ...excludedStatuses);
          paramIndex += excludedStatuses.length;
        } else if (otherDatabaseStatuses.length === 1) {
          conditions.push(`item_status = $${paramIndex}`);
          params.push(otherDatabaseStatuses[0]);
          paramIndex++;
        } else {
          const statusPlaceholders = otherDatabaseStatuses.map((_, i) => `$${paramIndex + i}`);
          conditions.push(`item_status IN (${statusPlaceholders.join(', ')})`);
          params.push(...otherDatabaseStatuses);
          paramIndex += otherDatabaseStatuses.length;
        }
      }
      
      if (libraryCode) {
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

      if (hasAuthorFilter) {
        const authorWords = author.trim().split(/\s+/);
        let authorConditions = [];
        
        authorWords.forEach((word) => {
          authorConditions.push(`catalog_author ILIKE $${paramIndex}`);
          params.push(`%${word}%`);
          paramIndex++;
        });
        
        conditions.push(`(${authorConditions.join(' AND ')})`);
        appliedFilters.push({ type: 'author', author: author });
      }

      if (hasTitleFilter) {
        conditions.push(`catalog_title ILIKE $${paramIndex}`);
        params.push(`%${title}%`);
        paramIndex++;
        appliedFilters.push({ type: 'title', title: title });
      }

      if (hasSubjectFilter) {
        conditions.push(`bs.subject ILIKE $${paramIndex}`);
        params.push(`%${subject}%`);
        paramIndex++;
        appliedFilters.push({ type: 'subject', subject: subject });
      }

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

      const needsSubjectJoin = hasSubjectFilter;
      
      let fromClause, selectClause, groupByClause, orderByClause;
      
      if (needsSubjectJoin) {
        selectClause = `
          SELECT 
            bd.catalog_title,
            MIN(bd.catalog_author) as catalog_author,
            (array_agg(bd.item_barcode ORDER BY bd.item_created_date ASC))[1] as item_barcode,
            CASE WHEN COUNT(DISTINCT bd.item_library_code) = 1 THEN MIN(bd.item_library_code) ELSE 'MULTIPLE' END as item_library_code,
            MIN(bd.item_call_number) as item_call_number,
            CASE WHEN COUNT(DISTINCT bd.item_collection) = 1 THEN MIN(bd.item_collection) ELSE 'MULTIPLE' END as item_collection,
            MIN(bd.item_type) as item_type,
            CASE WHEN COUNT(DISTINCT bd.item_status) = 1 THEN MIN(bd.item_status) ELSE 'MIXED' END as item_status,
            MIN(bd.item_category1) as item_category1,
            MIN(bd.item_category2) as item_category2,
            MIN(bd.item_category3) as item_category3,
            MIN(bd.item_category4) as item_category4,
            MIN(bd.item_category5) as item_category5,
            MIN(bd.item_created_date) as item_created_date,
            MAX(bd.item_last_activity_date) as item_last_activity_date,
            SUM(bd.item_legacy_total_charges) as item_legacy_total_charges,
            SUM(bd.item_price) as item_price,
            CASE WHEN COUNT(DISTINCT bd.bisac) = 1 THEN MIN(bd.bisac) ELSE 'MULTIPLE' END as bisac,
            CASE WHEN COUNT(DISTINCT bd.geography) = 1 THEN MIN(bd.geography) ELSE 'MULTIPLE' END as geography,
            EXTRACT(EPOCH FROM (NOW() - MIN(bd.item_created_date))) / (24 * 60 * 60) as time_frame,
            CASE 
              WHEN EXTRACT(EPOCH FROM (NOW() - MIN(bd.item_created_date))) / (365.25 * 24 * 60 * 60) > 0 
              THEN COALESCE(SUM(bd.item_legacy_total_charges), 0) / (EXTRACT(EPOCH FROM (NOW() - MIN(bd.item_created_date))) / (365.25 * 24 * 60 * 60))
              ELSE COALESCE(SUM(bd.item_legacy_total_charges), 0)
            END as average_annual_turnover,
            COUNT(*) as copy_count
        `;
        fromClause = `FROM ${TABLE} bd LEFT JOIN ${BARCODE_TABLE} bs ON bd.item_barcode = bs.item_barcode`;
        groupByClause = `GROUP BY bd.catalog_title, bd.catalog_author`;
        orderByClause = `ORDER BY SUM(bd.item_legacy_total_charges) DESC`;
        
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
        selectClause = `
          SELECT 
            catalog_title,
            MIN(catalog_author) as catalog_author,
            (array_agg(item_barcode ORDER BY item_created_date ASC))[1] as item_barcode,
            CASE WHEN COUNT(DISTINCT item_library_code) = 1 THEN MIN(item_library_code) ELSE 'MULTIPLE' END as item_library_code,
            MIN(item_call_number) as item_call_number,
            CASE WHEN COUNT(DISTINCT item_collection) = 1 THEN MIN(item_collection) ELSE 'MULTIPLE' END as item_collection,
            MIN(item_type) as item_type,
            CASE WHEN COUNT(DISTINCT item_status) = 1 THEN MIN(item_status) ELSE 'MIXED' END as item_status,
            MIN(item_category1) as item_category1,
            MIN(item_category2) as item_category2,
            MIN(item_category3) as item_category3,
            MIN(item_category4) as item_category4,
            MIN(item_category5) as item_category5,
            MIN(item_created_date) as item_created_date,
            MAX(item_last_activity_date) as item_last_activity_date,
            SUM(item_legacy_total_charges) as item_legacy_total_charges,
            SUM(item_price) as item_price,
            CASE WHEN COUNT(DISTINCT bisac) = 1 THEN MIN(bisac) ELSE 'MULTIPLE' END as bisac,
            CASE WHEN COUNT(DISTINCT geography) = 1 THEN MIN(geography) ELSE 'MULTIPLE' END as geography,
            EXTRACT(EPOCH FROM (NOW() - MIN(item_created_date))) / (24 * 60 * 60) as time_frame,
            CASE 
              WHEN EXTRACT(EPOCH FROM (NOW() - MIN(item_created_date))) / (365.25 * 24 * 60 * 60) > 0 
              THEN COALESCE(SUM(item_legacy_total_charges), 0) / (EXTRACT(EPOCH FROM (NOW() - MIN(item_created_date))) / (365.25 * 24 * 60 * 60))
              ELSE COALESCE(SUM(item_legacy_total_charges), 0)
            END as average_annual_turnover,
            COUNT(*) as copy_count
        `;
        fromClause = `FROM ${TABLE}`;
        groupByClause = `GROUP BY catalog_title, catalog_author`;
        orderByClause = `ORDER BY SUM(item_legacy_total_charges) DESC`;
      }

      if (hasBisacFilter) {
        if (bisacParam.includes(',')) {
          const bisacCodes = bisacParam.split(',').map(code => code.trim());
          const bisacPlaceholders = bisacCodes.map((_, index) => `$${paramIndex + index}`).join(', ');
          conditions.push(`${needsSubjectJoin ? 'bd.' : ''}bisac IN (${bisacPlaceholders})`);
          params.push(...bisacCodes);
          paramIndex += bisacCodes.length;
        } else {
          conditions.push(`${needsSubjectJoin ? 'bd.' : ''}bisac ILIKE $${paramIndex}`);
          params.push(`%${bisacParam}%`);
          paramIndex++;
        }
        appliedFilters.push({ type: 'bisac', bisac: bisacParam });
      }

      if (hasGeographyFilter) {
        if (geographyParam.includes(',')) {
          const geographyCodes = geographyParam.split(',').map(code => code.trim());
          const geographyPlaceholders = geographyCodes.map((_, index) => `$${paramIndex + index}`).join(', ');
          conditions.push(`${needsSubjectJoin ? 'bd.' : ''}geography IN (${geographyPlaceholders})`);
          params.push(...geographyCodes);
          paramIndex += geographyCodes.length;
        } else {
          conditions.push(`${needsSubjectJoin ? 'bd.' : ''}geography ILIKE $${paramIndex}`);
          params.push(`%${geographyParam}%`);
          paramIndex++;
        }
        appliedFilters.push({ type: 'geography', geography: geographyParam });
      }

      if (hasDeiFilter) {
        if (deiValues.length === 1) {
          conditions.push(`EXISTS (SELECT 1 FROM dei_books db_filter WHERE db_filter.barcode = ${needsSubjectJoin ? 'bd.' : ''}item_barcode AND db_filter.dei_category ILIKE $${paramIndex})`);
          params.push(`%${deiValues[0]}%`);
          paramIndex++;
        } else {
          const deiPlaceholders = deiValues.map((_, index) => `$${paramIndex + index}`).join(', ');
          conditions.push(`EXISTS (SELECT 1 FROM dei_books db_filter WHERE db_filter.barcode = ${needsSubjectJoin ? 'bd.' : ''}item_barcode AND db_filter.dei_category IN (${deiPlaceholders}))`);
          params.push(...deiValues);
          paramIndex += deiValues.length;
        }
        appliedFilters.push({ type: 'dei', dei: deiValues });
      }

      if (needsSubjectJoin) {
        conditions.push("bd.item_created_date >= '1970-01-01'");
        conditions.push("bd.item_last_activity_date >= '1970-01-01'");
      } else {
        conditions.push("item_created_date >= '1970-01-01'");
        conditions.push("item_last_activity_date >= '1970-01-01'");
      }

      if (hasDoaFilter) {
        conditions.push(`${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges < 2`);
        appliedFilters.push({ type: 'doa', doa: doaValue });
      }

      if (hasSubjectFilter) {
        conditions.push(`(bs.subject IS NULL OR LENGTH(bs.subject) <= 50)`);
      }

      let query, queryParams, result;

      if (isVerbose) {
        // Verbose mode: rank the top N titles by total charges, then return all individual
        // items belonging to those titles. Params are duplicated because the same conditions
        // are applied in both the ranking CTE and the outer item SELECT.
        const paramCount = params.length;

        // For the non-subject-join path the outer SELECT uses alias 't' joined to CTE 'tr'
        // which also exposes catalog_title/catalog_author. Qualify unaliased column refs with
        // 't.' so PostgreSQL can resolve them unambiguously.
        const qualifiedConditions = needsSubjectJoin
          ? conditions
          : conditions.map(cond => {
              if (cond.includes('bd.') || cond.includes('bs.') || cond.includes('tr.') || cond.includes('t.')) return cond;
              return cond
                .replace(/\bcatalog_/g, 't.catalog_')
                .replace(/\bitem_/g, 't.item_')
                .replace(/\bbisac\b/g, 't.bisac')
                .replace(/\bgeography\b/g, 't.geography');
            });

        const shiftedConditions = qualifiedConditions.map(cond =>
          cond.replace(/\$(\d+)/g, (_, n) => `$${parseInt(n) + paramCount}`)
        );
        const verboseParams = [...params, ...params];

        if (needsSubjectJoin) {
          query = `
            WITH title_ranking AS (
              SELECT bd.catalog_title, bd.catalog_author, SUM(bd.item_legacy_total_charges) AS title_total_charges
              FROM ${TABLE} bd LEFT JOIN ${BARCODE_TABLE} bs ON bd.item_barcode = bs.item_barcode
              ${conditions.length > 0 ? 'WHERE ' + conditions.join(' AND ') : ''}
              GROUP BY bd.catalog_title, bd.catalog_author
              ORDER BY title_total_charges DESC
              LIMIT ${topLimit}
            )
            SELECT bd.*,
              tr.title_total_charges,
              (SELECT i.bib_marc_isbn FROM isbndata i WHERE i.item_barcode = bd.item_barcode LIMIT 1) AS isbn,
              EXTRACT(EPOCH FROM (NOW() - bd.item_created_date)) / (24 * 60 * 60) AS time_frame,
              CASE
                WHEN EXTRACT(EPOCH FROM (NOW() - bd.item_created_date)) / (365.25 * 24 * 60 * 60) > 0
                THEN COALESCE(bd.item_legacy_total_charges, 0) / (EXTRACT(EPOCH FROM (NOW() - bd.item_created_date)) / (365.25 * 24 * 60 * 60))
                ELSE COALESCE(bd.item_legacy_total_charges, 0)
              END AS average_annual_turnover
            FROM ${TABLE} bd
            LEFT JOIN ${BARCODE_TABLE} bs ON bd.item_barcode = bs.item_barcode
            INNER JOIN title_ranking tr ON bd.catalog_title = tr.catalog_title AND bd.catalog_author = tr.catalog_author
            ${shiftedConditions.length > 0 ? 'WHERE ' + shiftedConditions.join(' AND ') : ''}
            ORDER BY tr.title_total_charges DESC, bd.catalog_title, bd.catalog_author, bd.item_created_date ASC
          `;
        } else {
          query = `
            WITH title_ranking AS (
              SELECT catalog_title, catalog_author, SUM(item_legacy_total_charges) AS title_total_charges
              FROM ${TABLE}
              ${conditions.length > 0 ? 'WHERE ' + conditions.join(' AND ') : ''}
              GROUP BY catalog_title, catalog_author
              ORDER BY title_total_charges DESC
              LIMIT ${topLimit}
            )
            SELECT t.*,
              tr.title_total_charges,
              (SELECT i.bib_marc_isbn FROM isbndata i WHERE i.item_barcode = t.item_barcode LIMIT 1) AS isbn,
              EXTRACT(EPOCH FROM (NOW() - t.item_created_date)) / (24 * 60 * 60) AS time_frame,
              CASE
                WHEN EXTRACT(EPOCH FROM (NOW() - t.item_created_date)) / (365.25 * 24 * 60 * 60) > 0
                THEN COALESCE(t.item_legacy_total_charges, 0) / (EXTRACT(EPOCH FROM (NOW() - t.item_created_date)) / (365.25 * 24 * 60 * 60))
                ELSE COALESCE(t.item_legacy_total_charges, 0)
              END AS average_annual_turnover
            FROM ${TABLE} t
            INNER JOIN title_ranking tr ON t.catalog_title = tr.catalog_title AND t.catalog_author = tr.catalog_author
            ${shiftedConditions.length > 0 ? 'WHERE ' + shiftedConditions.join(' AND ') : ''}
            ORDER BY tr.title_total_charges DESC, t.catalog_title, t.catalog_author, t.item_created_date ASC
          `;
        }
        queryParams = verboseParams;
      } else {
        query = `
          WITH aggregated AS (
            ${selectClause}
            ${fromClause}
            ${conditions.length > 0 ? 'WHERE ' + conditions.join(' AND ') : ''}
            ${groupByClause}
            ${orderByClause}
            LIMIT ${topLimit}
          )
          SELECT aggregated.*,
            (SELECT i.bib_marc_isbn FROM isbndata i WHERE i.item_barcode = aggregated.item_barcode LIMIT 1) as isbn
          FROM aggregated
        `;
        queryParams = params;
      }

      result = await pool.query(query, queryParams);

      if (isVerbose) {
        const processedRows = result.rows.map(row => ({
          ...row,
          time_frame: parseFloat(row.time_frame) || 0,
          average_annual_turnover: parseFloat(row.average_annual_turnover) || 0,
          title_total_charges: parseFloat(row.title_total_charges) || 0
        }));

        // Group individual items by title, preserving descending total_charges order from SQL
        const titleMap = new Map();
        processedRows.forEach(row => {
          const titleKey = `${row.catalog_title}||${row.catalog_author}`;
          if (!titleMap.has(titleKey)) {
            titleMap.set(titleKey, {
              catalog_title: row.catalog_title,
              catalog_author: row.catalog_author,
              title_total_charges: row.title_total_charges,
              items: []
            });
          }
          titleMap.get(titleKey).items.push(row);
        });

        const titles = Array.from(titleMap.values()).map(titleGroup => ({
          ...titleGroup,
          copy_count: titleGroup.items.length,
          on_loan_count: titleGroup.items.filter(i => i.item_status === 'ON-LOAN').length,
          missing_count: titleGroup.items.filter(i => i.item_status === 'MISSING').length,
          lost_assumed_count: titleGroup.items.filter(i => i.item_status === 'LOST-ASSUM').length,
          available_count: titleGroup.items.filter(i =>
            i.item_status !== 'ON-LOAN' &&
            i.item_status !== 'MISSING' &&
            i.item_status !== 'LOST-ASSUM'
          ).length
        }));

        const response = {
          totalTitles: titles.length,
          totalItems: processedRows.length,
          isLimited: titles.length === topLimit,
          limitMessage: titles.length === topLimit ? `Showing all copies for the top ${topLimit} titles. Use more specific filters to narrow results.` : null,
          titles,
          criteria: {
            verbose: true,
            limit: topLimit,
            appliedFilters,
            libraryCode,
            collectionCode,
            status: statusParam,
            author: hasAuthorFilter ? author : null,
            title: hasTitleFilter ? title : null,
            subject: hasSubjectFilter ? subject : null,
            bisac: hasBisacFilter ? bisacParam : null,
            geography: hasGeographyFilter ? geographyParam : null,
            dei: hasDeiFilter ? deiValues : null,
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
              subject: hasSubjectFilter ? subject : null,
              bisac: hasBisacFilter ? bisacParam : null,
              geography: hasGeographyFilter ? geographyParam : null,
              dei: hasDeiFilter ? deiValues : null
            }
          }
        };

        res.status(200).json(response);
      } else {
        const processedRows = result.rows.map(row => ({
          ...row,
          time_frame: parseFloat(row.time_frame) || 0,
          average_annual_turnover: parseFloat(row.average_annual_turnover) || 0,
          copy_count: parseInt(row.copy_count, 10) || 1
        }));

        const onLoanItems = result.rows.filter(item => item.item_status === 'ON-LOAN');
        const missingItems = result.rows.filter(item => item.item_status === 'MISSING');
        const lostAssumedItems = result.rows.filter(item => item.item_status === 'LOST-ASSUM');
        const availableItems = result.rows.filter(item => 
          item.item_status !== 'ON-LOAN' && 
          item.item_status !== 'MISSING' && 
          item.item_status !== 'LOST-ASSUM'
        );

        const totalItems = result.rows.length;
        const onLoanPercentage = totalItems > 0 ? parseFloat(((onLoanItems.length / totalItems) * 100).toFixed(2)) : 0;
        const missingPercentage = totalItems > 0 ? parseFloat(((missingItems.length / totalItems) * 100).toFixed(2)) : 0;
        const lostAssumedPercentage = totalItems > 0 ? parseFloat(((lostAssumedItems.length / totalItems) * 100).toFixed(2)) : 0;
        const availablePercentage = totalItems > 0 ? parseFloat(((availableItems.length / totalItems) * 100).toFixed(2)) : 0;

        const response = {
          totalItems: totalItems,
          isLimited: totalItems === topLimit,
          limitMessage: totalItems === topLimit ? `Results limited to ${topLimit} title groups. Use more specific filters to see all matching items.` : null,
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
            limit: topLimit,
            appliedFilters,
            libraryCode, 
            collectionCode,
            status: statusParam,
            author: hasAuthorFilter ? author : null,
            title: hasTitleFilter ? title : null,
            subject: hasSubjectFilter ? subject : null,
            bisac: hasBisacFilter ? bisacParam : null,
            geography: hasGeographyFilter ? geographyParam : null,
            dei: hasDeiFilter ? deiValues : null,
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
              subject: hasSubjectFilter ? subject : null,
              bisac: hasBisacFilter ? bisacParam : null,
              geography: hasGeographyFilter ? geographyParam : null,
              dei: hasDeiFilter ? deiValues : null
            }
          }
        };
        
        res.status(200).json(response);
      }
    } catch (err) {
      console.error('PostgreSQL error details:', err);
      
      res.status(500).json({
        error: 'An error occurred while querying the database.',
        details: err.message,
        code: err.code || 'UNKNOWN'
      });
    }
  });

  return router;
};
