const express = require('express');
const { resolveCollectionGroupNames } = require('./collection-group-resolver');

module.exports = function(pool, TABLES, cache) {
  const router = express.Router();
  const TABLE = TABLES.SEARCHTABLE;
  const BARCODE_TABLE = 'barcodesearch';
  const TH_TABLE = 'transaction_history';

  // Pre-aggregated transaction_history subquery — counts checkouts (charges only, no renewals) per barcode
  const thHistSubquery = `(SELECT item_barcode, COUNT(*) AS checkouts_historic FROM ${TH_TABLE} WHERE trans_stat_desc = 'Charge Item Part B' GROUP BY item_barcode)`;

  // GET /api/chartdata-top-titles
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
        author,
        title,
        subject,
        months: monthsParam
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

      // months=X for the last X months, months=all for all time (defaults to 12)
      const monthsRaw = monthsParam === undefined || monthsParam === ''
        ? '12'
        : String(monthsParam).trim().toLowerCase();
      const allTime = monthsRaw === 'all';
      const monthsWindow = allTime ? null : Number(monthsRaw);
      if (!allTime && (!Number.isInteger(monthsWindow) || monthsWindow < 1)) {
        return res.status(400).json({
          error: 'Invalid months parameter',
          validOptions: ['positive whole number of months (e.g. 6)', 'all'],
          invalidProvided: monthsParam,
          examples: [
            '/chartdata-top-titles?libraryCode=ABC&months=6',
            '/chartdata-top-titles?libraryCode=ABC&months=all'
          ]
        });
      }

      const hasAuthorFilter = author && author.trim().length > 0;
      const hasTitleFilter = title && title.trim().length > 0;
      const hasSubjectFilter = subject && subject.trim().length > 0;
      const hasItemTypeFilter = itemTypeValues.length > 0;
      const hasBisacFilter = bisacParam && bisacParam.trim().length > 0;
      const hasGeographyFilter = geographyParam && geographyParam.trim().length > 0;
      const deiValues = deiParam
        ? deiParam
            .split(',')
            .map((value) => value.trim())
            .filter((value) => value.length > 0)
        : [];
      const hasDeiFilter = deiValues.length > 0;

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

      const latestItemDateSql = (prefix) => `GREATEST(${prefix}item_created_date, ${prefix}item_last_activity_date)`;

      const whereSql = baseConditions.length > 0 ? 'WHERE ' + baseConditions.join(' AND ') : '';

      const logChartTiming = (startTimeMs) => {
        const elapsedMs = Date.now() - startTimeMs;
        console.log(`[chartdata-top-titles] Prepared chart "top_titles" in ${elapsedMs}ms`);
      };

      const response = { charts: {} };

      const topTitlesStart = Date.now();
      // Checkouts only: renewals and discharges are excluded
      const periodCondition = `th.trans_stat_desc = 'Charge Item Part B'
            ${allTime ? '' : `AND th.trans_stat_date >= CURRENT_DATE - INTERVAL '${monthsWindow} months'`}
            AND th.trans_stat_date < CURRENT_DATE + INTERVAL '1 day'`;
      const periodCheckoutsCte = `
        , period_checkouts AS (
          SELECT filtered_items.item_barcode, COUNT(*) AS checkouts
          FROM filtered_items
          INNER JOIN ${TH_TABLE} th ON th.item_barcode = filtered_items.item_barcode
          WHERE ${periodCondition}
          GROUP BY filtered_items.item_barcode
        )`;
      const periodJoinSql = allTime
        ? ''
        : 'LEFT JOIN period_checkouts ON period_checkouts.item_barcode = filtered_items.item_barcode';
      // checkoutsInPeriod is always the monthly checkout events in the selected window (all months for all time)
      const periodCountSql = allTime
        ? 'SUM(checkouts_historic)'
        : 'SUM(COALESCE(period_checkouts.checkouts, 0))';
      // All time ranks by legacy total charges; a timeframe ranks by its checkout events
      const rankSql = allTime
        ? 'SUM(COALESCE(item_legacy_total_charges, 0))'
        : periodCountSql;
      // Monthly history is limited to the selected months window (same filter as period_checkouts).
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
            ${titleItemPrefix}catalog_author AS author,
            ${titleItemPrefix}item_status AS item_status,
            COALESCE(${titleItemPrefix}item_price, 0) AS item_price,
            COALESCE(${titleItemPrefix}item_legacy_total_charges, 0) AS item_legacy_total_charges,
            COALESCE(${titleItemPrefix}average_annual_turnover, 0) AS average_annual_turnover,
            ${titleItemPrefix}item_created_date AS item_created_date,
            ${latestItemDateSql(titleItemPrefix)} AS latest_item_date,
            COALESCE(th_hist.checkouts_historic, 0) AS checkouts_historic
          ${fromClause}
          ${whereSql}
          ORDER BY ${titleBarcodeField}
        )
      `;
      const filteredTitleItemsForMonthly = `
        WITH filtered_items AS (
          SELECT DISTINCT ON (${titleBarcodeField})
            ${titleItemPrefix}item_barcode AS item_barcode,
            ${titleItemPrefix}catalog_title AS title
          ${titleMonthlyFromClause}
          ${whereSql}
          ORDER BY ${titleBarcodeField}
        )
      `;
      const topTitlesQuery = `
        ${filteredTitleItems}${periodCheckoutsCte}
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
          MODE() WITHIN GROUP (ORDER BY author) FILTER (WHERE NULLIF(BTRIM(author), '') IS NOT NULL) AS author,
          SUM(checkouts_historic) AS checkouts_historic,
          ARRAY_AGG(filtered_items.item_barcode ORDER BY filtered_items.item_barcode) AS barcodes,
          ${periodCountSql} AS checkouts_in_period
        FROM filtered_items ${periodJoinSql}
        WHERE NULLIF(BTRIM(title), '') IS NOT NULL
        GROUP BY title
        HAVING ${rankSql} > 0
        ORDER BY ${rankSql} DESC, LOWER(title) ASC, title ASC
        LIMIT 100
      `;
      const topTitlesResult = await pool.query(topTitlesQuery, baseParams);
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
          WHERE ${periodCondition}
            AND filtered_items.title = ANY($${baseParams.length + 1})
          GROUP BY filtered_items.title, TO_CHAR(th.trans_stat_date, 'YYYY-MM')
          ORDER BY month ASC
        `, [...baseParams, topTitleNames])
        : { rows: [] };
      const topTitlesMonthlyMap = new Map();
      for (const row of topTitlesMonthlyResult.rows) {
        if (!topTitlesMonthlyMap.has(row.title)) topTitlesMonthlyMap.set(row.title, []);
        topTitlesMonthlyMap.get(row.title).push({
          month: row.month,
          count: parseInt(row.count, 10) || 0
        });
      }

      response.charts.top_titles = {
        months: allTime ? 'all' : monthsWindow,
        itemsByCategory: topTitlesResult.rows.map((record, index) => {
          const count = parseInt(record.count, 10) || 0;
          const onLoan = parseInt(record.on_loan_count, 10) || 0;
          const missing = (parseInt(record.missing_count, 10) || 0) + (parseInt(record.lost_assumed_count, 10) || 0);
          const notAvailable = parseInt(record.not_available_count, 10) || 0;

          return {
            category: record.title,
            author: record.author || null,
            count,
            checkoutsInPeriod: parseInt(record.checkouts_in_period, 10) || 0,
            checkoutsHistoric: parseInt(record.checkouts_historic, 10) || 0,
            checkoutsByMonth: topTitlesMonthlyMap.get(record.title) || [],
            barcodes: record.barcodes || [],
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
      logChartTiming(topTitlesStart);

      res.status(200).json(response);

    } catch (err) {
      console.error('PostgreSQL error:', err);
      res.status(500).json({
        error: 'An error occurred while generating top titles chart data.',
        details: err.message,
        code: err.code || 'UNKNOWN',
      });
    }
  });

  return router;
};
