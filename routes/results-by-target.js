const express = require('express');
const { prepareTargetSelection } = require('./target-selection');
const { HEALTHY_ITEM_METRICS } = require('./healthy-items-query');

const DEFAULT_MAX_RESULTS = 5000;
// Spreadsheet exports may ask for more rows with ?limit=, up to this cap (the app's export limit).
// Rows are only a barcode and its health attributes, so 50,000 is a few MB of JSON.
const MAX_EXPORT_RESULTS = 50000;

function resolveLimit(raw) {
  if (raw == null || raw === '') return DEFAULT_MAX_RESULTS;
  const parsed = Number.parseInt(String(raw), 10);
  if (!Number.isFinite(parsed) || parsed < 1) return DEFAULT_MAX_RESULTS;
  return Math.min(parsed, MAX_EXPORT_RESULTS);
}

module.exports = function(pool, TABLES) {
  const router = express.Router();

  router.get('/', async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') {
      res.status(200).end();
      return;
    }

    try {
      const maxResults = resolveLimit(req.query.limit);
      const { limit: _limit, ...selectionQuery } = req.query;
      const selection = await prepareTargetSelection(pool, TABLES.SEARCHTABLE, selectionQuery);
      if (selection.error) return res.status(400).json(selection.error);
      const { selectedMetrics, selectedMetricParam, params, ctes } = selection;
      const limitParam = `$${params.length + 1}`;
      params.push(maxResults + 1);
      const query = `
        WITH ${ctes}
        SELECT item_barcode,
          BOOL_OR(is_doa) AS is_doa,
          BOOL_OR(is_dead) AS is_dead,
          BOOL_OR(is_grubby) AS is_grubby,
          BOOL_OR(is_age) AS is_age
        FROM classified_items
        WHERE item_barcode IS NOT NULL
        GROUP BY item_barcode
        HAVING BOOL_OR(invalid_reason = ANY(${selectedMetricParam}::text[]))
        ORDER BY item_barcode
        LIMIT ${limitParam}
      `;

      const result = await pool.query(query, params);
      const isLimited = result.rows.length > maxResults;
      const items = result.rows
        .slice(0, maxResults)
        .map((row) => {
          const metrics = HEALTHY_ITEM_METRICS
            .filter((metric) => row[`is_${metric.key}`] === true)
            .map((metric) => metric.key);
          if (row.item_barcode == null || metrics.length === 0) {
            throw new Error('Selected barcode has no matching health metrics');
          }
          return { barcode: String(row.item_barcode), metrics };
        });
      const barcodes = items.map((item) => item.barcode);

      return res.status(200).json({
        metricType: selectedMetrics.map((metric) => metric.type).join(','),
        barcodes,
        items,
        totalItems: barcodes.length,
        isLimited,
        limitMessage: isLimited
          ? `Results limited to ${maxResults} items. Use more specific filters to see all matching items.`
          : null
      });
    } catch (err) {
      console.error('results-by-target query error:', err);
      return res.status(500).json({
        error: 'An error occurred while querying the database.',
        details: err.message,
        code: err.code || 'UNKNOWN'
      });
    }
  });

  return router;
};
