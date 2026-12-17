const express = require('express');
const {
  HEALTHY_ITEM_METRICS,
  buildHealthyItemsCtes,
  buildMonthsMatchCondition,
  buildStatusFilter
} = require('./healthy-items-query');
const { buildCategoryFilters } = require('./item-category-filters');

module.exports = function(pool, TABLES, cache) {
  const router = express.Router();
  const ON_LOAN_STATUSES = ['ON-LOAN', 'HOLDS', 'INTRANSIT', 'INSTRANSIT'];
  const SHELF_FILL_EXCLUDED_STATUSES = [
    ...ON_LOAN_STATUSES,
    'MISSING',
    'LOST-ASSUM',
    'LOST-CLAIM',
    'AVAIL_SOON'
  ];

  function quoteStatuses(statuses) {
    return statuses.map((status) => `'${status}'`).join(', ');
  }

  const CHART_CONFIG = {
    grubby: {
      metric: 'Grubby',
      matchCondition: '(ct.metric_value IS NULL OR COALESCE(bd.item_legacy_total_charges, 0) >= ct.metric_value)',
      metricResponseField: 'minCharges',
      mode: 'matching'
    },
    dead: {
      metric: 'Dead',
      matchCondition: buildMonthsMatchCondition('bd.item_last_activity_date', 'ct.metric_value'),
      metricResponseField: 'inactiveMonths',
      mode: 'matching'
    },
    doa: {
      metric: 'Dead On Arrival',
      matchCondition: `(COALESCE(bd.item_legacy_total_charges, 0) <= 1 AND ${buildMonthsMatchCondition('bd.item_created_date', 'ct.metric_value')})`,
      metricResponseField: 'createdMonths',
      mode: 'matching'
    },
    age: {
      metric: 'Age',
      matchCondition: buildMonthsMatchCondition('bd.item_created_date', 'ct.metric_value'),
      metricResponseField: 'createdMonths',
      mode: 'matching'
    },
    healthyitems: {
      mode: 'healthyitems',
      metrics: HEALTHY_ITEM_METRICS
    },
    lifetimeturnover: {
      metric: 'Life Turnover',
      mode: 'totals',
      includeTotalItems: true
    },
    annualturnover: {
      metric: 'Annual Turnover',
      mode: 'totals',
      includeTotalItems: false
    },
    relativeuse: {
      metric: 'Relative Use',
      mode: 'relativeuse'
    },
    percentonloan: {
      metric: '% On Loan',
      mode: 'statuscount',
      countField: 'onLoan',
      countCondition: `bd.item_status IN (${quoteStatuses(ON_LOAN_STATUSES)})`
    },
    shelffill: {
      metric: 'Shelf Fill',
      mode: 'shelffill',
      countCondition: `bd.item_status NOT IN (${quoteStatuses(SHELF_FILL_EXCLUDED_STATUSES)})`
    }
  };
  const VALID_CHART_TYPES = Object.keys(CHART_CONFIG);

  router.put('/metric-value', async (req, res) => {
    const { libraryCode, collectionCode, metric, value, thresholdValue } = req.body || {};
    const hasThresholdValue = Object.prototype.hasOwnProperty.call(req.body || {}, 'thresholdValue');
    const metricConfig = HEALTHY_ITEM_METRICS.find(item => item.key === metric);
    if (typeof libraryCode !== 'string' || !libraryCode.trim() || libraryCode.length > 100 ||
        typeof collectionCode !== 'string' || !collectionCode.trim() || collectionCode.length > 100 ||
        libraryCode.includes('\u0000') || collectionCode.includes('\u0000') ||
        !metricConfig || typeof value !== 'number' || !Number.isInteger(value) ||
        value < 0 || value > 2147483647) {
      return res.status(400).json({ error: 'A library, collection, known metric, and non-negative 32-bit integer value are required.' });
    }
    if (hasThresholdValue && (typeof thresholdValue !== 'number' || !Number.isInteger(thresholdValue) ||
        thresholdValue < -2147483648 || thresholdValue > 2147483647)) {
      return res.status(400).json({ error: 'thresholdValue must be a signed 32-bit integer.' });
    }

    try {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('LOCK TABLE collection_thresholds IN SHARE ROW EXCLUSIVE MODE');
        const collection = await client.query(
          `SELECT item_library_code, item_collection
           FROM ${TABLES.SEARCHTABLE}
           WHERE item_library_code = $1 AND item_collection = $2
           LIMIT 1`,
          [libraryCode, collectionCode]
        );
        if (collection.rowCount === 0) {
          await client.query('ROLLBACK');
          return res.status(404).json({ error: 'Library and collection not found.' });
        }

        const params = [libraryCode, collectionCode, metricConfig.metric, value];
        if (hasThresholdValue) params.push(thresholdValue);
        const saved = await client.query(
          `UPDATE collection_thresholds
           SET metric_value = $4${hasThresholdValue ? ', threshold_value = $5' : ''}
           WHERE library = $1 AND collection = $2 AND LOWER(metric) = LOWER($3)
           RETURNING metric_value`,
          params
        );
        if (saved.rowCount === 0) {
          await client.query(
            `INSERT INTO collection_thresholds (library, collection, metric, threshold_value, metric_value)
             VALUES ($1, $2, $3, ${hasThresholdValue ? '$5' : '0'}, $4)`,
            params
          );
        }
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }

      if (cache && typeof cache.flushAll === 'function') cache.flushAll();
      return res.json({
        libraryCode, collectionCode, metric, value,
        ...(hasThresholdValue ? { thresholdValue } : {})
      });
    } catch (error) {
      console.error('targets-charts PUT /metric-value error:', error);
      return res.status(500).json({ error: 'Failed to update metric value.' });
    }
  });

  router.get('/', async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') {
      res.status(200).end();
      return;
    }

    try {
      const { chartType, libraryCode, collectionCode, status: statusParam, bisac, dei } = req.query;
      const rawChartType = typeof chartType === 'string' ? chartType.trim().toLowerCase() : '';

      if (!rawChartType) {
        return res.status(400).json({
          error: 'chartType parameter is required',
          validOptions: VALID_CHART_TYPES,
          examples: [
            '/api/targets-charts?libraryCode=Broadmeadows%20Library&collectionCode=A-FICTION&chartType=Grubby',
            '/api/targets-charts?libraryCode=Broadmeadows%20Library&collectionCode=A-FICTION&chartType=Dead',
            '/api/targets-charts?libraryCode=Broadmeadows%20Library&collectionCode=A-FICTION&chartType=Doa',
            '/api/targets-charts?libraryCode=Broadmeadows%20Library&collectionCode=A-FICTION&chartType=Age',
            '/api/targets-charts?libraryCode=Broadmeadows%20Library&chartType=lifetimeturnover',
            '/api/targets-charts?libraryCode=Broadmeadows%20Library&chartType=annualturnover',
            '/api/targets-charts?libraryCode=Broadmeadows%20Library&chartType=relativeuse',
            '/api/targets-charts?libraryCode=Broadmeadows%20Library&chartType=percentonloan',
            '/api/targets-charts?libraryCode=Broadmeadows%20Library&chartType=shelffill',
            '/api/targets-charts?libraryCode=Broadmeadows%20Library&chartType=healthyitems'
          ]
        });
      }

      if (!VALID_CHART_TYPES.includes(rawChartType)) {
        return res.status(400).json({
          error: 'Invalid chartType parameter',
          validOptions: VALID_CHART_TYPES,
          invalidProvided: chartType
        });
      }

      const chartConfig = CHART_CONFIG[rawChartType];

      const statusFilter = buildStatusFilter(statusParam, undefined, {
        includeLostAssumedByDefault: chartConfig.mode === 'healthyitems'
      });
      if (statusFilter.error) {
        return res.status(400).json(statusFilter.error);
      }

      const params = [];
      const whereConditions = [];

      if (libraryCode) {
        const codes = libraryCode.split(',').map((c) => c.trim()).filter(Boolean);
        if (codes.length === 1) {
          whereConditions.push(`LOWER(bd.item_library_code) = LOWER($${params.length + 1})`);
          params.push(codes[0]);
        } else if (codes.length > 1) {
          const placeholders = codes.map((_, i) => `$${params.length + i + 1}`).join(', ');
          whereConditions.push(`LOWER(bd.item_library_code) IN (${placeholders})`);
          params.push(...codes.map((c) => c.toLowerCase()));
        }
      }

      if (collectionCode) {
        const codes = collectionCode.split(',').map((code) => code.trim().toLowerCase()).filter(Boolean);
        if (codes.length > 0) {
          const placeholders = codes.map((_, i) => `$${params.length + i + 1}`).join(', ');
          whereConditions.push(`LOWER(bd.item_collection) IN (${placeholders})`);
          params.push(...codes);
        }
      }

      const categoryFilters = buildCategoryFilters({ bisac, dei }, params);
      if (categoryFilters.error) {
        return res.status(400).json(categoryFilters.error);
      }
      whereConditions.push(...categoryFilters.conditions);

      whereConditions.push(statusFilter.clause);
      whereConditions.push('NOT EXISTS (SELECT 1 FROM active_exclusion_list ex WHERE ex.barcode = bd.item_barcode)');
      if (chartConfig.mode === 'healthyitems') {
        whereConditions.push("bd.item_created_date >= '1970-01-01'");
      }

      const healthyMetricParamRefs = {};
      let metricParamRef;
      if (chartConfig.mode === 'healthyitems') {
        const metricStartIndex = params.length + 1;
        chartConfig.metrics.forEach((metric, index) => {
          healthyMetricParamRefs[metric.key] = `$${metricStartIndex + index}`;
          params.push(metric.metric);
        });
      } else {
        params.push(chartConfig.metric);
        metricParamRef = `$${params.length}`;
      }

      const whereClause = whereConditions.length > 0 ? `WHERE ${whereConditions.join(' AND ')}` : '';
      const tableName = TABLES.SEARCHTABLE;

      const query = chartConfig.mode === 'healthyitems'
        ? null
        : chartConfig.mode === 'totals'
          ? `
        SELECT
          bd.item_library_code AS library_code,
          bd.item_collection AS collection_code,
          COUNT(DISTINCT bd.item_barcode) AS total_items,
          SUM(COALESCE(bd.item_legacy_total_charges, 0)) AS total_checkouts,
          SUM(COALESCE(bd.time_frame, 0)) AS total_days,
          MAX(ct.threshold_value) AS threshold_value
        FROM ${tableName} bd
        LEFT JOIN collection_thresholds ct
          ON ct.library = bd.item_library_code
          AND ct.collection = bd.item_collection
          AND LOWER(ct.metric) = LOWER(${metricParamRef})
        ${whereClause}
        GROUP BY
          bd.item_library_code,
          bd.item_collection
        ORDER BY bd.item_library_code ASC, bd.item_collection ASC
      `
          : `
        SELECT
          bd.item_library_code AS library_code,
          bd.item_collection AS collection_code,
          COUNT(DISTINCT bd.item_barcode) AS total_items,
          COUNT(
            DISTINCT CASE
              WHEN ${chartConfig.matchCondition}
              THEN bd.item_barcode
              ELSE NULL
            END
          ) AS matching_items,
          ct.metric_value AS metric_value,
          ct.threshold_value AS threshold_value
        FROM ${tableName} bd
        LEFT JOIN collection_thresholds ct
          ON ct.library = bd.item_library_code
          AND ct.collection = bd.item_collection
          AND LOWER(ct.metric) = LOWER(${metricParamRef})
        ${whereClause}
        GROUP BY
          bd.item_library_code,
          bd.item_collection,
          ct.metric_value,
          ct.threshold_value
        ORDER BY bd.item_library_code ASC, bd.item_collection ASC
      `;
      const statusCountQuery = `
        SELECT
          bd.item_library_code AS library_code,
          bd.item_collection AS collection_code,
          COUNT(DISTINCT bd.item_barcode) AS total_items,
          COUNT(DISTINCT CASE WHEN ${chartConfig.countCondition} THEN bd.item_barcode ELSE NULL END) AS count_value,
          MAX(ct.threshold_value) AS threshold_value
        FROM ${tableName} bd
        LEFT JOIN collection_thresholds ct
          ON ct.library = bd.item_library_code
          AND ct.collection = bd.item_collection
          AND LOWER(ct.metric) = LOWER(${metricParamRef})
        ${whereClause}
        GROUP BY
          bd.item_library_code,
          bd.item_collection
        ORDER BY bd.item_library_code ASC, bd.item_collection ASC
      `;
      const shelfFillQuery = `
        SELECT
          bd.item_library_code AS library_code,
          bd.item_collection AS collection_code,
          COUNT(DISTINCT bd.item_barcode) AS total_items,
          COUNT(DISTINCT CASE WHEN ${chartConfig.countCondition} THEN bd.item_barcode ELSE NULL END) AS on_shelf_items,
          MAX(lcc.average_width) AS average_width,
          lcc.capacity_metres AS capacity_metres,
          ct.threshold_value AS threshold_value
        FROM ${tableName} bd
        LEFT JOIN collection_thresholds ct
          ON ct.library = bd.item_library_code
          AND ct.collection = bd.item_collection
          AND LOWER(ct.metric) = LOWER(${metricParamRef})
        LEFT JOIN library_collection_capacity lcc
          ON lcc.item_library_code = bd.item_library_code
          AND lcc.item_collection = bd.item_collection
        ${whereClause}
        GROUP BY
          bd.item_library_code,
          bd.item_collection,
          lcc.capacity_metres,
          ct.threshold_value
        ORDER BY bd.item_library_code ASC, bd.item_collection ASC
      `;
      const relativeUseQuery = `
        WITH collection_totals AS (
          SELECT
            bd.item_library_code AS library_code,
            bd.item_collection AS collection_code,
            COUNT(DISTINCT bd.item_barcode) AS total_items,
            SUM(COALESCE(bd.item_legacy_total_charges, 0)) AS total_checkouts,
            MAX(ct.threshold_value) AS threshold_value
          FROM ${tableName} bd
          LEFT JOIN collection_thresholds ct
            ON ct.library = bd.item_library_code
            AND ct.collection = bd.item_collection
            AND LOWER(ct.metric) = LOWER(${metricParamRef})
          ${whereClause}
          GROUP BY
            bd.item_library_code,
            bd.item_collection
        ),
        library_totals AS (
          SELECT
            library_code,
            SUM(total_items) AS total_items_all,
            SUM(total_checkouts) AS total_checkouts_all
          FROM collection_totals
          GROUP BY library_code
        )
        SELECT
          ct.library_code,
          ct.collection_code,
          ct.total_items,
          ct.total_checkouts,
          ct.threshold_value,
          CASE
            WHEN lt.total_items_all IS NULL OR lt.total_items_all = 0 THEN NULL
            WHEN lt.total_checkouts_all IS NULL OR lt.total_checkouts_all = 0 THEN NULL
            ELSE (ct.total_checkouts::numeric / lt.total_checkouts_all) / (ct.total_items::numeric / lt.total_items_all)
          END AS relative_use
        FROM collection_totals ct
        JOIN library_totals lt
          ON lt.library_code = ct.library_code
        ORDER BY ct.library_code ASC, ct.collection_code ASC
      `;

      const healthyItemsQuery = chartConfig.mode === 'healthyitems' ? `
        WITH ${buildHealthyItemsCtes({
          tableName,
          whereClause,
          metricParamRefs: healthyMetricParamRefs,
          metrics: chartConfig.metrics
        })},
        item_combinations AS (
          SELECT library_code, collection_code,
            ARRAY_REMOVE(ARRAY[
              CASE WHEN is_doa THEN 'doa' END,
              CASE WHEN is_dead THEN 'dead' END,
              CASE WHEN is_grubby THEN 'grubby' END,
              CASE WHEN is_age THEN 'age' END
            ]::text[], NULL) AS metrics
          FROM classified_items
          WHERE item_barcode IS NOT NULL
        ),
        combination_counts AS (
          SELECT library_code, collection_code, metrics, COUNT(*) AS count
          FROM item_combinations
          WHERE cardinality(metrics) > 0
          GROUP BY library_code, collection_code, metrics
        ),
        combination_summaries AS (
          SELECT library_code, collection_code,
            jsonb_agg(jsonb_build_object('metrics', metrics, 'count', count)
              ORDER BY metrics) AS metric_combinations
          FROM combination_counts
          GROUP BY library_code, collection_code
        ),
        health_summary AS (
          SELECT
            ci.library_code,
            ci.collection_code,
            COUNT(DISTINCT ci.item_barcode) AS total_items,
            COUNT(DISTINCT CASE WHEN ci.invalid_reason IS NOT NULL THEN ci.item_barcode END) AS invalid_items,
            COUNT(DISTINCT CASE WHEN ci.is_doa THEN ci.item_barcode END) AS doa_items,
            COUNT(DISTINCT CASE WHEN ci.is_dead THEN ci.item_barcode END) AS dead_items,
            COUNT(DISTINCT CASE WHEN ci.is_age THEN ci.item_barcode END) AS age_items,
            COUNT(DISTINCT CASE WHEN ci.is_grubby THEN ci.item_barcode END) AS grubby_items,
            MAX(cm.doa_metric_value) AS doa_metric_value,
            MAX(cm.doa_threshold_value) AS doa_threshold_value,
            MAX(cm.dead_metric_value) AS dead_metric_value,
            MAX(cm.dead_threshold_value) AS dead_threshold_value,
            MAX(cm.age_metric_value) AS age_metric_value,
            MAX(cm.age_threshold_value) AS age_threshold_value,
            MAX(cm.grubby_metric_value) AS grubby_metric_value,
            MAX(cm.grubby_threshold_value) AS grubby_threshold_value
          FROM classified_items ci
          LEFT JOIN collection_metrics cm
            ON cm.library = ci.library_code
            AND cm.collection = ci.collection_code
          GROUP BY ci.library_code, ci.collection_code
        )
        SELECT hs.*, COALESCE(cs.metric_combinations, '[]'::jsonb) AS metric_combinations
        FROM health_summary hs
        LEFT JOIN combination_summaries cs
          ON cs.library_code IS NOT DISTINCT FROM hs.library_code
          AND cs.collection_code IS NOT DISTINCT FROM hs.collection_code
        ORDER BY hs.library_code ASC, hs.collection_code ASC
      ` : null;

      const result = await pool.query(
        chartConfig.mode === 'healthyitems'
          ? healthyItemsQuery
          : chartConfig.mode === 'shelffill'
          ? shelfFillQuery
          : chartConfig.mode === 'statuscount'
            ? statusCountQuery
            : chartConfig.mode === 'relativeuse'
              ? relativeUseQuery
              : query,
        params
      );

      const libraryMap = new Map();
      result.rows.forEach((row) => {
        const library = row.library_code;
        if (!libraryMap.has(library)) {
          libraryMap.set(library, []);
        }

        if (chartConfig.mode === 'shelffill') {
          const totalItems = Number.parseInt(row.total_items, 10) || 0;
          const onShelfItems = Number.parseInt(row.on_shelf_items, 10) || 0;
          const averageWidth = row.average_width === null ? null : Number.parseFloat(row.average_width);

          libraryMap.get(library).push({
            collectionCode: row.collection_code,
            metres: Number.isFinite(averageWidth)
              ? (onShelfItems * averageWidth) / 1000
              : null,
            // Keep response key for compatibility; source now comes from capacity table.
            availableMetres: row.capacity_metres === null ? null : Number.parseFloat(row.capacity_metres),
            targetFillPercent: row.threshold_value === null ? null : Number.parseFloat(row.threshold_value),
            averageWidth,
            totalItems
          });
        } else if (chartConfig.mode === 'statuscount') {
          libraryMap.get(library).push({
            collectionCode: row.collection_code,
            [chartConfig.countField]: Number.parseInt(row.count_value, 10) || 0,
            totalItems: Number.parseInt(row.total_items, 10) || 0,
            thresholdValue: row.threshold_value === null ? null : Number.parseInt(row.threshold_value, 10)
          });
        } else if (chartConfig.mode === 'totals') {
          const totalsCollection = {
            collectionCode: row.collection_code,
            totalCheckouts: Number.parseInt(row.total_checkouts, 10) || 0,
            totalDays: Number.parseInt(row.total_days, 10) || 0,
            thresholdValue: row.threshold_value === null ? null : Number.parseInt(row.threshold_value, 10)
          };

          if (chartConfig.includeTotalItems) {
            totalsCollection.totalItems = Number.parseInt(row.total_items, 10) || 0;
          }

          libraryMap.get(library).push(totalsCollection);
        } else if (chartConfig.mode === 'relativeuse') {
          libraryMap.get(library).push({
            collectionCode: row.collection_code,
            totalItems: Number.parseInt(row.total_items, 10) || 0,
            totalCheckouts: Number.parseInt(row.total_checkouts, 10) || 0,
            relativeUse: row.relative_use === null || row.relative_use === undefined
              ? null
              : Number.parseFloat(row.relative_use),
            thresholdValue: row.threshold_value === null ? null : Number.parseInt(row.threshold_value, 10)
          });
        } else if (chartConfig.mode === 'healthyitems') {
          const totalItems = Number.parseInt(row.total_items, 10) || 0;
          const doaItems = Number.parseInt(row.doa_items, 10) || 0;
          const deadItems = Number.parseInt(row.dead_items, 10) || 0;
          const ageItems = Number.parseInt(row.age_items, 10) || 0;
          const grubbyItems = Number.parseInt(row.grubby_items, 10) || 0;
          const nullableInteger = (value) => value === null || value === undefined
            ? null
            : Number.parseInt(value, 10);

          libraryMap.get(library).push({
            collectionCode: row.collection_code,
            totalItems,
            invalidItems: Number.parseInt(row.invalid_items, 10) || 0,
            doaItems,
            deadItems,
            ageItems,
            grubbyItems,
            metricCombinations: row.metric_combinations,
            doa: {
              matchingItems: doaItems,
              totalItems,
              createdMonths: nullableInteger(row.doa_metric_value),
              thresholdValue: nullableInteger(row.doa_threshold_value)
            },
            dead: {
              matchingItems: deadItems,
              totalItems,
              inactiveMonths: nullableInteger(row.dead_metric_value),
              thresholdValue: nullableInteger(row.dead_threshold_value)
            },
            age: {
              matchingItems: ageItems,
              totalItems,
              createdMonths: nullableInteger(row.age_metric_value),
              thresholdValue: nullableInteger(row.age_threshold_value)
            },
            grubby: {
              matchingItems: grubbyItems,
              totalItems,
              minCharges: nullableInteger(row.grubby_metric_value),
              thresholdValue: nullableInteger(row.grubby_threshold_value)
            }
          });
        } else {
          libraryMap.get(library).push({
            collectionCode: row.collection_code,
            matchingItems: Number.parseInt(row.matching_items, 10) || 0,
            totalItems: Number.parseInt(row.total_items, 10) || 0,
            [chartConfig.metricResponseField]: row.metric_value === null ? null : Number.parseInt(row.metric_value, 10),
            thresholdValue: row.threshold_value === null ? null : Number.parseInt(row.threshold_value, 10)
          });
        }
      });

      const byLibrary = Array.from(libraryMap.entries()).map(([library, collections]) => ({
        libraryCode: library,
        collections
      }));

      return res.status(200).json({
        chartType: rawChartType,
        byLibrary
      });
    } catch (err) {
      console.error('targets-charts query error:', err);
      return res.status(500).json({
        error: 'An error occurred while querying the database.',
        details: err.message,
        code: err.code || 'UNKNOWN'
      });
    }
  });

  return router;
};
