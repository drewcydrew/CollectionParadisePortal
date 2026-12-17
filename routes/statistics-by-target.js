const express = require('express');
const { prepareTargetSelection } = require('./target-selection');
const { buildInvalidReasonExpression } = require('./healthy-items-query');

const SUPPORTED_PARAMETERS = new Set([
  'metricType', 'libraryCode', 'collectionCode', 'collectionGroup', 'status', 'bisac', 'dei'
]);

function distribution(rows, kind, { nullAsZero = false, nonNegative = false } = {}) {
  const values = new Map();
  for (const row of rows) {
    if (row.kind !== kind) continue;
    const value = row.value === null && nullAsZero ? 0 : parseInt(row.value, 10);
    if (nonNegative && (Number.isNaN(value) || value < 0)) continue;
    values.set(value, parseInt(row.frequency, 10));
  }
  return Array.from(values.entries()).sort((a, b) => a[0] - b[0]);
}

function bounds(distributionValues) {
  const values = distributionValues.map(([value]) => value);
  return values.length ? [Math.min(...values), Math.max(...values)] : [null, null];
}

module.exports = function(pool, TABLES) {
  const router = express.Router();

  router.get('/', async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    try {
      const unsupported = Object.keys(req.query).filter((key) => !SUPPORTED_PARAMETERS.has(key));
      if (unsupported.length) {
        return res.status(400).json({ error: 'Unsupported query parameter(s)', invalidProvided: unsupported });
      }

      const selection = await prepareTargetSelection(pool, TABLES.SEARCHTABLE, req.query, {
        includeStatisticsFields: true
      });
      if (selection.error) return res.status(400).json(selection.error);
      const { selectedMetrics, selectedMetricParam, params, ctes } = selection;
      const query = `
        WITH ${ctes},
        classified_rows AS (
          SELECT *, ${buildInvalidReasonExpression(' OVER (PARTITION BY library_code, collection_code, item_barcode)')} AS invalid_reason
          FROM item_checks
        ),
        selected_items AS (
          SELECT DISTINCT ON (item_barcode)
            item_barcode, item_created_date, item_last_activity_date, item_legacy_total_charges
          FROM classified_rows
          WHERE invalid_reason = ANY(${selectedMetricParam}::text[])
            AND item_barcode IS NOT NULL
          ORDER BY item_barcode, library_code NULLS LAST, collection_code NULLS LAST,
            item_created_date NULLS LAST, item_last_activity_date NULLS LAST,
            item_legacy_total_charges NULLS LAST
        ),
        bucketed AS (
          SELECT
            FLOOR(EXTRACT(EPOCH FROM (NOW() - item_created_date)) / (365.25 * 24 * 60 * 60)) AS age_years,
            FLOOR(EXTRACT(EPOCH FROM (NOW() - item_created_date)) / (30.44 * 24 * 60 * 60)) AS age_months,
            item_legacy_total_charges AS charges,
            EXTRACT(MONTH FROM AGE(NOW(), COALESCE(CASE
              WHEN item_last_activity_date IS NULL OR item_last_activity_date < '1970-01-01'
              THEN CURRENT_DATE ELSE item_last_activity_date END, CURRENT_DATE))) +
            12 * EXTRACT(YEAR FROM AGE(NOW(), COALESCE(CASE
              WHEN item_last_activity_date IS NULL OR item_last_activity_date < '1970-01-01'
              THEN CURRENT_DATE ELSE item_last_activity_date END, CURRENT_DATE))) AS inactive_months
          FROM selected_items
        )
        SELECT 'count' AS kind, NULL::numeric AS value, COUNT(*) AS frequency FROM bucketed
        UNION ALL
        SELECT 'age', age_years, COUNT(*) FROM bucketed GROUP BY age_years
        UNION ALL
        SELECT 'age_months', age_months, COUNT(*) FROM bucketed GROUP BY age_months
        UNION ALL
        SELECT 'charges', charges, COUNT(*) FROM bucketed GROUP BY charges
        UNION ALL
        SELECT 'inactivity', inactive_months, COUNT(*) FROM bucketed GROUP BY inactive_months
        UNION ALL
        SELECT 'doa', age_years, COUNT(*) FROM bucketed WHERE charges < 2 GROUP BY age_years
        UNION ALL
        SELECT 'doa_months', age_months, COUNT(*) FROM bucketed WHERE charges < 2 GROUP BY age_months
        ORDER BY kind, value NULLS LAST
      `;
      const result = await pool.query(query, params);
      const rows = result.rows;
      const age = distribution(rows, 'age', { nullAsZero: true, nonNegative: true });
      const ageMonths = distribution(rows, 'age_months', { nullAsZero: true, nonNegative: true });
      const charges = distribution(rows, 'charges');
      const inactivity = distribution(rows, 'inactivity');
      const doa = distribution(rows, 'doa', { nonNegative: true });
      const doaMonths = distribution(rows, 'doa_months', { nullAsZero: true, nonNegative: true });
      const [minAge, maxAge] = bounds(age);
      const [minAgeMonths, maxAgeMonths] = bounds(ageMonths);
      const [minCharges, maxCharges] = bounds(charges);
      const [minInactive, maxInactive] = bounds(inactivity);

      return res.status(200).json({
        count: parseInt(rows.find((row) => row.kind === 'count').frequency, 10),
        min_age: minAge,
        max_age: maxAge,
        min_age_months: minAgeMonths,
        max_age_months: maxAgeMonths,
        min_charges: minCharges,
        max_charges: maxCharges,
        min_inactive_months: minInactive,
        max_inactive_months: maxInactive,
        age_distribution: age,
        age_months_distribution: ageMonths,
        charges_distribution: charges,
        inactivity_distribution: inactivity,
        doa_distribution: doa,
        doa_months_distribution: doaMonths,
        criteria: {
          libraryCode: req.query.libraryCode,
          collectionCode: req.query.collectionCode,
          metricType: selectedMetrics.map((metric) => metric.type).join(','),
          collectionGroup: req.query.collectionGroup,
          itemType: null,
          bisac: req.query.bisac ?? null,
          geography: null,
          dei: req.query.dei ?? null,
          status: req.query.status,
          excludedLibraries: null,
          excludedPreviousLibraries: null,
          author: null,
          title: null,
          subject: null,
          params: {
            minCharges: null, maxCharges: null, inactiveMonths: null, maxInactiveMonths: null,
            createdYears: null, maxCreatedYears: null, createdMonths: null, maxCreatedMonths: null,
            doa: null, excludedLibraries: null, excludedPreviousLibraries: null,
            author: null, title: null, subject: null, itemType: null, bisac: null,
            geography: null, dei: null
          }
        }
      });
    } catch (err) {
      console.error('statistics-by-target query error:', err);
      return res.status(500).json({
        error: 'An error occurred while querying the database.',
        details: err.message,
        code: err.code || 'UNKNOWN'
      });
    }
  });

  return router;
};
