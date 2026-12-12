const express = require('express');

// Station library code to full library name mapping for title-presence filters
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
    if (compact) {
      exactTokens.add(compact);
    }

    const withoutLibrary = val.replace(/\s+library$/, '').trim();
    if (withoutLibrary && withoutLibrary !== val) {
      exactTokens.add(withoutLibrary);
      const compactNoLib = withoutLibrary.replace(/[^a-z0-9]/gi, '');
      if (compactNoLib) exactTokens.add(compactNoLib);
    }

    // Match against known station codes and canonical library names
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

// Most rows returned per query. Matches the app's crop size limit
// (App/src/constants/cropLimits.ts) so a Cultivate preview can cover a full crop.
const RESULTS_LITE_MAX_ROWS = 10000;

module.exports = function(pool, TABLES, cache) {
  const router = express.Router();

  // GET /api/results-lite
  // Same filters as /api/resultsnew, but only returns item_barcode, catalog_author, catalog_title
  router.get('/', async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') { res.status(200).end(); return; }
    if (req.method !== 'GET') { res.status(405).json({ error: 'Method Not Allowed' }); return; }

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
        ? deiParam.split(',').map(value => value.trim()).filter(Boolean)
        : [];
      const hasDeiFilter = deiValues.length > 0;
      const activityDateField = hasSubjectFilter ? 'bd.item_last_activity_date' : 'item_last_activity_date';

      let conditions = ["item_status IS DISTINCT FROM 'AVAIL_SOON'"];
      let params = [];
      let paramIndex = 1;

      if (statusParam) {
        const statuses = statusParam.split(',').map(s => s.trim().toLowerCase());
        const statusMap = {
          'missing': 'MISSING', 'lost': 'LOST-ASSUM', 'claimed': 'LOST-CLAIM',
          'intransit': 'INTRANSIT', 'on-loan': 'ON-LOAN', 'holds': 'HOLDS'
        };
        const validStatuses = [...Object.keys(statusMap), 'available'];
        const invalidStatuses = statuses.filter(s => !validStatuses.includes(s));
        if (invalidStatuses.length > 0) {
          return res.status(400).json({
            error: 'Invalid status parameter(s)',
            validOptions: validStatuses,
            invalidProvided: invalidStatuses,
            examples: [
              '/results-lite?status=missing',
              '/results-lite?status=available'
            ]
          });
        }
        const availableRequested = statuses.includes('available');
        const otherDatabaseStatuses = statuses.filter(s => s !== 'available').map(s => statusMap[s]);
        const excludedStatuses = [...Object.values(statusMap), 'AVAIL_SOON'];
        if (availableRequested && otherDatabaseStatuses.length === 0) {
          const placeholders = excludedStatuses.map((_, i) => `$${paramIndex + i}`);
          conditions.push(`item_status NOT IN (${placeholders.join(', ')})`);
          params.push(...excludedStatuses); paramIndex += excludedStatuses.length;
        } else if (availableRequested && otherDatabaseStatuses.length > 0) {
          const inPlaceholders = otherDatabaseStatuses.map((_, i) => `$${paramIndex + i}`);
          paramIndex += otherDatabaseStatuses.length;
          const notInPlaceholders = excludedStatuses.map((_, i) => `$${paramIndex + i}`);
          conditions.push(`(item_status IN (${inPlaceholders.join(', ')}) OR item_status NOT IN (${notInPlaceholders.join(', ')}))`);
          params.push(...otherDatabaseStatuses, ...excludedStatuses); paramIndex += excludedStatuses.length;
        } else if (otherDatabaseStatuses.length === 1) {
          conditions.push(`item_status = $${paramIndex}`); params.push(otherDatabaseStatuses[0]); paramIndex++;
        } else {
          const statusPlaceholders = otherDatabaseStatuses.map((_, i) => `$${paramIndex + i}`);
          conditions.push(`item_status IN (${statusPlaceholders.join(', ')})`);
          params.push(...otherDatabaseStatuses); paramIndex += otherDatabaseStatuses.length;
        }
      }

      if (libraryCode) {
        const normalizedLibraryCodes = libraryCode
          .split(',')
          .map(code => code.trim())
          .filter(Boolean);

        if (normalizedLibraryCodes.length > 0) {
          if (normalizedLibraryCodes.length === 1) {
            conditions.push(`LOWER(item_library_code) = LOWER($${paramIndex})`);
            params.push(normalizedLibraryCodes[0]);
            paramIndex++;
          } else {
            const libraryPlaceholders = normalizedLibraryCodes.map((_, i) => `$${paramIndex + i}`).join(', ');
            conditions.push(`LOWER(item_library_code) IN (${libraryPlaceholders})`);
            params.push(...normalizedLibraryCodes.map(code => code.toLowerCase()));
            paramIndex += normalizedLibraryCodes.length;
          }
        }
      }

      if (collectionCode) {
        const normalizedCollectionCodes = collectionCode
          .split(',')
          .map(code => code.trim())
          .filter(Boolean);

        if (normalizedCollectionCodes.length > 0) {
          if (normalizedCollectionCodes.length === 1) {
            conditions.push(`LOWER(item_collection) = LOWER($${paramIndex})`);
            params.push(normalizedCollectionCodes[0]);
            paramIndex++;
          } else {
            const collectionPlaceholders = normalizedCollectionCodes.map((_, i) => `$${paramIndex + i}`).join(', ');
            conditions.push(`LOWER(item_collection) IN (${collectionPlaceholders})`);
            params.push(...normalizedCollectionCodes.map(code => code.toLowerCase()));
            paramIndex += normalizedCollectionCodes.length;
          }
        }
      }

      if (hasAuthorFilter) {
        const authorConditions = [];
        author.trim().split(/\s+/).forEach(word => { authorConditions.push(`catalog_author ILIKE $${paramIndex}`); params.push(`%${word}%`); paramIndex++; });
        conditions.push(`(${authorConditions.join(' AND ')})`);
      }
      if (hasTitleFilter) { conditions.push(`catalog_title ILIKE $${paramIndex}`); params.push(`%${title}%`); paramIndex++; }
      if (hasSubjectFilter) { conditions.push(`bs.subject ILIKE $${paramIndex}`); params.push(`%${subject}%`); paramIndex++; }
      if (hasItemTypeFilter) {
        if (itemTypeValues.length === 1) {
          conditions.push(`LOWER(item_type) = LOWER($${paramIndex})`);
          params.push(itemTypeValues[0]);
          paramIndex++;
        } else {
          const itemTypePlaceholders = itemTypeValues.map((_, i) => `$${paramIndex + i}`).join(', ');
          conditions.push(`LOWER(item_type) IN (${itemTypePlaceholders})`);
          params.push(...itemTypeValues.map(value => value.toLowerCase()));
          paramIndex += itemTypeValues.length;
        }
      }
      if (hasMinChargesFilter) { conditions.push(`item_legacy_total_charges >= $${paramIndex}`); params.push(minChargesValue); paramIndex++; }
      if (hasMaxChargesFilter) { conditions.push(`item_legacy_total_charges <= $${paramIndex}`); params.push(maxChargesValue); paramIndex++; }
      const normalizedLastActivityDate = `COALESCE(CASE WHEN ${activityDateField} IS NULL OR ${activityDateField} < '1970-01-01' THEN CURRENT_DATE ELSE ${activityDateField} END, CURRENT_DATE)`;
      if (hasInactivityFilter) { conditions.push(`${normalizedLastActivityDate} <= $${paramIndex}`); params.push(new Date(Date.now() - inactiveMonthsValue * 30 * 24 * 60 * 60 * 1000)); paramIndex++; }
      if (hasMaxInactivityFilter) { conditions.push(`${normalizedLastActivityDate} >= $${paramIndex}`); params.push(new Date(Date.now() - (maxInactiveMonthsValue + 1) * 30 * 24 * 60 * 60 * 1000)); paramIndex++; }
      if (hasCreatedYearsFilter) { conditions.push(`item_created_date <= $${paramIndex}`); params.push(new Date(Date.now() - createdYearsValue * 365 * 24 * 60 * 60 * 1000)); paramIndex++; }
      if (hasMaxCreatedYearsFilter) { conditions.push(`item_created_date >= $${paramIndex}`); params.push(new Date(Date.now() - (maxCreatedYearsValue + 1) * 365 * 24 * 60 * 60 * 1000)); paramIndex++; }
      if (hasCreatedMonthsFilter) { conditions.push(`item_created_date <= $${paramIndex}`); params.push(new Date(Date.now() - createdMonthsValue * 30 * 24 * 60 * 60 * 1000)); paramIndex++; }
      if (hasMaxCreatedMonthsFilter) { conditions.push(`item_created_date >= $${paramIndex}`); params.push(new Date(Date.now() - maxCreatedMonthsValue * 30 * 24 * 60 * 60 * 1000)); paramIndex++; }

      const needsSubjectJoin = hasSubjectFilter;

      let selectClause, fromClause;

      if (needsSubjectJoin) {
        selectClause = `SELECT DISTINCT bd.item_barcode, bd.catalog_author, bd.catalog_title,
            bd.item_status, bd.item_last_activity_date, bd.library_quantity as quantity`;
            /* Commented out — uncomment to restore extra fields:
            bd.item_legacy_total_charges, bd.item_price,
            EXTRACT(EPOCH FROM (NOW() - bd.item_created_date)) / (24 * 60 * 60) as time_frame,
            CASE
              WHEN EXTRACT(EPOCH FROM (NOW() - bd.item_created_date)) / (365.25 * 24 * 60 * 60) > 0
              THEN COALESCE(bd.item_legacy_total_charges, 0) / (EXTRACT(EPOCH FROM (NOW() - bd.item_created_date)) / (365.25 * 24 * 60 * 60))
              ELSE COALESCE(bd.item_legacy_total_charges, 0)
            END as average_annual_turnover
            */
        fromClause = `FROM ${TABLE} bd LEFT JOIN ${BARCODE_TABLE} bs ON bd.item_barcode = bs.item_barcode`;
        conditions = conditions.map(condition => {
          if (condition.includes('item_') && !condition.includes('bd.') && !condition.includes('bs.')) return condition.replace(/item_/g, 'bd.item_');
          if (condition.includes('catalog_') && !condition.includes('bd.') && !condition.includes('bs.')) return condition.replace(/catalog_/g, 'bd.catalog_');
          return condition;
        });
      } else {
        selectClause = `SELECT item_barcode, catalog_author, catalog_title,
            item_status, item_last_activity_date, library_quantity as quantity`;
            /* Commented out — uncomment to restore extra fields:
            item_legacy_total_charges, item_price,
            EXTRACT(EPOCH FROM (NOW() - item_created_date)) / (24 * 60 * 60) as time_frame,
            CASE
              WHEN EXTRACT(EPOCH FROM (NOW() - item_created_date)) / (365.25 * 24 * 60 * 60) > 0
              THEN COALESCE(item_legacy_total_charges, 0) / (EXTRACT(EPOCH FROM (NOW() - item_created_date)) / (365.25 * 24 * 60 * 60))
              ELSE COALESCE(item_legacy_total_charges, 0)
            END as average_annual_turnover
            */
        fromClause = `FROM ${TABLE}`;
      }

      if (hasBisacFilter) {
        if (bisacParam.includes(',')) {
          const codes = bisacParam.split(',').map(c => c.trim());
          conditions.push(`${needsSubjectJoin ? 'bd.' : ''}bisac IN (${codes.map((_, i) => `$${paramIndex + i}`).join(', ')})`);
          params.push(...codes); paramIndex += codes.length;
        } else { conditions.push(`${needsSubjectJoin ? 'bd.' : ''}bisac ILIKE $${paramIndex}`); params.push(`%${bisacParam}%`); paramIndex++; }
      }

      if (hasGeographyFilter) {
        if (geographyParam.includes(',')) {
          const codes = geographyParam.split(',').map(c => c.trim());
          conditions.push(`${needsSubjectJoin ? 'bd.' : ''}geography IN (${codes.map((_, i) => `$${paramIndex + i}`).join(', ')})`);
          params.push(...codes); paramIndex += codes.length;
        } else { conditions.push(`${needsSubjectJoin ? 'bd.' : ''}geography ILIKE $${paramIndex}`); params.push(`%${geographyParam}%`); paramIndex++; }
      }

      if (hasExcludedLibrariesFilter) {
        const tokens = resolveLibraryTokens(excludedAvailabilityLibraryValues);
        if (tokens.length > 0) {
          const libraryParamIndex = paramIndex++;
          params.push(tokens);
          const outerTable = needsSubjectJoin ? 'bd' : TABLE;

          conditions.push(`NOT EXISTS (
            SELECT 1
            FROM ${TABLE} presence_item
            WHERE LOWER(TRIM(presence_item.catalog_title)) = LOWER(TRIM(${outerTable}.catalog_title))
              AND LOWER(TRIM(presence_item.catalog_author)) = LOWER(TRIM(${outerTable}.catalog_author))
              AND presence_item.item_status IS DISTINCT FROM 'AVAIL_SOON'
              AND LOWER(TRIM(presence_item.item_library_code)) = ANY($${libraryParamIndex}::text[])
          )`);
        }
      }

      if (hasExcludedPreviousLibrariesFilter) {
        const tokens = resolveLibraryTokens(excludedPreviousLibraryValues);
        if (tokens.length > 0) {
          const libraryParamIndex = paramIndex++;
          params.push(tokens);
          const outerTable = needsSubjectJoin ? 'bd' : TABLE;

          conditions.push(`NOT EXISTS (
            SELECT 1
            FROM ${TABLE} presence_item
            INNER JOIN transaction_history presence_history
              ON presence_history.item_barcode = presence_item.item_barcode
            WHERE LOWER(TRIM(presence_item.catalog_title)) = LOWER(TRIM(${outerTable}.catalog_title))
              AND LOWER(TRIM(presence_item.catalog_author)) = LOWER(TRIM(${outerTable}.catalog_author))
              AND presence_item.item_status IS DISTINCT FROM 'AVAIL_SOON'
              AND LOWER(TRIM(presence_history.trans_stat_station_library)) = ANY($${libraryParamIndex}::text[])
              AND presence_history.trans_stat_desc = 'Charge Item Part B'
          )`);
        }
      }

      if (hasDeiFilter) {
        if (deiValues.length === 1) {
          conditions.push(`EXISTS (SELECT 1 FROM dei_books db_filter WHERE db_filter.barcode = ${needsSubjectJoin ? 'bd.' : ''}item_barcode AND db_filter.dei_category ILIKE $${paramIndex})`);
          params.push(`%${deiValues[0]}%`);
          paramIndex++;
        } else {
          const deiPlaceholders = deiValues.map((_, i) => `$${paramIndex + i}`).join(', ');
          conditions.push(`EXISTS (SELECT 1 FROM dei_books db_filter WHERE db_filter.barcode = ${needsSubjectJoin ? 'bd.' : ''}item_barcode AND db_filter.dei_category IN (${deiPlaceholders}))`);
          params.push(...deiValues);
          paramIndex += deiValues.length;
        }
      }

      if (hasDoaFilter) conditions.push(`${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges < 2`);
      if (hasSubjectFilter) conditions.push(`(bs.subject IS NULL OR LENGTH(bs.subject) <= 50)`);
      conditions.push(`NOT EXISTS (SELECT 1 FROM active_exclusion_list el WHERE el.barcode = ${needsSubjectJoin ? 'bd.' : ''}item_barcode)`);

      const query = `
        ${selectClause}
        ${fromClause}
        ${conditions.length > 0 ? 'WHERE ' + conditions.join(' AND ') : ''}
        ORDER BY ${needsSubjectJoin ? 'bd.' : ''}item_barcode
        LIMIT ${RESULTS_LITE_MAX_ROWS}
      `;

      const result = await pool.query(query, params);
      // const items = result.rows.map(row => ({
      //   ...row,
      //   time_frame: parseFloat(row.time_frame) || 0,
      //   average_annual_turnover: parseFloat(row.average_annual_turnover) || 0
      // }));
      res.status(200).json({
        totalItems: result.rows.length,
        isLimited: result.rows.length === RESULTS_LITE_MAX_ROWS,
        limitMessage: result.rows.length === RESULTS_LITE_MAX_ROWS ? `Results limited to ${RESULTS_LITE_MAX_ROWS} items. Use more specific filters to see all matching items.` : null,
        items: result.rows
      });
    } catch (err) {
      console.error('PostgreSQL error details:', err);
      res.status(500).json({ error: 'An error occurred while querying the database.', details: err.message, code: err.code || 'UNKNOWN' });
    }
  });

  return router;
};