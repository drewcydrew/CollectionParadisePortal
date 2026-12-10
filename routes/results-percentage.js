const express = require('express');
const router = express.Router();

module.exports = function(pool, TABLES, cache) {
  // GET /api/results-percentage
  //
  // Returns, for each library and collection, what percentage of their items
  // match the given criteria filters.
  //
  // Denominator (total items): narrowed only by libraryCode / collectionCode params.
  // Numerator (matching items): all filters applied (status, bisac, geography,
  //   author, title, subject, charges, inactivity, age, doa, etc.).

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
      const {
        libraryCode, collectionCode,
        bisac: bisacParam, geography: geographyParam,
        status: statusParam,
        minCharges, maxCharges,
        inactiveMonths, maxInactiveMonths,
        createdYears, maxCreatedYears,
        createdMonths, maxCreatedMonths,
        doa, author, title, subject
      } = req.query;

      const TABLE = TABLES.SEARCHTABLE;
      const BARCODE_TABLE = 'barcodesearch';
      const MIN_TURNOVER_AGE_DAYS = 1095;

      // ── Parse numeric / boolean params ──────────────────────────────────────
      const minChargesValue      = minCharges      ? parseInt(minCharges, 10)      : null;
      const maxChargesValue      = maxCharges      ? parseInt(maxCharges, 10)      : null;
      const inactiveMonthsValue  = inactiveMonths  ? parseInt(inactiveMonths, 10)  : null;
      const maxInactiveMonthsValue = maxInactiveMonths ? parseInt(maxInactiveMonths, 10) : null;
      const createdYearsValue    = createdYears    ? parseInt(createdYears, 10)    : null;
      const maxCreatedYearsValue = maxCreatedYears ? parseInt(maxCreatedYears, 10) : null;
      const createdMonthsValue   = createdMonths   ? parseInt(createdMonths, 10)   : null;
      const maxCreatedMonthsValue = maxCreatedMonths ? parseInt(maxCreatedMonths, 10) : null;
      const doaValue = doa === 'true' || doa === '1';

      const hasMinChargesFilter      = minChargesValue      !== null;
      const hasMaxChargesFilter      = maxChargesValue      !== null;
      const hasInactivityFilter      = inactiveMonthsValue  !== null;
      const hasMaxInactivityFilter   = maxInactiveMonthsValue !== null;
      const hasCreatedYearsFilter    = createdYearsValue    !== null;
      const hasMaxCreatedYearsFilter = maxCreatedYearsValue !== null;
      const hasCreatedMonthsFilter   = createdMonthsValue   !== null;
      const hasMaxCreatedMonthsFilter = maxCreatedMonthsValue !== null;
      const hasDoaFilter      = doaValue;
      const hasAuthorFilter   = author    && author.trim().length > 0;
      const hasTitleFilter    = title     && title.trim().length > 0;
      const hasSubjectFilter  = subject   && subject.trim().length > 0;
      const hasBisacFilter    = bisacParam    && bisacParam.trim().length > 0;
      const hasGeographyFilter = geographyParam && geographyParam.trim().length > 0;

      // When subject is filtered we need to LEFT JOIN with barcodesearch
      const needsSubjectJoin = hasSubjectFilter;

      // ── SCOPE conditions ─────────────────────────────────────────────────────
      // Only libraryCode / collectionCode narrow the denominator.
      // These use bare column names (no table alias) — they go into the
      // un-joined scope subquery as-is.
      let scopeConditions = [];
      let scopeParams     = [];
      let scopeParamIndex = 1;

      if (libraryCode) {
        const codes = libraryCode.split(',').map(c => c.trim()).filter(Boolean);
        if (codes.length === 1) {
          scopeConditions.push(`LOWER(item_library_code) = LOWER($${scopeParamIndex})`);
          scopeParams.push(codes[0]);
          scopeParamIndex++;
        } else if (codes.length > 1) {
          const placeholders = codes.map((_, i) => `LOWER($${scopeParamIndex + i})`).join(', ');
          scopeConditions.push(`LOWER(item_library_code) IN (${placeholders})`);
          scopeParams.push(...codes);
          scopeParamIndex += codes.length;
        }
      }

      if (collectionCode) {
        if (collectionCode.includes(',')) {
          const codes = collectionCode.split(',').map(c => c.trim());
          const placeholders = codes.map((_, i) => `$${scopeParamIndex + i}`).join(', ');
          scopeConditions.push(`item_collection IN (${placeholders})`);
          scopeParams.push(...codes);
          scopeParamIndex += codes.length;
        } else {
          scopeConditions.push(`item_collection ILIKE $${scopeParamIndex}`);
          scopeParams.push(`%${collectionCode}%`);
          scopeParamIndex++;
        }
      }

      // (No date-based exclusions — items with legacy/corrupt dates from the LMS are still counted,
      //  matching chartdata-detailed behaviour)

      // ── CRITERIA conditions ──────────────────────────────────────────────────
      // Everything else — these define the numerator.
      // Built with bare column names; prefixing applied later for the subject join path.
      let criteriaConditions = [];
      let criteriaParams     = [];
      let criteriaParamIndex = scopeParamIndex; // continues numbering from scope
      let appliedFilters     = [];

      // Status filter
      if (statusParam) {
        const statuses = statusParam.split(',').map(s => s.trim().toLowerCase());
        const statusMap = {
          'missing':   'MISSING',
          'lost':      'LOST-ASSUM',
          'claimed':   'LOST-CLAIM',
          'intransit': 'INTRANSIT',
          'on-loan':   'ON-LOAN',
          'holds':     'HOLDS'
        };
        const validStatuses   = [...Object.keys(statusMap), 'available'];
        const invalidStatuses = statuses.filter(s => !validStatuses.includes(s));

        if (invalidStatuses.length > 0) {
          return res.status(400).json({
            error: 'Invalid status parameter(s)',
            validOptions: validStatuses,
            invalidProvided: invalidStatuses,
            examples: [
              '/api/results-percentage?status=missing',
              '/api/results-percentage?status=lost,claimed',
              '/api/results-percentage?status=on-loan,available'
            ]
          });
        }

        const availableRequested    = statuses.includes('available');
        const otherStatuses         = statuses.filter(s => s !== 'available');
        const otherDatabaseStatuses = otherStatuses.map(s => statusMap[s]);
        const excludedStatuses      = Object.values(statusMap);

        if (availableRequested && otherDatabaseStatuses.length === 0) {
          const placeholders = excludedStatuses.map((_, i) => `$${criteriaParamIndex + i}`);
          criteriaConditions.push(`item_status NOT IN (${placeholders.join(', ')})`);
          criteriaParams.push(...excludedStatuses);
          criteriaParamIndex += excludedStatuses.length;
        } else if (availableRequested && otherDatabaseStatuses.length > 0) {
          const inPlaceholders = otherDatabaseStatuses.map((_, i) => `$${criteriaParamIndex + i}`);
          criteriaParamIndex += otherDatabaseStatuses.length;
          const notInPlaceholders = excludedStatuses.map((_, i) => `$${criteriaParamIndex + i}`);
          criteriaConditions.push(`(item_status IN (${inPlaceholders.join(', ')}) OR item_status NOT IN (${notInPlaceholders.join(', ')}))`);
          criteriaParams.push(...otherDatabaseStatuses, ...excludedStatuses);
          criteriaParamIndex += excludedStatuses.length;
        } else if (otherDatabaseStatuses.length === 1) {
          criteriaConditions.push(`item_status = $${criteriaParamIndex}`);
          criteriaParams.push(otherDatabaseStatuses[0]);
          criteriaParamIndex++;
        } else {
          const statusPlaceholders = otherDatabaseStatuses.map((_, i) => `$${criteriaParamIndex + i}`);
          criteriaConditions.push(`item_status IN (${statusPlaceholders.join(', ')})`);
          criteriaParams.push(...otherDatabaseStatuses);
          criteriaParamIndex += otherDatabaseStatuses.length;
        }
        appliedFilters.push({ type: 'status', status: statusParam });
      }

      if (hasAuthorFilter) {
        const authorWords = author.trim().split(/\s+/);
        const authorConds = [];
        authorWords.forEach(word => {
          authorConds.push(`catalog_author ILIKE $${criteriaParamIndex}`);
          criteriaParams.push(`%${word}%`);
          criteriaParamIndex++;
        });
        criteriaConditions.push(`(${authorConds.join(' AND ')})`);
        appliedFilters.push({ type: 'author', author });
      }

      if (hasTitleFilter) {
        criteriaConditions.push(`catalog_title ILIKE $${criteriaParamIndex}`);
        criteriaParams.push(`%${title}%`);
        criteriaParamIndex++;
        appliedFilters.push({ type: 'title', title });
      }

      if (hasSubjectFilter) {
        // bs. prefix is intentional — this condition belongs to the join path only
        criteriaConditions.push(`bs.subject ILIKE $${criteriaParamIndex}`);
        criteriaParams.push(`%${subject}%`);
        criteriaParamIndex++;
        appliedFilters.push({ type: 'subject', subject });
        // Exclude records with overly long subjects (mirrors resultsnew behaviour)
        criteriaConditions.push(`(bs.subject IS NULL OR LENGTH(bs.subject) <= 50)`);
      }

      if (hasBisacFilter) {
        if (bisacParam.includes(',')) {
          const codes = bisacParam.split(',').map(c => c.trim());
          const placeholders = codes.map((_, i) => `$${criteriaParamIndex + i}`).join(', ');
          criteriaConditions.push(`bisac IN (${placeholders})`);
          criteriaParams.push(...codes);
          criteriaParamIndex += codes.length;
        } else {
          criteriaConditions.push(`bisac ILIKE $${criteriaParamIndex}`);
          criteriaParams.push(`%${bisacParam}%`);
          criteriaParamIndex++;
        }
        appliedFilters.push({ type: 'bisac', bisac: bisacParam });
      }

      if (hasGeographyFilter) {
        if (geographyParam.includes(',')) {
          const codes = geographyParam.split(',').map(c => c.trim());
          const placeholders = codes.map((_, i) => `$${criteriaParamIndex + i}`).join(', ');
          criteriaConditions.push(`geography IN (${placeholders})`);
          criteriaParams.push(...codes);
          criteriaParamIndex += codes.length;
        } else {
          criteriaConditions.push(`geography ILIKE $${criteriaParamIndex}`);
          criteriaParams.push(`%${geographyParam}%`);
          criteriaParamIndex++;
        }
        appliedFilters.push({ type: 'geography', geography: geographyParam });
      }

      if (hasMinChargesFilter) {
        criteriaConditions.push(`item_legacy_total_charges >= $${criteriaParamIndex}`);
        criteriaParams.push(minChargesValue);
        criteriaParamIndex++;
        appliedFilters.push({ type: 'minCharges', minCharges: minChargesValue });
      }

      if (hasMaxChargesFilter) {
        criteriaConditions.push(`item_legacy_total_charges <= $${criteriaParamIndex}`);
        criteriaParams.push(maxChargesValue);
        criteriaParamIndex++;
        appliedFilters.push({ type: 'maxCharges', maxCharges: maxChargesValue });
      }

      if (hasInactivityFilter) {
        const deadDate = new Date(Date.now() - inactiveMonthsValue * 30 * 24 * 60 * 60 * 1000);
        criteriaConditions.push(`item_last_activity_date <= $${criteriaParamIndex}`);
        criteriaParams.push(deadDate);
        criteriaParamIndex++;
        appliedFilters.push({ type: 'inactivity', inactiveMonths: inactiveMonthsValue });
      }

      if (hasMaxInactivityFilter) {
        const maxDeadDate = new Date(Date.now() - (maxInactiveMonthsValue + 1) * 30 * 24 * 60 * 60 * 1000);
        criteriaConditions.push(`item_last_activity_date >= $${criteriaParamIndex}`);
        criteriaParams.push(maxDeadDate);
        criteriaParamIndex++;
        appliedFilters.push({ type: 'maxInactivity', maxInactiveMonths: maxInactiveMonthsValue });
      }

      if (hasCreatedYearsFilter) {
        const oldDate = new Date(Date.now() - createdYearsValue * 365 * 24 * 60 * 60 * 1000);
        criteriaConditions.push(`item_created_date <= $${criteriaParamIndex}`);
        criteriaParams.push(oldDate);
        criteriaParamIndex++;
        appliedFilters.push({ type: 'createdYears', createdYears: createdYearsValue });
      }

      if (hasMaxCreatedYearsFilter) {
        const maxOldDate = new Date(Date.now() - (maxCreatedYearsValue + 1) * 365 * 24 * 60 * 60 * 1000);
        criteriaConditions.push(`item_created_date >= $${criteriaParamIndex}`);
        criteriaParams.push(maxOldDate);
        criteriaParamIndex++;
        appliedFilters.push({ type: 'maxCreatedYears', maxCreatedYears: maxCreatedYearsValue });
      }

      if (hasCreatedMonthsFilter) {
        const oldDate = new Date(Date.now() - createdMonthsValue * 30 * 24 * 60 * 60 * 1000);
        criteriaConditions.push(`item_created_date <= $${criteriaParamIndex}`);
        criteriaParams.push(oldDate);
        criteriaParamIndex++;
        appliedFilters.push({ type: 'createdMonths', createdMonths: createdMonthsValue });
      }

      if (hasMaxCreatedMonthsFilter) {
        const maxOldDate = new Date(Date.now() - maxCreatedMonthsValue * 30 * 24 * 60 * 60 * 1000);
        criteriaConditions.push(`item_created_date >= $${criteriaParamIndex}`);
        criteriaParams.push(maxOldDate);
        criteriaParamIndex++;
        appliedFilters.push({ type: 'maxCreatedMonths', maxCreatedMonths: maxCreatedMonthsValue });
      }

      if (hasDoaFilter) {
        criteriaConditions.push(`item_legacy_total_charges < 2`);
        appliedFilters.push({ type: 'doa', doa: doaValue });
      }

      // ── Build combined params array ──────────────────────────────────────────
      // scopeConditions reference $1...$scopeParams.length
      // criteriaConditions reference $scopeParams.length+1...$total
      const allParams = [...scopeParams, ...criteriaParams];

      // ── Lost-status exclusion ────────────────────────────────────────────────
      // MISSING / LOST-ASSUM / LOST-CLAIM are excluded from counts and percentages
      // unless the user explicitly requested those statuses via ?status=.
      // item_legacy_total_charges is exempt (historic charges remain valid).
      const LOST_STATUSES = ['MISSING', 'LOST-ASSUM', 'LOST-CLAIM'];
      const lostStatusKeys = ['missing', 'lost', 'claimed'];
      const requestedStatuses = statusParam ? statusParam.split(',').map(s => s.trim().toLowerCase()) : [];
      const shouldExcludeLostStatuses = !requestedStatuses.some(s => lostStatusKeys.includes(s));

      let lostPlaceholders = '';
      if (shouldExcludeLostStatuses) {
        const lostStart = allParams.length + 1;
        lostPlaceholders = LOST_STATUSES.map((_, i) => `$${lostStart + i}`).join(', ');
        allParams.push(...LOST_STATUSES);
      }

      // ── Helper: apply bd. prefix for the subject-join path ───────────────────
      // The filtered subquery aliases bookdatadev as bd and joins barcodesearch as bs.
      // Conditions that reference bs.* are already correctly prefixed; everything
      // else needs a bd. table prefix.
      function prefixBd(conditions) {
        return conditions.map(c => {
          if (c.includes('bs.')) return c; // already has explicit table reference
          return c
            .replace(/\bitem_/g, 'bd.item_')
            .replace(/\bcatalog_/g, 'bd.catalog_')
            .replace(/\bbisac\b/g, 'bd.bisac')
            .replace(/\bgeography\b/g, 'bd.geography');
        });
      }

      // Conditions used in the scope subquery (always bare column names)
      // Lost statuses and AVAIL_SOON are excluded from the denominator so percentages reflect only available/on-loan items
      const scopeCountConditions = shouldExcludeLostStatuses
        ? [...scopeConditions, `item_status NOT IN (${lostPlaceholders})`, `item_status != 'AVAIL_SOON'`]
        : [...scopeConditions, `item_status != 'AVAIL_SOON'`];
      const scopeWhereClause = scopeCountConditions.length > 0
        ? `WHERE ${scopeCountConditions.join(' AND ')}`
        : '';

      // Conditions used in the filtered subquery
      const allConditions = [...scopeConditions, ...criteriaConditions];
      const filteredConditions = needsSubjectJoin ? prefixBd(allConditions) : allConditions;
      const filteredWhereClause = filteredConditions.length > 0
        ? `WHERE ${filteredConditions.join(' AND ')}`
        : '';

      // FROM clause for the filtered subquery
      const filteredFrom = needsSubjectJoin
        ? `${TABLE} bd LEFT JOIN ${BARCODE_TABLE} bs ON bd.item_barcode = bs.item_barcode`
        : TABLE;

      // Column references in filtered subquery depend on alias
      const libCol            = needsSubjectJoin ? 'bd.item_library_code'        : 'item_library_code';
      const colCol            = needsSubjectJoin ? 'bd.item_collection'           : 'item_collection';
      const barcCol           = needsSubjectJoin ? 'bd.item_barcode'              : 'item_barcode';
      const chargesCol        = needsSubjectJoin ? 'bd.item_legacy_total_charges' : 'item_legacy_total_charges';
      const timeFrameCol      = needsSubjectJoin ? 'bd.time_frame'               : 'time_frame';
      const statusCol         = needsSubjectJoin ? 'bd.item_status'               : 'item_status';
      const annualTurnoverCol = needsSubjectJoin ? 'bd.average_annual_turnover'   : 'average_annual_turnover';
      const createdDateCol    = needsSubjectJoin ? 'bd.item_created_date'          : 'item_created_date';
      const scopeTurnoverEligibleExpr = `item_created_date IS NOT NULL AND item_created_date <= NOW() - INTERVAL '${MIN_TURNOVER_AGE_DAYS} days'`;
      const filteredTurnoverEligibleExpr = `${createdDateCol} IS NOT NULL AND ${createdDateCol} <= NOW() - INTERVAL '${MIN_TURNOVER_AGE_DAYS} days'`;

      // Conditional count expressions for lost-status and AVAIL_SOON exclusion
      const filteredCountExpr = shouldExcludeLostStatuses
        ? `COUNT(DISTINCT CASE WHEN ${statusCol} NOT IN (${lostPlaceholders}) AND ${statusCol} != 'AVAIL_SOON' THEN ${barcCol} ELSE NULL END)`
        : `COUNT(DISTINCT CASE WHEN ${statusCol} != 'AVAIL_SOON' THEN ${barcCol} ELSE NULL END)`;
      const filteredIncludedStatusExpr = shouldExcludeLostStatuses
        ? `${statusCol} NOT IN (${lostPlaceholders}) AND ${statusCol} != 'AVAIL_SOON'`
        : `${statusCol} != 'AVAIL_SOON'`;
      const goneMissingExpr = shouldExcludeLostStatuses
        ? `COUNT(DISTINCT CASE WHEN ${statusCol} IN (${lostPlaceholders}) THEN ${barcCol} ELSE NULL END)`
        : `0`;
      const acquiredLastYearExpr = shouldExcludeLostStatuses
        ? `COUNT(DISTINCT CASE WHEN ${createdDateCol} >= NOW() - INTERVAL '1 year' AND ${statusCol} NOT IN (${lostPlaceholders}) AND ${statusCol} != 'AVAIL_SOON' THEN ${barcCol} ELSE NULL END)`
        : `COUNT(DISTINCT CASE WHEN ${createdDateCol} >= NOW() - INTERVAL '1 year' AND ${statusCol} != 'AVAIL_SOON' THEN ${barcCol} ELSE NULL END)`;
      const acquiredLast5YearsExpr = shouldExcludeLostStatuses
        ? `COUNT(DISTINCT CASE WHEN ${createdDateCol} >= NOW() - INTERVAL '5 years' AND ${statusCol} NOT IN (${lostPlaceholders}) AND ${statusCol} != 'AVAIL_SOON' THEN ${barcCol} ELSE NULL END)`
        : `COUNT(DISTINCT CASE WHEN ${createdDateCol} >= NOW() - INTERVAL '5 years' AND ${statusCol} != 'AVAIL_SOON' THEN ${barcCol} ELSE NULL END)`;

      // ── Single query grouped by library + collection ─────────────────────────
      const byLibraryCollectionQuery = `
        SELECT
          scope.library_code,
          scope.collection_code,
          scope.total_count,
          scope.turnover_eligible_count,
          COALESCE(f.filtered_count, 0) AS filtered_count,
          COALESCE(f.total_charges, 0) AS total_charges,
          COALESCE(f.total_days, 0) AS total_days,
          COALESCE(f.total_charges_turnover_eligible, 0) AS total_charges_turnover_eligible,
          COALESCE(f.total_annual_turnover, 0) AS total_annual_turnover,
          COALESCE(f.on_loan_count, 0) AS on_loan_count,
          COALESCE(f.on_shelf_count, 0) AS on_shelf_count,
          COALESCE(f.gone_missing_count, 0) AS gone_missing_count,
          COALESCE(f.acquired_last_year, 0) AS acquired_last_year,
          COALESCE(f.acquired_last_5_years, 0) AS acquired_last_5_years,
          ROUND(
            COALESCE(f.filtered_count, 0)::numeric / NULLIF(scope.total_count, 0) * 100,
            2
          ) AS percentage,
          cap.capacity_metres,
          cap.average_width
        FROM (
          SELECT
            item_library_code AS library_code,
            item_collection AS collection_code,
            COUNT(*) AS total_count,
            COUNT(CASE WHEN ${scopeTurnoverEligibleExpr} THEN 1 ELSE NULL END) AS turnover_eligible_count
          FROM ${TABLE}
          ${scopeWhereClause}
          GROUP BY item_library_code, item_collection
        ) scope
        LEFT JOIN (
          SELECT
            ${libCol} AS library_code,
            ${colCol} AS collection_code,
            ${filteredCountExpr} AS filtered_count,
            SUM(CASE WHEN ${filteredIncludedStatusExpr} THEN COALESCE(${chargesCol}, 0) ELSE 0 END) AS total_charges,
            SUM(CASE WHEN ${filteredIncludedStatusExpr} THEN COALESCE(${timeFrameCol}, 0) ELSE 0 END) AS total_days,
            SUM(CASE WHEN ${filteredTurnoverEligibleExpr} THEN COALESCE(${chargesCol}, 0) ELSE 0 END) AS total_charges_turnover_eligible,
            SUM(CASE WHEN ${filteredTurnoverEligibleExpr} THEN COALESCE(${annualTurnoverCol}, 0) ELSE 0 END) AS total_annual_turnover,
            COUNT(DISTINCT CASE WHEN ${statusCol} IN ('ON-LOAN', 'HOLDS', 'INTRANSIT', 'INSTRANSIT') THEN ${barcCol} ELSE NULL END) AS on_loan_count,
            COUNT(DISTINCT CASE WHEN COALESCE(${statusCol}, '') NOT IN ('ON-LOAN', 'HOLDS', 'INTRANSIT', 'INSTRANSIT', 'AVAIL_SOON', 'MISSING', 'LOST-ASSUM', 'LOST-CLAIM') THEN ${barcCol} ELSE NULL END) AS on_shelf_count,
            ${goneMissingExpr} AS gone_missing_count,
            ${acquiredLastYearExpr} AS acquired_last_year,
            ${acquiredLast5YearsExpr} AS acquired_last_5_years
          FROM ${filteredFrom}
          ${filteredWhereClause}
          GROUP BY ${libCol}, ${colCol}
        ) f ON scope.library_code = f.library_code AND scope.collection_code = f.collection_code
        LEFT JOIN library_collection_capacity cap
          ON scope.library_code = cap.item_library_code AND scope.collection_code = cap.item_collection
        ORDER BY scope.library_code ASC, scope.collection_code ASC
      `;

      const crossResult = await pool.query(byLibraryCollectionQuery, allParams);

      // ── Aggregate into nested structure ──────────────────────────────────────
      const libraryMap = new Map();
      for (const r of crossResult.rows) {
        const libCode = r.library_code;
        if (!libraryMap.has(libCode)) {
          libraryMap.set(libCode, { totalItems: 0, turnoverEligibleItems: 0, matchingItems: 0, totalCheckouts: 0, totalAnnualTurnover: 0, onLoanCount: 0, onShelfCount: 0, goneMissingCount: 0, acquiredLastYearCount: 0, acquiredLast5YearsCount: 0, collections: [] });
        }
        const lib = libraryMap.get(libCode);
        const rowTotal          = parseInt(r.total_count);
        const rowTurnoverEligible = parseInt(r.turnover_eligible_count) || 0;
        const rowMatching       = parseInt(r.filtered_count);
        const rowCharges        = parseInt(r.total_charges);
        const rowTotalDays      = parseInt(r.total_days) || 0;
        const rowChargesTurnoverEligible = parseInt(r.total_charges_turnover_eligible);
        const rowAnnualTurnover = parseFloat(r.total_annual_turnover) || 0;
        const rowOnLoan         = parseInt(r.on_loan_count);
        const rowOnShelf        = parseInt(r.on_shelf_count) || 0;
        const rowGoneMissing      = parseInt(r.gone_missing_count) || 0;
        const rowAcquiredLastYear  = parseInt(r.acquired_last_year) || 0;
        const rowAcquiredLast5Years = parseInt(r.acquired_last_5_years) || 0;
        lib.totalItems             += rowTotal;
        lib.turnoverEligibleItems  += rowTurnoverEligible;
        lib.matchingItems          += rowMatching;
        lib.totalCheckouts         += rowCharges;
        lib.totalCheckoutsTurnoverEligible = (lib.totalCheckoutsTurnoverEligible || 0) + rowChargesTurnoverEligible;
        lib.totalAnnualTurnover    += rowAnnualTurnover;
        lib.onLoanCount            += rowOnLoan;
        lib.onShelfCount           += rowOnShelf;
        lib.goneMissingCount       += rowGoneMissing;
        lib.acquiredLastYearCount  += rowAcquiredLastYear;
        lib.acquiredLast5YearsCount += rowAcquiredLast5Years;
        lib.collections.push({
          collectionCode:          r.collection_code,
          matchingItems:           rowMatching,
          totalItems:              rowTotal,
          turnoverEligibleItems:   rowTurnoverEligible,
          matchingItemsIncludingLost: rowMatching + rowGoneMissing,
          percentage:              parseFloat(r.percentage),
          totalCheckouts:          rowCharges,
          totalDays:               rowTotalDays,
          totalCheckoutsTurnoverEligible: rowChargesTurnoverEligible,
          averageAnnualCheckouts:  rowTurnoverEligible > 0 ? parseFloat((rowAnnualTurnover / rowTurnoverEligible).toFixed(2)) : 0,
          acquiredLastYear:        rowAcquiredLastYear,
          acquiredLast5Years:      rowAcquiredLast5Years,
          onLoan:                  rowOnLoan,
          onShelf:                 rowOnShelf,
          goneMissing:             rowGoneMissing,
          capacity:                r.capacity_metres !== null ? parseFloat(r.capacity_metres) : null,
          averageWidth:            r.average_width !== null ? parseFloat(r.average_width) : null
        });
      }

      const byLibrary = Array.from(libraryMap.entries()).map(([libraryCode, lib]) => ({
        libraryCode,
        matchingItems:           lib.matchingItems,
        totalItems:              lib.totalItems,
        turnoverEligibleItems:   lib.turnoverEligibleItems,
        matchingItemsIncludingLost: lib.matchingItems + lib.goneMissingCount,
        percentage:              lib.totalItems > 0
          ? parseFloat((lib.matchingItems / lib.totalItems * 100).toFixed(2))
          : 0,
        totalCheckouts:          lib.totalCheckouts,
        totalCheckoutsTurnoverEligible: lib.totalCheckoutsTurnoverEligible || 0,
        averageAnnualCheckouts:  lib.turnoverEligibleItems > 0 ? parseFloat((lib.totalAnnualTurnover / lib.turnoverEligibleItems).toFixed(2)) : 0,
        acquiredLastYear:        lib.acquiredLastYearCount,
        acquiredLast5Years:      lib.acquiredLast5YearsCount,
        onLoan:                  lib.onLoanCount,
        onShelf:                 lib.onShelfCount,
        goneMissing:             lib.goneMissingCount,
        collections:             lib.collections
      }));

      // ── Overall totals ────────────────────────────────────────────────────────
      const totalItemsInScope  = byLibrary.reduce((sum, l) => sum + l.totalItems,    0);
      const totalMatchingItems = byLibrary.reduce((sum, l) => sum + l.matchingItems, 0);
      const totalCheckouts     = byLibrary.reduce((sum, l) => sum + l.totalCheckouts, 0);
      const totalCheckoutsTurnoverEligible = byLibrary.reduce((sum, l) => sum + l.totalCheckoutsTurnoverEligible, 0);
      const totalOnLoan        = byLibrary.reduce((sum, l) => sum + l.onLoan,         0);
      const totalOnShelf              = byLibrary.reduce((sum, l) => sum + l.onShelf, 0);
      const totalGoneMissing          = byLibrary.reduce((sum, l) => sum + l.goneMissing, 0);
      const totalTurnoverEligibleItems = byLibrary.reduce((sum, l) => sum + l.turnoverEligibleItems, 0);
      const matchingItemsIncludingLost = totalMatchingItems + totalGoneMissing;
      const totalAnnualTurnover        = Array.from(libraryMap.values()).reduce((sum, l) => sum + l.totalAnnualTurnover, 0);
      const totalAcquiredLastYear       = Array.from(libraryMap.values()).reduce((sum, l) => sum + l.acquiredLastYearCount, 0);
      const totalAcquiredLast5Years      = Array.from(libraryMap.values()).reduce((sum, l) => sum + l.acquiredLast5YearsCount, 0);
      const overallAverageAnnualCheckouts = totalTurnoverEligibleItems > 0
        ? parseFloat((totalAnnualTurnover / totalTurnoverEligibleItems).toFixed(2))
        : 0;
      const overallPercentage  = totalItemsInScope > 0
        ? parseFloat((totalMatchingItems / totalItemsInScope * 100).toFixed(2))
        : 0;

      const response = {
        totalMatchingItems,
        totalItemsInScope,
        totalTurnoverEligibleItems,
        matchingItemsIncludingLost,
        overallPercentage,
        totalCheckouts,
        totalCheckoutsTurnoverEligible,
        overallAverageAnnualCheckouts,
        totalAcquiredLastYear,
        totalAcquiredLast5Years,
        totalOnLoan,
        totalOnShelf,
        totalGoneMissing,
        byLibrary,
        criteria: {
          appliedFilters,
          libraryCode:    libraryCode  || null,
          collectionCode: collectionCode || null,
          status:         statusParam  || null,
          author:         hasAuthorFilter    ? author    : null,
          title:          hasTitleFilter     ? title     : null,
          subject:        hasSubjectFilter   ? subject   : null,
          bisac:          hasBisacFilter     ? bisacParam    : null,
          geography:      hasGeographyFilter ? geographyParam : null,
          doa:            hasDoaFilter       ? doaValue  : null,
          turnoverExclusionDays: MIN_TURNOVER_AGE_DAYS,
          params: {
            minCharges:       hasMinChargesFilter      ? minChargesValue      : null,
            maxCharges:       hasMaxChargesFilter      ? maxChargesValue      : null,
            inactiveMonths:   hasInactivityFilter      ? inactiveMonthsValue  : null,
            maxInactiveMonths: hasMaxInactivityFilter  ? maxInactiveMonthsValue : null,
            createdYears:     hasCreatedYearsFilter    ? createdYearsValue    : null,
            maxCreatedYears:  hasMaxCreatedYearsFilter ? maxCreatedYearsValue : null,
            createdMonths:    hasCreatedMonthsFilter   ? createdMonthsValue   : null,
            maxCreatedMonths: hasMaxCreatedMonthsFilter ? maxCreatedMonthsValue : null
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
