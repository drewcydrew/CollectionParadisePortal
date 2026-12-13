// Shared WHERE-clause builder for item searches over the main item table.
// Used by /api/results-lite (flat item list) and /api/transfer-targets
// (per library/collection aggregation of transfer candidates), so both
// routes apply exactly the same filters.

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

const MONTH_MS = 30 * 24 * 60 * 60 * 1000;
const YEAR_MS = 365 * 24 * 60 * 60 * 1000;

/**
 * Build the filter conditions for an item search.
 *
 * Every condition is tagged with a kind:
 *   - 'scope'    : which items are counted at all (library, collection, status, ...)
 *   - 'age'      : created-date criterion   (createdMonths / createdYears and max variants)
 *   - 'use'      : lifetime checkout count  (minCharges / maxCharges)
 *   - 'activity' : months since last active (inactiveMonths / maxInactiveMonths)
 *
 * Conditions keep the order results-lite has always used, so joining every
 * entry gives the same SQL as before.
 *
 * @param {object} query  Express req.query
 * @param {string} TABLE  main item table name
 * @returns {{ error: { status: number, body: object } } |
 *           { entries: {sql: string, kind: string}[], params: any[], needsSubjectJoin: boolean, fromClause: string, prefix: string }}
 */
function buildItemFilter(query, TABLE, { endpointName = 'results-lite' } = {}) {
  const { libraryCode, collectionCode, itemType: itemTypeParam, itemTypes: itemTypesParam, bisac: bisacParam, geography: geographyParam, dei: deiParam, status: statusParam, minCharges, maxCharges, inactiveMonths, maxInactiveMonths, createdYears, maxCreatedYears, createdMonths, maxCreatedMonths, doa, author, title, subject, excludedLibraries, excludedPreviousLibraries } = query;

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
  const deiValues = deiParam
    ? deiParam.split(',').map(value => value.trim()).filter(Boolean)
    : [];
  const activityDateField = hasSubjectFilter ? 'bd.item_last_activity_date' : 'item_last_activity_date';

  const entries = [{ sql: "item_status IS DISTINCT FROM 'AVAIL_SOON'", kind: 'scope' }];
  const params = [];
  let paramIndex = 1;
  const push = (sql, kind = 'scope') => entries.push({ sql, kind });

  if (statusParam) {
    const statuses = statusParam.split(',').map(s => s.trim().toLowerCase());
    const statusMap = {
      'missing': 'MISSING', 'lost': 'LOST-ASSUM', 'claimed': 'LOST-CLAIM',
      'intransit': 'INTRANSIT', 'on-loan': 'ON-LOAN', 'holds': 'HOLDS'
    };
    const validStatuses = [...Object.keys(statusMap), 'available'];
    const invalidStatuses = statuses.filter(s => !validStatuses.includes(s));
    if (invalidStatuses.length > 0) {
      return {
        error: {
          status: 400,
          body: {
            error: 'Invalid status parameter(s)',
            validOptions: validStatuses,
            invalidProvided: invalidStatuses,
            examples: [
              `/${endpointName}?status=missing`,
              `/${endpointName}?status=available`
            ]
          }
        }
      };
    }
    const availableRequested = statuses.includes('available');
    const otherDatabaseStatuses = statuses.filter(s => s !== 'available').map(s => statusMap[s]);
    const excludedStatuses = [...Object.values(statusMap), 'AVAIL_SOON'];
    if (availableRequested && otherDatabaseStatuses.length === 0) {
      const placeholders = excludedStatuses.map((_, i) => `$${paramIndex + i}`);
      push(`item_status NOT IN (${placeholders.join(', ')})`);
      params.push(...excludedStatuses); paramIndex += excludedStatuses.length;
    } else if (availableRequested && otherDatabaseStatuses.length > 0) {
      const inPlaceholders = otherDatabaseStatuses.map((_, i) => `$${paramIndex + i}`);
      paramIndex += otherDatabaseStatuses.length;
      const notInPlaceholders = excludedStatuses.map((_, i) => `$${paramIndex + i}`);
      push(`(item_status IN (${inPlaceholders.join(', ')}) OR item_status NOT IN (${notInPlaceholders.join(', ')}))`);
      params.push(...otherDatabaseStatuses, ...excludedStatuses); paramIndex += excludedStatuses.length;
    } else if (otherDatabaseStatuses.length === 1) {
      push(`item_status = $${paramIndex}`); params.push(otherDatabaseStatuses[0]); paramIndex++;
    } else {
      const statusPlaceholders = otherDatabaseStatuses.map((_, i) => `$${paramIndex + i}`);
      push(`item_status IN (${statusPlaceholders.join(', ')})`);
      params.push(...otherDatabaseStatuses); paramIndex += otherDatabaseStatuses.length;
    }
  }

  if (libraryCode) {
    const normalizedLibraryCodes = String(libraryCode)
      .split(',')
      .map(code => code.trim())
      .filter(Boolean);

    if (normalizedLibraryCodes.length > 0) {
      if (normalizedLibraryCodes.length === 1) {
        push(`LOWER(item_library_code) = LOWER($${paramIndex})`);
        params.push(normalizedLibraryCodes[0]);
        paramIndex++;
      } else {
        const libraryPlaceholders = normalizedLibraryCodes.map((_, i) => `$${paramIndex + i}`).join(', ');
        push(`LOWER(item_library_code) IN (${libraryPlaceholders})`);
        params.push(...normalizedLibraryCodes.map(code => code.toLowerCase()));
        paramIndex += normalizedLibraryCodes.length;
      }
    }
  }

  if (collectionCode) {
    const normalizedCollectionCodes = String(collectionCode)
      .split(',')
      .map(code => code.trim())
      .filter(Boolean);

    if (normalizedCollectionCodes.length > 0) {
      if (normalizedCollectionCodes.length === 1) {
        push(`LOWER(item_collection) = LOWER($${paramIndex})`);
        params.push(normalizedCollectionCodes[0]);
        paramIndex++;
      } else {
        const collectionPlaceholders = normalizedCollectionCodes.map((_, i) => `$${paramIndex + i}`).join(', ');
        push(`LOWER(item_collection) IN (${collectionPlaceholders})`);
        params.push(...normalizedCollectionCodes.map(code => code.toLowerCase()));
        paramIndex += normalizedCollectionCodes.length;
      }
    }
  }

  if (hasAuthorFilter) {
    const authorConditions = [];
    author.trim().split(/\s+/).forEach(word => { authorConditions.push(`catalog_author ILIKE $${paramIndex}`); params.push(`%${word}%`); paramIndex++; });
    push(`(${authorConditions.join(' AND ')})`);
  }
  if (hasTitleFilter) { push(`catalog_title ILIKE $${paramIndex}`); params.push(`%${title}%`); paramIndex++; }
  if (hasSubjectFilter) { push(`bs.subject ILIKE $${paramIndex}`); params.push(`%${subject}%`); paramIndex++; }
  if (hasItemTypeFilter) {
    if (itemTypeValues.length === 1) {
      push(`LOWER(item_type) = LOWER($${paramIndex})`);
      params.push(itemTypeValues[0]);
      paramIndex++;
    } else {
      const itemTypePlaceholders = itemTypeValues.map((_, i) => `$${paramIndex + i}`).join(', ');
      push(`LOWER(item_type) IN (${itemTypePlaceholders})`);
      params.push(...itemTypeValues.map(value => value.toLowerCase()));
      paramIndex += itemTypeValues.length;
    }
  }

  // Transfer criteria: use, activity, age
  if (minChargesValue !== null) { push(`item_legacy_total_charges >= $${paramIndex}`, 'use'); params.push(minChargesValue); paramIndex++; }
  if (maxChargesValue !== null) { push(`item_legacy_total_charges <= $${paramIndex}`, 'use'); params.push(maxChargesValue); paramIndex++; }
  const normalizedLastActivityDate = `COALESCE(CASE WHEN ${activityDateField} IS NULL OR ${activityDateField} < '1970-01-01' THEN CURRENT_DATE ELSE ${activityDateField} END, CURRENT_DATE)`;
  if (inactiveMonthsValue !== null) { push(`${normalizedLastActivityDate} <= $${paramIndex}`, 'activity'); params.push(new Date(Date.now() - inactiveMonthsValue * MONTH_MS)); paramIndex++; }
  if (maxInactiveMonthsValue !== null) { push(`${normalizedLastActivityDate} >= $${paramIndex}`, 'activity'); params.push(new Date(Date.now() - (maxInactiveMonthsValue + 1) * MONTH_MS)); paramIndex++; }
  if (createdYearsValue !== null) { push(`item_created_date <= $${paramIndex}`, 'age'); params.push(new Date(Date.now() - createdYearsValue * YEAR_MS)); paramIndex++; }
  if (maxCreatedYearsValue !== null) { push(`item_created_date >= $${paramIndex}`, 'age'); params.push(new Date(Date.now() - (maxCreatedYearsValue + 1) * YEAR_MS)); paramIndex++; }
  if (createdMonthsValue !== null) { push(`item_created_date <= $${paramIndex}`, 'age'); params.push(new Date(Date.now() - createdMonthsValue * MONTH_MS)); paramIndex++; }
  if (maxCreatedMonthsValue !== null) { push(`item_created_date >= $${paramIndex}`, 'age'); params.push(new Date(Date.now() - maxCreatedMonthsValue * MONTH_MS)); paramIndex++; }

  const needsSubjectJoin = hasSubjectFilter;
  const prefix = needsSubjectJoin ? 'bd.' : '';
  let fromClause;

  if (needsSubjectJoin) {
    fromClause = `FROM ${TABLE} bd LEFT JOIN ${BARCODE_TABLE} bs ON bd.item_barcode = bs.item_barcode`;
    for (const entry of entries) {
      const condition = entry.sql;
      if (condition.includes('item_') && !condition.includes('bd.') && !condition.includes('bs.')) entry.sql = condition.replace(/item_/g, 'bd.item_');
      else if (condition.includes('catalog_') && !condition.includes('bd.') && !condition.includes('bs.')) entry.sql = condition.replace(/catalog_/g, 'bd.catalog_');
    }
  } else {
    fromClause = `FROM ${TABLE}`;
  }

  if (hasBisacFilter) {
    if (bisacParam.includes(',')) {
      const codes = bisacParam.split(',').map(c => c.trim());
      push(`${prefix}bisac IN (${codes.map((_, i) => `$${paramIndex + i}`).join(', ')})`);
      params.push(...codes); paramIndex += codes.length;
    } else { push(`${prefix}bisac ILIKE $${paramIndex}`); params.push(`%${bisacParam}%`); paramIndex++; }
  }

  if (hasGeographyFilter) {
    if (geographyParam.includes(',')) {
      const codes = geographyParam.split(',').map(c => c.trim());
      push(`${prefix}geography IN (${codes.map((_, i) => `$${paramIndex + i}`).join(', ')})`);
      params.push(...codes); paramIndex += codes.length;
    } else { push(`${prefix}geography ILIKE $${paramIndex}`); params.push(`%${geographyParam}%`); paramIndex++; }
  }

  if (excludedAvailabilityLibraryValues.length > 0) {
    const tokens = resolveLibraryTokens(excludedAvailabilityLibraryValues);
    if (tokens.length > 0) {
      const libraryParamIndex = paramIndex++;
      params.push(tokens);
      const outerTable = needsSubjectJoin ? 'bd' : TABLE;

      push(`NOT EXISTS (
            SELECT 1
            FROM ${TABLE} presence_item
            WHERE LOWER(TRIM(presence_item.catalog_title)) = LOWER(TRIM(${outerTable}.catalog_title))
              AND LOWER(TRIM(presence_item.catalog_author)) = LOWER(TRIM(${outerTable}.catalog_author))
              AND presence_item.item_status IS DISTINCT FROM 'AVAIL_SOON'
              AND LOWER(TRIM(presence_item.item_library_code)) = ANY($${libraryParamIndex}::text[])
          )`);
    }
  }

  if (excludedPreviousLibraryValues.length > 0) {
    const tokens = resolveLibraryTokens(excludedPreviousLibraryValues);
    if (tokens.length > 0) {
      const libraryParamIndex = paramIndex++;
      params.push(tokens);
      const outerTable = needsSubjectJoin ? 'bd' : TABLE;

      push(`NOT EXISTS (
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

  if (deiValues.length > 0) {
    if (deiValues.length === 1) {
      push(`EXISTS (SELECT 1 FROM dei_books db_filter WHERE db_filter.barcode = ${prefix}item_barcode AND db_filter.dei_category ILIKE $${paramIndex})`);
      params.push(`%${deiValues[0]}%`);
      paramIndex++;
    } else {
      const deiPlaceholders = deiValues.map((_, i) => `$${paramIndex + i}`).join(', ');
      push(`EXISTS (SELECT 1 FROM dei_books db_filter WHERE db_filter.barcode = ${prefix}item_barcode AND db_filter.dei_category IN (${deiPlaceholders}))`);
      params.push(...deiValues);
      paramIndex += deiValues.length;
    }
  }

  if (doaValue) push(`${prefix}item_legacy_total_charges < 2`);
  if (hasSubjectFilter) push(`(bs.subject IS NULL OR LENGTH(bs.subject) <= 50)`);
  push(`NOT EXISTS (SELECT 1 FROM active_exclusion_list el WHERE el.barcode = ${prefix}item_barcode)`);

  return { entries, params, needsSubjectJoin, fromClause, prefix, activityDateExpr: normalizedLastActivityDate };
}

module.exports = {
  STATION_TO_LIBRARY_MAP,
  resolveLibraryTokens,
  buildItemFilter
};
