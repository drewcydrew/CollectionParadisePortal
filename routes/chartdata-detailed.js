const express = require('express');
const { resolveCollectionGroupNames } = require('./collection-group-resolver');
const standingOrders = require('../public/standing-orders');

module.exports = function(pool, TABLES, cache) {
  const router = express.Router();
  const TABLE = TABLES.SEARCHTABLE;
  const BARCODE_TABLE = 'barcodesearch';
  const TH_TABLE = 'transaction_history';
  const standingOrderDefaults = standingOrders.DEFAULT_RECOMMENDATION_INPUTS;

  function calculateStandingOrderCopies(record, thresholds, basis, minimumHeldItems) {
    const heldItems = Number(record.standing_order_held_items ?? record.count);
    const checkoutCount = Number(
      basis === 'total'
        ? record.standing_order_total_charges ?? record.total_charges
        : record.checkouts_in_window
    );
    const averageCheckoutsPerItem = Number.isFinite(heldItems) && heldItems > 0
      ? checkoutCount / heldItems
      : null;
    const normalizedThresholds = thresholds.map(tier => ({
      min: tier.checkoutThreshold,
      copies: tier.orderQuantity
    }));
    return standingOrders.assignCopies(
      averageCheckoutsPerItem,
      heldItems,
      normalizedThresholds,
      minimumHeldItems
    );
  }

  // Pre-aggregated transaction_history subquery — counts non-discharge events per barcode
  const thHistSubquery = `(SELECT item_barcode, COUNT(*) AS checkouts_historic FROM ${TH_TABLE} WHERE trans_stat_desc != 'Discharge Item' GROUP BY item_barcode)`;
  // Top Titles / Top Authors count checkouts only (charges, no renewals)
  const CHECKOUT_EVENT = 'Charge Item Part B';
  const thChargesSubquery = `(SELECT item_barcode, COUNT(*) AS checkouts_historic FROM ${TH_TABLE} WHERE trans_stat_desc = '${CHECKOUT_EVENT}' GROUP BY item_barcode)`;

  // Station library code to full library name mapping for transaction location counts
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
      const value = String(raw || '').trim().toLowerCase();
      if (!value) continue;

      exactTokens.add(value);
      const compact = value.replace(/[^a-z0-9]/gi, '');
      if (compact) exactTokens.add(compact);

      const withoutLibrary = value.replace(/\s+library$/, '').trim();
      if (withoutLibrary && withoutLibrary !== value) {
        exactTokens.add(withoutLibrary);
        const compactWithoutLibrary = withoutLibrary.replace(/[^a-z0-9]/gi, '');
        if (compactWithoutLibrary) exactTokens.add(compactWithoutLibrary);
      }

      for (const [stationCode, libraryName] of Object.entries(STATION_TO_LIBRARY_MAP)) {
        const codeLower = stationCode.toLowerCase();
        const nameLower = libraryName.toLowerCase();
        const nameWithoutLibrary = nameLower.replace(/\s+library$/, '').trim();

        if (
          value === codeLower ||
          value === nameLower ||
          value === nameWithoutLibrary ||
          (withoutLibrary && (withoutLibrary === codeLower || withoutLibrary === nameWithoutLibrary)) ||
          nameLower.includes(value) ||
          (withoutLibrary && nameLower.includes(withoutLibrary))
        ) {
          exactTokens.add(codeLower);
          exactTokens.add(nameLower);
          if (nameWithoutLibrary) exactTokens.add(nameWithoutLibrary);

          const compactCode = codeLower.replace(/[^a-z0-9]/gi, '');
          if (compactCode) exactTokens.add(compactCode);
          const compactName = nameLower.replace(/[^a-z0-9]/gi, '');
          if (compactName) exactTokens.add(compactName);
        }
      }
    }

    return Array.from(exactTokens);
  }

  // GET /api/chartdata-detailed
  router.get('/', async (req, res) => {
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
      // Color palette for charts
      const colorPalette = [
        '#4CAF50', '#2196F3', '#FF9800', '#F44336', '#9C27B0',
        '#009688', '#E91E63', '#3F51B5', '#FFC107', '#795548',
        '#00BCD4', '#CDDC39', '#FF5722', '#673AB7', '#8BC34A'
      ];

      // Helper function to process categories for age, inactivity, and charges charts
      async function processCategories(categories, queryField, valueMappingFn) {
        const indices = categories.map((_, i) => i);
        const counts = new Array(categories.length).fill(0);
        const onLoanCounts = new Array(categories.length).fill(0);
        const missingCounts = new Array(categories.length).fill(0);
        const lostAssumedCounts = new Array(categories.length).fill(0);
        const totalCharges = new Array(categories.length).fill(0);
        const totalPrice = new Array(categories.length).fill(0);
        const totalTurnover = new Array(categories.length).fill(0);
        const onLoanCharges = new Array(categories.length).fill(0);
        const missingCharges = new Array(categories.length).fill(0);
        const lostAssumedCharges = new Array(categories.length).fill(0);
        const availableCharges = new Array(categories.length).fill(0);
        const onLoanPrice = new Array(categories.length).fill(0);
        const missingPrice = new Array(categories.length).fill(0);
        const lostAssumedPrice = new Array(categories.length).fill(0);
        const availablePrice = new Array(categories.length).fill(0);
        const onLoanTurnover = new Array(categories.length).fill(0);
        const missingTurnover = new Array(categories.length).fill(0);
        const lostAssumedTurnover = new Array(categories.length).fill(0);
        const availableTurnover = new Array(categories.length).fill(0);
        const earliestDates = new Array(categories.length).fill(null);
        const latestDates = new Array(categories.length).fill(null);
        const onLoanEarliestDates = new Array(categories.length).fill(null);
        const onLoanLatestDates = new Array(categories.length).fill(null);
        const missingEarliestDates = new Array(categories.length).fill(null);
        const missingLatestDates = new Array(categories.length).fill(null);
        const lostAssumedEarliestDates = new Array(categories.length).fill(null);
        const lostAssumedLatestDates = new Array(categories.length).fill(null);
        const availableEarliestDates = new Array(categories.length).fill(null);
        const availableLatestDates = new Array(categories.length).fill(null);
        const notAvailableCounts = new Array(categories.length).fill(0);
        const notAvailableCharges = new Array(categories.length).fill(0);
        const notAvailablePrice = new Array(categories.length).fill(0);
        const notAvailableTurnover = new Array(categories.length).fill(0);
        const notAvailableEarliestDates = new Array(categories.length).fill(null);
        const notAvailableLatestDates = new Array(categories.length).fill(null);
        const checkoutsHistoricCounts = new Array(categories.length).fill(0);

        const query = `
          SELECT 
            ${needsSubjectJoin ? 'bd.' : TABLE + '.'}item_barcode,
            ${queryField} AS field_value,
            ${needsSubjectJoin ? 'bd.' : ''}item_status,
            COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges, 0) AS charges,
            COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price, 0) AS price,
            COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover, 0) AS turnover,
            ${needsSubjectJoin ? 'bd.' : ''}item_created_date AS created_date,
            GREATEST(
              ${needsSubjectJoin ? 'bd.' : ''}item_created_date,
              ${needsSubjectJoin ? 'bd.' : ''}item_last_activity_date
            ) AS latest_activity_date,
            COALESCE(th_hist.checkouts_historic, 0) AS checkouts_historic
          ${fromClause}
          ${activeConditions.length > 0 ? 'WHERE ' + activeConditions.join(' AND ') : ''}
        `;
        const result = await pool.query(query, activeParams);

        for (const row of result.rows) {
          let fieldValue = parseFloat(row.field_value);
          if (valueMappingFn) {
            fieldValue = valueMappingFn(fieldValue);
          }

          const categoryIndex = categories.findIndex(cat => fieldValue >= cat.min && fieldValue <= cat.max);
          if (categoryIndex === -1) continue;

          counts[categoryIndex]++;
          totalCharges[categoryIndex] += parseFloat(row.charges);
          totalPrice[categoryIndex] += parseFloat(row.price);
          totalTurnover[categoryIndex] += parseFloat(row.turnover);
          checkoutsHistoricCounts[categoryIndex] += parseInt(row.checkouts_historic) || 0;

          const createdDate = row.created_date;
          const latestActivityDate = row.latest_activity_date;
          if (!earliestDates[categoryIndex] || createdDate < earliestDates[categoryIndex]) {
            earliestDates[categoryIndex] = createdDate;
          }
          if (!latestDates[categoryIndex] || latestActivityDate > latestDates[categoryIndex]) {
            latestDates[categoryIndex] = latestActivityDate;
          }

          const status = row.item_status;
          if (['ON-LOAN', 'HOLDS', 'INTRANSIT', 'INSTRANSIT'].includes(status)) {
            onLoanCounts[categoryIndex]++;
            onLoanCharges[categoryIndex] += parseFloat(row.charges);
            onLoanPrice[categoryIndex] += parseFloat(row.price);
            onLoanTurnover[categoryIndex] += parseFloat(row.turnover);
            if (!onLoanEarliestDates[categoryIndex] || createdDate < onLoanEarliestDates[categoryIndex]) {
              onLoanEarliestDates[categoryIndex] = createdDate;
            }
            if (!onLoanLatestDates[categoryIndex] || latestActivityDate > onLoanLatestDates[categoryIndex]) {
              onLoanLatestDates[categoryIndex] = latestActivityDate;
            }
          } else if (status === 'MISSING' || ['LOST-ASSUM', 'LOST-CLAIM'].includes(status)) {
            missingCounts[categoryIndex]++;
            missingCharges[categoryIndex] += parseFloat(row.charges);
            missingPrice[categoryIndex] += parseFloat(row.price);
            missingTurnover[categoryIndex] += parseFloat(row.turnover);
            if (!missingEarliestDates[categoryIndex] || createdDate < missingEarliestDates[categoryIndex]) {
              missingEarliestDates[categoryIndex] = createdDate;
            }
            if (!missingLatestDates[categoryIndex] || latestActivityDate > missingLatestDates[categoryIndex]) {
              missingLatestDates[categoryIndex] = latestActivityDate;
            }
          } else if (status === 'AVAIL_SOON') {
            notAvailableCounts[categoryIndex]++;
            notAvailableCharges[categoryIndex] += parseFloat(row.charges);
            notAvailablePrice[categoryIndex] += parseFloat(row.price);
            notAvailableTurnover[categoryIndex] += parseFloat(row.turnover);
            if (!notAvailableEarliestDates[categoryIndex] || createdDate < notAvailableEarliestDates[categoryIndex]) {
              notAvailableEarliestDates[categoryIndex] = createdDate;
            }
            if (!notAvailableLatestDates[categoryIndex] || latestActivityDate > notAvailableLatestDates[categoryIndex]) {
              notAvailableLatestDates[categoryIndex] = latestActivityDate;
            }
          } else {
            availableCharges[categoryIndex] += parseFloat(row.charges);
            availablePrice[categoryIndex] += parseFloat(row.price);
            availableTurnover[categoryIndex] += parseFloat(row.turnover);
            if (!availableEarliestDates[categoryIndex] || createdDate < availableEarliestDates[categoryIndex]) {
              availableEarliestDates[categoryIndex] = createdDate;
            }
            if (!availableLatestDates[categoryIndex] || latestActivityDate > availableLatestDates[categoryIndex]) {
              availableLatestDates[categoryIndex] = latestActivityDate;
            }
          }
        }

        // Monthly breakdown per category bucket
        const monthlyBucketFromClause = needsSubjectJoin
          ? `FROM ${TH_TABLE} th INNER JOIN ${TABLE} bd ON th.item_barcode = bd.item_barcode LEFT JOIN ${BARCODE_TABLE} bs ON bd.item_barcode = bs.item_barcode`
          : `FROM ${TH_TABLE} th INNER JOIN ${TABLE} ON th.item_barcode = ${TABLE}.item_barcode`;
        const monthlyBucketQuery = `
          SELECT
            ${queryField} AS field_value,
            TO_CHAR(th.trans_stat_date, 'YYYY-MM') AS month,
            COUNT(*) AS count
          ${monthlyBucketFromClause}
          WHERE th.trans_stat_desc != 'Discharge Item'
            ${activeConditions.length > 0 ? 'AND ' + activeConditions.join(' AND ') : ''}
          GROUP BY ${queryField}, TO_CHAR(th.trans_stat_date, 'YYYY-MM')
          ORDER BY month ASC
        `;
        const monthlyBucketResult = await pool.query(monthlyBucketQuery, activeParams);
        const byMonthMap = new Array(categories.length).fill(null).map(() => ({}));
        for (const row of monthlyBucketResult.rows) {
          let fv = parseFloat(row.field_value);
          if (valueMappingFn) fv = valueMappingFn(fv);
          const ci = categories.findIndex(cat => fv >= cat.min && fv <= cat.max);
          if (ci === -1) continue;
          byMonthMap[ci][row.month] = (byMonthMap[ci][row.month] || 0) + parseInt(row.count);
        }
        const checkoutsHistoricByMonthBuckets = byMonthMap.map(mc =>
          Object.entries(mc).sort(([a], [b]) => a.localeCompare(b)).map(([month, count]) => ({ month, count }))
        );

        return {
          indices,
          categories,
          counts,
          onLoanCounts,
          missingCounts,
          lostAssumedCounts,
          totalCharges,
          totalPrice,
          totalTurnover,
          onLoanCharges,
          missingCharges,
          lostAssumedCharges,
          availableCharges,
          onLoanPrice,
          missingPrice,
          lostAssumedPrice,
          availablePrice,
          onLoanTurnover,
          missingTurnover,
          lostAssumedTurnover,
          availableTurnover,
          earliestDates,
          latestDates,
          onLoanEarliestDates,
          onLoanLatestDates,
          missingEarliestDates,
          missingLatestDates,
          lostAssumedEarliestDates,
          lostAssumedLatestDates,
          availableEarliestDates,
          availableLatestDates,
          notAvailableCounts,
          notAvailableCharges,
          notAvailablePrice,
          notAvailableTurnover,
          notAvailableEarliestDates,
          notAvailableLatestDates,
          checkoutsHistoricCounts,
          checkoutsHistoricByMonthBuckets,
        };
      }

      const {
        libraryCode: libraryCodeParam,
        collectionCode: collectionCodeParam,
        libraries: librariesParam,
        collections: collectionsParam,
        collectionGroup,
        itemType: itemTypeParam,
        itemTypes: itemTypesParam,
        bisac: bisacParam,
        geography: geographyParam,
        dei: deiParam,
        status: statusParam,
        minCharges,
        maxCharges,
        inactiveMonths,
        maxInactiveMonths,
        createdYears,
        maxCreatedYears,
        doa,
        author,
        title,
        subject,
        charts: chartsParam,
        excludedLibraries,
        excludedPreviousLibraries
      } = req.query;
      const libraryCode = libraryCodeParam || librariesParam;
      const collectionCode = collectionCodeParam || collectionsParam;

      const collectionGroupNames = await resolveCollectionGroupNames(pool, collectionGroup);
      const hasCollectionGroupFilter = Boolean(collectionGroup);

      const itemTypeValues = [...new Set(
        [
          ...(itemTypeParam ? String(itemTypeParam).split(',') : []),
          ...(itemTypesParam ? String(itemTypesParam).split(',') : [])
        ]
          .map(value => value.trim())
          .filter(Boolean)
      )];

      const VALID_CHARTS = new Set(['collection', 'library', 'status', 'age', 'inactivity', 'charges', 'bisac', 'geography', 'dei', 'itemtype', 'top_authors', 'top_titles', 'top_titles_recent', 'transaction_location_history']);
      const requestedCharts = chartsParam
        ? new Set(chartsParam.split(',').map(c => c.trim().toLowerCase()).filter(c => VALID_CHARTS.has(c)))
        : new Set(VALID_CHARTS);
      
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
        ? deiParam
            .split(',')
            .map((value) => value.trim())
            .filter((value) => value.length > 0)
        : [];
      const hasDeiFilter = deiValues.length > 0;
      const hasAnyFilter = hasMinChargesFilter || hasMaxChargesFilter || hasInactivityFilter || hasMaxInactivityFilter || hasCreatedYearsFilter || hasMaxCreatedYearsFilter || hasDoaFilter || hasAuthorFilter || hasTitleFilter || hasSubjectFilter || hasItemTypeFilter || hasBisacFilter || hasGeographyFilter || hasDeiFilter || hasExcludedLibrariesFilter || hasExcludedPreviousLibrariesFilter;
      const hasBroadTextFilter = hasAuthorFilter || hasTitleFilter || hasSubjectFilter;
      // Avoid per-category N+1 excluded queries on broad text searches to prevent latency spikes.
      const shouldComputeCategoryExcluded = !hasBroadTextFilter;

      // Build query conditions based on library and collection codes
      let baseConditions = [];
      let baseParams = [];
      let baseParamIndex = 1;

      // Determine if we need to join with barcodesearch table
      const needsSubjectJoin = hasSubjectFilter;

      // Handle author filtering
      if (hasAuthorFilter) {
        const authorWords = author.trim().split(/\s+/);
        let authorConditions = [];
        
        authorWords.forEach((word) => {
          authorConditions.push(`${needsSubjectJoin ? 'bd.' : ''}catalog_author ILIKE $${baseParamIndex}`);
          baseParams.push(`%${word}%`);
          baseParamIndex++;
        });
        
        baseConditions.push(`(${authorConditions.join(' AND ')})`);
      }

      // Handle title filtering
      if (hasTitleFilter) {
        baseConditions.push(`${needsSubjectJoin ? 'bd.' : ''}catalog_title ILIKE $${baseParamIndex}`);
        baseParams.push(`%${title}%`);
        baseParamIndex++;
      }

      // Handle subject filtering
      if (hasSubjectFilter) {
        baseConditions.push(`bs.subject ILIKE $${baseParamIndex}`);
        baseParams.push(`%${subject}%`);
        baseParamIndex++;
      }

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
              '/chartdata-detailed?status=missing',
              '/chartdata-detailed?status=lost,claimed',
              '/chartdata-detailed?status=on-loan,available'
            ]
          });
        }
        
        const databaseStatuses = statuses.map(s => statusMap[s]);
        
        if (databaseStatuses.length === 1) {
          baseConditions.push(`${needsSubjectJoin ? 'bd.' : ''}item_status = $${baseParamIndex}`);
          baseParams.push(databaseStatuses[0]);
          baseParamIndex++;
        } else {
          const statusPlaceholders = databaseStatuses.map((_, i) => `$${baseParamIndex + i}`);
          baseConditions.push(`${needsSubjectJoin ? 'bd.' : ''}item_status IN (${statusPlaceholders.join(', ')})`);
          baseParams.push(...databaseStatuses);
          baseParamIndex += databaseStatuses.length;
        }
      }

      if (libraryCode) {
        const normalizedLibraryCodes = libraryCode
          .split(',')
          .map(code => code.trim())
          .filter(Boolean);

        if (normalizedLibraryCodes.length > 0) {
          if (normalizedLibraryCodes.length === 1) {
            baseConditions.push(`LOWER(${needsSubjectJoin ? 'bd.' : ''}item_library_code) = LOWER($${baseParamIndex})`);
            baseParams.push(normalizedLibraryCodes[0]);
            baseParamIndex++;
          } else {
            const libraryPlaceholders = normalizedLibraryCodes.map((_, index) => `$${baseParamIndex + index}`).join(', ');
            baseConditions.push(`LOWER(${needsSubjectJoin ? 'bd.' : ''}item_library_code) IN (${libraryPlaceholders})`);
            baseParams.push(...normalizedLibraryCodes.map(code => code.toLowerCase()));
            baseParamIndex += normalizedLibraryCodes.length;
          }
        }
      }

      if (hasCollectionGroupFilter) {
        // Group-resolved names are exact matches, so merge with collectionCode as a single exact-match list.
        const explicitCodes = collectionCode ? collectionCode.split(',').map(code => code.trim().toLowerCase()) : [];
        const combinedCodes = [...new Set([...explicitCodes, ...collectionGroupNames])];
        baseConditions.push(`LOWER(${needsSubjectJoin ? 'bd.' : ''}item_collection) = ANY($${baseParamIndex})`);
        baseParams.push(combinedCodes);
        baseParamIndex++;
      } else if (collectionCode) {
        const collectionCodes = collectionCode.split(',').map(code => code.trim()).filter(Boolean);
        if (collectionCodes.length > 0) {
          const collectionPlaceholders = collectionCodes.map((_, index) => `$${baseParamIndex + index}`).join(', ');
          baseConditions.push(`LOWER(${needsSubjectJoin ? 'bd.' : ''}item_collection) IN (${collectionPlaceholders})`);
          baseParams.push(...collectionCodes.map(code => code.toLowerCase()));
          baseParamIndex += collectionCodes.length;
        }
      }

      if (hasBisacFilter) {
        if (bisacParam.includes(',')) {
          const bisacCodes = bisacParam.split(',').map(code => code.trim());
          const bisacPlaceholders = bisacCodes.map((_, index) => `$${baseParamIndex + index}`).join(', ');
          baseConditions.push(`${needsSubjectJoin ? 'bd.' : ''}bisac IN (${bisacPlaceholders})`);
          baseParams.push(...bisacCodes);
          baseParamIndex += bisacCodes.length;
        } else {
          baseConditions.push(`${needsSubjectJoin ? 'bd.' : ''}bisac ILIKE $${baseParamIndex}`);
          baseParams.push(`%${bisacParam}%`);
          baseParamIndex++;
        }
      }

      if (hasItemTypeFilter) {
        if (itemTypeValues.length === 1) {
          baseConditions.push(`LOWER(${needsSubjectJoin ? 'bd.' : ''}item_type) = LOWER($${baseParamIndex})`);
          baseParams.push(itemTypeValues[0]);
          baseParamIndex++;
        } else {
          const itemTypePlaceholders = itemTypeValues.map((_, index) => `$${baseParamIndex + index}`).join(', ');
          baseConditions.push(`LOWER(${needsSubjectJoin ? 'bd.' : ''}item_type) IN (${itemTypePlaceholders})`);
          baseParams.push(...itemTypeValues.map(value => value.toLowerCase()));
          baseParamIndex += itemTypeValues.length;
        }
      }

      if (hasGeographyFilter) {
        if (geographyParam.includes(',')) {
          const geographyCodes = geographyParam.split(',').map(code => code.trim());
          const geographyPlaceholders = geographyCodes.map((_, index) => `$${baseParamIndex + index}`).join(', ');
          baseConditions.push(`${needsSubjectJoin ? 'bd.' : ''}geography IN (${geographyPlaceholders})`);
          baseParams.push(...geographyCodes);
          baseParamIndex += geographyCodes.length;
        } else {
          baseConditions.push(`${needsSubjectJoin ? 'bd.' : ''}geography ILIKE $${baseParamIndex}`);
          baseParams.push(`%${geographyParam}%`);
          baseParamIndex++;
        }
      }

      if (hasDeiFilter) {
        const barcodeField = needsSubjectJoin ? 'bd.item_barcode' : `${TABLE}.item_barcode`;

        if (deiValues.length === 1) {
          baseConditions.push(`EXISTS (SELECT 1 FROM dei_books db_filter WHERE db_filter.barcode = ${barcodeField} AND db_filter.dei_category ILIKE $${baseParamIndex})`);
          baseParams.push(`%${deiValues[0]}%`);
          baseParamIndex++;
        } else {
          const deiPlaceholders = deiValues.map((_, index) => `$${baseParamIndex + index}`).join(', ');
          baseConditions.push(`EXISTS (SELECT 1 FROM dei_books db_filter WHERE db_filter.barcode = ${barcodeField} AND db_filter.dei_category IN (${deiPlaceholders}))`);
          baseParams.push(...deiValues);
          baseParamIndex += deiValues.length;
        }
      }

      if (hasExcludedLibrariesFilter) {
        const tokens = resolveLibraryTokens(excludedAvailabilityLibraryValues);
        const outerTable = needsSubjectJoin ? 'bd' : TABLE;

        if (tokens.length > 0) {
          const libraryParamIndex = baseParamIndex++;
          baseParams.push(tokens);
          const unavailableStatuses = ['ON-LOAN', 'MISSING', 'LOST-ASSUM'];
          const statusPlaceholders = unavailableStatuses.map((_, index) => `$${baseParamIndex + index}`);
          baseParams.push(...unavailableStatuses);
          baseParamIndex += unavailableStatuses.length;

          baseConditions.push(`NOT EXISTS (
            SELECT 1
            FROM ${TABLE} presence_item
            WHERE LOWER(TRIM(presence_item.catalog_title)) = LOWER(TRIM(${outerTable}.catalog_title))
              AND LOWER(TRIM(presence_item.catalog_author)) = LOWER(TRIM(${outerTable}.catalog_author))
              AND LOWER(TRIM(presence_item.item_library_code)) = ANY($${libraryParamIndex}::text[])
              AND (
                presence_item.item_status NOT IN (${statusPlaceholders.join(', ')})
                OR presence_item.item_status IS NULL
              )
          )`);
        }
      }

      if (hasExcludedPreviousLibrariesFilter) {
        const tokens = resolveLibraryTokens(excludedPreviousLibraryValues);
        const outerTable = needsSubjectJoin ? 'bd' : TABLE;

        if (tokens.length > 0) {
          const libraryParamIndex = baseParamIndex++;
          baseParams.push(tokens);

          baseConditions.push(`NOT EXISTS (
            SELECT 1
            FROM ${TABLE} presence_item
            INNER JOIN transaction_history presence_history
              ON presence_history.item_barcode = presence_item.item_barcode
            WHERE LOWER(TRIM(presence_item.catalog_title)) = LOWER(TRIM(${outerTable}.catalog_title))
              AND LOWER(TRIM(presence_item.catalog_author)) = LOWER(TRIM(${outerTable}.catalog_author))
              AND LOWER(TRIM(presence_history.trans_stat_station_library)) = ANY($${libraryParamIndex}::text[])
              AND presence_history.trans_stat_desc = 'Charge Item Part B'
          )`);
        }
      }

      // (No date-based exclusions — items with legacy/corrupt dates from the LMS are still counted)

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

      // Create FROM clause — always includes LEFT JOIN with pre-aggregated transaction_history
      let fromClause;
      if (needsSubjectJoin) {
        fromClause = `FROM ${TABLE} bd LEFT JOIN ${BARCODE_TABLE} bs ON bd.item_barcode = bs.item_barcode LEFT JOIN ${thHistSubquery} th_hist ON bd.item_barcode = th_hist.item_barcode`;
      } else {
        fromClause = `FROM ${TABLE} LEFT JOIN ${thHistSubquery} th_hist ON ${TABLE}.item_barcode = th_hist.item_barcode`;
      }
      // Same as fromClause, but th_hist counts checkouts only (used by Top Titles / Top Authors)
      const topChartsFromClause = fromClause.replace(thHistSubquery, thChargesSubquery);

      // Status grouping expressions for SQL queries
      const p = needsSubjectJoin ? 'bd.' : '';
      const latestItemDateSql = (prefix) => `GREATEST(${prefix}item_created_date, ${prefix}item_last_activity_date)`;
      const ON_LOAN_COND = `${p}item_status IN ('ON-LOAN', 'HOLDS', 'INTRANSIT', 'INSTRANSIT')`;
      const MISSING_COND = `${p}item_status = 'MISSING'`;
      const LOST_COND = `${p}item_status IN ('LOST-ASSUM', 'LOST-CLAIM')`;
      const AVAILABLE_COND = `COALESCE(${p}item_status, '') NOT IN ('ON-LOAN', 'HOLDS', 'INTRANSIT', 'INSTRANSIT', 'AVAIL_SOON', 'MISSING', 'LOST-ASSUM', 'LOST-CLAIM')`;
      const NOT_AVAILABLE_COND = `${p}item_status = 'AVAIL_SOON'`;

      // Get unfiltered total count
      const unfilteredTotalQuery = `
        SELECT COUNT(${needsSubjectJoin ? 'DISTINCT bd.item_barcode' : '*'}) AS unfiltered_total_count
        ${fromClause}
        ${baseConditions.length > 0 ? 'WHERE ' + baseConditions.join(' AND ') : ''}
      `;
      const unfilteredTotalResult = await pool.query(unfilteredTotalQuery, baseParams);
      const unfilteredTotalCount = parseInt(unfilteredTotalResult.rows[0].unfiltered_total_count);

      // Build filtered conditions
      let filteredConditions = [...baseConditions];
      let filteredParams = [...baseParams];
      let filteredParamIndex = baseParamIndex;

      if (hasAnyFilter) {
        if (hasMinChargesFilter) {
          filteredConditions.push(`${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges >= $${filteredParamIndex}`);
          filteredParams.push(minChargesValue);
          filteredParamIndex++;
        }
        
        if (hasMaxChargesFilter) {
          filteredConditions.push(`${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges <= $${filteredParamIndex}`);
          filteredParams.push(maxChargesValue);
          filteredParamIndex++;
        }
        
        if (hasInactivityFilter) {
          const deadDate = new Date(Date.now() - inactiveMonthsValue * 30 * 24 * 60 * 60 * 1000);
          filteredConditions.push(`${needsSubjectJoin ? 'bd.' : ''}item_last_activity_date <= $${filteredParamIndex}`);
          filteredParams.push(deadDate);
          filteredParamIndex++;
        }
        
        if (hasMaxInactivityFilter) {
          const maxDeadDate = new Date(Date.now() - maxInactiveMonthsValue * 30 * 24 * 60 * 60 * 1000);
          filteredConditions.push(`${needsSubjectJoin ? 'bd.' : ''}item_last_activity_date >= $${filteredParamIndex}`);
          filteredParams.push(maxDeadDate);
          filteredParamIndex++;
        }
        
        if (hasCreatedYearsFilter) {
          const oldDate = new Date(Date.now() - createdYearsValue * 365 * 24 * 60 * 60 * 1000);
          filteredConditions.push(`${needsSubjectJoin ? 'bd.' : ''}item_created_date <= $${filteredParamIndex}`);
          filteredParams.push(oldDate);
          filteredParamIndex++;
        }
        
        if (hasMaxCreatedYearsFilter) {
          const maxOldDate = new Date(Date.now() - maxCreatedYearsValue * 365 * 24 * 60 * 60 * 1000);
          filteredConditions.push(`${needsSubjectJoin ? 'bd.' : ''}item_created_date >= $${filteredParamIndex}`);
          filteredParams.push(maxOldDate);
          filteredParamIndex++;
        }
      }

      const activeConditions = hasAnyFilter ? filteredConditions : baseConditions;
      const activeParams = hasAnyFilter ? filteredParams : baseParams;

      // Get main statistics
      const statsQuery = `
        SELECT
          COUNT(${needsSubjectJoin ? 'DISTINCT bd.item_barcode' : '*'}) AS total_count,
          SUM(COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,0)) AS total_charges,
          SUM(COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price,0)) AS total_price,
          SUM(COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,0)) AS total_turnover,
          MIN(${needsSubjectJoin ? 'bd.' : ''}item_created_date) AS earliest_date,
          MAX(${latestItemDateSql(needsSubjectJoin ? 'bd.' : '')}) AS latest_date,
          SUM(CASE WHEN ${ON_LOAN_COND} THEN 1 ELSE 0 END) AS on_loan_count,
          SUM(CASE WHEN ${MISSING_COND} THEN 1 ELSE 0 END) AS missing_count,
          SUM(CASE WHEN ${LOST_COND} THEN 1 ELSE 0 END) AS lost_assumed_count,
          SUM(CASE WHEN ${NOT_AVAILABLE_COND} THEN 1 ELSE 0 END) AS not_available_count,
          ${needsSubjectJoin
            ? `COUNT(DISTINCT CASE WHEN COALESCE(bd.item_status, '') NOT IN ('ON-LOAN','HOLDS','INTRANSIT','INSTRANSIT','AVAIL_SOON','MISSING','LOST-ASSUM','LOST-CLAIM') THEN bd.item_barcode END)`
            : `COUNT(*) FILTER (WHERE COALESCE(item_status, '') NOT IN ('ON-LOAN','HOLDS','INTRANSIT','INSTRANSIT','AVAIL_SOON','MISSING','LOST-ASSUM','LOST-CLAIM'))`
          } AS available_count
        ${fromClause}
        ${activeConditions.length > 0 ? 'WHERE ' + activeConditions.join(' AND ') : ''}
      `;
      const statsResult = await pool.query(statsQuery, activeParams);
      const stats = statsResult.rows[0];

      const totalCount = parseInt(stats.total_count);
      const totalCharges = parseInt(stats.total_charges) || 0;
      const totalPrice = parseFloat(stats.total_price) || 0;
      const totalTurnover = parseFloat(stats.total_turnover) || 0;
      const onLoanCount = parseInt(stats.on_loan_count);
      const missingCount = (parseInt(stats.missing_count) || 0) + (parseInt(stats.lost_assumed_count) || 0);
      const availableCount = parseInt(stats.available_count) || 0;
      const notAvailableCount = parseInt(stats.not_available_count) || 0;
      const excludedItems = hasAnyFilter ? unfilteredTotalCount - totalCount : 0;

      // Monthly checkout history — one row per YYYY-MM for all non-discharge transactions on filtered items
      const monthlyFromClause = needsSubjectJoin
        ? `FROM ${TH_TABLE} th INNER JOIN ${TABLE} bd ON th.item_barcode = bd.item_barcode LEFT JOIN ${BARCODE_TABLE} bs ON bd.item_barcode = bs.item_barcode`
        : `FROM ${TH_TABLE} th INNER JOIN ${TABLE} ON th.item_barcode = ${TABLE}.item_barcode`;

      const monthlyQuery = `
        SELECT
          TO_CHAR(th.trans_stat_date, 'YYYY-MM') AS month,
          COUNT(*) AS count
        ${monthlyFromClause}
        WHERE th.trans_stat_desc != 'Discharge Item'
          ${activeConditions.length > 0 ? 'AND ' + activeConditions.join(' AND ') : ''}
        GROUP BY TO_CHAR(th.trans_stat_date, 'YYYY-MM')
        ORDER BY month ASC
      `;
      const monthlyResult = await pool.query(monthlyQuery, activeParams);
      const checkoutsHistoricByMonth = monthlyResult.rows.map(row => ({
        month: row.month,
        count: parseInt(row.count)
      }));
      const checkoutsHistoric = checkoutsHistoricByMonth.reduce((sum, r) => sum + r.count, 0);

      const getMonthlyByCategory = async (categoryColumn) => {
        const q = `
          SELECT
            ${categoryColumn} AS category_value,
            TO_CHAR(th.trans_stat_date, 'YYYY-MM') AS month,
            COUNT(*) AS count
          ${monthlyFromClause}
          WHERE th.trans_stat_desc != 'Discharge Item'
            ${activeConditions.length > 0 ? 'AND ' + activeConditions.join(' AND ') : ''}
          GROUP BY ${categoryColumn}, TO_CHAR(th.trans_stat_date, 'YYYY-MM')
          ORDER BY month ASC
        `;
        const result = await pool.query(q, activeParams);
        const map = new Map();
        for (const row of result.rows) {
          const key = row.category_value;
          if (!map.has(key)) map.set(key, []);
          map.get(key).push({ month: row.month, count: parseInt(row.count) });
        }
        return map;
      };

      const response = {
        totalItems: totalCount,
        onLoanItems: onLoanCount,
        missingItems: missingCount,
        notAvailableItems: notAvailableCount,
        availableItems: availableCount,
        totalCharges,
        totalPrice,
        totalTurnover,
        costPerCheckout: totalCharges > 0 ? parseFloat((totalPrice / totalCharges).toFixed(2)) : 0,
        checkoutsHistoric,
        checkoutsHistoricByMonth,
        earliestDate: stats.earliest_date,
        latestDate: stats.latest_date,
        excludedItems: excludedItems,
        includedItems: totalCount,
        charts: {}
      };

      // Add criteria if any filter is applied
      if (hasAnyFilter) {
        const appliedFilters = [];
        if (hasMinChargesFilter) appliedFilters.push({ type: 'minCharges', minCharges: minChargesValue });
        if (hasMaxChargesFilter) appliedFilters.push({ type: 'maxCharges', maxCharges: maxChargesValue });
        if (hasInactivityFilter) appliedFilters.push({ type: 'inactivity', inactiveMonths: inactiveMonthsValue });
        if (hasMaxInactivityFilter) appliedFilters.push({ type: 'maxInactivity', maxInactiveMonths: maxInactiveMonthsValue });
        if (hasCreatedYearsFilter) appliedFilters.push({ type: 'createdYears', createdYears: createdYearsValue });
        if (hasMaxCreatedYearsFilter) appliedFilters.push({ type: 'maxCreatedYears', maxCreatedYears: maxCreatedYearsValue });
        if (hasDoaFilter) appliedFilters.push({ type: 'doa', doa: doaValue });
        if (hasAuthorFilter) appliedFilters.push({ type: 'author', author: author });
        if (hasTitleFilter) appliedFilters.push({ type: 'title', title: title });
        if (hasSubjectFilter) appliedFilters.push({ type: 'subject', subject: subject });
        if (hasItemTypeFilter) appliedFilters.push({ type: 'itemType', itemType: itemTypeValues });
        if (hasDeiFilter) appliedFilters.push({ type: 'dei', dei: deiValues });

        response.criteria = {
          appliedFilters,
          libraryCode,
          collectionCode,
          collectionGroup: hasCollectionGroupFilter ? collectionGroup : null,
          itemType: hasItemTypeFilter ? itemTypeValues : null,
          status: statusParam,
          author: hasAuthorFilter ? author : null,
          title: hasTitleFilter ? title : null,
          subject: hasSubjectFilter ? subject : null,
          dei: hasDeiFilter ? deiValues : null,
          doa: hasDoaFilter ? doaValue : null,
          params: {
            minCharges: hasMinChargesFilter ? minChargesValue : null,
            maxCharges: hasMaxChargesFilter ? maxChargesValue : null,
            inactiveMonths: hasInactivityFilter ? inactiveMonthsValue : null,
            maxInactiveMonths: hasMaxInactivityFilter ? maxInactiveMonthsValue : null,
            createdYears: hasCreatedYearsFilter ? createdYearsValue : null,
            maxCreatedYears: hasMaxCreatedYearsFilter ? maxCreatedYearsValue : null,
            itemType: hasItemTypeFilter ? itemTypeValues : null,
            doa: hasDoaFilter ? doaValue : null,
            author: hasAuthorFilter ? author : null,
            title: hasTitleFilter ? title : null,
            subject: hasSubjectFilter ? subject : null,
            dei: hasDeiFilter ? deiValues : null
          }
        };
      }

      const logChartTiming = (chartName, startTimeMs) => {
        const elapsedMs = Date.now() - startTimeMs;
        console.log(`[chartdata-detailed] Prepared chart "${chartName}" in ${elapsedMs}ms`);
      };

      // Build charts in the order: Collection, Library, Status, Age, Inactivity, Charges, BISAC, Geography, DEI, Item Type

      if (requestedCharts.has('collection')) {
      const collectionStart = Date.now();
      // 1. COLLECTION chart
      const collectionQuery = `
        SELECT 
          ${needsSubjectJoin ? 'bd.' : ''}item_collection as collection,
          COUNT(${needsSubjectJoin ? 'DISTINCT bd.item_barcode' : '*'}) as count,
          SUM(CASE WHEN ${ON_LOAN_COND} THEN 1 ELSE 0 END) as on_loan_count,
          SUM(CASE WHEN ${MISSING_COND} THEN 1 ELSE 0 END) as missing_count,
          SUM(CASE WHEN ${LOST_COND} THEN 1 ELSE 0 END) as lost_assumed_count,
          SUM(CASE WHEN ${NOT_AVAILABLE_COND} THEN 1 ELSE 0 END) as not_available_count,
          SUM(COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,0)) AS total_charges,
          SUM(COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price,0)) AS total_price,
          SUM(COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,0)) AS total_turnover,
          SUM(CASE WHEN ${ON_LOAN_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price,0) ELSE 0 END) as on_loan_price,
          SUM(CASE WHEN ${MISSING_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price,0) ELSE 0 END) as missing_price,
          SUM(CASE WHEN ${LOST_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price,0) ELSE 0 END) as lost_assumed_price,
          SUM(CASE WHEN ${AVAILABLE_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price,0) ELSE 0 END) as available_price,
          SUM(CASE WHEN ${NOT_AVAILABLE_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price,0) ELSE 0 END) as not_available_price,
          SUM(CASE WHEN ${ON_LOAN_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,0) ELSE 0 END) as on_loan_charges,
          SUM(CASE WHEN ${MISSING_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,0) ELSE 0 END) as missing_charges,
          SUM(CASE WHEN ${LOST_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,0) ELSE 0 END) as lost_assumed_charges,
          SUM(CASE WHEN ${AVAILABLE_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,0) ELSE 0 END) as available_charges,
          SUM(CASE WHEN ${NOT_AVAILABLE_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,0) ELSE 0 END) as not_available_charges,
          SUM(CASE WHEN ${ON_LOAN_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,0) ELSE 0 END) as on_loan_turnover,
          SUM(CASE WHEN ${MISSING_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,0) ELSE 0 END) as missing_turnover,
          SUM(CASE WHEN ${LOST_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,0) ELSE 0 END) as lost_assumed_turnover,
          SUM(CASE WHEN ${AVAILABLE_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,0) ELSE 0 END) as available_turnover,
          SUM(CASE WHEN ${NOT_AVAILABLE_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,0) ELSE 0 END) as not_available_turnover,
          MIN(CASE WHEN ${ON_LOAN_COND} THEN ${p}item_created_date ELSE NULL END) as on_loan_earliest_date,
          MAX(CASE WHEN ${ON_LOAN_COND} THEN ${latestItemDateSql(p)} ELSE NULL END) as on_loan_latest_date,
          MIN(CASE WHEN ${MISSING_COND} THEN ${p}item_created_date ELSE NULL END) as missing_earliest_date,
          MAX(CASE WHEN ${MISSING_COND} THEN ${latestItemDateSql(p)} ELSE NULL END) as missing_latest_date,
          MIN(CASE WHEN ${LOST_COND} THEN ${p}item_created_date ELSE NULL END) as lost_assumed_earliest_date,
          MAX(CASE WHEN ${LOST_COND} THEN ${latestItemDateSql(p)} ELSE NULL END) as lost_assumed_latest_date,
          MIN(CASE WHEN ${AVAILABLE_COND} THEN ${p}item_created_date ELSE NULL END) as available_earliest_date,
          MAX(CASE WHEN ${AVAILABLE_COND} THEN ${latestItemDateSql(p)} ELSE NULL END) as available_latest_date,
          MIN(CASE WHEN ${NOT_AVAILABLE_COND} THEN ${p}item_created_date ELSE NULL END) as not_available_earliest_date,
          MAX(CASE WHEN ${NOT_AVAILABLE_COND} THEN ${latestItemDateSql(p)} ELSE NULL END) as not_available_latest_date,
          MIN(${needsSubjectJoin ? 'bd.' : ''}item_created_date) AS earliest_date,
          MAX(${latestItemDateSql(needsSubjectJoin ? 'bd.' : '')}) AS latest_date,
          SUM(COALESCE(th_hist.checkouts_historic, 0)) AS checkouts_historic
        ${fromClause}
        ${activeConditions.length > 0 ? 'WHERE ' + activeConditions.join(' AND ') : ''}
        GROUP BY ${needsSubjectJoin ? 'bd.' : ''}item_collection
        ORDER BY COUNT(${needsSubjectJoin ? 'DISTINCT bd.item_barcode' : '*'}) DESC
      `;
      const collectionMonthlyMap = await getMonthlyByCategory(`${needsSubjectJoin ? 'bd.' : ''}item_collection`);
      const collectionResult = await pool.query(collectionQuery, activeParams);

      response.charts.collection = {
        itemsByCategory: await Promise.all(
          collectionResult.rows.map(async (record, index) => {
            const onLoan = parseInt(record.on_loan_count);
            const missing = (parseInt(record.missing_count) || 0) + (parseInt(record.lost_assumed_count) || 0);
            const notAvailable = parseInt(record.not_available_count);
            const total = parseInt(record.count);
            
            const categoryData = {
              category: record.collection || 'Unknown',
              count: total,
              checkoutsHistoric: parseInt(record.checkouts_historic) || 0,
              checkoutsHistoricByMonth: collectionMonthlyMap.get(record.collection) || [],
              onLoan: {
                count: onLoan,
                totalPrice: parseFloat(record.on_loan_price) || 0,
                totalCharges: parseInt(record.on_loan_charges) || 0,
                totalTurnover: parseFloat(record.on_loan_turnover) || 0,
                earliestDate: record.on_loan_earliest_date,
                latestDate: record.on_loan_latest_date
              },
              missing: {
                count: missing,
                totalPrice: (parseFloat(record.missing_price) || 0) + (parseFloat(record.lost_assumed_price) || 0),
                totalCharges: (parseInt(record.missing_charges) || 0) + (parseInt(record.lost_assumed_charges) || 0),
                totalTurnover: (parseFloat(record.missing_turnover) || 0) + (parseFloat(record.lost_assumed_turnover) || 0),
                earliestDate: record.missing_earliest_date && record.lost_assumed_earliest_date
                  ? (record.missing_earliest_date < record.lost_assumed_earliest_date ? record.missing_earliest_date : record.lost_assumed_earliest_date)
                  : (record.missing_earliest_date || record.lost_assumed_earliest_date),
                latestDate: record.missing_latest_date && record.lost_assumed_latest_date
                  ? (record.missing_latest_date > record.lost_assumed_latest_date ? record.missing_latest_date : record.lost_assumed_latest_date)
                  : (record.missing_latest_date || record.lost_assumed_latest_date)
              },
              notAvailable: {
                count: notAvailable,
                totalPrice: parseFloat(record.not_available_price) || 0,
                totalCharges: parseInt(record.not_available_charges) || 0,
                totalTurnover: parseFloat(record.not_available_turnover) || 0,
                earliestDate: record.not_available_earliest_date,
                latestDate: record.not_available_latest_date
              },
              available: {
                count: total - onLoan - missing - notAvailable,
                totalPrice: parseFloat(record.available_price) || 0,
                totalCharges: parseInt(record.available_charges) || 0,
                totalTurnover: parseFloat(record.available_turnover) || 0,
                earliestDate: record.available_earliest_date,
                latestDate: record.available_latest_date
              },
              totalCharges: parseInt(record.total_charges) || 0,
              totalPrice: parseFloat(record.total_price) || 0,
              totalTurnover: parseFloat(record.total_turnover) || 0,
              earliestDate: record.earliest_date,
              latestDate: record.latest_date,
              color: colorPalette[index % colorPalette.length],
              excluded: 0
            };

            // Calculate excluded count if any filter is applied
            if (hasAnyFilter && shouldComputeCategoryExcluded) {
              let unfilteredCatCondition, unfilteredCatParams, unfilteredCatQuery;
              
              if (needsSubjectJoin) {
                unfilteredCatCondition = [
                  ...baseConditions,
                  record.collection ? `bd.item_collection = $${baseParams.length + 1}` : `bd.item_collection IS NULL`
                ];
                unfilteredCatParams = record.collection ? [...baseParams, record.collection] : baseParams;
                unfilteredCatQuery = `
                  SELECT COUNT(DISTINCT bd.item_barcode) AS unfiltered_count 
                  ${fromClause}
                  WHERE ${unfilteredCatCondition.join(' AND ')}
                `;
              } else {
                unfilteredCatCondition = [
                  ...baseConditions,
                  record.collection ? `item_collection = $${baseParams.length + 1}` : `item_collection IS NULL`
                ];
                unfilteredCatParams = record.collection ? [...baseParams, record.collection] : baseParams;
                unfilteredCatQuery = `
                  SELECT COUNT(*) AS unfiltered_count FROM ${TABLE}
                  WHERE ${unfilteredCatCondition.join(' AND ')}
                `;
              }
              
              const unfilteredResult = await pool.query(unfilteredCatQuery, unfilteredCatParams);
              const unfilteredCount = parseInt(unfilteredResult.rows[0].unfiltered_count) || 0;
              categoryData.excluded = unfilteredCount - total;
            }

            return categoryData;
          })
        )
      };
      logChartTiming('collection', collectionStart);
      } // end collection

      if (requestedCharts.has('top_authors')) {
      const topAuthorsStart = Date.now();
      const averageCheckoutBasis = req.query.averageCheckoutBasis === undefined
        ? standingOrderDefaults.averageCheckoutBasis
        : String(req.query.averageCheckoutBasis);
      const checkoutYearsParam = req.query.checkoutYears === undefined
        ? String(standingOrderDefaults.checkoutYears)
        : String(req.query.checkoutYears);
      const checkoutYears = Number(checkoutYearsParam);
      const onlyItemsAddedWithinWindow = req.query.onlyItemsAddedWithinWindow === undefined
        ? standingOrderDefaults.onlyItemsAddedWithinWindow
        : req.query.onlyItemsAddedWithinWindow === 'true';
      const ignoreNewerTitles = req.query.ignoreNewerTitles === undefined
        ? standingOrderDefaults.ignoreNewerTitles
        : req.query.ignoreNewerTitles === 'true';
      if (!['total', 'window'].includes(averageCheckoutBasis)) {
        return res.status(400).json({ error: 'averageCheckoutBasis must be total or window' });
      }
      if (!/^[1-9]\d*$/.test(checkoutYearsParam) ||
          !Number.isSafeInteger(checkoutYears) || checkoutYears > 2147483647) {
        return res.status(400).json({ error: 'checkoutYears must be a positive whole number' });
      }

      const [baseThresholdResult, settingsResult] = await Promise.all([
        pool.query(
          `SELECT checkout_threshold, order_quantity
           FROM standing_orders_thresholds
           ORDER BY order_quantity ASC`
        ),
        pool.query(
          `SELECT setting_value
           FROM standing_orders_settings
           WHERE setting_key = 'minimum_held_items'`
        )
      ]);
      const thresholds = baseThresholdResult.rows.slice(0, 5).map(row => ({
        checkoutThreshold: Number(row.checkout_threshold),
        orderQuantity: Number(row.order_quantity)
      }));
      const minimumHeldItems = Number(settingsResult.rows[0]?.setting_value);
      if (thresholds.length !== 5 ||
          thresholds.some((tier, index) =>
            !Number.isFinite(tier.checkoutThreshold) ||
            !Number.isInteger(tier.orderQuantity) ||
            tier.orderQuantity !== index + 1 ||
            (index > 0 && tier.checkoutThreshold <= thresholds[index - 1].checkoutThreshold)
          ) ||
          !Number.isSafeInteger(minimumHeldItems) || minimumHeldItems < 1) {
        throw new Error('Shared standing-order thresholds are missing or invalid');
      }

      const authorItemPrefix = needsSubjectJoin ? 'bd.' : `${TABLE}.`;
      const authorBarcodeField = `${authorItemPrefix}item_barcode`;
      const authorItemIdentity = `${authorItemPrefix}catalog_author, ${authorBarcodeField}`;
      const authorStatsFromClause = needsSubjectJoin
        ? `FROM ${TABLE} bd LEFT JOIN ${BARCODE_TABLE} bs ON bd.item_barcode = bs.item_barcode`
        : `FROM ${TABLE}`;
      const topAuthorConditions = [...activeConditions];
      const topAuthorParams = [...activeParams];
      if (ignoreNewerTitles) {
        topAuthorConditions.push(`(${authorItemPrefix}item_created_date IS NULL OR ${authorItemPrefix}item_created_date <= CURRENT_DATE - INTERVAL '1 year')`);
      }
      if (onlyItemsAddedWithinWindow) {
        const addedWindowParamIndex = topAuthorParams.length + 1;
        topAuthorConditions.push(`${authorItemPrefix}item_created_date >= CASE
          WHEN $${addedWindowParamIndex}::numeric > 10000 THEN '-infinity'::date
          ELSE CURRENT_DATE - ($${addedWindowParamIndex}::integer * INTERVAL '1 year')
        END
          AND ${authorItemPrefix}item_created_date < CURRENT_DATE + INTERVAL '1 day'`);
        topAuthorParams.push(checkoutYears);
      }
      const checkoutWindowParamIndex = topAuthorParams.length + 1;
      const topAuthorQueryParams = [...topAuthorParams, checkoutYears];
      const authorMonthlyFromClause = needsSubjectJoin
        ? `FROM ${TABLE} bd LEFT JOIN ${BARCODE_TABLE} bs ON bd.item_barcode = bs.item_barcode`
        : `FROM ${TABLE}`;
      const filteredAuthorItems = `
        WITH filtered_items AS (
          SELECT DISTINCT ON (${authorItemIdentity})
            ${authorItemPrefix}item_barcode AS item_barcode,
            ${authorItemPrefix}catalog_author AS author,
            ${authorItemPrefix}item_status AS item_status,
            COALESCE(${authorItemPrefix}item_price, 0) AS item_price,
            COALESCE(${authorItemPrefix}item_legacy_total_charges, 0) AS item_legacy_total_charges,
            COALESCE(${authorItemPrefix}average_annual_turnover, 0) AS average_annual_turnover,
            ${authorItemPrefix}item_created_date AS item_created_date,
            ${latestItemDateSql(authorItemPrefix)} AS latest_item_date,
            COALESCE(th_hist.checkouts_historic, 0) AS checkouts_historic
          ${topChartsFromClause}
          ${topAuthorConditions.length > 0 ? 'WHERE ' + topAuthorConditions.join(' AND ') : ''}
          ORDER BY ${authorItemIdentity}
        )
      `;
      const filteredAuthorItemsForMonthly = `
        WITH filtered_items AS (
          SELECT DISTINCT ON (${authorItemIdentity})
            ${authorItemPrefix}item_barcode AS item_barcode,
            ${authorItemPrefix}catalog_author AS author
          ${authorMonthlyFromClause}
          ${topAuthorConditions.length > 0 ? 'WHERE ' + topAuthorConditions.join(' AND ') : ''}
          ORDER BY ${authorItemIdentity}
        )
      `;
      const topAuthorsQuery = `
        ${filteredAuthorItems}
        , selected_window_checkouts_by_item AS (
          SELECT
            filtered_items.author,
            filtered_items.item_barcode,
            COUNT(*) AS checkouts_in_window
          FROM filtered_items
          INNER JOIN ${TH_TABLE} th ON th.item_barcode = filtered_items.item_barcode
          WHERE th.trans_stat_desc = '${CHECKOUT_EVENT}'
            AND th.trans_stat_date >= CASE
              WHEN $${checkoutWindowParamIndex}::numeric > 10000 THEN '-infinity'::date
              ELSE CURRENT_DATE - ($${checkoutWindowParamIndex}::integer * INTERVAL '1 year')
            END
            AND th.trans_stat_date < CURRENT_DATE + INTERVAL '1 day'
          GROUP BY filtered_items.author, filtered_items.item_barcode
        )
        , standing_order_author_stats AS (
          SELECT
            ${authorItemPrefix}catalog_author AS author,
            COUNT(*) AS standing_order_held_items,
            SUM(COALESCE(${authorItemPrefix}item_legacy_total_charges, 0)) AS standing_order_total_charges
          ${authorStatsFromClause}
          ${topAuthorConditions.length > 0 ? 'WHERE ' + topAuthorConditions.join(' AND ') : ''}
          GROUP BY ${authorItemPrefix}catalog_author
        )
        SELECT
          filtered_items.author,
          COUNT(*) AS count,
          SUM(CASE WHEN item_status IN ('ON-LOAN', 'HOLDS', 'INTRANSIT', 'INSTRANSIT') THEN 1 ELSE 0 END) AS on_loan_count,
          SUM(CASE WHEN item_status = 'MISSING' THEN 1 ELSE 0 END) AS missing_count,
          SUM(CASE WHEN item_status IN ('LOST-ASSUM', 'LOST-CLAIM') THEN 1 ELSE 0 END) AS lost_assumed_count,
          SUM(CASE WHEN item_status = 'AVAIL_SOON' THEN 1 ELSE 0 END) AS not_available_count,
          SUM(COALESCE(item_legacy_total_charges, 0)) AS total_charges,
          SUM(COALESCE(item_price, 0)) AS total_price,
          SUM(COALESCE(average_annual_turnover, 0)) AS total_turnover,
          SUM(CASE WHEN item_status IN ('ON-LOAN', 'HOLDS', 'INTRANSIT', 'INSTRANSIT') THEN COALESCE(item_price, 0) ELSE 0 END) AS on_loan_price,
          SUM(CASE WHEN item_status = 'MISSING' THEN COALESCE(item_price, 0) ELSE 0 END) AS missing_price,
          SUM(CASE WHEN item_status IN ('LOST-ASSUM', 'LOST-CLAIM') THEN COALESCE(item_price, 0) ELSE 0 END) AS lost_assumed_price,
          SUM(CASE WHEN COALESCE(item_status, '') NOT IN ('ON-LOAN', 'HOLDS', 'INTRANSIT', 'INSTRANSIT', 'AVAIL_SOON', 'MISSING', 'LOST-ASSUM', 'LOST-CLAIM') THEN COALESCE(item_price, 0) ELSE 0 END) AS available_price,
          SUM(CASE WHEN item_status = 'AVAIL_SOON' THEN COALESCE(item_price, 0) ELSE 0 END) AS not_available_price,
          SUM(CASE WHEN item_status IN ('ON-LOAN', 'HOLDS', 'INTRANSIT', 'INSTRANSIT') THEN COALESCE(item_legacy_total_charges, 0) ELSE 0 END) AS on_loan_charges,
          SUM(CASE WHEN item_status = 'MISSING' THEN COALESCE(item_legacy_total_charges, 0) ELSE 0 END) AS missing_charges,
          SUM(CASE WHEN item_status IN ('LOST-ASSUM', 'LOST-CLAIM') THEN COALESCE(item_legacy_total_charges, 0) ELSE 0 END) AS lost_assumed_charges,
          SUM(CASE WHEN COALESCE(item_status, '') NOT IN ('ON-LOAN', 'HOLDS', 'INTRANSIT', 'INSTRANSIT', 'AVAIL_SOON', 'MISSING', 'LOST-ASSUM', 'LOST-CLAIM') THEN COALESCE(item_legacy_total_charges, 0) ELSE 0 END) AS available_charges,
          SUM(CASE WHEN item_status = 'AVAIL_SOON' THEN COALESCE(item_legacy_total_charges, 0) ELSE 0 END) AS not_available_charges,
          SUM(CASE WHEN item_status IN ('ON-LOAN', 'HOLDS', 'INTRANSIT', 'INSTRANSIT') THEN COALESCE(average_annual_turnover, 0) ELSE 0 END) AS on_loan_turnover,
          SUM(CASE WHEN item_status = 'MISSING' THEN COALESCE(average_annual_turnover, 0) ELSE 0 END) AS missing_turnover,
          SUM(CASE WHEN item_status IN ('LOST-ASSUM', 'LOST-CLAIM') THEN COALESCE(average_annual_turnover, 0) ELSE 0 END) AS lost_assumed_turnover,
          SUM(CASE WHEN COALESCE(item_status, '') NOT IN ('ON-LOAN', 'HOLDS', 'INTRANSIT', 'INSTRANSIT', 'AVAIL_SOON', 'MISSING', 'LOST-ASSUM', 'LOST-CLAIM') THEN COALESCE(average_annual_turnover, 0) ELSE 0 END) AS available_turnover,
          SUM(CASE WHEN item_status = 'AVAIL_SOON' THEN COALESCE(average_annual_turnover, 0) ELSE 0 END) AS not_available_turnover,
          MIN(CASE WHEN item_status IN ('ON-LOAN', 'HOLDS', 'INTRANSIT', 'INSTRANSIT') THEN item_created_date END) AS on_loan_earliest_date,
          MAX(CASE WHEN item_status IN ('ON-LOAN', 'HOLDS', 'INTRANSIT', 'INSTRANSIT') THEN latest_item_date END) AS on_loan_latest_date,
          MIN(CASE WHEN item_status = 'MISSING' THEN item_created_date END) AS missing_earliest_date,
          MAX(CASE WHEN item_status = 'MISSING' THEN latest_item_date END) AS missing_latest_date,
          MIN(CASE WHEN item_status IN ('LOST-ASSUM', 'LOST-CLAIM') THEN item_created_date END) AS lost_assumed_earliest_date,
          MAX(CASE WHEN item_status IN ('LOST-ASSUM', 'LOST-CLAIM') THEN latest_item_date END) AS lost_assumed_latest_date,
          MIN(CASE WHEN COALESCE(item_status, '') NOT IN ('ON-LOAN', 'HOLDS', 'INTRANSIT', 'INSTRANSIT', 'AVAIL_SOON', 'MISSING', 'LOST-ASSUM', 'LOST-CLAIM') THEN item_created_date END) AS available_earliest_date,
          MAX(CASE WHEN COALESCE(item_status, '') NOT IN ('ON-LOAN', 'HOLDS', 'INTRANSIT', 'INSTRANSIT', 'AVAIL_SOON', 'MISSING', 'LOST-ASSUM', 'LOST-CLAIM') THEN latest_item_date END) AS available_latest_date,
          MIN(CASE WHEN item_status = 'AVAIL_SOON' THEN item_created_date END) AS not_available_earliest_date,
          MAX(CASE WHEN item_status = 'AVAIL_SOON' THEN latest_item_date END) AS not_available_latest_date,
          MIN(item_created_date) AS earliest_date,
          MAX(latest_item_date) AS latest_date,
          SUM(checkouts_historic) AS checkouts_historic,
          SUM(COALESCE(selected_window_checkouts_by_item.checkouts_in_window, 0)) AS checkouts_in_window,
          standing_order_author_stats.standing_order_held_items,
          standing_order_author_stats.standing_order_total_charges
        FROM filtered_items
        LEFT JOIN selected_window_checkouts_by_item
          ON selected_window_checkouts_by_item.author = filtered_items.author
          AND selected_window_checkouts_by_item.item_barcode = filtered_items.item_barcode
        INNER JOIN standing_order_author_stats
          ON standing_order_author_stats.author = filtered_items.author
        WHERE NULLIF(BTRIM(filtered_items.author), '') IS NOT NULL
        GROUP BY
          filtered_items.author,
          standing_order_author_stats.standing_order_held_items,
          standing_order_author_stats.standing_order_total_charges
        ORDER BY SUM(COALESCE(item_legacy_total_charges, 0)) DESC, LOWER(filtered_items.author) ASC, filtered_items.author ASC
        LIMIT 1000
      `;
      const topAuthorsResult = await pool.query(topAuthorsQuery, topAuthorQueryParams);
      const topAuthorNames = topAuthorsResult.rows.map(record => record.author);
      const topAuthorsMonthlyResult = topAuthorNames.length > 0
        ? await pool.query(`
          ${filteredAuthorItemsForMonthly}
          SELECT
            filtered_items.author,
            TO_CHAR(th.trans_stat_date, 'YYYY-MM') AS month,
            COUNT(*) AS count
          FROM filtered_items
          INNER JOIN ${TH_TABLE} th ON th.item_barcode = filtered_items.item_barcode
          WHERE th.trans_stat_desc = '${CHECKOUT_EVENT}'
            AND filtered_items.author = ANY($${topAuthorParams.length + 1})
          GROUP BY filtered_items.author, TO_CHAR(th.trans_stat_date, 'YYYY-MM')
          ORDER BY month ASC
        `, [...topAuthorParams, topAuthorNames])
        : { rows: [] };
      const topAuthorsMonthlyMap = new Map();
      for (const row of topAuthorsMonthlyResult.rows) {
        if (!topAuthorsMonthlyMap.has(row.author)) topAuthorsMonthlyMap.set(row.author, []);
        topAuthorsMonthlyMap.get(row.author).push({
          month: row.month,
          count: parseInt(row.count, 10) || 0
        });
      }

      response.charts.top_authors = {
        itemsByCategory: topAuthorsResult.rows.map((record, index) => {
          const count = parseInt(record.count, 10) || 0;
          const onLoan = parseInt(record.on_loan_count, 10) || 0;
          const missing = (parseInt(record.missing_count, 10) || 0) + (parseInt(record.lost_assumed_count, 10) || 0);
          const notAvailable = parseInt(record.not_available_count, 10) || 0;

          return {
            category: record.author,
            count,
            checkoutsHistoric: parseInt(record.checkouts_historic, 10) || 0,
            checkoutsHistoricByMonth: topAuthorsMonthlyMap.get(record.author) || [],
            onLoan: {
              count: onLoan,
              totalPrice: parseFloat(record.on_loan_price) || 0,
              totalCharges: parseInt(record.on_loan_charges, 10) || 0,
              totalTurnover: parseFloat(record.on_loan_turnover) || 0,
              earliestDate: record.on_loan_earliest_date,
              latestDate: record.on_loan_latest_date
            },
            missing: {
              count: missing,
              totalPrice: (parseFloat(record.missing_price) || 0) + (parseFloat(record.lost_assumed_price) || 0),
              totalCharges: (parseInt(record.missing_charges, 10) || 0) + (parseInt(record.lost_assumed_charges, 10) || 0),
              totalTurnover: (parseFloat(record.missing_turnover) || 0) + (parseFloat(record.lost_assumed_turnover) || 0),
              earliestDate: record.missing_earliest_date && record.lost_assumed_earliest_date
                ? (record.missing_earliest_date < record.lost_assumed_earliest_date ? record.missing_earliest_date : record.lost_assumed_earliest_date)
                : (record.missing_earliest_date || record.lost_assumed_earliest_date),
              latestDate: record.missing_latest_date && record.lost_assumed_latest_date
                ? (record.missing_latest_date > record.lost_assumed_latest_date ? record.missing_latest_date : record.lost_assumed_latest_date)
                : (record.missing_latest_date || record.lost_assumed_latest_date)
            },
            notAvailable: {
              count: notAvailable,
              totalPrice: parseFloat(record.not_available_price) || 0,
              totalCharges: parseInt(record.not_available_charges, 10) || 0,
              totalTurnover: parseFloat(record.not_available_turnover) || 0,
              earliestDate: record.not_available_earliest_date,
              latestDate: record.not_available_latest_date
            },
            available: {
              count: count - onLoan - missing - notAvailable,
              totalPrice: parseFloat(record.available_price) || 0,
              totalCharges: parseInt(record.available_charges, 10) || 0,
              totalTurnover: parseFloat(record.available_turnover) || 0,
              earliestDate: record.available_earliest_date,
              latestDate: record.available_latest_date
            },
            totalCharges: parseInt(record.total_charges, 10) || 0,
            totalPrice: parseFloat(record.total_price) || 0,
            totalTurnover: parseFloat(record.total_turnover) || 0,
            standingOrderCopies: calculateStandingOrderCopies(
              record,
              thresholds,
              averageCheckoutBasis,
              minimumHeldItems
            ),
            earliestDate: record.earliest_date,
            latestDate: record.latest_date,
            color: colorPalette[index % colorPalette.length],
            excluded: 0
          };
        })
      };
      logChartTiming('top_authors', topAuthorsStart);
      } // end top authors

      const TOP_TITLE_CHARTS = [
        { chartKey: 'top_titles', recent: false },
        { chartKey: 'top_titles_recent', recent: true }
      ];
      for (const { chartKey, recent } of TOP_TITLE_CHARTS) {
      if (requestedCharts.has(chartKey)) {
      const topTitlesStart = Date.now();
      const recentCheckoutCondition = `th.trans_stat_desc = '${CHECKOUT_EVENT}'
            AND th.trans_stat_date >= CURRENT_DATE - INTERVAL '1 year'
            AND th.trans_stat_date < CURRENT_DATE + INTERVAL '1 day'`;
      const recentSeriesCondition = `th.trans_stat_desc = '${CHECKOUT_EVENT}'
            AND th.trans_stat_date >= CURRENT_DATE - INTERVAL '3 years'
            AND th.trans_stat_date < CURRENT_DATE + INTERVAL '1 day'`;
      const titleCheckoutCondition = recent ? recentSeriesCondition : `th.trans_stat_desc = '${CHECKOUT_EVENT}'`;
      const recentCheckoutsCte = recent ? `
        , recent_checkouts_by_item AS (
          SELECT filtered_items.item_barcode, COUNT(*) AS checkouts_in_window
          FROM filtered_items
          INNER JOIN ${TH_TABLE} th ON th.item_barcode = filtered_items.item_barcode
          WHERE ${recentCheckoutCondition}
          GROUP BY filtered_items.item_barcode
        )` : '';
      // Lifetime ranking uses legacy total charges; the recent chart ranks on checkout events in the last year
      const rankingSortSql = recent ? 'SUM(COALESCE(recent_checkouts_by_item.checkouts_in_window, 0))' : 'SUM(COALESCE(item_legacy_total_charges, 0))';
      const rankingFromSql = recent
        ? 'FROM filtered_items LEFT JOIN recent_checkouts_by_item ON recent_checkouts_by_item.item_barcode = filtered_items.item_barcode'
        : 'FROM filtered_items';
      const rankingExtraColumns = recent ? `,
          ${rankingSortSql} AS checkouts_in_window` : '';
      const rankingHavingSql = recent ? `HAVING ${rankingSortSql} > 0` : '';
      const titleItemPrefix = needsSubjectJoin ? 'bd.' : `${TABLE}.`;
      const titleBarcodeField = `${titleItemPrefix}item_barcode`;
      const titleMonthlyFromClause = needsSubjectJoin
        ? `FROM ${TABLE} bd LEFT JOIN ${BARCODE_TABLE} bs ON bd.item_barcode = bs.item_barcode`
        : `FROM ${TABLE}`;
      const filteredTitleItems = `
        WITH filtered_items AS (
          SELECT DISTINCT ON (${titleBarcodeField})
            ${titleItemPrefix}item_barcode AS item_barcode,
            ${titleItemPrefix}catalog_title AS title,
            ${titleItemPrefix}item_status AS item_status,
            COALESCE(${titleItemPrefix}item_price, 0) AS item_price,
            COALESCE(${titleItemPrefix}item_legacy_total_charges, 0) AS item_legacy_total_charges,
            COALESCE(${titleItemPrefix}average_annual_turnover, 0) AS average_annual_turnover,
            ${titleItemPrefix}item_created_date AS item_created_date,
            ${latestItemDateSql(titleItemPrefix)} AS latest_item_date,
            COALESCE(th_hist.checkouts_historic, 0) AS checkouts_historic
          ${topChartsFromClause}
          ${activeConditions.length > 0 ? 'WHERE ' + activeConditions.join(' AND ') : ''}
          ORDER BY ${titleBarcodeField}
        )
      `;
      const filteredTitleItemsForMonthly = `
        WITH filtered_items AS (
          SELECT DISTINCT ON (${titleBarcodeField})
            ${titleItemPrefix}item_barcode AS item_barcode,
            ${titleItemPrefix}catalog_title AS title
          ${titleMonthlyFromClause}
          ${activeConditions.length > 0 ? 'WHERE ' + activeConditions.join(' AND ') : ''}
          ORDER BY ${titleBarcodeField}
        )
      `;
      const topTitlesQuery = `
        ${filteredTitleItems}${recentCheckoutsCte}
        SELECT
          title,
          COUNT(*) AS count,
          SUM(CASE WHEN item_status IN ('ON-LOAN', 'HOLDS', 'INTRANSIT', 'INSTRANSIT') THEN 1 ELSE 0 END) AS on_loan_count,
          SUM(CASE WHEN item_status = 'MISSING' THEN 1 ELSE 0 END) AS missing_count,
          SUM(CASE WHEN item_status IN ('LOST-ASSUM', 'LOST-CLAIM') THEN 1 ELSE 0 END) AS lost_assumed_count,
          SUM(CASE WHEN item_status = 'AVAIL_SOON' THEN 1 ELSE 0 END) AS not_available_count,
          SUM(COALESCE(item_legacy_total_charges, 0)) AS total_charges,
          SUM(COALESCE(item_price, 0)) AS total_price,
          SUM(COALESCE(average_annual_turnover, 0)) AS total_turnover,
          SUM(CASE WHEN item_status IN ('ON-LOAN', 'HOLDS', 'INTRANSIT', 'INSTRANSIT') THEN COALESCE(item_price, 0) ELSE 0 END) AS on_loan_price,
          SUM(CASE WHEN item_status = 'MISSING' THEN COALESCE(item_price, 0) ELSE 0 END) AS missing_price,
          SUM(CASE WHEN item_status IN ('LOST-ASSUM', 'LOST-CLAIM') THEN COALESCE(item_price, 0) ELSE 0 END) AS lost_assumed_price,
          SUM(CASE WHEN COALESCE(item_status, '') NOT IN ('ON-LOAN', 'HOLDS', 'INTRANSIT', 'INSTRANSIT', 'AVAIL_SOON', 'MISSING', 'LOST-ASSUM', 'LOST-CLAIM') THEN COALESCE(item_price, 0) ELSE 0 END) AS available_price,
          SUM(CASE WHEN item_status = 'AVAIL_SOON' THEN COALESCE(item_price, 0) ELSE 0 END) AS not_available_price,
          SUM(CASE WHEN item_status IN ('ON-LOAN', 'HOLDS', 'INTRANSIT', 'INSTRANSIT') THEN COALESCE(item_legacy_total_charges, 0) ELSE 0 END) AS on_loan_charges,
          SUM(CASE WHEN item_status = 'MISSING' THEN COALESCE(item_legacy_total_charges, 0) ELSE 0 END) AS missing_charges,
          SUM(CASE WHEN item_status IN ('LOST-ASSUM', 'LOST-CLAIM') THEN COALESCE(item_legacy_total_charges, 0) ELSE 0 END) AS lost_assumed_charges,
          SUM(CASE WHEN COALESCE(item_status, '') NOT IN ('ON-LOAN', 'HOLDS', 'INTRANSIT', 'INSTRANSIT', 'AVAIL_SOON', 'MISSING', 'LOST-ASSUM', 'LOST-CLAIM') THEN COALESCE(item_legacy_total_charges, 0) ELSE 0 END) AS available_charges,
          SUM(CASE WHEN item_status = 'AVAIL_SOON' THEN COALESCE(item_legacy_total_charges, 0) ELSE 0 END) AS not_available_charges,
          SUM(CASE WHEN item_status IN ('ON-LOAN', 'HOLDS', 'INTRANSIT', 'INSTRANSIT') THEN COALESCE(average_annual_turnover, 0) ELSE 0 END) AS on_loan_turnover,
          SUM(CASE WHEN item_status = 'MISSING' THEN COALESCE(average_annual_turnover, 0) ELSE 0 END) AS missing_turnover,
          SUM(CASE WHEN item_status IN ('LOST-ASSUM', 'LOST-CLAIM') THEN COALESCE(average_annual_turnover, 0) ELSE 0 END) AS lost_assumed_turnover,
          SUM(CASE WHEN COALESCE(item_status, '') NOT IN ('ON-LOAN', 'HOLDS', 'INTRANSIT', 'INSTRANSIT', 'AVAIL_SOON', 'MISSING', 'LOST-ASSUM', 'LOST-CLAIM') THEN COALESCE(average_annual_turnover, 0) ELSE 0 END) AS available_turnover,
          SUM(CASE WHEN item_status = 'AVAIL_SOON' THEN COALESCE(average_annual_turnover, 0) ELSE 0 END) AS not_available_turnover,
          MIN(CASE WHEN item_status IN ('ON-LOAN', 'HOLDS', 'INTRANSIT', 'INSTRANSIT') THEN item_created_date END) AS on_loan_earliest_date,
          MAX(CASE WHEN item_status IN ('ON-LOAN', 'HOLDS', 'INTRANSIT', 'INSTRANSIT') THEN latest_item_date END) AS on_loan_latest_date,
          MIN(CASE WHEN item_status = 'MISSING' THEN item_created_date END) AS missing_earliest_date,
          MAX(CASE WHEN item_status = 'MISSING' THEN latest_item_date END) AS missing_latest_date,
          MIN(CASE WHEN item_status IN ('LOST-ASSUM', 'LOST-CLAIM') THEN item_created_date END) AS lost_assumed_earliest_date,
          MAX(CASE WHEN item_status IN ('LOST-ASSUM', 'LOST-CLAIM') THEN latest_item_date END) AS lost_assumed_latest_date,
          MIN(CASE WHEN COALESCE(item_status, '') NOT IN ('ON-LOAN', 'HOLDS', 'INTRANSIT', 'INSTRANSIT', 'AVAIL_SOON', 'MISSING', 'LOST-ASSUM', 'LOST-CLAIM') THEN item_created_date END) AS available_earliest_date,
          MAX(CASE WHEN COALESCE(item_status, '') NOT IN ('ON-LOAN', 'HOLDS', 'INTRANSIT', 'INSTRANSIT', 'AVAIL_SOON', 'MISSING', 'LOST-ASSUM', 'LOST-CLAIM') THEN latest_item_date END) AS available_latest_date,
          MIN(CASE WHEN item_status = 'AVAIL_SOON' THEN item_created_date END) AS not_available_earliest_date,
          MAX(CASE WHEN item_status = 'AVAIL_SOON' THEN latest_item_date END) AS not_available_latest_date,
          MIN(item_created_date) AS earliest_date,
          MAX(latest_item_date) AS latest_date,
          SUM(checkouts_historic) AS checkouts_historic${rankingExtraColumns}
        ${rankingFromSql}
        WHERE NULLIF(BTRIM(title), '') IS NOT NULL
        GROUP BY title
        ${rankingHavingSql}
        ORDER BY ${rankingSortSql} DESC, LOWER(title) ASC, title ASC
        LIMIT 100
      `;
      const topTitlesResult = await pool.query(topTitlesQuery, activeParams);
      const topTitleNames = topTitlesResult.rows.map(record => record.title);
      const topTitlesMonthlyResult = topTitleNames.length > 0
        ? await pool.query(`
          ${filteredTitleItemsForMonthly}
          SELECT
            filtered_items.title,
            TO_CHAR(th.trans_stat_date, 'YYYY-MM') AS month,
            COUNT(*) AS count
          FROM filtered_items
          INNER JOIN ${TH_TABLE} th ON th.item_barcode = filtered_items.item_barcode
          WHERE ${titleCheckoutCondition}
            AND filtered_items.title = ANY($${activeParams.length + 1})
          GROUP BY filtered_items.title, TO_CHAR(th.trans_stat_date, 'YYYY-MM')
          ORDER BY month ASC
        `, [...activeParams, topTitleNames])
        : { rows: [] };
      const topTitlesMonthlyMap = new Map();
      for (const row of topTitlesMonthlyResult.rows) {
        if (!topTitlesMonthlyMap.has(row.title)) topTitlesMonthlyMap.set(row.title, []);
        topTitlesMonthlyMap.get(row.title).push({
          month: row.month,
          count: parseInt(row.count, 10) || 0
        });
      }

      response.charts[chartKey] = {
        itemsByCategory: topTitlesResult.rows.map((record, index) => {
          const count = parseInt(record.count, 10) || 0;
          const onLoan = parseInt(record.on_loan_count, 10) || 0;
          const missing = (parseInt(record.missing_count, 10) || 0) + (parseInt(record.lost_assumed_count, 10) || 0);
          const notAvailable = parseInt(record.not_available_count, 10) || 0;

          return {
            category: record.title,
            count,
            ...(recent
              ? {
                checkoutsRecent: parseInt(record.checkouts_in_window, 10) || 0,
                checkoutsRecentByMonth: topTitlesMonthlyMap.get(record.title) || []
              }
              : {
                checkoutsHistoric: parseInt(record.checkouts_historic, 10) || 0,
                checkoutsHistoricByMonth: topTitlesMonthlyMap.get(record.title) || []
              }),
            onLoan: {
              count: onLoan,
              totalPrice: parseFloat(record.on_loan_price) || 0,
              totalCharges: parseInt(record.on_loan_charges, 10) || 0,
              totalTurnover: parseFloat(record.on_loan_turnover) || 0,
              earliestDate: record.on_loan_earliest_date,
              latestDate: record.on_loan_latest_date
            },
            missing: {
              count: missing,
              totalPrice: (parseFloat(record.missing_price) || 0) + (parseFloat(record.lost_assumed_price) || 0),
              totalCharges: (parseInt(record.missing_charges, 10) || 0) + (parseInt(record.lost_assumed_charges, 10) || 0),
              totalTurnover: (parseFloat(record.missing_turnover) || 0) + (parseFloat(record.lost_assumed_turnover) || 0),
              earliestDate: record.missing_earliest_date && record.lost_assumed_earliest_date
                ? (record.missing_earliest_date < record.lost_assumed_earliest_date ? record.missing_earliest_date : record.lost_assumed_earliest_date)
                : (record.missing_earliest_date || record.lost_assumed_earliest_date),
              latestDate: record.missing_latest_date && record.lost_assumed_latest_date
                ? (record.missing_latest_date > record.lost_assumed_latest_date ? record.missing_latest_date : record.lost_assumed_latest_date)
                : (record.missing_latest_date || record.lost_assumed_latest_date)
            },
            notAvailable: {
              count: notAvailable,
              totalPrice: parseFloat(record.not_available_price) || 0,
              totalCharges: parseInt(record.not_available_charges, 10) || 0,
              totalTurnover: parseFloat(record.not_available_turnover) || 0,
              earliestDate: record.not_available_earliest_date,
              latestDate: record.not_available_latest_date
            },
            available: {
              count: count - onLoan - missing - notAvailable,
              totalPrice: parseFloat(record.available_price) || 0,
              totalCharges: parseInt(record.available_charges, 10) || 0,
              totalTurnover: parseFloat(record.available_turnover) || 0,
              earliestDate: record.available_earliest_date,
              latestDate: record.available_latest_date
            },
            totalCharges: parseInt(record.total_charges, 10) || 0,
            totalPrice: parseFloat(record.total_price) || 0,
            totalTurnover: parseFloat(record.total_turnover) || 0,
            earliestDate: record.earliest_date,
            latestDate: record.latest_date,
            color: colorPalette[index % colorPalette.length],
            excluded: 0
          };
        })
      };
      logChartTiming(chartKey, topTitlesStart);
      } // end top titles
      }

      if (requestedCharts.has('library')) {
      const libraryStart = Date.now();
      // 2. LIBRARY chart
      const libraryQuery = `
        SELECT 
          ${needsSubjectJoin ? 'bd.' : ''}item_library_code as library_code,
          COUNT(${needsSubjectJoin ? 'DISTINCT bd.item_barcode' : '*'}) as count,
          SUM(CASE WHEN ${ON_LOAN_COND} THEN 1 ELSE 0 END) as on_loan_count,
          SUM(CASE WHEN ${MISSING_COND} THEN 1 ELSE 0 END) as missing_count,
          SUM(CASE WHEN ${LOST_COND} THEN 1 ELSE 0 END) as lost_assumed_count,
          SUM(CASE WHEN ${NOT_AVAILABLE_COND} THEN 1 ELSE 0 END) as not_available_count,
          SUM(COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,0)) AS total_charges,
          SUM(COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price,0)) AS total_price,
          SUM(COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,0)) AS total_turnover,
          SUM(CASE WHEN ${ON_LOAN_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price,0) ELSE 0 END) as on_loan_price,
          SUM(CASE WHEN ${MISSING_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price,0) ELSE 0 END) as missing_price,
          SUM(CASE WHEN ${LOST_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price,0) ELSE 0 END) as lost_assumed_price,
          SUM(CASE WHEN ${AVAILABLE_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price,0) ELSE 0 END) as available_price,
          SUM(CASE WHEN ${NOT_AVAILABLE_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price,0) ELSE 0 END) as not_available_price,
          SUM(CASE WHEN ${ON_LOAN_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,0) ELSE 0 END) as on_loan_charges,
          SUM(CASE WHEN ${MISSING_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,0) ELSE 0 END) as missing_charges,
          SUM(CASE WHEN ${LOST_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,0) ELSE 0 END) as lost_assumed_charges,
          SUM(CASE WHEN ${AVAILABLE_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,0) ELSE 0 END) as available_charges,
          SUM(CASE WHEN ${NOT_AVAILABLE_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,0) ELSE 0 END) as not_available_charges,
          SUM(CASE WHEN ${ON_LOAN_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,0) ELSE 0 END) as on_loan_turnover,
          SUM(CASE WHEN ${MISSING_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,0) ELSE 0 END) as missing_turnover,
          SUM(CASE WHEN ${LOST_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,0) ELSE 0 END) as lost_assumed_turnover,
          SUM(CASE WHEN ${AVAILABLE_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,0) ELSE 0 END) as available_turnover,
          SUM(CASE WHEN ${NOT_AVAILABLE_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,0) ELSE 0 END) as not_available_turnover,
          MIN(CASE WHEN ${ON_LOAN_COND} THEN ${p}item_created_date ELSE NULL END) as on_loan_earliest_date,
          MAX(CASE WHEN ${ON_LOAN_COND} THEN ${latestItemDateSql(p)} ELSE NULL END) as on_loan_latest_date,
          MIN(CASE WHEN ${MISSING_COND} THEN ${p}item_created_date ELSE NULL END) as missing_earliest_date,
          MAX(CASE WHEN ${MISSING_COND} THEN ${latestItemDateSql(p)} ELSE NULL END) as missing_latest_date,
          MIN(CASE WHEN ${LOST_COND} THEN ${p}item_created_date ELSE NULL END) as lost_assumed_earliest_date,
          MAX(CASE WHEN ${LOST_COND} THEN ${latestItemDateSql(p)} ELSE NULL END) as lost_assumed_latest_date,
          MIN(CASE WHEN ${AVAILABLE_COND} THEN ${p}item_created_date ELSE NULL END) as available_earliest_date,
          MAX(CASE WHEN ${AVAILABLE_COND} THEN ${latestItemDateSql(p)} ELSE NULL END) as available_latest_date,
          MIN(CASE WHEN ${NOT_AVAILABLE_COND} THEN ${p}item_created_date ELSE NULL END) as not_available_earliest_date,
          MAX(CASE WHEN ${NOT_AVAILABLE_COND} THEN ${latestItemDateSql(p)} ELSE NULL END) as not_available_latest_date,
          MIN(${needsSubjectJoin ? 'bd.' : ''}item_created_date) AS earliest_date,
          MAX(${latestItemDateSql(needsSubjectJoin ? 'bd.' : '')}) AS latest_date,
          SUM(COALESCE(th_hist.checkouts_historic, 0)) AS checkouts_historic
        ${fromClause}
        ${activeConditions.length > 0 ? 'WHERE ' + activeConditions.join(' AND ') : ''}
        GROUP BY ${needsSubjectJoin ? 'bd.' : ''}item_library_code
        ORDER BY COUNT(${needsSubjectJoin ? 'DISTINCT bd.item_barcode' : '*'}) DESC
      `;
      const libraryMonthlyMap = await getMonthlyByCategory(`${needsSubjectJoin ? 'bd.' : ''}item_library_code`);
      const libraryResult = await pool.query(libraryQuery, activeParams);

      response.charts.library = {
        itemsByCategory: await Promise.all(
          libraryResult.rows.map(async (record, index) => {
            const onLoan = parseInt(record.on_loan_count);
            const missing = (parseInt(record.missing_count) || 0) + (parseInt(record.lost_assumed_count) || 0);
            const notAvailable = parseInt(record.not_available_count);
            const total = parseInt(record.count);
            
            const categoryData = {
              category: record.library_code || 'Unknown',
              count: total,
              checkoutsHistoric: parseInt(record.checkouts_historic) || 0,
              checkoutsHistoricByMonth: libraryMonthlyMap.get(record.library_code) || [],
              onLoan: {
                count: onLoan,
                totalPrice: parseFloat(record.on_loan_price) || 0,
                totalCharges: parseInt(record.on_loan_charges) || 0,
                totalTurnover: parseFloat(record.on_loan_turnover) || 0,
                earliestDate: record.on_loan_earliest_date,
                latestDate: record.on_loan_latest_date
              },
              missing: {
                count: missing,
                totalPrice: (parseFloat(record.missing_price) || 0) + (parseFloat(record.lost_assumed_price) || 0),
                totalCharges: (parseInt(record.missing_charges) || 0) + (parseInt(record.lost_assumed_charges) || 0),
                totalTurnover: (parseFloat(record.missing_turnover) || 0) + (parseFloat(record.lost_assumed_turnover) || 0),
                earliestDate: record.missing_earliest_date && record.lost_assumed_earliest_date
                  ? (record.missing_earliest_date < record.lost_assumed_earliest_date ? record.missing_earliest_date : record.lost_assumed_earliest_date)
                  : (record.missing_earliest_date || record.lost_assumed_earliest_date),
                latestDate: record.missing_latest_date && record.lost_assumed_latest_date
                  ? (record.missing_latest_date > record.lost_assumed_latest_date ? record.missing_latest_date : record.lost_assumed_latest_date)
                  : (record.missing_latest_date || record.lost_assumed_latest_date)
              },
              notAvailable: {
                count: notAvailable,
                totalPrice: parseFloat(record.not_available_price) || 0,
                totalCharges: parseInt(record.not_available_charges) || 0,
                totalTurnover: parseFloat(record.not_available_turnover) || 0,
                earliestDate: record.not_available_earliest_date,
                latestDate: record.not_available_latest_date
              },
              available: {
                count: total - onLoan - missing - notAvailable,
                totalPrice: parseFloat(record.available_price) || 0,
                totalCharges: parseInt(record.available_charges) || 0,
                totalTurnover: parseFloat(record.available_turnover) || 0,
                earliestDate: record.available_earliest_date,
                latestDate: record.available_latest_date
              },
              totalCharges: parseInt(record.total_charges) || 0,
              totalPrice: parseFloat(record.total_price) || 0,
              totalTurnover: parseFloat(record.total_turnover) || 0,
              earliestDate: record.earliest_date,
              latestDate: record.latest_date,
              color: colorPalette[index % colorPalette.length],
              excluded: 0
            };

            // Calculate excluded count if any filter is applied (library chart)
            if (hasAnyFilter && shouldComputeCategoryExcluded) {
              let unfilteredCatCondition, unfilteredCatParams, unfilteredCatQuery;
              
              if (needsSubjectJoin) {
                unfilteredCatCondition = [
                  ...baseConditions,
                  record.library_code ? `bd.item_library_code = $${baseParams.length + 1}` : `bd.item_library_code IS NULL`
                ];
                unfilteredCatParams = record.library_code ? [...baseParams, record.library_code] : baseParams;
                unfilteredCatQuery = `
                  SELECT COUNT(DISTINCT bd.item_barcode) AS unfiltered_count 
                  ${fromClause}
                  WHERE ${unfilteredCatCondition.join(' AND ')}
                `;
              } else {
                unfilteredCatCondition = [
                  ...baseConditions,
                  record.library_code ? `item_library_code = $${baseParams.length + 1}` : `item_library_code IS NULL`
                ];
                unfilteredCatParams = record.library_code ? [...baseParams, record.library_code] : baseParams;
                unfilteredCatQuery = `
                  SELECT COUNT(*) AS unfiltered_count FROM ${TABLE}
                  WHERE ${unfilteredCatCondition.join(' AND ')}
                `;
              }
              
              const unfilteredResult = await pool.query(unfilteredCatQuery, unfilteredCatParams);
              const unfilteredCount = parseInt(unfilteredResult.rows[0].unfiltered_count) || 0;
              categoryData.excluded = unfilteredCount - total;
            }

            return categoryData;
          })
        )
      };
      logChartTiming('library', libraryStart);
      } // end library

      if (requestedCharts.has('status')) {
      const statusStart = Date.now();
      // 3. STATUS chart
      const statusQuery = `
        SELECT 
          ${needsSubjectJoin ? 'bd.' : ''}item_status as status,
          COUNT(${needsSubjectJoin ? 'DISTINCT bd.item_barcode' : '*'}) as count,
          SUM(COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,0)) AS total_charges,
          SUM(COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price,0)) AS total_price,
          SUM(COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,0)) AS total_turnover,
          MIN(${needsSubjectJoin ? 'bd.' : ''}item_created_date) AS earliest_date,
          MAX(${latestItemDateSql(needsSubjectJoin ? 'bd.' : '')}) AS latest_date,
          SUM(COALESCE(th_hist.checkouts_historic, 0)) AS checkouts_historic
        ${fromClause}
        ${activeConditions.length > 0 ? 'WHERE ' + activeConditions.join(' AND ') : ''}
        GROUP BY ${needsSubjectJoin ? 'bd.' : ''}item_status
        ORDER BY COUNT(${needsSubjectJoin ? 'DISTINCT bd.item_barcode' : '*'}) DESC
      `;
      const statusMonthlyMap = await getMonthlyByCategory(`${needsSubjectJoin ? 'bd.' : ''}item_status`);
      const statusResult = await pool.query(statusQuery, activeParams);

      response.charts.status = {
        itemsByCategory: await Promise.all(
          statusResult.rows.map(async (record, index) => {
            const count = parseInt(record.count);
            const status = record.status;
            const totalPrice = parseFloat(record.total_price) || 0;
            const totalCharges = parseInt(record.total_charges) || 0;
            const totalTurnover = parseFloat(record.total_turnover) || 0;
            const earliestDate = record.earliest_date;
            const latestDate = record.latest_date;
            
            const categoryData = {
              category: status || 'Unknown',
              count: count,
              checkoutsHistoric: parseInt(record.checkouts_historic) || 0,
              checkoutsHistoricByMonth: statusMonthlyMap.get(record.status) || [],
              onLoan: {
                count: ['ON-LOAN', 'HOLDS', 'INTRANSIT', 'INSTRANSIT'].includes(status) ? count : 0,
                totalPrice: ['ON-LOAN', 'HOLDS', 'INTRANSIT', 'INSTRANSIT'].includes(status) ? totalPrice : 0,
                totalCharges: ['ON-LOAN', 'HOLDS', 'INTRANSIT', 'INSTRANSIT'].includes(status) ? totalCharges : 0,
                totalTurnover: ['ON-LOAN', 'HOLDS', 'INTRANSIT', 'INSTRANSIT'].includes(status) ? totalTurnover : 0,
                earliestDate: ['ON-LOAN', 'HOLDS', 'INTRANSIT', 'INSTRANSIT'].includes(status) ? earliestDate : null,
                latestDate: ['ON-LOAN', 'HOLDS', 'INTRANSIT', 'INSTRANSIT'].includes(status) ? latestDate : null
              },
              missing: {
                count: ['MISSING', 'LOST-ASSUM', 'LOST-CLAIM'].includes(status) ? count : 0,
                totalPrice: ['MISSING', 'LOST-ASSUM', 'LOST-CLAIM'].includes(status) ? totalPrice : 0,
                totalCharges: ['MISSING', 'LOST-ASSUM', 'LOST-CLAIM'].includes(status) ? totalCharges : 0,
                totalTurnover: ['MISSING', 'LOST-ASSUM', 'LOST-CLAIM'].includes(status) ? totalTurnover : 0,
                earliestDate: ['MISSING', 'LOST-ASSUM', 'LOST-CLAIM'].includes(status) ? earliestDate : null,
                latestDate: ['MISSING', 'LOST-ASSUM', 'LOST-CLAIM'].includes(status) ? latestDate : null
              },
              notAvailable: {
                count: status === 'AVAIL_SOON' ? count : 0,
                totalPrice: status === 'AVAIL_SOON' ? totalPrice : 0,
                totalCharges: status === 'AVAIL_SOON' ? totalCharges : 0,
                totalTurnover: status === 'AVAIL_SOON' ? totalTurnover : 0,
                earliestDate: status === 'AVAIL_SOON' ? earliestDate : null,
                latestDate: status === 'AVAIL_SOON' ? latestDate : null
              },
              available: {
                count: !['ON-LOAN', 'HOLDS', 'INTRANSIT', 'INSTRANSIT', 'AVAIL_SOON', 'MISSING', 'LOST-ASSUM', 'LOST-CLAIM'].includes(status) ? count : 0,
                totalPrice: !['ON-LOAN', 'HOLDS', 'INTRANSIT', 'INSTRANSIT', 'AVAIL_SOON', 'MISSING', 'LOST-ASSUM', 'LOST-CLAIM'].includes(status) ? totalPrice : 0,
                totalCharges: !['ON-LOAN', 'HOLDS', 'INTRANSIT', 'INSTRANSIT', 'AVAIL_SOON', 'MISSING', 'LOST-ASSUM', 'LOST-CLAIM'].includes(status) ? totalCharges : 0,
                totalTurnover: !['ON-LOAN', 'HOLDS', 'INTRANSIT', 'INSTRANSIT', 'AVAIL_SOON', 'MISSING', 'LOST-ASSUM', 'LOST-CLAIM'].includes(status) ? totalTurnover : 0,
                earliestDate: !['ON-LOAN', 'HOLDS', 'INTRANSIT', 'INSTRANSIT', 'AVAIL_SOON', 'MISSING', 'LOST-ASSUM', 'LOST-CLAIM'].includes(status) ? earliestDate : null,
                latestDate: !['ON-LOAN', 'HOLDS', 'INTRANSIT', 'INSTRANSIT', 'AVAIL_SOON', 'MISSING', 'LOST-ASSUM', 'LOST-CLAIM'].includes(status) ? latestDate : null
              },
              totalCharges: totalCharges,
              totalPrice: totalPrice,
              totalTurnover: totalTurnover,
              earliestDate: earliestDate,
              latestDate: latestDate,
              color: colorPalette[index % colorPalette.length],
              excluded: 0
            };

            // Calculate excluded count if any filter is applied (status chart)
            if (hasAnyFilter && shouldComputeCategoryExcluded) {
              let unfilteredCatCondition, unfilteredCatParams, unfilteredCatQuery;
              
              if (needsSubjectJoin) {
                unfilteredCatCondition = [
                  ...baseConditions,
                  record.status ? `bd.item_status = $${baseParams.length + 1}` : `bd.item_status IS NULL`
                ];
                unfilteredCatParams = record.status ? [...baseParams, record.status] : baseParams;
                unfilteredCatQuery = `
                  SELECT COUNT(DISTINCT bd.item_barcode) AS unfiltered_count 
                  ${fromClause}
                  WHERE ${unfilteredCatCondition.join(' AND ')}
                `;
              } else {
                unfilteredCatCondition = [
                  ...baseConditions,
                  record.status ? `item_status = $${baseParams.length + 1}` : `item_status IS NULL`
                ];
                unfilteredCatParams = record.status ? [...baseParams, record.status] : baseParams;
                unfilteredCatQuery = `
                  SELECT COUNT(*) AS unfiltered_count FROM ${TABLE}
                  WHERE ${unfilteredCatCondition.join(' AND ')}
                `;
              }
              
              const unfilteredResult = await pool.query(unfilteredCatQuery, unfilteredCatParams);
              const unfilteredCount = parseInt(unfilteredResult.rows[0].unfiltered_count) || 0;
              categoryData.excluded = unfilteredCount - count;
            }

            return categoryData;
          })
        )
      };
      logChartTiming('status', statusStart);
      } // end status

      if (requestedCharts.has('age')) {
      const ageStart = Date.now();
      // 4. AGE chart
      const ageCategories = [
        { min: 0, max: 2, label: '0-2 years', color: colorPalette[0] },
        { min: 3, max: 5, label: '3-5 years', color: colorPalette[1] },
        { min: 6, max: 10, label: '6-10 years', color: colorPalette[2] },
        { min: 11, max: 15, label: '11-15 years', color: colorPalette[3] },
        { min: 16, max: Number.MAX_SAFE_INTEGER, label: '16+ years', color: colorPalette[4] }
      ];

      const ageData = await processCategories(
        ageCategories,
        `EXTRACT(YEAR FROM NOW()) - EXTRACT(YEAR FROM ${needsSubjectJoin ? 'bd.' : ''}item_created_date)`
      );

      response.charts.age = {
        itemsByCategory: await Promise.all(
          ageData.categories.map(async (category, index) => {
            const categoryData = {
              category: category.label,
              count: ageData.counts[index],
              checkoutsHistoric: ageData.checkoutsHistoricCounts[index],
              checkoutsHistoricByMonth: ageData.checkoutsHistoricByMonthBuckets[index],
              onLoan: {
                count: ageData.onLoanCounts[index],
                totalPrice: ageData.onLoanPrice[index],
                totalCharges: ageData.onLoanCharges[index],
                totalTurnover: ageData.onLoanTurnover[index],
                earliestDate: ageData.onLoanEarliestDates[index],
                latestDate: ageData.onLoanLatestDates[index]
              },
              missing: {
                count: ageData.missingCounts[index] + ageData.lostAssumedCounts[index],
                totalPrice: ageData.missingPrice[index] + ageData.lostAssumedPrice[index],
                totalCharges: ageData.missingCharges[index] + ageData.lostAssumedCharges[index],
                totalTurnover: ageData.missingTurnover[index] + ageData.lostAssumedTurnover[index],
                earliestDate: ageData.missingEarliestDates[index] && ageData.lostAssumedEarliestDates[index]
                  ? (ageData.missingEarliestDates[index] < ageData.lostAssumedEarliestDates[index] ? ageData.missingEarliestDates[index] : ageData.lostAssumedEarliestDates[index])
                  : (ageData.missingEarliestDates[index] || ageData.lostAssumedEarliestDates[index]),
                latestDate: ageData.missingLatestDates[index] && ageData.lostAssumedLatestDates[index]
                  ? (ageData.missingLatestDates[index] > ageData.lostAssumedLatestDates[index] ? ageData.missingLatestDates[index] : ageData.lostAssumedLatestDates[index])
                  : (ageData.missingLatestDates[index] || ageData.lostAssumedLatestDates[index])
              },
              notAvailable: {
                count: ageData.notAvailableCounts[index],
                totalPrice: ageData.notAvailablePrice[index],
                totalCharges: ageData.notAvailableCharges[index],
                totalTurnover: ageData.notAvailableTurnover[index],
                earliestDate: ageData.notAvailableEarliestDates[index],
                latestDate: ageData.notAvailableLatestDates[index]
              },
              available: {
                count: ageData.counts[index] - ageData.onLoanCounts[index] - (ageData.missingCounts[index] + ageData.lostAssumedCounts[index]) - ageData.notAvailableCounts[index],
                totalPrice: ageData.availablePrice[index],
                totalCharges: ageData.availableCharges[index],
                totalTurnover: ageData.availableTurnover[index],
                earliestDate: ageData.availableEarliestDates[index],
                latestDate: ageData.availableLatestDates[index]
              },
              totalCharges: ageData.totalCharges[index],
              totalPrice: ageData.totalPrice[index],
              totalTurnover: ageData.totalTurnover[index],
              earliestDate: ageData.earliestDates[index],
              latestDate: ageData.latestDates[index],
              color: category.color,
              excluded: 0
            };
            
            // Calculate excluded count if any filter is applied
            if (hasAnyFilter && shouldComputeCategoryExcluded) {
              const unfilteredCatCondition = [
                ...baseConditions,
                `(EXTRACT(YEAR FROM NOW()) - EXTRACT(YEAR FROM ${needsSubjectJoin ? 'bd.' : ''}item_created_date)) >= ${category.min}`,
                `(EXTRACT(YEAR FROM NOW()) - EXTRACT(YEAR FROM ${needsSubjectJoin ? 'bd.' : ''}item_created_date)) <= ${category.max}`
              ];
              const unfilteredCatQuery = `
                SELECT COUNT(${needsSubjectJoin ? 'DISTINCT bd.item_barcode' : '*'}) AS unfiltered_count 
                ${fromClause}
                WHERE ${unfilteredCatCondition.join(' AND ')}
              `;
              const unfilteredResult = await pool.query(unfilteredCatQuery, baseParams);
              const unfilteredCount = parseInt(unfilteredResult.rows[0].unfiltered_count) || 0;
              categoryData.excluded = unfilteredCount - ageData.counts[index];
            }
            
            return categoryData;
          })
        )
      };
      logChartTiming('age', ageStart);
      } // end age

      if (requestedCharts.has('inactivity')) {
      const inactivityStart = Date.now();
      // 5. INACTIVITY chart
      const inactivityCategories = [
        { min: 0, max: 6, label: '0-6 months', color: colorPalette[0] },
        { min: 7, max: 12, label: '7-12 months', color: colorPalette[1] },
        { min: 13, max: 24, label: '1-2 years', color: colorPalette[2] },
        { min: 25, max: 36, label: '2-3 years', color: colorPalette[3] },
        { min: 37, max: Number.MAX_SAFE_INTEGER, label: '3+ years', color: colorPalette[4] }
      ];

      const inactivityData = await processCategories(
        inactivityCategories,
        `EXTRACT(MONTH FROM AGE(NOW(), ${needsSubjectJoin ? 'bd.' : ''}item_last_activity_date)) + 12 * EXTRACT(YEAR FROM AGE(NOW(), ${needsSubjectJoin ? 'bd.' : ''}item_last_activity_date))`
      );

      response.charts.inactivity = {
        itemsByCategory: await Promise.all(
          inactivityData.categories.map(async (category, index) => {
            const categoryData = {
              category: category.label,
              count: inactivityData.counts[index],
              checkoutsHistoric: inactivityData.checkoutsHistoricCounts[index],
              checkoutsHistoricByMonth: inactivityData.checkoutsHistoricByMonthBuckets[index],
              onLoan: {
                count: inactivityData.onLoanCounts[index],
                totalPrice: inactivityData.onLoanPrice[index],
                totalCharges: inactivityData.onLoanCharges[index],
                totalTurnover: inactivityData.onLoanTurnover[index],
                earliestDate: inactivityData.onLoanEarliestDates[index],
                latestDate: inactivityData.onLoanLatestDates[index]
              },
              missing: {
                count: inactivityData.missingCounts[index] + inactivityData.lostAssumedCounts[index],
                totalPrice: inactivityData.missingPrice[index] + inactivityData.lostAssumedPrice[index],
                totalCharges: inactivityData.missingCharges[index] + inactivityData.lostAssumedCharges[index],
                totalTurnover: inactivityData.missingTurnover[index] + inactivityData.lostAssumedTurnover[index],
                earliestDate: inactivityData.missingEarliestDates[index] && inactivityData.lostAssumedEarliestDates[index]
                  ? (inactivityData.missingEarliestDates[index] < inactivityData.lostAssumedEarliestDates[index] ? inactivityData.missingEarliestDates[index] : inactivityData.lostAssumedEarliestDates[index])
                  : (inactivityData.missingEarliestDates[index] || inactivityData.lostAssumedEarliestDates[index]),
                latestDate: inactivityData.missingLatestDates[index] && inactivityData.lostAssumedLatestDates[index]
                  ? (inactivityData.missingLatestDates[index] > inactivityData.lostAssumedLatestDates[index] ? inactivityData.missingLatestDates[index] : inactivityData.lostAssumedLatestDates[index])
                  : (inactivityData.missingLatestDates[index] || inactivityData.lostAssumedLatestDates[index])
              },
              notAvailable: {
                count: inactivityData.notAvailableCounts[index],
                totalPrice: inactivityData.notAvailablePrice[index],
                totalCharges: inactivityData.notAvailableCharges[index],
                totalTurnover: inactivityData.notAvailableTurnover[index],
                earliestDate: inactivityData.notAvailableEarliestDates[index],
                latestDate: inactivityData.notAvailableLatestDates[index]
              },
              available: {
                count: inactivityData.counts[index] - inactivityData.onLoanCounts[index] - (inactivityData.missingCounts[index] + inactivityData.lostAssumedCounts[index]) - inactivityData.notAvailableCounts[index],
                totalPrice: inactivityData.availablePrice[index],
                totalCharges: inactivityData.availableCharges[index],
                totalTurnover: inactivityData.availableTurnover[index],
                earliestDate: inactivityData.availableEarliestDates[index],
                latestDate: inactivityData.availableLatestDates[index]
              },
              totalCharges: inactivityData.totalCharges[index],
              totalPrice: inactivityData.totalPrice[index],
              totalTurnover: inactivityData.totalTurnover[index],
              earliestDate: inactivityData.earliestDates[index],
              latestDate: inactivityData.latestDates[index],
              color: category.color,
              excluded: 0
            };
            
            // Calculate excluded count if any filter is applied
            if (hasAnyFilter && shouldComputeCategoryExcluded) {
              const unfilteredCatCondition = [
                ...baseConditions,
                `(EXTRACT(MONTH FROM AGE(NOW(), ${needsSubjectJoin ? 'bd.' : ''}item_last_activity_date)) + 12 * EXTRACT(YEAR FROM AGE(NOW(), ${needsSubjectJoin ? 'bd.' : ''}item_last_activity_date))) >= ${category.min}`,
                `(EXTRACT(MONTH FROM AGE(NOW(), ${needsSubjectJoin ? 'bd.' : ''}item_last_activity_date)) + 12 * EXTRACT(YEAR FROM AGE(NOW(), ${needsSubjectJoin ? 'bd.' : ''}item_last_activity_date))) <= ${category.max}`
              ];
              const unfilteredCatQuery = `
                SELECT COUNT(${needsSubjectJoin ? 'DISTINCT bd.item_barcode' : '*'}) AS unfiltered_count 
                ${fromClause}
                WHERE ${unfilteredCatCondition.join(' AND ')}
              `;
              const unfilteredResult = await pool.query(unfilteredCatQuery, baseParams);
              const unfilteredCount = parseInt(unfilteredResult.rows[0].unfiltered_count) || 0;
              categoryData.excluded = unfilteredCount - inactivityData.counts[index];
            }
            
            return categoryData;
          })
        )
      };
      logChartTiming('inactivity', inactivityStart);
      } // end inactivity

      if (requestedCharts.has('charges')) {
      const chargesStart = Date.now();
      // 6. CHARGES chart
      const chargesCategories = [
        { min: 0, max: 0, label: 'No checkouts', color: colorPalette[0] },
        { min: 1, max: 5, label: '1-5 checkouts', color: colorPalette[1] },
        { min: 6, max: 10, label: '6-10 checkouts', color: colorPalette[2] },
        { min: 11, max: 25, label: '11-25 checkouts', color: colorPalette[3] },
        { min: 26, max: 50, label: '26-50 checkouts', color: colorPalette[4] },
        { min: 51, max: Number.MAX_SAFE_INTEGER, label: '50+ checkouts', color: colorPalette[5] }
      ];

      const chargesData = await processCategories(
        chargesCategories,
        `${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges`
      );

      response.charts.charges = {
        itemsByCategory: await Promise.all(
          chargesData.categories.map(async (category, index) => {
            const categoryData = {
              category: category.label,
              count: chargesData.counts[index],
              checkoutsHistoric: chargesData.checkoutsHistoricCounts[index],
              checkoutsHistoricByMonth: chargesData.checkoutsHistoricByMonthBuckets[index],
              onLoan: {
                count: chargesData.onLoanCounts[index],
                totalPrice: chargesData.onLoanPrice[index],
                totalCharges: chargesData.onLoanCharges[index],
                totalTurnover: chargesData.onLoanTurnover[index],
                earliestDate: chargesData.onLoanEarliestDates[index],
                latestDate: chargesData.onLoanLatestDates[index]
              },
              missing: {
                count: chargesData.missingCounts[index] + chargesData.lostAssumedCounts[index],
                totalPrice: chargesData.missingPrice[index] + chargesData.lostAssumedPrice[index],
                totalCharges: chargesData.missingCharges[index] + chargesData.lostAssumedCharges[index],
                totalTurnover: chargesData.missingTurnover[index] + chargesData.lostAssumedTurnover[index],
                earliestDate: chargesData.missingEarliestDates[index] && chargesData.lostAssumedEarliestDates[index]
                  ? (chargesData.missingEarliestDates[index] < chargesData.lostAssumedEarliestDates[index] ? chargesData.missingEarliestDates[index] : chargesData.lostAssumedEarliestDates[index])
                  : (chargesData.missingEarliestDates[index] || chargesData.lostAssumedEarliestDates[index]),
                latestDate: chargesData.missingLatestDates[index] && chargesData.lostAssumedLatestDates[index]
                  ? (chargesData.missingLatestDates[index] > chargesData.lostAssumedLatestDates[index] ? chargesData.missingLatestDates[index] : chargesData.lostAssumedLatestDates[index])
                  : (chargesData.missingLatestDates[index] || chargesData.lostAssumedLatestDates[index])
              },
              notAvailable: {
                count: chargesData.notAvailableCounts[index],
                totalPrice: chargesData.notAvailablePrice[index],
                totalCharges: chargesData.notAvailableCharges[index],
                totalTurnover: chargesData.notAvailableTurnover[index],
                earliestDate: chargesData.notAvailableEarliestDates[index],
                latestDate: chargesData.notAvailableLatestDates[index]
              },
              available: {
                count: chargesData.counts[index] - chargesData.onLoanCounts[index] - (chargesData.missingCounts[index] + chargesData.lostAssumedCounts[index]) - chargesData.notAvailableCounts[index],
                totalPrice: chargesData.availablePrice[index],
                totalCharges: chargesData.availableCharges[index],
                totalTurnover: chargesData.availableTurnover[index],
                earliestDate: chargesData.availableEarliestDates[index],
                latestDate: chargesData.availableLatestDates[index]
              },
              totalCharges: chargesData.totalCharges[index],
              totalPrice: chargesData.totalPrice[index],
              totalTurnover: chargesData.totalTurnover[index],
              earliestDate: chargesData.earliestDates[index],
              latestDate: chargesData.latestDates[index],
              color: category.color,
              excluded: 0
            };
            
            // Calculate excluded count if any filter is applied
            if (hasAnyFilter && shouldComputeCategoryExcluded) {
              const unfilteredCatCondition = [
                ...baseConditions,
                `${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges >= ${category.min}`,
                `${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges <= ${category.max}`
              ];
              const unfilteredCatQuery = `
                SELECT COUNT(${needsSubjectJoin ? 'DISTINCT bd.item_barcode' : '*'}) AS unfiltered_count 
                ${fromClause}
                WHERE ${unfilteredCatCondition.join(' AND ')}
              `;
              const unfilteredResult = await pool.query(unfilteredCatQuery, baseParams);
              const unfilteredCount = parseInt(unfilteredResult.rows[0].unfiltered_count) || 0;
              categoryData.excluded = unfilteredCount - chargesData.counts[index];
            }
            
            return categoryData;
          })
        )
      };
      logChartTiming('charges', chargesStart);
      } // end charges

      if (requestedCharts.has('bisac')) {
      const bisacStart = Date.now();
      // 7. BISAC chart
      const bisacQuery = `
        SELECT 
          ${needsSubjectJoin ? 'bd.' : ''}bisac as bisac,
          COUNT(${needsSubjectJoin ? 'DISTINCT bd.item_barcode' : '*'}) as count,
          SUM(CASE WHEN ${ON_LOAN_COND} THEN 1 ELSE 0 END) as on_loan_count,
          SUM(CASE WHEN ${MISSING_COND} THEN 1 ELSE 0 END) as missing_count,
          SUM(CASE WHEN ${LOST_COND} THEN 1 ELSE 0 END) as lost_assumed_count,
          SUM(CASE WHEN ${NOT_AVAILABLE_COND} THEN 1 ELSE 0 END) as not_available_count,
          SUM(COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,0)) AS total_charges,
          SUM(COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price,0)) AS total_price,
          SUM(COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,0)) AS total_turnover,
          SUM(CASE WHEN ${ON_LOAN_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price,0) ELSE 0 END) as on_loan_price,
          SUM(CASE WHEN ${MISSING_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price,0) ELSE 0 END) as missing_price,
          SUM(CASE WHEN ${LOST_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price,0) ELSE 0 END) as lost_assumed_price,
          SUM(CASE WHEN ${AVAILABLE_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price,0) ELSE 0 END) as available_price,
          SUM(CASE WHEN ${NOT_AVAILABLE_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price,0) ELSE 0 END) as not_available_price,
          SUM(CASE WHEN ${ON_LOAN_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,0) ELSE 0 END) as on_loan_charges,
          SUM(CASE WHEN ${MISSING_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,0) ELSE 0 END) as missing_charges,
          SUM(CASE WHEN ${LOST_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,0) ELSE 0 END) as lost_assumed_charges,
          SUM(CASE WHEN ${AVAILABLE_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,0) ELSE 0 END) as available_charges,
          SUM(CASE WHEN ${NOT_AVAILABLE_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,0) ELSE 0 END) as not_available_charges,
          SUM(CASE WHEN ${ON_LOAN_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,0) ELSE 0 END) as on_loan_turnover,
          SUM(CASE WHEN ${MISSING_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,0) ELSE 0 END) as missing_turnover,
          SUM(CASE WHEN ${LOST_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,0) ELSE 0 END) as lost_assumed_turnover,
          SUM(CASE WHEN ${AVAILABLE_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,0) ELSE 0 END) as available_turnover,
          SUM(CASE WHEN ${NOT_AVAILABLE_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,0) ELSE 0 END) as not_available_turnover,
          MIN(CASE WHEN ${ON_LOAN_COND} THEN ${p}item_created_date ELSE NULL END) as on_loan_earliest_date,
          MAX(CASE WHEN ${ON_LOAN_COND} THEN ${latestItemDateSql(p)} ELSE NULL END) as on_loan_latest_date,
          MIN(CASE WHEN ${MISSING_COND} THEN ${p}item_created_date ELSE NULL END) as missing_earliest_date,
          MAX(CASE WHEN ${MISSING_COND} THEN ${latestItemDateSql(p)} ELSE NULL END) as missing_latest_date,
          MIN(CASE WHEN ${LOST_COND} THEN ${p}item_created_date ELSE NULL END) as lost_assumed_earliest_date,
          MAX(CASE WHEN ${LOST_COND} THEN ${latestItemDateSql(p)} ELSE NULL END) as lost_assumed_latest_date,
          MIN(CASE WHEN ${AVAILABLE_COND} THEN ${p}item_created_date ELSE NULL END) as available_earliest_date,
          MAX(CASE WHEN ${AVAILABLE_COND} THEN ${latestItemDateSql(p)} ELSE NULL END) as available_latest_date,
          MIN(CASE WHEN ${NOT_AVAILABLE_COND} THEN ${p}item_created_date ELSE NULL END) as not_available_earliest_date,
          MAX(CASE WHEN ${NOT_AVAILABLE_COND} THEN ${latestItemDateSql(p)} ELSE NULL END) as not_available_latest_date,
          MIN(${needsSubjectJoin ? 'bd.' : ''}item_created_date) AS earliest_date,
          MAX(${latestItemDateSql(needsSubjectJoin ? 'bd.' : '')}) AS latest_date,
          SUM(COALESCE(th_hist.checkouts_historic, 0)) AS checkouts_historic
        ${fromClause}
        ${activeConditions.length > 0 ? 'WHERE ' + activeConditions.join(' AND ') : ''}
        GROUP BY ${needsSubjectJoin ? 'bd.' : ''}bisac
        ORDER BY COUNT(${needsSubjectJoin ? 'DISTINCT bd.item_barcode' : '*'}) DESC
      `;
      const bisacMonthlyMap = await getMonthlyByCategory(`${needsSubjectJoin ? 'bd.' : ''}bisac`);
      const bisacResult = await pool.query(bisacQuery, activeParams);

      response.charts.bisac = {
        itemsByCategory: await Promise.all(
          bisacResult.rows.map(async (record, index) => {
            const onLoan = parseInt(record.on_loan_count);
            const missing = (parseInt(record.missing_count) || 0) + (parseInt(record.lost_assumed_count) || 0);
            const notAvailable = parseInt(record.not_available_count);
            const total = parseInt(record.count);

            const categoryData = {
              category: record.bisac || 'Unclassified',
              count: total,
              checkoutsHistoric: parseInt(record.checkouts_historic) || 0,
              checkoutsHistoricByMonth: bisacMonthlyMap.get(record.bisac) || [],
              onLoan: {
                count: onLoan,
                totalPrice: parseFloat(record.on_loan_price) || 0,
                totalCharges: parseInt(record.on_loan_charges) || 0,
                totalTurnover: parseFloat(record.on_loan_turnover) || 0,
                earliestDate: record.on_loan_earliest_date,
                latestDate: record.on_loan_latest_date
              },
              missing: {
                count: missing,
                totalPrice: (parseFloat(record.missing_price) || 0) + (parseFloat(record.lost_assumed_price) || 0),
                totalCharges: (parseInt(record.missing_charges) || 0) + (parseInt(record.lost_assumed_charges) || 0),
                totalTurnover: (parseFloat(record.missing_turnover) || 0) + (parseFloat(record.lost_assumed_turnover) || 0),
                earliestDate: record.missing_earliest_date && record.lost_assumed_earliest_date
                  ? (record.missing_earliest_date < record.lost_assumed_earliest_date ? record.missing_earliest_date : record.lost_assumed_earliest_date)
                  : (record.missing_earliest_date || record.lost_assumed_earliest_date),
                latestDate: record.missing_latest_date && record.lost_assumed_latest_date
                  ? (record.missing_latest_date > record.lost_assumed_latest_date ? record.missing_latest_date : record.lost_assumed_latest_date)
                  : (record.missing_latest_date || record.lost_assumed_latest_date)
              },
              notAvailable: {
                count: notAvailable,
                totalPrice: parseFloat(record.not_available_price) || 0,
                totalCharges: parseInt(record.not_available_charges) || 0,
                totalTurnover: parseFloat(record.not_available_turnover) || 0,
                earliestDate: record.not_available_earliest_date,
                latestDate: record.not_available_latest_date
              },
              available: {
                count: total - onLoan - missing - notAvailable,
                totalPrice: parseFloat(record.available_price) || 0,
                totalCharges: parseInt(record.available_charges) || 0,
                totalTurnover: parseFloat(record.available_turnover) || 0,
                earliestDate: record.available_earliest_date,
                latestDate: record.available_latest_date
              },
              totalCharges: parseInt(record.total_charges) || 0,
              totalPrice: parseFloat(record.total_price) || 0,
              totalTurnover: parseFloat(record.total_turnover) || 0,
              earliestDate: record.earliest_date,
              latestDate: record.latest_date,
              color: colorPalette[index % colorPalette.length],
              excluded: 0
            };

            if (hasAnyFilter && shouldComputeCategoryExcluded) {
              let unfilteredCatCondition, unfilteredCatParams, unfilteredCatQuery;

              if (needsSubjectJoin) {
                unfilteredCatCondition = [
                  ...baseConditions,
                  record.bisac ? `bd.bisac = $${baseParams.length + 1}` : `bd.bisac IS NULL`
                ];
                unfilteredCatParams = record.bisac ? [...baseParams, record.bisac] : baseParams;
                unfilteredCatQuery = `
                  SELECT COUNT(DISTINCT bd.item_barcode) AS unfiltered_count
                  ${fromClause}
                  WHERE ${unfilteredCatCondition.join(' AND ')}
                `;
              } else {
                unfilteredCatCondition = [
                  ...baseConditions,
                  record.bisac ? `bisac = $${baseParams.length + 1}` : `bisac IS NULL`
                ];
                unfilteredCatParams = record.bisac ? [...baseParams, record.bisac] : baseParams;
                unfilteredCatQuery = `
                  SELECT COUNT(*) AS unfiltered_count FROM ${TABLE}
                  WHERE ${unfilteredCatCondition.join(' AND ')}
                `;
              }

              const unfilteredResult = await pool.query(unfilteredCatQuery, unfilteredCatParams);
              const unfilteredCount = parseInt(unfilteredResult.rows[0].unfiltered_count) || 0;
              categoryData.excluded = unfilteredCount - total;
            }

            return categoryData;
          })
        )
      };
      logChartTiming('bisac', bisacStart);
      } // end bisac

      if (requestedCharts.has('geography')) {
      const geographyStart = Date.now();
      // 8. Geography chart
      const geographyQuery = `
        SELECT 
          ${needsSubjectJoin ? 'bd.' : ''}geography as geography,
          COUNT(${needsSubjectJoin ? 'DISTINCT bd.item_barcode' : '*'}) as count,
          SUM(CASE WHEN ${ON_LOAN_COND} THEN 1 ELSE 0 END) as on_loan_count,
          SUM(CASE WHEN ${MISSING_COND} THEN 1 ELSE 0 END) as missing_count,
          SUM(CASE WHEN ${LOST_COND} THEN 1 ELSE 0 END) as lost_assumed_count,
          SUM(CASE WHEN ${NOT_AVAILABLE_COND} THEN 1 ELSE 0 END) as not_available_count,
          SUM(COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,0)) AS total_charges,
          SUM(COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price,0)) AS total_price,
          SUM(COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,0)) AS total_turnover,
          SUM(CASE WHEN ${ON_LOAN_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price,0) ELSE 0 END) as on_loan_price,
          SUM(CASE WHEN ${MISSING_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price,0) ELSE 0 END) as missing_price,
          SUM(CASE WHEN ${LOST_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price,0) ELSE 0 END) as lost_assumed_price,
          SUM(CASE WHEN ${AVAILABLE_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price,0) ELSE 0 END) as available_price,
          SUM(CASE WHEN ${NOT_AVAILABLE_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price,0) ELSE 0 END) as not_available_price,
          SUM(CASE WHEN ${ON_LOAN_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,0) ELSE 0 END) as on_loan_charges,
          SUM(CASE WHEN ${MISSING_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,0) ELSE 0 END) as missing_charges,
          SUM(CASE WHEN ${LOST_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,0) ELSE 0 END) as lost_assumed_charges,
          SUM(CASE WHEN ${AVAILABLE_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,0) ELSE 0 END) as available_charges,
          SUM(CASE WHEN ${NOT_AVAILABLE_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,0) ELSE 0 END) as not_available_charges,
          SUM(CASE WHEN ${ON_LOAN_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,0) ELSE 0 END) as on_loan_turnover,
          SUM(CASE WHEN ${MISSING_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,0) ELSE 0 END) as missing_turnover,
          SUM(CASE WHEN ${LOST_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,0) ELSE 0 END) as lost_assumed_turnover,
          SUM(CASE WHEN ${AVAILABLE_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,0) ELSE 0 END) as available_turnover,
          SUM(CASE WHEN ${NOT_AVAILABLE_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,0) ELSE 0 END) as not_available_turnover,
          MIN(CASE WHEN ${ON_LOAN_COND} THEN ${p}item_created_date ELSE NULL END) as on_loan_earliest_date,
          MAX(CASE WHEN ${ON_LOAN_COND} THEN ${latestItemDateSql(p)} ELSE NULL END) as on_loan_latest_date,
          MIN(CASE WHEN ${MISSING_COND} THEN ${p}item_created_date ELSE NULL END) as missing_earliest_date,
          MAX(CASE WHEN ${MISSING_COND} THEN ${latestItemDateSql(p)} ELSE NULL END) as missing_latest_date,
          MIN(CASE WHEN ${LOST_COND} THEN ${p}item_created_date ELSE NULL END) as lost_assumed_earliest_date,
          MAX(CASE WHEN ${LOST_COND} THEN ${latestItemDateSql(p)} ELSE NULL END) as lost_assumed_latest_date,
          MIN(CASE WHEN ${AVAILABLE_COND} THEN ${p}item_created_date ELSE NULL END) as available_earliest_date,
          MAX(CASE WHEN ${AVAILABLE_COND} THEN ${latestItemDateSql(p)} ELSE NULL END) as available_latest_date,
          MIN(CASE WHEN ${NOT_AVAILABLE_COND} THEN ${p}item_created_date ELSE NULL END) as not_available_earliest_date,
          MAX(CASE WHEN ${NOT_AVAILABLE_COND} THEN ${latestItemDateSql(p)} ELSE NULL END) as not_available_latest_date,
          MIN(${needsSubjectJoin ? 'bd.' : ''}item_created_date) AS earliest_date,
          MAX(${latestItemDateSql(needsSubjectJoin ? 'bd.' : '')}) AS latest_date,
          SUM(COALESCE(th_hist.checkouts_historic, 0)) AS checkouts_historic
        ${fromClause}
        ${activeConditions.length > 0 ? 'WHERE ' + activeConditions.join(' AND ') : ''}
        GROUP BY ${needsSubjectJoin ? 'bd.' : ''}geography
        ORDER BY COUNT(${needsSubjectJoin ? 'DISTINCT bd.item_barcode' : '*'}) DESC
      `;
      const geographyMonthlyMap = await getMonthlyByCategory(`${needsSubjectJoin ? 'bd.' : ''}geography`);
      const geographyResult = await pool.query(geographyQuery, activeParams);

      response.charts.geography = {
        itemsByCategory: await Promise.all(
          geographyResult.rows.map(async (record, index) => {
            const onLoan = parseInt(record.on_loan_count);
            const missing = (parseInt(record.missing_count) || 0) + (parseInt(record.lost_assumed_count) || 0);
            const notAvailable = parseInt(record.not_available_count);
            const total = parseInt(record.count);

            const categoryData = {
              category: record.geography || 'Unclassified',
              count: total,
              checkoutsHistoric: parseInt(record.checkouts_historic) || 0,
              checkoutsHistoricByMonth: geographyMonthlyMap.get(record.geography) || [],
              onLoan: {
                count: onLoan,
                totalPrice: parseFloat(record.on_loan_price) || 0,
                totalCharges: parseInt(record.on_loan_charges) || 0,
                totalTurnover: parseFloat(record.on_loan_turnover) || 0,
                earliestDate: record.on_loan_earliest_date,
                latestDate: record.on_loan_latest_date
              },
              missing: {
                count: missing,
                totalPrice: (parseFloat(record.missing_price) || 0) + (parseFloat(record.lost_assumed_price) || 0),
                totalCharges: (parseInt(record.missing_charges) || 0) + (parseInt(record.lost_assumed_charges) || 0),
                totalTurnover: (parseFloat(record.missing_turnover) || 0) + (parseFloat(record.lost_assumed_turnover) || 0),
                earliestDate: record.missing_earliest_date && record.lost_assumed_earliest_date
                  ? (record.missing_earliest_date < record.lost_assumed_earliest_date ? record.missing_earliest_date : record.lost_assumed_earliest_date)
                  : (record.missing_earliest_date || record.lost_assumed_earliest_date),
                latestDate: record.missing_latest_date && record.lost_assumed_latest_date
                  ? (record.missing_latest_date > record.lost_assumed_latest_date ? record.missing_latest_date : record.lost_assumed_latest_date)
                  : (record.missing_latest_date || record.lost_assumed_latest_date)
              },
              notAvailable: {
                count: notAvailable,
                totalPrice: parseFloat(record.not_available_price) || 0,
                totalCharges: parseInt(record.not_available_charges) || 0,
                totalTurnover: parseFloat(record.not_available_turnover) || 0,
                earliestDate: record.not_available_earliest_date,
                latestDate: record.not_available_latest_date
              },
              available: {
                count: total - onLoan - missing - notAvailable,
                totalPrice: parseFloat(record.available_price) || 0,
                totalCharges: parseInt(record.available_charges) || 0,
                totalTurnover: parseFloat(record.available_turnover) || 0,
                earliestDate: record.available_earliest_date,
                latestDate: record.available_latest_date
              },
              totalCharges: parseInt(record.total_charges) || 0,
              totalPrice: parseFloat(record.total_price) || 0,
              totalTurnover: parseFloat(record.total_turnover) || 0,
              earliestDate: record.earliest_date,
              latestDate: record.latest_date,
              color: colorPalette[index % colorPalette.length],
              excluded: 0
            };

            if (hasAnyFilter && shouldComputeCategoryExcluded) {
              let unfilteredCatCondition, unfilteredCatParams, unfilteredCatQuery;

              if (needsSubjectJoin) {
                unfilteredCatCondition = [
                  ...baseConditions,
                  record.geography ? `bd.geography = $${baseParams.length + 1}` : `bd.geography IS NULL`
                ];
                unfilteredCatParams = record.geography ? [...baseParams, record.geography] : baseParams;
                unfilteredCatQuery = `
                  SELECT COUNT(DISTINCT bd.item_barcode) AS unfiltered_count
                  ${fromClause}
                  WHERE ${unfilteredCatCondition.join(' AND ')}
                `;
              } else {
                unfilteredCatCondition = [
                  ...baseConditions,
                  record.geography ? `geography = $${baseParams.length + 1}` : `geography IS NULL`
                ];
                unfilteredCatParams = record.geography ? [...baseParams, record.geography] : baseParams;
                unfilteredCatQuery = `
                  SELECT COUNT(*) AS unfiltered_count FROM ${TABLE}
                  WHERE ${unfilteredCatCondition.join(' AND ')}
                `;
              }

              const unfilteredResult = await pool.query(unfilteredCatQuery, unfilteredCatParams);
              const unfilteredCount = parseInt(unfilteredResult.rows[0].unfiltered_count) || 0;
              categoryData.excluded = unfilteredCount - total;
            }

            return categoryData;
          })
        )
      };
      logChartTiming('geography', geographyStart);
      } // end geography

      if (requestedCharts.has('dei')) {
      const deiStart = Date.now();
      // 9. DEI chart
      const deiCategoryExpr = `COALESCE(NULLIF(TRIM(db.dei_category), ''), 'Unclassified')`;
      const deiFromClause = needsSubjectJoin
        ? `FROM ${TABLE} bd LEFT JOIN ${BARCODE_TABLE} bs ON bd.item_barcode = bs.item_barcode LEFT JOIN ${thHistSubquery} th_hist ON bd.item_barcode = th_hist.item_barcode LEFT JOIN dei_books db ON bd.item_barcode = db.barcode`
        : `FROM ${TABLE} LEFT JOIN ${thHistSubquery} th_hist ON ${TABLE}.item_barcode = th_hist.item_barcode LEFT JOIN dei_books db ON ${TABLE}.item_barcode = db.barcode`;

      const deiMonthlyFromClause = needsSubjectJoin
        ? `FROM ${TH_TABLE} th INNER JOIN ${TABLE} bd ON th.item_barcode = bd.item_barcode LEFT JOIN ${BARCODE_TABLE} bs ON bd.item_barcode = bs.item_barcode LEFT JOIN dei_books db ON bd.item_barcode = db.barcode`
        : `FROM ${TH_TABLE} th INNER JOIN ${TABLE} ON th.item_barcode = ${TABLE}.item_barcode LEFT JOIN dei_books db ON ${TABLE}.item_barcode = db.barcode`;

      const deiMonthlyQuery = `
        SELECT
          ${deiCategoryExpr} AS category_value,
          TO_CHAR(th.trans_stat_date, 'YYYY-MM') AS month,
          COUNT(*) AS count
        ${deiMonthlyFromClause}
        WHERE th.trans_stat_desc != 'Discharge Item'
          ${activeConditions.length > 0 ? 'AND ' + activeConditions.join(' AND ') : ''}
        GROUP BY ${deiCategoryExpr}, TO_CHAR(th.trans_stat_date, 'YYYY-MM')
        ORDER BY month ASC
      `;
      const deiMonthlyResult = await pool.query(deiMonthlyQuery, activeParams);
      const deiMonthlyMap = new Map();
      for (const row of deiMonthlyResult.rows) {
        const key = row.category_value;
        if (!deiMonthlyMap.has(key)) deiMonthlyMap.set(key, []);
        deiMonthlyMap.get(key).push({ month: row.month, count: parseInt(row.count) });
      }

      const deiQuery = `
        SELECT
          ${deiCategoryExpr} AS dei_category,
          COUNT(*) AS count,
          SUM(CASE WHEN ${ON_LOAN_COND} THEN 1 ELSE 0 END) as on_loan_count,
          SUM(CASE WHEN ${MISSING_COND} THEN 1 ELSE 0 END) as missing_count,
          SUM(CASE WHEN ${LOST_COND} THEN 1 ELSE 0 END) as lost_assumed_count,
          SUM(CASE WHEN ${NOT_AVAILABLE_COND} THEN 1 ELSE 0 END) as not_available_count,
          SUM(COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,0)) AS total_charges,
          SUM(COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price,0)) AS total_price,
          SUM(COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,0)) AS total_turnover,
          SUM(CASE WHEN ${ON_LOAN_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price,0) ELSE 0 END) as on_loan_price,
          SUM(CASE WHEN ${MISSING_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price,0) ELSE 0 END) as missing_price,
          SUM(CASE WHEN ${LOST_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price,0) ELSE 0 END) as lost_assumed_price,
          SUM(CASE WHEN ${AVAILABLE_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price,0) ELSE 0 END) as available_price,
          SUM(CASE WHEN ${NOT_AVAILABLE_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price,0) ELSE 0 END) as not_available_price,
          SUM(CASE WHEN ${ON_LOAN_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,0) ELSE 0 END) as on_loan_charges,
          SUM(CASE WHEN ${MISSING_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,0) ELSE 0 END) as missing_charges,
          SUM(CASE WHEN ${LOST_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,0) ELSE 0 END) as lost_assumed_charges,
          SUM(CASE WHEN ${AVAILABLE_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,0) ELSE 0 END) as available_charges,
          SUM(CASE WHEN ${NOT_AVAILABLE_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,0) ELSE 0 END) as not_available_charges,
          SUM(CASE WHEN ${ON_LOAN_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,0) ELSE 0 END) as on_loan_turnover,
          SUM(CASE WHEN ${MISSING_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,0) ELSE 0 END) as missing_turnover,
          SUM(CASE WHEN ${LOST_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,0) ELSE 0 END) as lost_assumed_turnover,
          SUM(CASE WHEN ${AVAILABLE_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,0) ELSE 0 END) as available_turnover,
          SUM(CASE WHEN ${NOT_AVAILABLE_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,0) ELSE 0 END) as not_available_turnover,
          MIN(CASE WHEN ${ON_LOAN_COND} THEN ${p}item_created_date ELSE NULL END) as on_loan_earliest_date,
          MAX(CASE WHEN ${ON_LOAN_COND} THEN ${latestItemDateSql(p)} ELSE NULL END) as on_loan_latest_date,
          MIN(CASE WHEN ${MISSING_COND} THEN ${p}item_created_date ELSE NULL END) as missing_earliest_date,
          MAX(CASE WHEN ${MISSING_COND} THEN ${latestItemDateSql(p)} ELSE NULL END) as missing_latest_date,
          MIN(CASE WHEN ${LOST_COND} THEN ${p}item_created_date ELSE NULL END) as lost_assumed_earliest_date,
          MAX(CASE WHEN ${LOST_COND} THEN ${latestItemDateSql(p)} ELSE NULL END) as lost_assumed_latest_date,
          MIN(CASE WHEN ${AVAILABLE_COND} THEN ${p}item_created_date ELSE NULL END) as available_earliest_date,
          MAX(CASE WHEN ${AVAILABLE_COND} THEN ${latestItemDateSql(p)} ELSE NULL END) as available_latest_date,
          MIN(CASE WHEN ${NOT_AVAILABLE_COND} THEN ${p}item_created_date ELSE NULL END) as not_available_earliest_date,
          MAX(CASE WHEN ${NOT_AVAILABLE_COND} THEN ${latestItemDateSql(p)} ELSE NULL END) as not_available_latest_date,
          MIN(${needsSubjectJoin ? 'bd.' : ''}item_created_date) AS earliest_date,
          MAX(${latestItemDateSql(needsSubjectJoin ? 'bd.' : '')}) AS latest_date,
          SUM(COALESCE(th_hist.checkouts_historic, 0)) AS checkouts_historic
        ${deiFromClause}
        ${activeConditions.length > 0 ? 'WHERE ' + activeConditions.join(' AND ') : ''}
        GROUP BY ${deiCategoryExpr}
        ORDER BY COUNT(*) DESC
      `;
      const deiResult = await pool.query(deiQuery, activeParams);

      response.charts.dei = {
        itemsByCategory: deiResult.rows.map((record, index) => {
          const onLoan = parseInt(record.on_loan_count);
          const missing = (parseInt(record.missing_count) || 0) + (parseInt(record.lost_assumed_count) || 0);
          const notAvailable = parseInt(record.not_available_count);
          const total = parseInt(record.count);

          return {
            category: record.dei_category || 'Unclassified',
            count: total,
            checkoutsHistoric: parseInt(record.checkouts_historic) || 0,
            checkoutsHistoricByMonth: deiMonthlyMap.get(record.dei_category) || [],
            onLoan: {
              count: onLoan,
              totalPrice: parseFloat(record.on_loan_price) || 0,
              totalCharges: parseInt(record.on_loan_charges) || 0,
              totalTurnover: parseFloat(record.on_loan_turnover) || 0,
              earliestDate: record.on_loan_earliest_date,
              latestDate: record.on_loan_latest_date
            },
            missing: {
              count: missing,
              totalPrice: (parseFloat(record.missing_price) || 0) + (parseFloat(record.lost_assumed_price) || 0),
              totalCharges: (parseInt(record.missing_charges) || 0) + (parseInt(record.lost_assumed_charges) || 0),
              totalTurnover: (parseFloat(record.missing_turnover) || 0) + (parseFloat(record.lost_assumed_turnover) || 0),
              earliestDate: record.missing_earliest_date && record.lost_assumed_earliest_date
                ? (record.missing_earliest_date < record.lost_assumed_earliest_date ? record.missing_earliest_date : record.lost_assumed_earliest_date)
                : (record.missing_earliest_date || record.lost_assumed_earliest_date),
              latestDate: record.missing_latest_date && record.lost_assumed_latest_date
                ? (record.missing_latest_date > record.lost_assumed_latest_date ? record.missing_latest_date : record.lost_assumed_latest_date)
                : (record.missing_latest_date || record.lost_assumed_latest_date)
            },
            notAvailable: {
              count: notAvailable,
              totalPrice: parseFloat(record.not_available_price) || 0,
              totalCharges: parseInt(record.not_available_charges) || 0,
              totalTurnover: parseFloat(record.not_available_turnover) || 0,
              earliestDate: record.not_available_earliest_date,
              latestDate: record.not_available_latest_date
            },
            available: {
              count: total - onLoan - missing - notAvailable,
              totalPrice: parseFloat(record.available_price) || 0,
              totalCharges: parseInt(record.available_charges) || 0,
              totalTurnover: parseFloat(record.available_turnover) || 0,
              earliestDate: record.available_earliest_date,
              latestDate: record.available_latest_date
            },
            totalCharges: parseInt(record.total_charges) || 0,
            totalPrice: parseFloat(record.total_price) || 0,
            totalTurnover: parseFloat(record.total_turnover) || 0,
            earliestDate: record.earliest_date,
            latestDate: record.latest_date,
            color: colorPalette[index % colorPalette.length],
            excluded: 0
          };
        })
      };
      logChartTiming('dei', deiStart);
      } // end dei

      if (requestedCharts.has('itemtype')) {
      const itemTypeStart = Date.now();
      // 10. ITEM TYPE chart
      const itemTypeQuery = `
        SELECT 
          ${needsSubjectJoin ? 'bd.' : ''}item_type as item_type,
          COUNT(${needsSubjectJoin ? 'DISTINCT bd.item_barcode' : '*'}) as count,
          SUM(CASE WHEN ${ON_LOAN_COND} THEN 1 ELSE 0 END) as on_loan_count,
          SUM(CASE WHEN ${MISSING_COND} THEN 1 ELSE 0 END) as missing_count,
          SUM(CASE WHEN ${LOST_COND} THEN 1 ELSE 0 END) as lost_assumed_count,
          SUM(CASE WHEN ${NOT_AVAILABLE_COND} THEN 1 ELSE 0 END) as not_available_count,
          SUM(COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,0)) AS total_charges,
          SUM(COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price,0)) AS total_price,
          SUM(COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,0)) AS total_turnover,
          SUM(CASE WHEN ${ON_LOAN_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price,0) ELSE 0 END) as on_loan_price,
          SUM(CASE WHEN ${MISSING_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price,0) ELSE 0 END) as missing_price,
          SUM(CASE WHEN ${LOST_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price,0) ELSE 0 END) as lost_assumed_price,
          SUM(CASE WHEN ${AVAILABLE_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price,0) ELSE 0 END) as available_price,
          SUM(CASE WHEN ${NOT_AVAILABLE_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_price,0) ELSE 0 END) as not_available_price,
          SUM(CASE WHEN ${ON_LOAN_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,0) ELSE 0 END) as on_loan_charges,
          SUM(CASE WHEN ${MISSING_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,0) ELSE 0 END) as missing_charges,
          SUM(CASE WHEN ${LOST_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,0) ELSE 0 END) as lost_assumed_charges,
          SUM(CASE WHEN ${AVAILABLE_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,0) ELSE 0 END) as available_charges,
          SUM(CASE WHEN ${NOT_AVAILABLE_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}item_legacy_total_charges,0) ELSE 0 END) as not_available_charges,
          SUM(CASE WHEN ${ON_LOAN_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,0) ELSE 0 END) as on_loan_turnover,
          SUM(CASE WHEN ${MISSING_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,0) ELSE 0 END) as missing_turnover,
          SUM(CASE WHEN ${LOST_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,0) ELSE 0 END) as lost_assumed_turnover,
          SUM(CASE WHEN ${AVAILABLE_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,0) ELSE 0 END) as available_turnover,
          SUM(CASE WHEN ${NOT_AVAILABLE_COND} THEN COALESCE(${needsSubjectJoin ? 'bd.' : ''}average_annual_turnover,0) ELSE 0 END) as not_available_turnover,
          MIN(CASE WHEN ${ON_LOAN_COND} THEN ${p}item_created_date ELSE NULL END) as on_loan_earliest_date,
          MAX(CASE WHEN ${ON_LOAN_COND} THEN ${latestItemDateSql(p)} ELSE NULL END) as on_loan_latest_date,
          MIN(CASE WHEN ${MISSING_COND} THEN ${p}item_created_date ELSE NULL END) as missing_earliest_date,
          MAX(CASE WHEN ${MISSING_COND} THEN ${latestItemDateSql(p)} ELSE NULL END) as missing_latest_date,
          MIN(CASE WHEN ${LOST_COND} THEN ${p}item_created_date ELSE NULL END) as lost_assumed_earliest_date,
          MAX(CASE WHEN ${LOST_COND} THEN ${latestItemDateSql(p)} ELSE NULL END) as lost_assumed_latest_date,
          MIN(CASE WHEN ${AVAILABLE_COND} THEN ${p}item_created_date ELSE NULL END) as available_earliest_date,
          MAX(CASE WHEN ${AVAILABLE_COND} THEN ${latestItemDateSql(p)} ELSE NULL END) as available_latest_date,
          MIN(CASE WHEN ${NOT_AVAILABLE_COND} THEN ${p}item_created_date ELSE NULL END) as not_available_earliest_date,
          MAX(CASE WHEN ${NOT_AVAILABLE_COND} THEN ${latestItemDateSql(p)} ELSE NULL END) as not_available_latest_date,
          MIN(${needsSubjectJoin ? 'bd.' : ''}item_created_date) AS earliest_date,
          MAX(${latestItemDateSql(needsSubjectJoin ? 'bd.' : '')}) AS latest_date,
          SUM(COALESCE(th_hist.checkouts_historic, 0)) AS checkouts_historic
        ${fromClause}
        ${activeConditions.length > 0 ? 'WHERE ' + activeConditions.join(' AND ') : ''}
        GROUP BY ${needsSubjectJoin ? 'bd.' : ''}item_type
        ORDER BY COUNT(${needsSubjectJoin ? 'DISTINCT bd.item_barcode' : '*'}) DESC
      `;
      const itemTypeMonthlyMap = await getMonthlyByCategory(`${needsSubjectJoin ? 'bd.' : ''}item_type`);
      const itemTypeResult = await pool.query(itemTypeQuery, activeParams);

      response.charts.itemType = {
        itemsByCategory: await Promise.all(
          itemTypeResult.rows.map(async (record, index) => {
            const onLoan = parseInt(record.on_loan_count);
            const missing = (parseInt(record.missing_count) || 0) + (parseInt(record.lost_assumed_count) || 0);
            const notAvailable = parseInt(record.not_available_count);
            const total = parseInt(record.count);
            
            const categoryData = {
              category: record.item_type || 'Unknown',
              count: total,
              checkoutsHistoric: parseInt(record.checkouts_historic) || 0,
              checkoutsHistoricByMonth: itemTypeMonthlyMap.get(record.item_type) || [],
              onLoan: {
                count: onLoan,
                totalPrice: parseFloat(record.on_loan_price) || 0,
                totalCharges: parseInt(record.on_loan_charges) || 0,
                totalTurnover: parseFloat(record.on_loan_turnover) || 0,
                earliestDate: record.on_loan_earliest_date,
                latestDate: record.on_loan_latest_date
              },
              missing: {
                count: missing,
                totalPrice: (parseFloat(record.missing_price) || 0) + (parseFloat(record.lost_assumed_price) || 0),
                totalCharges: (parseInt(record.missing_charges) || 0) + (parseInt(record.lost_assumed_charges) || 0),
                totalTurnover: (parseFloat(record.missing_turnover) || 0) + (parseFloat(record.lost_assumed_turnover) || 0),
                earliestDate: record.missing_earliest_date && record.lost_assumed_earliest_date
                  ? (record.missing_earliest_date < record.lost_assumed_earliest_date ? record.missing_earliest_date : record.lost_assumed_earliest_date)
                  : (record.missing_earliest_date || record.lost_assumed_earliest_date),
                latestDate: record.missing_latest_date && record.lost_assumed_latest_date
                  ? (record.missing_latest_date > record.lost_assumed_latest_date ? record.missing_latest_date : record.lost_assumed_latest_date)
                  : (record.missing_latest_date || record.lost_assumed_latest_date)
              },
              notAvailable: {
                count: notAvailable,
                totalPrice: parseFloat(record.not_available_price) || 0,
                totalCharges: parseInt(record.not_available_charges) || 0,
                totalTurnover: parseFloat(record.not_available_turnover) || 0,
                earliestDate: record.not_available_earliest_date,
                latestDate: record.not_available_latest_date
              },
              available: {
                count: total - onLoan - missing - notAvailable,
                totalPrice: parseFloat(record.available_price) || 0,
                totalCharges: parseInt(record.available_charges) || 0,
                totalTurnover: parseFloat(record.available_turnover) || 0,
                earliestDate: record.available_earliest_date,
                latestDate: record.available_latest_date
              },
              totalCharges: parseInt(record.total_charges) || 0,
              totalPrice: parseFloat(record.total_price) || 0,
              totalTurnover: parseFloat(record.total_turnover) || 0,
              earliestDate: record.earliest_date,
              latestDate: record.latest_date,
              color: colorPalette[index % colorPalette.length],
              excluded: 0
            };

            // Calculate excluded count if any filter is applied (itemType chart)
            if (hasAnyFilter && shouldComputeCategoryExcluded) {
              let unfilteredCatCondition, unfilteredCatParams, unfilteredCatQuery;
              
              if (needsSubjectJoin) {
                unfilteredCatCondition = [
                  ...baseConditions,
                  record.item_type ? `bd.item_type = $${baseParams.length + 1}` : `bd.item_type IS NULL`
                ];
                unfilteredCatParams = record.item_type ? [...baseParams, record.item_type] : baseParams;
                unfilteredCatQuery = `
                  SELECT COUNT(DISTINCT bd.item_barcode) AS unfiltered_count 
                  ${fromClause}
                  WHERE ${unfilteredCatCondition.join(' AND ')}
                `;
              } else {
                unfilteredCatCondition = [
                  ...baseConditions,
                  record.item_type ? `item_type = $${baseParams.length + 1}` : `item_type IS NULL`
                ];
                unfilteredCatParams = record.item_type ? [...baseParams, record.item_type] : baseParams;
                unfilteredCatQuery = `
                  SELECT COUNT(*) AS unfiltered_count FROM ${TABLE}
                  WHERE ${unfilteredCatCondition.join(' AND ')}
                `;
              }
              
              const unfilteredResult = await pool.query(unfilteredCatQuery, unfilteredCatParams);
              const unfilteredCount = parseInt(unfilteredResult.rows[0].unfiltered_count) || 0;
              categoryData.excluded = unfilteredCount - total;
            }

            return categoryData;
          })
        )
      };
      logChartTiming('itemtype', itemTypeStart);
      } // end itemType

      if (requestedCharts.has('transaction_location_history')) {
      const txLocationStart = Date.now();
      // 11. TRANSACTION LOCATION HISTORY chart
      const txLocationExpr = `COALESCE(NULLIF(TRIM(th.trans_stat_station_library), ''), 'Unknown')`;

      const txLocationQuery = `
        SELECT
          ${txLocationExpr} AS location,
          TO_CHAR(th.trans_stat_date, 'YYYY-MM') AS month,
          COUNT(*) AS count
        ${monthlyFromClause}
        WHERE th.trans_stat_desc != 'Discharge Item'
          ${activeConditions.length > 0 ? 'AND ' + activeConditions.join(' AND ') : ''}
        GROUP BY ${txLocationExpr}, TO_CHAR(th.trans_stat_date, 'YYYY-MM')
        ORDER BY month ASC
      `;

      // Fetch item counts grouped by library matching current active filters
      const libraryItemCountsQuery = `
        SELECT 
          ${needsSubjectJoin ? 'bd.' : ''}item_library_code AS library_code,
          COUNT(${needsSubjectJoin ? 'DISTINCT bd.item_barcode' : '*'}) AS count
        ${fromClause}
        ${activeConditions.length > 0 ? 'WHERE ' + activeConditions.join(' AND ') : ''}
        GROUP BY ${needsSubjectJoin ? 'bd.' : ''}item_library_code
      `;

      const [txLocationResult, libraryItemCountsResult] = await Promise.all([
        pool.query(txLocationQuery, activeParams),
        pool.query(libraryItemCountsQuery, activeParams)
      ]);

      const libraryItemCountsMap = new Map();
      for (const row of libraryItemCountsResult.rows) {
        if (row.library_code) {
          const rawCode = String(row.library_code).trim().toLowerCase();
          const cnt = parseInt(row.count) || 0;
          libraryItemCountsMap.set(rawCode, cnt);
          const stripped = rawCode.replace(/\s+library$/, '');
          if (stripped !== rawCode) {
            libraryItemCountsMap.set(stripped, cnt);
          }
        }
      }

      function getMappedLibraryItemCount(stationLocation) {
        const key = String(stationLocation || '').trim().toLowerCase();
        const mappedName = STATION_TO_LIBRARY_MAP[key];
        if (!mappedName) return null;
        const mappedLower = mappedName.toLowerCase();
        if (libraryItemCountsMap.has(mappedLower)) {
          return libraryItemCountsMap.get(mappedLower);
        }
        const mappedStripped = mappedLower.replace(/\s+library$/, '');
        if (libraryItemCountsMap.has(mappedStripped)) {
          return libraryItemCountsMap.get(mappedStripped);
        }
        for (const [libKey, count] of libraryItemCountsMap.entries()) {
          if (libKey.includes(mappedStripped) || mappedStripped.includes(libKey)) {
            return count;
          }
        }
        return 0;
      }

      const locationMonthlyMap = new Map();
      const locationTotals = new Map();

      for (const row of txLocationResult.rows) {
        const loc = row.location;
        const cnt = parseInt(row.count) || 0;
        if (!locationMonthlyMap.has(loc)) {
          locationMonthlyMap.set(loc, []);
        }
        locationMonthlyMap.get(loc).push({ month: row.month, count: cnt });
        locationTotals.set(loc, (locationTotals.get(loc) || 0) + cnt);
      }

      const sortedLocations = Array.from(locationTotals.entries())
        .sort((a, b) => b[1] - a[1]);

      response.charts.transaction_location_history = {
        itemsByCategory: sortedLocations.map(([location, totalCount], index) => {
          const mappedCount = getMappedLibraryItemCount(location);
          const categoryCount = mappedCount !== null ? mappedCount : totalCount;

          return {
            category: location,
            count: categoryCount,
            checkoutsHistoric: totalCount,
            checkoutsHistoricByMonth: locationMonthlyMap.get(location) || [],
            color: colorPalette[index % colorPalette.length]
          };
        })
      };
      logChartTiming('transaction_location_history', txLocationStart);
      } // end transaction_location_history

      res.status(200).json(response);

    } catch (err) {
      console.error('PostgreSQL error:', err);
      res.status(500).json({
        error: 'An error occurred while generating detailed chart data.',
        details: err.message,
        code: err.code || 'UNKNOWN',
      });
    }
  });

  return router;
};
