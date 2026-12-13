const express = require('express');
const { resolveCollectionGroupNames } = require('./collection-group-resolver');

// Status filter value -> database item_status. Anything else counts as 'available'.
const STATUS_MAP = {
  'missing': 'MISSING', 'lost': 'LOST-ASSUM', 'claimed': 'LOST-CLAIM',
  'intransit': 'INTRANSIT', 'on-loan': 'ON-LOAN', 'holds': 'HOLDS'
};

const STATION_TO_LIBRARY_MAP = {
  'craigibu': 'Craigieburn Library',
  'craigiburn': 'Craigieburn Library',
  'craigieburn': 'Craigieburn Library',
  'craigieburn library': 'Craigieburn Library',
  'sunbury': 'Sunbury Library',
  'sunbury library': 'Sunbury Library',
  'broadme': 'Broadmeadows Library',
  'broadmead': 'Broadmeadows Library',
  'broadmeadows': 'Broadmeadows Library',
  'broadmeadows library': 'Broadmeadows Library',
  'tullamrine': 'Tullamarine Library',
  'gladstonpk': 'Gladstone Park Community',
  'greenvwest': 'Greenvale Library',
  'kalkallo': 'Kalkallo Library',
  'micklnorth': 'Mickleham Library',
  'hu-van': 'Hume Library',
  'hume-cs': 'Hume Civic Library'
};

function resolveLibraryTokens(libraryValues) {
  const exactTokens = new Set();

  for (const raw of libraryValues) {
    const val = String(raw || '').trim().toLowerCase();
    if (!val) continue;

    exactTokens.add(val);
    const compact = val.replace(/[^a-z0-9]/gi, '');
    if (compact) exactTokens.add(compact);

    const withoutLibrary = val.replace(/\s+library$/, '').trim();
    if (withoutLibrary && withoutLibrary !== val) {
      exactTokens.add(withoutLibrary);
      const compactNoLib = withoutLibrary.replace(/[^a-z0-9]/gi, '');
      if (compactNoLib) exactTokens.add(compactNoLib);
    }

    for (const [stationCode, libraryName] of Object.entries(STATION_TO_LIBRARY_MAP)) {
      const codeLower = stationCode.toLowerCase();
      const nameLower = libraryName.toLowerCase();
      const nameNoLib = nameLower.replace(/\s+library$/, '').trim();

      if (
        val === codeLower ||
        val === nameLower ||
        val === nameNoLib ||
        (withoutLibrary && (withoutLibrary === codeLower || withoutLibrary === nameNoLib)) ||
        nameLower.includes(val) ||
        (withoutLibrary && nameLower.includes(withoutLibrary))
      ) {
        exactTokens.add(codeLower);
        exactTokens.add(nameLower);
        if (nameNoLib) exactTokens.add(nameNoLib);

        const codeCompact = codeLower.replace(/[^a-z0-9]/gi, '');
        if (codeCompact) exactTokens.add(codeCompact);
        const nameCompact = nameLower.replace(/[^a-z0-9]/gi, '');
        if (nameCompact) exactTokens.add(nameCompact);
      }
    }
  }

  return Array.from(exactTokens);
}

module.exports = function(pool, TABLES, cache) {
  const router = express.Router();

  // GET /api/count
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
      const { libraryCode, collectionCode, collectionGroup, itemType: itemTypeParam, itemTypes: itemTypesParam, bisac: bisacParam, geography: geographyParam, dei: deiParam, status: statusParam, minCharges, maxCharges, inactiveMonths, maxInactiveMonths, createdYears, maxCreatedYears, createdMonths, maxCreatedMonths, doa, author, title, subject, excludedLibraries, excludedPreviousLibraries } = req.query;
      
      const TABLE = TABLES.SEARCHTABLE;
      const BARCODE_TABLE = 'barcodesearch';

      const hasCollectionGroupFilter = Boolean(collectionGroup);

      // groupBy=itemType returns a per-item-type breakdown under the same filters,
      // ignoring any item type selection so every type's count stays visible.
      const groupByItemType = req.query.groupBy === 'itemType';

      // groupBy=status does the same for each status the status filter accepts.
      const groupByStatus = req.query.groupBy === 'status';

      const itemTypeValues = groupByItemType ? [] : [...new Set(
        [
          ...(itemTypeParam ? String(itemTypeParam).split(',') : []),
          ...(itemTypesParam ? String(itemTypesParam).split(',') : [])
        ]
          .map(value => value.trim())
          .filter(Boolean)
      )];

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
      const hasItemTypeFilter = itemTypeValues.length > 0;
      const hasBisacFilter = bisacParam && bisacParam.trim().length > 0;
      const hasGeographyFilter = geographyParam && geographyParam.trim().length > 0;
      const excludedAvailabilityLibraryValues = [...new Set(
        (excludedLibraries ? String(excludedLibraries).split(',') : [])
          .map(value => value.trim())
          .filter(Boolean)
          .map(value => value.toLowerCase())
      )];
      const excludedPreviousLibraryValues = [...new Set(
        (excludedPreviousLibraries ? String(excludedPreviousLibraries).split(',') : [])
          .map(value => value.trim())
          .filter(Boolean)
          .map(value => value.toLowerCase())
      )];
      const hasExcludedLibrariesFilter = excludedAvailabilityLibraryValues.length > 0;
      const hasExcludedPreviousLibrariesFilter = excludedPreviousLibraryValues.length > 0;
      const deiValues = deiParam
        ? deiParam.split(',').map(v => v.trim()).filter(Boolean)
        : [];
      const hasDeiFilter = deiValues.length > 0;
      const hasStatusFilter = !groupByStatus && statusParam && statusParam.trim().length > 0;
      const hasAnyFilter = hasMinChargesFilter || hasMaxChargesFilter || hasInactivityFilter || hasMaxInactivityFilter || hasCreatedYearsFilter || hasMaxCreatedYearsFilter || hasCreatedMonthsFilter || hasMaxCreatedMonthsFilter || hasDoaFilter || hasAuthorFilter || hasTitleFilter || hasSubjectFilter || hasItemTypeFilter || hasBisacFilter || hasGeographyFilter || hasDeiFilter || hasStatusFilter || hasCollectionGroupFilter || hasExcludedLibrariesFilter || hasExcludedPreviousLibrariesFilter;
      
      const needsSubjectJoin = hasSubjectFilter;
      
      let baseConditions = ["item_status IS DISTINCT FROM 'AVAIL_SOON'"];
      let params = [];
      let paramIndex = 1;

      if (hasStatusFilter) {
        const statuses = statusParam.split(',').map(s => s.trim().toLowerCase());
        const statusMap = STATUS_MAP;
        const validStatuses = [...Object.keys(statusMap), 'available'];
        const invalidStatuses = statuses.filter(s => !validStatuses.includes(s));

        if (invalidStatuses.length > 0) {
          return res.status(400).json({
            error: 'Invalid status parameter(s)',
            validOptions: validStatuses,
            invalidProvided: invalidStatuses
          });
        }

        const availableRequested = statuses.includes('available');
        const otherDatabaseStatuses = statuses.filter(s => s !== 'available').map(s => statusMap[s]);
        const excludedStatuses = [...Object.values(statusMap), 'AVAIL_SOON'];

        if (availableRequested && otherDatabaseStatuses.length === 0) {
          const placeholders = excludedStatuses.map((_, i) => `$${paramIndex + i}`);
          baseConditions.push(`item_status NOT IN (${placeholders.join(', ')})`);
          params.push(...excludedStatuses);
          paramIndex += excludedStatuses.length;
        } else if (availableRequested && otherDatabaseStatuses.length > 0) {
          const inPlaceholders = otherDatabaseStatuses.map((_, i) => `$${paramIndex + i}`);
          paramIndex += otherDatabaseStatuses.length;
          const notInPlaceholders = excludedStatuses.map((_, i) => `$${paramIndex + i}`);
          baseConditions.push(`(item_status IN (${inPlaceholders.join(', ')}) OR item_status NOT IN (${notInPlaceholders.join(', ')}))`);
          params.push(...otherDatabaseStatuses, ...excludedStatuses);
          paramIndex += excludedStatuses.length;
        } else if (otherDatabaseStatuses.length === 1) {
          baseConditions.push(`item_status = $${paramIndex}`);
          params.push(otherDatabaseStatuses[0]);
          paramIndex++;
        } else {
          const statusPlaceholders = otherDatabaseStatuses.map((_, i) => `$${paramIndex + i}`);
          baseConditions.push(`item_status IN (${statusPlaceholders.join(', ')})`);
          params.push(...otherDatabaseStatuses);
          paramIndex += otherDatabaseStatuses.length;
        }
      }

      const collectionGroupNames = await resolveCollectionGroupNames(pool, collectionGroup);

      if (hasAuthorFilter) {
        const authorWords = author.trim().split(/\s+/);
        let authorConditions = [];
        
        authorWords.forEach((word) => {
          authorConditions.push(`catalog_author ILIKE $${paramIndex}`);
          params.push(`%${word}%`);
          paramIndex++;
        });
        
        baseConditions.push(`(${authorConditions.join(' AND ')})`);
      }

      if (hasTitleFilter) {
        baseConditions.push(`catalog_title ILIKE $${paramIndex}`);
        params.push(`%${title}%`);
        paramIndex++;
      }
      
      if (hasSubjectFilter) {
        baseConditions.push(`bs.subject ILIKE $${paramIndex}`);
        params.push(`%${subject}%`);
        paramIndex++;
      }

      if (libraryCode) {
        const normalizedLibraryCodes = libraryCode
          .split(',')
          .map(code => code.trim())
          .filter(Boolean);

        if (normalizedLibraryCodes.length === 1) {
          baseConditions.push(`LOWER(item_library_code) = LOWER($${paramIndex})`);
          params.push(normalizedLibraryCodes[0]);
          paramIndex++;
        } else if (normalizedLibraryCodes.length > 1) {
          const libraryPlaceholders = normalizedLibraryCodes.map((_, index) => `$${paramIndex + index}`).join(', ');
          baseConditions.push(`LOWER(item_library_code) IN (${libraryPlaceholders})`);
          params.push(...normalizedLibraryCodes.map(code => code.toLowerCase()));
          paramIndex += normalizedLibraryCodes.length;
        }
      }
      
      if (hasCollectionGroupFilter) {
        // Group-resolved names are exact matches, so merge with collectionCode as a single exact-match list.
        const explicitCodes = collectionCode ? collectionCode.split(',').map(code => code.trim().toLowerCase()) : [];
        const combinedCodes = [...new Set([...explicitCodes, ...collectionGroupNames])];
        baseConditions.push(`LOWER(item_collection) = ANY($${paramIndex})`);
        params.push(combinedCodes);
        paramIndex++;
      } else if (collectionCode) {
        const normalizedCollectionCodes = collectionCode
          .split(',')
          .map(code => code.trim())
          .filter(Boolean)
          .map(code => code.toLowerCase());

        if (normalizedCollectionCodes.length > 0) {
          if (normalizedCollectionCodes.length === 1) {
            baseConditions.push(`LOWER(item_collection) = LOWER($${paramIndex})`);
            params.push(normalizedCollectionCodes[0]);
            paramIndex++;
          } else {
            const collectionPlaceholders = normalizedCollectionCodes.map((_, index) => `$${paramIndex + index}`).join(', ');
            baseConditions.push(`LOWER(item_collection) IN (${collectionPlaceholders})`);
            params.push(...normalizedCollectionCodes);
            paramIndex += normalizedCollectionCodes.length;
          }
        }
      }

      if (hasBisacFilter) {
        if (bisacParam.includes(',')) {
          const bisacCodes = bisacParam.split(',').map(code => code.trim());
          const bisacPlaceholders = bisacCodes.map((_, index) => `$${paramIndex + index}`).join(', ');
          baseConditions.push(`${needsSubjectJoin ? 'bd.' : ''}bisac IN (${bisacPlaceholders})`);
          params.push(...bisacCodes);
          paramIndex += bisacCodes.length;
        } else {
          baseConditions.push(`${needsSubjectJoin ? 'bd.' : ''}bisac = $${paramIndex}`);
          params.push(bisacParam);
          paramIndex++;
        }
      }

      if (hasGeographyFilter) {
        if (geographyParam.includes(',')) {
          const geographyCodes = geographyParam.split(',').map(code => code.trim());
          const geographyPlaceholders = geographyCodes.map((_, index) => `$${paramIndex + index}`).join(', ');
          baseConditions.push(`${needsSubjectJoin ? 'bd.' : ''}geography IN (${geographyPlaceholders})`);
          params.push(...geographyCodes);
          paramIndex += geographyCodes.length;
        } else {
          baseConditions.push(`${needsSubjectJoin ? 'bd.' : ''}geography ILIKE $${paramIndex}`);
          params.push(`%${geographyParam}%`);
          paramIndex++;
        }
      }

      if (hasItemTypeFilter) {
        if (itemTypeValues.length === 1) {
          baseConditions.push(`LOWER(${needsSubjectJoin ? 'bd.' : ''}item_type) = LOWER($${paramIndex})`);
          params.push(itemTypeValues[0]);
          paramIndex++;
        } else {
          const itemTypePlaceholders = itemTypeValues.map((_, index) => `$${paramIndex + index}`).join(', ');
          baseConditions.push(`LOWER(${needsSubjectJoin ? 'bd.' : ''}item_type) IN (${itemTypePlaceholders})`);
          params.push(...itemTypeValues.map(value => value.toLowerCase()));
          paramIndex += itemTypeValues.length;
        }
      }

      if (hasDeiFilter) {
        const barcodeField = needsSubjectJoin ? 'bd.item_barcode' : 'item_barcode';

        if (deiValues.length === 1) {
          baseConditions.push(`EXISTS (SELECT 1 FROM dei_books db_filter WHERE db_filter.barcode = ${barcodeField} AND db_filter.dei_category ILIKE $${paramIndex})`);
          params.push(`%${deiValues[0]}%`);
          paramIndex++;
        } else {
          const deiPlaceholders = deiValues.map((_, index) => `$${paramIndex + index}`).join(', ');
          baseConditions.push(`EXISTS (SELECT 1 FROM dei_books db_filter WHERE db_filter.barcode = ${barcodeField} AND db_filter.dei_category IN (${deiPlaceholders}))`);
          params.push(...deiValues);
          paramIndex += deiValues.length;
        }
      }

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

      const activityDateField = needsSubjectJoin ? 'bd.item_last_activity_date' : 'item_last_activity_date';
      const normalizedLastActivityField = `COALESCE(CASE WHEN ${activityDateField} IS NULL OR ${activityDateField} < '1970-01-01' THEN CURRENT_DATE ELSE ${activityDateField} END, CURRENT_DATE)`;

      if (hasInactivityFilter) {
        const deadDate = new Date(Date.now() - inactiveMonthsValue * 30 * 24 * 60 * 60 * 1000);
        baseConditions.push(`${normalizedLastActivityField} <= $${paramIndex}`);
        params.push(deadDate);
        paramIndex++;
      }
      
      if (hasMaxInactivityFilter) {
        baseConditions.push(`EXTRACT(MONTH FROM AGE(NOW(), ${normalizedLastActivityField})) + 12 * EXTRACT(YEAR FROM AGE(NOW(), ${normalizedLastActivityField})) <= $${paramIndex}`);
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

      if (hasCreatedMonthsFilter) {
        const oldDate = new Date(Date.now() - createdMonthsValue * 30 * 24 * 60 * 60 * 1000);
        baseConditions.push(`item_created_date <= $${paramIndex}`);
        params.push(oldDate);
        paramIndex++;
      }

      if (hasMaxCreatedMonthsFilter) {
        const maxOldDate = new Date(Date.now() - maxCreatedMonthsValue * 30 * 24 * 60 * 60 * 1000);
        baseConditions.push(`item_created_date >= $${paramIndex}`);
        params.push(maxOldDate);
        paramIndex++;
      }

      if (hasDoaFilter) {
        if (needsSubjectJoin) {
          baseConditions.push("bd.item_legacy_total_charges < 2");
        } else {
          baseConditions.push("item_legacy_total_charges < 2");
        }
      }

      if (hasExcludedLibrariesFilter) {
        const tokens = resolveLibraryTokens(excludedAvailabilityLibraryValues);
        const outerTable = needsSubjectJoin ? 'bd' : TABLE;

        if (tokens.length > 0) {
          const libraryParamIndex = paramIndex++;
          params.push(tokens);

          baseConditions.push(`NOT EXISTS (
            SELECT 1
            FROM ${TABLE} presence_item
            WHERE LOWER(TRIM(presence_item.catalog_title)) = LOWER(TRIM(${outerTable}.catalog_title))
              AND LOWER(TRIM(presence_item.catalog_author)) = LOWER(TRIM(${outerTable}.catalog_author))
              AND presence_item.item_status IS DISTINCT FROM 'AVAIL_SOON'
              AND NOT EXISTS (SELECT 1 FROM active_exclusion_list presence_ex WHERE presence_ex.barcode = presence_item.item_barcode)
              AND LOWER(TRIM(presence_item.item_library_code)) = ANY($${libraryParamIndex}::text[])
          )`);
        }
      }

      if (hasExcludedPreviousLibrariesFilter) {
        const tokens = resolveLibraryTokens(excludedPreviousLibraryValues);
        const outerTable = needsSubjectJoin ? 'bd' : TABLE;

        if (tokens.length > 0) {
          const libraryParamIndex = paramIndex++;
          params.push(tokens);

          baseConditions.push(`NOT EXISTS (
            SELECT 1
            FROM ${TABLE} presence_item
            INNER JOIN transaction_history presence_history
              ON presence_history.item_barcode = presence_item.item_barcode
            WHERE LOWER(TRIM(presence_item.catalog_title)) = LOWER(TRIM(${outerTable}.catalog_title))
              AND LOWER(TRIM(presence_item.catalog_author)) = LOWER(TRIM(${outerTable}.catalog_author))
              AND presence_item.item_status IS DISTINCT FROM 'AVAIL_SOON'
              AND NOT EXISTS (SELECT 1 FROM active_exclusion_list presence_ex WHERE presence_ex.barcode = presence_item.item_barcode)
              AND LOWER(TRIM(presence_history.trans_stat_station_library)) = ANY($${libraryParamIndex}::text[])
              AND presence_history.trans_stat_desc = 'Charge Item Part B'
          )`);
        }
      }

      if (hasSubjectFilter) {
        baseConditions.push(`(bs.subject IS NULL OR LENGTH(bs.subject) <= 50)`);
      }

      baseConditions.push(`NOT EXISTS (SELECT 1 FROM active_exclusion_list el WHERE el.barcode = ${needsSubjectJoin ? 'bd.' : ''}item_barcode)`);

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

      let fromClause;
      if (needsSubjectJoin) {
        fromClause = `FROM ${TABLE} bd LEFT JOIN ${BARCODE_TABLE} bs ON bd.item_barcode = bs.item_barcode`;
      } else {
        fromClause = `FROM ${TABLE}`;
      }

      const whereClause = baseConditions.length > 0 ? `WHERE ${baseConditions.join(' AND ')}` : '';
      
      console.log(`Counting items${libraryCode ? ` for library: ${libraryCode}` : ''}${collectionCode ? ` and collection: ${collectionCode}` : ''}`);

      const p = needsSubjectJoin ? 'bd.' : '';
      const ON_LOAN_COND   = `${p}item_status IN ('ON-LOAN', 'HOLDS', 'INTRANSIT', 'INSTRANSIT')`;
      const MISSING_COND   = `${p}item_status = 'MISSING'`;
      const LOST_COND      = `${p}item_status IN ('LOST-ASSUM', 'LOST-CLAIM')`;
      const AVAILABLE_COND = `COALESCE(${p}item_status, '') NOT IN ('ON-LOAN', 'HOLDS', 'INTRANSIT', 'INSTRANSIT', 'AVAIL_SOON', 'MISSING', 'LOST-ASSUM', 'LOST-CLAIM')`;
      const barcodeRef = `${p}item_barcode`;

      if (groupByItemType) {
        const typeRef = `${p}item_type`;
        const groupQuery = `
          SELECT ${typeRef} AS item_type, COUNT(DISTINCT ${barcodeRef}) AS item_count
          ${fromClause}
          ${whereClause ? `${whereClause} AND ${typeRef} IS NOT NULL AND TRIM(${typeRef}) <> ''` : `WHERE ${typeRef} IS NOT NULL AND TRIM(${typeRef}) <> ''`}
          GROUP BY ${typeRef}
          ORDER BY ${typeRef}
        `;
        const groupResult = await pool.query(groupQuery, params);
        const itemTypes = groupResult.rows.map(row => [String(row.item_type).trim(), parseInt(row.item_count, 10) || 0]);
        return res.status(200).json({
          total: itemTypes.reduce((sum, [, count]) => sum + count, 0),
          itemTypes,
        });
      }

      if (groupByStatus) {
        // Same rules as the status filter above, so each count is what choosing that
        // status returns: items with no status match none of them.
        const statusRef = `${p}item_status`;
        const statusCases = Object.entries(STATUS_MAP)
          .map(([value, dbStatus]) => `WHEN '${dbStatus}' THEN '${value}'`)
          .join(' ');
        const statusQuery = `
          SELECT CASE ${statusRef} ${statusCases} ELSE 'available' END AS status, COUNT(DISTINCT ${barcodeRef}) AS item_count
          ${fromClause}
          ${whereClause} AND ${statusRef} IS NOT NULL
          GROUP BY 1
        `;
        const statusResult = await pool.query(statusQuery, params);
        const countsByStatus = new Map(statusResult.rows.map(row => [row.status, parseInt(row.item_count, 10) || 0]));
        const statuses = ['available', ...Object.keys(STATUS_MAP)].map(value => [value, countsByStatus.get(value) || 0]);
        return res.status(200).json({
          total: statuses.reduce((sum, [, count]) => sum + count, 0),
          statuses,
        });
      }

      const statsQuery = `
        SELECT
          COUNT(DISTINCT ${barcodeRef}) AS total_count,
          SUM(CASE WHEN ${ON_LOAN_COND}   THEN 1 ELSE 0 END) AS on_loan_count,
          SUM(CASE WHEN ${MISSING_COND}   THEN 1 ELSE 0 END) AS missing_count,
          SUM(CASE WHEN ${LOST_COND}      THEN 1 ELSE 0 END) AS lost_assumed_count,
          COUNT(DISTINCT CASE WHEN ${AVAILABLE_COND} THEN ${barcodeRef} END) AS available_count
        ${fromClause}
        ${whereClause}
      `;

      const statsResult = await pool.query(statsQuery, params);
      const stats = statsResult.rows[0];

      const totalCount = parseInt(stats.total_count);
      const onLoanCount = parseInt(stats.on_loan_count);
      const missingCount = parseInt(stats.missing_count);
      const lostAssumedCount = parseInt(stats.lost_assumed_count);
      const availableCount = parseInt(stats.available_count) || 0;

      const response = {
        total: totalCount,
        onLoan: onLoanCount,
        missing: missingCount,
        lostAssumed: lostAssumedCount,
        available: availableCount
      };

      if (hasAnyFilter) {
        response.criteria = {
          libraryCode,
          collectionCode,
          collectionGroup: hasCollectionGroupFilter ? collectionGroup : null,
          itemType: hasItemTypeFilter ? itemTypeValues : null,
          status: statusParam,
          author: hasAuthorFilter ? author : null,
          title: hasTitleFilter ? title : null,
          subject: hasSubjectFilter ? subject : null,
          excludedLibraries: hasExcludedLibrariesFilter ? excludedAvailabilityLibraryValues : null,
          excludedPreviousLibraries: hasExcludedPreviousLibrariesFilter ? excludedPreviousLibraryValues : null,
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
            itemType: hasItemTypeFilter ? itemTypeValues : null,
            excludedLibraries: hasExcludedLibrariesFilter ? excludedAvailabilityLibraryValues : null,
            excludedPreviousLibraries: hasExcludedPreviousLibrariesFilter ? excludedPreviousLibraryValues : null,
            doa: hasDoaFilter ? doaValue : null,
            author: hasAuthorFilter ? author : null,
            title: hasTitleFilter ? title : null,
            subject: hasSubjectFilter ? subject : null,
            bisac: hasBisacFilter ? bisacParam : null,
            geography: hasGeographyFilter ? geographyParam : null,
            dei: hasDeiFilter ? deiValues : null
          }
        };
      }

      res.status(200).json(response);
    } catch (err) {
      console.error('PostgreSQL error:', err);
      res.status(500).json({
        error: 'An error occurred while counting items.',
        details: err.message,
        code: err.code || 'UNKNOWN',
      });
    }
  });

  return router;
};
