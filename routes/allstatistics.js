const express = require('express');
const router = express.Router();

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
  // GET /api/allstatistics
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
      const { libraryCode, collectionCode, itemType: itemTypeParam, itemTypes: itemTypesParam, bisac: bisacParam, geography: geographyParam, dei: deiParam, status: statusParam, minCharges, maxCharges, inactiveMonths, maxInactiveMonths, createdYears, maxCreatedYears, createdMonths, maxCreatedMonths, doa, author, title, subject, excludedLibraries, excludedPreviousLibraries } = req.query;
      
      const TABLE = TABLES.SEARCHTABLE;
      const BARCODE_TABLE = 'barcodesearch';

      const itemTypeValues = [...new Set(
        [
          ...(itemTypeParam ? String(itemTypeParam).split(',') : []),
          ...(itemTypesParam ? String(itemTypesParam).split(',') : [])
        ]
          .map(value => value.trim())
          .filter(Boolean)
      )];

      const hasItemTypeFilter = itemTypeValues.length > 0;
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

      const minChargesValue = minCharges ? parseInt(minCharges, 10) : null;
      const maxChargesValue = maxCharges ? parseInt(maxCharges, 10) : null;
      const inactiveMonthsValue = inactiveMonths ? parseInt(inactiveMonths, 10) : null;
      const maxInactiveMonthsValue = maxInactiveMonths ? parseInt(maxInactiveMonths, 10) : null;
      const createdYearsValue = createdYears ? parseInt(createdYears, 10) : null;
      const maxCreatedYearsValue = maxCreatedYears ? parseInt(maxCreatedYears, 10) : null;
      const createdMonthsValue = createdMonths ? parseInt(createdMonths, 10) : null;
      const maxCreatedMonthsValue = maxCreatedMonths ? parseInt(maxCreatedMonths, 10) : null;
      const doaValue = doa === 'true' || doa === '1';

      let baseConditions = ["item_status IS DISTINCT FROM 'AVAIL_SOON'"];
      let baseParams = [];
      let paramIndex = 1;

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
              '/allstatistics?status=missing',
              '/allstatistics?status=lost,claimed',
              '/allstatistics?status=on-loan,available'
            ]
          });
        }
        
        const availableRequested = statuses.includes('available');
        const otherStatuses = statuses.filter(s => s !== 'available');
        const otherDatabaseStatuses = otherStatuses.map(s => statusMap[s]);
        const excludedStatuses = [...Object.values(statusMap), 'AVAIL_SOON'];
        
        if (availableRequested && otherDatabaseStatuses.length === 0) {
          // "available" only — NOT IN all known statuses
          const placeholders = excludedStatuses.map((_, i) => `$${paramIndex + i}`);
          baseConditions.push(`item_status NOT IN (${placeholders.join(', ')})`);
          baseParams.push(...excludedStatuses);
          paramIndex += excludedStatuses.length;
        } else if (availableRequested && otherDatabaseStatuses.length > 0) {
          // "available" mixed with other statuses — OR combination
          const inPlaceholders = otherDatabaseStatuses.map((_, i) => `$${paramIndex + i}`);
          paramIndex += otherDatabaseStatuses.length;
          const notInPlaceholders = excludedStatuses.map((_, i) => `$${paramIndex + i}`);
          baseConditions.push(`(item_status IN (${inPlaceholders.join(', ')}) OR item_status NOT IN (${notInPlaceholders.join(', ')}))`);
          baseParams.push(...otherDatabaseStatuses, ...excludedStatuses);
          paramIndex += excludedStatuses.length;
        } else if (otherDatabaseStatuses.length === 1) {
          baseConditions.push(`item_status = $${paramIndex}`);
          baseParams.push(otherDatabaseStatuses[0]);
          paramIndex++;
        } else {
          const statusPlaceholders = otherDatabaseStatuses.map((_, i) => `$${paramIndex + i}`);
          baseConditions.push(`item_status IN (${statusPlaceholders.join(', ')})`);
          baseParams.push(...otherDatabaseStatuses);
          paramIndex += otherDatabaseStatuses.length;
        }
      }

      if (libraryCode) {
        const normalizedLibraryCodes = libraryCode
          .split(',')
          .map(code => code.trim())
          .filter(Boolean);

        if (normalizedLibraryCodes.length === 1) {
          baseConditions.push(`LOWER(item_library_code) = LOWER($${paramIndex})`);
          baseParams.push(normalizedLibraryCodes[0]);
          paramIndex++;
        } else if (normalizedLibraryCodes.length > 1) {
          const libraryPlaceholders = normalizedLibraryCodes.map((_, index) => `$${paramIndex + index}`).join(', ');
          baseConditions.push(`LOWER(item_library_code) IN (${libraryPlaceholders})`);
          baseParams.push(...normalizedLibraryCodes.map(code => code.toLowerCase()));
          paramIndex += normalizedLibraryCodes.length;
        }
      }

      if (collectionCode) {
        const normalizedCollectionCodes = collectionCode
          .split(',')
          .map(code => code.trim())
          .filter(Boolean)
          .map(code => code.toLowerCase());

        if (normalizedCollectionCodes.length > 0) {
          if (normalizedCollectionCodes.length === 1) {
            baseConditions.push(`LOWER(item_collection) = LOWER($${paramIndex})`);
            baseParams.push(normalizedCollectionCodes[0]);
            paramIndex++;
          } else {
            const collectionPlaceholders = normalizedCollectionCodes.map((_, index) => `$${paramIndex + index}`).join(', ');
            baseConditions.push(`LOWER(item_collection) IN (${collectionPlaceholders})`);
            baseParams.push(...normalizedCollectionCodes);
            paramIndex += normalizedCollectionCodes.length;
          }
        }
      }

      if (hasItemTypeFilter) {
        if (itemTypeValues.length === 1) {
          baseConditions.push(`LOWER(item_type) = LOWER($${paramIndex})`);
          baseParams.push(itemTypeValues[0]);
          paramIndex++;
        } else {
          const itemTypePlaceholders = itemTypeValues.map((_, index) => `$${paramIndex + index}`).join(', ');
          baseConditions.push(`LOWER(item_type) IN (${itemTypePlaceholders})`);
          baseParams.push(...itemTypeValues.map(value => value.toLowerCase()));
          paramIndex += itemTypeValues.length;
        }
      }

      if (bisacParam) {
        if (bisacParam.includes(',')) {
          const bisacCodes = bisacParam.split(',').map(code => code.trim());
          const bisacPlaceholders = bisacCodes.map((_, index) => `$${paramIndex + index}`).join(', ');
          baseConditions.push(`bisac IN (${bisacPlaceholders})`);
          baseParams.push(...bisacCodes);
          paramIndex += bisacCodes.length;
        } else {
          baseConditions.push(`bisac ILIKE $${paramIndex}`);
          baseParams.push(`%${bisacParam}%`);
          paramIndex++;
        }
      }

      if (geographyParam) {
        if (geographyParam.includes(',')) {
          const geographyCodes = geographyParam.split(',').map(code => code.trim());
          const geographyPlaceholders = geographyCodes.map((_, index) => `$${paramIndex + index}`).join(', ');
          baseConditions.push(`geography IN (${geographyPlaceholders})`);
          baseParams.push(...geographyCodes);
          paramIndex += geographyCodes.length;
        } else {
          baseConditions.push(`geography ILIKE $${paramIndex}`);
          baseParams.push(`%${geographyParam}%`);
          paramIndex++;
        }
      }

      const deiValues = deiParam
        ? deiParam.split(',').map(value => value.trim()).filter(Boolean)
        : [];
      const hasDeiFilter = deiValues.length > 0;

      if (hasDeiFilter) {
        if (deiValues.length === 1) {
          baseConditions.push(`EXISTS (SELECT 1 FROM dei_books db_filter WHERE db_filter.barcode = item_barcode AND db_filter.dei_category ILIKE $${paramIndex})`);
          baseParams.push(`%${deiValues[0]}%`);
          paramIndex++;
        } else {
          const deiPlaceholders = deiValues.map((_, index) => `$${paramIndex + index}`).join(', ');
          baseConditions.push(`EXISTS (SELECT 1 FROM dei_books db_filter WHERE db_filter.barcode = item_barcode AND db_filter.dei_category IN (${deiPlaceholders}))`);
          baseParams.push(...deiValues);
          paramIndex += deiValues.length;
        }
      }

      if (author && author.trim().length > 0) {
        const authorWords = author.trim().split(/\s+/);
        let authorConditions = [];
        
        authorWords.forEach((word) => {
          authorConditions.push(`catalog_author ILIKE $${paramIndex}`);
          baseParams.push(`%${word}%`);
          paramIndex++;
        });
        
        baseConditions.push(`(${authorConditions.join(' AND ')})`);
      }

      if (title && title.trim().length > 0) {
        baseConditions.push(`catalog_title ILIKE $${paramIndex}`);
        baseParams.push(`%${title}%`);
        paramIndex++;
      }

      const hasSubjectFilter = subject && subject.trim().length > 0;
      const needsSubjectJoin = hasSubjectFilter;

      if (hasSubjectFilter) {
        baseConditions.push(`bs.subject ILIKE $${paramIndex}`);
        baseParams.push(`%${subject}%`);
        paramIndex++;
      }

      if (hasExcludedLibrariesFilter) {
        const tokens = resolveLibraryTokens(excludedAvailabilityLibraryValues);
        const outerTable = needsSubjectJoin ? 'bd' : TABLE;

        if (tokens.length > 0) {
          const libraryParamIndex = paramIndex++;
          baseParams.push(tokens);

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
          baseParams.push(tokens);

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

      baseConditions.push(`NOT EXISTS (SELECT 1 FROM active_exclusion_list el WHERE el.barcode = ${needsSubjectJoin ? 'bd.' : ''}item_barcode)`);

      const lastActivityField = needsSubjectJoin ? 'bd.item_last_activity_date' : 'item_last_activity_date';
      const normalizedLastActivityField = `COALESCE(CASE WHEN ${lastActivityField} IS NULL OR ${lastActivityField} < '1970-01-01' THEN CURRENT_DATE ELSE ${lastActivityField} END, CURRENT_DATE)`;

      if (needsSubjectJoin) {
        baseConditions.push("bd.item_created_date >= '1970-01-01'");
      } else {
        baseConditions.push("item_created_date >= '1970-01-01'");
      }

      if (doaValue) {
        if (needsSubjectJoin) {
          baseConditions.push("bd.item_legacy_total_charges < 2");
        } else {
          baseConditions.push("item_legacy_total_charges < 2");
        }
      }

      if (hasSubjectFilter) {
        baseConditions.push(`(bs.subject IS NULL OR LENGTH(bs.subject) <= 50)`);
      }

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

      console.log(`Fetching all statistics${libraryCode ? ` for library: ${libraryCode}` : ''}${collectionCode ? ` and collection: ${collectionCode}` : ''}`);

      // Build age conditions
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
        ageConditions.push(`${normalizedLastActivityField} <= $${ageParamIndex}`);
        ageParams.push(new Date(Date.now() - inactiveMonthsValue * 30 * 24 * 60 * 60 * 1000));
        ageParamIndex++;
      }
      if (maxInactiveMonthsValue !== null) {
        ageConditions.push(`${normalizedLastActivityField} >= $${ageParamIndex}`);
        ageParams.push(new Date(Date.now() - (maxInactiveMonthsValue + 1) * 30 * 24 * 60 * 60 * 1000));
        ageParamIndex++;
      }

      // Build charges conditions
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
      if (createdMonthsValue !== null) {
        chargesConditions.push(`${needsSubjectJoin ? 'bd.' : ''}item_created_date <= $${chargesParamIndex}`);
        chargesParams.push(new Date(Date.now() - createdMonthsValue * 30 * 24 * 60 * 60 * 1000));
        chargesParamIndex++;
      }
      if (maxCreatedMonthsValue !== null) {
        chargesConditions.push(`${needsSubjectJoin ? 'bd.' : ''}item_created_date >= $${chargesParamIndex}`);
        chargesParams.push(new Date(Date.now() - maxCreatedMonthsValue * 30 * 24 * 60 * 60 * 1000));
        chargesParamIndex++;
      }
      if (inactiveMonthsValue !== null) {
        chargesConditions.push(`${normalizedLastActivityField} <= $${chargesParamIndex}`);
        chargesParams.push(new Date(Date.now() - inactiveMonthsValue * 30 * 24 * 60 * 60 * 1000));
        chargesParamIndex++;
      }
      if (maxInactiveMonthsValue !== null) {
        chargesConditions.push(`${normalizedLastActivityField} >= $${chargesParamIndex}`);
        chargesParams.push(new Date(Date.now() - (maxInactiveMonthsValue + 1) * 30 * 24 * 60 * 60 * 1000));
        chargesParamIndex++;
      }

      // Build inactivity conditions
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
      if (createdMonthsValue !== null) {
        inactivityConditions.push(`${needsSubjectJoin ? 'bd.' : ''}item_created_date <= $${inactivityParamIndex}`);
        inactivityParams.push(new Date(Date.now() - createdMonthsValue * 30 * 24 * 60 * 60 * 1000));
        inactivityParamIndex++;
      }
      if (maxCreatedMonthsValue !== null) {
        inactivityConditions.push(`${needsSubjectJoin ? 'bd.' : ''}item_created_date >= $${inactivityParamIndex}`);
        inactivityParams.push(new Date(Date.now() - maxCreatedMonthsValue * 30 * 24 * 60 * 60 * 1000));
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
      if (maxInactiveMonthsValue !== null) {
        inactivityConditions.push(`${normalizedLastActivityField} >= $${inactivityParamIndex}`);
        inactivityParams.push(new Date(Date.now() - (maxInactiveMonthsValue + 1) * 30 * 24 * 60 * 60 * 1000));
        inactivityParamIndex++;
      }

      // Build doa conditions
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
      if (createdMonthsValue !== null) {
        doaConditions.push(`${needsSubjectJoin ? 'bd.' : ''}item_created_date <= $${doaParamIndex}`);
        doaParams.push(new Date(Date.now() - createdMonthsValue * 30 * 24 * 60 * 60 * 1000));
        doaParamIndex++;
      }
      if (maxCreatedMonthsValue !== null) {
        doaConditions.push(`${needsSubjectJoin ? 'bd.' : ''}item_created_date >= $${doaParamIndex}`);
        doaParams.push(new Date(Date.now() - maxCreatedMonthsValue * 30 * 24 * 60 * 60 * 1000));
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
        doaConditions.push(`${normalizedLastActivityField} <= $${doaParamIndex}`);
        doaParams.push(new Date(Date.now() - inactiveMonthsValue * 30 * 24 * 60 * 60 * 1000));
        doaParamIndex++;
      }
      if (maxInactiveMonthsValue !== null) {
        doaConditions.push(`${normalizedLastActivityField} >= $${doaParamIndex}`);
        doaParams.push(new Date(Date.now() - (maxInactiveMonthsValue + 1) * 30 * 24 * 60 * 60 * 1000));
        doaParamIndex++;
      }

      const ageWhereClause = ageConditions.length > 0 ? 'WHERE ' + ageConditions.join(' AND ') : '';
      const chargesWhereClause = chargesConditions.length > 0 ? 'WHERE ' + chargesConditions.join(' AND ') : '';
      const inactivityWhereClause = inactivityConditions.length > 0 ? 'WHERE ' + inactivityConditions.join(' AND ') : '';
      const doaWhereClause = doaConditions.length > 0 ? 'WHERE ' + doaConditions.join(' AND ') : '';

      const ageQuery = `
        SELECT 
          FLOOR(EXTRACT(EPOCH FROM (NOW() - ${needsSubjectJoin ? 'bd.' : ''}item_created_date)) / (365.25 * 24 * 60 * 60)) as age_years,
          COUNT(${needsSubjectJoin ? 'DISTINCT bd.item_barcode' : '*'}) as frequency
        ${fromClause}
        ${ageWhereClause}
        GROUP BY FLOOR(EXTRACT(EPOCH FROM (NOW() - ${needsSubjectJoin ? 'bd.' : ''}item_created_date)) / (365.25 * 24 * 60 * 60))
        ORDER BY age_years
      `;

      const ageMonthsQuery = `
        SELECT 
          FLOOR(EXTRACT(EPOCH FROM (NOW() - ${needsSubjectJoin ? 'bd.' : ''}item_created_date)) / (30.44 * 24 * 60 * 60)) as age_months,
          COUNT(${needsSubjectJoin ? 'DISTINCT bd.item_barcode' : '*'}) as frequency
        ${fromClause}
        ${ageWhereClause}
        GROUP BY FLOOR(EXTRACT(EPOCH FROM (NOW() - ${needsSubjectJoin ? 'bd.' : ''}item_created_date)) / (30.44 * 24 * 60 * 60))
        ORDER BY age_months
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
          EXTRACT(MONTH FROM AGE(NOW(), ${normalizedLastActivityField})) + 
          12 * EXTRACT(YEAR FROM AGE(NOW(), ${normalizedLastActivityField})) as inactive_months,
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

      const doaMonthsQuery = `
        SELECT 
          FLOOR(EXTRACT(EPOCH FROM (NOW() - ${needsSubjectJoin ? 'bd.' : ''}item_created_date)) / (30.44 * 24 * 60 * 60)) as age_months,
          COUNT(${needsSubjectJoin ? 'DISTINCT bd.item_barcode' : '*'}) as frequency
        ${fromClause}
        ${doaWhereClause} ${doaConditions.length > 0 ? 'AND' : 'WHERE'} ${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges < 2
        GROUP BY FLOOR(EXTRACT(EPOCH FROM (NOW() - ${needsSubjectJoin ? 'bd.' : ''}item_created_date)) / (30.44 * 24 * 60 * 60))
        ORDER BY FLOOR(EXTRACT(EPOCH FROM (NOW() - ${needsSubjectJoin ? 'bd.' : ''}item_created_date)) / (30.44 * 24 * 60 * 60))
      `;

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
      if (createdMonthsValue !== null) {
        totalConditions.push(`${needsSubjectJoin ? 'bd.' : ''}item_created_date <= $${totalParamIndex}`);
        totalParams.push(new Date(Date.now() - createdMonthsValue * 30 * 24 * 60 * 60 * 1000));
        totalParamIndex++;
      }
      if (maxCreatedMonthsValue !== null) {
        totalConditions.push(`${needsSubjectJoin ? 'bd.' : ''}item_created_date >= $${totalParamIndex}`);
        totalParams.push(new Date(Date.now() - maxCreatedMonthsValue * 30 * 24 * 60 * 60 * 1000));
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
        totalConditions.push(`${normalizedLastActivityField} <= $${totalParamIndex}`);
        totalParams.push(new Date(Date.now() - inactiveMonthsValue * 30 * 24 * 60 * 60 * 1000));
        totalParamIndex++;
      }
      if (maxInactiveMonthsValue !== null) {
        totalConditions.push(`${normalizedLastActivityField} >= $${totalParamIndex}`);
        totalParams.push(new Date(Date.now() - (maxInactiveMonthsValue + 1) * 30 * 24 * 60 * 60 * 1000));
        totalParamIndex++;
      }
      
      const totalQuery = `
        SELECT COUNT(${needsSubjectJoin ? 'DISTINCT bd.item_barcode' : '*'}) as total_count
        ${fromClause}
        ${totalConditions.length > 0 ? 'WHERE ' + totalConditions.join(' AND ') : ''}
      `;

      const [ageResult, ageMonthsResult, chargesResult, inactivityResult, doaResult, doaMonthsResult, totalResult] = await Promise.all([
        pool.query(ageQuery, ageParams),
        pool.query(ageMonthsQuery, ageParams),
        pool.query(chargesQuery, chargesParams),
        pool.query(inactivityQuery, inactivityParams),
        pool.query(doaQuery, doaParams),
        pool.query(doaMonthsQuery, doaParams),
        pool.query(totalQuery, totalParams)
      ]);

      const ageMap = new Map();
      const ageMonthsMap = new Map();
      const chargesMap = new Map();
      const inactivityMap = new Map();
      const doaAgeMap = new Map();
      const doaMonthsMap = new Map();

      ageResult.rows.forEach(record => {
        const age = record.age_years !== null ? parseInt(record.age_years) : 0;
        const frequency = parseInt(record.frequency);
        if (!isNaN(age) && age >= 0) {
          ageMap.set(age, frequency);
        }
      });

      ageMonthsResult.rows.forEach(record => {
        const ageMonths = record.age_months !== null ? parseInt(record.age_months) : 0;
        const frequency = parseInt(record.frequency);
        if (!isNaN(ageMonths) && ageMonths >= 0) {
          ageMonthsMap.set(ageMonths, frequency);
        }
      });

      chargesResult.rows.forEach(record => {
        const charges = parseInt(record.charges);
        const frequency = parseInt(record.frequency);
        chargesMap.set(charges, frequency);
      });

      inactivityResult.rows.forEach(record => {
        const inactive = parseInt(record.inactive_months);
        const frequency = parseInt(record.frequency);
        inactivityMap.set(inactive, frequency);
      });

      doaResult.rows.forEach(record => {
        const ageYears = parseInt(record.age_years);
        const frequency = parseInt(record.frequency);
        if (!isNaN(ageYears) && ageYears >= 0) {
          doaAgeMap.set(ageYears, frequency);
        }
      });

      doaMonthsResult.rows.forEach(record => {
        const ageMonths = record.age_months !== null ? parseInt(record.age_months) : 0;
        const frequency = parseInt(record.frequency);
        if (!isNaN(ageMonths) && ageMonths >= 0) {
          doaMonthsMap.set(ageMonths, frequency);
        }
      });

      const ageDistribution = Array.from(ageMap.entries()).sort((a, b) => a[0] - b[0]);
      const ageMonthsDistribution = Array.from(ageMonthsMap.entries()).sort((a, b) => a[0] - b[0]);
      const chargesDistribution = Array.from(chargesMap.entries()).sort((a, b) => a[0] - b[0]);
      const inactivityDistribution = Array.from(inactivityMap.entries()).sort((a, b) => a[0] - b[0]);
      const doaDistribution = Array.from(doaAgeMap.entries()).sort((a, b) => a[0] - b[0]);
      const doaMonthsDistribution = Array.from(doaMonthsMap.entries()).sort((a, b) => a[0] - b[0]);

      const ageValues = ageDistribution.map(([value]) => value);
      const ageMonthsValues = ageMonthsDistribution.map(([value]) => value);
      const chargesValues = chargesDistribution.map(([value]) => value);
      const inactivityValues = inactivityDistribution.map(([value]) => value);

      const min_age = ageValues.length > 0 ? Math.min(...ageValues) : null;
      const max_age = ageValues.length > 0 ? Math.max(...ageValues) : null;
      const min_age_months = ageMonthsValues.length > 0 ? Math.min(...ageMonthsValues) : null;
      const max_age_months = ageMonthsValues.length > 0 ? Math.max(...ageMonthsValues) : null;
      const min_charges = chargesValues.length > 0 ? Math.min(...chargesValues) : null;
      const max_charges = chargesValues.length > 0 ? Math.max(...chargesValues) : null;
      const min_inactive_months = inactivityValues.length > 0 ? Math.min(...inactivityValues) : null;
      const max_inactive_months = inactivityValues.length > 0 ? Math.max(...inactivityValues) : null;
      
      const totalCount = parseInt(totalResult.rows[0].total_count);

      res.status(200).json({
        count: totalCount,
        min_age: min_age,
        max_age: max_age,
        min_age_months: min_age_months,
        max_age_months: max_age_months,
        min_charges: min_charges,
        max_charges: max_charges,
        min_inactive_months: min_inactive_months,
        max_inactive_months: max_inactive_months,
        age_distribution: ageDistribution,
        age_months_distribution: ageMonthsDistribution,
        charges_distribution: chargesDistribution,
        inactivity_distribution: inactivityDistribution,
        doa_distribution: doaDistribution,
        doa_months_distribution: doaMonthsDistribution,
        criteria: { 
          libraryCode, 
          collectionCode,
          itemType: hasItemTypeFilter ? itemTypeValues : null,
          bisac: bisacParam || null,
          geography: geographyParam || null,
          dei: hasDeiFilter ? deiValues : null,
          status: statusParam,
          excludedLibraries: hasExcludedLibrariesFilter ? excludedAvailabilityLibraryValues : null,
          excludedPreviousLibraries: hasExcludedPreviousLibrariesFilter ? excludedPreviousLibraryValues : null,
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
            createdMonths: createdMonthsValue !== null ? { createdMonths: createdMonthsValue } : null,
            maxCreatedMonths: maxCreatedMonthsValue !== null ? { maxCreatedMonths: maxCreatedMonthsValue } : null,
            doa: doaValue ? doaValue : null,
            excludedLibraries: hasExcludedLibrariesFilter ? excludedAvailabilityLibraryValues : null,
            excludedPreviousLibraries: hasExcludedPreviousLibrariesFilter ? excludedPreviousLibraryValues : null,
            author: author || null,
            title: title || null,
            subject: subject || null,
            itemType: hasItemTypeFilter ? itemTypeValues : null,
            bisac: bisacParam || null,
            geography: geographyParam || null,
            dei: hasDeiFilter ? deiValues : null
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
  });

  return router;
};
