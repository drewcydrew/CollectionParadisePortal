const express = require('express');
const router = express.Router();

module.exports = function(pool, TABLES, cache) {
  // GET /api/resultsnew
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
      const { libraryCode, collectionCode, bisac: bisacParam, geography: geographyParam, status: statusParam, minCharges, maxCharges, inactiveMonths, maxInactiveMonths, createdYears, maxCreatedYears, createdMonths, maxCreatedMonths, doa, author, title, subject } = req.query;
      
      const TABLE = TABLES.SEARCHTABLE;
      const BARCODE_TABLE = 'barcodesearch';

      const minChargesValue = minCharges ? parseInt(minCharges, 10) : null;
      const maxChargesValue = maxCharges ? parseInt(maxCharges, 10) : null;
      const inactiveMonthsValue = inactiveMonths ? parseInt(inactiveMonths, 10) : null;
      const maxInactiveMonthsValue = maxInactiveMonths ? parseInt(maxInactiveMonths, 10) : null;
      const createdYearsValue = createdYears ? parseInt(createdYears, 10) : null;
      const maxCreatedYearsValue = maxCreatedYears ? parseInt(maxCreatedYears, 10) : null;
      const createdMonthsValue = createdMonths ? parseInt(createdMonths, 10) : null;
      const maxCreatedMonthsValue = maxCreatedMonths ? parseInt(maxCreatedMonths, 10) : null;
      const doaValue = doa === 'true' || doa === '1';
      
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
              '/resultsnew?status=missing',
              '/resultsnew?status=lost,claimed',
              '/resultsnew?status=on-loan,available'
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
      
      let fromClause, selectClause;
      
      if (needsSubjectJoin) {
        selectClause = `
          SELECT DISTINCT bd.*,
            (SELECT i.bib_marc_isbn FROM isbndata i WHERE i.item_barcode = bd.item_barcode LIMIT 1) as isbn,
            EXTRACT(EPOCH FROM (NOW() - bd.item_created_date)) / (24 * 60 * 60) as time_frame,
            CASE 
              WHEN EXTRACT(EPOCH FROM (NOW() - bd.item_created_date)) / (365.25 * 24 * 60 * 60) > 0 
              THEN COALESCE(bd.item_legacy_total_charges, 0) / (EXTRACT(EPOCH FROM (NOW() - bd.item_created_date)) / (365.25 * 24 * 60 * 60))
              ELSE COALESCE(bd.item_legacy_total_charges, 0)
            END as average_annual_turnover
        `;
        fromClause = `FROM ${TABLE} bd LEFT JOIN ${BARCODE_TABLE} bs ON bd.item_barcode = bs.item_barcode`;
        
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
          SELECT *,
            (SELECT i.bib_marc_isbn FROM isbndata i WHERE i.item_barcode = ${TABLE}.item_barcode LIMIT 1) as isbn,
            EXTRACT(EPOCH FROM (NOW() - item_created_date)) / (24 * 60 * 60) as time_frame,
            CASE 
              WHEN EXTRACT(EPOCH FROM (NOW() - item_created_date)) / (365.25 * 24 * 60 * 60) > 0 
              THEN COALESCE(item_legacy_total_charges, 0) / (EXTRACT(EPOCH FROM (NOW() - item_created_date)) / (365.25 * 24 * 60 * 60))
              ELSE COALESCE(item_legacy_total_charges, 0)
            END as average_annual_turnover
        `;
        fromClause = `FROM ${TABLE}`;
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

      const query = `
        ${selectClause}
        ${fromClause}
        ${conditions.length > 0 ? 'WHERE ' + conditions.join(' AND ') : ''}
        ORDER BY ${needsSubjectJoin ? 'bd.' : ''}item_created_date DESC
        LIMIT 5000
      `;

      const result = await pool.query(query, params);

      const processedRows = result.rows.map(row => ({
        ...row,
        time_frame: parseFloat(row.time_frame) || 0,
        average_annual_turnover: parseFloat(row.average_annual_turnover) || 0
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
          bisac: hasBisacFilter ? bisacParam : null,
          geography: hasGeographyFilter ? geographyParam : null,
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
            geography: hasGeographyFilter ? geographyParam : null
          }
        }
      };
      
      res.status(200).json(response);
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
